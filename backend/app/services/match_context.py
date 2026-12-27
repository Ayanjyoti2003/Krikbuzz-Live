"""Structured, deterministic match-context builder backed solely by PostgreSQL.

This module computes all batting, bowling, innings, current-over, milestone,
and recent-ball statistics using SQLAlchemy queries and pure Python arithmetic
so the LLM never calculates or invents numbers.
"""

from __future__ import annotations

import json
from collections import defaultdict
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.match import Ball, ExtraType, Match
from app.services.scoring import (
    calculate_required_run_rate,
    calculate_run_rate,
    format_overs,
)

MAX_COMPACT_RECENT_BALLS = 6
MAX_COMPACT_PLAYERS = 5
MAX_COMPACT_LEADERBOARD = 5
MAX_COMPACT_CONTEXT_CHARS = 4800

_UNAVAILABLE_TOPICS = [
    "career statistics",
    "weather",
    "venue/stadium name",
    "player injuries or biographies",
    "future outcomes",
    "general knowledge unrelated to this match",
]


def _compute_stats(balls: list[Ball]) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    batting_stats: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"runs": 0, "balls_faced": 0, "fours": 0, "sixes": 0, "dismissed": False}
    )
    bowling_stats: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"runs_conceded": 0, "legal_balls": 0, "wickets": 0}
    )
    innings_totals: dict[int, dict[str, Any]] = {}

    for b in balls:
        inn = innings_totals.setdefault(
            b.innings,
            {"innings": b.innings, "runs": 0, "wickets": 0, "legal_balls": 0, "extras": 0},
        )
        inn["runs"] += b.total_runs
        inn["extras"] += b.extras
        if b.is_wicket:
            inn["wickets"] += 1
        if b.is_legal_delivery:
            inn["legal_balls"] += 1

        bat = batting_stats[b.batter]
        bat["runs"] += b.batter_runs
        if b.extra_type != ExtraType.WIDE:
            bat["balls_faced"] += 1
        if b.batter_runs == 4:
            bat["fours"] += 1
        elif b.batter_runs == 6:
            bat["sixes"] += 1
        if b.is_wicket:
            bat["dismissed"] = True

        bowl = bowling_stats[b.bowler]
        if b.extra_type not in (ExtraType.BYE, ExtraType.LEG_BYE):
            bowl["runs_conceded"] += b.total_runs
        if b.is_legal_delivery:
            bowl["legal_balls"] += 1
        if b.is_wicket and (b.dismissal_type or "").lower() != "run_out":
            bowl["wickets"] += 1

    batters_list = []
    for name, s in batting_stats.items():
        sr = round((s["runs"] * 100) / s["balls_faced"], 2) if s["balls_faced"] > 0 else 0.0
        batters_list.append({"name": name, **s, "strike_rate": sr})
    batters_list.sort(key=lambda x: (-x["runs"], x["balls_faced"], x["name"]))

    bowlers_list = []
    for name, s in bowling_stats.items():
        econ = calculate_run_rate(s["runs_conceded"], s["legal_balls"])
        bowlers_list.append(
            {
                "name": name,
                "overs": format_overs(s["legal_balls"]),
                **s,
                "economy": econ,
            }
        )
    bowlers_list.sort(key=lambda x: (-x["wickets"], x["runs_conceded"], x["name"]))

    innings_summary = [
        {**data, "overs": format_overs(data["legal_balls"])}
        for _, data in sorted(innings_totals.items())
    ]
    return batters_list, bowlers_list, innings_summary


def _format_recent_ball(b: Ball) -> dict[str, Any]:
    return {
        "seq": b.seq,
        "innings": b.innings,
        "over": f"{b.over_number}.{b.delivery_number}",
        "batter": b.batter,
        "bowler": b.bowler,
        "batter_runs": b.batter_runs,
        "extras": b.extras,
        "extra_type": b.extra_type.value if b.extra_type else None,
        "total_runs": b.total_runs,
        "is_wicket": b.is_wicket,
        "dismissal_type": b.dismissal_type,
    }


