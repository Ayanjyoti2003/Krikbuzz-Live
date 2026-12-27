"""Mocked G2 tests for persisted, idempotent AI Innings Summary.

Zero live generation tokens consumed; zero writes to Supabase.
"""

from __future__ import annotations

import asyncio
import json
import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import app
from app.models.features import InningsSummary
from app.services.ai.circuit_breaker import CircuitBreakerRegistry
from app.services.ai.gateway import AIGateway
from app.services.ai.provider_interface import AIRequest, AIResponse, NormalizedAIError
from app.services.ai.quota_manager import AtomicQuotaManager, ModelQuotaPolicy
from app.services.ai.task_router import TASK_PRIORITY, TaskTokenBudget, build_default_routes
from app.services.ai.usage_tracker import InMemoryUsageTracker
from app.services.innings_summary import (
    InningsSummaryManager,
    build_innings_summary_context,
    get_innings_summary,
    parse_innings_summary_json,
)
from app.services.match_service import (
    ensure_match,
    get_balls_since,
    get_match,
    record_delivery,
)
from app.services.scoring import DeliveryInput
from app.services.simulator import DemoSimulator
from app.services.ws_hub import MatchWebSocketHub


class FakeAdapter:
    def __init__(self, name: str, *, configured: bool = True, behaviors=None):
        self._name = name
        self._configured = configured
        self._behaviors = list(behaviors or [])
        self.calls: list[AIRequest] = []

    @property
    def provider_name(self):
        return self._name

    @property
    def is_configured(self) -> bool:
        return self._configured

    async def list_models(self):
        return []

    async def generate(self, request: AIRequest) -> AIResponse:
        self.calls.append(request)
        if not self._behaviors:
            payload = {
                "overview": "Team A posted a competitive total in their completed innings.",
                "highlights": [
                    "A1 top-scored with boundaries off B1.",
                    "B1 claimed the sole wicket to break the opening stand.",
                    "Extras remained controlled across the completed over.",
                ],
            }
            return AIResponse(
                text=json.dumps(payload),
                provider=self._name,  # type: ignore[arg-type]
                model=request.model,
                input_tokens=120,
                output_tokens=60,
                total_tokens=180,
            )
        nxt = self._behaviors.pop(0)
        if callable(nxt):
            return await nxt(request)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


def _build_gateway(
    google: FakeAdapter,
    groq: FakeAdapter,
    *,
    gemini_rpm: int = 8,
    gemini_daily: int = 150,
    reserved_high: int = 2,
    reserved_mod: int = 1,
) -> AIGateway:
    policies = [
        ModelQuotaPolicy(
            provider="google",
            model="gemini-3.1-flash-lite",
            app_rpm_limit=gemini_rpm,
            app_daily_limit=gemini_daily,
            reserved_for_high_priority=reserved_high,
            reserved_for_moderation=reserved_mod,
            provider_rpm_limit=15,
            provider_rpd_limit=None,
            provider_tpm_limit=250_000,
        ),
        ModelQuotaPolicy(
            provider="groq",
            model="openai/gpt-oss-20b",
            app_rpm_limit=5,
            app_daily_limit=60,
            reserved_for_high_priority=1,
            provider_rpm_limit=10,
            provider_rpd_limit=100,
            provider_tpm_limit=8_000,
            provider_tpd_limit=200_000,
        ),
    ]
    budgets = {
        "moderation": TaskTokenBudget(800, 80, groq_reasoning_output_tokens=400),
        "ask": TaskTokenBudget(2500, 250, groq_reasoning_output_tokens=400),
        "ask_complex": TaskTokenBudget(2500, 250, groq_reasoning_output_tokens=400),
        "commentary": TaskTokenBudget(1200, 100, groq_reasoning_output_tokens=320),
        "innings_summary": TaskTokenBudget(2200, 260, groq_reasoning_output_tokens=512),
    }

    async def _no_sleep(_s: float) -> None:
        return None

    return AIGateway(
        adapters={"google": google, "groq": groq},
        quota_manager=AtomicQuotaManager(policies),
        usage_tracker=InMemoryUsageTracker(),
        circuit_breakers=CircuitBreakerRegistry(failure_threshold=2),
        routes=build_default_routes(),
        token_budgets=budgets,
        transient_retries_per_provider=0,
        sleep_fn=_no_sleep,
    )


@pytest.fixture
def db_env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    db = Session()
    try:
        yield db, Session
    finally:
        db.close()
        engine.dispose()


