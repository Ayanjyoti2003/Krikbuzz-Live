import asyncio
import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import app
from app.services.ai_provider import (
    AIMissingCredentialsError,
    AIQuotaCoordinator,
    AIRateLimitError,
    AITimeoutError,
    GroqAIProvider,
    parse_retry_after,
)
from app.services.commentary_worker import CommentaryWorker, should_generate_ai_commentary
from app.services.match_context import build_match_context
from app.services.match_service import ensure_match, get_balls_since, record_delivery
from app.services.moderation import moderate_chat_message
from app.services.scoring import DeliveryInput
from app.services.ws_hub import MatchWebSocketHub


class MockAIProvider:
    def __init__(self, response: str = "", error: Exception | None = None, model: str = "mock-groq"):
        self._response = response
        self._error = error
        self._model = model
        self.calls: list[dict] = []

    @property
    def is_configured(self) -> bool:
        return True

    @property
    def model_name(self) -> str:
        return self._model

    async def complete(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        temperature: float = 0.2,
        max_tokens: int = 256,
        json_mode: bool = False,
        priority: str = "ask",
    ) -> str:
        self.calls.append(
            {
                "system_prompt": system_prompt,
                "user_prompt": user_prompt,
                "temperature": temperature,
                "max_tokens": max_tokens,
                "json_mode": json_mode,
                "priority": priority,
            }
        )
        if self._error is not None:
            raise self._error
        return self._response


class CaptureWebSocket:
    def __init__(self):
        self.messages: list[dict] = []

    async def send_json(self, data: dict) -> None:
        self.messages.append(data)


@pytest.fixture()
def ai_env():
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
    hub = MatchWebSocketHub()
    app.state.ws_hub = hub

    db = factory()
    try:
        ensure_match(db, "demo", "Team A", "Team B", total_overs=5)
        b1, m1 = record_delivery(db, "demo", DeliveryInput(batter="R. Sharma", bowler="M. Siraj", batter_runs=4))
        b2, m2 = record_delivery(
            db, "demo", DeliveryInput(batter="R. Sharma", bowler="M. Siraj", is_wicket=True, dismissal_type="bowled")
        )
    finally:
        db.close()

    try:
        yield factory, hub, (b1, m1), (b2, m2)
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def test_commentary_worker_persists_and_emits_ws_event(ai_env):
    factory, hub, (b1, m1), _ = ai_env
    provider = MockAIProvider(response="Cracking cover drive for four by R. Sharma off M. Siraj!")
    worker = CommentaryWorker(factory, hub, provider, maxsize=8, commentary_mode="all")

    async def run():
        ws = CaptureWebSocket()
        async def empty():
            return []
        sub = await hub.register_and_replay("demo", ws, since=0, fetch_history=empty)
        assert worker.enqueue_ball(b1, m1) is True
        await worker.start()
        try:
            for _ in range(50):
                if ws.messages:
                    break
                await asyncio.sleep(0.02)
            await hub.wait_until_drained(sub)
        finally:
            await worker.stop()
            await hub.shutdown()

        assert len(ws.messages) == 1
        evt = ws.messages[0]
        assert evt["type"] == "commentary"
        assert evt["seq"] == b1["seq"]
        assert evt["source"] == "groq"
        assert evt["model"] == "mock-groq"
        assert "R. Sharma" in evt["commentary"]

    asyncio.run(run())

    # Persisted and exposed through match balls query.
    db = factory()
    try:
        balls = get_balls_since(db, "demo", since=0)
        assert balls[0]["ai_commentary"] == "Cracking cover drive for four by R. Sharma off M. Siraj!"
        assert balls[0]["commentary_source"] == "groq"
    finally:
        db.close()


