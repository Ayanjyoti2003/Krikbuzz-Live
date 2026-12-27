"""Per-(provider, model) circuit breaker with closed, open, and half-open states."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Literal

CircuitState = Literal["closed", "open", "half_open"]

_PERMANENT_ERROR_CATEGORIES = frozenset(
    {"invalid_credentials", "missing_credentials", "unsupported_model"}
)


@dataclass(frozen=True)
class CircuitSnapshot:
    key: str
    state: CircuitState
    consecutive_failures: int
    open_until_epoch_offset: float
    last_error_category: str | None
    half_open_in_flight: bool


class ModelCircuitBreaker:
    """Thread-safe circuit breaker isolating failures per provider/model pair.

    - ``closed``: normal operation.
    - ``open``: blocks calls until ``recovery_seconds`` (or ``Retry-After``) passes.
    - ``half_open``: allows exactly ONE probe call; success closes, failure re-opens.
    - Permanent credential/model errors open the circuit immediately for
      ``permanent_error_seconds`` to avoid hammering misconfigured endpoints.
    """

    def __init__(
        self,
        key: str,
        *,
        failure_threshold: int = 3,
        recovery_seconds: float = 30.0,
        permanent_error_seconds: float = 900.0,
    ) -> None:
        self.key = key
        self.failure_threshold = failure_threshold
        self.recovery_seconds = recovery_seconds
        self.permanent_error_seconds = permanent_error_seconds

        self._lock = threading.Lock()
        self._state: CircuitState = "closed"
        self._consecutive_failures = 0
        self._opened_until = 0.0
        self._half_open_in_flight = False
        self._last_error_category: str | None = None

    def try_acquire(self, now: float | None = None) -> tuple[bool, bool]:
        """Return ``(allowed, is_probe)`` for a candidate provider/model call."""
        ts = time.monotonic() if now is None else now
        with self._lock:
            if self._state == "closed":
                return True, False

            if self._state == "open":
                if ts >= self._opened_until:
                    self._state = "half_open"
                    self._half_open_in_flight = True
                    return True, True
                return False, False

            # half_open: allow strictly one probe at a time.
            if not self._half_open_in_flight:
                self._half_open_in_flight = True
                return True, True
            return False, False

    def record_success(self) -> None:
        with self._lock:
            self._state = "closed"
            self._consecutive_failures = 0
            self._opened_until = 0.0
            self._half_open_in_flight = False
            self._last_error_category = None

    def record_failure(
        self,
        category: str,
        *,
        retry_after: float | None = None,
        now: float | None = None,
    ) -> CircuitState:
        """Update circuit state after an error; return resulting state."""
        ts = time.monotonic() if now is None else now
        with self._lock:
            self._half_open_in_flight = False
            self._last_error_category = category

            if category in _PERMANENT_ERROR_CATEGORIES:
                self._state = "open"
                self._consecutive_failures += 1
                self._opened_until = max(
                    self._opened_until, ts + self.permanent_error_seconds
                )
                return self._state

            if category == "bad_request":
                # Caller-specific validation errors do not trip the shared breaker.
                return self._state

            self._consecutive_failures += 1
            if category == "rate_limit":
                cooldown = (
                    max(1.0, min(retry_after, 3600.0))
                    if retry_after is not None
                    else self.recovery_seconds
                )
                self._state = "open"
                self._opened_until = max(self._opened_until, ts + cooldown)
                return self._state

            if self._state == "half_open" or self._consecutive_failures >= self.failure_threshold:
                cooldown = (
                    max(1.0, min(retry_after, 3600.0))
                    if retry_after is not None
                    else self.recovery_seconds
                )
                self._state = "open"
                self._opened_until = max(self._opened_until, ts + cooldown)
            return self._state

    def snapshot(self, now: float | None = None) -> CircuitSnapshot:
        ts = time.monotonic() if now is None else now
        with self._lock:
            state = self._state
            remaining = max(0.0, round(self._opened_until - ts, 2))
            if state == "open" and ts >= self._opened_until:
                state = "half_open"
            return CircuitSnapshot(
                key=self.key,
                state=state,
                consecutive_failures=self._consecutive_failures,
                open_until_epoch_offset=remaining,
                last_error_category=self._last_error_category,
                half_open_in_flight=self._half_open_in_flight,
            )


class CircuitBreakerRegistry:
    """Lazy registry managing one ``ModelCircuitBreaker`` per ``provider:model``."""

    def __init__(
        self,
        *,
        failure_threshold: int = 3,
        recovery_seconds: float = 30.0,
        permanent_error_seconds: float = 900.0,
    ) -> None:
        self._failure_threshold = failure_threshold
        self._recovery_seconds = recovery_seconds
        self._permanent_error_seconds = permanent_error_seconds
        self._lock = threading.Lock()
        self._breakers: dict[str, ModelCircuitBreaker] = {}

    def get(self, provider: str, model: str) -> ModelCircuitBreaker:
        key = f"{provider}:{model}"
        with self._lock:
            breaker = self._breakers.get(key)
            if breaker is None:
                breaker = ModelCircuitBreaker(
                    key,
                    failure_threshold=self._failure_threshold,
                    recovery_seconds=self._recovery_seconds,
                    permanent_error_seconds=self._permanent_error_seconds,
                )
                self._breakers[key] = breaker
            return breaker

    def peek_snapshot(self, provider: str, model: str, now: float | None = None) -> dict:
        """Return breaker snapshot without creating or mutating registry entries."""
        key = f"{provider}:{model}"
        with self._lock:
            breaker = self._breakers.get(key)
        if breaker is None:
            return {
                "state": "closed",
                "consecutive_failures": 0,
                "cooldown_remaining_seconds": 0.0,
                "last_error_category": None,
                "half_open_in_flight": False,
            }
        snap = breaker.snapshot(now=now)
        return {
            "state": snap.state,
            "consecutive_failures": snap.consecutive_failures,
            "cooldown_remaining_seconds": snap.open_until_epoch_offset,
            "last_error_category": snap.last_error_category,
            "half_open_in_flight": snap.half_open_in_flight,
        }

    def snapshots(self, now: float | None = None) -> dict[str, dict]:
        with self._lock:
            items = list(self._breakers.items())
        return {
            key: {
                "state": snap.state,
                "consecutive_failures": snap.consecutive_failures,
                "cooldown_remaining_seconds": snap.open_until_epoch_offset,
                "last_error_category": snap.last_error_category,
                "half_open_in_flight": snap.half_open_in_flight,
            }
            for key, breaker in items
            for snap in (breaker.snapshot(now=now),)
        }
