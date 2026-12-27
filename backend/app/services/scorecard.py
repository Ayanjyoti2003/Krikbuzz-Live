"""Authoritative deterministic innings scorecard and key-moments builder.

Pure calculation over persisted ``Match``, ``Ball``, and ``BallCommentary``
records. Never invents player statistics, fielder names, or missing
non-striker data for legacy records, and never calls any AI provider.
"""

from __future__ import annotations

from typing import Any

from app.services.scoring import (
    calculate_required_run_rate,
    calculate_run_rate,
    format_overs,
)


def format_dismissal_label(
    dismissal_type: str | None,
    bowler: str,
) -> str:
    """Format dismissal text strictly from persisted dismissal_type and bowler."""
    kind = (dismissal_type or "").lower()
    if kind == "bowled":
        return f"b {bowler}"
    if kind == "lbw":
        return f"lbw b {bowler}"
    if kind == "caught":
        return f"caught (b {bowler})"
    if kind == "stumped":
        return f"stumped (b {bowler})"
    if kind == "hit_wicket":
        return f"hit wicket (b {bowler})"
    if kind == "run_out":
        return "run out"
    return "out"


def _build_extras_breakdown(balls: list[dict[str, Any]]) -> dict[str, int]:
    wides = 0
    no_balls = 0
    byes = 0
    leg_byes = 0
    total = 0
    for b in balls:
        ext = int(b.get("extras") or 0)
        ext_type = b.get("extra_type")
        total += ext
        if ext_type == "wide":
            wides += ext
        elif ext_type == "no_ball":
            no_balls += ext
        elif ext_type == "bye":
            byes += ext
        elif ext_type == "leg_bye":
            leg_byes += ext
    return {
        "wides": wides,
        "no_balls": no_balls,
        "byes": byes,
        "leg_byes": leg_byes,
        "total": total,
    }


def _compute_maidens(balls: list[dict[str, Any]]) -> dict[str, int]:
    """Count completed 6-legal-ball overs with 0 bowler-charged runs per bowler."""
    overs: dict[int, dict[str, Any]] = {}
    for b in balls:
        ov = int(b["over_number"])
        entry = overs.setdefault(
            ov,
            {"legal_balls": 0, "bowler_runs": 0, "bowlers": set()},
        )
        entry["bowlers"].add(b["bowler"])
        if b["is_legal_delivery"]:
            entry["legal_balls"] += 1
        if b.get("extra_type") not in ("bye", "leg_bye"):
            entry["bowler_runs"] += int(b["total_runs"])

    maidens: dict[str, int] = {}
    for entry in overs.values():
        if (
            entry["legal_balls"] == 6
            and entry["bowler_runs"] == 0
            and len(entry["bowlers"]) == 1
        ):
            bowler_name = next(iter(entry["bowlers"]))
            maidens[bowler_name] = maidens.get(bowler_name, 0) + 1
    return maidens


