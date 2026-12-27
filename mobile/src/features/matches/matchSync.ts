// Pure, platform-independent synchronization state machine for Krikbuzz Live mobile.
// Contains zero browser, React, or React Native dependencies so it is directly unit-testable.

import {
  applyBallMatchState,
  applyMatchStatusEvent,
  attachCommentary,
  getCycleBallsAsc,
  wsEventToBall,
} from "@krikbuzz/shared/lib/matchState";
import type {
  BallResponse,
  MatchResponse,
  WsBallEvent,
  WsCommentaryEvent,
  WsMatchStatusEvent,
} from "@krikbuzz/shared/types/match";

export const RECONNECT_MIN_DELAY_MS = 1_000;
export const RECONNECT_MAX_DELAY_MS = 15_000;
export const RECONNECT_JITTER_MS = 350;
export const MAX_PENDING_COMMENTARY = 256;
export const MAX_RETAINED_CURRENT_CYCLE_BALLS = 400;

export function computeReconnectDelayMs(
  attempt: number,
  randomFn: () => number = Math.random
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const exponential = Math.min(
    RECONNECT_MAX_DELAY_MS,
    RECONNECT_MIN_DELAY_MS * Math.pow(2, safeAttempt)
  );
  const jitter = Math.floor(Math.max(0, Math.min(1, randomFn())) * RECONNECT_JITTER_MS);
  return Math.min(RECONNECT_MAX_DELAY_MS + RECONNECT_JITTER_MS, exponential + jitter);
}

export interface MatchSyncState {
  matchId: string;
  match: MatchResponse | null;
  /** Strictly contiguous processed deliveries keyed by seq (seq <= contiguousSeq). */
  ballsBySeq: Map<number, BallResponse>;
  /** Valid future deliveries buffered while waiting for a missing seq to be recovered. */
  bufferedBySeq: Map<number, WsBallEvent>;
  /** Commentary events keyed by seq awaiting arrival or enrichment of their ball. */
  pendingCommentaryBySeq: Map<number, WsCommentaryEvent>;
  /** Highest sequence processed with zero gaps up to this point. */
  contiguousSeq: number;
  /** Highest sequence observed anywhere (contiguous or buffered). */
  maxSeenSeq: number;
  /** Highest sequence intentionally dropped after advancing to a newer match cycle. */
  prunedThroughSeq: number;
  /** True once at least one REST hydration has established a match snapshot. */
  hasHydrated: boolean;
  /** True when a sequence gap is known and REST recovery must run. */
  needsGapRecovery: boolean;
  /** True when no known gap exists and match.last_seq <= contiguousSeq. */
  isSynchronized: boolean;
}

export interface SyncUpdateResult {
  state: MatchSyncState;
  changed: boolean;
  needsGapRecovery: boolean;
  needsMatchRefresh: boolean;
  reason?: "duplicate" | "invalid" | "gap" | "applied" | "buffered" | "commentary";
}

export function createInitialSyncState(matchId: string): MatchSyncState {
  return {
    matchId,
    match: null,
    ballsBySeq: new Map(),
    bufferedBySeq: new Map(),
    pendingCommentaryBySeq: new Map(),
    contiguousSeq: 0,
    maxSeenSeq: 0,
    prunedThroughSeq: 0,
    hasHydrated: false,
    needsGapRecovery: false,
    isSynchronized: false,
  };
}

function isValidSeq(seq: unknown): seq is number {
  return typeof seq === "number" && Number.isInteger(seq) && seq >= 1;
}

function isNewerOrEqualMatch(
  candidate: MatchResponse,
  current: MatchResponse | null
): boolean {
  if (!current) return true;
  if (candidate.cycle_number !== current.cycle_number) {
    return candidate.cycle_number > current.cycle_number;
  }
  if (candidate.last_seq !== current.last_seq) {
    return candidate.last_seq > current.last_seq;
  }
  // Same cycle and seq: allow status/innings/result updates (e.g., innings_break or completed).
  return (
    candidate.status !== current.status ||
    candidate.innings !== current.innings ||
    candidate.result !== current.result ||
    candidate.updated_at >= current.updated_at
  );
}

