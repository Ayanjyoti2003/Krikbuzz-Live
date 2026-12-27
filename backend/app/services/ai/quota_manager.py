"""Atomic, thread-safe quota manager enforcing app-level and provider-level caps.

Guarantees:
- Reservations check cooldown, rolling 60-second RPM, UTC calendar-day cap,
  rolling 60-second TPM, UTC-day TPD, and priority-reserved RPM slots inside
  ONE lock acquisition — concurrent callers can never oversubscribe a model.
- Unknown provider daily quotas stay explicitly ``None`` (``quota_source="unverified"``).
- Actual ``usageMetadata`` / Groq token counts reconcile estimated reservations
  after each call completes.
"""

from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any, Callable, Literal

QuotaSource = Literal["app_budget", "dashboard_observed", "provider_header", "unverified"]


def estimate_tokens(text: str) -> int:
    """Conservative ~4 chars/token heuristic for pre-request quota checks."""
    if not text:
        return 0
    return max(1, (len(text) + 3) // 4)


@dataclass(frozen=True)
class ModelQuotaPolicy:
    provider: str
    model: str
    # Application-enforced stricter limits (always enforced)
    app_rpm_limit: int
    app_daily_limit: int
    reserved_for_high_priority: int = 0  # ask + moderation protected from commentary
    reserved_for_moderation: int = 0  # moderation protected from ask + commentary
    # Observed provider limits (may be None when unknown/unverified)
    provider_rpm_limit: int | None = None
    provider_rpd_limit: int | None = None
    provider_tpm_limit: int | None = None
    provider_tpd_limit: int | None = None
    provider_rpm_source: QuotaSource = "unverified"
    provider_rpd_source: QuotaSource = "unverified"
    provider_tpm_source: QuotaSource = "unverified"
    provider_tpd_source: QuotaSource = "unverified"


@dataclass
class QuotaReservation:
    reservation_id: int
    provider: str
    model: str
    task_type: str
    priority: int
    estimated_tokens: int
    mono_ts: float
    utc_day: date
    reconciled: bool = False


class _ModelBucket:
    def __init__(self, policy: ModelQuotaPolicy) -> None:
        self.policy = policy
        self.minute_requests: deque[tuple[float, int]] = deque()  # (mono_ts, reservation_id)
        self.minute_tokens: deque[tuple[float, int, int]] = deque()  # (mono_ts, reservation_id, tokens)
        self.utc_day: date | None = None
        self.daily_requests = 0
        self.daily_tokens = 0
        self.cooldown_until = 0.0
        self.observed_headers: dict[str, str] = {}
        self.last_header_at: str | None = None
        self.reservations_by_id: dict[int, tuple[float, int, date]] = {}


class QuotaRejection(RuntimeError):
    """Raised when a model's quota/cooldown rejects a reservation attempt."""

    def __init__(self, message: str, *, reason: str, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.reason = reason
        self.retry_after = retry_after


class AtomicQuotaManager:
    """Thread-safe shared quota manager across all providers, models, and tasks."""

    def __init__(
        self,
        policies: list[ModelQuotaPolicy],
        *,
        clock_mono: Callable[[], float] = time.monotonic,
        clock_utc: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> None:
        self._lock = threading.Lock()
        self._clock_mono = clock_mono
        self._clock_utc = clock_utc
        self._next_id = 0
        self._buckets: dict[str, _ModelBucket] = {
            self._key(p.provider, p.model): _ModelBucket(p) for p in policies
        }

    @staticmethod
    def _key(provider: str, model: str) -> str:
        return f"{provider}:{model}"

    def _roll_windows(self, bucket: _ModelBucket, mono_now: float, today: date) -> None:
        cutoff = mono_now - 60.0
        while bucket.minute_requests and bucket.minute_requests[0][0] <= cutoff:
            bucket.minute_requests.popleft()
        while bucket.minute_tokens and bucket.minute_tokens[0][0] <= cutoff:
            bucket.minute_tokens.popleft()

        if bucket.utc_day != today:
            bucket.utc_day = today
            bucket.daily_requests = 0
            bucket.daily_tokens = 0
            bucket.reservations_by_id.clear()

    def _get_or_create_bucket(self, provider: str, model: str) -> _ModelBucket:
        key = self._key(provider, model)
        bucket = self._buckets.get(key)
        if bucket is None:
            # Fail conservative for any unconfigured model.
            bucket = _ModelBucket(
                ModelQuotaPolicy(
                    provider=provider,
                    model=model,
                    app_rpm_limit=1,
                    app_daily_limit=10,
                )
            )
            self._buckets[key] = bucket
        return bucket

    def reserve(
        self,
        *,
        provider: str,
        model: str,
        task_type: str,
        priority: int,
        estimated_tokens: int,
    ) -> QuotaReservation:
        """Atomically reserve one request + estimated tokens, or raise ``QuotaRejection``.

        Priority levels:
        - ``>= 3``: moderation (can use all slots up to app RPM ceiling)
        - ``== 2``: ask / ask_complex (leaves ``reserved_for_moderation``)
        - ``<= 1``: commentary (leaves ``reserved_for_high_priority``)
        """
        safe_est = max(0, int(estimated_tokens))
        with self._lock:
            mono_now = self._clock_mono()
            today = self._clock_utc().date()
            bucket = self._get_or_create_bucket(provider, model)
            p = bucket.policy
            self._roll_windows(bucket, mono_now, today)

            if mono_now < bucket.cooldown_until:
                rem = round(bucket.cooldown_until - mono_now, 1)
                raise QuotaRejection(
                    f"Model {provider}:{model} cooling down ({rem}s remaining)",
                    reason="cooldown",
                    retry_after=rem,
                )

            if bucket.daily_requests >= p.app_daily_limit:
                raise QuotaRejection(
                    f"Daily application cap reached for {provider}:{model} ({p.app_daily_limit})",
                    reason="app_daily_exhausted",
                )

            if p.provider_rpd_limit is not None and bucket.daily_requests >= p.provider_rpd_limit:
                raise QuotaRejection(
                    f"Observed provider RPD limit reached for {provider}:{model}",
                    reason="provider_daily_exhausted",
                )

            used_rpm = len(bucket.minute_requests)
            effective_rpm = p.app_rpm_limit
            if p.provider_rpm_limit is not None:
                effective_rpm = min(effective_rpm, p.provider_rpm_limit)
            remaining_rpm = effective_rpm - used_rpm

            if priority <= 1 and remaining_rpm <= p.reserved_for_high_priority:
                raise QuotaRejection(
                    f"RPM headroom reserved for Ask/moderation on {provider}:{model}",
                    reason="priority_reserved_rpm",
                )
            if priority == 2 and remaining_rpm <= p.reserved_for_moderation:
                raise QuotaRejection(
                    f"RPM headroom reserved for moderation on {provider}:{model}",
                    reason="priority_reserved_rpm",
                )
            if remaining_rpm <= 0:
                raise QuotaRejection(
                    f"RPM limit reached for {provider}:{model} ({effective_rpm}/min)",
                    reason="rpm_exhausted",
                )

            used_tpm = sum(entry[2] for entry in bucket.minute_tokens)
            if p.provider_tpm_limit is not None and used_tpm + safe_est > p.provider_tpm_limit:
                raise QuotaRejection(
                    f"TPM budget exceeded for {provider}:{model}",
                    reason="tpm_exhausted",
                )

            if p.provider_tpd_limit is not None and bucket.daily_tokens + safe_est > p.provider_tpd_limit:
                raise QuotaRejection(
                    f"TPD budget exceeded for {provider}:{model}",
                    reason="tpd_exhausted",
                )

            self._next_id += 1
            res_id = self._next_id
            bucket.minute_requests.append((mono_now, res_id))
            bucket.minute_tokens.append((mono_now, res_id, safe_est))
            bucket.daily_requests += 1
            bucket.daily_tokens += safe_est
            bucket.reservations_by_id[res_id] = (mono_now, safe_est, today)

            return QuotaReservation(
                reservation_id=res_id,
                provider=provider,
                model=model,
                task_type=task_type,
                priority=priority,
                estimated_tokens=safe_est,
                mono_ts=mono_now,
                utc_day=today,
            )

    def reconcile(
        self,
        reservation: QuotaReservation,
        *,
        actual_total_tokens: int | None,
        rate_limit_headers: dict[str, str] | None = None,
    ) -> None:
        """Replace estimated token reservation with actual provider-reported usage."""
        with self._lock:
            if reservation.reconciled:
                return
            reservation.reconciled = True

            mono_now = self._clock_mono()
            today = self._clock_utc().date()
            bucket = self._get_or_create_bucket(reservation.provider, reservation.model)
            self._roll_windows(bucket, mono_now, today)

            if rate_limit_headers:
                bucket.observed_headers.update(rate_limit_headers)
                bucket.last_header_at = self._clock_utc().isoformat()

            tracked = bucket.reservations_by_id.pop(reservation.reservation_id, None)
            if tracked is None or actual_total_tokens is None:
                return

            orig_ts, orig_est, orig_day = tracked
            actual = max(0, int(actual_total_tokens))
            delta = actual - orig_est

            if orig_day == bucket.utc_day:
                bucket.daily_tokens = max(0, bucket.daily_tokens + delta)

            for idx, (ts, rid, _) in enumerate(bucket.minute_tokens):
                if rid == reservation.reservation_id:
                    bucket.minute_tokens[idx] = (ts, rid, actual)
                    break

    def release_on_error(
        self,
        reservation: QuotaReservation,
        *,
        rate_limit_headers: dict[str, str] | None = None,
        refund_request: bool = False,
    ) -> None:
        """Clean up token estimates on failed calls (optionally refunding local pre-call fails)."""
        with self._lock:
            if reservation.reconciled:
                return
            reservation.reconciled = True

            mono_now = self._clock_mono()
            today = self._clock_utc().date()
            bucket = self._get_or_create_bucket(reservation.provider, reservation.model)
            self._roll_windows(bucket, mono_now, today)

            if rate_limit_headers:
                bucket.observed_headers.update(rate_limit_headers)
                bucket.last_header_at = self._clock_utc().isoformat()

            tracked = bucket.reservations_by_id.pop(reservation.reservation_id, None)
            if tracked is None:
                return
            _, orig_est, orig_day = tracked

            # Refund estimated tokens since no completion tokens were confirmed.
            if orig_day == bucket.utc_day:
                bucket.daily_tokens = max(0, bucket.daily_tokens - orig_est)
                if refund_request:
                    bucket.daily_requests = max(0, bucket.daily_requests - 1)

            bucket.minute_tokens = deque(
                item for item in bucket.minute_tokens if item[1] != reservation.reservation_id
            )
            if refund_request:
                bucket.minute_requests = deque(
                    item for item in bucket.minute_requests if item[1] != reservation.reservation_id
                )

    def record_cooldown(
        self,
        provider: str,
        model: str,
        *,
        retry_after: float | None,
        default_seconds: float = 30.0,
        rate_limit_headers: dict[str, str] | None = None,
    ) -> float:
        """Record a provider 429 cooldown respecting ``Retry-After``."""
        delay = retry_after if retry_after is not None else default_seconds
        delay = max(1.0, min(delay, 3600.0))
        with self._lock:
            mono_now = self._clock_mono()
            bucket = self._get_or_create_bucket(provider, model)
            bucket.cooldown_until = max(bucket.cooldown_until, mono_now + delay)
            if rate_limit_headers:
                bucket.observed_headers.update(rate_limit_headers)
                bucket.last_header_at = self._clock_utc().isoformat()
            return round(bucket.cooldown_until - mono_now, 2)

    def snapshot(self) -> dict[str, Any]:
        """Return strictly read-only observability data without mutating windows or counters."""
        with self._lock:
            mono_now = self._clock_mono()
            today = self._clock_utc().date()
            cutoff = mono_now - 60.0
            out: dict[str, Any] = {}
            for key, bucket in self._buckets.items():
                p = bucket.policy
                rpm_used = sum(1 for ts, _ in bucket.minute_requests if ts > cutoff)
                used_tpm = sum(tok for ts, _, tok in bucket.minute_tokens if ts > cutoff)
                is_today = bucket.utc_day == today
                daily_used = bucket.daily_requests if is_today else 0
                daily_tokens = bucket.daily_tokens if is_today else 0
                cooldown_rem = max(0.0, round(bucket.cooldown_until - mono_now, 2))
                safe_headers = {
                    hk: hv
                    for hk, hv in bucket.observed_headers.items()
                    if (
                        hk.lower() == "retry-after"
                        or "ratelimit" in hk.lower()
                        or "x-goog-quota" in hk.lower()
                    )
                }
                out[key] = {
                    "provider": p.provider,
                    "model": p.model,
                    "utc_day": today.isoformat(),
                    "app_budget": {
                        "quota_source": "app_budget",
                        "rpm_limit": p.app_rpm_limit,
                        "rpm_used": rpm_used,
                        "rpm_remaining": max(0, p.app_rpm_limit - rpm_used),
                        "daily_limit": p.app_daily_limit,
                        "daily_used": daily_used,
                        "daily_remaining": max(0, p.app_daily_limit - daily_used),
                        "reserved_for_high_priority": p.reserved_for_high_priority,
                        "reserved_for_moderation": p.reserved_for_moderation,
                    },
                    "provider_limits": {
                        "rpm": {"limit": p.provider_rpm_limit, "source": p.provider_rpm_source},
                        "rpd": {"limit": p.provider_rpd_limit, "source": p.provider_rpd_source},
                        "tpm": {"limit": p.provider_tpm_limit, "source": p.provider_tpm_source},
                        "tpd": {"limit": p.provider_tpd_limit, "source": p.provider_tpd_source},
                    },
                    "tokens_used_minute": used_tpm,
                    "tokens_used_day": daily_tokens,
                    "cooldown_active": cooldown_rem > 0.0,
                    "cooldown_remaining_seconds": cooldown_rem,
                    "observed_headers": safe_headers,
                    "last_header_at": bucket.last_header_at,
                }
            return out
