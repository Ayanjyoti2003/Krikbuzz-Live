from datetime import datetime

from pydantic import BaseModel


class MatchResponse(BaseModel):
    id: str
    status: str
    team_a: str
    team_b: str
    total_overs: int
    batting_team: str
    bowling_team: str
    innings: int
    runs: int
    wickets: int
    legal_balls: int
    overs: str
    run_rate: float
    target: int | None = None
    required_run_rate: float | None = None
    first_innings_runs: int | None = None
    first_innings_wickets: int | None = None
    first_innings_legal_balls: int | None = None
    first_innings_overs: str | None = None
    result: str | None = None
    striker: str | None = None
    non_striker: str | None = None
    last_seq: int
    cycle_number: int
    created_at: datetime
    updated_at: datetime


class BallResponse(BaseModel):
    id: str
    match_id: str
    seq: int
    cycle_number: int
    innings: int
    over_number: int
    delivery_number: int
    over_display: str
    batter: str
    non_striker: str | None = None
    bowler: str
    batter_runs: int
    extras: int
    extra_type: str | None = None
    total_runs: int
    is_wicket: bool
    dismissal_type: str | None = None
    dismissed_batter: str | None = None
    is_legal_delivery: bool
    commentary: str | None = None
    commentary_source: str | None = None
    ai_commentary: str | None = None
    created_at: datetime


class BallsListResponse(BaseModel):
    balls: list[BallResponse]


class ExtrasBreakdownResponse(BaseModel):
    wides: int
    no_balls: int
    byes: int
    leg_byes: int
    total: int


class BatterScorecardRowResponse(BaseModel):
    name: str
    runs: int
    balls_faced: int
    fours: int
    sixes: int
    strike_rate: float | None = None
    is_out: bool
    dismissal_type: str | None = None
    dismissal: str


class CreaseBatterResponse(BatterScorecardRowResponse):
    is_striker: bool


class BowlerScorecardRowResponse(BaseModel):
    name: str
    overs: str
    legal_balls: int
    maidens: int
    runs_conceded: int
    wickets: int
    economy: float | None = None


class FallOfWicketResponse(BaseModel):
    wicket_number: int
    score: int
    overs: str
    batter: str
    dismissal_type: str | None = None
    dismissal: str
    bowler: str
    seq: int


class PartnershipResponse(BaseModel):
    wicket_number: int
    runs: int
    balls: int
    batter_1: str | None = None
    batter_2: str | None = None
    batter_1_runs: int | None = None
    batter_2_runs: int | None = None
    is_current: bool


class InningsScorecardResponse(BaseModel):
    innings: int
    batting_team: str
    bowling_team: str
    runs: int
    wickets: int
    legal_balls: int
    overs: str
    run_rate: float
    target: int | None = None
    runs_remaining: int | None = None
    balls_remaining: int | None = None
    required_run_rate: float | None = None
    extras: ExtrasBreakdownResponse
    batting: list[BatterScorecardRowResponse]
    bowling: list[BowlerScorecardRowResponse]
    fall_of_wickets: list[FallOfWicketResponse]
    partnerships: list[PartnershipResponse]
    is_completed: bool


class CurrentCreaseResponse(BaseModel):
    strike_is_authoritative: bool
    striker: CreaseBatterResponse | None = None
    non_striker: CreaseBatterResponse | None = None
    bowler: BowlerScorecardRowResponse | None = None


class KeyMomentResponse(BaseModel):
    id: str
    kind: str
    title: str
    description: str
    innings: int
    over_display: str
    seq: int
    score: str
    has_ai_commentary: bool


class MatchScorecardResponse(BaseModel):
    match_id: str
    cycle_number: int
    status: str
    innings: int
    last_seq: int
    current_crease: CurrentCreaseResponse
    innings_scorecards: list[InningsScorecardResponse]
    key_moments: list[KeyMomentResponse]
    unsupported_fields: list[str]


class InningsSummaryResponse(BaseModel):
    match_id: str
    cycle_number: int
    innings: int
    status: str
    overview: str | None = None
    highlights: list[str] = []
    provider: str | None = None
    model: str | None = None
    updated_at: str | None = None
