"""Centralized multi-provider AI Gateway (Google Gemini primary -> Groq fallback).

All application AI requests pass through ``AIGateway.execute(...)`` so that:
- Per-model atomic RPM, daily UTC cap, TPM/TPD, and priority reservations hold.
- Task-level input/output token budgets are enforced before calling providers.
- Per-(provider, model) circuit breakers prevent hammering failing endpoints.
- Bounded retries with jitter apply ONLY to retryable transient errors (never
  401/403/404/400/429).
- Bounded fallback chains prevent request amplification.
- Usage, latency, tokens, errors, and fallback decisions are tracked without
  ever recording API keys, JWTs, prompts, or user chat content.
"""

from __future__ import annotations

import asyncio
import logging
import random
from dataclasses import dataclass
from typing import Any, Callable

from app.config import Settings
from app.services.ai.circuit_breaker import CircuitBreakerRegistry
from app.services.ai.provider_interface import (
    AIProviderAdapter,
    AIRequest,
    AIResponse,
    NormalizedAIError,
    sanitize_error_text,
)
from app.services.ai.providers.google_provider import GoogleGeminiAdapter
from app.services.ai.providers.groq_provider import GroqAdapter
from app.services.ai.quota_manager import (
    AtomicQuotaManager,
    ModelQuotaPolicy,
    QuotaRejection,
    estimate_tokens,
)
from app.services.ai.task_router import (
    TASK_PRIORITY,
    CommentaryDedupCache,
    GatewayTask,
    RouteTarget,
    TaskTokenBudget,
    build_default_routes,
)
from app.services.ai.usage_tracker import InMemoryUsageTracker, UsageTrackerProtocol

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class GatewayRequest:
    task_type: GatewayTask
    system_prompt: str
    user_prompt: str
    temperature: float = 0.0
    max_output_tokens: int | None = None
    json_mode: bool = False
    timeout_seconds: float | None = None
    allow_fallback: bool = True
    dedup_key: str | None = None


class AIGatewayError(RuntimeError):
    """Raised when no eligible provider could satisfy a gateway request."""

    def __init__(
        self,
        message: str,
        *,
        category: str,
        attempts: int = 0,
        last_error: NormalizedAIError | None = None,
    ) -> None:
        super().__init__(sanitize_error_text(message))
        self.category = category
        self.attempts = attempts
        self.last_error = last_error