def _build_batting_and_fow(
    balls: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[str]]:
    order: list[str] = []
    stats: dict[str, dict[str, Any]] = {}
    fow: list[dict[str, Any]] = []

    def ensure_batter(name: str) -> dict[str, Any]:
        if name not in stats:
            order.append(name)
            stats[name] = {
                "name": name,
                "runs": 0,
                "balls_faced": 0,
                "fours": 0,
                "sixes": 0,
                "is_out": False,
                "dismissal": None,
                "dismissal_type": None,
            }
        return stats[name]

    running_runs = 0
    running_wickets = 0
    running_legal = 0

    for b in balls:
        striker = b["batter"]
        non_striker = b.get("non_striker")
        bat = ensure_batter(striker)
        if non_striker:
            ensure_batter(non_striker)

        ext_type = b.get("extra_type")
        batter_runs = int(b["batter_runs"])
        bat["runs"] += batter_runs
        # Wides do NOT count as a ball faced; no-balls DO count as a ball faced.
        if ext_type != "wide":
            bat["balls_faced"] += 1
        if batter_runs == 4:
            bat["fours"] += 1
        elif batter_runs == 6:
            bat["sixes"] += 1

        running_runs += int(b["total_runs"])
        if b["is_legal_delivery"]:
            running_legal += 1

        if b["is_wicket"]:
            running_wickets += 1
            out_name = b.get("dismissed_batter") or striker
            out_bat = ensure_batter(out_name)
            d_type = b.get("dismissal_type")
            out_bat["is_out"] = True
            out_bat["dismissal_type"] = d_type
            out_bat["dismissal"] = format_dismissal_label(d_type, b["bowler"])
            fow.append(
                {
                    "wicket_number": running_wickets,
                    "score": running_runs,
                    "overs": format_overs(running_legal),
                    "batter": out_name,
                    "dismissal_type": d_type,
                    "dismissal": out_bat["dismissal"],
                    "bowler": b["bowler"],
                    "seq": int(b["seq"]),
                }
            )

    batting_rows: list[dict[str, Any]] = []
    for name in order:
        s = stats[name]
        sr = (
            round((s["runs"] * 100) / s["balls_faced"], 2)
            if s["balls_faced"] > 0
            else None
        )
        batting_rows.append(
            {
                "name": s["name"],
                "runs": s["runs"],
                "balls_faced": s["balls_faced"],
                "fours": s["fours"],
                "sixes": s["sixes"],
                "strike_rate": sr,
                "is_out": s["is_out"],
                "dismissal_type": s["dismissal_type"],
                "dismissal": s["dismissal"] if s["is_out"] else "not out",
            }
        )
    return batting_rows, fow, order


def _build_bowling(balls: list[dict[str, Any]]) -> list[dict[str, Any]]:
    order: list[str] = []
    stats: dict[str, dict[str, Any]] = {}
    maidens_map = _compute_maidens(balls)

    for b in balls:
        name = b["bowler"]
        if name not in stats:
            order.append(name)
            stats[name] = {
                "name": name,
                "legal_balls": 0,
                "runs_conceded": 0,
                "wickets": 0,
            }
        s = stats[name]
        if b["is_legal_delivery"]:
            s["legal_balls"] += 1
        # Byes and leg-byes are NOT charged against the bowler.
        if b.get("extra_type") not in ("bye", "leg_bye"):
            s["runs_conceded"] += int(b["total_runs"])
        if b["is_wicket"] and (b.get("dismissal_type") or "").lower() != "run_out":
            s["wickets"] += 1

    rows: list[dict[str, Any]] = []
    for name in order:
        s = stats[name]
        econ = (
            calculate_run_rate(s["runs_conceded"], s["legal_balls"])
            if s["legal_balls"] > 0
            else None
        )
        rows.append(
            {
                "name": s["name"],
                "overs": format_overs(s["legal_balls"]),
                "legal_balls": s["legal_balls"],
                "maidens": maidens_map.get(name, 0),
                "runs_conceded": s["runs_conceded"],
                "wickets": s["wickets"],
                "economy": econ,
            }
        )
    return rows


def _build_partnerships(
    balls: list[dict[str, Any]],
    *,
    innings_ended: bool,
) -> list[dict[str, Any]]:
    if not balls:
        return []

    partnerships: list[dict[str, Any]] = []
    wicket_idx = 1
    runs = 0
    legal_balls = 0
    pair_order: list[str] = []
    pair_runs: dict[str, int] = {}
    has_non_striker_data = False

    def flush(is_current: bool) -> None:
        if runs == 0 and legal_balls == 0 and not pair_order:
            return
        b1 = pair_order[0] if len(pair_order) >= 1 else None
        b2 = pair_order[1] if len(pair_order) >= 2 else None
        partnerships.append(
            {
                "wicket_number": wicket_idx,
                "runs": runs,
                "balls": legal_balls,
                "batter_1": b1 if has_non_striker_data or b1 else None,
                "batter_2": b2 if has_non_striker_data else None,
                "batter_1_runs": pair_runs.get(b1, 0) if b1 else None,
                "batter_2_runs": pair_runs.get(b2, 0) if (has_non_striker_data and b2) else None,
                "is_current": is_current,
            }
        )

    for b in balls:
        striker = b["batter"]
        non_striker = b.get("non_striker")
        if non_striker:
            has_non_striker_data = True
        if striker not in pair_runs:
            pair_order.append(striker)
            pair_runs[striker] = 0
        if non_striker and non_striker not in pair_runs:
            pair_order.append(non_striker)
            pair_runs[non_striker] = 0

        runs += int(b["total_runs"])
        pair_runs[striker] += int(b["batter_runs"])
        if b["is_legal_delivery"]:
            legal_balls += 1

        if b["is_wicket"]:
            flush(is_current=False)
            wicket_idx += 1
            runs = 0
            legal_balls = 0
            pair_order = []
            pair_runs = {}
            has_non_striker_data = False

    if runs > 0 or legal_balls > 0 or pair_order:
        flush(is_current=not innings_ended)

    return partnerships


