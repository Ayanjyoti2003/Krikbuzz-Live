"""Task routing policy, priority levels, and commentary deduplication cache."""

from __future__ import annotations

import threading
from collections import OrderedDict
from dataclasses import dataclass
from typing import Literal

GatewayTask = Literal[
    "moderation",
    "ask",
    "ask_complex",
    "commentary",
    "innings_summary",
]

TASK_PRIORITY: dict[GatewayTask, int] = {
    "moderation": 3,       # highest priority
    "ask": 2,              # interactive user requests
    "ask_complex": 2,      # interactive complex requests (explicitly selected)
    "commentary": 1,       # lowest priority (can be skipped cleanly)
    "innings_summary": 1,  # lowest priority (never starves moderation or Ask)
}


@dataclass(frozen=True)
class RouteTarget:
    provider: Literal["google", "groq"]
    model: str


@dataclass(frozen=True)
class TaskTokenBudget:
    max_input_tokens: int
    max_output_tokens: int
    groq_reasoning_output_tokens: int | None = None


class CommentaryDedupCache:
    """Bounded LRU cache preventing duplicate AI commentary calls per match event."""

    def __init__(self, maxsize: int = 1024) -> None:
        self._maxsize = max(1, maxsize)
        self._lock = threading.Lock()
        self._entries: OrderedDict[str, str] = OrderedDict()

    @staticmethod
    def make_key(match_id: str, cycle_number: int, seq: int) -> str:
        return f"{match_id}:{cycle_number}:{seq}"

    def get(self, key: str) -> str | None:
        with self._lock:
            val = self._entries.get(key)
            if val is not None:
                self._entries.move_to_end(key)
            return val

    def mark_if_new(self, key: str, value: str = "") -> bool:
        """Atomically record ``key`` if absent; return True if newly recorded."""
        with self._lock:
            if key in self._entries:
                self._entries.move_to_end(key)
                return False
            self._entries[key] = value
            if len(self._entries) > self._maxsize:
                self._entries.popitem(last=False)
            return True

    def set(self, key: str, value: str) -> None:
        with self._lock:
            self._entries[key] = value
            self._entries.move_to_end(key)
            if len(self._entries) > self._maxsize:
                self._entries.popitem(last=False)

    def size(self) -> int:
        with self._lock:
            return len(self._entries)


def build_default_routes(
    *,
    google_primary_model: str = "gemini-3.1-flash-lite",
    google_reserved_model: str = "gemini-3.8-flash",
    groq_fallback_model: str = "openai/gpt-oss-20b",
    groq_moderation_model: str = "openai/gpt-oss-safeguard-20b",
    google_enabled: bool = True,
) -> dict[GatewayTask, tuple[RouteTarget, ...]]:
    """Build approved Stage 3 routing table (Google primary -> Groq fallback)."""
    def _chain(primary: RouteTarget, fallback: RouteTarget) -> tuple[RouteTarget, ...]:
        if google_enabled and primary.model.strip():
            return (primary, fallback)
        return (fallback,)

    return {
        "moderation": _chain(
            RouteTarget("google", google_primary_model),
            RouteTarget("groq", groq_moderation_model),
        ),
        "ask": _chain(
            RouteTarget("google", google_primary_model),
            RouteTarget("groq", groq_fallback_model),
        ),
        "ask_complex": _chain(
            RouteTarget("google", google_reserved_model),
            RouteTarget("groq", groq_fallback_model),
        ),
        "commentary": _chain(
            RouteTarget("google", google_primary_model),
            RouteTarget("groq", groq_fallback_model),
        ),
        "innings_summary": _chain(
            RouteTarget("google", google_primary_model),
            RouteTarget("groq", groq_fallback_model),
        ),
    }
