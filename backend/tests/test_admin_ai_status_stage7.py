"""Mocked Stage 7 tests for GET /api/admin/ai/status.

Covers all 17 requirements with zero live provider calls, zero generation tokens,
and zero writes to Supabase.
"""

from __future__ import annotations

import asyncio
import copy
import json
import time
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.config import settings
from app.core.security import create_access_token, hash_password
from app.database import Base, get_db
from app.main import app
from app.models.user import User, UserRole
from app.services.ai.circuit_breaker import CircuitBreakerRegistry
from app.services.ai.gateway import AIGateway, GatewayRequest
from app.services.ai.provider_interface import AIRequest, AIResponse
from app.services.ai.quota_manager import AtomicQuotaManager, ModelQuotaPolicy
from app.services.ai.task_router import TaskTokenBudget, build_default_routes
from app.services.ai.usage_tracker import InMemoryUsageTracker
from app.services.commentary_worker import CommentaryJob, CommentaryPriority, CommentaryWorker
from app.services.ws_hub import MatchWebSocketHub


class CountingFakeAdapter:
    """Adapter that asserts zero network calls happen during status inspection."""

    def __init__(self, name: str, *, configured: bool = True) -> None:
        self._name = name
        self._configured = configured
        self.generate_calls = 0
        self.list_models_calls = 0

    @property
    def provider_name(self):
        return self._name

    @property
    def is_configured(self) -> bool:
        return self._configured

    async def list_models(self):
        self.list_models_calls += 1
        return []

    async def generate(self, request: AIRequest) -> AIResponse:
        self.generate_calls += 1
        return AIResponse(
            text="Sample grounded answer.",
            provider=self._name,  # type: ignore[arg-type]
            model=request.model,
            input_tokens=40,
            output_tokens=15,
            total_tokens=55,
            latency_ms=12.0,
        )


def _make_gateway(
    google: CountingFakeAdapter,
    groq: CountingFakeAdapter,
    *,
    clock_mono=None,
    clock_utc=None,
) -> AIGateway:
    policies = [
        ModelQuotaPolicy(
            provider="google",
            model="gemini-3.1-flash-lite",
            app_rpm_limit=8,
            app_daily_limit=150,
            reserved_for_high_priority=2,
            reserved_for_moderation=1,
            provider_rpm_limit=15,
            provider_rpd_limit=None,
            provider_tpm_limit=250_000,
            provider_rpm_source="dashboard_observed",
            provider_rpd_source="unverified",
            provider_tpm_source="dashboard_observed",
            provider_tpd_source="unverified",
        ),
        ModelQuotaPolicy(
            provider="google",
            model="gemini-3.8-flash",
            app_rpm_limit=2,
            app_daily_limit=20,
            provider_rpm_limit=5,
            provider_rpd_limit=None,
            provider_tpm_limit=250_000,
            provider_rpm_source="dashboard_observed",
            provider_rpd_source="unverified",
            provider_tpm_source="dashboard_observed",
            provider_tpd_source="unverified",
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
            provider_rpm_source="dashboard_observed",
            provider_rpd_source="dashboard_observed",
            provider_tpm_source="dashboard_observed",
            provider_tpd_source="dashboard_observed",
        ),
        ModelQuotaPolicy(
            provider="groq",
            model="openai/gpt-oss-safeguard-20b",
            app_rpm_limit=2,
            app_daily_limit=40,
            provider_rpm_limit=3,
            provider_rpd_limit=100,
            provider_tpm_limit=2_000,
            provider_tpd_limit=200_000,
            provider_rpm_source="dashboard_observed",
            provider_rpd_source="dashboard_observed",
            provider_tpm_source="dashboard_observed",
            provider_tpd_source="dashboard_observed",
        ),
    ]
    qm_kwargs = {}
    if clock_mono is not None:
        qm_kwargs["clock_mono"] = clock_mono
    if clock_utc is not None:
        qm_kwargs["clock_utc"] = clock_utc
    budgets = {
        "moderation": TaskTokenBudget(800, 80, groq_reasoning_output_tokens=400),
        "ask": TaskTokenBudget(2500, 250, groq_reasoning_output_tokens=400),
        "ask_complex": TaskTokenBudget(2500, 250, groq_reasoning_output_tokens=400),
        "commentary": TaskTokenBudget(1200, 100, groq_reasoning_output_tokens=320),
    }
    return AIGateway(
        adapters={"google": google, "groq": groq},
        quota_manager=AtomicQuotaManager(policies, **qm_kwargs),
        usage_tracker=InMemoryUsageTracker(),
        circuit_breakers=CircuitBreakerRegistry(
            failure_threshold=2,
            recovery_seconds=30.0,
            permanent_error_seconds=900.0,
        ),
        routes=build_default_routes(),
        token_budgets=budgets,
        transient_retries_per_provider=0,
    )


