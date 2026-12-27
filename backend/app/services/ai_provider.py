"""Modular LLM provider abstraction with Groq implementation and quota control.

Quota strategy (single-process, no Redis):
- Priority tiers: ``moderation`` (highest) > ``ask`` > ``commentary`` (lowest).
- Tracks recent successful/attempted calls in a 60-second sliding window so
  low-priority commentary never consumes RPM headroom reserved for Ask the
  Match and fail-closed chat moderation.
- Extracts ``Retry-After`` on HTTP 429 and enters a cooldown period to avoid
  retry storms.
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections import deque
from typing import Literal, Protocol

AIPriority = Literal["moderation", "ask", "commentary"]


class AIProviderError(RuntimeError):
    """Base exception for LLM provider failures."""


class AIMissingCredentialsError(AIProviderError):
    """Raised when no valid API key is configured for the provider."""


class AITimeoutError(AIProviderError):
    """Raised when a provider call exceeds the configured timeout."""


class AIRateLimitError(AIProviderError):
    """Raised when the provider rejects a request due to rate limiting or quota policy."""

    def __init__(self, message: str, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.retry_after = retry_after


class AIProvider(Protocol):
    @property
    def is_configured(self) -> bool: ...

    @property
    def model_name(self) -> str: ...

    async def complete(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        temperature: float = 0.2,
        max_tokens: int = 256,
        json_mode: bool = False,
        priority: AIPriority = "ask",
    ) -> str: ...


def _is_usable_key(api_key: str) -> bool:
    cleaned = (api_key or "").strip()
    if not cleaned:
        return False
    upper = cleaned.upper()
    if upper.startswith("YOUR_") or "REPLACE_WITH" in upper:
        return False
    return True


def parse_retry_after(exc: Exception) -> float | None:
    """Extract numeric ``Retry-After`` seconds from an SDK exception if present."""
    response = getattr(exc, "response", None)
    headers = getattr(response, "headers", None)
    if not headers:
        return None
    raw = headers.get("retry-after") or headers.get("Retry-After")
    if raw is None:
        return None
    try:
        value = float(str(raw).strip())
        return max(0.5, min(value, 300.0))
    except ValueError:
        return None


class AIQuotaCoordinator:
    """Thread-safe RPM window, daily commentary cap, and 429 cooldown tracker."""

    def __init__(
        self,
        rpm_limit: int = 10,
        reserved_for_high_priority: int = 4,
        reserved_for_moderation: int = 2,
        default_cooldown_seconds: float = 15.0,
        max_commentary_calls_per_day: int = 30,
    ) -> None:
        self.rpm_limit = rpm_limit
        self.reserved_for_high_priority = min(reserved_for_high_priority, rpm_limit)
        self.reserved_for_moderation = min(reserved_for_moderation, rpm_limit)
        self.default_cooldown_seconds = default_cooldown_seconds
        self.max_commentary_calls_per_day = max_commentary_calls_per_day
        self._lock = threading.Lock()
        self._timestamps: deque[float] = deque()
        self._commentary_day_timestamps: deque[float] = deque()
        self._cooldown_until: float = 0.0

    def _prune(self, now: float) -> None:
        cutoff = now - 60.0
        while self._timestamps and self._timestamps[0] <= cutoff:
            self._timestamps.popleft()
        day_cutoff = now - 86_400.0
        while self._commentary_day_timestamps and self._commentary_day_timestamps[0] <= day_cutoff:
            self._commentary_day_timestamps.popleft()

    def try_acquire(self, priority: AIPriority, now: float | None = None) -> None:
        """Reserve one RPM slot for ``priority`` or raise ``AIRateLimitError``."""
        ts = time.monotonic() if now is None else now
        with self._lock:
            if ts < self._cooldown_until:
                remaining = round(self._cooldown_until - ts, 1)
                raise AIRateLimitError(
                    f"AI provider cooling down after rate limit ({remaining}s remaining)",
                    retry_after=remaining,
                )

            self._prune(ts)
            used = len(self._timestamps)
            remaining_slots = self.rpm_limit - used

            if (
                priority == "commentary"
                and self.max_commentary_calls_per_day > 0
                and len(self._commentary_day_timestamps) >= self.max_commentary_calls_per_day
            ):
                raise AIRateLimitError(
                    "Daily AI commentary budget reached; preserving quota for moderation and Q&A"
                )
            if priority == "commentary" and remaining_slots <= self.reserved_for_high_priority:
                raise AIRateLimitError(
                    "AI RPM headroom reserved for Ask the Match and moderation"
                )
            if priority == "ask" and remaining_slots <= self.reserved_for_moderation:
                raise AIRateLimitError(
                    "AI RPM headroom reserved for chat moderation"
                )
            if remaining_slots <= 0:
                raise AIRateLimitError("Local AI RPM limit reached; please retry shortly")

            self._timestamps.append(ts)
            if priority == "commentary":
                self._commentary_day_timestamps.append(ts)

    def record_rate_limit(
        self,
        retry_after: float | None = None,
        now: float | None = None,
    ) -> float:
        """Enter cooldown honoring provider ``Retry-After`` (prevents retry storms)."""
        ts = time.monotonic() if now is None else now
        delay = retry_after if retry_after is not None else self.default_cooldown_seconds
        delay = max(1.0, min(delay, 300.0))
        with self._lock:
            self._cooldown_until = max(self._cooldown_until, ts + delay)
            return self._cooldown_until - ts

    def cooldown_remaining(self, now: float | None = None) -> float:
        ts = time.monotonic() if now is None else now
        with self._lock:
            return max(0.0, self._cooldown_until - ts)


class GroqAIProvider:
    """Groq Chat Completions wrapper running off the asyncio event loop."""

    def __init__(
        self,
        api_key: str,
        model: str = "openai/gpt-oss-20b",
        timeout_seconds: float = 6.0,
        quota: AIQuotaCoordinator | None = None,
    ) -> None:
        self._api_key = (api_key or "").strip()
        self._model = model
        self._timeout = timeout_seconds
        self._quota = quota
        self._client = None

    @property
    def is_configured(self) -> bool:
        return _is_usable_key(self._api_key)

    @property
    def model_name(self) -> str:
        return self._model

    @property
    def quota(self) -> AIQuotaCoordinator | None:
        return self._quota

    def _get_client(self):
        if self._client is None:
            from groq import Groq

            self._client = Groq(
                api_key=self._api_key,
                timeout=self._timeout,
                max_retries=0,
            )
        return self._client

    def _call_sync(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float,
        max_tokens: int,
        json_mode: bool,
    ) -> str:
        from groq import APITimeoutError, RateLimitError

        client = self._get_client()
        kwargs: dict = {
            "model": self._model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if json_mode:
            kwargs["response_format"] = {"type": "json_object"}
        # Reasoning models (e.g. openai/gpt-oss-20b) spend max_tokens on internal
        # reasoning before emitting visible text/JSON; keep reasoning low so
        # short commentary, Q&A, and moderation replies stay fast and complete.
        if self._model.startswith("openai/gpt-oss-"):
            kwargs["reasoning_effort"] = "low"

        try:
            response = client.chat.completions.create(**kwargs)
        except APITimeoutError as exc:
            raise AITimeoutError(f"Groq request timed out after {self._timeout}s") from exc
        except RateLimitError as exc:
            retry_after = parse_retry_after(exc)
            if self._quota is not None:
                applied = self._quota.record_rate_limit(retry_after)
                raise AIRateLimitError(
                    f"Groq rate limit exceeded (cooling down {applied:.1f}s)",
                    retry_after=applied,
                ) from exc
            raise AIRateLimitError(
                "Groq rate limit exceeded",
                retry_after=retry_after,
            ) from exc
        except Exception as exc:
            raise AIProviderError(f"Groq API error: {exc}") from exc

        choices = getattr(response, "choices", None) or []
        if not choices:
            raise AIProviderError("Groq returned no completion choices")
        content = getattr(choices[0].message, "content", None)
        if not content or not content.strip():
            raise AIProviderError("Groq returned an empty response")
        return content.strip()

    async def complete(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        temperature: float = 0.2,
        max_tokens: int = 256,
        json_mode: bool = False,
        priority: AIPriority = "ask",
    ) -> str:
        if not self.is_configured:
            raise AIMissingCredentialsError("GROQ_API_KEY is not configured")

        if self._quota is not None:
            self._quota.try_acquire(priority)

        try:
            return await asyncio.wait_for(
                asyncio.to_thread(
                    self._call_sync,
                    system_prompt,
                    user_prompt,
                    temperature,
                    max_tokens,
                    json_mode,
                ),
                timeout=self._timeout + 1.0,
            )
        except asyncio.TimeoutError as exc:
            raise AITimeoutError(f"Groq request timed out after {self._timeout}s") from exc