def _moment_description(
    kind: str,
    b: dict[str, Any],
    score_after: int,
    wickets_after: int,
    overs_after: str,
) -> str:
    # Prefer stored AI commentary when available; never trigger new AI requests.
    stored_ai = b.get("ai_commentary")
    if stored_ai:
        return str(stored_ai)
    if kind == "wicket":
        out_name = b.get("dismissed_batter") or b["batter"]
        return (
            f"WICKET! {out_name} {format_dismissal_label(b.get('dismissal_type'), b['bowler'])} "
            f"({score_after}/{wickets_after})."
        )
    if kind == "six":
        return f"SIX by {b['batter']} off {b['bowler']} ({score_after}/{wickets_after})."
    if kind == "four":
        return f"FOUR by {b['batter']} off {b['bowler']} ({score_after}/{wickets_after})."
    if kind == "team_milestone":
        milestone = (score_after // 50) * 50
        return f"Team {milestone} reached ({score_after}/{wickets_after} in {overs_after} ov)."
    if kind == "end_of_over":
        return f"End of over {int(b['over_number']) + 1}: {score_after}/{wickets_after}."
    return f"{b['over_display']}: {b['bowler']} to {b['batter']}."


def build_key_moments(
    match: dict[str, Any],
    cycle_balls_asc: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Build deduplicated, chronological key moments strictly from stored balls."""
    moments: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    def push(
        *,
        moment_id: str,
        kind: str,
        title: str,
        description: str,
        innings: int,
        over_display: str,
        seq: int,
        score: str,
        has_ai_commentary: bool,
    ) -> None:
        if moment_id in seen_ids:
            return
        seen_ids.add(moment_id)
        moments.append(
            {
                "id": moment_id,
                "kind": kind,
                "title": title,
                "description": description,
                "innings": innings,
                "over_display": over_display,
                "seq": seq,
                "score": score,
                "has_ai_commentary": has_ai_commentary,
            }
        )

    for innings_num in (1, 2):
        innings_balls = [b for b in cycle_balls_asc if int(b["innings"]) == innings_num]
        if not innings_balls:
            continue

        running_runs = 0
        running_wickets = 0
        running_legal = 0

        for b in innings_balls:
            prev_runs = running_runs
            running_runs += int(b["total_runs"])
            if b["is_wicket"]:
                running_wickets += 1
            if b["is_legal_delivery"]:
                running_legal += 1

            overs_str = format_overs(running_legal)
            score_str = f"{running_runs}/{running_wickets}"
            seq = int(b["seq"])
            base_id = f"{match['id']}:{match['cycle_number']}:{seq}"
            has_ai = bool(b.get("ai_commentary"))

            if b["is_wicket"]:
                push(
                    moment_id=f"{base_id}:wicket",
                    kind="wicket",
                    title="Wicket",
                    description=_moment_description("wicket", b, running_runs, running_wickets, overs_str),
                    innings=innings_num,
                    over_display=b["over_display"],
                    seq=seq,
                    score=score_str,
                    has_ai_commentary=has_ai,
                )
            elif int(b["batter_runs"]) == 6:
                push(
                    moment_id=f"{base_id}:six",
                    kind="six",
                    title="Six",
                    description=_moment_description("six", b, running_runs, running_wickets, overs_str),
                    innings=innings_num,
                    over_display=b["over_display"],
                    seq=seq,
                    score=score_str,
                    has_ai_commentary=has_ai,
                )
            elif int(b["batter_runs"]) == 4:
                push(
                    moment_id=f"{base_id}:four",
                    kind="four",
                    title="Four",
                    description=_moment_description("four", b, running_runs, running_wickets, overs_str),
                    innings=innings_num,
                    over_display=b["over_display"],
                    seq=seq,
                    score=score_str,
                    has_ai_commentary=has_ai,
                )

            if running_runs >= 50 and (prev_runs // 50) < (running_runs // 50):
                milestone = (running_runs // 50) * 50
                push(
                    moment_id=f"{base_id}:milestone:{milestone}",
                    kind="team_milestone",
                    title=f"Team {milestone}",
                    description=f"Team {milestone} reached ({score_str} in {overs_str} ov).",
                    innings=innings_num,
                    over_display=b["over_display"],
                    seq=seq,
                    score=score_str,
                    has_ai_commentary=False,
                )

            if b["is_legal_delivery"] and running_legal > 0 and running_legal % 6 == 0:
                over_num = int(b["over_number"]) + 1
                push(
                    moment_id=f"{base_id}:end_of_over:{over_num}",
                    kind="end_of_over",
                    title=f"End of Over {over_num}",
                    description=f"Over {over_num} completed: {score_str}.",
                    innings=innings_num,
                    over_display=b["over_display"],
                    seq=seq,
                    score=score_str,
                    has_ai_commentary=False,
                )

        last_ball = innings_balls[-1]
        if innings_num == 1 and (
            match["innings"] == 2
            or match["status"] in ("innings_break", "completed")
        ):
            push(
                moment_id=f"{match['id']}:{match['cycle_number']}:{last_ball['seq']}:innings_complete",
                kind="innings_completed",
                title="Innings Complete",
                description=f"1st innings ended at {running_runs}/{running_wickets} ({format_overs(running_legal)} ov).",
                innings=1,
                over_display=last_ball["over_display"],
                seq=int(last_ball["seq"]),
                score=f"{running_runs}/{running_wickets}",
                has_ai_commentary=False,
            )
        elif innings_num == 2 and match["status"] == "completed":
            push(
                moment_id=f"{match['id']}:{match['cycle_number']}:{last_ball['seq']}:match_complete",
                kind="match_completed",
                title="Match Complete",
                description=match.get("result")
                or f"Match ended at {running_runs}/{running_wickets}.",
                innings=2,
                over_display=last_ball["over_display"],
                seq=int(last_ball["seq"]),
                score=f"{running_runs}/{running_wickets}",
                has_ai_commentary=False,
            )

    moments.sort(key=lambda m: (m["seq"], 0 if m["kind"] in ("wicket", "six", "four") else 1))
    return moments


def build_match_scorecard(
    match: dict[str, Any],
    all_balls_asc: list[dict[str, Any]],
) -> dict[str, Any]:
    """Compute the full authoritative scorecard for the match's active cycle."""
    active_cycle = int(match["cycle_number"])
    max_seq = int(match["last_seq"])
    deduped_by_seq: dict[int, dict[str, Any]] = {}
    for b in all_balls_asc:
        b_seq = int(b["seq"])
        if int(b["cycle_number"]) == active_cycle and b_seq <= max_seq:
            deduped_by_seq[b_seq] = b
    cycle_balls = [deduped_by_seq[seq] for seq in sorted(deduped_by_seq)]

    innings_cards: list[dict[str, Any]] = []
    present_innings = sorted({int(b["innings"]) for b in cycle_balls})
    if int(match["innings"]) not in present_innings:
        present_innings.append(int(match["innings"]))
        present_innings.sort()

    for inn_num in present_innings:
        inn_balls = [b for b in cycle_balls if int(b["innings"]) == inn_num]
        if inn_num == int(match["innings"]):
            batting_team = match["batting_team"]
            bowling_team = match["bowling_team"]
        else:
            # Innings 1 when match is now in innings 2.
            batting_team = match["bowling_team"]
            bowling_team = match["batting_team"]

        runs = sum(int(b["total_runs"]) for b in inn_balls)
        wickets = sum(1 for b in inn_balls if b["is_wicket"])
        legal_balls = sum(1 for b in inn_balls if b["is_legal_delivery"])
        extras = _build_extras_breakdown(inn_balls)
        batting, fow, _ = _build_batting_and_fow(inn_balls)
        bowling = _build_bowling(inn_balls)
        innings_ended = (
            inn_num < int(match["innings"])
            or match["status"] in ("innings_break", "completed")
            or wickets >= 10
            or legal_balls >= int(match["total_overs"]) * 6
        )
        partnerships = _build_partnerships(inn_balls, innings_ended=innings_ended)

        target = match.get("target") if inn_num == 2 else None
        runs_remaining = max(0, int(target) - runs) if target is not None else None
        balls_remaining = (
            max(0, int(match["total_overs"]) * 6 - legal_balls)
            if target is not None
            else None
        )

        innings_cards.append(
            {
                "innings": inn_num,
                "batting_team": batting_team,
                "bowling_team": bowling_team,
                "runs": runs,
                "wickets": wickets,
                "legal_balls": legal_balls,
                "overs": format_overs(legal_balls),
                "run_rate": calculate_run_rate(runs, legal_balls),
                "target": target,
                "runs_remaining": runs_remaining,
                "balls_remaining": balls_remaining,
                "required_run_rate": calculate_required_run_rate(
                    runs, target, legal_balls, int(match["total_overs"])
                ),
                "extras": extras,
                "batting": batting,
                "bowling": bowling,
                "fall_of_wickets": fow,
                "partnerships": partnerships,
                "is_completed": innings_ended,
            }
        )

    # Current crease (authoritative striker / non-striker + active bowler).
    current_card = next(
        (c for c in innings_cards if c["innings"] == int(match["innings"])),
        None,
    )
    current_balls = [b for b in cycle_balls if int(b["innings"]) == int(match["innings"])]
    bat_by_name = {
        r["name"]: r for r in (current_card["batting"] if current_card else [])
    }
    bowl_by_name = {
        r["name"]: r for r in (current_card["bowling"] if current_card else [])
    }

    striker_name = match.get("striker")
    non_striker_name = match.get("non_striker")
    strike_is_authoritative = bool(striker_name or non_striker_name)

    def _crease_batter(name: str | None, is_striker: bool) -> dict[str, Any] | None:
        if not name:
            return None
        row = bat_by_name.get(name)
        if row is not None:
            return {**row, "is_striker": is_striker}
        return {
            "name": name,
            "runs": 0,
            "balls_faced": 0,
            "fours": 0,
            "sixes": 0,
            "strike_rate": None,
            "is_out": False,
            "dismissal_type": None,
            "dismissal": "not out",
            "is_striker": is_striker,
        }

    current_bowler_name = current_balls[-1]["bowler"] if current_balls else None
    current_bowler = (
        bowl_by_name.get(current_bowler_name) if current_bowler_name else None
    )

    current_crease = {
        "strike_is_authoritative": strike_is_authoritative,
        "striker": _crease_batter(striker_name, True) if match["status"] == "live" else None,
        "non_striker": _crease_batter(non_striker_name, False) if match["status"] == "live" else None,
        "bowler": current_bowler if match["status"] == "live" else None,
    }

    return {
        "match_id": match["id"],
        "cycle_number": active_cycle,
        "status": match["status"],
        "innings": match["innings"],
        "last_seq": match["last_seq"],
        "current_crease": current_crease,
        "innings_scorecards": innings_cards,
        "key_moments": build_key_moments(match, cycle_balls),
        "unsupported_fields": [
            "dismissal_fielder",
            "batter_biography_and_career_stats",
        ],
    }
