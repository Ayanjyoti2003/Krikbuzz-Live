"""Push notification persistence, event mapping, and async Expo Push delivery.

Security and reliability invariants:
- Never logs raw Expo push tokens, access tokens, or secret headers.
- Uses official Expo Push HTTPS endpoint (https://exp.host/--/api/v2/push/send).
- Only notifies authenticated users whose device tokens are ``enabled=True`` and ``is_valid=True``.
- Enforces event idempotency via ``push_notification_events`` uniqueness constraint.
- Marks ``DeviceNotRegistered`` tokens invalid so stale devices are skipped cleanly.
- Runs asynchronously on a bounded queue so ball persistence and WebSocket delivery never wait.
"""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Literal

import httpx
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.features import PushNotificationEvent, PushToken
from app.models.match import MatchStatus

logger = logging.getLogger(__name__)

EXPO_PUSH_TOKEN_RE = re.compile(
    r"^(?:ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9._-]{8,200}\]$"
)
MATCH_UPDATES_CHANNEL_ID = "match-updates"
EXPO_PUSH_BATCH_SIZE = 100

PushEventType = Literal["wicket", "innings_break", "match_completed"]
RemoveTokenStatus = Literal["removed", "not_found", "forbidden"]


@dataclass(frozen=True)
class MatchPushEvent:
    match_id: str
    cycle_number: int
    event_key: str
    event_type: PushEventType
    title: str
    body: str
    data: dict[str, Any]


@dataclass(frozen=True)
class ExpoPushTicketResult:
    token: str
    status: Literal["ok", "error"]
    error_code: str | None = None


SenderFn = Callable[[list[dict[str, Any]]], Awaitable[list[ExpoPushTicketResult]]]


def is_valid_expo_push_token(token: str) -> bool:
    if not isinstance(token, str):
        return False
    return bool(EXPO_PUSH_TOKEN_RE.match(token.strip()))