def _complete_one_over_innings(db, match_id: str) -> None:
    ensure_match(db, match_id, "Mumbai", "Bengaluru", total_overs=1)
    # 6 legal deliveries to finish innings 1 (include 1 wicket + 1 boundary + 1 legacy-free non_striker).
    deliveries = [
        DeliveryInput(batter="A1", non_striker="A2", bowler="B1", batter_runs=4),
        DeliveryInput(batter="A1", non_striker="A2", bowler="B1", batter_runs=1),
        DeliveryInput(batter="A2", non_striker="A1", bowler="B1", batter_runs=0),
        DeliveryInput(
            batter="A2",
            non_striker="A1",
            bowler="B1",
            is_wicket=True,
            dismissal_type="bowled",
            incoming_batter="A3",
        ),
        DeliveryInput(batter="A3", non_striker="A1", bowler="B1", extra_type="bye", extras=1),
        DeliveryInput(batter="A1", non_striker="A3", bowler="B1", batter_runs=6),
    ]
    for d in deliveries:
        record_delivery(db, match_id, d)


def test_parse_innings_summary_enforces_exact_three_highlights():
    valid = json.dumps({"overview": "Good finish.", "highlights": ["H1", "H2", "H3"]})
    assert parse_innings_summary_json(valid) == ("Good finish.", ["H1", "H2", "H3"])

    # Code-fenced JSON allowed.
    fenced = f"```json\n{valid}\n```"
    assert parse_innings_summary_json(fenced) == ("Good finish.", ["H1", "H2", "H3"])

    # Must reject 2 highlights, 4 highlights, empty highlight, missing overview, or malformed JSON.
    assert parse_innings_summary_json(json.dumps({"overview": "Ok", "highlights": ["H1", "H2"]})) is None
    assert parse_innings_summary_json(json.dumps({"overview": "Ok", "highlights": ["H1", "H2", "H3", "H4"]})) is None
    assert parse_innings_summary_json(json.dumps({"overview": "Ok", "highlights": ["H1", "", "H3"]})) is None
    assert parse_innings_summary_json(json.dumps({"overview": "", "highlights": ["H1", "H2", "H3"]})) is None
    assert parse_innings_summary_json("not json") is None


def test_context_grounded_in_completed_innings_and_preserves_nulls(db_env):
    db, _ = db_env
    _complete_one_over_innings(db, "g2-ctx")
    match = get_match(db, "g2-ctx")
    balls = get_balls_since(db, "g2-ctx", since=0)

    ctx = build_innings_summary_context(match, balls, target_innings=1)
    assert ctx is not None
    assert ctx["runs"] == 12
    assert ctx["wickets"] == 1
    assert ctx["overs"] == "1.0"
    assert ctx["extras"]["byes"] == 1
    # A3 only faced a bye (1 ball), scored 0; confirm A1/A2/A3 figures accurate and no fabricated fielders.
    assert "dismissal_fielder" in ctx["unavailable_fields"]
    a2 = next(b for b in ctx["top_batters"] if b["name"] == "A2")
    assert a2["runs"] == 0
    assert a2["balls_faced"] == 2
    assert a2["dismissal"] == "b B1"
    # Verify None stays None (not 0) when a batter has 0 balls faced.
    ensure_match(db, "g2-null", "X", "Y", total_overs=1)
    record_delivery(
        db,
        "g2-null",
        DeliveryInput(batter="X1", non_striker="X2", bowler="Y1", extra_type="wide", extras=1),
    )
    m_null = get_match(db, "g2-null")
    b_null = get_balls_since(db, "g2-null", since=0)
    ctx_null = build_innings_summary_context(m_null, b_null, 1)
    assert ctx_null is not None
    assert ctx_null["top_batters"][0]["strike_rate"] is None
    assert ctx_null["top_bowlers"][0]["economy"] is None


def test_summary_generation_persistence_idempotency_and_api(db_env):
    db, Session = db_env
    _complete_one_over_innings(db, "g2-main")

    google = FakeAdapter("google")
    groq = FakeAdapter("groq")
    gw = _build_gateway(google, groq)
    hub = MatchWebSocketHub()
    mgr = InningsSummaryManager(Session, hub, gw)

    # First generation succeeds and persists.
    res1 = asyncio.run(mgr.generate_summary("g2-main", 1, 1))
    assert res1 is not None
    assert res1["status"] == "ready"
    assert len(res1["highlights"]) == 3
    assert res1["provider"] == "google"
    assert len(google.calls) == 1

    # Confirm user prompt sent to AI contains authoritative match figures.
    prompt_data = json.loads(google.calls[0].user_prompt)
    assert prompt_data["runs"] == 12
    assert prompt_data["wickets"] == 1

    # Repeated completion event is strictly idempotent (zero duplicate AI calls).
    res2 = asyncio.run(mgr.generate_summary("g2-main", 1, 1))
    assert res2 is None
    assert len(google.calls) == 1

    # Simulate service restart: new manager + fresh session still sees persisted summary without re-calling AI.
    mgr_restarted = InningsSummaryManager(Session, MatchWebSocketHub(), gw)
    assert asyncio.run(mgr_restarted.generate_summary("g2-main", 1, 1)) is None
    assert len(google.calls) == 1
    persisted = get_innings_summary(db, "g2-main", 1, 1)
    assert persisted is not None and persisted["status"] == "ready"
    assert len(db.execute(select(InningsSummary)).scalars().all()) == 1

    # REST API verification
    def _override_db():
        s = Session()
        try:
            yield s
        finally:
            s.close()

    prev = dict(app.dependency_overrides)
    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        r_ok = client.get("/api/matches/g2-main/innings-summary?innings=1&cycle=1")
        assert r_ok.status_code == 200
        body = r_ok.json()
        assert body["status"] == "ready"
        assert len(body["highlights"]) == 3
        assert body["cycle_number"] == 1
        assert body["innings"] == 1

        # Innings 2 not started -> pending (no fabrication).
        r_inn2 = client.get("/api/matches/g2-main/innings-summary?innings=2&cycle=1")
        assert r_inn2.status_code == 200
        assert r_inn2.json()["status"] == "pending"
        assert r_inn2.json()["highlights"] == []

        # Different cycle without summary -> pending/unavailable, never leaks cycle 1!
        r_c2 = client.get("/api/matches/g2-main/innings-summary?innings=1&cycle=2")
        assert r_c2.status_code == 200
        assert r_c2.json()["overview"] is None

        # Unknown match -> 404; invalid innings -> 422.
        assert client.get("/api/matches/missing/innings-summary?innings=1").status_code == 404
        assert client.get("/api/matches/g2-main/innings-summary?innings=3").status_code == 422
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(prev)


