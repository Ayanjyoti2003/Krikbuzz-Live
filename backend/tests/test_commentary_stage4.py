"""Mocked Stage 4 tests for hybrid commentary integration (zero live API tokens)."""

from __future__ import annotations

import asyncio
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models.features import BallCommentary
from app.services.ai.circuit_breaker import CircuitBreakerRegistry
from app.services.ai.gateway import AIGateway
from app.services.ai.provider_interface import AIRequest, AIResponse, NormalizedAIError
from app.services.ai.quota_manager import AtomicQuotaManager, ModelQuotaPolicy
from app.services.ai.task_router import (
    CommentaryDedupCache,
    TaskTokenBudget,
    build_default_routes,
)
from app.services.ai.usage_tracker import InMemoryUsageTracker
from app.services.commentary_worker import (
    CommentaryJob,
    CommentaryPriority,
    CommentaryWorker,
    PriorityCommentaryQueue,
    build_fallback_commentary,
    classify_commentary_event,
)
from app.services.match_service import ensure_match, get_balls_since, record_delivery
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
                text=f"Crisp commentary from {self._name}:{request.model}.",
                provider=self._name,  # type: ignore[arg-type]
                model=request.model,
                input_tokens=80,
                output_tokens=16,
                total_tokens=96,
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
    groq_rpm: int = 5,
    groq_daily: int = 60,
    transient_retries: int = 0,
) -> AIGateway:
    policies = [
        ModelQuotaPolicy(
            provider="google",
            model="gemini-3.1-flash-lite",
            app_rpm_limit=gemini_rpm,
            app_daily_limit=gemini_daily,
            reserved_for_high_priority=2,
            reserved_for_moderation=1,
            provider_rpm_limit=15,
            provider_rpd_limit=None,
            provider_tpm_limit=250_000,
        ),
        ModelQuotaPolicy(
            provider="groq",
            model="openai/gpt-oss-20b",
            app_rpm_limit=groq_rpm,
            app_daily_limit=groq_daily,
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
        commentary_dedup=CommentaryDedupCache(),
        transient_retries_per_provider=transient_retries,
        sleep_fn=_no_sleep,
    )


@pytest.fixture()
def env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    db = factory()
    try:
        ensure_match(db, "demo", "Team A", "Team B", total_overs=2)
    finally:
        db.close()
    hub = MatchWebSocketHub()
    try:
        yield factory, hub
    finally:
        engine.dispose()


def test_event_classification_priorities():
    dot = {"batter_runs": 0, "total_runs": 0, "is_wicket": False, "is_legal_delivery": True}
    single = {"batter_runs": 1, "total_runs": 1, "is_wicket": False, "is_legal_delivery": True}
    four = {"batter_runs": 4, "total_runs": 4, "is_wicket": False, "is_legal_delivery": True}
    six = {"batter_runs": 6, "total_runs": 6, "is_wicket": False, "is_legal_delivery": True}
    wkt = {"batter_runs": 0, "total_runs": 0, "is_wicket": True, "is_legal_delivery": True}

    assert classify_commentary_event(dot, {"status": "live", "runs": 10, "legal_balls": 1})[0] == CommentaryPriority.NORMAL
    assert classify_commentary_event(single, {"status": "live", "runs": 11, "legal_balls": 2})[0] == CommentaryPriority.NORMAL
    assert classify_commentary_event(dot, {"status": "live", "runs": 12, "legal_balls": 6}) == (CommentaryPriority.MEDIUM, "end_of_over")
    assert classify_commentary_event(single, {"status": "live", "innings": 2, "target": 100, "runs": 90, "total_overs": 20, "legal_balls": 110}) == (CommentaryPriority.MEDIUM, "close_chase")
    assert classify_commentary_event(four, {"status": "live", "runs": 20, "legal_balls": 3}) == (CommentaryPriority.HIGH, "four")
    assert classify_commentary_event(six, {"status": "live", "runs": 26, "legal_balls": 4}) == (CommentaryPriority.HIGH, "six")
    assert classify_commentary_event(single, {"status": "live", "runs": 50, "legal_balls": 25}) == (CommentaryPriority.HIGH, "team_milestone")
    assert classify_commentary_event(wkt, {"status": "live", "runs": 26, "legal_balls": 5}) == (CommentaryPriority.HIGHEST, "wicket")
    assert classify_commentary_event(dot, {"status": "innings_break", "runs": 120, "legal_balls": 120}) == (CommentaryPriority.HIGHEST, "innings_completed")
    assert classify_commentary_event(dot, {"status": "completed", "runs": 121, "legal_balls": 118}) == (CommentaryPriority.HIGHEST, "match_completed")


def test_routine_delivery_uses_deterministic_only_and_boundaries_use_gemini(env):
    factory, hub = env
    db = factory()
    try:
        b_single, m_single = record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=1))
        b_four, m_four = record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=4))
        b_wkt, m_wkt = record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", is_wicket=True, dismissal_type="bowled"))
    finally:
        db.close()

    google = FakeAdapter("google")
    groq = FakeAdapter("groq")
    gw = _build_gateway(google, groq)
    worker = CommentaryWorker(factory, hub, ai_gateway=gw, commentary_mode="highlights")

    async def run():
        ev1 = await worker.process_job(CommentaryJob(b_single, m_single))
        assert ev1["source"] == "fallback"
        assert ev1["commentary"] == build_fallback_commentary(b_single)
        assert len(google.calls) == 0

        ev2 = await worker.process_job(CommentaryJob(b_four, m_four))
        assert ev2["source"] == "groq"  # DB constraint preserved
        assert ev2["model"] == "google:gemini-3.1-flash-lite"
        assert len(google.calls) == 1

        ev3 = await worker.process_job(CommentaryJob(b_wkt, m_wkt))
        assert ev3["source"] == "groq"
        assert ev3["model"] == "google:gemini-3.1-flash-lite"
        assert len(google.calls) == 2

    asyncio.run(run())

    # Verify API response shape stays compatible and matched exact seq.
    db = factory()
    try:
        balls = get_balls_since(db, "demo", since=0)
        assert len(balls) == 3
        assert balls[0]["seq"] == 1 and balls[0]["commentary_source"] == "fallback"
        assert balls[1]["seq"] == 2 and balls[1]["commentary_source"] == "groq"
        assert balls[2]["seq"] == 3 and balls[2]["commentary_source"] == "groq"
    finally:
        db.close()


