"""Next-over prediction rules, transactional locking/scoring, and leaderboard."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.features import Prediction, PredictionStatus, ScoredOver
from app.models.match import Ball, Match, MatchStatus
from app.models.user import User

BUCKETS: tuple[str, ...] = ("0-5", "6-10", "11+")
BUCKET_INDEX: dict[str, int] = {b: i for i, b in enumerate(BUCKETS)}


class PredictionError(ValueError):
    """Base error for rejected predictions."""


class DuplicatePredictionError(PredictionError):
    """Raised when a fan already submitted a prediction for this over."""


class PredictionClosedError(PredictionError):
    """Raised when predictions for an innings/over are closed or invalid."""


def runs_to_bucket(total_runs: int) -> str:
    """Map actual over runs to its prediction bucket."""
    if total_runs < 0:
        raise ValueError("total_runs cannot be negative")
    if total_runs <= 5:
        return "0-5"
    if total_runs <= 10:
        return "6-10"
    return "11+"


def calculate_prediction_points(predicted_bucket: str, actual_runs: int) -> tuple[str, int]:
    """Return ``(actual_bucket, points)`` for a predicted bucket and actual runs.

    Scoring:
    - Exact bucket match: 10 points
    - Adjacent bucket (distance 1): 3 points
    - Otherwise: 0 points
    """
    if predicted_bucket not in BUCKET_INDEX:
        raise ValueError(f"Unsupported bucket: {predicted_bucket}")
    actual_bucket = runs_to_bucket(actual_runs)
    distance = abs(BUCKET_INDEX[predicted_bucket] - BUCKET_INDEX[actual_bucket])
    if distance == 0:
        return actual_bucket, 10
    if distance == 1:
        return actual_bucket, 3
    return actual_bucket, 0


def serialize_prediction(pred: Prediction) -> dict[str, Any]:
    return {
        "id": str(pred.id),
        "match_id": pred.match_id,
        "user_id": str(pred.user_id),
        "cycle_number": pred.cycle_number,
        "innings": pred.innings,
        "over": pred.over_number,
        "bucket": pred.bucket,
        "status": pred.status,
        "actual_runs": pred.actual_runs,
        "actual_bucket": pred.actual_bucket,
        "points_awarded": pred.points_awarded,
        "locked_at": pred.locked_at,
        "scored_at": pred.scored_at,
        "created_at": pred.created_at,
    }


def _over_has_any_ball(
    db: Session,
    match: Match,
    innings: int,
    over_number: int,
) -> bool:
    existing_ball = db.execute(
        select(Ball.id)
        .where(
            Ball.match_id == match.id,
            Ball.cycle_number == match.cycle_number,
            Ball.innings == innings,
            Ball.over_number == over_number,
        )
        .limit(1)
    ).scalar_one_or_none()
    return existing_ball is not None


def get_next_eligible_over(
    db: Session,
    match: Match,
) -> tuple[int, int] | None:
    """Compute the immediate next eligible ``(innings, over_number)`` or ``None``.

    Over numbers are 0-based (matching ``Ball.over_number``). Must be invoked
    inside a transaction holding ``SELECT ... FOR UPDATE`` on ``match``.
    """
    if match.status == MatchStatus.COMPLETED or match.result is not None:
        return None
    if match.innings not in (1, 2) or match.total_overs <= 0:
        return None

    if match.status == MatchStatus.INNINGS_BREAK:
        if match.innings != 1:
            return None
        if _over_has_any_ball(db, match, innings=2, over_number=0):
            return None
        return (2, 0)

    if match.status == MatchStatus.SCHEDULED:
        if match.innings != 1 or match.legal_balls > 0:
            return None
        if _over_has_any_ball(db, match, innings=1, over_number=0):
            return None
        return (1, 0)

    # Defensive safeguards for inconsistent live match states.
    if match.wickets >= 10:
        return None
    if match.legal_balls >= match.total_overs * 6:
        return None
    if match.innings == 2 and match.target is not None and match.runs >= match.target:
        return None

    current_over = match.legal_balls // 6
    if current_over >= match.total_overs:
        return None

    if _over_has_any_ball(db, match, innings=match.innings, over_number=current_over):
        next_over = current_over + 1
        if next_over >= match.total_overs:
            return None
        return (match.innings, next_over)

    return (match.innings, current_over)


def _explain_ineligible_match(match: Match) -> str:
    if match.status == MatchStatus.COMPLETED or match.result is not None:
        return "Match is completed; predictions are closed"
    if match.wickets >= 10:
        return "Innings has ended (all out); predictions are closed"
    if match.innings not in (1, 2):
        return "Match innings state is invalid; predictions are closed"
    if match.status == MatchStatus.INNINGS_BREAK and match.innings != 1:
        return "Match innings break state is inconsistent; predictions are closed"
    return "No upcoming over is currently eligible for predictions"


def create_prediction(
    db: Session,
    match_id: str,
    user_id: uuid.UUID,
    innings: int,
    over_number: int,
    bucket: str,
) -> dict[str, Any]:
    """Validate and persist a prediction inside a locked match transaction.

    Enforces strictly that only the immediate next eligible ``(innings, over)``
    may be predicted, serialized with delivery writes via ``SELECT ... FOR UPDATE``.
    """
    if bucket not in BUCKET_INDEX:
        raise PredictionError(f"Invalid bucket '{bucket}'. Allowed: {', '.join(BUCKETS)}")
    if innings not in (1, 2):
        raise PredictionError("innings must be 1 or 2")
    if over_number < 0:
        raise PredictionError("over must be >= 0")

    try:
        match = db.execute(
            select(Match).where(Match.id == match_id).with_for_update()
        ).scalar_one_or_none()
        if match is None:
            raise LookupError(f"Match '{match_id}' not found")

        if over_number >= match.total_overs:
            raise PredictionClosedError(
                f"Over {over_number} is out of range for a {match.total_overs}-over match"
            )

        eligible = get_next_eligible_over(db, match)
        if eligible is None:
            raise PredictionClosedError(_explain_ineligible_match(match))

        eligible_innings, eligible_over = eligible
        if innings < eligible_innings:
            raise PredictionClosedError(
                f"Predictions are closed for previous innings {innings}"
            )
        if innings > eligible_innings:
            raise PredictionClosedError(
                f"Predictions for future innings {innings} are not open yet; "
                f"currently open: innings {eligible_innings}, over {eligible_over}"
            )
        if over_number < eligible_over:
            raise PredictionClosedError(
                f"Predictions are closed because innings {innings}, over {over_number} has already begun"
            )
        if over_number > eligible_over:
            raise PredictionClosedError(
                f"Only the immediate next eligible over (innings {eligible_innings}, over {eligible_over}) "
                f"is open for predictions"
            )

        existing = db.execute(
            select(Prediction.id).where(
                Prediction.match_id == match.id,
                Prediction.cycle_number == match.cycle_number,
                Prediction.user_id == user_id,
                Prediction.innings == innings,
                Prediction.over_number == over_number,
            )
        ).scalar_one_or_none()
        if existing is not None:
            raise DuplicatePredictionError(
                f"You already submitted a prediction for innings {innings}, over {over_number}"
            )

        pred = Prediction(
            match_id=match.id,
            user_id=user_id,
            cycle_number=match.cycle_number,
            innings=innings,
            over_number=over_number,
            bucket=bucket,
            status=PredictionStatus.PENDING.value,
            created_at=datetime.now(timezone.utc),
        )
        db.add(pred)
        db.commit()
        db.refresh(pred)
        return serialize_prediction(pred)
    except IntegrityError as exc:
        db.rollback()
        raise DuplicatePredictionError(
            f"You already submitted a prediction for innings {innings}, over {over_number}"
        ) from exc
    except Exception:
        db.rollback()
        raise


def lock_over_predictions_in_tx(
    db: Session,
    match_id: str,
    cycle_number: int,
    innings: int,
    over_number: int,
    now: datetime,
) -> dict[str, Any] | None:
    """Lock all pending predictions for an over inside the caller's locked transaction.

    Returns a ``prediction_locked`` WS event dict if any predictions were locked.
    """
    pending_preds = list(
        db.execute(
            select(Prediction).where(
                Prediction.match_id == match_id,
                Prediction.cycle_number == cycle_number,
                Prediction.innings == innings,
                Prediction.over_number == over_number,
                Prediction.status == PredictionStatus.PENDING.value,
            )
        ).scalars().all()
    )
    if not pending_preds:
        return None

    for pred in pending_preds:
        pred.status = PredictionStatus.LOCKED.value
        pred.locked_at = now

    return {
        "type": "prediction_locked",
        "match_id": match_id,
        "cycle_number": cycle_number,
        "innings": innings,
        "over": over_number,
        "locked_count": len(pending_preds),
        "locked_at": now.isoformat(),
    }


def score_completed_over_in_tx(
    db: Session,
    match_id: str,
    cycle_number: int,
    innings: int,
    over_number: int,
    now: datetime,
) -> list[dict[str, Any]]:
    """Score predictions for a completed over exactly once inside the caller's tx.

    Uses ``scored_overs`` unique constraint as an idempotent database guard so
    an over can never be scored twice even under concurrent execution.
    """
    already_scored = db.execute(
        select(ScoredOver.id).where(
            ScoredOver.match_id == match_id,
            ScoredOver.cycle_number == cycle_number,
            ScoredOver.innings == innings,
            ScoredOver.over_number == over_number,
        )
    ).scalar_one_or_none()
    if already_scored is not None:
        return []

    # Sum ALL deliveries in the over (including wides, no-balls, byes, leg-byes).
    over_balls = list(
        db.execute(
            select(Ball).where(
                Ball.match_id == match_id,
                Ball.cycle_number == cycle_number,
                Ball.innings == innings,
                Ball.over_number == over_number,
            )
        ).scalars().all()
    )
    total_runs = sum(b.total_runs for b in over_balls)
    legal_count = sum(1 for b in over_balls if b.is_legal_delivery)
    actual_bucket = runs_to_bucket(total_runs)

    db.add(
        ScoredOver(
            match_id=match_id,
            cycle_number=cycle_number,
            innings=innings,
            over_number=over_number,
            total_runs=total_runs,
            actual_bucket=actual_bucket,
            legal_balls_in_over=legal_count,
            scored_at=now,
        )
    )

    preds = list(
        db.execute(
            select(Prediction).where(
                Prediction.match_id == match_id,
                Prediction.cycle_number == cycle_number,
                Prediction.innings == innings,
                Prediction.over_number == over_number,
                Prediction.status != PredictionStatus.SCORED.value,
            )
        ).scalars().all()
    )

    for pred in preds:
        _, pts = calculate_prediction_points(pred.bucket, total_runs)
        pred.status = PredictionStatus.SCORED.value
        pred.actual_runs = total_runs
        pred.actual_bucket = actual_bucket
        pred.points_awarded = pts
        pred.scored_at = now

    # Flush updates so get_leaderboard reflects newly scored points immediately.
    db.flush()

    events: list[dict[str, Any]] = [
        {
            "type": "prediction_scored",
            "match_id": match_id,
            "cycle_number": cycle_number,
            "innings": innings,
            "over": over_number,
            "actual_runs": total_runs,
            "actual_bucket": actual_bucket,
            "legal_balls_in_over": legal_count,
            "predictions_scored": len(preds),
            "scored_at": now.isoformat(),
        }
    ]

    if preds:
        events.append(
            {
                "type": "leaderboard_updated",
                "match_id": match_id,
                "leaderboard": get_leaderboard(db, match_id),
            }
        )

    return events


def score_completed_over(
    db: Session,
    match_id: str,
    cycle_number: int,
    innings: int,
    over_number: int,
) -> list[dict[str, Any]]:
    """Standalone transactional wrapper for scoring a completed over safely."""
    try:
        match = db.execute(
            select(Match).where(Match.id == match_id).with_for_update()
        ).scalar_one_or_none()
        if match is None:
            raise LookupError(f"Match '{match_id}' not found")
        events = score_completed_over_in_tx(
            db,
            match_id=match_id,
            cycle_number=cycle_number,
            innings=innings,
            over_number=over_number,
            now=datetime.now(timezone.utc),
        )
        db.commit()
        return events
    except IntegrityError:
        db.rollback()
        return []
    except Exception:
        db.rollback()
        raise


def get_leaderboard(db: Session, match_id: str) -> list[dict[str, Any]]:
    """Return fans ranked by total prediction points (never exposing private data)."""
    total_points_col = func.coalesce(func.sum(Prediction.points_awarded), 0).label("total_points")
    scored_count_col = func.count(Prediction.id).label("predictions_scored")
    exact_hits_col = func.coalesce(
        func.sum(case((Prediction.points_awarded == 10, 1), else_=0)),
        0,
    ).label("exact_hits")

    stmt = (
        select(
            User.id.label("user_id"),
            User.name.label("user_name"),
            total_points_col,
            scored_count_col,
            exact_hits_col,
        )
        .join(User, User.id == Prediction.user_id)
        .where(
            Prediction.match_id == match_id,
            Prediction.status == PredictionStatus.SCORED.value,
        )
        .group_by(User.id, User.name)
        .order_by(total_points_col.desc(), exact_hits_col.desc(), User.name.asc())
    )
    rows = db.execute(stmt).all()
    return [
        {
            "rank": idx,
            "user_id": str(row.user_id),
            "user_name": row.user_name,
            "total_points": int(row.total_points),
            "predictions_scored": int(row.predictions_scored),
            "exact_hits": int(row.exact_hits),
        }
        for idx, row in enumerate(rows, start=1)
    ]


def get_user_predictions(
    db: Session,
    match_id: str,
    user_id: uuid.UUID,
) -> list[dict[str, Any]]:
    stmt = (
        select(Prediction)
        .where(Prediction.match_id == match_id, Prediction.user_id == user_id)
        .order_by(Prediction.cycle_number.desc(), Prediction.innings.desc(), Prediction.over_number.desc())
    )
    rows = db.execute(stmt).scalars().all()
    return [serialize_prediction(p) for p in rows]
