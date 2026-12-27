"""WebSocket endpoint for ordered live match updates and reconnection replay."""

from __future__ import annotations

import asyncio
import logging
import uuid
from typing import Any

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from jose import JWTError, jwt

from app.config import settings
from app.core.runtime import ws_hub
from app.database import SessionLocal
from app.models.user import User
from app.services.match_service import (
    get_balls_since,
    get_match,
    serialize_ball_ws_event,
)
from app.services.ws_hub import MatchWebSocketHub

logger = logging.getLogger(__name__)

router = APIRouter(tags=["WebSocket"])


def _extract_token(websocket: WebSocket, query_token: str | None) -> str | None:
    if query_token:
        return query_token
    auth_header = websocket.headers.get("authorization")
    if auth_header and auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip() or None
    return None


def _authenticate_token_sync(session_factory: Any, token: str) -> User | None:
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET,
            algorithms=[settings.JWT_ALGORITHM],
        )
        user_id_str = payload.get("sub")
        if not user_id_str:
            return None
        user_id = uuid.UUID(str(user_id_str))
    except (JWTError, ValueError):
        return None

    db = session_factory()
    try:
        return db.get(User, user_id)
    finally:
        db.close()


def _get_match_sync(session_factory: Any, match_id: str) -> dict[str, Any] | None:
    db = session_factory()
    try:
        return get_match(db, match_id)
    finally:
        db.close()


def _fetch_replay_events_sync(
    session_factory: Any,
    match_id: str,
    since: int,
) -> list[dict[str, Any]]:
    db = session_factory()
    try:
        balls = get_balls_since(db, match_id=match_id, since=since)
        return [serialize_ball_ws_event(ball) for ball in balls]
    finally:
        db.close()


@router.websocket("/ws")
async def match_websocket(
    websocket: WebSocket,
    matchId: str = Query(..., min_length=1, max_length=64),
    since: int = Query(default=0),
    token: str | None = Query(default=None),
) -> None:
    if since < 0:
        await websocket.close(code=1008, reason="since must be >= 0")
        return

    session_factory = getattr(websocket.app.state, "session_factory", SessionLocal)

    # Authenticate: always validate any provided token; require a token when
    # WS_REQUIRE_AUTH=true.
    provided_token = _extract_token(websocket, token)
    if provided_token is not None:
        user = await asyncio.to_thread(
            _authenticate_token_sync, session_factory, provided_token
        )
        if user is None:
            await websocket.close(code=1008, reason="Invalid or expired authentication token")
            return
    elif settings.WS_REQUIRE_AUTH:
        await websocket.close(code=1008, reason="Authentication required")
        return

    match = await asyncio.to_thread(_get_match_sync, session_factory, matchId)
    if match is None:
        await websocket.close(code=1008, reason="Match not found")
        return

    await websocket.accept()

    hub: MatchWebSocketHub = getattr(websocket.app.state, "ws_hub", ws_hub)

    async def fetch_history() -> list[dict[str, Any]]:
        return await asyncio.to_thread(
            _fetch_replay_events_sync, session_factory, matchId, since
        )

    subscription = await hub.register_and_replay(
        match_id=matchId,
        websocket=websocket,
        since=since,
        fetch_history=fetch_history,
    )

    try:
        # Keep the connection open until the client disconnects.
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.debug("WebSocket receive loop ended on match %s: %s", matchId, exc)
    finally:
        await hub.disconnect(subscription)