function trimPendingCommentary(map: Map<number, WsCommentaryEvent>): void {
  if (map.size <= MAX_PENDING_COMMENTARY) return;
  const keys = Array.from(map.keys()).sort((a, b) => a - b);
  const dropCount = keys.length - MAX_PENDING_COMMENTARY;
  for (let i = 0; i < dropCount; i += 1) {
    map.delete(keys[i]);
  }
}

function mergeCommentaryIfBetter(
  existing: BallResponse,
  incoming: BallResponse
): BallResponse {
  if (!existing.ai_commentary && incoming.ai_commentary) {
    return {
      ...existing,
      commentary: incoming.commentary ?? incoming.ai_commentary,
      ai_commentary: incoming.ai_commentary,
      commentary_source: incoming.commentary_source,
    };
  }
  if (!existing.commentary && incoming.commentary) {
    return {
      ...existing,
      commentary: incoming.commentary,
    };
  }
  return existing;
}

function eventToCommentaryFallback(event: WsBallEvent): WsCommentaryEvent | undefined {
  if (!event.ai_commentary) return undefined;
  return {
    type: "commentary",
    match_id: event.match_id,
    ball_id: event.id,
    seq: event.seq,
    innings: event.innings,
    over_display: event.over_display,
    commentary: event.ai_commentary,
    source: event.commentary_source ?? "fallback",
    model: null,
    created_at: event.created_at,
  };
}

function computeIsSynchronized(
  contiguousSeq: number,
  bufferedSize: number,
  match: MatchResponse | null
): boolean {
  if (bufferedSize > 0) return false;
  if (!match) return false;
  return contiguousSeq >= match.last_seq;
}

function drainBufferedEvents(
  ballsBySeq: Map<number, BallResponse>,
  bufferedBySeq: Map<number, WsBallEvent>,
  pendingCommentaryBySeq: Map<number, WsCommentaryEvent>,
  startContiguous: number,
  startMatch: MatchResponse | null
): { contiguousSeq: number; match: MatchResponse | null; drainedAny: boolean } {
  let contiguousSeq = startContiguous;
  let match = startMatch;
  let drainedAny = false;

  while (bufferedBySeq.has(contiguousSeq + 1)) {
    const nextSeq = contiguousSeq + 1;
    const bufferedEvent = bufferedBySeq.get(nextSeq)!;
    bufferedBySeq.delete(nextSeq);

    const pendingComm = pendingCommentaryBySeq.get(nextSeq);
    if (pendingComm) pendingCommentaryBySeq.delete(nextSeq);

    const normalized = attachCommentary(wsEventToBall(bufferedEvent), pendingComm);
    ballsBySeq.set(nextSeq, normalized);
    if (match) {
      match = applyBallMatchState(match, bufferedEvent);
    }
    contiguousSeq = nextSeq;
    drainedAny = true;
  }

  return { contiguousSeq, match, drainedAny };
}

function pruneOlderCycles(
  ballsBySeq: Map<number, BallResponse>,
  pendingCommentaryBySeq: Map<number, WsCommentaryEvent>,
  match: MatchResponse | null,
  contiguousSeq: number,
  prunedThroughSeq: number
): number {
  if (!match) return prunedThroughSeq;
  let nextPruned = prunedThroughSeq;
  const activeCycle = match.cycle_number;

  // Drop balls belonging strictly to older cycles as long as they are already
  // behind the contiguous cursor. This keeps memory bounded for endless demo runs
  // without ever weakening gap detection.
  for (const [seq, ball] of ballsBySeq.entries()) {
    if (seq < contiguousSeq && ball.cycle_number < activeCycle) {
      ballsBySeq.delete(seq);
      pendingCommentaryBySeq.delete(seq);
      if (seq > nextPruned) nextPruned = seq;
    }
  }

  // Also cap retained balls inside an extremely long single cycle while keeping
  // the contiguous cursor intact for WebSocket replay/gap recovery.
  if (ballsBySeq.size > MAX_RETAINED_CURRENT_CYCLE_BALLS) {
    const sortedSeqs = Array.from(ballsBySeq.keys()).sort((a, b) => a - b);
    const excess = sortedSeqs.length - MAX_RETAINED_CURRENT_CYCLE_BALLS;
    for (let i = 0; i < excess; i += 1) {
      const seq = sortedSeqs[i];
      if (seq < contiguousSeq) {
        ballsBySeq.delete(seq);
        pendingCommentaryBySeq.delete(seq);
        if (seq > nextPruned) nextPruned = seq;
      }
    }
  }

  return nextPruned;
}