def test_gemini_failure_falls_back_to_groq_and_both_unavailable_keep_deterministic(env):
    factory, hub = env
    db = factory()
    try:
        b1, m1 = record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=6))
        b2, m2 = record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=4))
    finally:
        db.close()

    google = FakeAdapter("google", behaviors=[NormalizedAIError("429", category="rate_limit", provider="google", retryable=True, http_status=429, retry_after=30.0)])
    groq = FakeAdapter("groq")
    gw = _build_gateway(google, groq)
    worker = CommentaryWorker(factory, hub, ai_gateway=gw)

    async def run():
        ev1 = await worker.process_job(CommentaryJob(b1, m1))
        assert ev1["source"] == "groq"
        assert ev1["model"] == "groq:openai/gpt-oss-20b"

        # Now exhaust both providers -> deterministic preserved.
        gw_down = _build_gateway(FakeAdapter("google", configured=False), FakeAdapter("groq", configured=False))
        w2 = CommentaryWorker(factory, hub, ai_gateway=gw_down)
        ev2 = await w2.process_job(CommentaryJob(b2, m2))
        assert ev2["source"] == "fallback"
        assert ev2["commentary"] == build_fallback_commentary(b2)

    asyncio.run(run())


def test_duplicate_commentary_never_calls_ai_twice(env):
    factory, hub = env
    db = factory()
    try:
        b1, m1 = record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=4))
    finally:
        db.close()

    google = FakeAdapter("google")
    gw = _build_gateway(google, FakeAdapter("groq"))
    worker = CommentaryWorker(factory, hub, ai_gateway=gw)

    async def run():
        ev1 = await worker.process_job(CommentaryJob(b1, m1))
        ev2 = await worker.process_job(CommentaryJob(b1, m1))
        assert ev1["commentary"] == ev2["commentary"]
        assert len(google.calls) == 1

    asyncio.run(run())

    db = factory()
    try:
        assert db.query(BallCommentary).count() == 1
    finally:
        db.close()