@pytest.fixture
def env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    db = Session()
    admin_user = User(
        name="Admin User",
        email="admin-stage7@example.com",
        password_hash=hash_password("StrongAdminPass1!"),
        role=UserRole.ADMIN,
    )
    fan_user = User(
        name="Fan User",
        email="fan-stage7@example.com",
        password_hash=hash_password("StrongFanPass1!"),
        role=UserRole.FAN,
    )
    db.add_all([admin_user, fan_user])
    db.commit()
    db.refresh(admin_user)
    db.refresh(fan_user)
    admin_token = create_access_token(str(admin_user.id))
    fan_token = create_access_token(str(fan_user.id))
    db.close()

    google = CountingFakeAdapter("google", configured=True)
    groq = CountingFakeAdapter("groq", configured=False)
    gw = _make_gateway(google, groq)
    worker = CommentaryWorker(
        session_factory=Session,
        hub=MatchWebSocketHub(),
        ai_gateway=gw,
        maxsize=16,
        commentary_mode="highlights",
    )

    def _override_db():
        s = Session()
        try:
            yield s
        finally:
            s.close()

    prev_overrides = dict(app.dependency_overrides)
    had_gw = hasattr(app.state, "ai_gateway")
    prev_gw = getattr(app.state, "ai_gateway", None)
    had_worker = hasattr(app.state, "commentary_worker")
    prev_worker = getattr(app.state, "commentary_worker", None)

    app.dependency_overrides[get_db] = _override_db
    app.state.ai_gateway = gw
    app.state.commentary_worker = worker

    client = TestClient(app)
    try:
        yield {
            "client": client,
            "admin_token": admin_token,
            "fan_token": fan_token,
            "gateway": gw,
            "google": google,
            "groq": groq,
            "worker": worker,
            "session_factory": Session,
        }
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(prev_overrides)
        if had_gw:
            app.state.ai_gateway = prev_gw
        elif hasattr(app.state, "ai_gateway"):
            delattr(app.state, "ai_gateway")
        if had_worker:
            app.state.commentary_worker = prev_worker
        elif hasattr(app.state, "commentary_worker"):
            delattr(app.state, "commentary_worker")
        engine.dispose()


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_authz_admin_allowed_unauth_401_fan_403_and_no_spoof(env):
    client = env["client"]

    # Unauthenticated -> 401
    r_unauth = client.get("/api/admin/ai/status")
    assert r_unauth.status_code == 401

    # Fan -> 403
    r_fan = client.get("/api/admin/ai/status", headers=_auth(env["fan_token"]))
    assert r_fan.status_code == 403

    # Client-supplied admin hints cannot bypass authorization
    r_spoof = client.get(
        "/api/admin/ai/status?role=admin&is_admin=true",
        headers={
            **_auth(env["fan_token"]),
            "X-Role": "admin",
            "X-User-Role": "admin",
            "X-Admin": "true",
        },
    )
    assert r_spoof.status_code == 403

    # Admin -> 200
    r_admin = client.get("/api/admin/ai/status", headers=_auth(env["admin_token"]))
    assert r_admin.status_code == 200
    data = r_admin.json()
    assert data["process_scope"] == "single_process_in_memory"
    assert "reset on server restart" in data["notes"]