/**
 * Merge an initial REST match snapshot + ball history without overwriting
 * newer live state or jumping past interior sequence gaps.
 */
export function applyRestHydration(
  state: MatchSyncState,
  freshMatch: MatchResponse,
  restBalls: BallResponse[]
): MatchSyncState {
  if (freshMatch.id !== state.matchId) return state;

  const nextMatch = isNewerOrEqualMatch(freshMatch, state.match)
    ? freshMatch
    : state.match;

  const ballsBySeq = new Map(state.ballsBySeq);
  const bufferedBySeq = new Map(state.bufferedBySeq);
  const pendingCommentaryBySeq = new Map(state.pendingCommentaryBySeq);

  const sortedBalls = [...restBalls]
    .filter((b) => b.match_id === state.matchId && isValidSeq(b.seq))
    .sort((a, b) => a.seq - b.seq);

  let maxSeenSeq = Math.max(state.maxSeenSeq, freshMatch.last_seq);
  let contiguousSeq = state.contiguousSeq;

  // On the very first hydration with no local history yet, if the backend starts
  // returning rows at seq > 1 (e.g., retention purged earlier rows), anchor the
  // contiguous baseline just before the first returned row so we still catch any
  // interior gap without looping forever on purged sequences.
  const isFreshBaseline =
    !state.hasHydrated && ballsBySeq.size === 0 && state.contiguousSeq === 0;
  if (isFreshBaseline && sortedBalls.length > 0 && sortedBalls[0].seq > 1) {
    contiguousSeq = sortedBalls[0].seq - 1;
  }

  // Track which REST balls fill contiguous slots vs. arrive past an interior gap.
  const tempBySeq = new Map<number, BallResponse>();
  for (const ball of sortedBalls) {
    if (ball.seq <= state.prunedThroughSeq) continue;
    const pendingComm = pendingCommentaryBySeq.get(ball.seq);
    const enriched = attachCommentary(ball, pendingComm);
    if (pendingComm) pendingCommentaryBySeq.delete(ball.seq);

    if (ball.seq > maxSeenSeq) maxSeenSeq = ball.seq;
    tempBySeq.set(ball.seq, enriched);
  }

  // Update already-stored balls with newer commentary and fill contiguous cursor forward.
  for (const [seq, ball] of tempBySeq.entries()) {
    const existing = ballsBySeq.get(seq);
    if (existing) {
      ballsBySeq.set(seq, mergeCommentaryIfBetter(existing, ball));
    } else if (seq <= contiguousSeq) {
      ballsBySeq.set(seq, ball);
    }
  }

  while (true) {
    const nextSeq = contiguousSeq + 1;
    if (ballsBySeq.has(nextSeq)) {
      contiguousSeq = nextSeq;
      continue;
    }
    const fromRest = tempBySeq.get(nextSeq);
    if (fromRest) {
      ballsBySeq.set(nextSeq, fromRest);
      bufferedBySeq.delete(nextSeq);
      contiguousSeq = nextSeq;
      continue;
    }
    const fromBuffer = bufferedBySeq.get(nextSeq);
    if (fromBuffer) {
      bufferedBySeq.delete(nextSeq);
      const pendingComm = pendingCommentaryBySeq.get(nextSeq);
      if (pendingComm) pendingCommentaryBySeq.delete(nextSeq);
      ballsBySeq.set(nextSeq, attachCommentary(wsEventToBall(fromBuffer), pendingComm));
      contiguousSeq = nextSeq;
      continue;
    }
    break;
  }

  // Any REST ball strictly past contiguousSeq (interior gap!) stays buffered as
  // a WsBallEvent only if we don't already have it — wait, never advance past it.
  for (const [seq, ball] of tempBySeq.entries()) {
    if (seq > contiguousSeq && !bufferedBySeq.has(seq)) {
      bufferedBySeq.set(seq, {
        ...ball,
        type: "ball",
      });
    }
  }

  const prunedThroughSeq = pruneOlderCycles(
    ballsBySeq,
    pendingCommentaryBySeq,
    nextMatch,
    contiguousSeq,
    state.prunedThroughSeq
  );
  const needsGapRecovery =
    bufferedBySeq.size > 0 || (nextMatch !== null && contiguousSeq < nextMatch.last_seq);

  return {
    matchId: state.matchId,
    match: nextMatch,
    ballsBySeq,
    bufferedBySeq,
    pendingCommentaryBySeq,
    contiguousSeq,
    maxSeenSeq,
    prunedThroughSeq,
    hasHydrated: true,
    needsGapRecovery,
    isSynchronized: computeIsSynchronized(contiguousSeq, bufferedBySeq.size, nextMatch),
  };
}

