"""Tests for push token registration, ownership, event mapping, idempotency, and mocked Expo Push delivery."""

from __future__ import annotations

import asyncio
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.core.security import create_access_token, hash_password
from app.database import Base, get_db
from app.main import app
from app.models.features import PushNotificationEvent, PushToken
from app.models.match import Match
from app.models.user import User, UserRole
from app.services.notifications import (
    ExpoPushTicketResult,
    PushNotifier,
    build_match_push_events,
    is_valid_expo_push_token,
)

BACKEND_DIR = Path(__file__).resolve().parent.parent


@pytest.fixture()
def push_env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db

    with TestingSession() as db:
        user_a = User(
            name="Fan Alpha",
            email="alpha@example.com",
            password_hash=hash_password("strongpass123"),
            role=UserRole.FAN,
        )
        user_b = User(
            name="Fan Beta",
            email="beta@example.com",
            password_hash=hash_password("strongpass123"),
            role=UserRole.FAN,
        )
        match = Match(
            id="demo",
            status="live",
            team_a="Mumbai Mavericks",
            team_b="Bengaluru Strikers",
            total_overs=20,
            batting_team="Mumbai Mavericks",
            bowling_team="Bengaluru Strikers",
            innings=1,
            runs=42,
            wickets=1,
            legal_balls=24,
            last_seq=24,
            cycle_number=1,
        )
        db.add_all([user_a, user_b, match])
        db.commit()
        db.refresh(user_a)
        db.refresh(user_b)
        headers_a = {"Authorization": f"Bearer {create_access_token(str(user_a.id))}"}
        headers_b = {"Authorization": f"Bearer {create_access_token(str(user_b.id))}"}

    try:
        with TestClient(app) as client:
            yield client, TestingSession, user_a, user_b, headers_a, headers_b
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def test_token_validation_and_auth_required(push_env):
    client, _sf, _ua, _ub, headers_a, _hb = push_env

    # All endpoints require authentication
    assert client.get("/api/notifications/status").status_code == 401
    assert client.post(
        "/api/notifications/tokens",
        json={"token": "ExponentPushToken[valid_token_12345]", "platform": "android"},
    ).status_code == 401
    assert client.patch("/api/notifications/preferences", json={"enabled": False}).status_code == 401
    assert client.request(
        "DELETE",
        "/api/notifications/tokens",
        json={"token": "ExponentPushToken[valid_token_12345]"},
    ).status_code == 401

    # Invalid token format rejected
    bad = client.post(
        "/api/notifications/tokens",
        headers=headers_a,
        json={"token": "not-an-expo-token-value", "platform": "android"},
    )
    assert bad.status_code == 422
    assert is_valid_expo_push_token("ExponentPushToken[abc12345_XYZ]") is True
    assert is_valid_expo_push_token("ExpoPushToken[abc12345_XYZ]") is True
    assert is_valid_expo_push_token("fcm-raw-token") is False


