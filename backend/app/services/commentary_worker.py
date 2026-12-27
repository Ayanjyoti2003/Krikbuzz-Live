"""Asynchronous priority-queued worker for hybrid deterministic + AI commentary.

Key guarantees:
- Every delivery receives immediate deterministic commentary (``build_fallback_commentary``).
- AI commentary runs ONLY asynchronously for classified significant events
  (wickets, innings/match transitions, boundaries, milestones, over summaries,
  and close chase situations) through the Stage 3 ``AIGateway``.
- Routine deliveries (dots, singles, doubles, triples, ordinary extras) never
  trigger an AI request under ``highlights`` mode.
- Bounded priority queue preserves wickets and match-ending events when full by
  evicting lower-priority queued work first.
- Deduplicates by ``match_id:cycle_number:seq`` and verifies ``ball.seq`` and
  ``ball.cycle_number`` before persisting to ``ball_commentaries``.
- Preserves existing ``ball_commentaries.source`` constraint (``'groq' | 'fallback'``)
  without a migration; stores exact ``provider:model`` in ``ball_commentaries.model``.
- Backwards compatible with direct ``ai_provider`` overrides used in tests.
"""

from __future__ import annotations

import asyncio
import heapq
import json
import logging
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from enum import IntEnum
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.features import BallCommentary, CommentarySource
from app.models.match import Ball
from app.services.ai.gateway import AIGateway, AIGatewayError, GatewayRequest
from app.services.ai.task_router import CommentaryDedupCache
from app.services.ai_provider import AIProvider, AIProviderError
from app.services.ws_hub import MatchWebSocketHub

logger = logging.getLogger(__name__)

COMMENTARY_SYSTEM_PROMPT = (
    "You are a concise cricket commentator. Write ONE or TWO short, natural "
    "broadcast sentences (max 32 words) describing ONLY the delivery provided "
    "in the JSON input. Avoid repetitive phrases and hype. "
    "Rules: Use only the exact players, runs, extras, wicket, and score provided. "
    "Never invent career stats, strike rates, partnerships, weather, venue details, "
    "or future outcomes."
)


class CommentaryPriority(IntEnum):
    NORMAL = 0      # Deterministic only
    MEDIUM = 1      # End of over, close chase situation
    HIGH = 2        # Four, six, verified milestone
    HIGHEST = 3     # Wicket, innings completion, match completion


@dataclass(frozen=True)
class CommentaryJob:
    ball_dict: dict[str, Any]
    match_dict: dict[str, Any]
    priority: CommentaryPriority = CommentaryPriority.NORMAL
    event_label: str = "routine"


def build_fallback_commentary(ball_dict: dict[str, Any]) -> str:
    """Create deterministic commentary strictly from verified delivery facts."""
    bowler = ball_dict["bowler"]
    batter = ball_dict["batter"]
    over_display = ball_dict["over_display"]
    extra_type = ball_dict.get("extra_type")
    batter_runs = ball_dict["batter_runs"]
    extras = ball_dict["extras"]

    if ball_dict["is_wicket"]:
        dismissal = ball_dict.get("dismissal_type") or "out"
        return f"{over_display}: WICKET! {bowler} dismisses {batter} ({dismissal})."
    if extra_type == "wide":
        return f"{over_display}: {bowler} to {batter}, wide ball ({extras} extra)."
    if extra_type == "no_ball":
        if batter_runs > 0:
            return (
                f"{over_display}: {bowler} to {batter}, NO BALL plus {batter_runs} "
                f"run(s) off the bat ({ball_dict['total_runs']} total)."
            )
        return f"{over_display}: {bowler} to {batter}, NO BALL ({extras} extra)."
    if extra_type == "bye":
        return f"{over_display}: {bowler} to {batter}, {extras} bye(s)."
    if extra_type == "leg_bye":
        return f"{over_display}: {bowler} to {batter}, {extras} leg bye(s)."
    if batter_runs == 0:
        return f"{over_display}: {bowler} to {batter}, dot ball."
    if batter_runs == 4:
        return f"{over_display}: {bowler} to {batter}, FOUR runs off the bat."
    if batter_runs == 6:
        return f"{over_display}: {bowler} to {batter}, SIX runs off the bat."
    noun = "run" if batter_runs == 1 else "runs"
    return f"{over_display}: {bowler} to {batter}, {batter_runs} {noun}."


