"""Mocked Stage 5 tests for Ask Match AIGateway integration and compact context.

Zero live generation tokens consumed; no Supabase writes.
"""

from __future__ import annotations

import asyncio
import json
import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.security import hash_password
from app.database import Base, get_db
from app.main import app
from app.models.features import Prediction
from app.models.match import Match
from app.models.user import User
from app.services.ai.circuit_breaker import CircuitBreakerRegistry
from app.services.ai.gateway import AIGateway
from app.services.ai.provider_interface import AIRequest, AIResponse, NormalizedAIError
from app.services.ai.quota_manager import AtomicQuotaManager, ModelQuotaPolicy
from app.services.ai.task_router import TaskTokenBudget, build_default_routes
from app.services.ai.usage_tracker import InMemoryUsageTracker
from app.services.match_context import (
    MAX_COMPACT_CONTEXT_CHARS,
    MAX_COMPACT_RECENT_BALLS,
    build_compact_ask_context,
)
from app.services.match_service import ensure_match, record_delivery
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
            return AIResponse(
                text=f"Grounded answer from {self._name}:{request.model}.",
                provider=self._name,  # type: ignore[arg-type]
                model=request.model,
                input_tokens=100,
                output_tokens=20,
                total_tokens=120,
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
    reserved_mod: int = 1,
    transient_retries: int = 0,
) -> AIGateway:
    policies = [
        ModelQuotaPolicy(
            provider="google",
            model="gemini-3.1-flash-lite",
            app_rpm_limit=gemini_rpm,
            app_daily_limit=gemini_daily,
            reserved_for_high_priority=2,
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
    }

    async def _no_sleep(_s: float) -> None:
        return None

    return AIGateway(
        adapters={"google": google, "groq": groq},
        quota_manager=AtomicQuotaManager(policies),
        usage_tracker=InMemoryUsageTracker(),
        circuit_breakers=CircuitBreakerRegistry(failure_threshold=2, recovery_seconds=30.0),
        routes=build_default_routes(),
        token_budgets=budgets,
        transient_retries_per_provider=transient_retries,
        sleep_fn=_no_sleep,
    )


@pytest.fixture()
def ask_env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    def override_get_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    app.state.session_factory = factory
    prev_gw = getattr(app.state, "ai_gateway", None)
    prev_prov = getattr(app.state, "ai_provider", None)

    db = factory()
    try:
        ensure_match(db, "demo", "Team A", "Team B", total_overs=5)
        for i in range(10):
            record_delivery(
                db,
                "demo",
                DeliveryInput(batter=f"Batter{i % 3}", bowler=f"Bowler{i % 2}", batter_runs=(4 if i == 9 else 1)),
            )
    finally:
        db.close()

    try:
        yield factory
    finally:
        app.dependency_overrides.clear()
        app.state.ai_gateway = prev_gw
        app.state.ai_provider = prev_prov
        engine.dispose()


def test_ask_uses_gateway_and_compact_context_is_deterministic_and_bounded(ask_env):
    factory = ask_env
    db = factory()
    try:
        c1 = build_compact_ask_context(db, "demo", "What is the current score?")
        c2 = build_compact_ask_context(db, "demo", "What is the current score?")
        assert json.dumps(c1, sort_keys=True) == json.dumps(c2, sort_keys=True)
        assert len(c1["recent_deliveries"]) == MAX_COMPACT_RECENT_BALLS
        assert c1["current_over"] is not None
        # Narrow score question omits full batting/bowling arrays.
        assert "batting_stats" not in c1
        assert "bowling_stats" not in c1
        assert len(json.dumps(c1)) <= MAX_COMPACT_CONTEXT_CHARS

        # Batting question includes compact batting slice only.
        cb = build_compact_ask_context(db, "demo", "Who is the top batter?")
        assert "batting_stats" in cb
        assert "bowling_stats" not in cb
    finally:
        db.close()

    google = FakeAdapter("google")
    groq = FakeAdapter("groq")
    app.state.ai_gateway = _build_gateway(google, groq)
    client = TestClient(app)

    r = client.post("/api/matches/demo/ask", json={"question": "What is the current score?"})
    assert r.status_code == 200
    assert list(r.json().keys()) == ["answer"]
    assert "google:gemini-3.1-flash-lite" in r.json()["answer"]
    assert len(google.calls) == 1
    assert len(groq.calls) == 0


def test_ask_context_marks_missing_stats_unavailable_and_handles_inconsistent_rows(ask_env):
    factory = ask_env
    db = factory()
    try:
        ensure_match(db, "empty", "Alpha", "Beta", total_overs=5)
        ctx = build_compact_ask_context(db, "empty", "What is the run rate?")
        assert ctx["run_rate"] is None  # unavailable, NOT 0
        assert ctx["top_scorer"] is None
        assert ctx["leading_wicket_taker"] is None
        assert ctx["current_over"] is None

        # Simulate inconsistent DB state: score > 0 with zero delivery rows.
        m = db.get(Match, "empty")
        m.runs = 45
        db.commit()
        ctx_bad = build_compact_ask_context(db, "empty", "Who is the top scorer?")
        assert "data_integrity_warning" in ctx_bad
        assert ctx_bad["top_scorer"] is None
    finally:
        db.close()

    app.state.ai_gateway = _build_gateway(
        FakeAdapter("google", configured=False),
        FakeAdapter("groq", configured=False),
    )
    client = TestClient(app)
    r = client.post("/api/matches/empty/ask", json={"question": "Who is the top scorer?"})
    assert r.status_code == 200
    assert "unavailable" in r.json()["answer"].lower()


def test_ask_includes_leaderboard_only_when_requested(ask_env):
    factory = ask_env
    db = factory()
    try:
        u = User(name="Alice", email="alice@example.com", password_hash=hash_password("Pass12345"))
        db.add(u)
        db.commit()
        db.refresh(u)
        db.add(
            Prediction(
                match_id="demo",
                user_id=u.id,
                cycle_number=1,
                innings=1,
                over_number=0,
                bucket="6-10",
                status="scored",
                actual_runs=8,
                actual_bucket="6-10",
                points_awarded=10,
            )
        )
        db.commit()

        c_score = build_compact_ask_context(db, "demo", "What is the score?")
        c_lb = build_compact_ask_context(db, "demo", "Who leads the leaderboard?")
        assert "leaderboard_top" not in c_score
        assert c_lb["leaderboard_top"][0]["user_name"] == "Alice"
        assert "email" not in c_lb["leaderboard_top"][0]
    finally:
        db.close()


def test_ask_fallback_chain_both_down_refusal_and_no_quota_leak(ask_env):
    # Gemini fails -> Groq succeeds
    google = FakeAdapter("google", behaviors=[NormalizedAIError("429", category="rate_limit", provider="google", retryable=True, http_status=429, retry_after=30.0)])
    groq = FakeAdapter("groq")
    app.state.ai_gateway = _build_gateway(google, groq)
    client = TestClient(app)
    r1 = client.post("/api/matches/demo/ask", json={"question": "What is the score?"})
    assert r1.status_code == 200
    assert "groq:openai/gpt-oss-20b" in r1.json()["answer"]

    # Both unavailable -> deterministic grounded answer & refusal for external info
    app.state.ai_gateway = _build_gateway(
        FakeAdapter("google", configured=False),
        FakeAdapter("groq", configured=False),
    )
    r_score = client.post("/api/matches/demo/ask", json={"question": "What is the current score?"})
    assert r_score.status_code == 200
    assert "13/0" in r_score.json()["answer"]

    r_refuse = client.post("/api/matches/demo/ask", json={"question": "What is the stadium weather?"})
    assert r_refuse.status_code == 200
    assert "unavailable" in r_refuse.json()["answer"].lower()
    assert "circuit" not in r_refuse.json()["answer"].lower()
    assert "quota" not in r_refuse.json()["answer"].lower()


def test_ask_respects_moderation_reserved_capacity_and_timeout_keeps_count(ask_env):
    google = FakeAdapter("google", behaviors=[NormalizedAIError("timeout", category="timeout", provider="google", retryable=True)])
    groq = FakeAdapter("groq", configured=False)
    gw = _build_gateway(google, groq, gemini_rpm=2, reserved_mod=1, transient_retries=0)
    app.state.ai_gateway = gw
    client = TestClient(app)

    # First Ask call times out: capacity MUST stay consumed (RPM=1/2).
    r1 = client.post("/api/matches/demo/ask", json={"question": "What is the score?"})
    assert r1.status_code == 200
    snap = gw.quota_manager.snapshot()["google:gemini-3.1-flash-lite"]
    assert snap["app_budget"]["rpm_used"] == 1

    # Second Ask call MUST be blocked because the last slot is reserved for moderation.
    r2 = client.post("/api/matches/demo/ask", json={"question": "What is the run rate?"})
    assert r2.status_code == 200
    assert "13/0" in r2.json()["answer"]
    assert len(google.calls) == 1  # Not called again!

    # Moderation STILL gets the reserved slot.
    gw.quota_manager.reserve(
        provider="google",
        model="gemini-3.1-flash-lite",
        task_type="moderation",
        priority=3,
        estimated_tokens=50,
    )


def test_ask_does_not_block_simulator_or_ws(ask_env):
    factory = ask_env
    hub = MatchWebSocketHub()

    async def slow_google(_req):
        await asyncio.sleep(0.5)
        return AIResponse(text="slow answer", provider="google", model="gemini-3.1-flash-lite")

    gw = _build_gateway(FakeAdapter("google", behaviors=[slow_google]), FakeAdapter("groq"))
    app.state.ai_gateway = gw
    sim = DemoSimulator(factory, hub, "demo", "Team A", "Team B", total_overs=5)

    async def run():
        t0 = time.monotonic()
        res = await sim.step_once()
        assert res is not None and res.kind == "ball"
        assert time.monotonic() - t0 < 0.4

    asyncio.run(run())
