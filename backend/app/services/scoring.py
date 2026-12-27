"""Pure, deterministic cricket scoring engine.

This module intentionally has zero dependencies on SQLAlchemy, FastAPI,
WebSockets, or the demo simulator so that all scoring rules can be unit-tested
and reused independently.

Over/delivery indexing convention:
- ``over_number`` is 0-based internally (over 0 is deliveries 0.1–0.6).
- ``delivery_number`` is the 1-based legal slot in the over (1–6).
  Illegal deliveries (wides / no-balls) carry the slot number of the legal
  delivery to be re-bowled next, and do not advance ``legal_balls``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

ExtraTypeValue = Literal["wide", "no_ball", "bye", "leg_bye"]
MatchStatusValue = Literal["scheduled", "live", "innings_break", "completed"]

LEGAL_DISMISSALS_WIDE = frozenset({"stumped", "run_out", "hit_wicket"})
LEGAL_DISMISSALS_NO_BALL = frozenset({"run_out"})
LEGAL_DISMISSALS_BYE = frozenset({"run_out"})
ALL_DISMISSAL_TYPES = frozenset(
    {"bowled", "caught", "lbw", "run_out", "stumped", "hit_wicket"}
)


@dataclass(frozen=True)
class MatchState:
    status: MatchStatusValue
    batting_team: str
    bowling_team: str
    total_overs: int
    innings: int
    runs: int
    wickets: int
    legal_balls: int
    target: int | None = None
    first_innings_runs: int | None = None
    first_innings_wickets: int | None = None
    first_innings_legal_balls: int | None = None
    result: str | None = None
    striker: str | None = None
    non_striker: str | None = None


@dataclass(frozen=True)
class DeliveryInput:
    batter: str
    bowler: str
    batter_runs: int = 0
    extras: int = 0
    extra_type: ExtraTypeValue | None = None
    is_wicket: bool = False
    dismissal_type: str | None = None
    commentary: str | None = None
    non_striker: str | None = None
    dismissed_batter: str | None = None
    incoming_batter: str | None = None


@dataclass(frozen=True)
class ComputedDelivery:
    innings: int
    over_number: int
    delivery_number: int
    batter: str
    bowler: str
    batter_runs: int
    extras: int
    extra_type: ExtraTypeValue | None
    total_runs: int
    is_wicket: bool
    dismissal_type: str | None
    is_legal_delivery: bool
    commentary: str | None
    non_striker: str | None = None
    dismissed_batter: str | None = None


@dataclass(frozen=True)
class ScoringResult:
    state: MatchState
    delivery: ComputedDelivery
    over_completed: bool
    innings_completed: bool
    match_completed: bool


def format_overs(legal_balls: int) -> str:
    """Format a legal-ball count as cricket overs notation (e.g. 7 -> '1.1')."""
    if legal_balls < 0:
        raise ValueError("legal_balls cannot be negative")
    return f"{legal_balls // 6}.{legal_balls % 6}"


def calculate_run_rate(runs: int, legal_balls: int) -> float:
    """Calculate current run rate (runs per over) from actual runs and legal balls."""
    if runs < 0:
        raise ValueError("runs cannot be negative")
    if legal_balls < 0:
        raise ValueError("legal_balls cannot be negative")
    if legal_balls == 0:
        return 0.0
    return round((runs * 6) / legal_balls, 2)


def calculate_required_run_rate(
    runs: int,
    target: int | None,
    legal_balls: int,
    total_overs: int,
) -> float | None:
    """Calculate required run rate for a chase, or None when not applicable."""
    if target is None:
        return None
    remaining_runs = target - runs
    if remaining_runs <= 0:
        return 0.0
    remaining_balls = (total_overs * 6) - legal_balls
    if remaining_balls <= 0:
        return None
    return round((remaining_runs * 6) / remaining_balls, 2)


def is_legal_delivery(extra_type: ExtraTypeValue | None) -> bool:
    """Return True if the delivery counts toward the over (not wide/no-ball)."""
    return extra_type not in ("wide", "no_ball")


def completed_runs_for_strike(
    batter_runs: int,
    extras: int,
    extra_type: ExtraTypeValue | None,
) -> int:
    """Return the number of runs completed by crossing between the wickets.

    - Normal delivery: ``batter_runs`` (odd swaps ends, even stays).
    - Bye / leg-bye: ``extras`` (odd swaps ends, even stays).
    - Wide: 1-run penalty does not swap; only ``max(0, extras - 1)`` run between wickets.
    - No-ball: 1-run penalty does not swap; only ``batter_runs`` run off the bat count.
    """
    if extra_type == "wide":
        return max(0, extras - 1)
    if extra_type == "no_ball":
        return max(0, batter_runs)
    if extra_type in ("bye", "leg_bye"):
        return max(0, extras)
    return max(0, batter_runs)


def rotate_strike(
    *,
    striker: str,
    non_striker: str | None,
    batter_runs: int,
    extras: int,
    extra_type: ExtraTypeValue | None,
    is_wicket: bool,
    dismissal_type: str | None,
    dismissed_batter: str | None,
    incoming_batter: str | None,
    over_completed: bool,
    innings_completed: bool,
) -> tuple[str | None, str | None]:
    """Compute authoritative ``(next_striker, next_non_striker)`` after a delivery.

    Follows MCC Laws of Cricket:
    1. Apply crossing for odd completed runs (except non-run-out dismissals).
    2. Replace dismissed batter slot with ``incoming_batter`` (None when all out).
    3. Swap ends if the over completed.
    """
    if innings_completed:
        return None, None

    cur_striker: str | None = striker
    cur_non_striker: str | None = non_striker
    dismissal_norm = (dismissal_type or "").lower()

    crossed = (completed_runs_for_strike(batter_runs, extras, extra_type) % 2) == 1

    # Non-run-out wickets do not swap for completed runs before replacing striker.
    if crossed and (not is_wicket or dismissal_norm == "run_out"):
        cur_striker, cur_non_striker = cur_non_striker, cur_striker

    if is_wicket:
        target_out = dismissed_batter or striker
        replacement = incoming_batter.strip() if incoming_batter and incoming_batter.strip() else None
        if cur_striker == target_out:
            cur_striker = replacement
        elif cur_non_striker == target_out:
            cur_non_striker = replacement
        else:
            # Fallback if dismissed_batter matches original striker slot.
            cur_striker = replacement

    if over_completed and cur_striker is not None and cur_non_striker is not None:
        cur_striker, cur_non_striker = cur_non_striker, cur_striker

    return cur_striker, cur_non_striker


def validate_delivery(state: MatchState, delivery: DeliveryInput) -> None:
    """Validate delivery against current match state and laws of cricket."""
    if state.status != "live":
        raise ValueError(f"Cannot score delivery when match status is '{state.status}'")
    if state.innings not in (1, 2):
        raise ValueError(f"Invalid innings number: {state.innings}")
    if state.wickets >= 10:
        raise ValueError("Innings already ended: 10 wickets have fallen")
    if state.legal_balls >= state.total_overs * 6:
        raise ValueError("Innings already ended: all overs completed")
    if not delivery.batter or not delivery.batter.strip():
        raise ValueError("Batter name is required")
    if not delivery.bowler or not delivery.bowler.strip():
        raise ValueError("Bowler name is required")
    if delivery.batter_runs < 0:
        raise ValueError("batter_runs cannot be negative")
    if delivery.extras < 0:
        raise ValueError("extras cannot be negative")

    extra_type = delivery.extra_type
    if extra_type is None:
        if delivery.extras != 0:
            raise ValueError("extras must be 0 when extra_type is None")
    elif extra_type == "wide":
        if delivery.batter_runs != 0:
            raise ValueError("batter_runs must be 0 on a wide delivery")
        if delivery.extras < 1:
            raise ValueError("A wide delivery must award at least 1 extra run")
    elif extra_type == "no_ball":
        if delivery.extras < 1:
            raise ValueError("A no-ball delivery must award at least 1 extra run")
    elif extra_type in ("bye", "leg_bye"):
        if delivery.batter_runs != 0:
            raise ValueError(f"batter_runs must be 0 on a {extra_type} delivery")
        if delivery.extras < 1:
            raise ValueError(f"A {extra_type} delivery must award at least 1 extra run")
    else:
        raise ValueError(f"Unsupported extra_type: {extra_type}")

    if delivery.is_wicket:
        if not delivery.dismissal_type:
            raise ValueError("dismissal_type is required when is_wicket is True")
        dismissal = delivery.dismissal_type.lower()
        if dismissal not in ALL_DISMISSAL_TYPES:
            raise ValueError(f"Unsupported dismissal_type: {delivery.dismissal_type}")
        if extra_type == "wide" and dismissal not in LEGAL_DISMISSALS_WIDE:
            raise ValueError(f"Dismissal '{dismissal}' is not valid off a wide")
        if extra_type == "no_ball" and dismissal not in LEGAL_DISMISSALS_NO_BALL:
            raise ValueError(f"Dismissal '{dismissal}' is not valid off a no-ball")
        if extra_type in ("bye", "leg_bye") and dismissal not in LEGAL_DISMISSALS_BYE:
            raise ValueError(f"Dismissal '{dismissal}' is not valid off a {extra_type}")
    elif delivery.dismissal_type is not None:
        raise ValueError("dismissal_type must be None when is_wicket is False")


def apply_delivery(state: MatchState, delivery: DeliveryInput) -> ScoringResult:
    """Apply a single delivery to ``state`` and return a new immutable state."""
    validate_delivery(state, delivery)

    legal = is_legal_delivery(delivery.extra_type)
    total_runs = delivery.batter_runs + delivery.extras

    # Over & delivery slot before advancing legal_balls.
    over_number = state.legal_balls // 6
    delivery_number = (state.legal_balls % 6) + 1

    new_runs = state.runs + total_runs
    new_wickets = state.wickets + (1 if delivery.is_wicket else 0)
    new_legal_balls = state.legal_balls + (1 if legal else 0)

    max_legal_balls = state.total_overs * 6
    over_completed = legal and (new_legal_balls % 6 == 0)

    innings_completed = False
    match_completed = False
    new_status: MatchStatusValue = "live"
    new_target = state.target
    first_runs = state.first_innings_runs
    first_wickets = state.first_innings_wickets
    first_legal_balls = state.first_innings_legal_balls
    result_text = state.result

    if state.innings == 1:
        if new_wickets >= 10 or new_legal_balls >= max_legal_balls:
            innings_completed = True
            new_status = "innings_break"
            new_target = new_runs + 1
            first_runs = new_runs
            first_wickets = new_wickets
            first_legal_balls = new_legal_balls
    else:
        if state.target is not None and new_runs >= state.target:
            innings_completed = True
            match_completed = True
            new_status = "completed"
            wickets_left = 10 - new_wickets
            noun = "wicket" if wickets_left == 1 else "wickets"
            result_text = f"{state.batting_team} won by {wickets_left} {noun}"
        elif new_wickets >= 10 or new_legal_balls >= max_legal_balls:
            innings_completed = True
            match_completed = True
            new_status = "completed"
            if state.target is not None:
                if new_runs == state.target - 1:
                    result_text = "Match tied"
                else:
                    margin = (state.target - 1) - new_runs
                    noun = "run" if margin == 1 else "runs"
                    result_text = f"{state.bowling_team} won by {margin} {noun}"
            else:
                result_text = f"{state.batting_team} innings completed"

    computed_non_striker = (
        delivery.non_striker.strip()
        if delivery.non_striker and delivery.non_striker.strip()
        else state.non_striker
    )
    dismissal_clean = (
        delivery.dismissal_type.lower() if delivery.dismissal_type else None
    )
    if delivery.is_wicket:
        if delivery.dismissed_batter and delivery.dismissed_batter.strip():
            d_bat = delivery.dismissed_batter.strip()
            if (
                dismissal_clean != "run_out"
                and d_bat != delivery.batter.strip()
            ):
                raise ValueError(
                    f"Only 'run_out' can dismiss the non-striker (got '{dismissal_clean}')"
                )
            computed_dismissed = d_bat
        else:
            computed_dismissed = delivery.batter.strip()
    else:
        computed_dismissed = None

    next_striker: str | None = state.striker
    next_non_striker: str | None = state.non_striker
    if computed_non_striker is not None:
        next_striker, next_non_striker = rotate_strike(
            striker=delivery.batter.strip(),
            non_striker=computed_non_striker,
            batter_runs=delivery.batter_runs,
            extras=delivery.extras,
            extra_type=delivery.extra_type,
            is_wicket=delivery.is_wicket,
            dismissal_type=dismissal_clean,
            dismissed_batter=computed_dismissed,
            incoming_batter=delivery.incoming_batter,
            over_completed=over_completed,
            innings_completed=innings_completed,
        )

    computed = ComputedDelivery(
        innings=state.innings,
        over_number=over_number,
        delivery_number=delivery_number,
        batter=delivery.batter.strip(),
        bowler=delivery.bowler.strip(),
        batter_runs=delivery.batter_runs,
        extras=delivery.extras,
        extra_type=delivery.extra_type,
        total_runs=total_runs,
        is_wicket=delivery.is_wicket,
        dismissal_type=dismissal_clean,
        is_legal_delivery=legal,
        commentary=delivery.commentary,
        non_striker=computed_non_striker,
        dismissed_batter=computed_dismissed,
    )

    new_state = MatchState(
        status=new_status,
        batting_team=state.batting_team,
        bowling_team=state.bowling_team,
        total_overs=state.total_overs,
        innings=state.innings,
        runs=new_runs,
        wickets=new_wickets,
        legal_balls=new_legal_balls,
        target=new_target,
        first_innings_runs=first_runs,
        first_innings_wickets=first_wickets,
        first_innings_legal_balls=first_legal_balls,
        result=result_text,
        striker=next_striker,
        non_striker=next_non_striker,
    )

    return ScoringResult(
        state=new_state,
        delivery=computed,
        over_completed=over_completed,
        innings_completed=innings_completed,
        match_completed=match_completed,
    )
