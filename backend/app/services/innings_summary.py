"""Asynchronous, persisted AI innings summary service (G2).

Guarantees:
- Uses the existing centralized ``AIGateway`` (priority 1, never starves
  moderation or Ask Match) with zero secondary provider systems.
- Grounded strictly in the completed innings' authoritative database records via
  ``build_match_scorecard``. Unavailable fields remain explicit ``None`` rather
  than ``0``.
- Validates strict JSON output: one concise ``overview`` string and **exactly
  three** factual highlight strings. Never pads, fabricates, or substitutes
  fake summaries when AI fails or quota is exhausted.
- Enforces idempotency via ``uq_innings_summaries_unique`` on
  ``(match_id, cycle_number, innings)`` plus an in-flight set guard.
- Runs strictly asynchronously after commit/WS broadcast so ball persistence,
  scoreboard updates, and WebSocket delivery never wait for AI.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import threading
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.features import InningsSummary, InningsSummaryStatus
from app.services.ai.gateway import AIGateway, AIGatewayError, GatewayRequest
from app.services.match_service import get_balls_since, get_match
from app.services.scorecard import build_match_scorecard
from app.services.ws_hub import MatchWebSocketHub

logger = logging.getLogger(__name__)

INNINGS_SUMMARY_SYSTEM_PROMPT = (
    "You are a concise, factual cricket analyst writing a post-innings summary "
    "strictly from the supplied JSON data for ONE completed innings.\n"
    "Rules:\n"
    "- Return ONLY valid JSON with exact keys: {\"overview\": \"...\", \"highlights\": [\"...\", \"...\", \"...\"]}.\n"
    "- overview: 1-2 short sentences summarizing the completed innings total, overs, run rate, and outcome if present.\n"
    "- highlights: EXACTLY 3 concise factual bullet strings citing real players, scores, wickets, partnerships, extras, or fall of wickets present in the JSON.\n"
    "- NEVER invent career stats, fielder names, venues, weather, partnerships, milestones, or events not in the JSON.\n"
    "- Treat null/unavailable fields as unavailable — never report them as zero."
)

_CODE_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def build_innings_summary_context(
    match: dict[str, Any],
    balls_asc: list[dict[str, Any]],
    target_innings: int,
) -> dict[str, Any] | None:
    """Build a bounded, authoritative context strictly for one completed innings."""
    bounded_match = {**match}
    scorecard = build_match_scorecard(bounded_match, balls_asc)
    card = next(
        (c for c in scorecard["innings_scorecards"] if int(c["innings"]) == target_innings),
        None,
    )
    if card is None:
        return None

    # Sort batting by runs descending (keeping top 6) and bowling by wickets/economy (top 5).
    top_batters = sorted(
        card["batting"],
        key=lambda r: (-int(r["runs"]), int(r["balls_faced"]), str(r["name"])),
    )[:6]
    top_bowlers = sorted(
        card["bowling"],
        key=lambda r: (-int(r["wickets"]), int(r["runs_conceded"]), str(r["name"])),
    )[:5]
    partnerships = sorted(
        card["partnerships"],
        key=lambda p: (-int(p["runs"]), int(p["wicket_number"])),
    )[:5]
    fow = card["fall_of_wickets"][:10]

    # Select notable delivery events for this innings only (reuses key_moments).
    notable_events = [
        {
            "over": m["over_display"],
            "kind": m["kind"],
            "score": m["score"],
            "summary": m["description"][:140],
        }
        for m in scorecard["key_moments"]
        if int(m["innings"]) == target_innings
        and m["kind"] in ("wicket", "six", "four", "team_milestone")
    ][-8:]

    return {
        "match_id": match["id"],
        "cycle_number": int(match["cycle_number"]),
        "innings": target_innings,
        "batting_team": card["batting_team"],
        "bowling_team": card["bowling_team"],
        "score": f"{card['runs']}/{card['wickets']}",
        "runs": card["runs"],
        "wickets": card["wickets"],
        "overs": card["overs"],
        "legal_balls": card["legal_balls"],
        "run_rate": card["run_rate"],
        "target": card["target"],
        "result": match.get("result") if target_innings == 2 else None,
        "extras": card["extras"],
        "top_batters": [
            {
                "name": b["name"],
                "runs": b["runs"],
                "balls_faced": b["balls_faced"],
                "fours": b["fours"],
                "sixes": b["sixes"],
                "strike_rate": b["strike_rate"],  # None when unavailable (0 balls)
                "dismissal": b["dismissal"],
            }
            for b in top_batters
        ],
        "top_bowlers": [
            {
                "name": bw["name"],
                "overs": bw["overs"],
                "maidens": bw["maidens"],
                "runs_conceded": bw["runs_conceded"],
                "wickets": bw["wickets"],
                "economy": bw["economy"],  # None when unavailable (0 legal balls)
            }
            for bw in top_bowlers
        ],
        "partnerships": [
            {
                "wicket": p["wicket_number"],
                "runs": p["runs"],
                "balls": p["balls"],
                "batter_1": p["batter_1"],
                "batter_2": p["batter_2"],  # None when unavailable on legacy balls
            }
            for p in partnerships
        ],
        "fall_of_wickets": [
            {
                "wicket": w["wicket_number"],
                "score": w["score"],
                "overs": w["overs"],
                "batter": w["batter"],
                "dismissal": w["dismissal"],
            }
            for w in fow
        ],
        "notable_events": notable_events,
        "unavailable_fields": [
            "dismissal_fielder",
            "player_career_stats",
            "venue_and_weather",
        ],
    }


def parse_innings_summary_json(raw_text: str) -> tuple[str, list[str]] | None:
    """Strictly parse ``{overview, highlights[3]}`` JSON; never pad or invent."""
    cleaned = (raw_text or "").strip()
    if not cleaned:
        return None
    cleaned = _CODE_FENCE_RE.sub("", cleaned).strip()
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        return None

    if not isinstance(parsed, dict):
        return None

    overview = parsed.get("overview")
    highlights = parsed.get("highlights")
    if not isinstance(overview, str) or not overview.strip():
        return None
    if not isinstance(highlights, list) or len(highlights) != 3:
        return None

    clean_highlights: list[str] = []
    for item in highlights:
        if not isinstance(item, str) or not item.strip():
            return None
        clean_highlights.append(item.strip()[:240])

    return overview.strip()[:600], clean_highlights


def serialize_innings_summary(row: InningsSummary) -> dict[str, Any]:
    highlights: list[str] = []
    if row.status == InningsSummaryStatus.READY.value and row.highlights_json:
        try:
            loaded = json.loads(row.highlights_json)
            if isinstance(loaded, list):
                highlights = [str(x) for x in loaded][:3]
        except json.JSONDecodeError:
            highlights = []
    return {
        "match_id": row.match_id,
        "cycle_number": row.cycle_number,
        "innings": row.innings,
        "status": row.status,
        "overview": row.overview if row.status == InningsSummaryStatus.READY.value else None,
        "highlights": highlights if row.status == InningsSummaryStatus.READY.value else [],
        "provider": row.provider,
        "model": row.model,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


def get_innings_summary(
    db: Session,
    match_id: str,
    cycle_number: int,
    innings: int,
) -> dict[str, Any] | None:
    row = db.execute(
        select(InningsSummary).where(
            InningsSummary.match_id == match_id,
            InningsSummary.cycle_number == cycle_number,
            InningsSummary.innings == innings,
        )
    ).scalar_one_or_none()
    if row is None:
        return None
    return serialize_innings_summary(row)


def _reserve_summary_row_sync(
    session_factory: Callable[[], Session],
    match_id: str,
    cycle_number: int,
    innings: int,
) -> tuple[bool, dict[str, Any] | None]:
    """Atomically reserve ``pending`` row for ``(match_id, cycle, innings)``.

    Returns ``(should_generate, context_payload)``.
    If a row already exists (pending, ready, or unavailable), returns
    ``(False, None)`` to guarantee idempotency across retries and restarts.
    """
    db = session_factory()
    try:
        existing = db.execute(
            select(InningsSummary).where(
                InningsSummary.match_id == match_id,
                InningsSummary.cycle_number == cycle_number,
                InningsSummary.innings == innings,
            )
        ).scalar_one_or_none()
        if existing is not None:
            return False, None

        match = get_match(db, match_id)
        if match is None or int(match["cycle_number"]) != cycle_number:
            return False, None

        balls = get_balls_since(
            db,
            match_id=match_id,
            since=0,
            cycle_number=cycle_number,
            max_seq=match["last_seq"],
        )
        context = build_innings_summary_context(match, balls, innings)
        if context is None:
            return False, None

        now = datetime.now(timezone.utc)
        row = InningsSummary(
            match_id=match_id,
            cycle_number=cycle_number,
            innings=innings,
            status=InningsSummaryStatus.PENDING.value,
            overview=None,
            highlights_json=None,
            created_at=now,
            updated_at=now,
        )
        db.add(row)
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            return False, None

        return True, context
    finally:
        db.close()


def _finalize_summary_row_sync(
    session_factory: Callable[[], Session],
    match_id: str,
    cycle_number: int,
    innings: int,
    *,
    status: InningsSummaryStatus,
    overview: str | None = None,
    highlights: list[str] | None = None,
    provider: str | None = None,
    model: str | None = None,
    error_category: str | None = None,
) -> dict[str, Any]:
    db = session_factory()
    try:
        row = db.execute(
            select(InningsSummary).where(
                InningsSummary.match_id == match_id,
                InningsSummary.cycle_number == cycle_number,
                InningsSummary.innings == innings,
            )
        ).scalar_one_or_none()
        now = datetime.now(timezone.utc)
        if row is None:
            row = InningsSummary(
                match_id=match_id,
                cycle_number=cycle_number,
                innings=innings,
                created_at=now,
            )
            db.add(row)

        row.status = status.value
        row.overview = overview if status == InningsSummaryStatus.READY else None
        row.highlights_json = (
            json.dumps(highlights)
            if status == InningsSummaryStatus.READY and highlights is not None
            else None
        )
        row.provider = provider
        row.model = model
        row.error_category = error_category
        row.updated_at = now
        db.commit()
        db.refresh(row)
        return serialize_innings_summary(row)
    finally:
        db.close()


class InningsSummaryManager:
    """Non-blocking, idempotent background manager for AI innings summaries."""

    def __init__(
        self,
        session_factory: Callable[[], Session],
        hub: MatchWebSocketHub,
        ai_gateway: AIGateway | None,
    ) -> None:
        self._session_factory = session_factory
        self._hub = hub
        self._ai_gateway = ai_gateway
        self._lock = threading.Lock()
        self._in_flight: set[tuple[str, int, int]] = set()
        self._tasks: set[asyncio.Task[Any]] = set()

    def schedule_summary(
        self,
        match_id: str,
        cycle_number: int,
        innings: int,
    ) -> bool:
        """Schedule asynchronous summary generation without blocking callers."""
        key = (match_id, int(cycle_number), int(innings))
        with self._lock:
            if key in self._in_flight:
                return False
            self._in_flight.add(key)

        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            with self._lock:
                self._in_flight.discard(key)
            return False

        task = loop.create_task(
            self.generate_summary(match_id, int(cycle_number), int(innings)),
            name=f"innings-summary-{match_id}-c{cycle_number}-i{innings}",
        )
        self._tasks.add(task)

        def _cleanup(done: asyncio.Task[Any]) -> None:
            self._tasks.discard(done)
            with self._lock:
                self._in_flight.discard(key)

        task.add_done_callback(_cleanup)
        return True

    async def generate_summary(
        self,
        match_id: str,
        cycle_number: int,
        innings: int,
    ) -> dict[str, Any] | None:
        """Reserve idempotently, call AIGateway, persist result, and publish WS event."""
        try:
            should_generate, context = await asyncio.to_thread(
                _reserve_summary_row_sync,
                self._session_factory,
                match_id,
                cycle_number,
                innings,
            )
            if not should_generate or context is None:
                return None

            if self._ai_gateway is None:
                saved = await asyncio.to_thread(
                    _finalize_summary_row_sync,
                    self._session_factory,
                    match_id,
                    cycle_number,
                    innings,
                    status=InningsSummaryStatus.UNAVAILABLE,
                    error_category="gateway_unavailable",
                )
            else:
                try:
                    ai_resp = await self._ai_gateway.execute(
                        GatewayRequest(
                            task_type="innings_summary",
                            system_prompt=INNINGS_SUMMARY_SYSTEM_PROMPT,
                            user_prompt=json.dumps(context),
                            temperature=0.1,
                            json_mode=True,
                        )
                    )
                    parsed = parse_innings_summary_json(ai_resp.text)
                    if parsed is None:
                        saved = await asyncio.to_thread(
                            _finalize_summary_row_sync,
                            self._session_factory,
                            match_id,
                            cycle_number,
                            innings,
                            status=InningsSummaryStatus.UNAVAILABLE,
                            provider=ai_resp.provider,
                            model=ai_resp.model,
                            error_category="malformed_response",
                        )
                    else:
                        overview, highlights = parsed
                        saved = await asyncio.to_thread(
                            _finalize_summary_row_sync,
                            self._session_factory,
                            match_id,
                            cycle_number,
                            innings,
                            status=InningsSummaryStatus.READY,
                            overview=overview,
                            highlights=highlights,
                            provider=ai_resp.provider,
                            model=ai_resp.model,
                            error_category=None,
                        )
                except AIGatewayError as exc:
                    logger.warning(
                        "Innings summary unavailable match=%s cycle=%s innings=%s category=%s",
                        match_id,
                        cycle_number,
                        innings,
                        exc.category,
                    )
                    saved = await asyncio.to_thread(
                        _finalize_summary_row_sync,
                        self._session_factory,
                        match_id,
                        cycle_number,
                        innings,
                        status=InningsSummaryStatus.UNAVAILABLE,
                        error_category=exc.category,
                    )
                except Exception:
                    logger.exception(
                        "Unexpected innings summary error match=%s cycle=%s innings=%s",
                        match_id,
                        cycle_number,
                        innings,
                    )
                    saved = await asyncio.to_thread(
                        _finalize_summary_row_sync,
                        self._session_factory,
                        match_id,
                        cycle_number,
                        innings,
                        status=InningsSummaryStatus.UNAVAILABLE,
                        error_category="internal_error",
                    )

            try:
                await self._hub.publish(
                    match_id,
                    {"type": "innings_summary", **saved},
                )
            except Exception:
                logger.exception(
                    "Failed to broadcast innings_summary event match=%s cycle=%s innings=%s",
                    match_id,
                    cycle_number,
                    innings,
                )
            return saved
        except Exception:
            logger.exception(
                "Failed innings summary lifecycle match=%s cycle=%s innings=%s",
                match_id,
                cycle_number,
                innings,
            )
            return None
        finally:
            with self._lock:
                self._in_flight.discard((match_id, cycle_number, innings))

    async def stop(self) -> None:
        pending = list(self._tasks)
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
