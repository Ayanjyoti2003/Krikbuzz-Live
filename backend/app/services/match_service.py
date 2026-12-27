"""Transactional persistence layer for matches and ball-by-ball deliveries.

Sequence assignment invariant:
- Every write that assigns ``seq`` or mutates match totals locks the parent
  ``matches`` row with ``SELECT ... FOR UPDATE`` (on PostgreSQL) inside a
  single transaction.
- Combined with the unique constraint ``uq_balls_match_seq`` on
  ``(match_id, seq)``, concurrent writers cannot produce duplicate or skipped
  sequence numbers for the same match.
- Errors are rolled back and re-raised so callers never mistake a failed write
  for a committed delivery or broadcast uncommitted state.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.features import BallCommentary
from app.models.match import Ball, ExtraType, Match, MatchStatus
from app.services.predictions import (
    lock_over_predictions_in_tx,
    score_completed_over_in_tx,
)
from app.services.scoring import (
    DeliveryInput,
    MatchState,
    apply_delivery,
    calculate_required_run_rate,
    calculate_run_rate,
    format_overs,
)


class MatchNotFoundError(LookupError):
    """Raised when a match ID does not exist."""


class MatchStateError(ValueError):
    """Raised when a match is not in the required lifecycle state."""


@dataclass(frozen=True)
class DeliveryTransactionResult:
    ball: dict[str, Any]
    match: dict[str, Any]
    post_commit_events: list[dict[str, Any]] = field(default_factory=list)


def serialize_match(match: Match) -> dict[str, Any]:
    """Serialize a Match ORM object into an API-ready dictionary."""
    first_overs = (
        format_overs(match.first_innings_legal_balls)
        if match.first_innings_legal_balls is not None
        else None
    )
    return {
        "id": match.id,
        "status": match.status.value,
        "team_a": match.team_a,
        "team_b": match.team_b,
        "total_overs": match.total_overs,
        "batting_team": match.batting_team,
        "bowling_team": match.bowling_team,
        "innings": match.innings,
        "runs": match.runs,
        "wickets": match.wickets,
        "legal_balls": match.legal_balls,
        "overs": format_overs(match.legal_balls),
        "run_rate": calculate_run_rate(match.runs, match.legal_balls),
        "target": match.target,
        "required_run_rate": calculate_required_run_rate(
            match.runs,
            match.target,
            match.legal_balls,
            match.total_overs,
        ),
        "first_innings_runs": match.first_innings_runs,
        "first_innings_wickets": match.first_innings_wickets,
        "first_innings_legal_balls": match.first_innings_legal_balls,
        "first_innings_overs": first_overs,
        "result": match.result,
        "striker": match.striker,
        "non_striker": match.non_striker,
        "last_seq": match.last_seq,
        "cycle_number": match.cycle_number,
        "created_at": match.created_at,
        "updated_at": match.updated_at,
    }


def serialize_ball(
    ball: Ball,
    commentary_row: BallCommentary | None = None,
) -> dict[str, Any]:
    """Serialize a Ball ORM object into an API/WebSocket-ready dictionary."""
    extra_value = ball.extra_type.value if ball.extra_type is not None else None
    return {
        "id": str(ball.id),
        "match_id": ball.match_id,
        "seq": ball.seq,
        "cycle_number": ball.cycle_number,
        "innings": ball.innings,
        "over_number": ball.over_number,
        "delivery_number": ball.delivery_number,
        "over_display": f"{ball.over_number}.{ball.delivery_number}",
        "batter": ball.batter,
        "non_striker": ball.non_striker,
        "bowler": ball.bowler,
        "batter_runs": ball.batter_runs,
        "extras": ball.extras,
        "extra_type": extra_value,
        "total_runs": ball.total_runs,
        "is_wicket": ball.is_wicket,
        "dismissal_type": ball.dismissal_type,
        "dismissed_batter": ball.dismissed_batter,
        "is_legal_delivery": ball.is_legal_delivery,
        "commentary": commentary_row.commentary if commentary_row is not None else ball.commentary,
        "commentary_source": commentary_row.source if commentary_row is not None else None,
        "ai_commentary": commentary_row.commentary if commentary_row is not None else None,
        "created_at": ball.created_at,
    }


def serialize_ball_ws_event(
    ball_dict: dict[str, Any],
    match_dict: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build the WebSocket JSON payload for a persisted ball event."""
    created_at = ball_dict["created_at"]
    created_at_iso = (
        created_at.isoformat() if isinstance(created_at, datetime) else str(created_at)
    )
    event: dict[str, Any] = {
        "type": "ball",
        "id": ball_dict["id"],
        "seq": ball_dict["seq"],
        "match_id": ball_dict["match_id"],
        "cycle_number": ball_dict["cycle_number"],
        "innings": ball_dict["innings"],
        "over_number": ball_dict["over_number"],
        "delivery_number": ball_dict["delivery_number"],
        "over_display": ball_dict["over_display"],
        "batter": ball_dict["batter"],
        "non_striker": ball_dict.get("non_striker"),
        "bowler": ball_dict["bowler"],
        "batter_runs": ball_dict["batter_runs"],
        "extras": ball_dict["extras"],
        "extra_type": ball_dict["extra_type"],
        "total_runs": ball_dict["total_runs"],
        "is_wicket": ball_dict["is_wicket"],
        "dismissal_type": ball_dict["dismissal_type"],
        "dismissed_batter": ball_dict.get("dismissed_batter"),
        "is_legal_delivery": ball_dict["is_legal_delivery"],
        "commentary": ball_dict["commentary"],
        "commentary_source": ball_dict.get("commentary_source"),
        "ai_commentary": ball_dict.get("ai_commentary"),
        "created_at": created_at_iso,
    }
    if match_dict is not None:
        event["match_state"] = {
            "status": match_dict["status"],
            "batting_team": match_dict["batting_team"],
            "bowling_team": match_dict["bowling_team"],
            "runs": match_dict["runs"],
            "wickets": match_dict["wickets"],
            "legal_balls": match_dict["legal_balls"],
            "overs": match_dict["overs"],
            "run_rate": match_dict["run_rate"],
            "target": match_dict["target"],
            "required_run_rate": match_dict["required_run_rate"],
            "last_seq": match_dict["last_seq"],
            "cycle_number": match_dict["cycle_number"],
            "result": match_dict["result"],
            "striker": match_dict.get("striker"),
            "non_striker": match_dict.get("non_striker"),
        }
    return event