class AIGateway:
    """Single central gateway coordinating routing, quotas, breakers, and usage."""

    def __init__(
        self,
        *,
        adapters: dict[str, AIProviderAdapter],
        quota_manager: AtomicQuotaManager,
        usage_tracker: UsageTrackerProtocol,
        circuit_breakers: CircuitBreakerRegistry,
        routes: dict[GatewayTask, tuple[RouteTarget, ...]],
        token_budgets: dict[GatewayTask, TaskTokenBudget],
        commentary_dedup: CommentaryDedupCache | None = None,
        max_provider_attempts: int = 2,
        transient_retries_per_provider: int = 1,
        default_timeout_seconds: float = 6.0,
        backoff_base_seconds: float = 0.25,
        sleep_fn: Callable[[float], Any] = asyncio.sleep,
        random_fn: Callable[[], float] = random.random,
    ) -> None:
        self._adapters = adapters
        self._quota = quota_manager
        self._usage = usage_tracker
        self._breakers = circuit_breakers
        self._routes = routes
        self._token_budgets = token_budgets
        self._commentary_dedup = commentary_dedup or CommentaryDedupCache()
        self._max_attempts = max(1, max_provider_attempts)
        self._transient_retries = max(0, transient_retries_per_provider)
        self._default_timeout = default_timeout_seconds
        self._backoff_base = max(0.01, backoff_base_seconds)
        self._sleep = sleep_fn
        self._random = random_fn

    @property
    def quota_manager(self) -> AtomicQuotaManager:
        return self._quota

    @property
    def usage_tracker(self) -> UsageTrackerProtocol:
        return self._usage

    @property
    def circuit_breakers(self) -> CircuitBreakerRegistry:
        return self._breakers

    @property
    def commentary_dedup(self) -> CommentaryDedupCache:
        return self._commentary_dedup

    def _resolve_max_output_tokens(
        self,
        task_type: GatewayTask,
        target: RouteTarget,
        requested: int | None,
    ) -> int:
        budget = self._token_budgets[task_type]
        if target.provider == "groq" and target.model.startswith("openai/gpt-oss-"):
            # Reasoning models consume max_tokens internally before visible text.
            groq_cap = budget.groq_reasoning_output_tokens or max(budget.max_output_tokens, 256)
            return min(requested, groq_cap) if requested is not None else groq_cap
        return min(requested, budget.max_output_tokens) if requested is not None else budget.max_output_tokens

    def _retry_delay(self, attempt_idx: int) -> float:
        jitter = self._random() * 0.1
        return self._backoff_base * (2 ** attempt_idx) + jitter

    async def execute(self, request: GatewayRequest) -> AIResponse:
        task_type = request.task_type
        priority = TASK_PRIORITY[task_type]
        budget = self._token_budgets[task_type]

        # Event deduplication for commentary before consuming any quota.
        if task_type == "commentary" and request.dedup_key:
            cached = self._commentary_dedup.get(request.dedup_key)
            if cached is not None:
                self._usage.record_commentary_event("deduplicated")
                raise AIGatewayError(
                    "Duplicate commentary event skipped",
                    category="duplicate_event",
                    attempts=0,
                )

        input_est = estimate_tokens(request.system_prompt) + estimate_tokens(request.user_prompt)
        if input_est > budget.max_input_tokens:
            self._usage.record_rejection(
                provider="gateway",
                model="policy",
                task_type=task_type,
                reason="input_token_budget_exceeded",
            )
            raise AIGatewayError(
                f"Input token estimate ({input_est}) exceeds {task_type} budget ({budget.max_input_tokens})",
                category="token_budget_exceeded",
                attempts=0,
            )

        route = self._routes.get(task_type, ())
        if not route:
            raise AIGatewayError(
                f"No provider route configured for task '{task_type}'",
                category="unsupported_task",
                attempts=0,
            )

        max_targets = self._max_attempts if request.allow_fallback else 1
        targets = route[:max_targets]

        attempts = 0
        last_error: NormalizedAIError | None = None
        last_category = "provider_unavailable"

        for idx, target in enumerate(targets):
            adapter = self._adapters.get(target.provider)
            if adapter is None or not adapter.is_configured:
                self._usage.record_rejection(
                    provider=target.provider,
                    model=target.model,
                    task_type=task_type,
                    reason="missing_credentials",
                )
                last_category = "missing_credentials"
                continue

            breaker = self._breakers.get(target.provider, target.model)
            allowed_by_breaker, _is_probe = breaker.try_acquire()
            if not allowed_by_breaker:
                self._usage.record_rejection(
                    provider=target.provider,
                    model=target.model,
                    task_type=task_type,
                    reason="circuit_open",
                )
                last_category = "circuit_open"
                continue

            max_out = self._resolve_max_output_tokens(
                task_type, target, request.max_output_tokens
            )
            est_total = input_est + max_out

            try:
                reservation = self._quota.reserve(
                    provider=target.provider,
                    model=target.model,
                    task_type=task_type,
                    priority=priority,
                    estimated_tokens=est_total,
                )
            except QuotaRejection as rej:
                # Release half-open probe cleanly if quota blocked before sending.
                if _is_probe:
                    breaker.record_failure(
                        "quota_exhausted", retry_after=rej.retry_after
                    )
                self._usage.record_rejection(
                    provider=target.provider,
                    model=target.model,
                    task_type=task_type,
                    reason=rej.reason,
                )
                if task_type == "commentary":
                    self._usage.record_commentary_event("skipped_quota")
                last_category = rej.reason
                continue

            provider_req = AIRequest(
                task_type="ask" if task_type in ("ask_complex", "innings_summary") else task_type,
                system_prompt=request.system_prompt,
                user_prompt=request.user_prompt,
                model=target.model,
                temperature=request.temperature,
                max_output_tokens=max_out,
                json_mode=request.json_mode,
                timeout_seconds=request.timeout_seconds or self._default_timeout,
                input_token_estimate=input_est,
                priority=priority,
                allow_fallback=request.allow_fallback,
            )

            # Bounded retry ONLY on transient retryable errors (5xx/timeout),
            # never on 401/403/404/400/429/malformed.
            for retry_idx in range(self._transient_retries + 1):
                attempts += 1
                try:
                    resp = await adapter.generate(provider_req)
                    self._quota.reconcile(
                        reservation,
                        actual_total_tokens=resp.total_tokens,
                        rate_limit_headers=resp.rate_limit_headers,
                    )
                    breaker.record_success()
                    fallback_used = idx > 0
                    self._usage.record_success(
                        provider=resp.provider,
                        model=resp.model,
                        task_type=task_type,
                        input_tokens=resp.input_tokens,
                        output_tokens=resp.output_tokens,
                        total_tokens=resp.total_tokens,
                        latency_ms=resp.latency_ms,
                        fallback_used=fallback_used,
                    )
                    if task_type == "commentary" and request.dedup_key:
                        self._commentary_dedup.set(request.dedup_key, resp.text)

                    return AIResponse(
                        text=resp.text,
                        provider=resp.provider,
                        model=resp.model,
                        input_tokens=resp.input_tokens,
                        output_tokens=resp.output_tokens,
                        total_tokens=resp.total_tokens,
                        latency_ms=resp.latency_ms,
                        http_status=resp.http_status,
                        rate_limit_headers=resp.rate_limit_headers,
                        fallback_used=fallback_used,
                        error_category=None,
                    )
                except NormalizedAIError as exc:
                    last_error = exc
                    last_category = exc.category

                    should_retry_same = (
                        exc.retryable
                        and exc.category in ("timeout", "provider_error")
                        and retry_idx < self._transient_retries
                    )
                    if should_retry_same:
                        await self._sleep(self._retry_delay(retry_idx))
                        continue

                    self._quota.release_on_error(
                        reservation,
                        rate_limit_headers=exc.rate_limit_headers,
                        refund_request=False,
                    )
                    if exc.category == "rate_limit":
                        self._quota.record_cooldown(
                            target.provider,
                            target.model,
                            retry_after=exc.retry_after,
                            rate_limit_headers=exc.rate_limit_headers,
                        )
                    breaker.record_failure(
                        exc.category, retry_after=exc.retry_after
                    )
                    self._usage.record_failure(
                        provider=target.provider,
                        model=target.model,
                        task_type=task_type,
                        category=exc.category,
                        http_status=exc.http_status,
                    )
                    logger.warning(
                        "AI gateway failure task=%s provider=%s model=%s category=%s status=%s",
                        task_type,
                        target.provider,
                        target.model,
                        exc.category,
                        exc.http_status,
                    )
                    break

        raise AIGatewayError(
            f"All eligible AI providers unavailable for task '{task_type}' (last={last_category})",
            category=last_category,
            attempts=attempts,
            last_error=last_error,
        )

    def get_status_summary(self) -> dict[str, Any]:
        """Return secret-free status snapshot suitable for Stage 7 admin endpoint."""
        return {
            "providers": {
                name: {"configured": bool(adapter.is_configured)}
                for name, adapter in self._adapters.items()
            },
            "routes": {
                task: [{"provider": t.provider, "model": t.model} for t in chain]
                for task, chain in self._routes.items()
            },
            "quotas": self._quota.snapshot(),
            "circuit_breakers": self._breakers.snapshots(),
            "usage": self._usage.snapshot(),
            "commentary_dedup_cache_size": self._commentary_dedup.size(),
        }

    def get_admin_status_snapshot(self) -> dict[str, Any]:
        """Return strictly read-only, secret-free Stage 7 admin observability snapshot."""
        providers = {
            name: {"configured": bool(adapter.is_configured)}
            for name, adapter in self._adapters.items()
        }
        quotas = self._quota.snapshot()
        usage = self._usage.snapshot()

        routes_out: dict[str, Any] = {}
        configured_models: dict[str, tuple[str, str]] = {}
        for task, chain in self._routes.items():
            chain_list = [{"provider": t.provider, "model": t.model} for t in chain]
            for t in chain:
                configured_models[f"{t.provider}:{t.model}"] = (t.provider, t.model)
            routes_out[task] = {
                "primary": chain_list[0] if chain_list else None,
                "fallback": chain_list[1:] if len(chain_list) > 1 else [],
                "chain": chain_list,
            }

        for qkey, qdata in quotas.items():
            if qkey not in configured_models and isinstance(qdata, dict):
                prov = qdata.get("provider")
                mod = qdata.get("model")
                if prov and mod:
                    configured_models[qkey] = (str(prov), str(mod))

        model_health: list[dict[str, Any]] = []
        for model_key, (provider, model) in configured_models.items():
            cred_ok = bool(providers.get(provider, {}).get("configured", False))
            if hasattr(self._breakers, "peek_snapshot"):
                breaker_snap = self._breakers.peek_snapshot(provider, model)
            else:
                breaker_snap = self._breakers.snapshots().get(
                    model_key,
                    {
                        "state": "closed",
                        "consecutive_failures": 0,
                        "cooldown_remaining_seconds": 0.0,
                        "last_error_category": None,
                        "half_open_in_flight": False,
                    },
                )
            quota_snap = quotas.get(model_key) if isinstance(quotas, dict) else None
            app_budget = (quota_snap or {}).get("app_budget", {})
            provider_limits = (quota_snap or {}).get("provider_limits", {})
            quota_cooldown_rem = float((quota_snap or {}).get("cooldown_remaining_seconds") or 0.0)
            quota_cooldown_active = quota_cooldown_rem > 0.0

            b_state = breaker_snap.get("state", "closed")
            b_cooldown = float(breaker_snap.get("cooldown_remaining_seconds") or 0.0)
            effective_cooldown = max(b_cooldown, quota_cooldown_rem)

            # Determine local request eligibility without any network calls.
            eligibility_reason: str | None = None
            if not cred_ok:
                eligibility_reason = "missing_credentials"
            elif b_state == "open":
                eligibility_reason = "circuit_open"
            elif b_state == "half_open" and breaker_snap.get("half_open_in_flight"):
                eligibility_reason = "half_open_probe_in_flight"
            elif quota_cooldown_active:
                eligibility_reason = "quota_cooldown"
            elif app_budget.get("daily_remaining") == 0:
                eligibility_reason = "app_daily_exhausted"
            elif (
                isinstance(provider_limits.get("rpd"), dict)
                and provider_limits["rpd"].get("limit") is not None
                and app_budget.get("daily_used") is not None
                and app_budget["daily_used"] >= provider_limits["rpd"]["limit"]
            ):
                eligibility_reason = "provider_daily_exhausted"
            elif app_budget.get("rpm_remaining") == 0:
                eligibility_reason = "app_rpm_exhausted"

            model_health.append(
                {
                    "id": model_key,
                    "provider": provider,
                    "model": model,
                    "credentials_configured": cred_ok,
                    "circuit_breaker": {
                        "state": b_state,
                        "consecutive_failures": int(breaker_snap.get("consecutive_failures") or 0),
                        "cooldown_remaining_seconds": b_cooldown,
                        "last_error_category": breaker_snap.get("last_error_category"),
                        "half_open_in_flight": bool(breaker_snap.get("half_open_in_flight", False)),
                    },
                    "cooldown_active": effective_cooldown > 0.0,
                    "cooldown_remaining_seconds": effective_cooldown,
                    "eligible_for_request": eligibility_reason is None,
                    "eligibility_reason": eligibility_reason,
                }
            )

        return {
            "gateway": {
                "initialized": True,
                "available": any(p["configured"] for p in providers.values()),
                "providers": providers,
                "routes": routes_out,
                "commentary_dedup_cache_size": self._commentary_dedup.size(),
            },
            "model_health": model_health,
            "quotas": quotas,
            "usage": usage,
        }