/**
 * Merge REST gap-recovery results (`since=contiguousSeq`) with buffered WS events.
 * Strictly walks contiguous sequence integers and never skips over a missing seq.
 */
export function applyRestRecovery(
  state: MatchSyncState,
  freshMatch: MatchResponse,
  recoveredBalls: BallResponse[]
): MatchSyncState {
  if (freshMatch.id !== state.matchId) return state;

  const ballsBySeq = new Map(state.ballsBySeq);
  const bufferedBySeq = new Map(state.bufferedBySeq);
  const pendingCommentaryBySeq = new Map(state.pendingCommentaryBySeq);

  const recoveredBySeq = new Map<number, BallResponse>();
  let maxSeenSeq = Math.max(state.maxSeenSeq, freshMatch.last_seq);

  for (const ball of recoveredBalls) {
    if (ball.match_id !== state.matchId || !isValidSeq(ball.seq)) continue;
    if (ball.seq <= state.prunedThroughSeq) continue;

    const pendingComm = pendingCommentaryBySeq.get(ball.seq);
    const enriched = attachCommentary(ball, pendingComm);
    if (pendingComm) pendingCommentaryBySeq.delete(ball.seq);

    if (ball.seq > maxSeenSeq) maxSeenSeq = ball.seq;
    recoveredBySeq.set(ball.seq, enriched);

    const existing = ballsBySeq.get(ball.seq);
    if (existing) {
      ballsBySeq.set(ball.seq, mergeCommentaryIfBetter(existing, enriched));
    }
  }

  let nextMatch = isNewerOrEqualMatch(freshMatch, state.match)
    ? freshMatch
    : state.match;
  let contiguousSeq = state.contiguousSeq;

  // Walk strictly one sequence number at a time so a missing delivery (e.g. 104
  // when 105 is present) keeps contiguousSeq anchored at 103.
  while (true) {
    const nextSeq = contiguousSeq + 1;
    if (ballsBySeq.has(nextSeq)) {
      contiguousSeq = nextSeq;
      continue;
    }
    const fromRest = recoveredBySeq.get(nextSeq);
    if (fromRest) {
      ballsBySeq.set(nextSeq, fromRest);
      bufferedBySeq.delete(nextSeq);
      contiguousSeq = nextSeq;
      continue;
    }
    const fromBuffer = bufferedBySeq.get(nextSeq);
    if (fromBuffer) {
      bufferedBySeq.delete(nextSeq);
      const pendingComm = pendingCommentaryBySeq.get(nextSeq);
      if (pendingComm) pendingCommentaryBySeq.delete(nextSeq);
      ballsBySeq.set(nextSeq, attachCommentary(wsEventToBall(fromBuffer), pendingComm));
      if (nextMatch) {
        nextMatch = applyBallMatchState(nextMatch, fromBuffer);
      }
      contiguousSeq = nextSeq;
      continue;
    }
    break;
  }

  const needsGapRecovery =
    bufferedBySeq.size > 0 || (nextMatch !== null && contiguousSeq < nextMatch.last_seq);

  // If a gap remains (e.g., 104 missing while 105 arrived), keep the prior match
  // snapshot instead of jumping scoreboard state ahead of the missing delivery.
  const resolvedMatch =
    bufferedBySeq.size > 0 && state.match && nextMatch && nextMatch.last_seq > contiguousSeq
      ? state.match
      : nextMatch;

  const prunedThroughSeq = pruneOlderCycles(
    ballsBySeq,
    pendingCommentaryBySeq,
    resolvedMatch,
    contiguousSeq,
    state.prunedThroughSeq
  );

  return {
    matchId: state.matchId,
    match: resolvedMatch,
    ballsBySeq,
    bufferedBySeq,
    pendingCommentaryBySeq,
    contiguousSeq,
    maxSeenSeq,
    prunedThroughSeq,
    hasHydrated: true,
    needsGapRecovery,
    isSynchronized: computeIsSynchronized(contiguousSeq, bufferedBySeq.size, resolvedMatch),
  };
}

