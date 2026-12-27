import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.security import create_access_token, hash_password
from app.database import Base, get_db
from app.main import app
from app.models.user import User
from app.services.ai_provider import AITimeoutError
from app.services.chat import SlidingWindowRateLimiter
from app.services.match_service import ensure_match
from app.services.ws_hub import MatchWebSocketHub


class MockModerationProvider:
    def __init__(self, allowed: bool = True, reason: str = "Safe", error: Exception | None = None):
        self.allowed = allowed
        self.reason = reason
        self.error = error

    @property
    def is_configured(self) -> bool:
        return True

    @property
    def model_name(self) -> str:
        return "mock-mod"

    async def complete(self, system_prompt, user_prompt, **kwargs) -> str:
        if self.error is not None:
            raise self.error
        return json.dumps(
            {
                "allowed": self.allowed,
                "reason": self.reason,
                "categories": [] if self.allowed else ["abuse"],
            }
        )


@pytest.fixture()
def chat_env():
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
    app.state.chat_rate_limiter = SlidingWindowRateLimiter(max_messages=5, window_seconds=10.0)
    app.state.ai_provider = MockModerationProvider(allowed=True)

    db = factory()
    try:
        ensure_match(db, "demo", "Team A", "Team B", total_overs=5)
        user = User(name="Fan One", email="fan1@example.com", password_hash=hash_password("Pass12345"))
        db.add(user)
        db.commit()
        db.refresh(user)
        token = create_access_token(str(user.id))
    finally:
        db.close()

    client = TestClient(app)
    try:
        yield client, factory, token
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def test_chat_requires_auth_persists_and_broadcasts_ws(chat_env):
    client, _, token = chat_env
    headers = {"Authorization": f"Bearer {token}"}

    # Unauthenticated rejected
    assert client.post("/api/matches/demo/chat", json={"message": "Go team!"}).status_code == 401

    # Empty message rejected
    assert client.post("/api/matches/demo/chat", json={"message": "   "}, headers=headers).status_code == 422

    # Connect WS client and receive live chat event
    with client.websocket_connect("/ws?matchId=demo&since=0") as ws:
        r = client.post("/api/matches/demo/chat", json={"message": "What a boundary!"}, headers=headers)
        assert r.status_code == 200
        body = r.json()
        assert body["user_name"] == "Fan One"
        assert body["message"] == "What a boundary!"
        assert "email" not in body
        assert "password_hash" not in body

        ws_msg = ws.receive_json()
        assert ws_msg["type"] == "chat"
        assert ws_msg["message"] == "What a boundary!"
        assert ws_msg["user_name"] == "Fan One"
        assert "email" not in ws_msg

    # Persisted chat history retrieval
    hist = client.get("/api/matches/demo/chat")
    assert hist.status_code == 200
    assert len(hist.json()["messages"]) == 1
    assert hist.json()["messages"][0]["message"] == "What a boundary!"


def test_chat_moderation_rejection_422_and_fail_closed_503(chat_env):
    client, _, token = chat_env
    headers = {"Authorization": f"Bearer {token}"}

    # Abusive message blocked with 422 and NEVER persisted.
    app.state.ai_provider = MockModerationProvider(allowed=False, reason="Abusive threat")
    r_bad = client.post("/api/matches/demo/chat", json={"message": "hate speech threat"}, headers=headers)
    assert r_bad.status_code == 422
    assert client.get("/api/matches/demo/chat").json()["messages"] == []

    # Provider timeout fails closed (503) and NEVER persists.
    app.state.ai_provider = MockModerationProvider(error=AITimeoutError("Groq timeout"))
    r_down = client.post("/api/matches/demo/chat", json={"message": "Normal cheer"}, headers=headers)
    assert r_down.status_code == 503
    assert client.get("/api/matches/demo/chat").json()["messages"] == []


def test_chat_rate_limit_five_per_ten_seconds(chat_env):
    client, _, token = chat_env
    headers = {"Authorization": f"Bearer {token}"}

    for i in range(5):
        r = client.post("/api/matches/demo/chat", json={"message": f"Cheer {i}"}, headers=headers)
        assert r.status_code == 200, r.text

    r6 = client.post("/api/matches/demo/chat", json={"message": "Too fast!"}, headers=headers)
    assert r6.status_code == 429
    assert len(client.get("/api/matches/demo/chat").json()["messages"]) == 5


def test_two_independent_accounts_can_send_moderated_chat(chat_env):
    client, factory, token1 = chat_env
    db = factory()
    try:
        user2 = User(
            name="Fan Two",
            email="fan2@example.com",
            password_hash=hash_password("Pass12345"),
        )
        db.add(user2)
        db.commit()
        db.refresh(user2)
        token2 = create_access_token(str(user2.id))
    finally:
        db.close()

    r1 = client.post(
        "/api/matches/demo/chat",
        json={"message": "Great innings from Mumbai!"},
        headers={"Authorization": f"Bearer {token1}"},
    )
    r2 = client.post(
        "/api/matches/demo/chat",
        json={"message": "Come on Bengaluru!"},
        headers={"Authorization": f"Bearer {token2}"},
    )
    assert r1.status_code == 200, r1.text
    assert r2.status_code == 200, r2.text
    assert r1.json()["user_id"] != r2.json()["user_id"]
    msgs = client.get("/api/matches/demo/chat").json()["messages"]
    assert [m["user_name"] for m in msgs] == ["Fan One", "Fan Two"]
