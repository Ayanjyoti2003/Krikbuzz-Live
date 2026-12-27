"""Async Google Gemini REST API adapter using existing ``httpx`` dependency.

Security & reliability guarantees:
- Sends the API key strictly via the ``x-goog-api-key`` HTTP header (never in URL
  query parameters, avoiding accidental leakage into proxy/request logs).
- Scrubs secrets from all exception messages.
- Parses ``usageMetadata`` token counts faithfully (``None`` when absent, never invented).
- Distinguishes non-retryable auth/model/request errors from retryable 429/5xx/timeouts.
"""

from __future__ import annotations

import time
from typing import Any

import httpx

from app.services.ai.provider_interface import (
    AIRequest,
    AIResponse,
    ModelCapability,
    NormalizedAIError,
    extract_rate_limit_headers,
    parse_retry_after_header,
    sanitize_error_text,
)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"


def _is_usable_key(api_key: str) -> bool:
    cleaned = (api_key or "").strip()
    if not cleaned:
        return False
    upper = cleaned.upper()
    if upper.startswith("YOUR_") or "REPLACE_WITH" in upper:
        return False
    return True


def _normalize_model_id(raw_name: str) -> str:
    """Strip ``models/`` prefix returned by Gemini REST endpoints."""
    cleaned = (raw_name or "").strip()
    if cleaned.startswith("models/"):
        return cleaned[len("models/") :]
    return cleaned