def _build_current_over_summary(match: Match, balls: list[Ball]) -> dict[str, Any] | None:
    innings_balls = [b for b in balls if b.innings == match.innings]
    if not innings_balls:
        return None
    active_over = match.legal_balls // 6
    over_balls = [b for b in innings_balls if b.over_number == active_over]
    if not over_balls and active_over > 0:
        active_over -= 1
        over_balls = [b for b in innings_balls if b.over_number == active_over]
    if not over_balls:
        return None

    outcomes: list[str] = []
    for b in over_balls:
        if b.is_wicket:
            outcomes.append("W")
        elif b.extra_type == ExtraType.WIDE:
            outcomes.append(f"{b.extras}wd")
        elif b.extra_type == ExtraType.NO_BALL:
            outcomes.append(f"nb+{b.batter_runs}" if b.batter_runs > 0 else "nb")
        elif b.extra_type == ExtraType.BYE:
            outcomes.append(f"{b.extras}b")
        elif b.extra_type == ExtraType.LEG_BYE:
            outcomes.append(f"{b.extras}lb")
        else:
            outcomes.append(str(b.batter_runs))

    return {
        "over_number": active_over,
        "over_display_number": active_over + 1,
        "runs": sum(b.total_runs for b in over_balls),
        "wickets": sum(1 for b in over_balls if b.is_wicket),
        "legal_balls": sum(1 for b in over_balls if b.is_legal_delivery),
        "outcomes": outcomes,
    }


def _wants_batting(q: str) -> bool:
    return any(
        k in q
        for k in (
            "bat", "scorer", "highest", "leading run", "most runs",
            "top run", "strike", "six", "four", "boundary", "player",
        )
    )


def _wants_bowling(q: str) -> bool:
    return any(
        k in q
        for k in (
            "bowl", "wicket", "economy", "dismiss", "hat-trick",
            "top bowler", "leading wicket", "most wickets", "player",
        )
    )


def _wants_leaderboard(q: str) -> bool:
    return any(k in q for k in ("leaderboard", "prediction", "rank", "points", "standings"))


def build_match_context(db: Session, match_id: str) -> dict[str, Any] | None:
    """Return full verified match state and derived statistics for ``match_id``."""
    match = db.get(Match, match_id)
    if match is None:
        return None

    stmt = (
        select(Ball)
        .where(Ball.match_id == match_id, Ball.cycle_number == match.cycle_number)
        .order_by(Ball.seq.asc())
    )
    balls = list(db.execute(stmt).scalars().all())
    batters_list, bowlers_list, innings_summary = _compute_stats(balls)

    top_scorer = batters_list[0] if batters_list and batters_list[0]["runs"] > 0 else None
    top_bowler = bowlers_list[0] if bowlers_list and bowlers_list[0]["wickets"] > 0 else None
    recent_deliveries = [_format_recent_ball(b) for b in balls[-MAX_COMPACT_RECENT_BALLS:]]

    return {
        "match_id": match.id,
        "status": match.status.value,
        "team_a": match.team_a,
        "team_b": match.team_b,
        "total_overs": match.total_overs,
        "cycle_number": match.cycle_number,
        "current_innings": match.innings,
        "batting_team": match.batting_team,
        "bowling_team": match.bowling_team,
        "score": f"{match.runs}/{match.wickets}",
        "runs": match.runs,
        "wickets": match.wickets,
        "legal_balls": match.legal_balls,
        "overs": format_overs(match.legal_balls),
        "run_rate": calculate_run_rate(match.runs, match.legal_balls),
        "target": match.target,
        "required_run_rate": calculate_required_run_rate(
            match.runs, match.target, match.legal_balls, match.total_overs
        ),
        "result": match.result,
        "total_deliveries_recorded": len(balls),
        "innings_summary": innings_summary,
        "top_scorer": top_scorer,
        "leading_wicket_taker": top_bowler,
        "batting_stats": batters_list,
        "bowling_stats": bowlers_list,
        "recent_deliveries": recent_deliveries,
        "unavailable_information": list(_UNAVAILABLE_TOPICS),
    }