/**
 * Process an incoming WebSocket `ball` event with strict sequence validation,
 * deduplication, out-of-order buffering, and gap detection.
 */
export function applyIncomingWsBall(
  state: MatchSyncState,
  event: WsBallEvent
): SyncUpdateResult {
  if (event.match_id !== state.matchId || !isValidSeq(event.seq)) {
    return {
      state,
      changed: false,
      needsGapRecovery: state.needsGapRecovery,
      needsMatchRefresh: false,
      reason: "invalid",
    };
  }

  const seq = event.seq;
  if (seq <= state.prunedThroughSeq) {
    return {
      state,
      changed: false,
      needsGapRecovery: state.needsGapRecovery,
      needsMatchRefresh: false,
      reason: "duplicate",
    };
  }

  // Case 1: Already processed — ignore duplicate ball, optionally enrich commentary.
  const existing = state.ballsBySeq.get(seq);
  if (existing) {
    const pendingComm = state.pendingCommentaryBySeq.get(seq);
    const enriched = attachCommentary(
      existing,
      pendingComm ?? (existing.ai_commentary ? undefined : eventToCommentaryFallback(event))
    );
    if (enriched === existing && !pendingComm) {
      return {
        state,
        changed: false,
        needsGapRecovery: state.needsGapRecovery,
        needsMatchRefresh: false,
        reason: "duplicate",
      };
    }
    const ballsBySeq = new Map(state.ballsBySeq);
    ballsBySeq.set(seq, enriched);
    const pendingCommentaryBySeq = pendingComm
      ? new Map(state.pendingCommentaryBySeq)
      : state.pendingCommentaryBySeq;
    if (pendingComm) pendingCommentaryBySeq.delete(seq);

    return {
      state: {
        ...state,
        ballsBySeq,
        pendingCommentaryBySeq,
      },
      changed: enriched !== existing,
      needsGapRecovery: state.needsGapRecovery,
      needsMatchRefresh: false,
      reason: "duplicate",
    };
  }

  // Case 2: Duplicate inside the out-of-order buffer.
  const bufferedExisting = state.bufferedBySeq.get(seq);
  if (bufferedExisting) {
    if (!bufferedExisting.ai_commentary && event.ai_commentary) {
      const bufferedBySeq = new Map(state.bufferedBySeq);
      bufferedBySeq.set(seq, {
        ...bufferedExisting,
        commentary: event.commentary ?? event.ai_commentary,
        ai_commentary: event.ai_commentary,
        commentary_source: event.commentary_source,
      });
      return {
        state: { ...state, bufferedBySeq },
        changed: false,
        needsGapRecovery: true,
        needsMatchRefresh: false,
        reason: "duplicate",
      };
    }
    return {
      state,
      changed: false,
      needsGapRecovery: true,
      needsMatchRefresh: false,
      reason: "duplicate",
    };
  }

  // Case 3: Older than contiguous cursor (already passed without storing, e.g. stale frame).
  if (seq <= state.contiguousSeq) {
    return {
      state,
      changed: false,
      needsGapRecovery: state.needsGapRecovery,
      needsMatchRefresh: false,
      reason: "duplicate",
    };
  }

  // Case 4: Sequence gap detected (e.g. received 105 while contiguousSeq is 103).
  // Buffer it and DO NOT advance contiguousSeq or scoreboard past missing 104.
  if (seq > state.contiguousSeq + 1) {
    const bufferedBySeq = new Map(state.bufferedBySeq);
    bufferedBySeq.set(seq, event);
    return {
      state: {
        ...state,
        bufferedBySeq,
        maxSeenSeq: Math.max(state.maxSeenSeq, seq),
        needsGapRecovery: true,
        isSynchronized: false,
      },
      changed: true,
      needsGapRecovery: true,
      needsMatchRefresh: false,
      reason: "gap",
    };
  }

  // Case 5: Exact next contiguous delivery (seq === contiguousSeq + 1).
  const ballsBySeq = new Map(state.ballsBySeq);
  const bufferedBySeq = new Map(state.bufferedBySeq);
  const pendingCommentaryBySeq = new Map(state.pendingCommentaryBySeq);

  const pendingComm = pendingCommentaryBySeq.get(seq);
  if (pendingComm) pendingCommentaryBySeq.delete(seq);

  const normalized = attachCommentary(wsEventToBall(event), pendingComm);
  ballsBySeq.set(seq, normalized);

  const prevMatch = state.match;
  let nextMatch = prevMatch ? applyBallMatchState(prevMatch, event) : null;
  let needsMatchRefresh = Boolean(
    prevMatch &&
      !event.match_state &&
      (event.cycle_number > prevMatch.cycle_number || event.innings !== prevMatch.innings)
  );

  // Drain any contiguous buffered deliveries that were waiting behind this seq.
  const drained = drainBufferedEvents(
    ballsBySeq,
    bufferedBySeq,
    pendingCommentaryBySeq,
    seq,
    nextMatch
  );
  nextMatch = drained.match;
  if (drained.drainedAny && !event.match_state) {
    needsMatchRefresh = true;
  }

  const contiguousSeq = drained.contiguousSeq;
  const maxSeenSeq = Math.max(state.maxSeenSeq, contiguousSeq);
  const needsGapRecovery =
    bufferedBySeq.size > 0 || (nextMatch !== null && contiguousSeq < nextMatch.last_seq);

  const prunedThroughSeq = pruneOlderCycles(
    ballsBySeq,
    pendingCommentaryBySeq,
    nextMatch,
    contiguousSeq,
    state.prunedThroughSeq
  );

  return {
    state: {
      ...state,
      match: nextMatch,
      ballsBySeq,
      bufferedBySeq,
      pendingCommentaryBySeq,
      contiguousSeq,
      maxSeenSeq,
      prunedThroughSeq,
      needsGapRecovery,
      isSynchronized: computeIsSynchronized(contiguousSeq, bufferedBySeq.size, nextMatch),
    },
    changed: true,
    needsGapRecovery,
    needsMatchRefresh,
    reason: "applied",
  };
}