def test_token_registration_dedupe_ownership_and_no_leak(push_env):
    client, SessionFactory, user_a, user_b, headers_a, headers_b = push_env
    tok = "ExponentPushToken[device_token_0001]"

    # Register twice for same user -> single row, no raw token in response
    r1 = client.post(
        "/api/notifications/tokens",
        headers=headers_a,
        json={"token": tok, "platform": "android", "enabled": True},
    )
    assert r1.status_code == 200
    body = r1.json()
    assert body == {"registered": True, "enabled": True, "active_devices": 1}
    assert tok not in r1.text

    r2 = client.post(
        "/api/notifications/tokens",
        headers=headers_a,
        json={"token": tok, "platform": "android", "enabled": True},
    )
    assert r2.status_code == 200
    with SessionFactory() as db:
        rows = db.execute(select(PushToken)).scalars().all()
        assert len(rows) == 1
        assert rows[0].user_id == user_a.id

    # User B cannot delete User A's token
    forbidden = client.request(
        "DELETE",
        "/api/notifications/tokens",
        headers=headers_b,
        json={"token": tok},
    )
    assert forbidden.status_code == 403

    # User B's preference update must not affect User A
    client.patch("/api/notifications/preferences", headers=headers_b, json={"enabled": False})
    assert client.get("/api/notifications/status", headers=headers_a).json()["enabled"] is True

    # Account switch on the same device reassigns ownership cleanly without duplicates
    r_switch = client.post(
        "/api/notifications/tokens",
        headers=headers_b,
        json={"token": tok, "platform": "android", "enabled": True},
    )
    assert r_switch.status_code == 200
    with SessionFactory() as db:
        rows = db.execute(select(PushToken)).scalars().all()
        assert len(rows) == 1
        assert rows[0].user_id == user_b.id
    assert client.get("/api/notifications/status", headers=headers_a).json() == {
        "registered": False,
        "enabled": False,
        "active_devices": 0,
    }

    # Owner can disable then remove token
    pref_off = client.patch(
        "/api/notifications/preferences", headers=headers_b, json={"enabled": False}
    )
    assert pref_off.status_code == 200
    assert pref_off.json() == {"registered": True, "enabled": False, "active_devices": 0}

    removed = client.request(
        "DELETE",
        "/api/notifications/tokens",
        headers=headers_b,
        json={"token": tok},
    )
    assert removed.status_code == 200
    assert removed.json() == {"registered": False, "enabled": False, "active_devices": 0}


def test_event_mapping_only_emits_meaningful_events():
    match_live = {
        "id": "demo",
        "cycle_number": 1,
        "status": "live",
        "batting_team": "Mumbai Mavericks",
        "runs": 50,
        "wickets": 1,
        "overs": "5.2",
        "innings": 1,
        "target": None,
        "result": None,
    }

    # Routine balls, fours, sixes must NOT trigger push notifications
    for batter_runs in (0, 1, 2, 3, 4, 6):
        ball = {"seq": 10, "innings": 1, "is_wicket": False, "batter_runs": batter_runs}
        assert build_match_push_events(ball, match_live) == []

    # Wicket triggers wicket event
    wicket_events = build_match_push_events(
        {
            "seq": 11,
            "innings": 1,
            "is_wicket": True,
            "batter": "R. Sharma",
            "dismissed_batter": "R. Sharma",
            "dismissal_type": "caught",
        },
        {**match_live, "wickets": 2},
    )
    assert len(wicket_events) == 1
    assert wicket_events[0].event_type == "wicket"
    assert wicket_events[0].event_key == "wicket:11"
    assert wicket_events[0].data["matchId"] == "demo"

    # Innings break triggers innings_break event
    brk_events = build_match_push_events(
        {"seq": 120, "innings": 1, "is_wicket": False},
        {**match_live, "status": "innings_break", "target": 165, "overs": "20.0"},
    )
    assert [e.event_type for e in brk_events] == ["innings_break"]
    assert brk_events[0].event_key == "innings_break:1"

    # Match completion triggers match_completed event
    done_events = build_match_push_events(
        {"seq": 220, "innings": 2, "is_wicket": False},
        {
            **match_live,
            "status": "completed",
            "innings": 2,
            "result": "Bengaluru Strikers won by 4 wickets",
        },
    )
    assert [e.event_type for e in done_events] == ["match_completed"]
    assert done_events[0].event_key == "match_completed"