def test_summary_failure_and_malformed_output_never_fabricate(db_env):
    db, Session = db_env
    _complete_one_over_innings(db, "g2-fail")

    # Both providers exhausted/failing -> unavailable, overview None, highlights [].
    google_down = FakeAdapter(
        "google",
        behaviors=[
            NormalizedAIError("429", category="rate_limit", provider="google", retryable=True, http_status=429)
        ],
    )
    groq_down = FakeAdapter(
        "groq",
        behaviors=[
            NormalizedAIError("429", category="rate_limit", provider="groq", retryable=True, http_status=429)
        ],
    )
    mgr = InningsSummaryManager(Session, MatchWebSocketHub(), _build_gateway(google_down, groq_down))
    res = asyncio.run(mgr.generate_summary("g2-fail", 1, 1))
    assert res is not None
    assert res["status"] == "unavailable"
    assert res["overview"] is None
    assert res["highlights"] == []

    # Malformed output (only 2 highlights) -> unavailable, never padded to 3.
    _complete_one_over_innings(db, "g2-badjson")
    google_bad = FakeAdapter(
        "google",
        behaviors=[
            AIResponse(
                text=json.dumps({"overview": "Half done", "highlights": ["One", "Two"]}),
                provider="google",
                model="gemini-3.1-flash-lite",
                input_tokens=50,
                output_tokens=20,
                total_tokens=70,
            )
        ],
    )
    mgr_bad = InningsSummaryManager(Session, MatchWebSocketHub(), _build_gateway(google_bad, FakeAdapter("groq")))
    res_bad = asyncio.run(mgr_bad.generate_summary("g2-badjson", 1, 1))
    assert res_bad is not None
    assert res_bad["status"] == "unavailable"
    assert res_bad["overview"] is None
    assert res_bad["highlights"] == []


def test_priority_protection_and_non_blocking_simulator(db_env):
    assert TASK_PRIORITY["innings_summary"] == 1
    assert TASK_PRIORITY["innings_summary"] < TASK_PRIORITY["ask"] < TASK_PRIORITY["moderation"]

    _, Session = db_env

    # Slow provider must NOT stall simulator ball persistence or WS broadcast.
    async def slow_generate(req: AIRequest) -> AIResponse:
        await asyncio.sleep(0.35)
        return AIResponse(
            text=json.dumps({"overview": "Slow ok.", "highlights": ["H1", "H2", "H3"]}),
            provider="google",
            model=req.model,
            input_tokens=50,
            output_tokens=30,
            total_tokens=80,
        )

    google_slow = FakeAdapter("google", behaviors=[slow_generate])
    gw = _build_gateway(google_slow, FakeAdapter("groq"))
    hub = MatchWebSocketHub()
    mgr = InningsSummaryManager(Session, hub, gw)
    sim = DemoSimulator(
        session_factory=Session,
        hub=hub,
        match_id="g2-sim",
        total_overs=1,
        interval_seconds=0.05,
        seed=11,
        innings_summary_manager=mgr,
    )

    async def _run():
        t0 = time.monotonic()
        reached_break = False
        for _ in range(15):
            step = await sim.step_once()
            if step and step.match_dict and step.match_dict["status"] == "innings_break":
                reached_break = True
                break
        elapsed = time.monotonic() - t0
        assert reached_break is True
        # Simulator completes step immediately without waiting 0.35s for slow AI summary.
        assert elapsed < 0.32
        # Let background task finish cleanly.
        await asyncio.sleep(0.5)
        assert len(google_slow.calls) == 1

    asyncio.run(_run())