/**
 * Process an asynchronous WebSocket `commentary` event independently of ball order.
 */
export function applyIncomingWsCommentary(
  state: MatchSyncState,
  event: WsCommentaryEvent
): SyncUpdateResult {
  if (event.match_id !== state.matchId || !isValidSeq(event.seq)) {
    return {
      state,
      changed: false,
      needsGapRecovery: state.needsGapRecovery,
      needsMatchRefresh: false,
      reason: "invalid",
    };
  }

  const seq = event.seq;
  if (seq <= state.prunedThroughSeq) {
    return {
      state,
      changed: false,
      needsGapRecovery: state.needsGapRecovery,
      needsMatchRefresh: false,
      reason: "duplicate",
    };
  }

  const existing = state.ballsBySeq.get(seq);
  if (existing) {
    const updated = attachCommentary(existing, event);
    if (updated === existing) {
      return {
        state,
        changed: false,
        needsGapRecovery: state.needsGapRecovery,
        needsMatchRefresh: false,
        reason: "duplicate",
      };
    }
    const ballsBySeq = new Map(state.ballsBySeq);
    ballsBySeq.set(seq, updated);
    return {
      state: { ...state, ballsBySeq },
      changed: true,
      needsGapRecovery: state.needsGapRecovery,
      needsMatchRefresh: false,
      reason: "commentary",
    };
  }

  // Ball is either buffered waiting for a gap or hasn't arrived yet — store commentary.
  const prevPending = state.pendingCommentaryBySeq.get(seq);
  if (
    prevPending &&
    prevPending.commentary === event.commentary &&
    prevPending.source === event.source
  ) {
    return {
      state,
      changed: false,
      needsGapRecovery: state.needsGapRecovery,
      needsMatchRefresh: false,
      reason: "duplicate",
    };
  }

  const pendingCommentaryBySeq = new Map(state.pendingCommentaryBySeq);
  pendingCommentaryBySeq.set(seq, event);
  trimPendingCommentary(pendingCommentaryBySeq);

  return {
    state: { ...state, pendingCommentaryBySeq },
    changed: false,
    needsGapRecovery: state.needsGapRecovery,
    needsMatchRefresh: false,
    reason: "commentary",
  };
}

