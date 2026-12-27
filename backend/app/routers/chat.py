import asyncio
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session

from app.config import settings
from app.core.runtime import (
    ai_gateway as default_ai_gateway,
    ai_provider as default_ai_provider,
    chat_rate_limiter as default_rate_limiter,
    moderation_ai_provider as default_moderation_provider,
    ws_hub as default_ws_hub,
)
from app.core.security import get_current_user
from app.database import SessionLocal, get_db
from app.models.features import ChatMessage
from app.models.match import Match
from app.models.user import User
from app.schemas.features import (
    ChatCreateRequest,
    ChatListResponse,
    ChatMessageResponse,
)
from app.services.ai.gateway import AIGateway
from app.services.ai_provider import AIProvider
from app.services.chat import (
    SlidingWindowRateLimiter,
    list_chat_messages,
    serialize_chat_message,
    serialize_chat_ws_event,
)
from app.services.match_service import get_match
from app.services.moderation import moderate_chat_message, normalize_chat_message
from app.services.ws_hub import MatchWebSocketHub

router = APIRouter(
    prefix="/api/matches",
    tags=["Fan Chat"],
)


def _match_exists_sync(session_factory, match_id: str) -> bool:
    db = session_factory()
    try:
        return db.get(Match, match_id) is not None
    finally:
        db.close()


def _persist_chat_sync(
    session_factory,
    match_id: str,
    user_id: uuid.UUID,
    user_name: str,
    content: str,
) -> dict:
    db = session_factory()
    try:
        msg = ChatMessage(
            match_id=match_id,
            user_id=user_id,
            content=content,
            created_at=datetime.now(timezone.utc),
        )
        db.add(msg)
        db.commit()
        db.refresh(msg)
        return serialize_chat_message(msg, user_name)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


@router.post("/{match_id}/chat", response_model=ChatMessageResponse)
async def send_chat_message(
    match_id: str,
    data: ChatCreateRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    # Layer 1 — Input normalization and length validation before any limiter or AI call.
    cleaned = normalize_chat_message(data.message)
    if not cleaned:
        raise HTTPException(status_code=422, detail="Message cannot be empty")
    if len(cleaned) > settings.CHAT_MAX_MESSAGE_LENGTH:
        raise HTTPException(
            status_code=422,
            detail=f"Message exceeds maximum length of {settings.CHAT_MAX_MESSAGE_LENGTH} characters",
        )

    session_factory = getattr(request.app.state, "session_factory", SessionLocal)
    rate_limiter: SlidingWindowRateLimiter = getattr(
        request.app.state, "chat_rate_limiter", default_rate_limiter
    )
    hub: MatchWebSocketHub = getattr(request.app.state, "ws_hub", default_ws_hub)

    # Check match existence without holding a DB connection during moderation.
    exists = await asyncio.to_thread(_match_exists_sync, session_factory, match_id)
    if not exists:
        raise HTTPException(status_code=404, detail="Match not found")

    user_id = current_user.id
    user_name = current_user.name

    # Existing per-user rate limit: max 5 messages per 10 seconds.
    if not rate_limiter.check_and_record(str(user_id)):
        raise HTTPException(
            status_code=429,
            detail=(
                f"Rate limit exceeded: max {rate_limiter.max_messages} messages per "
                f"{int(rate_limiter.window_seconds)} seconds"
            ),
        )

    # Resolve gateway vs backwards-compatible test override.
    state_gateway: AIGateway | None = getattr(request.app.state, "ai_gateway", None)
    state_mod: AIProvider | None = getattr(request.app.state, "moderation_ai_provider", None)
    state_ai: AIProvider | None = getattr(request.app.state, "ai_provider", None)

    if state_gateway is not None and state_gateway is not default_ai_gateway:
        use_gateway: AIGateway | None = state_gateway
        use_provider: AIProvider | None = None
    elif state_mod is not None and state_mod is not default_moderation_provider:
        use_gateway = None
        use_provider = state_mod
    elif state_ai is not None and state_ai is not default_ai_provider:
        use_gateway = None
        use_provider = state_ai
    else:
        use_gateway = state_gateway or default_ai_gateway
        use_provider = None

    # Layers 2–4 — Deterministic checks -> AIGateway moderation -> fail-closed.
    decision = await moderate_chat_message(
        cleaned,
        ai_provider=use_provider,
        ai_gateway=use_gateway,
        max_length=settings.CHAT_MAX_MESSAGE_LENGTH,
        match_id=match_id,
    )
    if not decision.allowed:
        if decision.status == "unavailable":
            raise HTTPException(status_code=503, detail=decision.reason)
        raise HTTPException(
            status_code=422,
            detail=f"Message blocked by moderation: {decision.reason}",
        )

    saved = await asyncio.to_thread(
        _persist_chat_sync,
        session_factory,
        match_id,
        user_id,
        user_name,
        cleaned,
    )

    # Broadcast ONLY after moderation AND persistence succeed.
    await hub.publish(match_id, serialize_chat_ws_event(saved))
    return saved


@router.get("/{match_id}/chat", response_model=ChatListResponse)
def get_chat_history(
    match_id: str,
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
):
    if get_match(db, match_id) is None:
        raise HTTPException(status_code=404, detail="Match not found")
    return {"messages": list_chat_messages(db, match_id=match_id, limit=limit)}
