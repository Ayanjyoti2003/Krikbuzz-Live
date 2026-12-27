"""Normalized AI provider interfaces, request/response models, and error taxonomy."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

AITaskType = Literal["moderation", "ask", "commentary", "discovery"]
AIProviderName = Literal["google", "groq"]
AIErrorCategory = Literal[
    "missing_credentials",
    "invalid_credentials",
    "unsupported_model",
    "rate_limit",
    "timeout",
    "provider_error",
    "malformed_response",
    "bad_request",
    "quota_exhausted",
    "circuit_open",
]

_SECRET_PATTERN = re.compile(
    r"(AIza[0-9A-Za-z\-_]{20,}|gsk_[0-9A-Za-z]{20,}|key=[0-9A-Za-z\-_]{10,})"
)


def sanitize_error_text(text: str, extra_secrets: tuple[str, ...] = ()) -> str:
    """Scrub API keys or credential-like substrings before logging or returning errors."""
    cleaned = str(text or "")
    for secret in extra_secrets:
        if secret and len(secret) >= 6:
            cleaned = cleaned.replace(secret, "[REDACTED]")
    cleaned = _SECRET_PATTERN.sub("[REDACTED]", cleaned)
    return cleaned[:400]


def parse_retry_after_header(headers: dict[str, Any] | None) -> float | None:
    """Extract numeric ``Retry-After`` seconds from HTTP headers if present."""
    if not headers:
        return None
    raw = None
    for key, val in headers.items():
        if key.lower() == "retry-after":
            raw = val
            break
    if raw is None:
        return None
    try:
        value = float(str(raw).strip())
        return max(0.5, min(value, 3600.0))
    except ValueError:
        return None


def extract_rate_limit_headers(headers: Any) -> dict[str, str]:
    """Keep only non-sensitive rate-limit headers for observability."""
    if not headers:
        return {}
    captured: dict[str, str] = {}
    for key, val in headers.items():
        lk = str(key).lower()
        if lk == "retry-after" or "ratelimit" in lk or "x-goog-quota" in lk:
            captured[lk] = str(val)
    return captured


class NormalizedAIError(RuntimeError):
    """Structured error carrying retryability, category, and rate-limit metadata."""

    def __init__(
        self,
        message: str,
        *,
        category: AIErrorCategory,
        provider: str,
        model: str | None = None,
        retryable: bool = False,
        http_status: int | None = None,
        retry_after: float | None = None,
        rate_limit_headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(sanitize_error_text(message))
        self.category = category
        self.provider = provider
        self.model = model
        self.retryable = retryable
        self.http_status = http_status
        self.retry_after = retry_after
        self.rate_limit_headers = rate_limit_headers or {}


@dataclass(frozen=True)
class AIRequest:
    task_type: AITaskType
    system_prompt: str
    user_prompt: str
    model: str
    temperature: float = 0.0
    max_output_tokens: int = 128
    json_mode: bool = False
    timeout_seconds: float = 6.0
    input_token_estimate: int | None = None
    priority: int = 1  # Higher = more important (moderation > ask > commentary)
    allow_fallback: bool = True


@dataclass(frozen=True)
class AIResponse:
    text: str
    provider: AIProviderName
    model: str
    input_tokens: int | None = None
    output_tokens: int | None = None
    total_tokens: int | None = None
    latency_ms: float = 0.0
    http_status: int = 200
    rate_limit_headers: dict[str, str] = field(default_factory=dict)
    fallback_used: bool = False
    error_category: AIErrorCategory | None = None


@dataclass(frozen=True)
class ModelCapability:
    provider: AIProviderName
    model_id: str
    display_name: str
    supported_generation_methods: tuple[str, ...]
    supports_generate_content: bool
    input_token_limit: int | None = None
    output_token_limit: int | None = None
    active: bool | None = None


class AIProviderAdapter(Protocol):
    @property
    def provider_name(self) -> AIProviderName: ...

    @property
    def is_configured(self) -> bool: ...

    async def generate(self, request: AIRequest) -> AIResponse: ...

    async def list_models(self) -> list[ModelCapability]: ...