def test_gateway_routing_model_health_quota_and_provider_unverified(env):
    gw: AIGateway = env["gateway"]
    google: CountingFakeAdapter = env["google"]
    groq: CountingFakeAdapter = env["groq"]
    client = env["client"]

    # Generate one mocked Ask request so counters and usage are populated.
    secret_question = "PRIVATE_FAN_QUESTION_12345"
    asyncio.run(
        gw.execute(
            GatewayRequest(
                task_type="ask",
                system_prompt="PRIVATE_SYSTEM_PROMPT_67890",
                user_prompt=secret_question,
            )
        )
    )
    # Record circuit breaker states: open groq:openai/gpt-oss-20b, half_open google:gemini-3.8-flash.
    now_m = time.monotonic()
    groq_br = gw.circuit_breakers.get("groq", "openai/gpt-oss-20b")
    groq_br.record_failure("timeout", now=now_m)
    groq_br.record_failure("timeout", now=now_m)
    assert groq_br.snapshot(now=now_m).state == "open"

    reserved_br = gw.circuit_breakers.get("google", "gemini-3.8-flash")
    reserved_br.record_failure("rate_limit", retry_after=1.0, now=now_m - 10.0)
    allowed, is_probe = reserved_br.try_acquire(now=now_m - 5.0)
    assert (allowed, is_probe) == (True, True)
    assert reserved_br.snapshot(now=now_m).state == "half_open"

    # Reset fake call counters before calling status endpoint.
    gen_before = (google.generate_calls, groq.generate_calls)
    list_before = (google.list_models_calls, groq.list_models_calls)

    resp = client.get("/api/admin/ai/status", headers=_auth(env["admin_token"]))
    assert resp.status_code == 200
    body = resp.json()
    raw_text = json.dumps(body)

    # Zero provider network calls or tokens consumed by status endpoint.
    assert (google.generate_calls, groq.generate_calls) == gen_before
    assert (google.list_models_calls, groq.list_models_calls) == list_before

    # Gateway status & boolean-only credentials.
    assert body["gateway"]["initialized"] is True
    assert body["gateway"]["available"] is True
    assert body["gateway"]["providers"] == {
        "google": {"configured": True},
        "groq": {"configured": False},
    }

    # Primary/fallback routing.
    assert body["gateway"]["routes"]["moderation"]["primary"] == {
        "provider": "google",
        "model": "gemini-3.1-flash-lite",
    }
    assert body["gateway"]["routes"]["moderation"]["fallback"] == [
        {"provider": "groq", "model": "openai/gpt-oss-safeguard-20b"}
    ]
    assert body["gateway"]["routes"]["ask"]["primary"]["model"] == "gemini-3.1-flash-lite"
    assert body["gateway"]["routes"]["ask"]["fallback"][0]["model"] == "openai/gpt-oss-20b"
    assert body["gateway"]["routes"]["ask_complex"]["primary"]["model"] == "gemini-3.8-flash"

    # Model health & circuit breakers.
    health_by_id = {m["id"]: m for m in body["model_health"]}
    primary = health_by_id["google:gemini-3.1-flash-lite"]
    assert primary["credentials_configured"] is True
    assert primary["circuit_breaker"]["state"] == "closed"
    assert primary["eligible_for_request"] is True

    groq_model = health_by_id["groq:openai/gpt-oss-20b"]
    assert groq_model["credentials_configured"] is False
    assert groq_model["circuit_breaker"]["state"] == "open"
    assert groq_model["circuit_breaker"]["consecutive_failures"] == 2
    assert groq_model["circuit_breaker"]["cooldown_remaining_seconds"] > 0
    assert groq_model["eligible_for_request"] is False
    assert groq_model["eligibility_reason"] == "missing_credentials"

    reserved_model = health_by_id["google:gemini-3.8-flash"]
    assert reserved_model["circuit_breaker"]["state"] == "half_open"
    assert reserved_model["circuit_breaker"]["half_open_in_flight"] is True
    assert reserved_model["eligible_for_request"] is False
    assert reserved_model["eligibility_reason"] == "half_open_probe_in_flight"

    # Quota limits, usage, reserved moderation capacity, and unverified provider RPD.
    q_primary = body["quotas"]["google:gemini-3.1-flash-lite"]
    assert q_primary["app_budget"]["quota_source"] == "app_budget"
    assert q_primary["app_budget"]["rpm_limit"] == 8
    assert q_primary["app_budget"]["rpm_used"] == 1
    assert q_primary["app_budget"]["rpm_remaining"] == 7
    assert q_primary["app_budget"]["daily_limit"] == 150
    assert q_primary["app_budget"]["daily_used"] == 1
    assert q_primary["app_budget"]["daily_remaining"] == 149
    assert q_primary["app_budget"]["reserved_for_high_priority"] == 2
    assert q_primary["app_budget"]["reserved_for_moderation"] == 1
    assert q_primary["cooldown_active"] is False
    assert q_primary["provider_limits"]["rpd"]["limit"] is None
    assert q_primary["provider_limits"]["rpd"]["source"] == "unverified"

    # Usage metrics never include prompts, questions, or personal emails.
    ask_metrics = body["usage"]["metrics"]["google:gemini-3.1-flash-lite:ask"]
    assert ask_metrics["requests_succeeded"] == 1
    assert ask_metrics["total_tokens"] == 55
    assert secret_question not in raw_text
    assert "PRIVATE_SYSTEM_PROMPT_67890" not in raw_text
    assert "admin-stage7@example.com" not in raw_text
    assert "fan-stage7@example.com" not in raw_text