def test_commentary_missing_credentials_and_timeout_use_fallback(ai_env):
    factory, hub, (b1, m1), (b2, m2) = ai_env

    async def run():
        unconfigured = GroqAIProvider(api_key="", timeout_seconds=1.0)
        w1 = CommentaryWorker(factory, hub, unconfigured, maxsize=4, commentary_mode="all")
        w1.enqueue_ball(b1, m1)
        await w1.start()
        try:
            await asyncio.sleep(0.05)
        finally:
            await w1.stop()

        timeout_provider = MockAIProvider(error=AITimeoutError("timed out"))
        w2 = CommentaryWorker(factory, hub, timeout_provider, maxsize=4, commentary_mode="all")
        w2.enqueue_ball(b2, m2)
        await w2.start()
        try:
            await asyncio.sleep(0.05)
        finally:
            await w2.stop()

    asyncio.run(run())

    db = factory()
    try:
        balls = get_balls_since(db, "demo", since=0)
        assert balls[0]["commentary_source"] == "fallback"
        assert "FOUR" in balls[0]["ai_commentary"]
        assert balls[1]["commentary_source"] == "fallback"
        assert "WICKET" in balls[1]["ai_commentary"]
    finally:
        db.close()


def test_ask_the_match_grounded_context_and_fallback(ai_env):
    factory, _, _, _ = ai_env
    provider = MockAIProvider(response="R. Sharma is the top scorer with 4 runs off 2 balls.")
    app.state.ai_provider = provider
    client = TestClient(app)

    r = client.post("/api/matches/demo/ask", json={"question": "Who is the top scorer?"})
    assert r.status_code == 200
    assert "R. Sharma" in r.json()["answer"]

    # Verify verified DB stats were supplied to the LLM (not invented).
    assert len(provider.calls) == 1
    sent = provider.calls[0]["user_prompt"]
    assert '"top_scorer"' in sent
    assert '"runs": 4' in sent
    assert '"name": "R. Sharma"' in sent

    # Test missing credentials fallback still answers from PostgreSQL truthfully.
    app.state.ai_provider = MockAIProvider(error=AIMissingCredentialsError("no key"))
    r2 = client.post("/api/matches/demo/ask", json={"question": "Who is the top scorer?"})
    assert r2.status_code == 200
    assert "R. Sharma" in r2.json()["answer"]
    assert "4 runs" in r2.json()["answer"]

    # Unrelated question when AI unavailable explicitly says unavailable.
    r3 = client.post("/api/matches/demo/ask", json={"question": "What is the capital of France?"})
    assert r3.status_code == 200
    assert "unavailable" in r3.json()["answer"].lower()

    # Unknown match -> 404.
    assert client.post("/api/matches/nope/ask", json={"question": "Score?"}).status_code == 404


def test_ask_context_marks_empty_match_unavailable():
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    db = factory()
    try:
        ensure_match(db, "empty", "Team A", "Team B", total_overs=5)
        ctx = build_match_context(db, "empty")
        assert ctx["top_scorer"] is None
        assert ctx["leading_wicket_taker"] is None
        assert ctx["total_deliveries_recorded"] == 0
    finally:
        db.close()
        engine.dispose()


def test_moderation_approves_rejects_and_fails_closed():
    async def run():
        ok_provider = MockAIProvider(
            response=json.dumps({"allowed": True, "reason": "Clean cheering", "categories": []})
        )
        d_ok = await moderate_chat_message("What a six!!", ok_provider)
        assert d_ok.allowed is True
        assert d_ok.status == "approved"

        bad_provider = MockAIProvider(
            response=json.dumps({"allowed": False, "reason": "Abusive language", "categories": ["abuse"]})
        )
        d_bad = await moderate_chat_message("abusive threat text", bad_provider)
        assert d_bad.allowed is False
        assert d_bad.status == "rejected"
        assert "abuse" in d_bad.categories

        down_provider = MockAIProvider(error=AITimeoutError("timeout"))
        d_down = await moderate_chat_message("hello", down_provider)
        assert d_down.allowed is False
        assert d_down.status == "unavailable"

        malformed_provider = MockAIProvider(response="not json at all")
        d_mal = await moderate_chat_message("hello", malformed_provider)
        assert d_mal.allowed is False
        assert d_mal.status == "unavailable"

    asyncio.run(run())


