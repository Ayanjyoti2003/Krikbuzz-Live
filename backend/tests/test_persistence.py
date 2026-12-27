import os
from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models.match import Ball, MatchStatus
from app.services.match_service import (
    ensure_match,
    get_balls_since,
    get_match,
    record_delivery,
    start_new_demo_cycle,
    start_second_innings,
)
from app.services.scoring import DeliveryInput


@pytest.fixture()
def sqlite_session_factory():
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    try:
        yield factory
    finally:
        engine.dispose()


def test_sequence_uniqueness_constraint(sqlite_session_factory):
    db = sqlite_session_factory()
    try:
        ensure_match(db, "m1", "A", "B", total_overs=1)
        record_delivery(db, "m1", DeliveryInput(batter="X", bowler="Y", batter_runs=1))

        dup = Ball(
            match_id="m1",
            seq=1,
            cycle_number=1,
            innings=1,
            over_number=0,
            delivery_number=2,
            batter="X",
            bowler="Y",
            batter_runs=0,
            extras=0,
            extra_type=None,
            total_runs=0,
            is_wicket=False,
            dismissal_type=None,
            is_legal_delivery=True,
        )
        db.add(dup)
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
    finally:
        db.close()


def test_rollback_on_invalid_delivery(sqlite_session_factory):
    db = sqlite_session_factory()
    try:
        ensure_match(db, "m2", "A", "B", total_overs=2)
        ball, match = record_delivery(db, "m2", DeliveryInput(batter="X", bowler="Y", batter_runs=4))
        assert ball["seq"] == 1
        assert match["runs"] == 4

        with pytest.raises(ValueError):
            record_delivery(
                db,
                "m2",
                DeliveryInput(batter="X", bowler="Y", batter_runs=2, extras=1, extra_type="wide"),
            )

        after = get_match(db, "m2")
        assert after["last_seq"] == 1
        assert after["runs"] == 4
        assert len(get_balls_since(db, "m2", since=0)) == 1
    finally:
        db.close()


def test_historical_replay_and_demo_cycle_restart(sqlite_session_factory):
    db = sqlite_session_factory()
    try:
        ensure_match(db, "demo", "Team A", "Team B", total_overs=1)

        # Play 6 legal balls to end innings 1.
        for runs in (1, 2, 0, 4, 1, 0):
            _, match = record_delivery(
                db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=runs)
            )
        assert match["status"] == MatchStatus.INNINGS_BREAK.value
        assert match["target"] == 9
        assert match["last_seq"] == 6

        m2 = start_second_innings(db, "demo")
        assert m2["innings"] == 2
        assert m2["batting_team"] == "Team B"
        assert m2["status"] == MatchStatus.LIVE.value

        # Chase target in 2 balls (6 + 4 = 10 >= 9).
        record_delivery(db, "demo", DeliveryInput(batter="B1", bowler="A1", batter_runs=6))
        _, completed = record_delivery(
            db, "demo", DeliveryInput(batter="B1", bowler="A1", batter_runs=4)
        )
        assert completed["status"] == MatchStatus.COMPLETED.value
        assert completed["last_seq"] == 8

        # Restart cycle while keeping sequence monotonic & history intact.
        restarted = start_new_demo_cycle(db, "demo")
        assert restarted["cycle_number"] == 2
        assert restarted["status"] == MatchStatus.LIVE.value
        assert restarted["innings"] == 1
        assert restarted["runs"] == 0
        assert restarted["last_seq"] == 8

        b9, _ = record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=1))
        assert b9["seq"] == 9
        assert b9["cycle_number"] == 2

        missed = get_balls_since(db, "demo", since=5)
        assert [b["seq"] for b in missed] == [6, 7, 8, 9]
    finally:
        db.close()


@pytest.mark.skipif(
    not os.getenv("TEST_DATABASE_URL"),
    reason="Set TEST_DATABASE_URL to a PostgreSQL database URL to run concurrent locking test.",
)
def test_postgres_concurrent_sequence_assignment():
    pg_url = os.environ["TEST_DATABASE_URL"]
    engine = create_engine(pg_url, pool_size=10, max_overflow=10)
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    match_id = "pg-concurrency-test"

    db = factory()
    try:
        # Clean up any leftover row from previous run
        from app.models.match import Match

        old = db.get(Match, match_id)
        if old is not None:
            db.delete(old)
            db.commit()
        ensure_match(db, match_id, "Team A", "Team B", total_overs=10)
    finally:
        db.close()

    def write_one(i: int) -> int:
        s = factory()
        try:
            ball, _ = record_delivery(
                s, match_id, DeliveryInput(batter=f"B{i}", bowler="Bowler", batter_runs=1)
            )
            return ball["seq"]
        finally:
            s.close()

    try:
        with ThreadPoolExecutor(max_workers=6) as pool:
            seqs = list(pool.map(write_one, range(12)))

        assert sorted(seqs) == list(range(1, 13))

        check = factory()
        try:
            match = get_match(check, match_id)
            assert match["last_seq"] == 12
            assert match["runs"] == 12
            assert match["legal_balls"] == 12
        finally:
            # Clean up test row
            from app.models.match import Match

            row = check.get(Match, match_id)
            if row is not None:
                check.delete(row)
                check.commit()
            check.close()
    finally:
        engine.dispose()
