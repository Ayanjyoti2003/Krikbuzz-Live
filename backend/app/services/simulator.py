"""Deterministic, always-running background simulator for the demo match.

Design guarantees:
- Persists every delivery in PostgreSQL **before** publishing to WebSocket hub.
- Runs synchronous SQLAlchemy operations in a worker thread via
  ``asyncio.to_thread`` so the asyncio event loop and WebSocket traffic never
  stall on database latency.
- Uses a deterministic RNG derived from ``(seed, cycle_number, next_seq)`` so
  delivery outcomes are reproducible across restarts.
- Never calls any AI / Groq service inside the critical ball-processing path.
- Guards against duplicate background tasks under repeated lifespan startup.
- Logs errors and recovers on subsequent ticks rather than dying on transient
  database or client failures.
"""

from __future__ import annotations

import asyncio
import logging
import random
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from sqlalchemy.orm import Session

from app.models.match import MatchStatus
from app.services.commentary_worker import CommentaryWorker
from app.services.match_service import (
    ensure_match,
    record_delivery_with_events,
    serialize_ball_ws_event,
    start_new_demo_cycle,
    start_second_innings,
)
from app.services.scoring import DeliveryInput, ExtraTypeValue
from app.services.ws_hub import MatchWebSocketHub

logger = logging.getLogger(__name__)

TEAM_A_BATTERS = [
    "R. Sharma",
    "I. Kishan",
    "S. Yadav",
    "T. Varma",
    "H. Pandya",
    "T. David",
    "N. Wadhera",
    "P. Chawla",
    "G. Coetzee",
    "J. Bumrah",
    "A. Madhwal",
]

TEAM_B_BATTERS = [
    "V. Kohli",
    "F. du Plessis",
    "R. Patidar",
    "G. Maxwell",
    "C. Green",
    "D. Karthik",
    "M. Lomror",
    "K. Sharma",
    "M. Siraj",
    "L. Ferguson",
    "Y. Dayal",
]

TEAM_A_BOWLERS = ["J. Bumrah", "G. Coetzee", "H. Pandya", "P. Chawla", "A. Madhwal"]
TEAM_B_BOWLERS = ["M. Siraj", "L. Ferguson", "Y. Dayal", "G. Maxwell", "K. Sharma"]

WICKET_DISMISSALS = ("caught", "bowled", "lbw", "caught", "run_out", "stumped")


@dataclass(frozen=True)
class SimulatorStepResult:
    kind: str  # "ball" | "status" | "waiting"
    event: dict[str, Any] | None = None
    post_commit_events: tuple[dict[str, Any], ...] = ()
    ball_dict: dict[str, Any] | None = None
    match_dict: dict[str, Any] | None = None
    extra_pause_multiplier: float = 1.0


