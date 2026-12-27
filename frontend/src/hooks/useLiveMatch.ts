"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { fetchBallsSince, fetchMatch } from "@/lib/api";
import { buildMatchWsUrl } from "@/lib/config";
import {
  applyBallMatchState,
  applyMatchStatusEvent,
  attachCommentary,
  getCycleBallsAsc,
  wsEventToBall,
} from "@/lib/matchState";
import type { WsChatEvent } from "@/types/chat";
import type {
  BallResponse,
  ConnectionState,
  MatchResponse,
  WsBallEvent,
  WsCommentaryEvent,
  WsIncomingEvent,
  WsMatchStatusEvent,
} from "@/types/match";
import type {
  WsLeaderboardUpdatedEvent,
  WsPredictionLockedEvent,
  WsPredictionScoredEvent,
} from "@/types/predictions";

const RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];

export interface LiveMatchEventCallbacks {
  onPredictionLocked?: (event: WsPredictionLockedEvent) => void;
  onPredictionScored?: (event: WsPredictionScoredEvent) => void;
  onLeaderboardUpdated?: (event: WsLeaderboardUpdatedEvent) => void;
  onChatMessage?: (event: WsChatEvent) => void;
  onReconnected?: () => void;
}

export interface LiveMatchHookState {
  match: MatchResponse | null;
  ballsAsc: BallResponse[];
  connectionState: ConnectionState;
  isLoading: boolean;
  error: string | null;
  lastSeq: number;
  lastLiveSeq: number | null;
  reconnectAttempt: number;
  gapRecoveries: number;
  retryLoad: () => void;
  reconnectNow: () => void;
}

