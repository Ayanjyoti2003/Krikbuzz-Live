"""Shared runtime singletons for WebSocket hub, AI worker, chat limiter, and simulator."""

from app.config import settings
from app.database import SessionLocal
from app.services.ai.gateway import build_default_ai_gateway
from app.services.ai_provider import AIQuotaCoordinator, GroqAIProvider
from app.services.chat import SlidingWindowRateLimiter
from app.services.commentary_worker import CommentaryWorker
from app.services.innings_summary import InningsSummaryManager
from app.services.notifications import PushNotifier
from app.services.simulator import DemoSimulator
from app.services.ws_hub import MatchWebSocketHub

ws_hub = MatchWebSocketHub(
    max_pending_messages=settings.WS_MAX_PENDING_MESSAGES,
    send_timeout_seconds=settings.WS_SEND_TIMEOUT_SECONDS,
)

ai_quota = AIQuotaCoordinator(
    rpm_limit=settings.GROQ_RPM_LIMIT,
    reserved_for_high_priority=settings.GROQ_RESERVED_RPM_FOR_HIGH_PRIORITY,
    reserved_for_moderation=settings.GROQ_RESERVED_RPM_FOR_MODERATION,
    default_cooldown_seconds=settings.GROQ_RATE_LIMIT_DEFAULT_COOLDOWN_SECONDS,
    max_commentary_calls_per_day=settings.COMMENTARY_MAX_AI_CALLS_PER_DAY,
)

ai_provider = GroqAIProvider(
    api_key=settings.GROQ_API_KEY,
    model=settings.GROQ_MODEL,
    timeout_seconds=settings.GROQ_TIMEOUT_SECONDS,
    quota=ai_quota,
)

# Optional dedicated moderation provider with its own quota bucket when
# GROQ_MODERATION_MODEL differs from GROQ_MODEL (prevents commentary/Ask from
# starving fail-closed fan chat moderation on free-tier daily RPD limits).
if (
    settings.GROQ_MODERATION_MODEL.strip()
    and settings.GROQ_MODERATION_MODEL.strip() != settings.GROQ_MODEL.strip()
):
    moderation_ai_quota = AIQuotaCoordinator(
        rpm_limit=settings.GROQ_RPM_LIMIT,
        reserved_for_high_priority=0,
        reserved_for_moderation=0,
        default_cooldown_seconds=settings.GROQ_RATE_LIMIT_DEFAULT_COOLDOWN_SECONDS,
        max_commentary_calls_per_day=0,
    )
    moderation_ai_provider = GroqAIProvider(
        api_key=settings.GROQ_API_KEY,
        model=settings.GROQ_MODERATION_MODEL.strip(),
        timeout_seconds=settings.GROQ_TIMEOUT_SECONDS,
        quota=moderation_ai_quota,
    )
else:
    moderation_ai_provider = ai_provider

ai_gateway = build_default_ai_gateway(settings)

commentary_worker = CommentaryWorker(
    session_factory=SessionLocal,
    hub=ws_hub,
    ai_provider=ai_provider,
    ai_gateway=ai_gateway,
    maxsize=settings.COMMENTARY_QUEUE_MAXSIZE,
    commentary_mode=settings.COMMENTARY_MODE,
    routine_sample_every=settings.COMMENTARY_ROUTINE_SAMPLE_EVERY,
)

innings_summary_manager = InningsSummaryManager(
    session_factory=SessionLocal,
    hub=ws_hub,
    ai_gateway=ai_gateway,
)

chat_rate_limiter = SlidingWindowRateLimiter(
    max_messages=settings.CHAT_RATE_LIMIT_MAX_MESSAGES,
    window_seconds=settings.CHAT_RATE_LIMIT_WINDOW_SECONDS,
)

push_notifier = PushNotifier(
    session_factory=SessionLocal,
    enabled=settings.PUSH_NOTIFICATIONS_ENABLED,
    expo_api_url=settings.EXPO_PUSH_API_URL,
    expo_access_token=settings.EXPO_PUSH_ACCESS_TOKEN,
    timeout_seconds=settings.EXPO_PUSH_TIMEOUT_SECONDS,
    maxsize=settings.PUSH_QUEUE_MAXSIZE,
)

demo_simulator = DemoSimulator(
    session_factory=SessionLocal,
    hub=ws_hub,
    match_id=settings.DEMO_MATCH_ID,
    team_a=settings.DEMO_TEAM_A,
    team_b=settings.DEMO_TEAM_B,
    total_overs=settings.DEMO_MATCH_OVERS,
    interval_seconds=settings.SIMULATOR_INTERVAL_SECONDS,
    seed=settings.SIMULATOR_SEED,
    commentary_worker=commentary_worker if settings.COMMENTARY_WORKER_ENABLED else None,
    innings_summary_manager=innings_summary_manager,
    push_notifier=push_notifier if settings.PUSH_NOTIFICATIONS_ENABLED else None,
)