def test_dispatch_preferences_idempotency_invalid_tokens_and_failures(push_env):
    client, SessionFactory, _ua, _ub, headers_a, headers_b = push_env
    tok_enabled = "ExponentPushToken[enabled_user_001]"
    tok_disabled = "ExponentPushToken[disabled_user_02]"
    tok_dead = "ExponentPushToken[unregistered_003]"

    client.post(
        "/api/notifications/tokens",
        headers=headers_a,
        json={"token": tok_enabled, "platform": "android", "enabled": True},
    )
    client.post(
        "/api/notifications/tokens",
        headers=headers_b,
        json={"token": tok_disabled, "platform": "android", "enabled": False},
    )
    with SessionFactory() as db:
        from app.services.notifications import register_push_token

        register_push_token(
            db,
            user_id=_ua.id,
            token=tok_dead,
            platform="android",
            enabled=True,
        )

    sent_batches: list[list[dict]] = []

    async def mock_sender(messages):
        sent_batches.append(messages)
        results = []
        for msg in messages:
            if msg["to"] == tok_dead:
                results.append(
                    ExpoPushTicketResult(
                        token=tok_dead,
                        status="error",
                        error_code="DeviceNotRegistered",
                    )
                )
            else:
                results.append(ExpoPushTicketResult(token=msg["to"], status="ok"))
        return results

    notifier = PushNotifier(
        session_factory=SessionFactory,
        enabled=True,
        sender_override=mock_sender,
    )

    wicket_ball = {
        "seq": 25,
        "innings": 1,
        "is_wicket": True,
        "batter": "S. Yadav",
        "dismissed_batter": "S. Yadav",
        "dismissal_type": "bowled",
    }
    match_dict = {
        "id": "demo",
        "cycle_number": 1,
        "status": "live",
        "batting_team": "Mumbai Mavericks",
        "runs": 42,
        "wickets": 2,
        "overs": "4.1",
        "innings": 1,
    }
    events = build_match_push_events(wicket_ball, match_dict)
    assert len(events) == 1

    # First dispatch sends only to enabled+valid tokens (tok_enabled + tok_dead)
    sent_count = asyncio.run(notifier.dispatch_event(events[0]))
    assert sent_count == 1  # tok_enabled succeeded, tok_dead returned DeviceNotRegistered
    assert len(sent_batches) == 1
    recipients = {m["to"] for m in sent_batches[0]}
    assert recipients == {tok_enabled, tok_dead}
    assert tok_disabled not in recipients
    assert sent_batches[0][0]["channelId"] == "match-updates"

    # Duplicate event in same cycle is suppressed cleanly
    dup_count = asyncio.run(notifier.dispatch_event(events[0]))
    assert dup_count == 0
    assert len(sent_batches) == 1

    # Dead token is marked invalid and skipped on subsequent events
    with SessionFactory() as db:
        dead_row = db.execute(
            select(PushToken).where(PushToken.token == tok_dead)
        ).scalar_one()
        assert dead_row.is_valid is False
        assert dead_row.last_error_code == "DeviceNotRegistered"
        sentinel_rows = db.execute(select(PushNotificationEvent)).scalars().all()
        assert len(sentinel_rows) == 1

    # Next wicket dispatches only to tok_enabled
    ev2 = build_match_push_events({**wicket_ball, "seq": 26}, match_dict)[0]
    sent_count_2 = asyncio.run(notifier.dispatch_event(ev2))
    assert sent_count_2 == 1
    assert {m["to"] for m in sent_batches[1]} == {tok_enabled}

    # Provider failure never crashes dispatcher
    async def failing_sender(_messages):
        raise RuntimeError("Simulated Expo Push HTTP 500")

    failing_notifier = PushNotifier(
        session_factory=SessionFactory,
        enabled=True,
        sender_override=failing_sender,
    )
    ev3 = build_match_push_events({**wicket_ball, "seq": 27}, match_dict)[0]
    assert asyncio.run(failing_notifier.dispatch_event(ev3)) == 0


def test_alembic_0006_upgrade_downgrade_upgrade(tmp_path):
    db_file = tmp_path / "mig_0006.sqlite3"
    db_url = f"sqlite:///{db_file.as_posix()}"

    for cmd in (
        ["upgrade", "head"],
        ["downgrade", "0005_add_innings_summaries"],
        ["upgrade", "head"],
    ):
        proc = subprocess.run(
            [sys.executable, "-m", "alembic", "-x", f"db_url={db_url}", *cmd],
            cwd=str(BACKEND_DIR),
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, f"alembic {cmd} failed:\n{proc.stdout}\n{proc.stderr}"