def _lock_match(db: Session, match_id: str) -> Match:
    """Load a match row with a row-level write lock (FOR UPDATE on PostgreSQL)."""
    stmt = select(Match).where(Match.id == match_id).with_for_update()
    match = db.execute(stmt).scalar_one_or_none()
    if match is None:
        raise MatchNotFoundError(f"Match '{match_id}' not found")
    return match


def _match_to_state(match: Match) -> MatchState:
    return MatchState(
        status=match.status.value,  # type: ignore[arg-type]
        batting_team=match.batting_team,
        bowling_team=match.bowling_team,
        total_overs=match.total_overs,
        innings=match.innings,
        runs=match.runs,
        wickets=match.wickets,
        legal_balls=match.legal_balls,
        target=match.target,
        first_innings_runs=match.first_innings_runs,
        first_innings_wickets=match.first_innings_wickets,
        first_innings_legal_balls=match.first_innings_legal_balls,
        result=match.result,
        striker=match.striker,
        non_striker=match.non_striker,
    )


def ensure_match(
    db: Session,
    match_id: str,
    team_a: str,
    team_b: str,
    total_overs: int = 20,
) -> dict[str, Any]:
    """Create the match if missing (concurrency-safe) and return its snapshot."""
    existing = db.get(Match, match_id)
    if existing is not None:
        return serialize_match(existing)

    now = datetime.now(timezone.utc)
    match = Match(
        id=match_id,
        status=MatchStatus.LIVE,
        team_a=team_a,
        team_b=team_b,
        total_overs=total_overs,
        batting_team=team_a,
        bowling_team=team_b,
        innings=1,
        runs=0,
        wickets=0,
        legal_balls=0,
        last_seq=0,
        cycle_number=1,
        created_at=now,
        updated_at=now,
    )
    db.add(match)
    try:
        db.commit()
        db.refresh(match)
        return serialize_match(match)
    except IntegrityError:
        db.rollback()
        existing = db.get(Match, match_id)
        if existing is None:
            raise
        return serialize_match(existing)


def record_delivery_with_events(
    db: Session,
    match_id: str,
    delivery: DeliveryInput,
) -> DeliveryTransactionResult:
    """Atomically score, persist a delivery, lock predictions, and score completed overs.

    All mutations execute inside a single transaction guarded by a row-level
    ``SELECT ... FOR UPDATE`` lock on ``matches``.
    """
    try:
        match = _lock_match(db, match_id)
        if match.status != MatchStatus.LIVE:
            raise MatchStateError(
                f"Match '{match_id}' is not live (status={match.status.value})"
            )

        scoring_result = apply_delivery(_match_to_state(match), delivery)
        next_seq = match.last_seq + 1
        computed = scoring_result.delivery
        new_state = scoring_result.state
        now = datetime.now(timezone.utc)

        ball = Ball(
            match_id=match.id,
            seq=next_seq,
            cycle_number=match.cycle_number,
            innings=computed.innings,
            over_number=computed.over_number,
            delivery_number=computed.delivery_number,
            batter=computed.batter,
            non_striker=computed.non_striker,
            bowler=computed.bowler,
            batter_runs=computed.batter_runs,
            extras=computed.extras,
            extra_type=ExtraType(computed.extra_type) if computed.extra_type else None,
            total_runs=computed.total_runs,
            is_wicket=computed.is_wicket,
            dismissal_type=computed.dismissal_type,
            dismissed_batter=computed.dismissed_batter,
            is_legal_delivery=computed.is_legal_delivery,
            commentary=computed.commentary,
            created_at=now,
        )
        db.add(ball)

        match.status = MatchStatus(new_state.status)
        match.runs = new_state.runs
        match.wickets = new_state.wickets
        match.legal_balls = new_state.legal_balls
        match.target = new_state.target
        match.first_innings_runs = new_state.first_innings_runs
        match.first_innings_wickets = new_state.first_innings_wickets
        match.first_innings_legal_balls = new_state.first_innings_legal_balls
        match.result = new_state.result
        match.striker = new_state.striker
        match.non_striker = new_state.non_striker
        match.last_seq = next_seq
        match.updated_at = now

        # Flush ball so over totals include this delivery during locking/scoring.
        db.flush()

        post_commit_events: list[dict[str, Any]] = []
        locked_event = lock_over_predictions_in_tx(
            db,
            match_id=match.id,
            cycle_number=match.cycle_number,
            innings=computed.innings,
            over_number=computed.over_number,
            now=now,
        )
        if locked_event is not None:
            post_commit_events.append(locked_event)

        if scoring_result.over_completed:
            scoring_events = score_completed_over_in_tx(
                db,
                match_id=match.id,
                cycle_number=match.cycle_number,
                innings=computed.innings,
                over_number=computed.over_number,
                now=now,
            )
            post_commit_events.extend(scoring_events)

        db.commit()
        db.refresh(ball)
        db.refresh(match)

        return DeliveryTransactionResult(
            ball=serialize_ball(ball),
            match=serialize_match(match),
            post_commit_events=post_commit_events,
        )
    except Exception:
        db.rollback()
        raise


