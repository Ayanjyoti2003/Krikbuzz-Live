from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    APP_NAME: str = "Krikbuzz Live"
    ENVIRONMENT: str = "development"

    DATABASE_URL: str

    JWT_SECRET: str
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 1440

    # Google Gemini (primary AI provider; backend-only secret)
    GOOGLE_AI_API_KEY: str = ""
    GOOGLE_AI_ENABLED: bool = True
    GOOGLE_AI_PRIMARY_MODEL: str = "gemini-3.1-flash-lite"
    GOOGLE_AI_RESERVED_MODEL: str = "gemini-3.8-flash"
    GOOGLE_AI_TIMEOUT_SECONDS: float = Field(default=6.0, gt=0)

    # Groq (secondary fallback provider; backend-only secret)
    GROQ_API_KEY: str = ""
    GROQ_MODEL: str = "openai/gpt-oss-20b"
    GROQ_ASK_FALLBACK_MODEL: str = "openai/gpt-oss-20b"
    GROQ_COMMENTARY_FALLBACK_MODEL: str = "openai/gpt-oss-20b"
    # Optional dedicated model for chat moderation so it gets an independent
    # provider quota bucket from commentary/Q&A on free-tier plans.
    GROQ_MODERATION_MODEL: str = "openai/gpt-oss-safeguard-20b"
    GROQ_TIMEOUT_SECONDS: float = Field(default=6.0, gt=0)

    # Centralized application-level model caps (Stage 3; stricter than provider limits)
    AI_GEMINI_PRIMARY_RPM_LIMIT: int = Field(default=8, gt=0)
    AI_GEMINI_PRIMARY_DAILY_LIMIT: int = Field(default=150, gt=0)
    AI_GEMINI_RESERVED_RPM_LIMIT: int = Field(default=2, gt=0)
    AI_GEMINI_RESERVED_DAILY_LIMIT: int = Field(default=20, gt=0)
    AI_GROQ_FALLBACK_RPM_LIMIT: int = Field(default=5, gt=0)
    AI_GROQ_FALLBACK_DAILY_LIMIT: int = Field(default=60, gt=0)
    AI_GROQ_MODERATION_RPM_LIMIT: int = Field(default=2, gt=0)
    AI_GROQ_MODERATION_DAILY_LIMIT: int = Field(default=40, gt=0)

    # Reserved RPM slots per shared model for higher-priority tasks
    AI_RESERVED_SLOTS_FOR_ASK_AND_MOD: int = Field(default=2, ge=0)
    AI_RESERVED_SLOTS_FOR_MODERATION: int = Field(default=1, ge=0)

    # Task token budgets (application limits)
    AI_MODERATION_MAX_INPUT_TOKENS: int = Field(default=800, gt=0)
    AI_MODERATION_MAX_OUTPUT_TOKENS: int = Field(default=80, gt=0)
    AI_ASK_MAX_INPUT_TOKENS: int = Field(default=2500, gt=0)
    AI_ASK_MAX_OUTPUT_TOKENS: int = Field(default=250, gt=0)
    AI_COMMENTARY_MAX_INPUT_TOKENS: int = Field(default=1200, gt=0)
    AI_COMMENTARY_MAX_OUTPUT_TOKENS: int = Field(default=100, gt=0)

    # Circuit breaker & retry policy
    AI_CIRCUIT_FAILURE_THRESHOLD: int = Field(default=3, gt=0)
    AI_CIRCUIT_RECOVERY_SECONDS: float = Field(default=30.0, gt=0)
    AI_CIRCUIT_PERMANENT_ERROR_SECONDS: float = Field(default=900.0, gt=0)
    AI_MAX_PROVIDER_ATTEMPTS: int = Field(default=2, gt=0)
    AI_TRANSIENT_RETRIES_PER_PROVIDER: int = Field(default=1, ge=0)

    FRONTEND_URL: str = "http://localhost:3000"

    # Live match engine
    SIMULATOR_ENABLED: bool = True
    SIMULATOR_INTERVAL_SECONDS: float = Field(default=3.0, gt=0)
    SIMULATOR_SEED: int = 42
    DEMO_MATCH_ID: str = "demo"
    DEMO_TEAM_A: str = "Mumbai Mavericks"
    DEMO_TEAM_B: str = "Bengaluru Strikers"
    DEMO_MATCH_OVERS: int = Field(default=20, gt=0)

    # AI commentary background worker & quota protection
    COMMENTARY_WORKER_ENABLED: bool = True
    COMMENTARY_QUEUE_MAXSIZE: int = Field(default=256, gt=0)
    COMMENTARY_MODE: str = "highlights"  # "highlights" | "all" | "off"
    COMMENTARY_ROUTINE_SAMPLE_EVERY: int = Field(default=0, ge=0)
    # Cap AI commentary calls per day (0 = unlimited) so the demo simulator
    # never drains free-tier RPD needed for fail-closed chat moderation.
    COMMENTARY_MAX_AI_CALLS_PER_DAY: int = Field(default=30, ge=0)
    GROQ_RPM_LIMIT: int = Field(default=10, gt=0)
    GROQ_RESERVED_RPM_FOR_HIGH_PRIORITY: int = Field(default=4, ge=0)
    GROQ_RESERVED_RPM_FOR_MODERATION: int = Field(default=2, ge=0)
    GROQ_RATE_LIMIT_DEFAULT_COOLDOWN_SECONDS: float = Field(default=15.0, gt=0)

    # Fan chat
    CHAT_RATE_LIMIT_MAX_MESSAGES: int = Field(default=5, gt=0)
    CHAT_RATE_LIMIT_WINDOW_SECONDS: float = Field(default=10.0, gt=0)
    CHAT_MAX_MESSAGE_LENGTH: int = Field(default=500, gt=0)

    # WebSocket hub
    WS_REQUIRE_AUTH: bool = False
    WS_MAX_PENDING_MESSAGES: int = Field(default=1000, gt=0)
    WS_SEND_TIMEOUT_SECONDS: float = Field(default=5.0, gt=0)

    # Expo Push Notifications (FCM V1 via official Expo Push HTTPS API)
    PUSH_NOTIFICATIONS_ENABLED: bool = True
    EXPO_PUSH_ACCESS_TOKEN: str = ""
    EXPO_PUSH_API_URL: str = "https://exp.host/--/api/v2/push/send"
    EXPO_PUSH_TIMEOUT_SECONDS: float = Field(default=8.0, gt=0)
    PUSH_QUEUE_MAXSIZE: int = Field(default=128, gt=0)

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
