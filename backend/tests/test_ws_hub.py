import asyncio

import pytest

from app.services.ws_hub import MatchWebSocketHub


class FakeWebSocket:
    def __init__(self, fail_on_seq: int | None = None, delay: float = 0.0):
        self.messages: list[dict] = []
        self.fail_on_seq = fail_on_seq
        self.delay = delay

    async def send_json(self, data: dict) -> None:
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.fail_on_seq is not None and data.get("seq") == self.fail_on_seq:
            raise RuntimeError("Simulated client disconnect")
        self.messages.append(data)


def ball_event(seq: int, match_id: str = "demo") -> dict:
    return {
        "type": "ball",
        "seq": seq,
        "match_id": match_id,
        "innings": 1,
    }


def test_multiple_clients_receive_ordered_events():
    async def run():
        hub = MatchWebSocketHub()
        ws1, ws2 = FakeWebSocket(), FakeWebSocket()

        async def empty_history():
            return []

        c1 = await hub.register_and_replay("demo", ws1, since=0, fetch_history=empty_history)
        c2 = await hub.register_and_replay("demo", ws2, since=0, fetch_history=empty_history)

        for seq in range(1, 6):
            await hub.publish("demo", ball_event(seq))

        await hub.wait_until_drained(c1)
        await hub.wait_until_drained(c2)

        assert [m["seq"] for m in ws1.messages] == [1, 2, 3, 4, 5]
        assert [m["seq"] for m in ws2.messages] == [1, 2, 3, 4, 5]
        await hub.shutdown()

    asyncio.run(run())


def test_replay_live_transition_zero_gaps_zero_duplicates():
    async def run():
        hub = MatchWebSocketHub()
        ws = FakeWebSocket()
        entered_fetch = asyncio.Event()
        release_fetch = asyncio.Event()

        async def overlapping_history():
            entered_fetch.set()
            await release_fetch.wait()
            # Intentionally overlaps with live seq=4 while missing seq=5, 6.
            return [ball_event(2), ball_event(3), ball_event(4)]

        register_task = asyncio.create_task(
            hub.register_and_replay("demo", ws, since=1, fetch_history=overlapping_history)
        )
        await entered_fetch.wait()

        # Publish live events while the client's DB replay query is still in flight.
        await hub.publish("demo", ball_event(4))
        await hub.publish("demo", ball_event(5))
        await hub.publish("demo", ball_event(6))

        release_fetch.set()
        sub = await register_task

        # Publish another live event right after replay completes.
        await hub.publish("demo", ball_event(7))
        await hub.wait_until_drained(sub)

        assert [m["seq"] for m in ws.messages] == [2, 3, 4, 5, 6, 7]
        await hub.shutdown()

    asyncio.run(run())


def test_client_failure_is_isolated():
    async def run():
        hub = MatchWebSocketHub()
        healthy = FakeWebSocket()
        broken = FakeWebSocket(fail_on_seq=2)

        async def empty_history():
            return []

        c_ok = await hub.register_and_replay("demo", healthy, since=0, fetch_history=empty_history)
        await hub.register_and_replay("demo", broken, since=0, fetch_history=empty_history)

        for seq in (1, 2, 3, 4):
            await hub.publish("demo", ball_event(seq))
            await asyncio.sleep(0.01)

        await hub.wait_until_drained(c_ok)

        assert [m["seq"] for m in healthy.messages] == [1, 2, 3, 4]
        assert [m["seq"] for m in broken.messages] == [1]
        assert await hub.client_count("demo") == 1
        await hub.shutdown()

    asyncio.run(run())


def test_slow_client_overflow_is_isolated():
    async def run():
        hub = MatchWebSocketHub(max_pending_messages=2, send_timeout_seconds=1.0)
        healthy = FakeWebSocket()
        slow = FakeWebSocket(delay=0.5)

        async def empty_history():
            return []

        c_ok = await hub.register_and_replay("demo", healthy, since=0, fetch_history=empty_history)
        await hub.register_and_replay("demo", slow, since=0, fetch_history=empty_history)

        for seq in range(1, 8):
            await hub.publish("demo", ball_event(seq))
            await asyncio.sleep(0.01)

        await hub.wait_until_drained(c_ok)
        assert [m["seq"] for m in healthy.messages] == list(range(1, 8))
        assert await hub.client_count("demo") == 1
        await hub.shutdown()

    asyncio.run(run())