def test_priority_queue_evicts_low_priority_and_preserves_wickets():
    q = PriorityCommentaryQueue(maxsize=2)
    over_job = CommentaryJob({"seq": 1}, {}, CommentaryPriority.MEDIUM, "end_of_over")
    four_job = CommentaryJob({"seq": 2}, {}, CommentaryPriority.HIGH, "four")
    wkt_job = CommentaryJob({"seq": 3}, {}, CommentaryPriority.HIGHEST, "wicket")

    assert q.push(over_job) == (True, False)
    assert q.push(four_job) == (True, False)
    # Queue full -> wicket evicts MEDIUM end_of_over, keeps HIGH four!
    assert q.push(wkt_job) == (True, True)
    # Another MEDIUM job cannot evict HIGH/HIGHEST.
    assert q.push(CommentaryJob({"seq": 4}, {}, CommentaryPriority.MEDIUM, "end_of_over")) == (False, False)

    assert q.pop_nowait().ball_dict["seq"] == 3  # wicket first!
    assert q.pop_nowait().ball_dict["seq"] == 2  # four second!
    assert q.pop_nowait() is None
    assert q.stats()["dropped"] == 2
    assert q.stats()["evicted"] == 1


def test_commentary_never_blocks_simulator_ball_persistence_or_ws(env):
    factory, hub = env

    async def slow_google(_req):
        await asyncio.sleep(5.0)
        return AIResponse(text="slow", provider="google", model="gemini-3.1-flash-lite")

    gw = _build_gateway(FakeAdapter("google", behaviors=[slow_google]), FakeAdapter("groq"))
    worker = CommentaryWorker(factory, hub, ai_gateway=gw)
    sim = DemoSimulator(factory, hub, "demo", "Team A", "Team B", total_overs=2, commentary_worker=worker)

    async def run():
        t0 = time.monotonic()
        res = await sim.step_once()
        elapsed = time.monotonic() - t0
        assert res is not None and res.kind == "ball"
        assert elapsed < 1.0  # Never waited on the 5s AI call!

    asyncio.run(run())


def test_timed_out_request_does_not_refund_provider_capacity(env):
    factory, hub = env
    db = factory()
    try:
        b1, m1 = record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=6))
    finally:
        db.close()

    google = FakeAdapter("google", behaviors=[NormalizedAIError("timeout", category="timeout", provider="google", retryable=True)])
    groq = FakeAdapter("groq")
    gw = _build_gateway(google, groq, gemini_rpm=3, transient_retries=0)
    worker = CommentaryWorker(factory, hub, ai_gateway=gw)

    asyncio.run(worker.process_job(CommentaryJob(b1, m1)))
    snap = gw.quota_manager.snapshot()["google:gemini-3.1-flash-lite"]
    # Request count MUST stay consumed even though the call timed out.
    assert snap["app_budget"]["rpm_used"] == 1
    assert snap["app_budget"]["daily_used"] == 1


def test_quota_exhaustion_preserves_deterministic_and_priority_under_concurrency(env):
    factory, hub = env
    gw = _build_gateway(FakeAdapter("google"), FakeAdapter("groq"), gemini_rpm=3, groq_rpm=1)

    def try_commentary(_i: int) -> bool:
        try:
            gw.quota_manager.reserve(
                provider="google",
                model="gemini-3.1-flash-lite",
                task_type="commentary",
                priority=1,
                estimated_tokens=100,
            )
            return True
        except Exception:
            return False

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(try_commentary, range(10)))

    # Gemini RPM=3 with 2 reserved for Ask/Moderation -> strictly 1 commentary slot.
    assert results.count(True) == 1
    # Ask still succeeds using reserved headroom!
    gw.quota_manager.reserve(
        provider="google",
        model="gemini-3.1-flash-lite",
        task_type="ask",
        priority=2,
        estimated_tokens=100,
    )
    # Moderation still succeeds using final reserved slot!
    gw.quota_manager.reserve(
        provider="google",
        model="gemini-3.1-flash-lite",
        task_type="moderation",
        priority=3,
        estimated_tokens=100,
    )
