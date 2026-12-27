from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.schemas.match import (
    BallsListResponse,
    InningsSummaryResponse,
    MatchResponse,
    MatchScorecardResponse,
)
from app.services.innings_summary import get_innings_summary
from app.services.match_service import (
    get_balls_since,
    get_match,
    list_matches,
)
from app.services.scorecard import build_match_scorecard

router = APIRouter(
    prefix="/api/matches",
    tags=["Matches"],
)


@router.get("", response_model=list[MatchResponse])
def get_matches(db: Session = Depends(get_db)):
    return list_matches(db)


@router.get("/{match_id}", response_model=MatchResponse)
def get_match_detail(match_id: str, db: Session = Depends(get_db)):
    match = get_match(db, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Match not found")
    return match


@router.get("/{match_id}/balls", response_model=BallsListResponse)
def get_match_balls(
    match_id: str,
    since: int = Query(default=0, ge=0, description="Return deliveries with seq > since"),
    db: Session = Depends(get_db),
):
    match = get_match(db, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Match not found")
    balls = get_balls_since(db, match_id=match_id, since=since)
    return {"balls": balls}


@router.get("/{match_id}/scorecard", response_model=MatchScorecardResponse)
def get_match_scorecard(match_id: str, db: Session = Depends(get_db)):
    match = get_match(db, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Match not found")
    # Scope strictly to match's cycle_number and last_seq so concurrent writes
    # between the two SELECTs can never produce a scorecard ahead of match state.
    balls = get_balls_since(
        db,
        match_id=match_id,
        since=0,
        cycle_number=match["cycle_number"],
        max_seq=match["last_seq"],
    )
    return build_match_scorecard(match, balls)


@router.get("/{match_id}/innings-summary", response_model=InningsSummaryResponse)
def get_match_innings_summary(
    match_id: str,
    innings: int = Query(default=1, ge=1, le=2, description="Innings number (1 or 2)"),
    cycle: int | None = Query(default=None, ge=1, description="Optional match cycle number"),
    db: Session = Depends(get_db),
):
    match = get_match(db, match_id)
    if match is None:
        raise HTTPException(status_code=404, detail="Match not found")

    target_cycle = cycle if cycle is not None else int(match["cycle_number"])
    existing = get_innings_summary(db, match_id, target_cycle, innings)
    if existing is not None:
        return existing

    # Never fabricate a summary or trigger AI from a read-only GET request.
    innings_completed = (
        target_cycle < int(match["cycle_number"])
        or (
            target_cycle == int(match["cycle_number"])
            and (
                innings < int(match["innings"])
                or (
                    innings == int(match["innings"])
                    and match["status"] in ("innings_break", "completed")
                )
            )
        )
    )
    return {
        "match_id": match_id,
        "cycle_number": target_cycle,
        "innings": innings,
        "status": "unavailable" if innings_completed else "pending",
        "overview": None,
        "highlights": [],
        "provider": None,
        "model": None,
        "updated_at": None,
    }