def test_quota_coordinator_priority_and_429_cooldown():
    quota = AIQuotaCoordinator(
        rpm_limit=5,
        reserved_for_high_priority=2,
        reserved_for_moderation=1,
        default_cooldown_seconds=12.0,
    )
    # Commentary gets slots 1, 2, 3 (leaves 2 reserved for ask/moderation).
    quota.try_acquire("commentary", now=100.0)
    quota.try_acquire("commentary", now=101.0)
    quota.try_acquire("commentary", now=102.0)

    # 4th commentary call rejected to preserve headroom for ask/moderation.
    with pytest.raises(AIRateLimitError):
        quota.try_acquire("commentary", now=103.0)

    # Ask gets slot 4 (leaves 1 reserved for moderation).
    quota.try_acquire("ask", now=103.0)
    with pytest.raises(AIRateLimitError):
        quota.try_acquire("ask", now=104.0)

    # Moderation gets final reserved slot 5!
    quota.try_acquire("moderation", now=104.0)
    with pytest.raises(AIRateLimitError):
        quota.try_acquire("moderation", now=105.0)

    # Provider 429 cooldown blocks all tiers immediately (no retry storm) until elapsed.
    applied = quota.record_rate_limit(retry_after=8.0, now=200.0)
    assert applied == 8.0
    assert quota.cooldown_remaining(now=203.0) == pytest.approx(5.0)
    with pytest.raises(AIRateLimitError):
        quota.try_acquire("moderation", now=203.0)
    # After cooldown + 60s window expires, slots reopen cleanly.
    quota.try_acquire("commentary", now=270.0)


def test_daily_commentary_cap_preserves_moderation_quota():
    quota = AIQuotaCoordinator(
        rpm_limit=10,
        reserved_for_high_priority=2,
        reserved_for_moderation=1,
        max_commentary_calls_per_day=2,
    )
    quota.try_acquire("commentary", now=10.0)
    quota.try_acquire("commentary", now=80.0)
    # Even in a brand-new minute, daily commentary cap blocks commentary...
    with pytest.raises(AIRateLimitError):
        quota.try_acquire("commentary", now=200.0)
    # ...while Ask and moderation remain unblocked!
    quota.try_acquire("ask", now=200.0)
    quota.try_acquire("moderation", now=200.0)


def test_parse_retry_after_header():
    class FakeResp:
        headers = {"Retry-After": "12.5"}

    class FakeExc(Exception):
        response = FakeResp()

    assert parse_retry_after(FakeExc()) == 12.5
    assert parse_retry_after(Exception("no headers")) is None


def test_selective_commentary_highlights_mode(ai_env):
    factory, hub, (b_four, m_four), (b_wicket, m_wicket) = ai_env
    routine_ball = {**b_four, "id": "00000000-0000-0000-0000-000000000099", "seq": 99, "batter_runs": 1, "total_runs": 1, "is_wicket": False, "is_legal_delivery": True}
    routine_match = {**m_four, "legal_balls": 1, "status": "live"}
    over_end_match = {**m_four, "legal_balls": 6, "status": "live"}
    break_match = {**m_four, "legal_balls": 5, "status": "innings_break"}

    assert should_generate_ai_commentary(routine_ball, routine_match, mode="highlights") is False
    assert should_generate_ai_commentary(b_four, m_four, mode="highlights") is True
    assert should_generate_ai_commentary(b_wicket, m_wicket, mode="highlights") is True
    assert should_generate_ai_commentary(routine_ball, over_end_match, mode="highlights") is True
    assert should_generate_ai_commentary(routine_ball, break_match, mode="highlights") is True
    assert should_generate_ai_commentary(routine_ball, routine_match, mode="highlights", routine_sample_every=99) is True
    assert should_generate_ai_commentary(b_wicket, m_wicket, mode="off") is False
    assert should_generate_ai_commentary(routine_ball, routine_match, mode="all") is True

    # Ensure worker calls Groq ONLY for highlight balls and uses fallback for routine balls.
    provider = MockAIProvider(response="Highlight commentary!")
    worker = CommentaryWorker(factory, hub, provider, maxsize=8, commentary_mode="highlights")

    async def run():
        from app.services.commentary_worker import CommentaryJob
        res_routine = await worker.process_job(CommentaryJob(ball_dict={**b_four, "batter_runs": 1, "is_wicket": False}, match_dict=routine_match))
        assert res_routine["source"] == "fallback"
        assert len(provider.calls) == 0

        res_wicket = await worker.process_job(CommentaryJob(ball_dict=b_wicket, match_dict=m_wicket))
        assert res_wicket["source"] == "groq"
        assert len(provider.calls) == 1
        assert provider.calls[0]["priority"] == "commentary"

    asyncio.run(run())
