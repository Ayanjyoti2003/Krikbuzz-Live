"""Authenticated endpoints for Expo push token registration and preferences."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.security import get_current_user
from app.database import get_db
from app.models.user import User
from app.schemas.features import (
    PushNotificationStatusResponse,
    PushTokenDeleteRequest,
    PushTokenPreferenceUpdateRequest,
    PushTokenRegisterRequest,
)
from app.services.notifications import (
    get_user_push_status,
    is_valid_expo_push_token,
    register_push_token,
    remove_push_token,
    update_user_push_preference,
)

router = APIRouter(
    prefix="/api/notifications",
    tags=["Notifications"],
)


@router.post("/tokens", response_model=PushNotificationStatusResponse)
def upsert_push_token(
    payload: PushTokenRegisterRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PushNotificationStatusResponse:
    if not is_valid_expo_push_token(payload.token):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Invalid Expo push token format.",
        )

    register_push_token(
        db,
        user_id=user.id,
        token=payload.token,
        platform=payload.platform,
        enabled=payload.enabled,
    )
    status_data = get_user_push_status(db, user_id=user.id)
    return PushNotificationStatusResponse(**status_data)


@router.delete("/tokens", response_model=PushNotificationStatusResponse)
def delete_push_token(
    payload: PushTokenDeleteRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PushNotificationStatusResponse:
    if not is_valid_expo_push_token(payload.token):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Invalid Expo push token format.",
        )

    outcome = remove_push_token(db, user_id=user.id, token=payload.token)
    if outcome == "forbidden":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to remove this push token.",
        )

    status_data = get_user_push_status(db, user_id=user.id)
    return PushNotificationStatusResponse(**status_data)


@router.patch("/preferences", response_model=PushNotificationStatusResponse)
def patch_push_preferences(
    payload: PushTokenPreferenceUpdateRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PushNotificationStatusResponse:
    update_user_push_preference(db, user_id=user.id, enabled=payload.enabled)
    status_data = get_user_push_status(db, user_id=user.id)
    return PushNotificationStatusResponse(**status_data)


@router.get("/status", response_model=PushNotificationStatusResponse)
def read_push_status(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PushNotificationStatusResponse:
    status_data = get_user_push_status(db, user_id=user.id)
    return PushNotificationStatusResponse(**status_data)