def build_compact_ask_context(
    db: Session,
    match_id: str,
    question: str,
    *,
    max_recent_balls: int = MAX_COMPACT_RECENT_BALLS,
    max_players: int = MAX_COMPACT_PLAYERS,
    max_leaderboard: int = MAX_COMPACT_LEADERBOARD,
) -> dict[str, Any] | None:
    """Build a bounded, deterministic, question-relevant context for Ask Match.

    Distinguishes unavailable statistics from zero values (``None`` when absent)
    and never fabricates stats from incomplete or inconsistent match rows.
    """
    match = db.get(Match, match_id)
    if match is None:
        return None

    stmt = (
        select(Ball)
        .where(Ball.match_id == match_id, Ball.cycle_number == match.cycle_number)
        .order_by(Ball.seq.asc())
    )
    balls = list(db.execute(stmt).scalars().all())
    q = (question or "").strip().lower()

    # Validate basic record consistency defensively.
    integrity_issue: str | None = None
    if match.runs < 0 or match.wickets < 0 or match.legal_balls < 0 or match.total_overs <= 0:
        integrity_issue = "Match counters are inconsistent; affected statistics are unavailable."
    elif match.runs > 0 and len(balls) == 0:
        integrity_issue = "Delivery records are missing for the current score; player stats are unavailable."

    safe_recent_limit = max(1, min(max_recent_balls, 12))
    runs_valid = match.runs >= 0 and match.legal_balls >= 0 and match.total_overs > 0

    chase: dict[str, Any] | None = None
    if runs_valid and match.innings == 2 and match.target is not None:
        chase = {
            "target": match.target,
            "runs_needed": max(0, match.target - match.runs),
            "balls_remaining": max(0, match.total_overs * 6 - match.legal_balls),
            "required_run_rate": calculate_required_run_rate(
                match.runs, match.target, match.legal_balls, match.total_overs
            ),
        }

    milestones_reached = [m for m in (50, 100, 150, 200, 250) if runs_valid and match.runs >= m]

    context: dict[str, Any] = {
        "match_id": match.id,
        "status": match.status.value,
        "team_a": match.team_a,
        "team_b": match.team_b,
        "total_overs": match.total_overs,
        "cycle_number": match.cycle_number,
        "current_innings": match.innings,
        "batting_team": match.batting_team,
        "bowling_team": match.bowling_team,
        "score": f"{match.runs}/{match.wickets}" if runs_valid and match.wickets >= 0 else None,
        "runs": match.runs if runs_valid else None,
        "wickets": match.wickets if match.wickets >= 0 else None,
        "legal_balls": match.legal_balls if runs_valid else None,
        "overs": format_overs(match.legal_balls) if runs_valid else None,
        "run_rate": calculate_run_rate(match.runs, match.legal_balls) if runs_valid and match.legal_balls > 0 else None,
        "target": match.target,
        "required_run_rate": chase["required_run_rate"] if chase else None,
        "chase": chase,
        "result": match.result,
        "total_deliveries_recorded": len(balls),
        "team_milestones_reached": milestones_reached,
        "current_over": _build_current_over_summary(match, balls) if balls and runs_valid else None,
        "recent_deliveries": [_format_recent_ball(b) for b in balls[-safe_recent_limit:]] if balls else [],
        "unavailable_information": list(_UNAVAILABLE_TOPICS),
    }

    if integrity_issue is not None:
        context["data_integrity_warning"] = integrity_issue
        context["top_scorer"] = None
        context["leading_wicket_taker"] = None
        return context

    batters_list, bowlers_list, innings_summary = _compute_stats(balls)
    top_scorer = batters_list[0] if batters_list and batters_list[0]["runs"] > 0 else None
    top_bowler = bowlers_list[0] if bowlers_list and bowlers_list[0]["wickets"] > 0 else None

    context["innings_summary"] = innings_summary
    context["top_scorer"] = top_scorer
    context["leading_wicket_taker"] = top_bowler

    # Attach compact top-N player slices ONLY when question asks for them.
    if _wants_batting(q) and batters_list:
        context["batting_stats"] = batters_list[: max(1, max_players)]
    if _wants_bowling(q) and bowlers_list:
        context["bowling_stats"] = bowlers_list[: max(1, max_players)]

    if _wants_leaderboard(q):
        from app.services.predictions import get_leaderboard

        lb = get_leaderboard(db, match_id=match_id)[: max(1, max_leaderboard)]
        context["leaderboard_top"] = [
            {
                "rank": entry["rank"],
                "user_name": entry["user_name"],
                "total_points": entry["total_points"],
                "exact_hits": entry["exact_hits"],
            }
            for entry in lb
        ]

    # Hard context-size cap: trim optional slices deterministically if oversized.
    serialized = json.dumps(context, sort_keys=True)
    if len(serialized) > MAX_COMPACT_CONTEXT_CHARS:
        context.pop("batting_stats", None)
        context.pop("bowling_stats", None)
        context["recent_deliveries"] = context["recent_deliveries"][-3:]
    return context