def test_quota_cooldown_and_commentary_queue_stats(env):
    gw: AIGateway = env["gateway"]
    worker: CommentaryWorker = env["worker"]
    client = env["client"]

    gw.quota_manager.record_cooldown(
        "google", "gemini-3.1-flash-lite", retry_after=45.0
    )

    # Enqueue wicket (HIGHEST) and boundary (HIGH) jobs without starting worker.
    worker.enqueue_ball(
        {"match_id": "demo", "cycle_number": 1, "seq": 1, "is_wicket": True, "batter_runs": 0, "is_legal_delivery": True},
        {"status": "live", "innings": 1, "runs": 10, "legal_balls": 1},
    )
    worker.enqueue_ball(
        {"match_id": "demo", "cycle_number": 1, "seq": 2, "is_wicket": False, "batter_runs": 4, "is_legal_delivery": True},
        {"status": "live", "innings": 1, "runs": 14, "legal_balls": 2},
    )
    # Duplicate event should increment deduplicated counter.
    worker.enqueue_ball(
        {"match_id": "demo", "cycle_number": 1, "seq": 1, "is_wicket": True, "batter_runs": 0, "is_legal_delivery": True},
        {"status": "live", "innings": 1, "runs": 10, "legal_balls": 1},
    )

    resp = client.get("/api/admin/ai/status", headers=_auth(env["admin_token"]))
    assert resp.status_code == 200
    body = resp.json()

    q_primary = body["quotas"]["google:gemini-3.1-flash-lite"]
    assert q_primary["cooldown_active"] is True
    assert q_primary["cooldown_remaining_seconds"] > 0

    cq = body["commentary_queue"]
    assert cq["available"] is True
    assert cq["worker_running"] is False
    assert cq["status"] == "stopped"
    assert cq["depth"] == 2
    assert cq["capacity"] == 16
    assert cq["enqueued"] == 2
    assert cq["processed"] == 0
    assert cq["dropped"] == 0
    assert cq["evicted"] == 0
    assert cq["deduplicated"] == 1
    assert cq["priority_distribution"]["HIGHEST"] == 1
    assert cq["priority_distribution"]["HIGH"] == 1
    assert cq["priority_distribution"]["NORMAL"] == 0


def test_status_collection_is_strictly_read_only(env):
    now_mono = [10.0]
    now_dt = [datetime(2026, 12, 27, 23, 59, 0, tzinfo=timezone.utc)]
    google = CountingFakeAdapter("google")
    groq = CountingFakeAdapter("groq")
    gw = _make_gateway(
        google,
        groq,
        clock_mono=lambda: now_mono[0],
        clock_utc=lambda: now_dt[0],
    )
    app.state.ai_gateway = gw

    gw.quota_manager.reserve(
        provider="google",
        model="gemini-3.1-flash-lite",
        task_type="ask",
        priority=2,
        estimated_tokens=50,
    )
    bucket = gw.quota_manager._buckets["google:gemini-3.1-flash-lite"]
    before_minute_reqs = list(bucket.minute_requests)
    before_minute_tokens = list(bucket.minute_tokens)
    before_daily_reqs = bucket.daily_requests
    before_daily_tokens = bucket.daily_tokens
    before_utc_day = bucket.utc_day
    before_breakers = dict(gw.circuit_breakers._breakers)

    # Advance past both 60s rolling window and UTC midnight.
    now_mono[0] = 200.0
    now_dt[0] = now_dt[0] + timedelta(minutes=5)

    resp = env["client"].get("/api/admin/ai/status", headers=_auth(env["admin_token"]))
    assert resp.status_code == 200
    snap_q = resp.json()["quotas"]["google:gemini-3.1-flash-lite"]
    # View accurately reflects expired windows / new day...
    assert snap_q["app_budget"]["rpm_used"] == 0
    assert snap_q["app_budget"]["daily_used"] == 0
    # ...WITHOUT mutating internal buckets or inserting lazy breaker entries.
    assert list(bucket.minute_requests) == before_minute_reqs
    assert list(bucket.minute_tokens) == before_minute_tokens
    assert bucket.daily_requests == before_daily_reqs
    assert bucket.daily_tokens == before_daily_tokens
    assert bucket.utc_day == before_utc_day
    assert dict(gw.circuit_breakers._breakers) == before_breakers


