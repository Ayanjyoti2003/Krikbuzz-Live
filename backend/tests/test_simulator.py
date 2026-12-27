import asyncio

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models.match import MatchStatus
from app.services.match_service import get_balls_since, get_match
from app.services.simulator import DemoSimulator, generate_deterministic_delivery
from app.services.ws_hub import MatchWebSocketHub


def make_sqlite_factory():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    return engine, sessionmaker(bind=engine, autoflush=False, autocommit=False)


def test_deterministic_delivery_generation():
    d1 = generate_deterministic_delivery(
        seed=42, cycle_number=1, next_seq=7, innings=1, wickets=1, legal_balls=6,
        batting_team="Team A", team_a="Team A",
    )
    d2 = generate_deterministic_delivery(
        seed=42, cycle_number=1, next_seq=7, innings=1, wickets=1, legal_balls=6,
        batting_team="Team A", team_a="Team A",
    )
    assert d1 == d2


def test_simulator_no_duplicate_tasks_and_clean_stop():
    async def run():
        engine, factory = make_sqlite_factory()
        hub = MatchWebSocketHub()
        sim = DemoSimulator(
            session_factory=factory,
            hub=hub,
            match_id="demo",
            total_overs=1,
            interval_seconds=60.0,
        )
        try:
            first = await sim.start()
            second = await sim.start()
            assert first is True
            assert second is False
            assert sim.is_running is True
        finally:
            await sim.stop()
            assert sim.is_running is False
            await hub.shutdown()
            engine.dispose()

    asyncio.run(run())


def test_simulator_persists_before_broadcast_and_survives_failures():
    async def run():
        engine, factory = make_sqlite_factory()
        published: list[dict] = []

        class SpyHub(MatchWebSocketHub):
            def __init__(self):
                super().__init__()
                self.fail_next = False

            async def publish(self, match_id: str, event: dict) -> int:
                # Verify row is ALREADY committed in DB before broadcast fires.
                if event.get("type") == "ball":
                    check = factory()
                    try:
                        balls = get_balls_since(check, match_id, since=event["seq"] - 1)
                        assert len(balls) == 1 and balls[0]["seq"] == event["seq"]
                    finally:
                        check.close()
                if self.fail_next:
                    self.fail_next = False
                    raise RuntimeError("Broadcast failure")
                published.append(event)
                return 1

        hub = SpyHub()
        sim = DemoSimulator(
            session_factory=factory,
            hub=hub,
            match_id="demo",
            total_overs=1,
            interval_seconds=0.01,
            seed=99,
        )

        # Normal persist-then-broadcast step
        r1 = await sim.step_once()
        assert r1 is not None and r1.kind == "ball"
        assert len(published) == 1

        # Simulate transient broadcast failure — must NOT crash simulator
        hub.fail_next = True
        r2 = await sim.step_once()
        assert r2 is not None and r2.kind == "ball"
        assert r2.event["seq"] == 2

        # Simulate transient DB failure — must NOT broadcast
        original_persist = sim._persist_next_step
        def boom():
            raise RuntimeError("Transient DB error")
        sim._persist_next_step = boom  # type: ignore[method-assign]
        r_fail = await sim.step_once()
        assert r_fail is None
        assert len(published) == 1  # nothing new broadcasted

        # Recover cleanly on next step
        sim._persist_next_step = original_persist  # type: ignore[method-assign]
        r3 = await sim.step_once()
        assert r3 is not None and r3.event["seq"] == 3

        engine.dispose()

    asyncio.run(run())


def test_simulator_completes_match_and_restarts_new_cycle():
    async def run():
        engine, factory = make_sqlite_factory()
        hub = MatchWebSocketHub()
        sim = DemoSimulator(
            session_factory=factory,
            hub=hub,
            match_id="demo",
            total_overs=1,
            interval_seconds=0.01,
            seed=7,
        )
        saw_innings_break = False
        saw_completed = False
        saw_cycle_2 = False

        for _ in range(60):
            await sim.step_once()
            db = factory()
            try:
                m = get_match(db, "demo")
            finally:
                db.close()
            if m["status"] == MatchStatus.INNINGS_BREAK.value:
                saw_innings_break = True
            if m["status"] == MatchStatus.COMPLETED.value:
                saw_completed = True
            if m["cycle_number"] >= 2:
                saw_cycle_2 = True
                break

        assert saw_innings_break is True
        assert saw_completed is True
        assert saw_cycle_2 is True

        db = factory()
        try:
            balls = get_balls_since(db, "demo", since=0)
            seqs = [b["seq"] for b in balls]
            assert seqs == list(range(1, len(seqs) + 1))
        finally:
            db.close()
            engine.dispose()

    asyncio.run(run())
