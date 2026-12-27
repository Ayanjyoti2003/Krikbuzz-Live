"""Mocked Stage 3 tests for AIGateway, AtomicQuotaManager, CircuitBreaker, and UsageTracker.

Covers all 15 mandatory scenarios without consuming any live API tokens or touching Supabase.
"""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import pytest

from app.services.ai.circuit_breaker import CircuitBreakerRegistry, ModelCircuitBreaker
from app.services.ai.gateway import AIGateway, AIGatewayError, GatewayRequest
from app.services.ai.provider_interface import AIRequest, AIResponse, NormalizedAIError
from app.services.ai.quota_manager import AtomicQuotaManager, ModelQuotaPolicy, QuotaRejection
from app.services.ai.task_router import (
    CommentaryDedupCache,
    TaskTokenBudget,
    build_default_routes,
)
from app.services.ai.usage_tracker import InMemoryUsageTracker


class FakeAdapter:
    def __init__(
        self,
        name: str,
        *,
        configured: bool = True,
        responses: list[AIResponse | Exception] | None = None,
    ) -> None:
        self._name = name
        self._configured = configured
        self._queue = list(responses or [])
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
        if not self._queue:
            return AIResponse(
                text=f"ok:{self._name}:{request.model}",
                provider=self._name,  # type: ignore[arg-type]
                model=request.model,
                input_tokens=40,
                output_tokens=12,
                total_tokens=52,
                latency_ms=15.0,
            )
        nxt = self._queue.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