def record_delivery(
    db: Session,
    match_id: str,
    delivery: DeliveryInput,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Backwards-compatible helper returning ``(ball_dict, match_dict)``."""
    res = record_delivery_with_events(db, match_id, delivery)
    return res.ball, res.match


def start_second_innings(db: Session, match_id: str) -> dict[str, Any]:
    """Transition a match from ``innings_break`` to live second innings."""
    try:
        match = _lock_match(db, match_id)
        if match.status != MatchStatus.INNINGS_BREAK:
            raise MatchStateError(
                f"Match '{match_id}' is not in innings break (status={match.status.value})"
            )

        match.batting_team, match.bowling_team = match.bowling_team, match.batting_team
        match.innings = 2
        match.runs = 0
        match.wickets = 0
        match.legal_balls = 0
        match.striker = None
        match.non_striker = None
        match.status = MatchStatus.LIVE
        match.updated_at = datetime.now(timezone.utc)

        db.commit()
        db.refresh(match)
        return serialize_match(match)
    except Exception:
        db.rollback()
        raise


def start_new_demo_cycle(db: Session, match_id: str) -> dict[str, Any]:
    """Restart a completed match into a new live cycle.

    Preserves all historical ``balls`` rows and keeps ``last_seq`` strictly
    increasing so reconnecting WebSocket clients never see duplicate or colliding
    sequence numbers.
    """
    try:
        match = _lock_match(db, match_id)
        if match.status != MatchStatus.COMPLETED:
            raise MatchStateError(
                f"Match '{match_id}' is not completed (status={match.status.value})"
            )

        match.cycle_number += 1
        match.batting_team = match.team_a
        match.bowling_team = match.team_b
        match.innings = 1
        match.runs = 0
        match.wickets = 0
        match.legal_balls = 0
        match.target = None
        match.first_innings_runs = None
        match.first_innings_wickets = None
        match.first_innings_legal_balls = None
        match.result = None
        match.striker = None
        match.non_striker = None
        match.status = MatchStatus.LIVE
        match.updated_at = datetime.now(timezone.utc)

        db.commit()
        db.refresh(match)
        return serialize_match(match)
    except Exception:
        db.rollback()
        raise


def list_matches(db: Session) -> list[dict[str, Any]]:
    matches = db.execute(select(Match).order_by(Match.created_at.asc())).scalars().all()
    return [serialize_match(m) for m in matches]


def get_match(db: Session, match_id: str) -> dict[str, Any] | None:
    match = db.get(Match, match_id)
    if match is None:
        return None
    return serialize_match(match)


def get_balls_since(
    db: Session,
    match_id: str,
    since: int = 0,
    limit: int | None = None,
    cycle_number: int | None = None,
    max_seq: int | None = None,
) -> list[dict[str, Any]]:
    """Fetch persisted balls with ``seq > since`` in ascending sequence order."""
    stmt = (
        select(Ball, BallCommentary)
        .outerjoin(BallCommentary, BallCommentary.ball_id == Ball.id)
        .where(Ball.match_id == match_id, Ball.seq > since)
    )
    if cycle_number is not None:
        stmt = stmt.where(Ball.cycle_number == cycle_number)
    if max_seq is not None:
        stmt = stmt.where(Ball.seq <= max_seq)
    stmt = stmt.order_by(Ball.seq.asc())
    if limit is not None:
        stmt = stmt.limit(limit)
    rows = db.execute(stmt).all()
    return [serialize_ball(ball, commentary_row) for ball, commentary_row in rows]