class GoogleGeminiAdapter:
    """Minimal async httpx adapter for Google Gemini ``v1beta`` REST API."""

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = GEMINI_API_BASE,
        default_timeout_seconds: float = 6.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._api_key = (api_key or "").strip()
        self._base_url = base_url.rstrip("/")
        self._default_timeout = default_timeout_seconds
        self._transport = transport

    @property
    def provider_name(self) -> str:
        return "google"

    @property
    def is_configured(self) -> bool:
        return _is_usable_key(self._api_key)

    def _headers(self) -> dict[str, str]:
        return {
            "x-goog-api-key": self._api_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

    def _raise_for_http_error(
        self,
        response: httpx.Response,
        model: str | None,
    ) -> None:
        status = response.status_code
        rl_headers = extract_rate_limit_headers(response.headers)
        retry_after = parse_retry_after_header(dict(response.headers))

        detail = ""
        try:
            body = response.json()
            err = body.get("error") if isinstance(body, dict) else None
            if isinstance(err, dict):
                detail = str(err.get("message") or err.get("status") or "")
        except Exception:
            detail = response.text[:200] if response.text else ""

        detail = sanitize_error_text(detail, (self._api_key,))

        if status == 429:
            raise NormalizedAIError(
                f"Google Gemini rate limit exceeded (HTTP 429): {detail}",
                category="rate_limit",
                provider="google",
                model=model,
                retryable=True,
                http_status=429,
                retry_after=retry_after,
                rate_limit_headers=rl_headers,
            )
        if status in (401, 403):
            raise NormalizedAIError(
                f"Google Gemini authentication failed (HTTP {status}): {detail}",
                category="invalid_credentials",
                provider="google",
                model=model,
                retryable=False,
                http_status=status,
                rate_limit_headers=rl_headers,
            )
        if status == 404:
            raise NormalizedAIError(
                f"Google Gemini model not found or unsupported (HTTP 404): {detail}",
                category="unsupported_model",
                provider="google",
                model=model,
                retryable=False,
                http_status=404,
                rate_limit_headers=rl_headers,
            )
        if status == 400:
            lowered = detail.lower()
            is_bad_model = "model" in lowered and ("not found" in lowered or "not supported" in lowered)
            is_bad_key = "api key" in lowered or "api_key" in lowered
            if is_bad_key:
                category = "invalid_credentials"
            elif is_bad_model:
                category = "unsupported_model"
            else:
                category = "bad_request"
            raise NormalizedAIError(
                f"Google Gemini rejected request (HTTP 400): {detail}",
                category=category,
                provider="google",
                model=model,
                retryable=False,
                http_status=400,
                rate_limit_headers=rl_headers,
            )
        if status >= 500:
            raise NormalizedAIError(
                f"Google Gemini server error (HTTP {status}): {detail}",
                category="provider_error",
                provider="google",
                model=model,
                retryable=True,
                http_status=status,
                retry_after=retry_after,
                rate_limit_headers=rl_headers,
            )
        raise NormalizedAIError(
            f"Google Gemini error (HTTP {status}): {detail}",
            category="provider_error",
            provider="google",
            model=model,
            retryable=False,
            http_status=status,
            rate_limit_headers=rl_headers,
        )

    async def list_models(self) -> list[ModelCapability]:
        """Query official Gemini ``GET /v1beta/models`` (zero generation tokens)."""
        if not self.is_configured:
            raise NormalizedAIError(
                "GOOGLE_AI_API_KEY is not configured",
                category="missing_credentials",
                provider="google",
                retryable=False,
            )

        models: list[ModelCapability] = []
        page_token: str | None = None

        async with httpx.AsyncClient(
            timeout=self._default_timeout,
            transport=self._transport,
        ) as client:
            for _ in range(10):  # bounded pagination guard
                params: dict[str, Any] = {"pageSize": 100}
                if page_token:
                    params["pageToken"] = page_token
                try:
                    response = await client.get(
                        f"{self._base_url}/models",
                        headers=self._headers(),
                        params=params,
                    )
                except httpx.TimeoutException as exc:
                    raise NormalizedAIError(
                        "Google Gemini model listing timed out",
                        category="timeout",
                        provider="google",
                        retryable=True,
                    ) from exc
                except httpx.HTTPError as exc:
                    raise NormalizedAIError(
                        sanitize_error_text(f"Google Gemini network error: {exc}", (self._api_key,)),
                        category="provider_error",
                        provider="google",
                        retryable=True,
                    ) from exc

                if response.status_code != 200:
                    self._raise_for_http_error(response, model=None)

                try:
                    payload = response.json()
                except Exception as exc:
                    raise NormalizedAIError(
                        "Google Gemini returned malformed JSON for model listing",
                        category="malformed_response",
                        provider="google",
                        http_status=response.status_code,
                        retryable=False,
                    ) from exc

                raw_models = payload.get("models")
                if not isinstance(raw_models, list):
                    raise NormalizedAIError(
                        "Google Gemini model listing missing 'models' list",
                        category="malformed_response",
                        provider="google",
                        http_status=response.status_code,
                        retryable=False,
                    )

                for item in raw_models:
                    if not isinstance(item, dict):
                        continue
                    methods_raw = item.get("supportedGenerationMethods") or []
                    methods = tuple(str(m) for m in methods_raw if isinstance(m, str))
                    model_id = _normalize_model_id(str(item.get("name") or ""))
                    if not model_id:
                        continue
                    models.append(
                        ModelCapability(
                            provider="google",
                            model_id=model_id,
                            display_name=str(item.get("displayName") or model_id),
                            supported_generation_methods=methods,
                            supports_generate_content="generateContent" in methods,
                            input_token_limit=(
                                int(item["inputTokenLimit"])
                                if isinstance(item.get("inputTokenLimit"), int)
                                else None
                            ),
                            output_token_limit=(
                                int(item["outputTokenLimit"])
                                if isinstance(item.get("outputTokenLimit"), int)
                                else None
                            ),
                            active=True,
                        )
                    )

                page_token = payload.get("nextPageToken")
                if not page_token:
                    break

        return models

    async def generate(self, request: AIRequest) -> AIResponse:
        """Execute a single ``generateContent`` request against Google Gemini."""
        if not self.is_configured:
            raise NormalizedAIError(
                "GOOGLE_AI_API_KEY is not configured",
                category="missing_credentials",
                provider="google",
                model=request.model,
                retryable=False,
            )

        model_id = _normalize_model_id(request.model)
        if not model_id:
            raise NormalizedAIError(
                "Google Gemini model ID is empty",
                category="unsupported_model",
                provider="google",
                model=request.model,
                retryable=False,
            )

        generation_config: dict[str, Any] = {
            "temperature": request.temperature,
            "maxOutputTokens": request.max_output_tokens,
        }
        if request.json_mode:
            generation_config["responseMimeType"] = "application/json"

        body: dict[str, Any] = {
            "contents": [
                {
                    "role": "user",
                    "parts": [{"text": request.user_prompt}],
                }
            ],
            "generationConfig": generation_config,
        }
        if request.system_prompt:
            body["systemInstruction"] = {
                "parts": [{"text": request.system_prompt}],
            }

        t0 = time.monotonic()
        timeout = request.timeout_seconds or self._default_timeout

        async with httpx.AsyncClient(
            timeout=timeout,
            transport=self._transport,
        ) as client:
            try:
                response = await client.post(
                    f"{self._base_url}/models/{model_id}:generateContent",
                    headers=self._headers(),
                    json=body,
                )
            except httpx.TimeoutException as exc:
                raise NormalizedAIError(
                    f"Google Gemini request timed out after {timeout}s",
                    category="timeout",
                    provider="google",
                    model=model_id,
                    retryable=True,
                ) from exc
            except httpx.HTTPError as exc:
                raise NormalizedAIError(
                    sanitize_error_text(f"Google Gemini network error: {exc}", (self._api_key,)),
                    category="provider_error",
                    provider="google",
                    model=model_id,
                    retryable=True,
                ) from exc

        latency_ms = round((time.monotonic() - t0) * 1000, 2)
        if response.status_code != 200:
            self._raise_for_http_error(response, model=model_id)

        try:
            payload = response.json()
        except Exception as exc:
            raise NormalizedAIError(
                "Google Gemini returned malformed JSON response",
                category="malformed_response",
                provider="google",
                model=model_id,
                http_status=response.status_code,
                retryable=False,
            ) from exc

        candidates = payload.get("candidates") if isinstance(payload, dict) else None
        if not isinstance(candidates, list) or not candidates:
            raise NormalizedAIError(
                "Google Gemini returned no candidates",
                category="malformed_response",
                provider="google",
                model=model_id,
                http_status=response.status_code,
                retryable=False,
            )

        content = candidates[0].get("content") if isinstance(candidates[0], dict) else None
        parts = content.get("parts") if isinstance(content, dict) else None
        text_parts = [
            str(p.get("text"))
            for p in (parts or [])
            if isinstance(p, dict) and isinstance(p.get("text"), str)
        ]
        text = "".join(text_parts).strip()
        if not text:
            raise NormalizedAIError(
                "Google Gemini returned empty candidate text",
                category="malformed_response",
                provider="google",
                model=model_id,
                http_status=response.status_code,
                retryable=False,
            )

        usage = payload.get("usageMetadata") if isinstance(payload, dict) else None
        in_tok = (
            int(usage["promptTokenCount"])
            if isinstance(usage, dict) and isinstance(usage.get("promptTokenCount"), int)
            else None
        )
        out_tok = (
            int(usage["candidatesTokenCount"])
            if isinstance(usage, dict) and isinstance(usage.get("candidatesTokenCount"), int)
            else None
        )
        total_tok = (
            int(usage["totalTokenCount"])
            if isinstance(usage, dict) and isinstance(usage.get("totalTokenCount"), int)
            else None
        )

        return AIResponse(
            text=text,
            provider="google",
            model=model_id,
            input_tokens=in_tok,
            output_tokens=out_tok,
            total_tokens=total_tok,
            latency_ms=latency_ms,
            http_status=response.status_code,
            rate_limit_headers=extract_rate_limit_headers(response.headers),
        )