def _make_gateway(
    google: FakeAdapter,
    groq: FakeAdapter,
    *,
    gemini_rpm: int = 8,
    gemini_daily: int = 150,
    groq_rpm: int = 5,
    groq_daily: int = 60,
    groq_mod_rpm: int = 2,
    groq_mod_daily: int = 40,
    failure_threshold: int = 3,
    transient_retries: int = 1,
    max_attempts: int = 2,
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
            provider_rpm_source="dashboard_observed",
            provider_rpd_source="unverified",
            provider_tpm_source="dashboard_observed",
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
            provider_rpm_source="dashboard_observed",
            provider_rpd_source="dashboard_observed",
            provider_tpm_source="dashboard_observed",
            provider_tpd_source="dashboard_observed",
        ),
        ModelQuotaPolicy(
            provider="groq",
            model="openai/gpt-oss-safeguard-20b",
            app_rpm_limit=groq_mod_rpm,
            app_daily_limit=groq_mod_daily,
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
    budgets = {
        "moderation": TaskTokenBudget(800, 80, groq_reasoning_output_tokens=400),
        "ask": TaskTokenBudget(2500, 250, groq_reasoning_output_tokens=400),
        "ask_complex": TaskTokenBudget(2500, 250, groq_reasoning_output_tokens=400),
        "commentary": TaskTokenBudget(1200, 100, groq_reasoning_output_tokens=320),
    }

    async def _no_sleep(_d: float) -> None:
        return None

    return AIGateway(
        adapters={"google": google, "groq": groq},
        quota_manager=AtomicQuotaManager(policies),
        usage_tracker=InMemoryUsageTracker(),
        circuit_breakers=CircuitBreakerRegistry(
            failure_threshold=failure_threshold,
            recovery_seconds=30.0,
            permanent_error_seconds=900.0,
        ),
        routes=build_default_routes(),
        token_budgets=budgets,
        commentary_dedup=CommentaryDedupCache(),
        max_provider_attempts=max_attempts,
        transient_retries_per_provider=transient_retries,
        sleep_fn=_no_sleep,
    )


def test_1_successful_gemini_primary_request_and_accounting():
    google = FakeAdapter("google")
    groq = FakeAdapter("groq")
    gw = _make_gateway(google, groq)

    resp = asyncio.run(
        gw.execute(GatewayRequest(task_type="ask", system_prompt="S", user_prompt="Score?"))
    )
    assert resp.provider == "google"
    assert resp.model == "gemini-3.1-flash-lite"
    assert resp.fallback_used is False
    assert resp.total_tokens == 52
    assert len(groq.calls) == 0

    summary = gw.get_status_summary()
    g_quota = summary["quotas"]["google:gemini-3.1-flash-lite"]
    assert g_quota["app_budget"]["daily_used"] == 1
    assert g_quota["app_budget"]["daily_remaining"] == 149
    assert g_quota["provider_limits"]["rpd"]["limit"] is None
    assert g_quota["provider_limits"]["rpd"]["source"] == "unverified"
    assert summary["usage"]["metrics"]["google:gemini-3.1-flash-lite:ask"]["total_tokens"] == 52


def test_2_and_3_gemini_429_retry_after_falls_back_to_groq():
    google = FakeAdapter(
        "google",
        responses=[
            NormalizedAIError(
                "rate limit",
                category="rate_limit",
                provider="google",
                model="gemini-3.1-flash-lite",
                retryable=True,
                http_status=429,
                retry_after=60.0,
                rate_limit_headers={"retry-after": "60"},
            )
        ],
    )
    groq = FakeAdapter("groq")
    gw = _make_gateway(google, groq)

    resp = asyncio.run(
        gw.execute(GatewayRequest(task_type="ask", system_prompt="S", user_prompt="Score?"))
    )
    assert resp.provider == "groq"
    assert resp.model == "openai/gpt-oss-20b"
    assert resp.fallback_used is True
    # Gemini 429 must NOT retry immediately on the same provider.
    assert len(google.calls) == 1
    assert groq.calls[0].max_output_tokens == 400
    g_snap = gw.get_status_summary()["quotas"]["google:gemini-3.1-flash-lite"]
    assert g_snap["cooldown_remaining_seconds"] > 0


def test_4_groq_429_after_gemini_failure_fails_cleanly():
    google = FakeAdapter(
        "google",
        responses=[
            NormalizedAIError("429", category="rate_limit", provider="google", retryable=True, http_status=429, retry_after=30.0)
        ],
    )
    groq = FakeAdapter(
        "groq",
        responses=[
            NormalizedAIError("429", category="rate_limit", provider="groq", retryable=True, http_status=429, retry_after=45.0)
        ],
    )
    gw = _make_gateway(google, groq)

    with pytest.raises(AIGatewayError) as exc:
        asyncio.run(
            gw.execute(GatewayRequest(task_type="ask", system_prompt="S", user_prompt="Score?"))
        )
    assert exc.value.category == "rate_limit"
    assert exc.value.attempts == 2


def test_5_concurrent_atomic_quota_reservations_never_oversubscribe():
    policy = ModelQuotaPolicy(
        provider="google",
        model="gemini-3.1-flash-lite",
        app_rpm_limit=8,
        app_daily_limit=8,
        provider_rpm_limit=15,
        provider_rpd_limit=None,
    )
    mgr = AtomicQuotaManager([policy])

    def attempt(_i: int) -> bool:
        try:
            mgr.reserve(
                provider="google",
                model="gemini-3.1-flash-lite",
                task_type="moderation",
                priority=3,
                estimated_tokens=50,
            )
            return True
        except QuotaRejection:
            return False

    with ThreadPoolExecutor(max_workers=16) as pool:
        results = list(pool.map(attempt, range(40)))

    assert results.count(True) == 8
    assert results.count(False) == 32


def test_6_daily_cap_enforced_and_resets_at_utc_midnight():
    now_dt = [datetime(2026, 12, 27, 23, 59, 0, tzinfo=timezone.utc)]
    now_mono = [100.0]
    mgr = AtomicQuotaManager(
        [
            ModelQuotaPolicy(
                provider="google",
                model="gemini-3.1-flash-lite",
                app_rpm_limit=10,
                app_daily_limit=2,
            )
        ],
        clock_mono=lambda: now_mono[0],
        clock_utc=lambda: now_dt[0],
    )
    mgr.reserve(provider="google", model="gemini-3.1-flash-lite", task_type="ask", priority=2, estimated_tokens=10)
    mgr.reserve(provider="google", model="gemini-3.1-flash-lite", task_type="ask", priority=2, estimated_tokens=10)
    with pytest.raises(QuotaRejection) as exc:
        mgr.reserve(provider="google", model="gemini-3.1-flash-lite", task_type="ask", priority=2, estimated_tokens=10)
    assert exc.value.reason == "app_daily_exhausted"

    # Cross UTC midnight + advance monotonic past 60s window.
    now_dt[0] = now_dt[0] + timedelta(minutes=2)
    now_mono[0] += 120.0
    res = mgr.reserve(provider="google", model="gemini-3.1-flash-lite", task_type="ask", priority=2, estimated_tokens=10)
    assert res.utc_day == now_dt[0].date()


def test_7_token_budget_enforcement():
    google = FakeAdapter("google")
    groq = FakeAdapter("groq")
    gw = _make_gateway(google, groq)

    # Oversized commentary prompt (> 1200 est tokens => > 4800 chars) rejected pre-call.
    with pytest.raises(AIGatewayError) as exc:
        asyncio.run(
            gw.execute(
                GatewayRequest(
                    task_type="commentary",
                    system_prompt="S",
                    user_prompt="x" * 6000,
                )
            )
        )
    assert exc.value.category == "token_budget_exceeded"
    assert len(google.calls) == 0
    assert len(groq.calls) == 0


def test_8_circuit_breaker_open_half_open_and_recovery():
    br = ModelCircuitBreaker("google:gemini-3.1-flash-lite", failure_threshold=2, recovery_seconds=10.0)
    assert br.try_acquire(now=0.0) == (True, False)
    assert br.record_failure("timeout", now=1.0) == "closed"
    assert br.record_failure("timeout", now=2.0) == "open"
    assert br.try_acquire(now=5.0) == (False, False)

    # After recovery window, exactly ONE half-open probe is permitted.
    assert br.try_acquire(now=13.0) == (True, True)
    assert br.try_acquire(now=13.1) == (False, False)

    # Successful probe closes the breaker again.
    br.record_success()
    assert br.snapshot(now=13.2).state == "closed"
    assert br.try_acquire(now=13.3) == (True, False)


def test_9_and_10_auth_and_invalid_model_open_breaker_without_retry():
    google_auth = FakeAdapter(
        "google",
        responses=[
            NormalizedAIError("bad key", category="invalid_credentials", provider="google", retryable=False, http_status=401)
        ],
    )
    groq = FakeAdapter("groq")
    gw = _make_gateway(google_auth, groq)
    r1 = asyncio.run(gw.execute(GatewayRequest(task_type="ask", system_prompt="S", user_prompt="Q")))
    assert r1.provider == "groq"
    assert len(google_auth.calls) == 1
    assert gw.circuit_breakers.get("google", "gemini-3.1-flash-lite").snapshot().state == "open"

    # Second request skips Google immediately without calling it again.
    r2 = asyncio.run(gw.execute(GatewayRequest(task_type="ask", system_prompt="S", user_prompt="Q2")))
    assert r2.provider == "groq"
    assert len(google_auth.calls) == 1

    # Unsupported model also quarantines immediately without retry.
    google_bad = FakeAdapter(
        "google",
        responses=[
            NormalizedAIError("no model", category="unsupported_model", provider="google", retryable=False, http_status=404)
        ],
    )
    gw2 = _make_gateway(google_bad, FakeAdapter("groq"))
    r3 = asyncio.run(gw2.execute(GatewayRequest(task_type="ask", system_prompt="S", user_prompt="Q")))
    assert r3.fallback_used is True
    assert len(google_bad.calls) == 1
    assert gw2.circuit_breakers.get("google", "gemini-3.1-flash-lite").snapshot().state == "open"


def test_11_moderation_routes_to_safeguard_and_fails_closed():
    google = FakeAdapter(
        "google",
        responses=[
            NormalizedAIError("down", category="timeout", provider="google", retryable=True)
        ],
    )
    groq = FakeAdapter(
        "groq",
        responses=[
            AIResponse(
                text='{"allowed": true, "reason": "ok", "categories": []}',
                provider="groq",
                model="openai/gpt-oss-safeguard-20b",
                input_tokens=30,
                output_tokens=10,
                total_tokens=40,
            )
        ],
    )
    gw = _make_gateway(google, groq, transient_retries=0)
    resp = asyncio.run(
        gw.execute(GatewayRequest(task_type="moderation", system_prompt="M", user_prompt="msg", json_mode=True))
    )
    assert resp.model == "openai/gpt-oss-safeguard-20b"
    assert resp.fallback_used is True

    # Both unavailable -> raises AIGatewayError (fail closed).
    gw_down = _make_gateway(
        FakeAdapter("google", configured=False),
        FakeAdapter("groq", configured=False),
    )
    with pytest.raises(AIGatewayError):
        asyncio.run(gw_down.execute(GatewayRequest(task_type="moderation", system_prompt="M", user_prompt="msg")))


def test_12_commentary_skipped_when_priority_headroom_reached():
    google = FakeAdapter("google")
    groq = FakeAdapter("groq")
    # Gemini RPM=3 with reserved_for_high_priority=2 -> commentary gets at most 1 slot.
    gw = _make_gateway(google, groq, gemini_rpm=3, groq_rpm=1, transient_retries=0)
    r1 = asyncio.run(gw.execute(GatewayRequest(task_type="commentary", system_prompt="S", user_prompt="B1")))
    assert r1.provider == "google"

    # Next commentary skips Gemini (reserved for Ask/moderation) AND Groq (reserved for Ask).
    with pytest.raises(AIGatewayError):
        asyncio.run(gw.execute(GatewayRequest(task_type="commentary", system_prompt="S", user_prompt="B2")))

    # Ask STILL gets reserved slot on Gemini!
    r_ask = asyncio.run(gw.execute(GatewayRequest(task_type="ask", system_prompt="S", user_prompt="Score?")))
    assert r_ask.provider == "google"


def test_13_duplicate_commentary_prevented():
    google = FakeAdapter("google")
    gw = _make_gateway(google, FakeAdapter("groq"))
    key = CommentaryDedupCache.make_key("demo", 2, 105)

    r1 = asyncio.run(
        gw.execute(
            GatewayRequest(
                task_type="commentary",
                system_prompt="S",
                user_prompt="Four!",
                dedup_key=key,
            )
        )
    )
    assert r1.provider == "google"

    with pytest.raises(AIGatewayError) as exc:
        asyncio.run(
            gw.execute(
                GatewayRequest(
                    task_type="commentary",
                    system_prompt="S",
                    user_prompt="Four!",
                    dedup_key=key,
                )
            )
        )
    assert exc.value.category == "duplicate_event"
    assert len(google.calls) == 1
    assert gw.usage_tracker.snapshot()["commentary_counters"]["deduplicated"] == 1


def test_14_timeout_retries_once_then_bounded_fallback():
    google = FakeAdapter(
        "google",
        responses=[
            NormalizedAIError("timeout 1", category="timeout", provider="google", retryable=True),
            NormalizedAIError("timeout 2", category="timeout", provider="google", retryable=True),
        ],
    )
    groq = FakeAdapter("groq")
    gw = _make_gateway(google, groq, transient_retries=1, max_attempts=2)

    resp = asyncio.run(gw.execute(GatewayRequest(task_type="ask", system_prompt="S", user_prompt="Q")))
    assert resp.provider == "groq"
    assert resp.fallback_used is True
    assert len(google.calls) == 2  # initial + 1 transient retry
    assert len(groq.calls) == 1


def test_15_ask_complex_routes_to_reserved_gemini_38_flash_and_usage_has_no_prompts():
    google = FakeAdapter("google")
    gw = _make_gateway(google, FakeAdapter("groq"))
    secret_prompt = "PRIVATE_USER_QUESTION_SHOULD_NOT_APPEAR"
    resp = asyncio.run(
        gw.execute(
            GatewayRequest(
                task_type="ask_complex",
                system_prompt="SYS",
                user_prompt=secret_prompt,
            )
        )
    )
    assert resp.model == "gemini-3.8-flash"
    summary_text = str(gw.get_status_summary())
    assert secret_prompt not in summary_text
    assert "google:gemini-3.8-flash" in summary_text
