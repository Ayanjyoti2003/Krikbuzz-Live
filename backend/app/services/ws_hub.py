"""Ordered per-match WebSocket hub with race-free replay/live transition.

Concurrency strategy (eliminates both missed and duplicate deliveries):

1. Every ``match_id`` owns a ``MatchChannel`` protected by an ``asyncio.Lock``.
   The lock is held **only** for fast in-memory operations — never during
   database queries or WebSocket network I/O.
2. Each connected client owns an isolated ``asyncio.Queue`` and a dedicated
   ``sender_task`` that drains messages sequentially with a send timeout.
   A slow, stalling, or broken client can never block the hub or other clients.
3. On reconnect with ``since=N``:
   a. Acquire ``channel.lock`` and register the client in ``replaying=True``
      mode. From this instant onward, any newly published live events for this
      match are appended to ``client.replay_buffer`` (not dropped, not sent yet).
   b. Release ``channel.lock`` and fetch all persisted balls with ``seq > N``
      in ascending order from the database (via ``asyncio.to_thread``).
   c. Acquire ``channel.lock`` again, merge ``history`` followed by
      ``client.replay_buffer`` into ``client.queue`` while filtering ball events
      strictly by ``seq > client.last_sent_seq``, clear ``replay_buffer``,
      flip ``replaying=False``, and start ``client.sender_task``.

Proof of correctness:
- A ball committed *before* step (b)'s snapshot appears in ``history``. If it
  also appeared in ``replay_buffer``, the ``seq > client.last_sent_seq`` filter
  drops the duplicate.
- A ball committed *after* step (b)'s snapshot cannot be in ``history``, but
  because the client was already registered in step (a), it is captured in
  ``replay_buffer`` and delivered strictly after ``history``.
- Therefore, assuming writers publish committed balls in ascending sequence
  order (guaranteed by our single-writer demo simulator and ``FOR UPDATE`` row
  locking), every client observes a strictly ascending, gap-free, duplicate-free
  stream across the replay/live boundary.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

logger = logging.getLogger(__name__)


class WebSocketLike(Protocol):
    """Minimal async interface required from a WebSocket connection."""

    async def send_json(self, data: Any) -> None: ...


FetchHistoryFn = Callable[[], Awaitable[list[dict[str, Any]]]]


@dataclass
class ClientSubscription:
    client_id: str
    match_id: str
    websocket: WebSocketLike
    last_sent_seq: int
    replaying: bool = True
    closed: bool = False
    replay_buffer: list[dict[str, Any]] = field(default_factory=list)
    queue: asyncio.Queue[dict[str, Any] | None] = field(default_factory=asyncio.Queue)
    sender_task: asyncio.Task[None] | None = None


@dataclass
class MatchChannel:
    match_id: str
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    clients: dict[str, ClientSubscription] = field(default_factory=dict)
    last_published_seq: int = 0


class MatchWebSocketHub:
    """In-memory per-match ordered broadcast hub with replay synchronization."""

    def __init__(
        self,
        max_pending_messages: int = 1000,
        send_timeout_seconds: float = 5.0,
    ) -> None:
        self._channels: dict[str, MatchChannel] = {}
        self._channels_lock = asyncio.Lock()
        self._max_pending = max_pending_messages
        self._send_timeout = send_timeout_seconds

    async def _get_channel(self, match_id: str) -> MatchChannel:
        async with self._channels_lock:
            channel = self._channels.get(match_id)
            if channel is None:
                channel = MatchChannel(match_id=match_id)
                self._channels[match_id] = channel
            return channel

    def _enqueue_deduped(
        self,
        client: ClientSubscription,
        event: dict[str, Any],
    ) -> bool:
        """Enqueue ``event`` onto ``client.queue`` enforcing monotonic ball seq."""
        if event.get("type") == "ball":
            seq = event.get("seq")
            if not isinstance(seq, int):
                return False
            if seq <= client.last_sent_seq:
                return False
            client.last_sent_seq = seq
        client.queue.put_nowait(event)
        return True

    async def _sender_loop(
        self,
        channel: MatchChannel,
        client: ClientSubscription,
    ) -> None:
        """Drain a single client's outbound queue sequentially."""
        try:
            while True:
                event = await client.queue.get()
                if event is None:
                    return
                await asyncio.wait_for(
                    client.websocket.send_json(event),
                    timeout=self._send_timeout,
                )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning(
                "Disconnecting WS client %s on match %s due to send failure: %s",
                client.client_id,
                channel.match_id,
                exc,
            )
            await self.disconnect(client)

    async def register_and_replay(
        self,
        match_id: str,
        websocket: WebSocketLike,
        since: int,
        fetch_history: FetchHistoryFn,
    ) -> ClientSubscription:
        """Register a client, replay missed events, and transition to live delivery."""
        if since < 0:
            raise ValueError("since must be >= 0")

        channel = await self._get_channel(match_id)
        client = ClientSubscription(
            client_id=uuid.uuid4().hex,
            match_id=match_id,
            websocket=websocket,
            last_sent_seq=since,
            replaying=True,
        )

        # Phase 1: Register BEFORE reading history so no concurrent publish is missed.
        async with channel.lock:
            channel.clients[client.client_id] = client

        try:
            # Phase 2: Query database outside channel.lock (non-blocking for hub).
            history = await fetch_history()
            # Ensure ascending sequence order defensively.
            history_sorted = sorted(
                history,
                key=lambda item: item["seq"] if item.get("type") == "ball" else 0,
            )
        except Exception:
            await self.disconnect(client)
            raise

        # Phase 3: Merge history + buffered live events atomically and go live.
        async with channel.lock:
            if client.closed or client.client_id not in channel.clients:
                return client

            for event in history_sorted:
                self._enqueue_deduped(client, event)

            for event in client.replay_buffer:
                self._enqueue_deduped(client, event)

            client.replay_buffer.clear()
            client.replaying = False
            client.sender_task = asyncio.create_task(
                self._sender_loop(channel, client),
                name=f"ws-sender-{match_id}-{client.client_id[:8]}",
            )

        return client

    async def disconnect(self, client: ClientSubscription) -> None:
        """Idempotently remove a client and cancel its sender task."""
        channel = await self._get_channel(client.match_id)
        task: asyncio.Task[None] | None = None
        async with channel.lock:
            if client.closed:
                return
            client.closed = True
            channel.clients.pop(client.client_id, None)
            client.replay_buffer.clear()
            task = client.sender_task
            client.sender_task = None

        if task is not None and task is not asyncio.current_task():
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass

    async def publish(self, match_id: str, event: dict[str, Any]) -> int:
        """Publish an already-persisted event to every client on ``match_id``.

        Returns the number of clients the event was accepted for (either queued
        for live send or buffered during replay). Slow/overflowed live clients
        are isolated and disconnected without affecting healthy subscribers.
        """
        channel = await self._get_channel(match_id)
        overflowed: list[ClientSubscription] = []
        accepted = 0

        async with channel.lock:
            if event.get("type") == "ball":
                seq = event.get("seq")
                if isinstance(seq, int):
                    if seq > channel.last_published_seq:
                        channel.last_published_seq = seq

            for client in list(channel.clients.values()):
                if client.closed:
                    continue
                if client.replaying:
                    client.replay_buffer.append(event)
                    accepted += 1
                    continue

                if client.queue.qsize() >= self._max_pending:
                    overflowed.append(client)
                    continue

                try:
                    if self._enqueue_deduped(client, event):
                        accepted += 1
                except Exception as exc:
                    logger.warning(
                        "Failed to enqueue event for WS client %s: %s",
                        client.client_id,
                        exc,
                    )
                    overflowed.append(client)

        for client in overflowed:
            logger.warning(
                "Disconnecting slow WS client %s on match %s (queue limit %d reached)",
                client.client_id,
                match_id,
                self._max_pending,
            )
            await self.disconnect(client)

        return accepted

    async def client_count(self, match_id: str) -> int:
        channel = await self._get_channel(match_id)
        async with channel.lock:
            return len(channel.clients)

    async def wait_until_drained(self, client: ClientSubscription, timeout: float = 2.0) -> None:
        """Wait until all currently queued messages for ``client`` have been sent."""
        deadline = asyncio.get_running_loop().time() + timeout
        while not client.closed and not client.queue.empty():
            if asyncio.get_running_loop().time() >= deadline:
                raise TimeoutError(f"Client {client.client_id} queue did not drain in time")
            await asyncio.sleep(0.005)

    async def shutdown(self) -> None:
        """Gracefully stop all client sender tasks and clear channels."""
        async with self._channels_lock:
            channels = list(self._channels.values())

        for channel in channels:
            async with channel.lock:
                clients = list(channel.clients.values())
            for client in clients:
                await self.disconnect(client)
