"""Mocked unit tests for Stage 2 AI provider adapters (zero real API quota)."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest

from app.services.ai.provider_interface import (
    AIRequest,
    NormalizedAIError,
    sanitize_error_text,
)
from app.services.ai.providers.google_provider import GoogleGeminiAdapter
from app.services.ai.providers.groq_provider import GroqAdapter


def _make_request(model: str = "gemini-test-model", **overrides) -> AIRequest:
    defaults = {
        "task_type": "ask",
        "system_prompt": "Be concise.",
        "user_prompt": "What is the score?",
        "model": model,
        "temperature": 0.0,
        "max_output_tokens": 100,
    }
    defaults.update(overrides)
    return AIRequest(**defaults)


def test_google_adapter_generate_success_and_header_auth():
    captured_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {"content": {"parts": [{"text": "Mumbai are 45/1."}]}}
                ],
                "usageMetadata": {
                    "promptTokenCount": 120,
                    "candidatesTokenCount": 8,
                    "totalTokenCount": 128,
                },
            },
            headers={"x-ratelimit-remaining-requests": "14"},
        )

    adapter = GoogleGeminiAdapter(
        api_key="AIzaSySecretKeyValueForUnitTestOnly12345",
        transport=httpx.MockTransport(handler),
    )
    resp = asyncio.run(adapter.generate(_make_request("models/gemini-flash-lite")))
    assert resp.provider == "google"
    assert resp.model == "gemini-flash-lite"
    assert resp.text == "Mumbai are 45/1."
    assert resp.input_tokens == 120
    assert resp.output_tokens == 8
    assert resp.total_tokens == 128
    assert resp.http_status == 200
    assert resp.rate_limit_headers["x-ratelimit-remaining-requests"] == "14"

    # Key must be sent in header, NEVER in URL query string.
    assert len(captured_requests) == 1
    assert "AIzaSySecretKey" not in str(captured_requests[0].url)
    assert captured_requests[0].headers["x-goog-api-key"].startswith("AIzaSySecret")


def test_google_adapter_list_models_parses_capabilities_and_pagination():
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(
                200,
                json={
                    "models": [
                        {
                            "name": "models/gemini-flash-lite-test",
                            "displayName": "Gemini Flash Lite Test",
                            "supportedGenerationMethods": ["generateContent", "countTokens"],
                            "inputTokenLimit": 100000,
                            "outputTokenLimit": 8192,
                        },
                        {
                            "name": "models/text-embedding-test",
                            "displayName": "Embedding Test",
                            "supportedGenerationMethods": ["embedContent"],
                        },
                    ],
                    "nextPageToken": "page2",
                },
            )
        return httpx.Response(
            200,
            json={
                "models": [
                    {
                        "name": "models/gemini-flash-test",
                        "displayName": "Gemini Flash Test",
                        "supportedGenerationMethods": ["generateContent"],
                    }
                ]
            },
        )

    adapter = GoogleGeminiAdapter(
        api_key="AIzaSySecretKeyValueForUnitTestOnly12345",
        transport=httpx.MockTransport(handler),
    )
    models = asyncio.run(adapter.list_models())
    assert calls == 2
    assert [m.model_id for m in models] == [
        "gemini-flash-lite-test",
        "text-embedding-test",
        "gemini-flash-test",
    ]
    assert models[0].supports_generate_content is True
    assert models[1].supports_generate_content is False
    assert models[0].input_token_limit == 100000


def test_google_adapter_error_taxonomy_and_secret_scrubbing():
    secret = "AIzaSyVerySecretTestKey9999999999999"

    def make_adapter(status: int, message: str, headers: dict | None = None):
        def handler(_req: httpx.Request) -> httpx.Response:
            return httpx.Response(
                status,
                json={"error": {"message": message}},
                headers=headers or {},
            )

        return GoogleGeminiAdapter(api_key=secret, transport=httpx.MockTransport(handler))

    # 429 -> retryable rate_limit with Retry-After
    with pytest.raises(NormalizedAIError) as exc429:
        asyncio.run(
            make_adapter(429, "Quota exceeded", {"Retry-After": "42"}).generate(_make_request())
        )
    assert exc429.value.category == "rate_limit"
    assert exc429.value.retryable is True
    assert exc429.value.retry_after == 42.0

    # 403 -> non-retryable invalid_credentials with secret redacted
    with pytest.raises(NormalizedAIError) as exc403:
        asyncio.run(
            make_adapter(403, f"Invalid key {secret}").generate(_make_request())
        )
    assert exc403.value.category == "invalid_credentials"
    assert exc403.value.retryable is False
    assert secret not in str(exc403.value)

    # 404 -> non-retryable unsupported_model
    with pytest.raises(NormalizedAIError) as exc404:
        asyncio.run(
            make_adapter(404, "Model not found").generate(_make_request("bad-model"))
        )
    assert exc404.value.category == "unsupported_model"
    assert exc404.value.retryable is False

    # Empty candidates -> malformed_response
    def empty_handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"candidates": []})

    empty_adapter = GoogleGeminiAdapter(api_key=secret, transport=httpx.MockTransport(empty_handler))
    with pytest.raises(NormalizedAIError) as exc_empty:
        asyncio.run(empty_adapter.generate(_make_request()))
    assert exc_empty.value.category == "malformed_response"
    assert exc_empty.value.retryable is False

    # Timeout -> retryable timeout
    def timeout_handler(_req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    to_adapter = GoogleGeminiAdapter(api_key=secret, transport=httpx.MockTransport(timeout_handler))
    with pytest.raises(NormalizedAIError) as exc_to:
        asyncio.run(to_adapter.generate(_make_request()))
    assert exc_to.value.category == "timeout"
    assert exc_to.value.retryable is True


def test_google_adapter_missing_credentials():
    adapter = GoogleGeminiAdapter(api_key="")
    assert adapter.is_configured is False
    with pytest.raises(NormalizedAIError) as exc:
        asyncio.run(adapter.generate(_make_request()))
    assert exc.value.category == "missing_credentials"
    assert exc.value.retryable is False


def test_groq_adapter_generate_success_and_headers():
    captured_kwargs: dict = {}

    class FakeRawResp:
        status_code = 200
        headers = {
            "x-ratelimit-remaining-requests": "99",
            "x-ratelimit-limit-requests": "100",
        }

        def parse(self):
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content='{"allowed": true}'))],
                usage=SimpleNamespace(prompt_tokens=45, completion_tokens=12, total_tokens=57),
            )

    class FakeRawCompletions:
        def create(self, **kwargs):
            captured_kwargs.update(kwargs)
            return FakeRawResp()

    fake_client = SimpleNamespace(
        chat=SimpleNamespace(
            completions=SimpleNamespace(
                with_raw_response=FakeRawCompletions(),
            )
        ),
        models=SimpleNamespace(
            list=lambda: SimpleNamespace(
                data=[SimpleNamespace(id="openai/gpt-oss-20b", active=True)]
            )
        ),
    )

    adapter = GroqAdapter(api_key="gsk_test12345678901234567890", client_override=fake_client)
    resp = asyncio.run(
        adapter.generate(
            _make_request(
                model="openai/gpt-oss-20b",
                task_type="moderation",
                json_mode=True,
                max_output_tokens=256,
            )
        )
    )
    assert resp.provider == "groq"
    assert resp.model == "openai/gpt-oss-20b"
    assert json.loads(resp.text)["allowed"] is True
    assert resp.input_tokens == 45
    assert resp.output_tokens == 12
    assert resp.total_tokens == 57
    assert resp.rate_limit_headers["x-ratelimit-remaining-requests"] == "99"
    assert captured_kwargs["reasoning_effort"] == "low"
    assert captured_kwargs["response_format"] == {"type": "json_object"}

    models = asyncio.run(adapter.list_models())
    assert models[0].model_id == "openai/gpt-oss-20b"
    assert models[0].active is True


def test_groq_adapter_error_classification_and_redaction():
    secret = "gsk_verysecretgroqkey123456789012"

    def make_groq(exc: Exception):
        def raise_create(**_kwargs):
            raise exc

        fake_client = SimpleNamespace(
            chat=SimpleNamespace(
                completions=SimpleNamespace(create=raise_create)
            )
        )
        return GroqAdapter(api_key=secret, client_override=fake_client)

    class Fake429(Exception):
        status_code = 429
        response = SimpleNamespace(headers={"Retry-After": "18"})

    with pytest.raises(NormalizedAIError) as exc429:
        asyncio.run(make_groq(Fake429("Rate limited")).generate(_make_request("openai/gpt-oss-20b")))
    assert exc429.value.category == "rate_limit"
    assert exc429.value.retryable is True
    assert exc429.value.retry_after == 18.0

    class Fake401(Exception):
        status_code = 401
        response = SimpleNamespace(headers={})

    with pytest.raises(NormalizedAIError) as exc401:
        asyncio.run(make_groq(Fake401(f"Bad key {secret}")).generate(_make_request("openai/gpt-oss-20b")))
    assert exc401.value.category == "invalid_credentials"
    assert exc401.value.retryable is False
    assert secret not in str(exc401.value)

    class Fake404(Exception):
        status_code = 404
        response = SimpleNamespace(headers={})

    with pytest.raises(NormalizedAIError) as exc404:
        asyncio.run(make_groq(Fake404("model not found")).generate(_make_request("missing-model")))
    assert exc404.value.category == "unsupported_model"
    assert exc404.value.retryable is False

    class FakeTimeoutError(Exception):
        pass

    with pytest.raises(NormalizedAIError) as exc_to:
        asyncio.run(make_groq(FakeTimeoutError("timeout")).generate(_make_request("openai/gpt-oss-20b")))
    assert exc_to.value.category == "timeout"
    assert exc_to.value.retryable is True


def test_sanitize_error_text_redacts_provider_key_patterns():
    text = "Failed with AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ123 and gsk_abcdefghijklmnopqrstuvwxyz and ?key=secretvalue123"
    cleaned = sanitize_error_text(text)
    assert "AIzaSy" not in cleaned
    assert "gsk_" not in cleaned
    assert "secretvalue123" not in cleaned
