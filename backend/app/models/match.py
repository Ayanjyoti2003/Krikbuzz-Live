import enum
import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class MatchStatus(str, enum.Enum):
    SCHEDULED = "scheduled"
    LIVE = "live"
    INNINGS_BREAK = "innings_break"
    COMPLETED = "completed"


class ExtraType(str, enum.Enum):
    WIDE = "wide"
    NO_BALL = "no_ball"
    BYE = "bye"
    LEG_BYE = "leg_bye"


class Match(Base):
    """Persistent authoritative state of a cricket match.

    All mutations to score counters and ``last_seq`` must happen inside a
    transaction holding a row-level lock (``SELECT ... FOR UPDATE`` on
    PostgreSQL) to prevent concurrent sequence collisions.
    """

    __tablename__ = "matches"
    __table_args__ = (
        CheckConstraint("innings IN (1, 2)", name="ck_matches_innings_valid"),
        CheckConstraint("wickets >= 0 AND wickets <= 10", name="ck_matches_wickets_range"),
        CheckConstraint(
            "runs >= 0 AND legal_balls >= 0 AND last_seq >= 0 AND cycle_number >= 1",
            name="ck_matches_counters_non_negative",
        ),
        CheckConstraint("total_overs > 0", name="ck_matches_total_overs_positive"),
        Index("ix_matches_status", "status"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    status: Mapped[MatchStatus] = mapped_column(
        Enum(MatchStatus, name="matchstatus", native_enum=False, length=32),
        default=MatchStatus.LIVE,
        nullable=False,
    )

    team_a: Mapped[str] = mapped_column(String(100), nullable=False)
    team_b: Mapped[str] = mapped_column(String(100), nullable=False)
    total_overs: Mapped[int] = mapped_column(Integer, default=20, nullable=False)

    batting_team: Mapped[str] = mapped_column(String(100), nullable=False)
    bowling_team: Mapped[str] = mapped_column(String(100), nullable=False)

    innings: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    runs: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    wickets: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    legal_balls: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    target: Mapped[int | None] = mapped_column(Integer, nullable=True)
    first_innings_runs: Mapped[int | None] = mapped_column(Integer, nullable=True)
    first_innings_wickets: Mapped[int | None] = mapped_column(Integer, nullable=True)
    first_innings_legal_balls: Mapped[int | None] = mapped_column(Integer, nullable=True)
    result: Mapped[str | None] = mapped_column(String(255), nullable=True)

    # Monotonically increasing delivery sequence number for this match.
    last_seq: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # Incremented when an endless demo match starts a new match cycle while
    # preserving historical balls and monotonic sequence numbers.
    cycle_number: Mapped[int] = mapped_column(Integer, default=1, nullable=False)

    # Authoritative current batting crease (nullable for legacy records).
    striker: Mapped[str | None] = mapped_column(String(100), nullable=True)
    non_striker: Mapped[str | None] = mapped_column(String(100), nullable=True)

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

    balls: Mapped[list["Ball"]] = relationship(
        back_populates="match",
        cascade="all, delete-orphan",
        order_by="Ball.seq",
    )


class Ball(Base):
    """Immutable persisted ball-by-ball delivery event.

    Indexing convention:
    - ``over_number`` is **zero-based** internally (over 0 covers deliveries 0.1–0.6).
    - ``delivery_number`` is the **1-based legal slot** in the over (1–6).
      Illegal deliveries (wides / no-balls) carry the slot number of the legal
      delivery that will be re-bowled next.
    - ``seq`` is strictly monotonically increasing per ``match_id`` (starting at 1),
      enforced by ``uq_balls_match_seq``.
    """

    __tablename__ = "balls"
    __table_args__ = (
        UniqueConstraint("match_id", "seq", name="uq_balls_match_seq"),
        Index("ix_balls_match_innings_seq", "match_id", "innings", "seq"),
        CheckConstraint("seq > 0", name="ck_balls_seq_positive"),
        CheckConstraint("innings IN (1, 2)", name="ck_balls_innings_valid"),
        CheckConstraint("over_number >= 0", name="ck_balls_over_non_negative"),
        CheckConstraint(
            "delivery_number >= 1 AND delivery_number <= 6",
            name="ck_balls_delivery_number_range",
        ),
        CheckConstraint(
            "batter_runs >= 0 AND extras >= 0 AND total_runs = batter_runs + extras",
            name="ck_balls_runs_consistent",
        ),
        CheckConstraint("cycle_number >= 1", name="ck_balls_cycle_positive"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    match_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("matches.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    cycle_number: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    innings: Mapped[int] = mapped_column(Integer, nullable=False)
    over_number: Mapped[int] = mapped_column(Integer, nullable=False)
    delivery_number: Mapped[int] = mapped_column(Integer, nullable=False)

    batter: Mapped[str] = mapped_column(String(100), nullable=False)
    non_striker: Mapped[str | None] = mapped_column(String(100), nullable=True)
    bowler: Mapped[str] = mapped_column(String(100), nullable=False)

    batter_runs: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    extras: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    extra_type: Mapped[ExtraType | None] = mapped_column(
        Enum(ExtraType, name="extratype", native_enum=False, length=16),
        nullable=True,
    )
    total_runs: Mapped[int] = mapped_column(Integer, nullable=False)

    is_wicket: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    dismissal_type: Mapped[str | None] = mapped_column(String(50), nullable=True)
    dismissed_batter: Mapped[str | None] = mapped_column(String(100), nullable=True)
    is_legal_delivery: Mapped[bool] = mapped_column(Boolean, nullable=False)

    commentary: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    match: Mapped[Match] = relationship(back_populates="balls")