def generate_deterministic_delivery(
    seed: int,
    cycle_number: int,
    next_seq: int,
    innings: int,
    wickets: int,
    legal_balls: int,
    batting_team: str,
    team_a: str,
    *,
    striker: str | None = None,
    non_striker: str | None = None,
    incoming_batter: str | None = None,
) -> DeliveryInput:
    """Generate a deterministic, realistic cricket delivery for the simulator."""
    rng = random.Random(seed + cycle_number * 1_000_003 + next_seq * 97)

    if batting_team == team_a:
        batters = TEAM_A_BATTERS
        bowlers = TEAM_B_BOWLERS
    else:
        batters = TEAM_B_BATTERS
        bowlers = TEAM_A_BOWLERS

    # Prefer authoritative striker/non_striker tracked on the match row.
    if striker and non_striker:
        batter = striker
        cur_non_striker = non_striker
    else:
        idx_1 = min(wickets, len(batters) - 1)
        idx_2 = min(wickets + 1, len(batters) - 1)
        if idx_2 == idx_1 and idx_1 > 0:
            idx_2 = idx_1 - 1
        batter = striker or batters[idx_1]
        cur_non_striker = non_striker or (
            batters[idx_2] if batters[idx_2] != batter else batters[min(idx_1 + 1, len(batters) - 1)]
        )

    over_number = legal_balls // 6
    bowler = bowlers[over_number % len(bowlers)]

    roll = rng.random()
    batter_runs = 0
    extras = 0
    extra_type: ExtraTypeValue | None = None
    is_wicket = False
    dismissal_type: str | None = None
    dismissed_batter: str | None = None
    next_in: str | None = None

    if roll < 0.28:
        batter_runs = 0
        commentary = f"{bowler} to {batter}, dot ball — tight line outside off."
    elif roll < 0.56:
        batter_runs = 1
        commentary = f"{bowler} to {batter}, 1 run — worked calmly into the gap."
    elif roll < 0.68:
        batter_runs = 2
        commentary = f"{bowler} to {batter}, 2 runs — sharp running between the wickets."
    elif roll < 0.70:
        batter_runs = 3
        commentary = f"{bowler} to {batter}, 3 runs — chased down just inside the rope."
    elif roll < 0.81:
        batter_runs = 4
        commentary = f"{bowler} to {batter}, FOUR! Cracked cleanly through the covers."
    elif roll < 0.87:
        batter_runs = 6
        commentary = f"{bowler} to {batter}, SIX! Launched high over long-on!"
    elif roll < 0.91:
        extra_type = "wide"
        extras = 1 if rng.random() < 0.85 else 2
        commentary = f"{bowler} to {batter}, wide ball ({extras} extra)."
    elif roll < 0.935:
        extra_type = "no_ball"
        extras = 1
        batter_runs = rng.choice((0, 1, 4, 6))
        if batter_runs == 0:
            commentary = f"{bowler} to {batter}, NO BALL! Overstepped."
        else:
            commentary = f"{bowler} to {batter}, NO BALL + {batter_runs} off the bat!"
    elif roll < 0.95:
        extra_type = "bye"
        extras = rng.choice((1, 2, 4))
        commentary = f"{bowler} to {batter}, {extras} bye(s) — beats bat and keeper."
    elif roll < 0.965:
        extra_type = "leg_bye"
        extras = rng.choice((1, 2))
        commentary = f"{bowler} to {batter}, {extras} leg bye(s) — deflected off the pad."
    else:
        is_wicket = True
        dismissal_type = rng.choice(WICKET_DISMISSALS)
        dismissed_batter = batter
        if incoming_batter:
            next_in = incoming_batter
        elif wickets + 1 < 10:
            for candidate in batters:
                if candidate != batter and candidate != cur_non_striker:
                    next_in = candidate
                    if batters.index(candidate) > max(
                        batters.index(batter) if batter in batters else -1,
                        batters.index(cur_non_striker) if cur_non_striker in batters else -1,
                    ):
                        break
        commentary = f"{bowler} to {batter}, OUT! Dismissed ({dismissal_type})!"

    return DeliveryInput(
        batter=batter,
        bowler=bowler,
        batter_runs=batter_runs,
        extras=extras,
        extra_type=extra_type,
        is_wicket=is_wicket,
        dismissal_type=dismissal_type,
        commentary=commentary,
        non_striker=cur_non_striker,
        dismissed_batter=dismissed_batter,
        incoming_batter=next_in,
    )