def test_missing_optional_metrics_and_sanitized_failure(env):
    client = env["client"]

    # Both gateway and worker absent -> clean degraded 200 without crashing.
    app.state.ai_gateway = None
    app.state.commentary_worker = None
    r_none = client.get("/api/admin/ai/status", headers=_auth(env["admin_token"]))
    assert r_none.status_code == 200
    b_none = r_none.json()
    assert b_none["gateway"]["initialized"] is False
    assert b_none["commentary_queue"]["available"] is False

    # Partial worker stats missing optional keys -> clean defaults.
    class PartialWorker:
        def queue_stats(self):
            return {"size": 3}

    app.state.commentary_worker = PartialWorker()
    r_partial = client.get("/api/admin/ai/status", headers=_auth(env["admin_token"]))
    assert r_partial.status_code == 200
    assert r_partial.json()["commentary_queue"]["depth"] == 3
    assert r_partial.json()["commentary_queue"]["enqueued"] is None

    # Collector exception must not leak secrets or stack traces.
    class BrokenGateway:
        def get_admin_status_snapshot(self):
            raise RuntimeError(
                f"boom {settings.JWT_SECRET} {settings.DATABASE_URL}"
            )

    app.state.ai_gateway = BrokenGateway()
    r_err = client.get("/api/admin/ai/status", headers=_auth(env["admin_token"]))
    assert r_err.status_code == 500
    assert r_err.json() == {"detail": "Unable to collect AI status"}
    assert settings.JWT_SECRET not in r_err.text
    assert settings.DATABASE_URL not in r_err.text


def test_secrets_are_stripped_and_redacted(env):
    fake_jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.signature123456"
    fake_gsk = "gsk_1234567890abcdef1234567890abcdef"
    fake_aiza = "AIzaSyD1234567890abcdef1234567890abc"
    fake_db = "postgresql+psycopg://admin:supersecret@db.host:5432/postgres"

    class PoisonedGateway:
        def get_admin_status_snapshot(self):
            return {
                "gateway": {
                    "initialized": True,
                    "available": True,
                    "providers": {"google": {"configured": True}},
                    "routes": {},
                    "api_key": fake_aiza,
                    "database_url": fake_db,
                    "jwt_secret": "very-secret-value",
                    "prompt": "do not expose prompt",
                    "email": "private@example.com",
                },
                "model_health": [],
                "quotas": {
                    "google:gemini-3.1-flash-lite": {
                        "note": f"bad={fake_gsk} jwt={fake_jwt} db={fake_db} k={fake_aiza}",
                        "authorization": f"Bearer {fake_jwt}",
                        "app_budget": {"rpm_limit": 8, "rpm_used": 1, "rpm_remaining": 7},
                    }
                },
                "usage": {
                    "storage": "in_memory_single_process",
                    "metrics": {
                        "google:gemini-3.1-flash-lite:ask": {
                            "input_tokens": 20,
                            "output_tokens": 10,
                            "total_tokens": 30,
                            "raw_error": f"provider failed with {fake_gsk}",
                            "user_question": "secret question",
                        }
                    },
                    "commentary_counters": {},
                },
            }

    app.state.ai_gateway = PoisonedGateway()
    resp = env["client"].get("/api/admin/ai/status", headers=_auth(env["admin_token"]))
    assert resp.status_code == 200
    text = resp.text

    for forbidden in (
        fake_jwt,
        fake_gsk,
        fake_aiza,
        fake_db,
        "very-secret-value",
        "do not expose prompt",
        "private@example.com",
        "secret question",
        settings.JWT_SECRET,
        settings.DATABASE_URL,
    ):
        assert forbidden not in text

    # Ensure legitimate token counter keys were NOT stripped.
    metrics = resp.json()["usage"]["metrics"]["google:gemini-3.1-flash-lite:ask"]
    assert metrics["input_tokens"] == 20
    assert metrics["output_tokens"] == 10
    assert metrics["total_tokens"] == 30
    assert "raw_error" not in metrics
    assert "user_question" not in metrics

    if settings.GOOGLE_AI_API_KEY and len(settings.GOOGLE_AI_API_KEY) >= 6:
        assert settings.GOOGLE_AI_API_KEY not in text
    if settings.GROQ_API_KEY and len(settings.GROQ_API_KEY) >= 6:
        assert settings.GROQ_API_KEY not in text
