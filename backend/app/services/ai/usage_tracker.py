"""Thread-safe AI usage tracker (in-memory, replaceable via protocol).

Never stores API keys, JWTs, passwords, prompts, chat content, or user PII.
"""

from __future__ import annotations

import threading
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass
class _BucketStats:
    requests_accepted: int = 0
    requests_rejected: int = 0
    requests_succeeded: int = 0
    requests_failed: int = 0
    fallback_hits: int = 0
    rate_limit_429s: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    unknown_token_responses: int = 0
    latency_ms_sum: float = 0.0
    latency_ms_last: float = 0.0
    latency_count: int = 0
    errors_by_category: dict[str, int] = field(default_factory=lambda: defaultdict(int))


class UsageTrackerProtocol(Protocol):
    def record_success(
        self,
        *,
        provider: str,
        model: str,
        task_type: str,
        input_tokens: int | None,
        output_tokens: int | None,
        total_tokens: int | None,
        latency_ms: float,
        fallback_used: bool,
    ) -> None: ...

    def record_rejection(
        self,
        *,
        provider: str,
        model: str,
        task_type: str,
        reason: str,
    ) -> None: ...

    def record_failure(
        self,
        *,
        provider: str,
        model: str,
        task_type: str,
        category: str,
        http_status: int | None,
    ) -> None: ...

    def record_commentary_event(self, event: str) -> None: ...

    def snapshot(self) -> dict[str, Any]: ...


class InMemoryUsageTracker:
    """Process-local usage tracker behind ``UsageTrackerProtocol``.

    Limitation: resets on server restart and is scoped to a single worker
    process. Replace with a PostgreSQL or Redis implementation when scaling
    beyond a single process.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stats: dict[str, _BucketStats] = {}
        self._commentary_events: dict[str, int] = {
            "skipped_quota": 0,
            "deduplicated": 0,
            "dropped_queue_full": 0,
            "deterministic_fallback": 0,
        }

    def _bucket(self, provider: str, model: str, task_type: str) -> _BucketStats:
        key = f"{provider}:{model}:{task_type}"
        stats = self._stats.get(key)
        if stats is None:
            stats = _BucketStats()
            self._stats[key] = stats
        return stats

    def record_success(
        self,
        *,
        provider: str,
        model: str,
        task_type: str,
        input_tokens: int | None,
        output_tokens: int | None,
        total_tokens: int | None,
        latency_ms: float,
        fallback_used: bool,
    ) -> None:
        with self._lock:
            s = self._bucket(provider, model, task_type)
            s.requests_accepted += 1
            s.requests_succeeded += 1
            if fallback_used:
                s.fallback_hits += 1
            if input_tokens is None and output_tokens is None and total_tokens is None:
                s.unknown_token_responses += 1
            else:
                if input_tokens is not None:
                    s.input_tokens += input_tokens
                if output_tokens is not None:
                    s.output_tokens += output_tokens
                if total_tokens is not None:
                    s.total_tokens += total_tokens
                else:
                    s.total_tokens += (input_tokens or 0) + (output_tokens or 0)
            s.latency_ms_sum += latency_ms
            s.latency_ms_last = latency_ms
            s.latency_count += 1

    def record_rejection(
        self,
        *,
        provider: str,
        model: str,
        task_type: str,
        reason: str,
    ) -> None:
        with self._lock:
            s = self._bucket(provider, model, task_type)
            s.requests_rejected += 1
            s.errors_by_category[reason] += 1

    def record_failure(
        self,
        *,
        provider: str,
        model: str,
        task_type: str,
        category: str,
        http_status: int | None,
    ) -> None:
        with self._lock:
            s = self._bucket(provider, model, task_type)
            s.requests_accepted += 1
            s.requests_failed += 1
            if http_status == 429 or category == "rate_limit":
                s.rate_limit_429s += 1
            s.errors_by_category[category] += 1

    def record_commentary_event(self, event: str) -> None:
        with self._lock:
            self._commentary_events[event] = self._commentary_events.get(event, 0) + 1

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            buckets_out: dict[str, Any] = {}
            for key, s in self._stats.items():
                provider, model, task_type = key.split(":", 2)
                avg_latency = (
                    round(s.latency_ms_sum / s.latency_count, 2)
                    if s.latency_count > 0
                    else 0.0
                )
                buckets_out[key] = {
                    "provider": provider,
                    "model": model,
                    "task_type": task_type,
                    "requests_accepted": s.requests_accepted,
                    "requests_rejected": s.requests_rejected,
                    "requests_succeeded": s.requests_succeeded,
                    "requests_failed": s.requests_failed,
                    "fallback_hits": s.fallback_hits,
                    "rate_limit_429s": s.rate_limit_429s,
                    "input_tokens": s.input_tokens,
                    "output_tokens": s.output_tokens,
                    "total_tokens": s.total_tokens,
                    "unknown_token_responses": s.unknown_token_responses,
                    "latency_ms_avg": avg_latency,
                    "latency_ms_last": round(s.latency_ms_last, 2),
                    "errors_by_category": dict(s.errors_by_category),
                }
            return {
                "storage": "in_memory_single_process",
                "metrics": buckets_out,
                "commentary_counters": dict(self._commentary_events),
            }
