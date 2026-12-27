"""Groq SDK adapter returning normalized AIResponse / NormalizedAIError."""

from __future__ import annotations

import asyncio
import time
from typing import Any

from app.services.ai.provider_interface import (
    AIRequest,
    AIResponse,
    ModelCapability,
    NormalizedAIError,
    extract_rate_limit_headers,
    parse_retry_after_header,
    sanitize_error_text,
)


def _is_usable_key(api_key: str) -> bool:
    cleaned = (api_key or "").strip()
    if not cleaned:
        return False
    upper = cleaned.upper()
    if upper.startswith("YOUR_") or "REPLACE_WITH" in upper:
        return False
    return True


class GroqAdapter:
    """Normalized async adapter wrapping ``groq.Groq`` off the event loop."""

    def __init__(
        self,
        api_key: str,
        *,
        default_timeout_seconds: float = 6.0,
        client_override: Any | None = None,
    ) -> None:
        self._api_key = (api_key or "").strip()
        self._default_timeout = default_timeout_seconds
        self._client = client_override

    @property
    def provider_name(self) -> str:
        return "groq"

    @property
    def is_configured(self) -> bool:
        return self._client is not None or _is_usable_key(self._api_key)

    def _get_client(self):
        if self._client is None:
            from groq import Groq

            self._client = Groq(
                api_key=self._api_key,
                timeout=self._default_timeout,
                max_retries=0,
            )
        return self._client

    def _list_models_sync(self) -> list[ModelCapability]:
        client = self._get_client()
        try:
            listing = client.models.list()
        except Exception as exc:
            status = getattr(exc, "status_code", None)
            category = "invalid_credentials" if status in (401, 403) else "provider_error"
            raise NormalizedAIError(
                sanitize_error_text(f"Groq model listing failed: {exc}", (self._api_key,)),
                category=category,
                provider="groq",
                retryable=status is None or (isinstance(status, int) and status >= 500),
                http_status=status if isinstance(status, int) else None,
            ) from exc

        results: list[ModelCapability] = []
        for item in getattr(listing, "data", None) or []:
            model_id = str(getattr(item, "id", "") or "").strip()
            if not model_id:
                continue
            active = getattr(item, "active", None)
            results.append(
                ModelCapability(
                    provider="groq",
                    model_id=model_id,
                    display_name=model_id,
                    supported_generation_methods=("chat.completions",),
                    supports_generate_content=bool(active is not False),
                    input_token_limit=None,
                    output_token_limit=None,
                    active=active if isinstance(active, bool) else None,
                )
            )
        return results

    async def list_models(self) -> list[ModelCapability]:
        if not self.is_configured:
            raise NormalizedAIError(
                "GROQ_API_KEY is not configured",
                category="missing_credentials",
                provider="groq",
                retryable=False,
            )
        return await asyncio.wait_for(
            asyncio.to_thread(self._list_models_sync),
            timeout=self._default_timeout + 1.0,
        )

    def _generate_sync(self, request: AIRequest) -> AIResponse:
        client = self._get_client()
        kwargs: dict[str, Any] = {
            "model": request.model,
            "messages": [
                {"role": "system", "content": request.system_prompt},
                {"role": "user", "content": request.user_prompt},
            ],
            "temperature": request.temperature,
            "max_tokens": request.max_output_tokens,
        }
        if request.json_mode:
            kwargs["response_format"] = {"type": "json_object"}
        if request.model.startswith("openai/gpt-oss-"):
            kwargs["reasoning_effort"] = "low"

        t0 = time.monotonic()
        try:
            # Prefer raw response headers when the SDK supports with_raw_response.
            if hasattr(client.chat.completions, "with_raw_response"):
                raw_resp = client.chat.completions.with_raw_response.create(**kwargs)
                headers = extract_rate_limit_headers(getattr(raw_resp, "headers", None))
                http_status = int(getattr(raw_resp, "status_code", 200))
                response = raw_resp.parse()
            else:
                response = client.chat.completions.create(**kwargs)
                headers = {}
                http_status = 200
        except Exception as exc:
            status = getattr(exc, "status_code", None)
            resp_obj = getattr(exc, "response", None)
            raw_headers = dict(getattr(resp_obj, "headers", None) or {})
            rl_headers = extract_rate_limit_headers(raw_headers)
            retry_after = parse_retry_after_header(raw_headers)
            msg = sanitize_error_text(str(exc), (self._api_key,))
            exc_name = type(exc).__name__.lower()

            if "timeout" in exc_name:
                raise NormalizedAIError(
                    f"Groq request timed out after {request.timeout_seconds}s",
                    category="timeout",
                    provider="groq",
                    model=request.model,
                    retryable=True,
                ) from exc
            if status == 429 or "ratelimit" in exc_name:
                raise NormalizedAIError(
                    f"Groq rate limit exceeded (HTTP 429): {msg}",
                    category="rate_limit",
                    provider="groq",
                    model=request.model,
                    retryable=True,
                    http_status=429,
                    retry_after=retry_after,
                    rate_limit_headers=rl_headers,
                ) from exc
            if status in (401, 403):
                raise NormalizedAIError(
                    f"Groq authentication failed (HTTP {status}): {msg}",
                    category="invalid_credentials",
                    provider="groq",
                    model=request.model,
                    retryable=False,
                    http_status=status,
                    rate_limit_headers=rl_headers,
                ) from exc
            if status == 404 or ("model" in msg.lower() and "not found" in msg.lower()):
                raise NormalizedAIError(
                    f"Groq model not found or unsupported: {msg}",
                    category="unsupported_model",
                    provider="groq",
                    model=request.model,
                    retryable=False,
                    http_status=status if isinstance(status, int) else 404,
                    rate_limit_headers=rl_headers,
                ) from exc
            if status == 400:
                raise NormalizedAIError(
                    f"Groq rejected request (HTTP 400): {msg}",
                    category="bad_request",
                    provider="groq",
                    model=request.model,
                    retryable=False,
                    http_status=400,
                    rate_limit_headers=rl_headers,
                ) from exc
            raise NormalizedAIError(
                f"Groq API error: {msg}",
                category="provider_error",
                provider="groq",
                model=request.model,
                retryable=isinstance(status, int) and status >= 500 or status is None,
                http_status=status if isinstance(status, int) else None,
                retry_after=retry_after,
                rate_limit_headers=rl_headers,
            ) from exc

        latency_ms = round((time.monotonic() - t0) * 1000, 2)
        choices = getattr(response, "choices", None) or []
        if not choices:
            raise NormalizedAIError(
                "Groq returned no completion choices",
                category="malformed_response",
                provider="groq",
                model=request.model,
                http_status=http_status,
                retryable=False,
                rate_limit_headers=headers,
            )
        content = getattr(choices[0].message, "content", None)
        if not content or not str(content).strip():
            raise NormalizedAIError(
                "Groq returned an empty response",
                category="malformed_response",
                provider="groq",
                model=request.model,
                http_status=http_status,
                retryable=False,
                rate_limit_headers=headers,
            )

        usage = getattr(response, "usage", None)
        in_tok = getattr(usage, "prompt_tokens", None) if usage else None
        out_tok = getattr(usage, "completion_tokens", None) if usage else None
        total_tok = getattr(usage, "total_tokens", None) if usage else None

        return AIResponse(
            text=str(content).strip(),
            provider="groq",
            model=request.model,
            input_tokens=int(in_tok) if isinstance(in_tok, int) else None,
            output_tokens=int(out_tok) if isinstance(out_tok, int) else None,
            total_tokens=int(total_tok) if isinstance(total_tok, int) else None,
            latency_ms=latency_ms,
            http_status=http_status,
            rate_limit_headers=headers,
        )

    async def generate(self, request: AIRequest) -> AIResponse:
        if not self.is_configured:
            raise NormalizedAIError(
                "GROQ_API_KEY is not configured",
                category="missing_credentials",
                provider="groq",
                model=request.model,
                retryable=False,
            )
        timeout = request.timeout_seconds or self._default_timeout
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(self._generate_sync, request),
                timeout=timeout + 1.0,
            )
        except asyncio.TimeoutError as exc:
            raise NormalizedAIError(
                f"Groq request timed out after {timeout}s",
                category="timeout",
                provider="groq",
                model=request.model,
                retryable=True,
            ) from exc