def build_default_ai_gateway(settings: Settings) -> AIGateway:
    """Construct the approved Stage 3 AIGateway from centralized settings."""
    policies = [
        ModelQuotaPolicy(
            provider="google",
            model=settings.GOOGLE_AI_PRIMARY_MODEL,
            app_rpm_limit=settings.AI_GEMINI_PRIMARY_RPM_LIMIT,
            app_daily_limit=settings.AI_GEMINI_PRIMARY_DAILY_LIMIT,
            reserved_for_high_priority=settings.AI_RESERVED_SLOTS_FOR_ASK_AND_MOD,
            reserved_for_moderation=settings.AI_RESERVED_SLOTS_FOR_MODERATION,
            provider_rpm_limit=15,
            provider_rpd_limit=None,  # Unknown in Google AI Studio dashboard
            provider_tpm_limit=250_000,
            provider_tpd_limit=None,
            provider_rpm_source="dashboard_observed",
            provider_rpd_source="unverified",
            provider_tpm_source="dashboard_observed",
            provider_tpd_source="unverified",
        ),
        ModelQuotaPolicy(
            provider="google",
            model=settings.GOOGLE_AI_RESERVED_MODEL,
            app_rpm_limit=settings.AI_GEMINI_RESERVED_RPM_LIMIT,
            app_daily_limit=settings.AI_GEMINI_RESERVED_DAILY_LIMIT,
            reserved_for_high_priority=0,
            reserved_for_moderation=0,
            provider_rpm_limit=5,
            provider_rpd_limit=None,  # Unknown in Google AI Studio dashboard
            provider_tpm_limit=250_000,
            provider_tpd_limit=None,
            provider_rpm_source="dashboard_observed",
            provider_rpd_source="unverified",
            provider_tpm_source="dashboard_observed",
            provider_tpd_source="unverified",
        ),
        ModelQuotaPolicy(
            provider="groq",
            model=settings.GROQ_ASK_FALLBACK_MODEL,
            app_rpm_limit=settings.AI_GROQ_FALLBACK_RPM_LIMIT,
            app_daily_limit=settings.AI_GROQ_FALLBACK_DAILY_LIMIT,
            reserved_for_high_priority=1,
            reserved_for_moderation=0,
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
            model=settings.GROQ_MODERATION_MODEL,
            app_rpm_limit=settings.AI_GROQ_MODERATION_RPM_LIMIT,
            app_daily_limit=settings.AI_GROQ_MODERATION_DAILY_LIMIT,
            reserved_for_high_priority=0,
            reserved_for_moderation=0,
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

    token_budgets: dict[GatewayTask, TaskTokenBudget] = {
        "moderation": TaskTokenBudget(
            max_input_tokens=settings.AI_MODERATION_MAX_INPUT_TOKENS,
            max_output_tokens=settings.AI_MODERATION_MAX_OUTPUT_TOKENS,
            groq_reasoning_output_tokens=400,
        ),
        "ask": TaskTokenBudget(
            max_input_tokens=settings.AI_ASK_MAX_INPUT_TOKENS,
            max_output_tokens=settings.AI_ASK_MAX_OUTPUT_TOKENS,
            groq_reasoning_output_tokens=400,
        ),
        "ask_complex": TaskTokenBudget(
            max_input_tokens=settings.AI_ASK_MAX_INPUT_TOKENS,
            max_output_tokens=settings.AI_ASK_MAX_OUTPUT_TOKENS,
            groq_reasoning_output_tokens=400,
        ),
        "commentary": TaskTokenBudget(
            max_input_tokens=settings.AI_COMMENTARY_MAX_INPUT_TOKENS,
            max_output_tokens=settings.AI_COMMENTARY_MAX_OUTPUT_TOKENS,
            groq_reasoning_output_tokens=320,
        ),
        "innings_summary": TaskTokenBudget(
            max_input_tokens=2200,
            max_output_tokens=260,
            groq_reasoning_output_tokens=512,
        ),
    }

    routes = build_default_routes(
        google_primary_model=settings.GOOGLE_AI_PRIMARY_MODEL,
        google_reserved_model=settings.GOOGLE_AI_RESERVED_MODEL,
        groq_fallback_model=settings.GROQ_ASK_FALLBACK_MODEL,
        groq_moderation_model=settings.GROQ_MODERATION_MODEL,
        google_enabled=settings.GOOGLE_AI_ENABLED,
    )

    adapters: dict[str, AIProviderAdapter] = {
        "google": GoogleGeminiAdapter(
            api_key=settings.GOOGLE_AI_API_KEY,
            default_timeout_seconds=settings.GOOGLE_AI_TIMEOUT_SECONDS,
        ),
        "groq": GroqAdapter(
            api_key=settings.GROQ_API_KEY,
            default_timeout_seconds=settings.GROQ_TIMEOUT_SECONDS,
        ),
    }

    return AIGateway(
        adapters=adapters,
        quota_manager=AtomicQuotaManager(policies),
        usage_tracker=InMemoryUsageTracker(),
        circuit_breakers=CircuitBreakerRegistry(
            failure_threshold=settings.AI_CIRCUIT_FAILURE_THRESHOLD,
            recovery_seconds=settings.AI_CIRCUIT_RECOVERY_SECONDS,
            permanent_error_seconds=settings.AI_CIRCUIT_PERMANENT_ERROR_SECONDS,
        ),
        routes=routes,
        token_budgets=token_budgets,
        max_provider_attempts=settings.AI_MAX_PROVIDER_ATTEMPTS,
        transient_retries_per_provider=settings.AI_TRANSIENT_RETRIES_PER_PROVIDER,
        default_timeout_seconds=settings.GOOGLE_AI_TIMEOUT_SECONDS,
    )