export function useLiveMatch(
  matchId: string,
  callbacks?: LiveMatchEventCallbacks
): LiveMatchHookState {
  const [match, setMatch] = useState<MatchResponse | null>(null);
  const [ballsAsc, setBallsAsc] = useState<BallResponse[]>([]);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("disconnected");
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSeq, setLastSeq] = useState<number>(0);
  const [lastLiveSeq, setLastLiveSeq] = useState<number | null>(null);
  const [reconnectAttempt, setReconnectAttempt] = useState<number>(0);
  const [gapRecoveries, setGapRecoveries] = useState<number>(0);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const matchRef = useRef<MatchResponse | null>(null);
  const ballsBySeqRef = useRef<Map<number, BallResponse>>(new Map());
  const pendingCommentaryRef = useRef<Map<number, WsCommentaryEvent>>(new Map());
  const contiguousSeqRef = useRef<number>(0);
  const maxSeenSeqRef = useRef<number>(0);
  const socketRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptRef = useRef<number>(0);
  const connectionGenRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(false);
  const gapInFlightRef = useRef<boolean>(false);
  const pendingGapRef = useRef<boolean>(false);
  const matchRefreshInFlightRef = useRef<boolean>(false);
  const openSocketRef = useRef<((gen: number, isReconnect: boolean) => void) | null>(null);
  const callbacksRef = useRef<LiveMatchEventCallbacks | undefined>(callbacks);

  useEffect(() => {
    callbacksRef.current = callbacks;
  }, [callbacks]);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const closeCurrentSocket = useCallback(() => {
    const existing = socketRef.current;
    socketRef.current = null;
    if (existing) {
      existing.onopen = null;
      existing.onmessage = null;
      existing.onerror = null;
      existing.onclose = null;
      if (
        existing.readyState === WebSocket.OPEN ||
        existing.readyState === WebSocket.CONNECTING
      ) {
        existing.close(1000, "Client closing connection");
      }
    }
  }, []);

  const syncDerivedBalls = useCallback(() => {
    const currentMatch = matchRef.current;
    if (!currentMatch) {
      setBallsAsc([]);
      return;
    }
    setBallsAsc(getCycleBallsAsc(ballsBySeqRef.current, currentMatch.cycle_number));
  }, []);

  const updateMatch = useCallback(
    (next: MatchResponse) => {
      matchRef.current = next;
      setMatch(next);
    },
    []
  );

  const refreshAuthoritativeMatch = useCallback(
    async (gen: number) => {
      if (matchRefreshInFlightRef.current) return;
      matchRefreshInFlightRef.current = true;
      try {
        const fresh = await fetchMatch(matchId);
        if (!mountedRef.current || gen !== connectionGenRef.current) return;
        const prev = matchRef.current;
        if (
          !prev ||
          fresh.cycle_number > prev.cycle_number ||
          fresh.last_seq >= prev.last_seq
        ) {
          updateMatch(fresh);
          syncDerivedBalls();
        }
      } catch {
        // Non-fatal; next live event or reconnect will resync.
      } finally {
        matchRefreshInFlightRef.current = false;
      }
    },
    [matchId, syncDerivedBalls, updateMatch]
  );

  const recoverSequenceGap = useCallback(
    async (gen: number) => {
      if (gapInFlightRef.current) {
        pendingGapRef.current = true;
        return;
      }
      gapInFlightRef.current = true;
      try {
        do {
          pendingGapRef.current = false;
          const since = contiguousSeqRef.current;
          const [ballsRes, freshMatch] = await Promise.all([
            fetchBallsSince(matchId, since),
            fetchMatch(matchId),
          ]);
          if (!mountedRef.current || gen !== connectionGenRef.current) return;

          for (const ball of ballsRes.balls) {
            const pending = pendingCommentaryRef.current.get(ball.seq);
            const merged = attachCommentary(ball, pending);
            if (pending) pendingCommentaryRef.current.delete(ball.seq);
            ballsBySeqRef.current.set(ball.seq, merged);
            if (ball.seq > maxSeenSeqRef.current) {
              maxSeenSeqRef.current = ball.seq;
            }
          }

          const highestReturned = ballsRes.balls.length
            ? ballsRes.balls[ballsRes.balls.length - 1].seq
            : since;
          let nextContiguous = Math.max(since, highestReturned);
          while (ballsBySeqRef.current.has(nextContiguous + 1)) {
            nextContiguous += 1;
          }
          contiguousSeqRef.current = nextContiguous;
          maxSeenSeqRef.current = Math.max(maxSeenSeqRef.current, nextContiguous);

          setLastSeq(contiguousSeqRef.current);
          setGapRecoveries((count) => count + 1);
          updateMatch(freshMatch);
          syncDerivedBalls();
        } while (pendingGapRef.current && mountedRef.current && gen === connectionGenRef.current);
      } catch {
        // Keep contiguousSeqRef unchanged so next reconnect or ball retries recovery.
      } finally {
        gapInFlightRef.current = false;
      }
    },
    [matchId, syncDerivedBalls, updateMatch]
  );

  const handleWsEvent = useCallback(
    (event: WsIncomingEvent, gen: number) => {
      if (!mountedRef.current || gen !== connectionGenRef.current) return;

      if (event.type === "ball") {
        const ballEvent = event as WsBallEvent;
        if (ballEvent.match_id !== matchId) return;

        const existing = ballsBySeqRef.current.get(ballEvent.seq);
        const pendingComm = pendingCommentaryRef.current.get(ballEvent.seq);
        if (pendingComm) {
          pendingCommentaryRef.current.delete(ballEvent.seq);
        }

        if (existing) {
          // Duplicate ball guard: ignore ball duplicate, only enrich missing commentary.
          const enriched = attachCommentary(
            existing,
            pendingComm ??
              (ballEvent.ai_commentary && !existing.ai_commentary
                ? {
                    type: "commentary",
                    match_id: ballEvent.match_id,
                    ball_id: ballEvent.id,
                    seq: ballEvent.seq,
                    innings: ballEvent.innings,
                    over_display: ballEvent.over_display,
                    commentary: ballEvent.ai_commentary,
                    source: ballEvent.commentary_source ?? "fallback",
                    model: null,
                    created_at: ballEvent.created_at,
                  }
                : undefined)
          );
          if (enriched !== existing) {
            ballsBySeqRef.current.set(ballEvent.seq, enriched);
            syncDerivedBalls();
          }
          return;
        }

        const normalized = attachCommentary(wsEventToBall(ballEvent), pendingComm);
        ballsBySeqRef.current.set(ballEvent.seq, normalized);

        const prevContiguous = contiguousSeqRef.current;
        if (ballEvent.seq > maxSeenSeqRef.current) {
          maxSeenSeqRef.current = ballEvent.seq;
        }

        const prevMatch = matchRef.current;
        if (prevMatch) {
          const nextMatch = applyBallMatchState(prevMatch, ballEvent);
          updateMatch(nextMatch);
          if (
            !ballEvent.match_state &&
            (ballEvent.cycle_number > prevMatch.cycle_number ||
              ballEvent.innings !== prevMatch.innings)
          ) {
            void refreshAuthoritativeMatch(gen);
          }
        }

        if (ballEvent.seq === prevContiguous + 1) {
          let advanced = ballEvent.seq;
          while (ballsBySeqRef.current.has(advanced + 1)) {
            advanced += 1;
          }
          contiguousSeqRef.current = advanced;
          setLastSeq(advanced);
        } else if (ballEvent.seq > prevContiguous + 1) {
          // Sequence gap detected — recover missing deliveries via REST replay.
          void recoverSequenceGap(gen);
        }

        if (ballEvent.match_state) {
          setLastLiveSeq(ballEvent.seq);
        }
        syncDerivedBalls();
        return;
      }

      if (event.type === "commentary") {
        const commEvent = event as WsCommentaryEvent;
        if (commEvent.match_id !== matchId) return;

        const existing = ballsBySeqRef.current.get(commEvent.seq);
        if (!existing) {
          // Commentary arrived before its ball; buffer until the ball arrives.
          pendingCommentaryRef.current.set(commEvent.seq, commEvent);
          return;
        }

        const updated = attachCommentary(existing, commEvent);
        if (updated !== existing) {
          ballsBySeqRef.current.set(commEvent.seq, updated);
          syncDerivedBalls();
        }
        return;
      }

      if (event.type === "match_status") {
        const statusEvent = event as WsMatchStatusEvent;
        if (statusEvent.match_id !== matchId) return;

        const prev = matchRef.current;
        if (prev) {
          updateMatch(applyMatchStatusEvent(prev, statusEvent));
          syncDerivedBalls();
        }
        void refreshAuthoritativeMatch(gen);
        return;
      }

      if (event.type === "prediction_locked") {
        const lockEvent = event as WsPredictionLockedEvent;
        if (lockEvent.match_id !== matchId) return;
        callbacksRef.current?.onPredictionLocked?.(lockEvent);
        return;
      }

      if (event.type === "prediction_scored") {
        const scoredEvent = event as WsPredictionScoredEvent;
        if (scoredEvent.match_id !== matchId) return;
        callbacksRef.current?.onPredictionScored?.(scoredEvent);
        return;
      }

      if (event.type === "leaderboard_updated") {
        const lbEvent = event as WsLeaderboardUpdatedEvent;
        if (lbEvent.match_id !== matchId) return;
        callbacksRef.current?.onLeaderboardUpdated?.(lbEvent);
        return;
      }

      if (event.type === "chat") {
        const chatEvent = event as WsChatEvent;
        if (chatEvent.match_id !== matchId) return;
        callbacksRef.current?.onChatMessage?.(chatEvent);
      }
    },
    [
      matchId,
      recoverSequenceGap,
      refreshAuthoritativeMatch,
      syncDerivedBalls,
      updateMatch,
    ]
  );

  const openSocket = useCallback(
    (gen: number, isReconnect: boolean) => {
      if (!mountedRef.current || gen !== connectionGenRef.current) return;
      clearReconnectTimer();
      closeCurrentSocket();

      setConnectionState(isReconnect ? "reconnecting" : "connecting");

      const wsUrl = buildMatchWsUrl(matchId, contiguousSeqRef.current);
      const socket = new WebSocket(wsUrl);
      socketRef.current = socket;

      socket.onopen = () => {
        if (!mountedRef.current || gen !== connectionGenRef.current) {
          socket.close(1000, "Stale socket");
          return;
        }
        attemptRef.current = 0;
        setReconnectAttempt(0);
        setConnectionState("connected");
        if (isReconnect) {
          callbacksRef.current?.onReconnected?.();
        }
      };

      socket.onmessage = (messageEvent: MessageEvent<string>) => {
        if (!mountedRef.current || gen !== connectionGenRef.current) return;
        try {
          const parsed = JSON.parse(messageEvent.data) as WsIncomingEvent;
          if (parsed && typeof parsed.type === "string") {
            handleWsEvent(parsed, gen);
          }
        } catch {
          // Ignore malformed frames without crashing the live stream.
        }
      };

      socket.onerror = () => {
        // Close event always follows and triggers backoff reconnect.
      };

      socket.onclose = () => {
        if (!mountedRef.current || gen !== connectionGenRef.current) return;
        if (socketRef.current === socket) {
          socketRef.current = null;
        }
        const delayIdx = Math.min(
          attemptRef.current,
          RECONNECT_BACKOFF_MS.length - 1
        );
        const jitter = Math.floor(Math.random() * 250);
        const delayMs = RECONNECT_BACKOFF_MS[delayIdx] + jitter;
        attemptRef.current += 1;
        setReconnectAttempt(attemptRef.current);
        setConnectionState("reconnecting");

        reconnectTimerRef.current = setTimeout(() => {
          reconnectTimerRef.current = null;
          openSocketRef.current?.(gen, true);
        }, delayMs);
      };
    },
    [clearReconnectTimer, closeCurrentSocket, handleWsEvent, matchId]
  );

  useEffect(() => {
    openSocketRef.current = openSocket;
  }, [openSocket]);

  useEffect(() => {
    mountedRef.current = true;
    const gen = ++connectionGenRef.current;
    const controller = new AbortController();

    async function hydrateAndConnect() {
      setIsLoading(true);
      setError(null);
      setConnectionState("connecting");
      ballsBySeqRef.current.clear();
      pendingCommentaryRef.current.clear();
      contiguousSeqRef.current = 0;
      maxSeenSeqRef.current = 0;
      attemptRef.current = 0;
      setReconnectAttempt(0);
      setLastLiveSeq(null);

      try {
        const [initialMatch, ballsRes] = await Promise.all([
          fetchMatch(matchId, controller.signal),
          fetchBallsSince(matchId, 0, controller.signal),
        ]);
        if (!mountedRef.current || gen !== connectionGenRef.current) return;

        let maxSeq = 0;
        for (const ball of ballsRes.balls) {
          ballsBySeqRef.current.set(ball.seq, ball);
          if (ball.seq > maxSeq) maxSeq = ball.seq;
        }
        const initialLastSeq = Math.max(maxSeq, initialMatch.last_seq);
        contiguousSeqRef.current = maxSeq;
        maxSeenSeqRef.current = initialLastSeq;

        updateMatch(initialMatch);
        setLastSeq(maxSeq);
        setBallsAsc(getCycleBallsAsc(ballsBySeqRef.current, initialMatch.cycle_number));
        setIsLoading(false);

        openSocket(gen, false);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!mountedRef.current || gen !== connectionGenRef.current) return;
        const message =
          err instanceof Error
            ? err.message
            : "Failed to load match data from the backend.";
        setError(message);
        setConnectionState("disconnected");
        setIsLoading(false);
      }
    }

    void hydrateAndConnect();

    return () => {
      mountedRef.current = false;
      connectionGenRef.current += 1;
      controller.abort();
      clearReconnectTimer();
      closeCurrentSocket();
    };
  }, [clearReconnectTimer, closeCurrentSocket, matchId, openSocket, reloadNonce, updateMatch]);

  const retryLoad = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const reconnectNow = useCallback(() => {
    attemptRef.current = 0;
    setReconnectAttempt(0);
    openSocket(connectionGenRef.current, true);
  }, [openSocket]);

  return {
    match,
    ballsAsc,
    connectionState,
    isLoading,
    error,
    lastSeq,
    lastLiveSeq,
    reconnectAttempt,
    gapRecoveries,
    retryLoad,
    reconnectNow,
  };
}