def _is_team_milestone_crossed(ball_dict: dict[str, Any], match_dict: dict[str, Any]) -> bool:
    """Detect team 50/100/150/200/250 milestones strictly from actual runs."""
    total_runs = int(ball_dict.get("total_runs") or 0)
    score_after = int(match_dict.get("runs") or 0)
    if total_runs <= 0 or score_after < 50:
        return False
    score_before = score_after - total_runs
    return (score_before // 50) < (score_after // 50)


def _is_close_chase(match_dict: dict[str, Any]) -> bool:
    if match_dict.get("innings") != 2 or match_dict.get("status") != "live":
        return False
    target = match_dict.get("target")
    if target is None:
        return False
    runs_needed = int(target) - int(match_dict.get("runs") or 0)
    balls_left = int(match_dict.get("total_overs") or 20) * 6 - int(
        match_dict.get("legal_balls") or 0
    )
    return 0 < runs_needed <= 18 and 0 < balls_left <= 18


def classify_commentary_event(
    ball_dict: dict[str, Any],
    match_dict: dict[str, Any],
) -> tuple[CommentaryPriority, str]:
    """Classify a delivery strictly from authoritative ball and match fields."""
    status = match_dict.get("status")
    if status == "completed":
        return CommentaryPriority.HIGHEST, "match_completed"
    if status == "innings_break":
        return CommentaryPriority.HIGHEST, "innings_completed"
    if ball_dict.get("is_wicket"):
        return CommentaryPriority.HIGHEST, "wicket"

    batter_runs = int(ball_dict.get("batter_runs") or 0)
    if batter_runs == 6:
        return CommentaryPriority.HIGH, "six"
    if batter_runs == 4:
        return CommentaryPriority.HIGH, "four"
    if _is_team_milestone_crossed(ball_dict, match_dict):
        return CommentaryPriority.HIGH, "team_milestone"

    legal_balls = int(match_dict.get("legal_balls") or 0)
    if ball_dict.get("is_legal_delivery") and legal_balls > 0 and legal_balls % 6 == 0:
        return CommentaryPriority.MEDIUM, "end_of_over"
    if _is_close_chase(match_dict):
        return CommentaryPriority.MEDIUM, "close_chase"

    return CommentaryPriority.NORMAL, "routine"


def should_generate_ai_commentary(
    ball_dict: dict[str, Any],
    match_dict: dict[str, Any],
    mode: str = "highlights",
    routine_sample_every: int = 0,
) -> bool:
    """Decide whether a delivery warrants an AI commentary call under ``mode``."""
    normalized_mode = (mode or "highlights").strip().lower()
    if normalized_mode == "off":
        return False
    if normalized_mode == "all":
        return True

    priority, _ = classify_commentary_event(ball_dict, match_dict)
    if priority >= CommentaryPriority.MEDIUM:
        return True
    if routine_sample_every > 0 and ball_dict.get("seq", 0) % routine_sample_every == 0:
        return True
    return False


def _build_user_payload(
    ball_dict: dict[str, Any],
    match_dict: dict[str, Any],
    event_label: str,
) -> str:
    payload = {
        "event": event_label,
        "over": ball_dict["over_display"],
        "innings": ball_dict["innings"],
        "batter": ball_dict["batter"],
        "bowler": ball_dict["bowler"],
        "batter_runs": ball_dict["batter_runs"],
        "extras": ball_dict["extras"],
        "extra_type": ball_dict["extra_type"],
        "total_runs": ball_dict["total_runs"],
        "is_wicket": ball_dict["is_wicket"],
        "dismissal_type": ball_dict["dismissal_type"],
        "is_legal_delivery": ball_dict["is_legal_delivery"],
        "batting_team": match_dict["batting_team"],
        "score_after_ball": f"{match_dict['runs']}/{match_dict['wickets']}",
        "overs_after_ball": match_dict["overs"],
        "target": match_dict.get("target"),
    }
    return json.dumps(payload)


def _persist_commentary_sync(
    session_factory: Callable[[], Session],
    ball_id_str: str,
    match_id: str,
    cycle_number: int | None,
    seq: int,
    commentary: str,
    source: CommentarySource,
    model: str | None,
) -> dict[str, Any]:
    db = session_factory()
    try:
        ball_uuid = uuid.UUID(ball_id_str)
        # Verify the target ball matches match_id, seq, and cycle_number.
        ball_row = db.get(Ball, ball_uuid)
        if ball_row is not None:
            if (
                ball_row.match_id != match_id
                or ball_row.seq != seq
                or (cycle_number is not None and ball_row.cycle_number != cycle_number)
            ):
                raise ValueError(
                    f"Commentary target mismatch for ball={ball_id_str} "
                    f"(expected {match_id}:c{cycle_number}:#{seq})"
                )

        existing = db.execute(
            select(BallCommentary).where(BallCommentary.ball_id == ball_uuid)
        ).scalar_one_or_none()
        if existing is not None:
            return {
                "id": str(existing.id),
                "ball_id": str(existing.ball_id),
                "match_id": existing.match_id,
                "seq": existing.seq,
                "commentary": existing.commentary,
                "source": existing.source,
                "model": existing.model,
                "created_at": existing.created_at.isoformat(),
            }

        row = BallCommentary(
            ball_id=ball_uuid,
            match_id=match_id,
            seq=seq,
            commentary=commentary[:1000],
            source=source.value,
            model=model[:100] if model else None,
            created_at=datetime.now(timezone.utc),
        )
        db.add(row)
        try:
            db.commit()
            db.refresh(row)
        except IntegrityError:
            db.rollback()
            row = db.execute(
                select(BallCommentary).where(BallCommentary.ball_id == ball_uuid)
            ).scalar_one()

        return {
            "id": str(row.id),
            "ball_id": str(row.ball_id),
            "match_id": row.match_id,
            "seq": row.seq,
            "commentary": row.commentary,
            "source": row.source,
            "model": row.model,
            "created_at": row.created_at.isoformat(),
        }
    finally:
        db.close()


class PriorityCommentaryQueue:
    """Bounded priority queue that evicts lowest-priority jobs first when full."""

    def __init__(self, maxsize: int = 256) -> None:
        self._maxsize = max(1, maxsize)
        self._lock = threading.Lock()
        # Heap ordered by (-priority, order) so highest priority pops first.
        self._heap: list[tuple[int, int, CommentaryJob]] = []
        self._order = 0
        self._enqueued = 0
        self._dropped = 0
        self._evicted = 0

    def push(self, job: CommentaryJob) -> tuple[bool, bool]:
        """Insert ``job`` non-blockingly. Returns ``(accepted, evicted_existing)``."""
        with self._lock:
            self._order += 1
            entry = (-int(job.priority), self._order, job)
            if len(self._heap) < self._maxsize:
                heapq.heappush(self._heap, entry)
                self._enqueued += 1
                return True, False

            # Queue is full: locate the lowest-priority (highest -priority) item,
            # breaking ties by oldest insertion order.
            worst_idx = 0
            worst_prio = -self._heap[0][0]
            worst_order = self._heap[0][1]
            for idx in range(1, len(self._heap)):
                cand_prio = -self._heap[idx][0]
                cand_order = self._heap[idx][1]
                if cand_prio < worst_prio or (
                    cand_prio == worst_prio and cand_order < worst_order
                ):
                    worst_idx = idx
                    worst_prio = cand_prio
                    worst_order = cand_order

            if int(job.priority) > worst_prio:
                self._heap[worst_idx] = entry
                heapq.heapify(self._heap)
                self._enqueued += 1
                self._evicted += 1
                self._dropped += 1
                return True, True

            self._dropped += 1
            return False, False

    def pop_nowait(self) -> CommentaryJob | None:
        with self._lock:
            if not self._heap:
                return None
            return heapq.heappop(self._heap)[2]

    def size(self) -> int:
        with self._lock:
            return len(self._heap)

    def stats(self) -> dict[str, Any]:
        with self._lock:
            distribution: dict[str, int] = {p.name: 0 for p in CommentaryPriority}
            for _neg_prio, _order, job in self._heap:
                name = job.priority.name if isinstance(job.priority, CommentaryPriority) else str(job.priority)
                distribution[name] = distribution.get(name, 0) + 1
            return {
                "size": len(self._heap),
                "depth": len(self._heap),
                "maxsize": self._maxsize,
                "capacity": self._maxsize,
                "enqueued": self._enqueued,
                "dropped": self._dropped,
                "evicted": self._evicted,
                "priority_distribution": distribution,
            }


class CommentaryWorker:
    """Background worker consuming a bounded priority queue for hybrid commentary."""

    def __init__(
        self,
        session_factory: Callable[[], Session],
        hub: MatchWebSocketHub,
        ai_provider: AIProvider | None = None,
        maxsize: int = 256,
        commentary_mode: str = "highlights",
        routine_sample_every: int = 0,
        ai_gateway: AIGateway | None = None,
    ) -> None:
        self._session_factory = session_factory
        self._hub = hub
        self._ai_provider = ai_provider
        self._ai_gateway = ai_gateway
        self._commentary_mode = commentary_mode
        self._routine_sample_every = routine_sample_every
        self._queue = PriorityCommentaryQueue(maxsize=maxsize)
        self._dedup = (
            ai_gateway.commentary_dedup if ai_gateway is not None else CommentaryDedupCache()
        )
        self._enqueued_keys = CommentaryDedupCache(maxsize=1024)
        self._wakeup: asyncio.Event | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._lifecycle_lock = asyncio.Lock()
        self._task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()
        self._deduplicated_count = 0
        self._processed_count = 0

    @property
    def is_running(self) -> bool:
        return self._task is not None and not self._task.done()

    def queue_stats(self) -> dict[str, Any]:
        stats = self._queue.stats()
        stats["deduplicated"] = self._deduplicated_count
        stats["processed"] = self._processed_count
        stats["mode"] = self._commentary_mode
        running = self.is_running
        stats["worker_running"] = running
        stats["status"] = "running" if running else "stopped"
        return stats

    def _dedup_key(self, ball_dict: dict[str, Any], match_dict: dict[str, Any]) -> str:
        cycle = int(ball_dict.get("cycle_number") or match_dict.get("cycle_number") or 1)
        return CommentaryDedupCache.make_key(
            str(ball_dict.get("match_id") or ""),
            cycle,
            int(ball_dict.get("seq") or 0),
        )

    def enqueue_ball(self, ball_dict: dict[str, Any], match_dict: dict[str, Any]) -> bool:
        """Non-blocking priority enqueue. Never raises or stalls ball delivery."""
        try:
            key = self._dedup_key(ball_dict, match_dict)
            if not self._enqueued_keys.mark_if_new(key):
                self._deduplicated_count += 1
                if self._ai_gateway is not None:
                    self._ai_gateway.usage_tracker.record_commentary_event("deduplicated")
                return False

            priority, event_label = classify_commentary_event(ball_dict, match_dict)
            job = CommentaryJob(
                ball_dict=ball_dict,
                match_dict=match_dict,
                priority=priority,
                event_label=event_label,
            )
            accepted, evicted = self._queue.push(job)
            if (evicted or not accepted) and self._ai_gateway is not None:
                self._ai_gateway.usage_tracker.record_commentary_event("dropped_queue_full")
            if not accepted:
                logger.warning(
                    "Commentary queue full; dropped %s job for match=%s seq=%s",
                    event_label,
                    ball_dict.get("match_id"),
                    ball_dict.get("seq"),
                )
                return False

            if self._wakeup is not None and self._loop is not None:
                try:
                    self._loop.call_soon_threadsafe(self._wakeup.set)
                except RuntimeError:
                    pass
            return True
        except Exception:
            logger.exception("Unexpected error enqueuing commentary job; ignoring.")
            return False

    async def start(self) -> bool:
        async with self._lifecycle_lock:
            if self._task is not None and not self._task.done():
                return False
            self._stop_event.clear()
            self._loop = asyncio.get_running_loop()
            self._wakeup = asyncio.Event()
            self._task = asyncio.create_task(
                self._run_loop(),
                name="ai-commentary-worker",
            )
            logger.info("Started hybrid AI commentary worker (mode=%s).", self._commentary_mode)
            return True

    async def stop(self) -> None:
        async with self._lifecycle_lock:
            task = self._task
            self._task = None
            self._stop_event.set()
            if self._wakeup is not None:
                self._wakeup.set()

        if task is not None:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            logger.info("Stopped hybrid AI commentary worker.")

    async def process_job(self, job: CommentaryJob) -> dict[str, Any]:
        """Generate (selectively), persist idempotently, and broadcast commentary."""
        ball_dict = job.ball_dict
        match_dict = job.match_dict
        priority, event_label = classify_commentary_event(ball_dict, match_dict)
        effective_label = job.event_label if job.event_label != "routine" else event_label

        source = CommentarySource.FALLBACK
        model: str | None = None
        text: str = build_fallback_commentary(ball_dict)
        dedup_key = self._dedup_key(ball_dict, match_dict)
        cycle_num = int(ball_dict.get("cycle_number") or match_dict.get("cycle_number") or 1)

        use_ai = should_generate_ai_commentary(
            ball_dict,
            match_dict,
            mode=self._commentary_mode,
            routine_sample_every=self._routine_sample_every,
        )

        # Check cached commentary first so replayed/duplicate jobs never call AI twice.
        if use_ai:
            cached = self._dedup.get(dedup_key)
            if cached is not None:
                self._deduplicated_count += 1
                text = cached
            elif self._ai_gateway is not None:
                try:
                    ai_resp = await self._ai_gateway.execute(
                        GatewayRequest(
                            task_type="commentary",
                            system_prompt=COMMENTARY_SYSTEM_PROMPT,
                            user_prompt=_build_user_payload(
                                ball_dict, match_dict, effective_label
                            ),
                            temperature=0.3,
                            json_mode=False,
                            dedup_key=dedup_key,
                        )
                    )
                    text = ai_resp.text
                    # Preserve DB constraint source IN ('groq', 'fallback'); store exact provider:model.
                    source = CommentarySource.GROQ
                    model = f"{ai_resp.provider}:{ai_resp.model}"
                except AIGatewayError as exc:
                    self._ai_gateway.usage_tracker.record_commentary_event(
                        "deterministic_fallback"
                    )
                    logger.warning(
                        "Commentary gateway fallback match=%s seq=%s prio=%s category=%s",
                        ball_dict["match_id"],
                        ball_dict["seq"],
                        priority.name,
                        exc.category,
                    )
                    text = build_fallback_commentary(ball_dict)
                except Exception:
                    self._ai_gateway.usage_tracker.record_commentary_event(
                        "deterministic_fallback"
                    )
                    logger.exception(
                        "Unexpected gateway commentary error match=%s seq=%s; keeping deterministic.",
                        ball_dict["match_id"],
                        ball_dict["seq"],
                    )
                    text = build_fallback_commentary(ball_dict)
            elif self._ai_provider is not None:
                # Backwards-compatible direct provider override path (used by legacy tests).
                try:
                    text = await self._ai_provider.complete(
                        COMMENTARY_SYSTEM_PROMPT,
                        _build_user_payload(ball_dict, match_dict, effective_label),
                        temperature=0.3,
                        max_tokens=512,
                        priority="commentary",
                    )
                    source = CommentarySource.GROQ
                    model = self._ai_provider.model_name
                    self._dedup.set(dedup_key, text)
                except AIProviderError as exc:
                    logger.warning(
                        "AI commentary fallback for match=%s seq=%s: %s",
                        ball_dict["match_id"],
                        ball_dict["seq"],
                        exc,
                    )
                    text = build_fallback_commentary(ball_dict)
                except Exception:
                    logger.exception(
                        "Unexpected error generating AI commentary for match=%s seq=%s; using fallback.",
                        ball_dict["match_id"],
                        ball_dict["seq"],
                    )
                    text = build_fallback_commentary(ball_dict)

        saved = await asyncio.to_thread(
            _persist_commentary_sync,
            self._session_factory,
            ball_dict["id"],
            ball_dict["match_id"],
            cycle_num,
            ball_dict["seq"],
            text,
            source,
            model,
        )

        event = {
            "type": "commentary",
            "match_id": saved["match_id"],
            "ball_id": saved["ball_id"],
            "seq": saved["seq"],
            "innings": ball_dict["innings"],
            "over_display": ball_dict["over_display"],
            "commentary": saved["commentary"],
            "source": saved["source"],
            "model": saved["model"],
            "created_at": saved["created_at"],
        }
        try:
            await self._hub.publish(saved["match_id"], event)
        except Exception:
            logger.exception(
                "Failed to broadcast commentary event for match=%s seq=%s",
                saved["match_id"],
                saved["seq"],
            )
        self._processed_count += 1
        return event

    async def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            job = self._queue.pop_nowait()
            if job is None:
                if self._wakeup is None:
                    await asyncio.sleep(0.05)
                    continue
                self._wakeup.clear()
                job = self._queue.pop_nowait()
                if job is None:
                    try:
                        await self._wakeup.wait()
                    except asyncio.CancelledError:
                        raise
                    continue
            try:
                await self.process_job(job)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Commentary worker failed processing a job; continuing.")
