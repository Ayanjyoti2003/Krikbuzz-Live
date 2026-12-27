"""Persistent, rate-limited fan chat service with pre-persist AI moderation."""

from __future__ import annotations

import threading
import time
import uuid
from collections import defaultdict, deque
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.features import ChatMessage
from app.models.match import Match
from app.models.user import User
from app.services.ai_provider import AIProvider
from app.services.moderation import ModerationDecision, moderate_chat_message


class ChatRateLimitError(RuntimeError):
    """Raised when a user exceeds the allowed message rate."""


class ChatModerationRejectedError(ValueError):
    """Raised when moderation rejects an abusive or unsafe message."""

    def __init__(self, decision: ModerationDecision) -> None:
        super().__init__(decision.reason)
        self.decision = decision


class ChatModerationUnavailableError(RuntimeError):
    """Raised when moderation provider is unavailable (fail-closed)."""


class SlidingWindowRateLimiter:
    """Thread-safe in-memory sliding-window rate limiter (no Redis needed yet)."""

    def __init__(self, max_messages: int = 5, window_seconds: float = 10.0) -> None:
        self.max_messages = max_messages
        self.window_seconds = window_seconds
        self._buckets: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check_and_record(self, key: str, now: float | None = None) -> bool:
        """Return True and record timestamp if allowed; False if rate-limited."""
        ts = time.monotonic() if now is None else now
        cutoff = ts - self.window_seconds
        with self._lock:
            dq = self._buckets[key]
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= self.max_messages:
                return False
            dq.append(ts)
            return True

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


def serialize_chat_message(msg: ChatMessage, user_name: str) -> dict[str, Any]:
    """Serialize a chat message exposing ONLY public user fields."""
    return {
        "id": str(msg.id),
        "match_id": msg.match_id,
        "user_id": str(msg.user_id),
        "user_name": user_name,
        "message": msg.content,
        "created_at": msg.created_at,
    }


def serialize_chat_ws_event(chat_dict: dict[str, Any]) -> dict[str, Any]:
    created_at = chat_dict["created_at"]
    created_at_iso = (
        created_at.isoformat() if isinstance(created_at, datetime) else str(created_at)
    )
    return {
        "type": "chat",
        "id": chat_dict["id"],
        "match_id": chat_dict["match_id"],
        "user_id": chat_dict["user_id"],
        "user_name": chat_dict["user_name"],
        "message": chat_dict["message"],
        "created_at": created_at_iso,
    }


async def post_chat_message(
    db: Session,
    match_id: str,
    user: User,
    raw_message: str,
    *,
    ai_provider: AIProvider,
    rate_limiter: SlidingWindowRateLimiter,
    max_length: int = 500,
) -> dict[str, Any]:
    """Validate, rate-limit, moderate, and persist a fan chat message.

    Moderation strictly precedes persistence and WebSocket broadcast so unsafe
    or unmoderated messages are never stored or sent to other fans.
    """
    cleaned = raw_message.strip()
    if not cleaned:
        raise ValueError("Message cannot be empty")
    if len(cleaned) > max_length:
        raise ValueError(f"Message exceeds maximum length of {max_length} characters")

    match = db.get(Match, match_id)
    if match is None:
        raise LookupError(f"Match '{match_id}' not found")

    if not rate_limiter.check_and_record(str(user.id)):
        raise ChatRateLimitError(
            f"Rate limit exceeded: max {rate_limiter.max_messages} messages per "
            f"{int(rate_limiter.window_seconds)} seconds"
        )

    decision = await moderate_chat_message(cleaned, ai_provider)
    if not decision.allowed:
        if decision.status == "unavailable":
            raise ChatModerationUnavailableError(decision.reason)
        raise ChatModerationRejectedError(decision)

    msg = ChatMessage(
        match_id=match_id,
        user_id=user.id,
        content=cleaned,
        created_at=datetime.now(timezone.utc),
    )
    db.add(msg)
    try:
        db.commit()
        db.refresh(msg)
    except Exception:
        db.rollback()
        raise

    return serialize_chat_message(msg, user.name)


def list_chat_messages(
    db: Session,
    match_id: str,
    limit: int = 50,
) -> list[dict[str, Any]]:
    """Return the most recent persisted chat messages in chronological order."""
    stmt = (
        select(ChatMessage, User.name)
        .join(User, User.id == ChatMessage.user_id)
        .where(ChatMessage.match_id == match_id)
        .order_by(ChatMessage.created_at.desc())
        .limit(limit)
    )
    rows = list(db.execute(stmt).all())
    rows.reverse()
    return [serialize_chat_message(msg, user_name) for msg, user_name in rows]
