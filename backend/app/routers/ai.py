import asyncio
import logging

from fastapi import APIRouter, HTTPException, Request

from app.core.runtime import (
    ai_gateway as default_ai_gateway,
    ai_provider as default_ai_provider,
)
from app.database import SessionLocal
from app.schemas.features import AskRequest, AskResponse
from app.services.ai.gateway import AIGateway, AIGatewayError, GatewayRequest
from app.services.ai_provider import AIProvider, AIProviderError
from app.services.ask_service import (
    ASK_SYSTEM_PROMPT,
    _deterministic_grounded_fallback,
    build_ask_user_prompt,
)
from app.services.match_context import build_compact_ask_context

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/api/matches",
    tags=["AI Match Intelligence"],
)


def _load_context_sync(session_factory, match_id: str, question: str):
    db = session_factory()
    try:
        return build_compact_ask_context(db, match_id, question)
    finally:
        db.close()


@router.post("/{match_id}/ask", response_model=AskResponse)
async def ask_the_match(
    match_id: str,
    data: AskRequest,
    request: Request,
):
    session_factory = getattr(request.app.state, "session_factory", SessionLocal)
    cleaned_question = data.question.strip()

    # Fetch compact deterministic context and close DB connection BEFORE awaiting AI.
    context = await asyncio.to_thread(
        _load_context_sync, session_factory, match_id, cleaned_question
    )
    if context is None:
        raise HTTPException(status_code=404, detail="Match not found")

    user_prompt = build_ask_user_prompt(context, cleaned_question)

    # Preserve backwards-compatible test override when app.state.ai_provider is mocked.
    state_gateway: AIGateway | None = getattr(request.app.state, "ai_gateway", None)
    state_provider: AIProvider | None = getattr(request.app.state, "ai_provider", None)

    if state_gateway is not None and state_gateway is not default_ai_gateway:
        use_gateway: AIGateway | None = state_gateway
        use_provider: AIProvider | None = None
    elif state_provider is not None and state_provider is not default_ai_provider:
        use_gateway = None
        use_provider = state_provider
    else:
        use_gateway = state_gateway or default_ai_gateway
        use_provider = None

    # Never log user questions, prompts, JWTs, API keys, or raw provider errors.
    if use_gateway is not None:
        try:
            resp = await use_gateway.execute(
                GatewayRequest(
                    task_type="ask",
                    system_prompt=ASK_SYSTEM_PROMPT,
                    user_prompt=user_prompt,
                    temperature=0.0,
                )
            )
            return {"answer": resp.text}
        except AIGatewayError as exc:
            logger.warning(
                "Ask-the-match gateway fallback match=%s category=%s",
                match_id,
                exc.category,
            )
            return {"answer": _deterministic_grounded_fallback(context, cleaned_question)}

    if use_provider is not None:
        try:
            answer = await use_provider.complete(
                ASK_SYSTEM_PROMPT,
                user_prompt,
                temperature=0.0,
                max_tokens=600,
                priority="ask",
            )
            return {"answer": answer}
        except AIProviderError:
            logger.warning("Ask-the-match provider fallback match=%s", match_id)
            return {"answer": _deterministic_grounded_fallback(context, cleaned_question)}

    return {"answer": _deterministic_grounded_fallback(context, cleaned_question)}
