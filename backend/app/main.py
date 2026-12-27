import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import inspect

from app.config import settings
from app.core.runtime import (
    ai_gateway,
    ai_provider,
    chat_rate_limiter,
    commentary_worker,
    demo_simulator,
    innings_summary_manager,
    moderation_ai_provider,
    push_notifier,
    ws_hub,
)
from app.database import SessionLocal, engine
import app.models  # noqa: F401 - register all ORM models
from app.routers import admin, ai, auth, chat, matches, notifications, predictions, ws
from app.services.match_service import ensure_match

logger = logging.getLogger(__name__)


def _bootstrap_demo_match() -> bool:
    """Verify migrations are applied and ensure the demo match row exists."""
    inspector = inspect(engine)
    required = ("matches", "balls", "ball_commentaries", "predictions", "scored_overs", "chat_messages")
    missing = [name for name in required if not inspector.has_table(name)]
    if missing:
        logger.error(
            "Database tables %s are missing. "
            "Run 'alembic upgrade head' from backend/ before starting the server.",
            missing,
        )
        return False

    db = SessionLocal()
    try:
        ensure_match(
            db,
            match_id=settings.DEMO_MATCH_ID,
            team_a=settings.DEMO_TEAM_A,
            team_b=settings.DEMO_TEAM_B,
            total_overs=settings.DEMO_MATCH_OVERS,
        )
        return True
    finally:
        db.close()


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.session_factory = SessionLocal
    app.state.ws_hub = ws_hub
    app.state.ai_gateway = ai_gateway
    app.state.ai_provider = ai_provider
    app.state.moderation_ai_provider = moderation_ai_provider
    app.state.commentary_worker = commentary_worker
    app.state.innings_summary_manager = innings_summary_manager
    app.state.chat_rate_limiter = chat_rate_limiter
    app.state.push_notifier = push_notifier
    app.state.demo_simulator = demo_simulator

    if settings.SIMULATOR_ENABLED:
        ready = False
        try:
            ready = await asyncio.to_thread(_bootstrap_demo_match)
        except Exception:
            logger.exception("Failed to bootstrap demo match during startup.")

        if ready:
            if settings.COMMENTARY_WORKER_ENABLED:
                await commentary_worker.start()
            if settings.PUSH_NOTIFICATIONS_ENABLED:
                await push_notifier.start()
            await demo_simulator.start()
        else:
            logger.warning("Demo simulator not started because schema is not ready.")

    yield

    await demo_simulator.stop()
    await push_notifier.stop()
    await innings_summary_manager.stop()
    await commentary_worker.stop()
    await ws_hub.shutdown()
    engine.dispose()


app = FastAPI(
    title=settings.APP_NAME,
    description="Real-time AI-powered cricket match centre",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.FRONTEND_URL],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(admin.router)
app.include_router(auth.router)
app.include_router(matches.router)
app.include_router(ai.router)
app.include_router(predictions.router)
app.include_router(chat.router)
app.include_router(notifications.router)
app.include_router(ws.router)


@app.get("/api/health")
def health():
    return {"status": "ok"}