def register_push_token(
    db: Session,
    *,
    user_id: uuid.UUID,
    token: str,
    platform: str,
    enabled: bool = True,
) -> PushToken:
    """Create or update a push token without duplicates.

    If another account previously registered the same physical device token,
    re-associate ownership to the newly authenticated user so the signed-out
    user stops receiving alerts on that device.
    """
    cleaned = token.strip()
    now = datetime.now(timezone.utc)
    existing = db.execute(
        select(PushToken).where(PushToken.token == cleaned)
    ).scalar_one_or_none()

    if existing is not None:
        existing.user_id = user_id
        existing.platform = platform
        existing.enabled = enabled
        existing.is_valid = True
        existing.last_error_code = None
        existing.updated_at = now
        db.commit()
        db.refresh(existing)
        return existing

    row = PushToken(
        user_id=user_id,
        token=cleaned,
        platform=platform,
        enabled=enabled,
        is_valid=True,
        last_error_code=None,
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = db.execute(
            select(PushToken).where(PushToken.token == cleaned)
        ).scalar_one()
        existing.user_id = user_id
        existing.platform = platform
        existing.enabled = enabled
        existing.is_valid = True
        existing.last_error_code = None
        existing.updated_at = now
        db.commit()
        db.refresh(existing)
        return existing

    db.refresh(row)
    return row


def remove_push_token(
    db: Session,
    *,
    user_id: uuid.UUID,
    token: str,
) -> RemoveTokenStatus:
    """Remove a token only if owned by ``user_id``."""
    cleaned = token.strip()
    existing = db.execute(
        select(PushToken).where(PushToken.token == cleaned)
    ).scalar_one_or_none()

    if existing is None:
        return "not_found"
    if existing.user_id != user_id:
        return "forbidden"

    db.delete(existing)
    db.commit()
    return "removed"


def update_user_push_preference(
    db: Session,
    *,
    user_id: uuid.UUID,
    enabled: bool,
) -> int:
    """Update notification preference across all tokens owned by ``user_id``."""
    now = datetime.now(timezone.utc)
    rows = db.execute(
        select(PushToken).where(PushToken.user_id == user_id)
    ).scalars().all()
    for row in rows:
        row.enabled = enabled
        row.updated_at = now
    if rows:
        db.commit()
    return len(rows)


def get_user_push_status(db: Session, *, user_id: uuid.UUID) -> dict[str, Any]:
    """Return sanitized notification status for ``user_id`` (never exposes tokens)."""
    rows = db.execute(
        select(PushToken).where(PushToken.user_id == user_id)
    ).scalars().all()
    valid_rows = [r for r in rows if r.is_valid]
    enabled_rows = [r for r in valid_rows if r.enabled]
    return {
        "registered": len(valid_rows) > 0,
        "enabled": len(enabled_rows) > 0,
        "active_devices": len(enabled_rows),
    }


def build_match_push_events(
    ball_dict: dict[str, Any] | None,
    match_dict: dict[str, Any] | None,
) -> list[MatchPushEvent]:
    """Map authoritative match transitions into push notification events.

    Only emits for:
    - wickets
    - innings breaks
    - match completion

    Never emits for normal deliveries, boundaries, commentary, or ordinary updates.
    """
    if not match_dict:
        return []

    match_id = str(match_dict.get("id") or "").strip()
    if not match_id:
        return []

    cycle_number = int(match_dict.get("cycle_number") or 1)
    batting_team = str(match_dict.get("batting_team") or "Batting side")
    runs = match_dict.get("runs")
    wickets = match_dict.get("wickets")
    overs = match_dict.get("overs")
    status = str(match_dict.get("status") or "")
    innings = int(match_dict.get("innings") or 1)

    events: list[MatchPushEvent] = []

    if ball_dict and bool(ball_dict.get("is_wicket")):
        seq = int(ball_dict.get("seq") or 0)
        if seq > 0:
            batter = str(
                ball_dict.get("dismissed_batter")
                or ball_dict.get("batter")
                or "Batter"
            )
            dismissal = str(ball_dict.get("dismissal_type") or "out").replace("_", " ")
            score_part = (
                f"{runs}/{wickets}" if runs is not None and wickets is not None else ""
            )
            overs_part = f" ({overs} ov)" if overs else ""
            body_suffix = f" — {score_part}{overs_part}" if score_part else ""
            events.append(
                MatchPushEvent(
                    match_id=match_id,
                    cycle_number=cycle_number,
                    event_key=f"wicket:{seq}",
                    event_type="wicket",
                    title=f"WICKET! {batting_team}",
                    body=f"{batter} out ({dismissal}){body_suffix}",
                    data={
                        "matchId": match_id,
                        "eventType": "wicket",
                        "seq": seq,
                        "cycleNumber": cycle_number,
                        "innings": int(ball_dict.get("innings") or innings),
                    },
                )
            )

    if status == MatchStatus.INNINGS_BREAK.value:
        target = match_dict.get("target")
        score_text = (
            f"{runs}/{wickets} in {overs} ov."
            if runs is not None and wickets is not None and overs
            else "First innings complete."
        )
        target_text = f" Target: {target}" if target is not None else ""
        events.append(
            MatchPushEvent(
                match_id=match_id,
                cycle_number=cycle_number,
                event_key=f"innings_break:{innings}",
                event_type="innings_break",
                title=f"Innings Break — {batting_team}",
                body=f"{score_text}{target_text}",
                data={
                    "matchId": match_id,
                    "eventType": "innings_break",
                    "cycleNumber": cycle_number,
                    "innings": innings,
                },
            )
        )
    elif status == MatchStatus.COMPLETED.value:
        result_text = str(match_dict.get("result") or "The match has finished.")
        events.append(
            MatchPushEvent(
                match_id=match_id,
                cycle_number=cycle_number,
                event_key="match_completed",
                event_type="match_completed",
                title="Match Complete",
                body=result_text,
                data={
                    "matchId": match_id,
                    "eventType": "match_completed",
                    "cycleNumber": cycle_number,
                },
            )
        )

    return events


def build_expo_messages(
    event: MatchPushEvent,
    tokens: list[str],
) -> list[dict[str, Any]]:
    return [
        {
            "to": tok,
            "title": event.title,
            "body": event.body,
            "data": event.data,
            "sound": "default",
            "priority": "high",
            "channelId": MATCH_UPDATES_CHANNEL_ID,
        }
        for tok in tokens
    ]


class PushNotifier:
    """Asynchronous, non-blocking dispatcher for Expo Push match notifications."""

    def __init__(
        self,
        session_factory: Callable[[], Session],
        *,
        enabled: bool = True,
        expo_api_url: str = "https://exp.host/--/api/v2/push/send",
        expo_access_token: str = "",
        timeout_seconds: float = 8.0,
        maxsize: int = 128,
        sender_override: SenderFn | None = None,
    ) -> None:
        self._session_factory = session_factory
        self._enabled = enabled
        self._expo_api_url = expo_api_url
        self._expo_access_token = expo_access_token.strip()
        self._timeout_seconds = timeout_seconds
        self._maxsize = max(1, maxsize)
        self._sender_override = sender_override

        self._queue: asyncio.Queue[MatchPushEvent | None] | None = None
        self._task: asyncio.Task[None] | None = None
        self._lifecycle_lock = asyncio.Lock()

    async def start(self) -> None:
        if not self._enabled:
            return
        async with self._lifecycle_lock:
            if self._task is not None and not self._task.done():
                return
            self._queue = asyncio.Queue(maxsize=self._maxsize)
            self._task = asyncio.create_task(
                self._run_loop(),
                name="push-notification-worker",
            )
            logger.info("Started async push notification worker.")

    async def stop(self) -> None:
        async with self._lifecycle_lock:
            task = self._task
            queue = self._queue
            self._task = None
            self._queue = None
        if task is None:
            return
        if queue is not None:
            try:
                queue.put_nowait(None)
            except asyncio.QueueFull:
                task.cancel()
        else:
            task.cancel()
        try:
            await asyncio.wait_for(task, timeout=5.0)
        except (asyncio.CancelledError, asyncio.TimeoutError):
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
        logger.info("Stopped async push notification worker.")

    def enqueue_match_events(
        self,
        ball_dict: dict[str, Any] | None,
        match_dict: dict[str, Any] | None,
    ) -> int:
        """Non-blocking enqueue of eligible match push events; never raises."""
        if not self._enabled or self._queue is None:
            return 0
        events = build_match_push_events(ball_dict, match_dict)
        queued = 0
        for event in events:
            try:
                self._queue.put_nowait(event)
                queued += 1
            except asyncio.QueueFull:
                logger.warning(
                    "Push notification queue full; dropping event %s (%s).",
                    event.event_type,
                    event.event_key,
                )
        return queued

    def _claim_event_and_get_tokens(
        self,
        event: MatchPushEvent,
    ) -> tuple[uuid.UUID | None, list[str]]:
        db = self._session_factory()
        try:
            sentinel = PushNotificationEvent(
                match_id=event.match_id,
                cycle_number=event.cycle_number,
                event_key=event.event_key,
                event_type=event.event_type,
                recipients_count=0,
            )
            db.add(sentinel)
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                return None, []
            db.refresh(sentinel)

            tokens = list(
                db.execute(
                    select(PushToken.token).where(
                        PushToken.enabled.is_(True),
                        PushToken.is_valid.is_(True),
                    )
                ).scalars().all()
            )
            if tokens:
                sentinel.recipients_count = len(tokens)
                db.commit()
            return sentinel.id, tokens
        finally:
            db.close()

    def _apply_ticket_failures(self, results: list[ExpoPushTicketResult]) -> int:
        failures = [r for r in results if r.status == "error"]
        if not failures:
            return 0
        now = datetime.now(timezone.utc)
        invalidated = 0
        db = self._session_factory()
        try:
            for item in failures:
                row = db.execute(
                    select(PushToken).where(PushToken.token == item.token)
                ).scalar_one_or_none()
                if row is None:
                    continue
                row.last_error_code = (item.error_code or "unknown_error")[:64]
                if item.error_code == "DeviceNotRegistered":
                    row.is_valid = False
                    invalidated += 1
                row.updated_at = now
            db.commit()
        finally:
            db.close()
        return invalidated

    async def _send_batch_http(
        self,
        messages: list[dict[str, Any]],
    ) -> list[ExpoPushTicketResult]:
        headers = {
            "Accept": "application/json",
            "Accept-Encoding": "gzip, deflate",
            "Content-Type": "application/json",
        }
        if self._expo_access_token:
            headers["Authorization"] = f"Bearer {self._expo_access_token}"

        async with httpx.AsyncClient(timeout=self._timeout_seconds) as client:
            response = await client.post(
                self._expo_api_url,
                headers=headers,
                json=messages,
            )
            response.raise_for_status()
            payload = response.json()

        data = payload.get("data")
        if not isinstance(data, list):
            return []

        results: list[ExpoPushTicketResult] = []
        for msg, ticket in zip(messages, data):
            tok = str(msg.get("to") or "")
            if not isinstance(ticket, dict):
                continue
            status = ticket.get("status")
            if status == "ok":
                results.append(ExpoPushTicketResult(token=tok, status="ok"))
            else:
                details = ticket.get("details")
                err_code = (
                    str(details.get("error"))
                    if isinstance(details, dict) and details.get("error")
                    else "push_error"
                )
                results.append(
                    ExpoPushTicketResult(
                        token=tok,
                        status="error",
                        error_code=err_code,
                    )
                )
        return results

    async def dispatch_event(self, event: MatchPushEvent) -> int:
        """Process one event idempotently; safe against all provider/network failures."""
        if not self._enabled:
            return 0
        try:
            sentinel_id, tokens = await asyncio.to_thread(
                self._claim_event_and_get_tokens, event
            )
        except Exception:
            logger.exception(
                "Failed claiming push event %s for match %s.",
                event.event_key,
                event.match_id,
            )
            return 0

        if sentinel_id is None or not tokens:
            return 0

        messages = build_expo_messages(event, tokens)
        sender = self._sender_override or self._send_batch_http
        all_results: list[ExpoPushTicketResult] = []
        sent_ok = 0

        for start in range(0, len(messages), EXPO_PUSH_BATCH_SIZE):
            chunk = messages[start : start + EXPO_PUSH_BATCH_SIZE]
            try:
                chunk_results = await sender(chunk)
                all_results.extend(chunk_results)
                sent_ok += sum(1 for r in chunk_results if r.status == "ok")
            except Exception as exc:
                logger.warning(
                    "Expo Push dispatch failed for %s (%s, batch=%d): %s",
                    event.event_type,
                    event.event_key,
                    len(chunk),
                    type(exc).__name__,
                )

        if all_results:
            try:
                invalidated = await asyncio.to_thread(
                    self._apply_ticket_failures, all_results
                )
                if invalidated:
                    logger.info(
                        "Invalidated %d unregistered push token(s) after %s.",
                        invalidated,
                        event.event_type,
                    )
            except Exception:
                logger.exception("Failed updating push token status after dispatch.")

        return sent_ok

    async def _run_loop(self) -> None:
        queue = self._queue
        if queue is None:
            return
        while True:
            event = await queue.get()
            if event is None:
                return
            try:
                await self.dispatch_event(event)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Unhandled error in push notification worker.")
