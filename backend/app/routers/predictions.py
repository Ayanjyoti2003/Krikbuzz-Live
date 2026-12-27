from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.security import get_current_user
from app.database import get_db
from app.models.user import User
from app.schemas.features import (
    LeaderboardResponse,
    PredictionCreateRequest,
    PredictionListResponse,
    PredictionResponse,
)
from app.services.match_service import get_match
from app.services.predictions import (
    DuplicatePredictionError,
    PredictionClosedError,
    PredictionError,
    create_prediction,
    get_leaderboard,
    get_user_predictions,
)

router = APIRouter(
    prefix="/api/matches",
    tags=["Predictions & Leaderboard"],
)


@router.post("/{match_id}/predictions", response_model=PredictionResponse)
def submit_prediction(
    match_id: str,
    data: PredictionCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        return create_prediction(
            db,
            match_id=match_id,
            user_id=current_user.id,
            innings=data.innings,
            over_number=data.over,
            bucket=data.bucket,
        )
    except LookupError:
        raise HTTPException(status_code=404, detail="Match not found")
    except (DuplicatePredictionError, PredictionClosedError) as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except PredictionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/{match_id}/predictions", response_model=PredictionListResponse)
def list_my_predictions(
    match_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if get_match(db, match_id) is None:
        raise HTTPException(status_code=404, detail="Match not found")
    preds = get_user_predictions(db, match_id=match_id, user_id=current_user.id)
    return {"predictions": preds}


@router.get("/{match_id}/leaderboard", response_model=LeaderboardResponse)
def match_leaderboard(
    match_id: str,
    db: Session = Depends(get_db),
):
    if get_match(db, match_id) is None:
        raise HTTPException(status_code=404, detail="Match not found")
    return {
        "match_id": match_id,
        "leaderboard": get_leaderboard(db, match_id=match_id),
    }