/**
 * Apply a `match_status` WebSocket event (innings break, 2nd innings, new cycle).
 */
export function applyIncomingWsMatchStatus(
  state: MatchSyncState,
  event: WsMatchStatusEvent
): SyncUpdateResult {
  if (event.match_id !== state.matchId || !state.match) {
    return {
      state,
      changed: false,
      needsGapRecovery: state.needsGapRecovery,
      needsMatchRefresh: event.match_id === state.matchId,
    };
  }

  const nextMatch = applyMatchStatusEvent(state.match, event);
  if (nextMatch === state.match) {
    return {
      state,
      changed: false,
      needsGapRecovery: state.needsGapRecovery,
      needsMatchRefresh: false,
      reason: "duplicate",
    };
  }

  const ballsBySeq = new Map(state.ballsBySeq);
  const pendingCommentaryBySeq = new Map(state.pendingCommentaryBySeq);
  const prunedThroughSeq = pruneOlderCycles(
    ballsBySeq,
    pendingCommentaryBySeq,
    nextMatch,
    state.contiguousSeq,
    state.prunedThroughSeq
  );

  return {
    state: {
      ...state,
      match: nextMatch,
      ballsBySeq,
      pendingCommentaryBySeq,
      prunedThroughSeq,
      isSynchronized: computeIsSynchronized(
        state.contiguousSeq,
        state.bufferedBySeq.size,
        nextMatch
      ),
    },
    changed: true,
    needsGapRecovery: state.contiguousSeq < nextMatch.last_seq || state.bufferedBySeq.size > 0,
    needsMatchRefresh: true,
    reason: "applied",
  };
}

export function selectCurrentCycleBallsAsc(state: MatchSyncState): BallResponse[] {
  if (!state.match) return [];
  return getCycleBallsAsc(state.ballsBySeq, state.match.cycle_number);
}

export function selectCurrentCycleBallsDesc(state: MatchSyncState): BallResponse[] {
  const asc = selectCurrentCycleBallsAsc(state);
  asc.reverse();
  return asc;
}
