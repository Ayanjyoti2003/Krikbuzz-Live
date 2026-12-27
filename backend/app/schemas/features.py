from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


# --- Ask the Match ---

class AskRequest(BaseModel):
    question: str = Field(min_length=2, max_length=500)


class AskResponse(BaseModel):
    answer: str


# --- Predictions & Leaderboard ---

AllowedBucket = Literal["0-5", "6-10", "11+"]


class PredictionCreateRequest(BaseModel):
    innings: Literal[1, 2]
    over: int = Field(ge=0, description="Zero-based over number matching Ball.over_number")
    bucket: AllowedBucket


class PredictionResponse(BaseModel):
    id: str
    match_id: str
    user_id: str
    cycle_number: int
    innings: int
    over: int
    bucket: str
    status: str
    actual_runs: int | None = None
    actual_bucket: str | None = None
    points_awarded: int | None = None
    locked_at: datetime | None = None
    scored_at: datetime | None = None
    created_at: datetime


class PredictionListResponse(BaseModel):
    predictions: list[PredictionResponse]


class LeaderboardEntry(BaseModel):
    rank: int
    user_id: str
    user_name: str
    total_points: int
    predictions_scored: int
    exact_hits: int


class LeaderboardResponse(BaseModel):
    match_id: str
    leaderboard: list[LeaderboardEntry]


# --- Fan Chat ---

class ChatCreateRequest(BaseModel):
    message: str = Field(min_length=1, max_length=500)


class ChatMessageResponse(BaseModel):
    id: str
    match_id: str
    user_id: str
    user_name: str
    message: str
    created_at: datetime


class ChatListResponse(BaseModel):
    messages: list[ChatMessageResponse]


# --- Push Notifications ---

PushPlatform = Literal["android", "ios"]


class PushTokenRegisterRequest(BaseModel):
    token: str = Field(min_length=16, max_length=255)
    platform: PushPlatform = "android"
    enabled: bool = True


class PushTokenDeleteRequest(BaseModel):
    token: str = Field(min_length=16, max_length=255)


class PushTokenPreferenceUpdateRequest(BaseModel):
    enabled: bool


class PushNotificationStatusResponse(BaseModel):
    registered: bool
    enabled: bool
    active_devices: int
