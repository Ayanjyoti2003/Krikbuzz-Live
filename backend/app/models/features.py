import enum
import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    Text,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class CommentarySource(str, enum.Enum):
    GROQ = "groq"
    FALLBACK = "fallback"


class PredictionBucket(str, enum.Enum):
    LOW = "0-5"
    MEDIUM = "6-10"
    HIGH = "11+"


class PredictionStatus(str, enum.Enum):
    PENDING = "pending"
    LOCKED = "locked"
    SCORED = "scored"


class InningsSummaryStatus(str, enum.Enum):
    PENDING = "pending"
    READY = "ready"
    UNAVAILABLE = "unavailable"


class BallCommentary(Base):
    """Asynchronously generated commentary stored separately from immutable Ball rows."""

    __tablename__ = "ball_commentaries"
    __table_args__ = (
        UniqueConstraint("ball_id", name="uq_ball_commentaries_ball_id"),
        Index("ix_ball_commentaries_match_seq", "match_id", "seq"),
        CheckConstraint("source IN ('groq', 'fallback')", name="ck_ball_commentaries_source"),
        CheckConstraint("seq > 0", name="ck_ball_commentaries_seq_positive"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    ball_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("balls.id", ondelete="CASCADE"),
        nullable=False,
    )
    match_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("matches.id", ondelete="CASCADE"),
        nullable=False,
    )
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    commentary: Mapped[str] = mapped_column(String(1000), nullable=False)
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    model: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class Prediction(Base):
    """Next-over runs prediction submitted by an authenticated fan.

    ``over_number`` is 0-based internally to match ``Ball.over_number``
    (over 0 covers deliveries 0.1–0.6, over 5 covers 5.1–5.6).
    """

    __tablename__ = "predictions"
    __table_args__ = (
        UniqueConstraint(
            "match_id",
            "cycle_number",
            "user_id",
            "innings",
            "over_number",
            name="uq_predictions_user_over",
        ),
        Index(
            "ix_predictions_match_cycle_innings_over",
            "match_id",
            "cycle_number",
            "innings",
            "over_number",
        ),
        Index("ix_predictions_match_user", "match_id", "user_id"),
        CheckConstraint("cycle_number >= 1", name="ck_predictions_cycle_positive"),
        CheckConstraint("innings IN (1, 2)", name="ck_predictions_innings_valid"),
        CheckConstraint("over_number >= 0", name="ck_predictions_over_non_negative"),
        CheckConstraint("bucket IN ('0-5', '6-10', '11+')", name="ck_predictions_bucket_valid"),
        CheckConstraint(
            "status IN ('pending', 'locked', 'scored')",
            name="ck_predictions_status_valid",
        ),
        CheckConstraint(
            "points_awarded IS NULL OR points_awarded IN (0, 3, 10)",
            name="ck_predictions_points_valid",
        ),
        CheckConstraint(
            "actual_runs IS NULL OR actual_runs >= 0",
            name="ck_predictions_actual_runs_non_negative",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    match_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("matches.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    cycle_number: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    innings: Mapped[int] = mapped_column(Integer, nullable=False)
    over_number: Mapped[int] = mapped_column(Integer, nullable=False)
    bucket: Mapped[str] = mapped_column(String(16), nullable=False)
    status: Mapped[str] = mapped_column(
        String(16),
        default=PredictionStatus.PENDING.value,
        nullable=False,
    )

    actual_runs: Mapped[int | None] = mapped_column(Integer, nullable=True)
    actual_bucket: Mapped[str | None] = mapped_column(String(16), nullable=True)
    points_awarded: Mapped[int | None] = mapped_column(Integer, nullable=True)

    locked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    scored_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class ScoredOver(Base):
    """Sentinel record guaranteeing each completed over is scored at most once."""

    __tablename__ = "scored_overs"
    __table_args__ = (
        UniqueConstraint(
            "match_id",
            "cycle_number",
            "innings",
            "over_number",
            name="uq_scored_overs_unique",
        ),
        CheckConstraint("cycle_number >= 1", name="ck_scored_overs_cycle_positive"),
        CheckConstraint("innings IN (1, 2)", name="ck_scored_overs_innings_valid"),
        CheckConstraint("over_number >= 0", name="ck_scored_overs_over_non_negative"),
        CheckConstraint("total_runs >= 0", name="ck_scored_overs_runs_non_negative"),
        CheckConstraint(
            "actual_bucket IN ('0-5', '6-10', '11+')",
            name="ck_scored_overs_bucket_valid",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    match_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("matches.id", ondelete="CASCADE"),
        nullable=False,
    )
    cycle_number: Mapped[int] = mapped_column(Integer, nullable=False)
    innings: Mapped[int] = mapped_column(Integer, nullable=False)
    over_number: Mapped[int] = mapped_column(Integer, nullable=False)
    total_runs: Mapped[int] = mapped_column(Integer, nullable=False)
    actual_bucket: Mapped[str] = mapped_column(String(16), nullable=False)
    legal_balls_in_over: Mapped[int] = mapped_column(Integer, nullable=False)
    scored_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class ChatMessage(Base):
    """Persisted, pre-moderated fan chat message."""

    __tablename__ = "chat_messages"
    __table_args__ = (
        Index("ix_chat_messages_match_created", "match_id", "created_at"),
        Index("ix_chat_messages_user_created", "user_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    match_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("matches.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    content: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class InningsSummary(Base):
    """Persisted AI-generated summary for a completed innings (G2)."""

    __tablename__ = "innings_summaries"
    __table_args__ = (
        UniqueConstraint(
            "match_id",
            "cycle_number",
            "innings",
            name="uq_innings_summaries_unique",
        ),
        Index(
            "ix_innings_summaries_match_cycle_innings",
            "match_id",
            "cycle_number",
            "innings",
        ),
        CheckConstraint("cycle_number >= 1", name="ck_innings_summaries_cycle_positive"),
        CheckConstraint("innings IN (1, 2)", name="ck_innings_summaries_innings_valid"),
        CheckConstraint(
            "status IN ('pending', 'ready', 'unavailable')",
            name="ck_innings_summaries_status_valid",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    match_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("matches.id", ondelete="CASCADE"),
        nullable=False,
    )
    cycle_number: Mapped[int] = mapped_column(Integer, nullable=False)
    innings: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(
        String(16),
        default=InningsSummaryStatus.PENDING.value,
        nullable=False,
    )
    overview: Mapped[str | None] = mapped_column(String(600), nullable=True)
    highlights_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    provider: Mapped[str | None] = mapped_column(String(32), nullable=True)
    model: Mapped[str | None] = mapped_column(String(100), nullable=True)
    error_category: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class PushToken(Base):
    """Expo push token registered by an authenticated user for a device."""

    __tablename__ = "push_tokens"
    __table_args__ = (
        UniqueConstraint("token", name="uq_push_tokens_token"),
        Index("ix_push_tokens_user_id", "user_id"),
        Index("ix_push_tokens_enabled_valid", "enabled", "is_valid"),
        CheckConstraint("platform IN ('android', 'ios')", name="ck_push_tokens_platform_valid"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    token: Mapped[str] = mapped_column(String(255), nullable=False)
    platform: Mapped[str] = mapped_column(String(16), nullable=False, default="android")
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    is_valid: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    last_error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class PushNotificationEvent(Base):
    """Idempotency sentinel preventing duplicate push notifications per match event."""

    __tablename__ = "push_notification_events"
    __table_args__ = (
        UniqueConstraint(
            "match_id",
            "cycle_number",
            "event_key",
            name="uq_push_notification_events_unique",
        ),
        Index("ix_push_notification_events_match_cycle", "match_id", "cycle_number"),
        CheckConstraint("cycle_number >= 1", name="ck_push_events_cycle_positive"),
        CheckConstraint(
            "event_type IN ('wicket', 'innings_break', 'match_completed')",
            name="ck_push_events_type_valid",
        ),
        CheckConstraint(
            "recipients_count >= 0",
            name="ck_push_events_recipients_non_negative",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    match_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("matches.id", ondelete="CASCADE"),
        nullable=False,
    )
    cycle_number: Mapped[int] = mapped_column(Integer, nullable=False)
    event_key: Mapped[str] = mapped_column(String(128), nullable=False)
    event_type: Mapped[str] = mapped_column(String(32), nullable=False)
    recipients_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )
