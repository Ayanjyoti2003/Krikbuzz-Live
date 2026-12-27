import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.security import create_access_token, hash_password
from app.database import Base, get_db
from app.main import app
from app.models.user import User
from app.services.match_service import (
    ensure_match,
    record_delivery,
    record_delivery_with_events,
    start_new_demo_cycle,
    start_second_innings,
)
from app.services.predictions import (
    calculate_prediction_points,
    runs_to_bucket,
    score_completed_over,
)
from app.services.scoring import DeliveryInput


@pytest.fixture()
def pred_env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    def override_get_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    app.state.session_factory = factory

    db = factory()
    try:
        ensure_match(db, "demo", "Team A", "Team B", total_overs=2)
        u1 = User(name="Alice", email="alice@example.com", password_hash=hash_password("Pass12345"))
        u2 = User(name="Bob", email="bob@example.com", password_hash=hash_password("Pass12345"))
        u3 = User(name="Charlie", email="charlie@example.com", password_hash=hash_password("Pass12345"))
        db.add_all([u1, u2, u3])
        db.commit()
        db.refresh(u1)
        db.refresh(u2)
        db.refresh(u3)
        tokens = {
            "alice": create_access_token(str(u1.id)),
            "bob": create_access_token(str(u2.id)),
            "charlie": create_access_token(str(u3.id)),
        }
    finally:
        db.close()

    client = TestClient(app)
    try:
        yield client, factory, tokens
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def test_bucket_and_points_math():
    assert runs_to_bucket(0) == "0-5"
    assert runs_to_bucket(5) == "0-5"
    assert runs_to_bucket(6) == "6-10"
    assert runs_to_bucket(10) == "6-10"
    assert runs_to_bucket(11) == "11+"

    # Complete 3x3 scoring matrix: exact=10, adjacent=3, miss=0.
    matrix = {
        3: {"0-5": ("0-5", 10), "6-10": ("0-5", 3), "11+": ("0-5", 0)},
        8: {"0-5": ("6-10", 3), "6-10": ("6-10", 10), "11+": ("6-10", 3)},
        14: {"0-5": ("11+", 0), "6-10": ("11+", 3), "11+": ("11+", 10)},
    }
    for actual_runs, expected_by_pick in matrix.items():
        for pick, expected in expected_by_pick.items():
            assert calculate_prediction_points(pick, actual_runs) == expected


def test_one_prediction_per_user_per_over_and_locking_on_wide(pred_env):
    client, factory, tokens = pred_env
    headers_alice = {"Authorization": f"Bearer {tokens['alice']}"}

    # Unauthenticated rejected
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 0, "bucket": "6-10"},
        ).status_code
        == 401
    )

    # First prediction accepted
    r1 = client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 0, "bucket": "6-10"},
        headers=headers_alice,
    )
    assert r1.status_code == 200
    assert r1.json()["status"] == "pending"

    # Duplicate prediction for same user/innings/over rejected (409)
    r_dup = client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 0, "bucket": "0-5"},
        headers=headers_alice,
    )
    assert r_dup.status_code == 409

    # First delivery is a WIDE (still legal_balls == 0!) — must LOCK over 0.
    db = factory()
    try:
        res = record_delivery_with_events(
            db, "demo", DeliveryInput(batter="A1", bowler="B1", extras=1, extra_type="wide")
        )
        assert any(e["type"] == "prediction_locked" and e["over"] == 0 for e in res.post_commit_events)
    finally:
        db.close()

    # Bob tries to predict over 0 after wide — must be rejected (409)!
    headers_bob = {"Authorization": f"Bearer {tokens['bob']}"}
    r_late = client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 0, "bucket": "0-5"},
        headers=headers_bob,
    )
    assert r_late.status_code == 409

    # Alice's prediction is now locked in DB.
    my_preds = client.get("/api/matches/demo/predictions", headers=headers_alice).json()["predictions"]
    assert my_preds[0]["status"] == "locked"


def test_over_scoring_with_wides_noballs_double_scoring_guard_and_leaderboard(pred_env):
    client, factory, tokens = pred_env

    # Alice -> 11+ (exact, 10 pts), Bob -> 6-10 (adjacent, 3 pts), Charlie -> 0-5 (wrong, 0 pts)
    for who, bucket in (("alice", "11+"), ("bob", "6-10"), ("charlie", "0-5")):
        r = client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 0, "bucket": bucket},
            headers={"Authorization": f"Bearer {tokens[who]}"},
        )
        assert r.status_code == 200

    db = factory()
    try:
        # 1 wide (1) + 1 no-ball + 4 (5) + 6 legal balls (1,0,2,0,1,1 = 5) => total 11 runs ("11+")
        record_delivery_with_events(db, "demo", DeliveryInput(batter="A1", bowler="B1", extras=1, extra_type="wide"))
        record_delivery_with_events(
            db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=4, extras=1, extra_type="no_ball")
        )
        # First 5 legal balls must NOT score the over yet.
        for runs in (1, 0, 2, 0, 1):
            r = record_delivery_with_events(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=runs))
            assert not any(e["type"] == "prediction_scored" for e in r.post_commit_events)

        # 6th legal ball completes the over and scores once.
        final_res = record_delivery_with_events(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=1))
        scored_evts = [e for e in final_res.post_commit_events if e["type"] == "prediction_scored"]
        lb_evts = [e for e in final_res.post_commit_events if e["type"] == "leaderboard_updated"]
        assert len(scored_evts) == 1
        assert scored_evts[0]["actual_runs"] == 11
        assert scored_evts[0]["actual_bucket"] == "11+"
        assert len(lb_evts) == 1

        # Calling score_completed_over again must be a no-op (never scores twice).
        second_attempt = score_completed_over(db, "demo", cycle_number=1, innings=1, over_number=0)
        assert second_attempt == []
    finally:
        db.close()

    lb_resp = client.get("/api/matches/demo/leaderboard")
    assert lb_resp.status_code == 200
    lb = lb_resp.json()["leaderboard"]
    assert [(e["user_name"], e["total_points"], e["rank"]) for e in lb] == [
        ("Alice", 10, 1),
        ("Bob", 3, 2),
        ("Charlie", 0, 3),
    ]
    # Never expose private user fields (email, password_hash).
    assert "email" not in lb[0]
    assert "password_hash" not in lb[0]


def test_predictions_support_second_innings_and_demo_cycles(pred_env):
    client, factory, tokens = pred_env
    headers_alice = {"Authorization": f"Bearer {tokens['alice']}"}

    # Play through 2-over innings 1, transition to innings 2, finish, start cycle 2.
    db = factory()
    try:
        for _ in range(12):
            record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=1))
        start_second_innings(db, "demo")
    finally:
        db.close()

    # Predict innings 2 over 0 (allowed before ball 1 of innings 2).
    r_i2 = client.post(
        "/api/matches/demo/predictions",
        json={"innings": 2, "over": 0, "bucket": "0-5"},
        headers=headers_alice,
    )
    assert r_i2.status_code == 200

    # Complete innings 2 and restart demo cycle 2.
    db = factory()
    try:
        for _ in range(12):
            record_delivery(db, "demo", DeliveryInput(batter="B1", bowler="A1", batter_runs=0))
        start_new_demo_cycle(db, "demo")
    finally:
        db.close()

    # Alice can now predict innings 1 over 0 in cycle 2 without unique constraint conflict.
    r_c2 = client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 0, "bucket": "6-10"},
        headers=headers_alice,
    )
    assert r_c2.status_code == 200
    assert r_c2.json()["cycle_number"] == 2


def test_immediate_next_over_only_future_over_and_future_innings_rejected(pred_env):
    client, factory, tokens = pred_env
    headers_alice = {"Authorization": f"Bearer {tokens['alice']}"}

    # At 0.0: innings 1, over 0 is eligible.
    # Reject future over (over 1) beyond immediate next eligible over.
    r_future_over = client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 1, "bucket": "6-10"},
        headers=headers_alice,
    )
    assert r_future_over.status_code == 409

    # Reject future innings (innings 2, over 0) while innings 1 is still active.
    r_future_inn = client.post(
        "/api/matches/demo/predictions",
        json={"innings": 2, "over": 0, "bucket": "0-5"},
        headers=headers_alice,
    )
    assert r_future_inn.status_code == 409

    # Immediate next eligible over (innings 1, over 0) is accepted.
    r_ok = client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 0, "bucket": "6-10"},
        headers=headers_alice,
    )
    assert r_ok.status_code == 200

    # Bowl 5 legal deliveries (0.5): over 0 started, immediate next eligible is over 1.
    db = factory()
    try:
        for _ in range(5):
            record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=1))
    finally:
        db.close()

    # Over 0 rejected (already started); over 1 accepted.
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 0, "bucket": "0-5"},
            headers={"Authorization": f"Bearer {tokens['bob']}"},
        ).status_code
        == 409
    )
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 1, "bucket": "0-5"},
            headers={"Authorization": f"Bearer {tokens['bob']}"},
        ).status_code
        == 200
    )


def test_innings_break_previous_innings_and_completed_match_rejection(pred_env):
    client, factory, tokens = pred_env
    headers_alice = {"Authorization": f"Bearer {tokens['alice']}"}

    # Complete innings 1 (2 overs = 12 legal balls -> innings_break).
    db = factory()
    try:
        for _ in range(12):
            record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=1))
    finally:
        db.close()

    # During innings_break: innings 1 rejected, innings 2 over 1 rejected, innings 2 over 0 accepted!
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 1, "bucket": "0-5"},
            headers=headers_alice,
        ).status_code
        == 409
    )
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 2, "over": 1, "bucket": "0-5"},
            headers=headers_alice,
        ).status_code
        == 409
    )
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 2, "over": 0, "bucket": "6-10"},
            headers=headers_alice,
        ).status_code
        == 200
    )

    # Start innings 2 and bowl 2 legal balls (0.2).
    db = factory()
    try:
        start_second_innings(db, "demo")
        for _ in range(2):
            record_delivery(db, "demo", DeliveryInput(batter="B1", bowler="A1", batter_runs=1))
    finally:
        db.close()

    headers_bob = {"Authorization": f"Bearer {tokens['bob']}"}
    # Previous innings rejected; started over 0 rejected; over 1 (final over) accepted.
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 0, "bucket": "0-5"},
            headers=headers_bob,
        ).status_code
        == 409
    )
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 2, "over": 0, "bucket": "0-5"},
            headers=headers_bob,
        ).status_code
        == 409
    )
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 2, "over": 1, "bucket": "11+"},
            headers=headers_bob,
        ).status_code
        == 200
    )

    # Complete innings 2 -> match completed -> all predictions rejected.
    db = factory()
    try:
        for _ in range(10):
            record_delivery(db, "demo", DeliveryInput(batter="B1", bowler="A1", batter_runs=0))
    finally:
        db.close()

    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 2, "over": 1, "bucket": "0-5"},
            headers={"Authorization": f"Bearer {tokens['charlie']}"},
        ).status_code
        == 409
    )


def test_final_over_boundary_and_noball_start(pred_env):
    client, factory, tokens = pred_env
    headers_alice = {"Authorization": f"Bearer {tokens['alice']}"}
    headers_bob = {"Authorization": f"Bearer {tokens['bob']}"}

    # Complete over 0 cleanly (legal_balls=6 -> over 1 is final over of 2-over match).
    db = factory()
    try:
        for _ in range(6):
            record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=1))
    finally:
        db.close()

    # Over 1 (final over, unstarted at 1.0) is eligible.
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 1, "bucket": "6-10"},
            headers=headers_alice,
        ).status_code
        == 200
    )

    # No-ball starts final over even though legal_balls stays 6 -> locks Alice and rejects Bob & over 2.
    db = factory()
    try:
        res = record_delivery_with_events(
            db, "demo", DeliveryInput(batter="A1", bowler="B1", extras=1, extra_type="no_ball")
        )
        assert any(e["type"] == "prediction_locked" and e["over"] == 1 for e in res.post_commit_events)
    finally:
        db.close()

    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 1, "bucket": "0-5"},
            headers=headers_bob,
        ).status_code
        == 409
    )
    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 2, "bucket": "0-5"},
            headers=headers_bob,
        ).status_code
        == 409
    )


def test_defensive_rejection_on_inconsistent_all_out_and_active_completed_states(pred_env):
    client, factory, tokens = pred_env
    headers_alice = {"Authorization": f"Bearer {tokens['alice']}"}
    from app.models.match import Match

    # 1. Ten wickets fallen while status erroneously remains LIVE -> 409
    db = factory()
    try:
        m = db.get(Match, "demo")
        m.wickets = 10
        db.commit()
    finally:
        db.close()

    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 0, "bucket": "0-5"},
            headers=headers_alice,
        ).status_code
        == 409
    )

    # 2. Active-looking scoreboard (0/0) with result populated -> 409
    db = factory()
    try:
        m = db.get(Match, "demo")
        m.wickets = 0
        m.result = "Team A won by 10 runs"
        db.commit()
    finally:
        db.close()

    assert (
        client.post(
            "/api/matches/demo/predictions",
            json={"innings": 1, "over": 0, "bucket": "0-5"},
            headers=headers_alice,
        ).status_code
        == 409
    )


def test_concurrent_prediction_vs_first_delivery_race(tmp_path):
    """Verify transactional serialization between prediction submission and ball 1.

    Uses a temporary file-backed SQLite database with independent per-thread
    connections (not ``StaticPool``) and ``BEGIN IMMEDIATE`` so sibling threads
    never share a DBAPI connection or hit SQLite's DEFERRED read-to-write
    upgrade deadlock.

    Either:
    - prediction commits first -> first delivery locks it (status == 'locked'), OR
    - first delivery commits first -> prediction is rejected (PredictionClosedError).
    Never produces an unlocked 'pending' prediction on an already-started over.
    """
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from sqlalchemy import event

    from app.models.features import Prediction
    from app.services.predictions import PredictionClosedError, create_prediction

    db_file = tmp_path / "race_test.db"
    engine = create_engine(
        f"sqlite:///{db_file.as_posix()}",
        connect_args={"check_same_thread": False, "timeout": 10.0},
        future=True,
    )

    @event.listens_for(engine, "connect")
    def _configure_sqlite(dbapi_conn, _record):
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA busy_timeout=10000")
        cursor.close()

    @event.listens_for(engine, "begin")
    def _begin_immediate(conn):
        # Serialize concurrent writers up front, mirroring PostgreSQL FOR UPDATE.
        conn.exec_driver_sql("BEGIN IMMEDIATE")

    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    try:
        db = factory()
        try:
            ensure_match(db, "demo", "Team A", "Team B", total_overs=2)
            alice = User(
                name="Alice",
                email="alice@example.com",
                password_hash=hash_password("Pass12345"),
            )
            db.add(alice)
            db.commit()
            db.refresh(alice)
            alice_id = alice.id
        finally:
            db.close()

        start_gate = Barrier(2)

        def submit_task():
            s = factory()
            try:
                start_gate.wait(timeout=5.0)
                return ("submitted", create_prediction(s, "demo", alice_id, 1, 0, "6-10"))
            except PredictionClosedError as exc:
                return ("closed", str(exc))
            finally:
                s.close()

        def bowl_task():
            s = factory()
            try:
                start_gate.wait(timeout=5.0)
                return (
                    "bowled",
                    record_delivery_with_events(
                        s, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=1)
                    ),
                )
            finally:
                s.close()

        with ThreadPoolExecutor(max_workers=2) as pool:
            f_pred = pool.submit(submit_task)
            f_bowl = pool.submit(bowl_task)
            pred_outcome = f_pred.result()
            bowl_outcome = f_bowl.result()

        assert bowl_outcome[0] == "bowled"
        db = factory()
        try:
            rows = db.query(Prediction).filter(Prediction.user_id == alice_id).all()
            if pred_outcome[0] == "submitted":
                assert len(rows) == 1
                assert rows[0].status == "locked"
            else:
                assert pred_outcome[0] == "closed"
                assert len(rows) == 0
        finally:
            db.close()
    finally:
        engine.dispose()


@pytest.mark.skipif(
    not __import__("os").getenv("TEST_DATABASE_URL"),
    reason="Set TEST_DATABASE_URL to a dedicated PostgreSQL test database to run FOR UPDATE race test.",
)
def test_postgres_concurrent_prediction_vs_first_delivery_race():
    """Opt-in PostgreSQL integration test exercising real SELECT ... FOR UPDATE."""
    import os
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from app.models.features import Prediction
    from app.models.match import Match
    from app.services.predictions import PredictionClosedError, create_prediction

    pg_url = os.environ["TEST_DATABASE_URL"]
    engine = create_engine(pg_url, pool_size=4, max_overflow=4)
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    match_id = "pg-pred-race-test"
    email = "pg_pred_race_alice@example.com"

    db = factory()
    try:
        old_m = db.get(Match, match_id)
        if old_m is not None:
            db.delete(old_m)
        db.query(User).filter(User.email == email).delete()
        db.commit()

        ensure_match(db, match_id, "Team A", "Team B", total_overs=2)
        alice = User(name="PG Alice", email=email, password_hash=hash_password("Pass12345"))
        db.add(alice)
        db.commit()
        db.refresh(alice)
        alice_id = alice.id
    finally:
        db.close()

    start_gate = Barrier(2)

    def submit_task():
        s = factory()
        try:
            start_gate.wait(timeout=5.0)
            return ("submitted", create_prediction(s, match_id, alice_id, 1, 0, "6-10"))
        except PredictionClosedError as exc:
            return ("closed", str(exc))
        finally:
            s.close()

    def bowl_task():
        s = factory()
        try:
            start_gate.wait(timeout=5.0)
            return (
                "bowled",
                record_delivery_with_events(
                    s, match_id, DeliveryInput(batter="A1", bowler="B1", batter_runs=1)
                ),
            )
        finally:
            s.close()

    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            f_pred = pool.submit(submit_task)
            f_bowl = pool.submit(bowl_task)
            pred_outcome = f_pred.result()
            bowl_outcome = f_bowl.result()

        assert bowl_outcome[0] == "bowled"
        db = factory()
        try:
            rows = (
                db.query(Prediction)
                .filter(Prediction.match_id == match_id, Prediction.user_id == alice_id)
                .all()
            )
            if pred_outcome[0] == "submitted":
                assert len(rows) == 1
                assert rows[0].status == "locked"
            else:
                assert pred_outcome[0] == "closed"
                assert len(rows) == 0
        finally:
            db.close()
    finally:
        clean = factory()
        try:
            m = clean.get(Match, match_id)
            if m is not None:
                clean.delete(m)
            clean.query(User).filter(User.email == email).delete()
            clean.commit()
        finally:
            clean.close()
        engine.dispose()
