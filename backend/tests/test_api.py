import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.websockets import WebSocketDisconnect

from app.core.security import create_access_token
from app.database import Base, get_db
from app.main import app
from app.services.match_service import ensure_match, record_delivery
from app.services.scoring import DeliveryInput
from app.services.ws_hub import MatchWebSocketHub


@pytest.fixture()
def api_client():
    # StaticPool shares one in-memory SQLite DB across HTTP/WS threads in TestClient.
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
    app.state.ws_hub = MatchWebSocketHub()

    # Seed demo match with 3 persisted deliveries.
    db = factory()
    try:
        ensure_match(db, "demo", "Team A", "Team B", total_overs=2)
        for runs in (0, 4, 1):
            record_delivery(db, "demo", DeliveryInput(batter="A1", bowler="B1", batter_runs=runs))
    finally:
        db.close()

    # Intentionally skip lifespan so tests do not touch Supabase or spawn background loops.
    client = TestClient(app)
    try:
        yield client, factory
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def test_health_preserved(api_client):
    client, _ = api_client
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}


def test_matches_and_balls_rest_endpoints(api_client):
    client, _ = api_client

    r = client.get("/api/matches")
    assert r.status_code == 200
    matches = r.json()
    assert len(matches) == 1
    assert matches[0]["id"] == "demo"
    assert matches[0]["runs"] == 5
    assert matches[0]["legal_balls"] == 3
    assert matches[0]["overs"] == "0.3"
    assert matches[0]["last_seq"] == 3

    r_detail = client.get("/api/matches/demo")
    assert r_detail.status_code == 200
    assert r_detail.json()["id"] == "demo"

    assert client.get("/api/matches/missing").status_code == 404

    r_balls = client.get("/api/matches/demo/balls?since=0")
    assert r_balls.status_code == 200
    balls = r_balls.json()["balls"]
    assert [b["seq"] for b in balls] == [1, 2, 3]
    assert [b["total_runs"] for b in balls] == [0, 4, 1]

    r_since = client.get("/api/matches/demo/balls?since=1")
    assert r_since.status_code == 200
    assert [b["seq"] for b in r_since.json()["balls"]] == [2, 3]

    assert client.get("/api/matches/demo/balls?since=-1").status_code == 422
    assert client.get("/api/matches/missing/balls?since=0").status_code == 404


def test_websocket_replay_and_validation(api_client):
    client, _ = api_client

    with client.websocket_connect("/ws?matchId=demo&since=1") as ws:
        m1 = ws.receive_json()
        m2 = ws.receive_json()
        assert m1["type"] == "ball" and m1["seq"] == 2 and m1["match_id"] == "demo" and m1["innings"] == 1
        assert m2["type"] == "ball" and m2["seq"] == 3 and m2["total_runs"] == 1

    # Invalid matchId rejected
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect("/ws?matchId=does-not-exist&since=0"):
            pass
    assert exc_info.value.code == 1008

    # Negative since rejected
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect("/ws?matchId=demo&since=-5"):
            pass
    assert exc_info.value.code == 1008

    # Invalid JWT token rejected even when WS_REQUIRE_AUTH=False
    bad_token = create_access_token("not-a-valid-uuid")
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect(f"/ws?matchId=demo&since=0&token={bad_token}"):
            pass
    assert exc_info.value.code == 1008


def test_phase1_auth_preserved_and_ws_accepts_valid_jwt(api_client):
    client, _ = api_client
    signup_payload = {
        "name": "Demo Fan",
        "email": "fan@example.com",
        "password": "TestPassword123",
        "role": "admin",
    }
    r = client.post("/api/auth/signup", json=signup_payload)
    assert r.status_code == 200
    body = r.json()
    assert body["user"]["role"] == "fan"
    token = body["token"]

    assert client.post("/api/auth/signup", json=signup_payload).status_code == 409
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "fan@example.com", "password": "TestPassword123"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "fan@example.com", "password": "WrongPassword"},
        ).status_code
        == 401
    )

    with client.websocket_connect(f"/ws?matchId=demo&since=2&token={token}") as ws:
        msg = ws.receive_json()
        assert msg["type"] == "ball" and msg["seq"] == 3