class DemoSimulator:
    """Singleton-safe background task driving the always-running demo match."""

    def __init__(
        self,
        session_factory: Callable[[], Session],
        hub: MatchWebSocketHub,
        match_id: str = "demo",
        team_a: str = "Mumbai Mavericks",
        team_b: str = "Bengaluru Strikers",
        total_overs: int = 20,
        interval_seconds: float = 3.0,
        seed: int = 42,
        commentary_worker: CommentaryWorker | None = None,
        innings_summary_manager: Any | None = None,
        push_notifier: Any | None = None,
    ) -> None:
        if interval_seconds <= 0:
            raise ValueError("interval_seconds must be > 0")
        self._session_factory = session_factory
        self._hub = hub
        self._commentary_worker = commentary_worker
        self._innings_summary_manager = innings_summary_manager
        self._push_notifier = push_notifier
        self.match_id = match_id
        self.team_a = team_a
        self.team_b = team_b
        self.total_overs = total_overs
        self.interval_seconds = interval_seconds
        self.seed = seed

        self._lifecycle_lock = asyncio.Lock()
        self._stop_event = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._pause_ticks_remaining = 0

    @property
    def is_running(self) -> bool:
        return self._task is not None and not self._task.done()

    async def start(self) -> bool:
        """Start the simulator task if not already running.

        Returns True if a new task was started, False if one was already active.
        """
        async with self._lifecycle_lock:
            if self._task is not None and not self._task.done():
                logger.info("Demo simulator for '%s' is already running; skipping duplicate start.", self.match_id)
                return False

            self._stop_event.clear()
            self._task = asyncio.create_task(
                self._run_loop(),
                name=f"demo-simulator-{self.match_id}",
            )
            logger.info(
                "Started demo simulator for match '%s' (interval=%.2fs, overs=%d).",
                self.match_id,
                self.interval_seconds,
                self.total_overs,
            )
            return True

    async def stop(self) -> None:
        """Stop the simulator task cleanly and wait for it to finish."""
        async with self._lifecycle_lock:
            task = self._task
            self._task = None
            self._stop_event.set()

        if task is not None:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            logger.info("Stopped demo simulator for match '%s'.", self.match_id)

    def _build_status_event(self, match_dict: dict[str, Any]) -> dict[str, Any]:
        return {
            "type": "match_status",
            "match_id": match_dict["id"],
            "status": match_dict["status"],
            "innings": match_dict["innings"],
            "cycle_number": match_dict["cycle_number"],
            "batting_team": match_dict["batting_team"],
            "bowling_team": match_dict["bowling_team"],
            "runs": match_dict["runs"],
            "wickets": match_dict["wickets"],
            "overs": match_dict["overs"],
            "target": match_dict["target"],
            "result": match_dict["result"],
            "last_seq": match_dict["last_seq"],
        }

    def _persist_next_step(self) -> SimulatorStepResult:
        """Perform one atomic DB step for the demo match (runs in worker thread)."""
        db = self._session_factory()
        try:
            match_dict = ensure_match(
                db,
                match_id=self.match_id,
                team_a=self.team_a,
                team_b=self.team_b,
                total_overs=self.total_overs,
            )
            status = match_dict["status"]

            if status == MatchStatus.INNINGS_BREAK.value:
                if self._pause_ticks_remaining > 0:
                    self._pause_ticks_remaining -= 1
                    return SimulatorStepResult(kind="waiting")
                updated = start_second_innings(db, self.match_id)
                return SimulatorStepResult(
                    kind="status",
                    event=self._build_status_event(updated),
                )

            if status == MatchStatus.COMPLETED.value:
                if self._pause_ticks_remaining > 0:
                    self._pause_ticks_remaining -= 1
                    return SimulatorStepResult(kind="waiting")
                updated = start_new_demo_cycle(db, self.match_id)
                return SimulatorStepResult(
                    kind="status",
                    event=self._build_status_event(updated),
                )

            # Determine authoritative crease and next unused incoming batter.
            from sqlalchemy import select as sa_select
            from app.models.match import Ball as BallModel

            batters_order = (
                TEAM_A_BATTERS
                if match_dict["batting_team"] == match_dict["team_a"]
                else TEAM_B_BATTERS
            )
            cur_striker = match_dict.get("striker")
            cur_non_striker = match_dict.get("non_striker")

            innings_ball_rows = db.execute(
                sa_select(BallModel.batter, BallModel.non_striker, BallModel.dismissed_batter, BallModel.is_wicket)
                .where(
                    BallModel.match_id == self.match_id,
                    BallModel.cycle_number == match_dict["cycle_number"],
                    BallModel.innings == match_dict["innings"],
                )
                .order_by(BallModel.seq.asc())
            ).all()

            dismissed_set = {
                (r.dismissed_batter or r.batter)
                for r in innings_ball_rows
                if r.is_wicket
            }
            used_set = set(dismissed_set)
            if cur_striker:
                used_set.add(cur_striker)
            if cur_non_striker:
                used_set.add(cur_non_striker)

            if not cur_striker or not cur_non_striker:
                available = [name for name in batters_order if name not in dismissed_set]
                if not cur_striker and available:
                    cur_striker = available[0]
                    used_set.add(cur_striker)
                if not cur_non_striker:
                    for name in available:
                        if name != cur_striker:
                            cur_non_striker = name
                            used_set.add(cur_non_striker)
                            break

            incoming_batter = None
            if match_dict["wickets"] + 1 < 10:
                for name in batters_order:
                    if name not in used_set:
                        incoming_batter = name
                        break

            delivery = generate_deterministic_delivery(
                seed=self.seed,
                cycle_number=match_dict["cycle_number"],
                next_seq=match_dict["last_seq"] + 1,
                innings=match_dict["innings"],
                wickets=match_dict["wickets"],
                legal_balls=match_dict["legal_balls"],
                batting_team=match_dict["batting_team"],
                team_a=match_dict["team_a"],
                striker=cur_striker,
                non_striker=cur_non_striker,
                incoming_batter=incoming_batter,
            )
            tx_result = record_delivery_with_events(db, self.match_id, delivery)
            ball_dict = tx_result.ball
            updated_match = tx_result.match

            # Insert short visible pauses on innings break / match completion.
            if updated_match["status"] == MatchStatus.INNINGS_BREAK.value:
                self._pause_ticks_remaining = 1
            elif updated_match["status"] == MatchStatus.COMPLETED.value:
                self._pause_ticks_remaining = 2

            event = serialize_ball_ws_event(ball_dict, updated_match)
            return SimulatorStepResult(
                kind="ball",
                event=event,
                post_commit_events=tuple(tx_result.post_commit_events),
                ball_dict=ball_dict,
                match_dict=updated_match,
            )
        finally:
            db.close()

    async def step_once(self) -> SimulatorStepResult | None:
        """Execute a single resilient persist-then-broadcast step.

        Never raises on delivery or broadcast errors so the simulator loop
        continues indefinitely even across transient failures.
        """
        try:
            result = await asyncio.to_thread(self._persist_next_step)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception(
                "Simulator DB step failed for match '%s'; will retry next interval.",
                self.match_id,
            )
            return None

        if result.event is not None:
            # Broadcast ONLY happens after DB commit has succeeded.
            try:
                await self._hub.publish(self.match_id, result.event)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception(
                    "Simulator broadcast failed for match '%s' seq=%s; continuing.",
                    self.match_id,
                    result.event.get("seq"),
                )

        # Publish prediction lock/score/leaderboard events after ball event.
        for extra_event in result.post_commit_events:
            try:
                await self._hub.publish(self.match_id, extra_event)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception(
                    "Simulator post-commit event broadcast failed (%s); continuing.",
                    extra_event.get("type"),
                )

        # Enqueue asynchronous AI commentary (non-blocking; never delays balls).
        if (
            self._commentary_worker is not None
            and result.ball_dict is not None
            and result.match_dict is not None
        ):
            self._commentary_worker.enqueue_ball(result.ball_dict, result.match_dict)

        # Enqueue asynchronous push notifications (wickets, innings breaks, match completion).
        if self._push_notifier is not None and result.match_dict is not None:
            self._push_notifier.enqueue_match_events(result.ball_dict, result.match_dict)

        # Trigger asynchronous persisted AI innings summary (G2) on innings/match completion.
        if self._innings_summary_manager is not None and result.match_dict is not None:
            m_status = result.match_dict.get("status")
            m_cycle = int(result.match_dict.get("cycle_number") or 1)
            if m_status == MatchStatus.INNINGS_BREAK.value:
                self._innings_summary_manager.schedule_summary(
                    self.match_id, m_cycle, 1
                )
            elif m_status == MatchStatus.COMPLETED.value:
                self._innings_summary_manager.schedule_summary(
                    self.match_id, m_cycle, int(result.match_dict.get("innings") or 2)
                )

        return result

    async def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            await self.step_once()
            try:
                await asyncio.wait_for(
                    self._stop_event.wait(),
                    timeout=self.interval_seconds,
                )
            except asyncio.TimeoutError:
                continue
            except asyncio.CancelledError:
                raise
