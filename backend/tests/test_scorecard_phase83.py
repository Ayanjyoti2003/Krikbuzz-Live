"""Phase 8.3 tests for authoritative strike tracking, scorecards, and key moments."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import app
from app.models.features import BallCommentary
from app.models.match import Ball
from app.services.match_service import (
    ensure_match,
    get_balls_since,
    get_match,
    record_delivery,
    start_second_innings,
)
from app.services.scorecard import build_match_scorecard
from app.services.scoring import DeliveryInput, MatchState, apply_delivery
from app.services.simulator import DemoSimulator
from app.services.ws_hub import MatchWebSocketHub


@pytest.fixture
def db_session():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    db = Session()
    try:
        yield db, Session
    finally:
        db.close()
        engine.dispose()


def test_strike_rotation_runs_extras_over_end_and_wickets():
    state = MatchState(
        status="live",
        batting_team="Team A",
        bowling_team="Team B",
        total_overs=2,
        innings=1,
        runs=0,
        wickets=0,
        legal_balls=0,
        striker="A1",
        non_striker="A2",
    )

    # 1. Odd completed run (1) swaps strike.
    r1 = apply_delivery(state, DeliveryInput(batter="A1", non_striker="A2", bowler="B1", batter_runs=1))
    assert (r1.state.striker, r1.state.non_striker) == ("A2", "A1")

    # 2. Even completed run (2) keeps strike.
    r2 = apply_delivery(r1.state, DeliveryInput(batter="A2", non_striker="A1", bowler="B1", batter_runs=2))
    assert (r2.state.striker, r2.state.non_striker) == ("A2", "A1")

    # 3. Standard wide (1 extra) does NOT swap strike or advance legal ball.
    r3 = apply_delivery(
        r2.state,
        DeliveryInput(batter="A2", non_striker="A1", bowler="B1", extra_type="wide", extras=1),
    )
    assert (r3.state.striker, r3.state.non_striker) == ("A2", "A1")
    assert r3.state.legal_balls == 2

    # 4. Wide + 1 run (2 extras) swaps strike (1 completed run).
    r4 = apply_delivery(
        r3.state,
        DeliveryInput(batter="A2", non_striker="A1", bowler="B1", extra_type="wide", extras=2),
    )
    assert (r4.state.striker, r4.state.non_striker) == ("A1", "A2")
    assert r4.state.legal_balls == 2

    # 5. No-ball + 1 run swaps strike; no-ball + 4 keeps strike.
    r5 = apply_delivery(
        r4.state,
        DeliveryInput(batter="A1", non_striker="A2", bowler="B1", extra_type="no_ball", extras=1, batter_runs=1),
    )
    assert (r5.state.striker, r5.state.non_striker) == ("A2", "A1")
    r6 = apply_delivery(
        r5.state,
        DeliveryInput(batter="A2", non_striker="A1", bowler="B1", extra_type="no_ball", extras=1, batter_runs=4),
    )
    assert (r6.state.striker, r6.state.non_striker) == ("A2", "A1")

    # 6. Bye (1) swaps strike; leg-bye (2) keeps strike.
    r7 = apply_delivery(
        r6.state,
        DeliveryInput(batter="A2", non_striker="A1", bowler="B1", extra_type="bye", extras=1),
    )
    assert (r7.state.striker, r7.state.non_striker) == ("A1", "A2")
    r8 = apply_delivery(
        r7.state,
        DeliveryInput(batter="A1", non_striker="A2", bowler="B1", extra_type="leg_bye", extras=2),
    )
    assert (r8.state.striker, r8.state.non_striker) == ("A1", "A2")
    assert r8.state.legal_balls == 4

    # 7. Wicket on ball 5 brings incoming batter A3 onto strike.
    r9 = apply_delivery(
        r8.state,
        DeliveryInput(
            batter="A1",
            non_striker="A2",
            bowler="B1",
            is_wicket=True,
            dismissal_type="caught",
            incoming_batter="A3",
        ),
    )
    assert (r9.state.striker, r9.state.non_striker) == ("A3", "A2")
    assert r9.delivery.dismissed_batter == "A1"

    # 8. Single on ball 6 swaps for run AND swaps for end of over -> A3 keeps strike!
    r10 = apply_delivery(
        r9.state,
        DeliveryInput(batter="A3", non_striker="A2", bowler="B1", batter_runs=1),
    )
    assert r10.over_completed is True
    assert (r10.state.striker, r10.state.non_striker) == ("A3", "A2")


def test_end_of_over_dot_swaps_and_non_striker_run_out():
    state = MatchState(
        status="live",
        batting_team="Team A",
        bowling_team="Team B",
        total_overs=2,
        innings=1,
        runs=0,
        wickets=0,
        legal_balls=5,
        striker="A1",
        non_striker="A2",
    )
    # Dot ball on 6th delivery swaps striker to A2.
    r_dot = apply_delivery(state, DeliveryInput(batter="A1", non_striker="A2", bowler="B1", batter_runs=0))
    assert r_dot.over_completed is True
    assert (r_dot.state.striker, r_dot.state.non_striker) == ("A2", "A1")

    # Non-striker run out off a normal ball replaces A1 with A3.
    r_ro = apply_delivery(
        r_dot.state,
        DeliveryInput(
            batter="A2",
            non_striker="A1",
            bowler="B2",
            is_wicket=True,
            dismissal_type="run_out",
            dismissed_batter="A1",
            incoming_batter="A3",
        ),
    )
    assert (r_ro.state.striker, r_ro.state.non_striker) == ("A2", "A3")
    assert r_ro.delivery.dismissed_batter == "A1"


def test_scorecard_batting_bowling_maidens_extras_fow_partnerships_and_moments(db_session):
    db, Session = db_session
    ensure_match(db, "sc-test", "Mumbai", "Bengaluru", total_overs=4)

    # Over 1: maiden over by B1 (6 legal dots, plus 1 bye that doesn't charge bowler).
    deliveries_o1 = [
        DeliveryInput(batter="A1", non_striker="A2", bowler="B1", batter_runs=0),
        DeliveryInput(batter="A1", non_striker="A2", bowler="B1", extra_type="bye", extras=1),
        DeliveryInput(batter="A2", non_striker="A1", bowler="B1", batter_runs=0),
        DeliveryInput(batter="A2", non_striker="A1", bowler="B1", batter_runs=0),
        DeliveryInput(batter="A2", non_striker="A1", bowler="B1", batter_runs=0),
        DeliveryInput(batter="A2", non_striker="A1", bowler="B1", batter_runs=0),
    ]
    for d in deliveries_o1:
        record_delivery(db, "sc-test", d)

    # Over 2: boundaries, wide, no-ball+4, wicket, leg-bye, and stored AI commentary.
    record_delivery(db, "sc-test", DeliveryInput(batter="A1", non_striker="A2", bowler="B2", batter_runs=4))
    record_delivery(db, "sc-test", DeliveryInput(batter="A1", non_striker="A2", bowler="B2", extra_type="wide", extras=1))
    record_delivery(db, "sc-test", DeliveryInput(batter="A1", non_striker="A2", bowler="B2", extra_type="no_ball", extras=1, batter_runs=4))
    record_delivery(db, "sc-test", DeliveryInput(batter="A1", non_striker="A2", bowler="B2", batter_runs=6))
    w_ball, _ = record_delivery(
        db,
        "sc-test",
        DeliveryInput(
            batter="A1",
            non_striker="A2",
            bowler="B2",
            is_wicket=True,
            dismissal_type="bowled",
            incoming_batter="A3",
        ),
    )
    record_delivery(db, "sc-test", DeliveryInput(batter="A3", non_striker="A2", bowler="B2", extra_type="leg_bye", extras=2))
    record_delivery(db, "sc-test", DeliveryInput(batter="A3", non_striker="A2", bowler="B2", batter_runs=0))
    record_delivery(db, "sc-test", DeliveryInput(batter="A3", non_striker="A2", bowler="B2", batter_runs=0))

    # Attach stored AI commentary to the wicket ball (no live AI call!).
    import uuid
    db.add(
        BallCommentary(
            ball_id=uuid.UUID(w_ball["id"]),
            match_id="sc-test",
            seq=w_ball["seq"],
            commentary="Stored AI: Timber! B2 castles A1!",
            source="groq",
            model="google:gemini-3.1-flash-lite",
        )
    )
    db.commit()

    def _override_db():
        s = Session()
        try:
            yield s
        finally:
            s.close()

    prev = dict(app.dependency_overrides)
    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        resp = client.get("/api/matches/sc-test/scorecard")
        assert resp.status_code == 200
        sc = resp.json()
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(prev)

    assert sc["match_id"] == "sc-test"
    assert sc["current_crease"]["strike_is_authoritative"] is True
    assert sc["current_crease"]["striker"]["name"] == "A2"  # swapped at end of over 2
    assert sc["current_crease"]["non_striker"]["name"] == "A3"
    assert sc["current_crease"]["bowler"]["name"] == "B2"

    inn1 = sc["innings_scorecards"][0]
    assert inn1["runs"] == 19  # 1b + 4 + 1wd + 5nb + 6 + 2lb
    assert inn1["wickets"] == 1
    assert inn1["overs"] == "2.0"
    assert inn1["extras"] == {"wides": 1, "no_balls": 1, "byes": 1, "leg_byes": 2, "total": 5}

    bat_map = {b["name"]: b for b in inn1["batting"]}
    # A1 faced: dot(1), 1b(2), 4(3), nb+4(4), 6(5), W(6). Wide does NOT count as ball faced!
    assert bat_map["A1"]["runs"] == 14
    assert bat_map["A1"]["balls_faced"] == 6
    assert bat_map["A1"]["fours"] == 2
    assert bat_map["A1"]["sixes"] == 1
    assert bat_map["A1"]["is_out"] is True
    assert bat_map["A1"]["dismissal"] == "b B2"
    assert bat_map["A2"]["is_out"] is False
    assert bat_map["A2"]["dismissal"] == "not out"
    assert bat_map["A3"]["balls_faced"] == 3  # 2lb + 0 + 0

    bowl_map = {b["name"]: b for b in inn1["bowling"]}
    assert bowl_map["B1"]["overs"] == "1.0"
    assert bowl_map["B1"]["maidens"] == 1
    assert bowl_map["B1"]["runs_conceded"] == 0  # bye excluded
    assert bowl_map["B2"]["overs"] == "1.0"
    assert bowl_map["B2"]["runs_conceded"] == 16  # 4 + 1wd + 5nb + 6 (2lb excluded)
    assert bowl_map["B2"]["wickets"] == 1

    # Fall of wickets & partnerships
    assert len(inn1["fall_of_wickets"]) == 1
    assert inn1["fall_of_wickets"][0]["batter"] == "A1"
    assert inn1["fall_of_wickets"][0]["score"] == 17
    assert len(inn1["partnerships"]) == 2
    assert inn1["partnerships"][0]["runs"] == 17
    assert inn1["partnerships"][0]["batter_1"] == "A1"
    assert inn1["partnerships"][0]["batter_2"] == "A2"
    assert inn1["partnerships"][1]["runs"] == 2
    assert inn1["partnerships"][1]["is_current"] is True

    # Key moments deduplicated, chronological, and reuse stored AI commentary
    moments = sc["key_moments"]
    seqs = [m["seq"] for m in moments]
    assert seqs == sorted(seqs)
    assert len({m["id"] for m in moments}) == len(moments)
    w_moment = next(m for m in moments if m["kind"] == "wicket")
    assert w_moment["has_ai_commentary"] is True
    assert w_moment["description"] == "Stored AI: Timber! B2 castles A1!"


def test_simulator_tracks_authoritative_strike_and_never_fabricates_legacy(db_session):
    db, Session = db_session
    sim = DemoSimulator(
        session_factory=Session,
        hub=MatchWebSocketHub(),
        match_id="sim-strike",
        total_overs=5,
        interval_seconds=0.05,
        seed=7,
    )
    import asyncio
    for _ in range(10):
        asyncio.run(sim.step_once())

    match = get_match(db, "sim-strike")
    assert match is not None
    balls = get_balls_since(db, "sim-strike", since=0)
    assert len(balls) == 10
    for b in balls:
        assert b["non_striker"] is not None
        assert b["non_striker"] != b["batter"]

    sc = build_match_scorecard(match, balls)
    assert sc["current_crease"]["strike_is_authoritative"] is True
    assert sc["current_crease"]["striker"] is not None
    assert sc["current_crease"]["non_striker"] is not None

    # Verify duplicate balls passed to builder never double-count.
    sc_dup = build_match_scorecard(match, balls + balls)
    assert sc_dup["innings_scorecards"][0]["runs"] == sc["innings_scorecards"][0]["runs"]
    # Wait: backend build_match_scorecard assumes unique DB balls; verify unique DB constraint holds.
    assert len({b["seq"] for b in balls}) == len(balls)


def test_legacy_balls_without_non_striker_do_not_fabricate_names(db_session):
    db, _ = db_session
    ensure_match(db, "legacy", "Team A", "Team B", total_overs=5)
    # Insert legacy ball without non_striker or dismissed_batter.
    from datetime import datetime, timezone
    db.add(
        Ball(
            match_id="legacy",
            seq=1,
            cycle_number=1,
            innings=1,
            over_number=0,
            delivery_number=1,
            batter="Old Batter",
            non_striker=None,
            bowler="Old Bowler",
            batter_runs=4,
            extras=0,
            extra_type=None,
            total_runs=4,
            is_wicket=False,
            dismissal_type=None,
            dismissed_batter=None,
            is_legal_delivery=True,
            created_at=datetime.now(timezone.utc),
        )
    )
    from app.models.match import Match
    m_row = db.get(Match, "legacy")
    m_row.last_seq = 1
    m_row.runs = 4
    m_row.legal_balls = 1
    db.commit()
    match = get_match(db, "legacy")
    balls = get_balls_since(db, "legacy", since=0)
    sc = build_match_scorecard(match, balls)
    assert sc["current_crease"]["strike_is_authoritative"] is False
    assert sc["current_crease"]["striker"] is None
    assert sc["current_crease"]["non_striker"] is None
    assert sc["innings_scorecards"][0]["partnerships"][0]["batter_2"] is None
    assert sc["innings_scorecards"][0]["partnerships"][0]["batter_2_runs"] is None


def test_scorecard_bounds_balls_to_match_last_seq_and_cycle(db_session):
    db, _ = db_session
    ensure_match(db, "snap-bound", "Team A", "Team B", total_overs=5)
    b1, m1 = record_delivery(
        db,
        "snap-bound",
        DeliveryInput(batter="A1", non_striker="A2", bowler="B1", batter_runs=4),
    )
    # Record two more deliveries (simulating concurrent commit between SELECTs).
    record_delivery(
        db,
        "snap-bound",
        DeliveryInput(batter="A1", non_striker="A2", bowler="B1", batter_runs=6),
    )
    record_delivery(
        db,
        "snap-bound",
        DeliveryInput(
            batter="A1",
            non_striker="A2",
            bowler="B1",
            is_wicket=True,
            dismissal_type="bowled",
            incoming_batter="A3",
        ),
    )
    all_balls = get_balls_since(db, "snap-bound", since=0)
    sc = build_match_scorecard(m1, all_balls)
    assert sc["last_seq"] == b1["seq"]
    assert sc["innings_scorecards"][0]["runs"] == 4
    assert sc["innings_scorecards"][0]["wickets"] == 0
    assert sc["innings_scorecards"][0]["overs"] == "0.1"
    assert len(sc["key_moments"]) == 1

    # Also verify get_balls_since with cycle_number + max_seq filters in SQL.
    bounded = get_balls_since(
        db,
        "snap-bound",
        since=0,
        cycle_number=m1["cycle_number"],
        max_seq=m1["last_seq"],
    )
    assert [b["seq"] for b in bounded] == [b1["seq"]]
