import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { buildMatchScorecard } from "@krikbuzz/shared/lib/scorecard";
import type { WsChatEvent } from "@krikbuzz/shared/types/chat";
import type {
  BallResponse,
  ConnectionState,
  InningsSummaryResponse,
  MatchResponse,
  MatchScorecardResponse,
  WsBallEvent,
  WsCommentaryEvent,
  WsIncomingEvent,
  WsInningsSummaryEvent,
  WsMatchStatusEvent,
} from "@krikbuzz/shared/types/match";
import type {
  WsLeaderboardUpdatedEvent,
  WsPredictionLockedEvent,
  WsPredictionScoredEvent,
} from "@krikbuzz/shared/types/predictions";

import { apiClient } from "@/services/api";
import { buildMatchWsUrl } from "@/services/config";
import {
  applyIncomingWsBall,
  applyIncomingWsCommentary,
  applyIncomingWsMatchStatus,
  applyRestHydration,
  applyRestRecovery,
  computeReconnectDelayMs,
  createInitialSyncState,
  selectCurrentCycleBallsAsc,
  selectCurrentCycleBallsDesc,
  type MatchSyncState,
} from "./matchSync";

export interface LiveMatchEventCallbacks {
  onInitialHydrated?: (match: MatchResponse, lastSeq: number) => void;
  onLiveBallApplied?: (ball: BallResponse, isLive: boolean) => void;
  onLiveStatusChanged?: (match: MatchResponse, isLive: boolean) => void;
  onPredictionLocked?: (event: WsPredictionLockedEvent) => void;
  onPredictionScored?: (event: WsPredictionScoredEvent) => void;
  onLeaderboardUpdated?: (event: WsLeaderboardUpdatedEvent) => void;
  onChatMessage?: (event: WsChatEvent) => void;
  onReconnected?: () => void;
}

export interface LiveMatchState {
  match: MatchResponse | null;
  scorecard: MatchScorecardResponse | null;
  inningsSummaries: Record<string, InningsSummaryResponse>;
  ballsAsc: BallResponse[];
  ballsDesc: BallResponse[];
  connectionState: ConnectionState;
  isLoading: boolean;
  isRefreshing: boolean;
  isSyncingGap: boolean;
  isSynchronized: boolean;
  error: string | null;
  lastSeq: number;
  bufferedCount: number;
  reconnectAttempt: number;
  gapRecoveries: number;
  retryLoad: () => void;
  refresh: () => void;
  refreshMatchState: () => Promise<void>;
  reconnectNow: () => void;
  requestInningsSummary: (
    cycleNumber: number,
    innings: number
  ) => Promise<void>;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * Match-scoped real-time hook managing:
 * - Initial REST hydration (`GET /api/matches/{id}` + `/balls?since=0`)
 * - Single WebSocket connection (`/ws?matchId={id}&since={contiguousSeq}`)
 * - Strict sequence deduplication, out-of-order buffering, and REST gap recovery
 * - Independent async commentary attachment
 * - Capped exponential reconnect with jitter
 * - React Native AppState background suspend / foreground recovery
 */
export function useLiveMatch(
  matchId: string,
  callbacks?: LiveMatchEventCallbacks
): LiveMatchState {
  const [match, setMatch] = useState<MatchResponse | null>(null);
  const [serverScorecard, setServerScorecard] =
    useState<MatchScorecardResponse | null>(null);
  const [inningsSummaries, setInningsSummaries] = useState<
    Record<string, InningsSummaryResponse>
  >({});
  const [ballsAsc, setBallsAsc] = useState<BallResponse[]>([]);
  const [ballsDesc, setBallsDesc] = useState<BallResponse[]>([]);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("disconnected");
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSyncingGap, setIsSyncingGap] = useState(false);
  const [isSynchronized, setIsSynchronized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSeq, setLastSeq] = useState(0);
  const [bufferedCount, setBufferedCount] = useState(0);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [gapRecoveries, setGapRecoveries] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);

  const syncRef = useRef<MatchSyncState>(createInitialSyncState(matchId));
  const socketRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptRef = useRef(0);
  const sessionGenRef = useRef(0);
  const mountedRef = useRef(false);
  const appStateRef = useRef<string>(AppState.currentState ?? "active");
  const backgroundedRef = useRef(false);
  const recoveryInFlightRef = useRef(false);
  const pendingRecoveryRef = useRef(false);
  const matchRefreshInFlightRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const openSocketRef = useRef<((gen: number, isReconnect: boolean) => void) | null>(
    null
  );
  const callbacksRef = useRef<LiveMatchEventCallbacks | undefined>(callbacks);

  useEffect(() => {
    callbacksRef.current = callbacks;
  }, [callbacks]);

  const commitSyncState = useCallback((next: MatchSyncState) => {
    syncRef.current = next;
    setMatch(next.match);
    setBallsAsc(selectCurrentCycleBallsAsc(next));
    setBallsDesc(selectCurrentCycleBallsDesc(next));
    setLastSeq(next.contiguousSeq);
    setBufferedCount(next.bufferedBySeq.size);
    setIsSynchronized(next.isSynchronized);
  }, []);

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

  const refreshAuthoritativeMatch = useCallback(
    async (gen: number) => {
      if (matchRefreshInFlightRef.current) return;
      matchRefreshInFlightRef.current = true;
      try {
        const freshMatch = await apiClient.fetchMatch(
          matchId,
          abortControllerRef.current?.signal
        );
        if (!mountedRef.current || gen !== sessionGenRef.current) return;
        const current = syncRef.current;
        const merged = applyRestRecovery(current, freshMatch, []);
        commitSyncState(merged);
      } catch {
        // Non-fatal; next live event or reconnect will refresh.
      } finally {
        matchRefreshInFlightRef.current = false;
      }
    },
    [commitSyncState, matchId]
  );

  const recoverSequenceGap = useCallback(
    async (gen: number, countAsGapRecovery: boolean): Promise<boolean> => {
      if (recoveryInFlightRef.current) {
        pendingRecoveryRef.current = true;
        return false;
      }
      recoveryInFlightRef.current = true;
      if (mountedRef.current && gen === sessionGenRef.current) {
        setIsSyncingGap(true);
      }

      let succeeded = false;
      try {
        do {
          pendingRecoveryRef.current = false;
          const since = syncRef.current.contiguousSeq;
          const signal = abortControllerRef.current?.signal;
          const [freshMatch, ballsRes, freshScorecard] = await Promise.all([
            apiClient.fetchMatch(matchId, signal),
            apiClient.fetchBallsSince(matchId, since, signal),
            apiClient.fetchScorecard(matchId, signal).catch(() => null),
          ]);
          if (!mountedRef.current || gen !== sessionGenRef.current) return false;

          const merged = applyRestRecovery(
            syncRef.current,
            freshMatch,
            ballsRes.balls
          );
          commitSyncState(merged);
          if (freshScorecard) {
            setServerScorecard((prev) =>
              !prev ||
              freshScorecard.cycle_number > prev.cycle_number ||
              (freshScorecard.cycle_number === prev.cycle_number &&
                freshScorecard.last_seq >= prev.last_seq)
                ? freshScorecard
                : prev
            );
          }
          // Recovery/replay updates the sound baseline silently (never plays old bursts).
          if (merged.match) {
            callbacksRef.current?.onInitialHydrated?.(
              merged.match,
              merged.contiguousSeq
            );
          }
          succeeded = true;

          if (countAsGapRecovery) {
            setGapRecoveries((count) => count + 1);
          }

          // If an interior gap still exists, stop looping tightly and let the
          // next reconnect or incoming event trigger another recovery pass.
          if (merged.needsGapRecovery && ballsRes.balls.length === 0) {
            pendingRecoveryRef.current = false;
          }
        } while (
          pendingRecoveryRef.current &&
          mountedRef.current &&
          gen === sessionGenRef.current
        );
      } catch (err) {
        if (!isAbortError(err)) {
          // Keep contiguousSeq unchanged so the next retry/reconnect recovers safely.
        }
      } finally {
        recoveryInFlightRef.current = false;
        if (mountedRef.current && gen === sessionGenRef.current) {
          setIsSyncingGap(false);
        }
      }
      return succeeded;
    },
    [commitSyncState, matchId]
  );

  const scheduleReconnect = useCallback(
    (gen: number) => {
      if (
        !mountedRef.current ||
        gen !== sessionGenRef.current ||
        backgroundedRef.current
      ) {
        return;
      }
      clearReconnectTimer();

      const delayMs = computeReconnectDelayMs(attemptRef.current);
      attemptRef.current += 1;
      setReconnectAttempt(attemptRef.current);
      setConnectionState("reconnecting");

      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (
          !mountedRef.current ||
          gen !== sessionGenRef.current ||
          backgroundedRef.current
        ) {
          return;
        }
        openSocketRef.current?.(gen, true);
      }, delayMs);
    },
    [clearReconnectTimer]
  );

  const handleWsEvent = useCallback(
    (event: WsIncomingEvent, gen: number) => {
      if (!mountedRef.current || gen !== sessionGenRef.current) return;

      if (event.type === "ball") {
        const ballEvent = event as WsBallEvent;
        const result = applyIncomingWsBall(syncRef.current, ballEvent);
        if (result.state !== syncRef.current) {
          commitSyncState(result.state);
        }
        // Only treat newly applied deliveries carrying a live match_state
        // snapshot as live audio candidates (replayed balls omit match_state).
        if (result.reason === "applied" && result.state.match) {
          const isLiveDelivery = Boolean(ballEvent.match_state) && !result.needsGapRecovery;
          const persisted = result.state.ballsBySeq.get(ballEvent.seq);
          if (persisted) {
            callbacksRef.current?.onLiveBallApplied?.(persisted, isLiveDelivery);
          }
          callbacksRef.current?.onLiveStatusChanged?.(
            result.state.match,
            isLiveDelivery
          );
        }
        if (result.needsGapRecovery) {
          void recoverSequenceGap(gen, true);
        } else if (result.needsMatchRefresh) {
          void refreshAuthoritativeMatch(gen);
        }
        return;
      }

      if (event.type === "commentary") {
        const result = applyIncomingWsCommentary(
          syncRef.current,
          event as WsCommentaryEvent
        );
        if (result.state !== syncRef.current) {
          commitSyncState(result.state);
        }
        return;
      }

      if (event.type === "match_status") {
        const result = applyIncomingWsMatchStatus(
          syncRef.current,
          event as WsMatchStatusEvent
        );
        if (result.state !== syncRef.current) {
          commitSyncState(result.state);
          if (result.state.match && result.reason === "applied") {
            callbacksRef.current?.onLiveStatusChanged?.(
              result.state.match,
              !result.needsGapRecovery
            );
          }
        }
        if (result.needsMatchRefresh) {
          void refreshAuthoritativeMatch(gen);
        }
        return;
      }

      // Non-ball events NEVER touch syncRef or advance contiguousSeq.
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

      if (event.type === "innings_summary") {
        const sumEvent = event as WsInningsSummaryEvent;
        if (sumEvent.match_id !== matchId) return;
        const key = `${sumEvent.cycle_number}:${sumEvent.innings}`;
        const normalized: InningsSummaryResponse = {
          match_id: sumEvent.match_id,
          cycle_number: sumEvent.cycle_number,
          innings: sumEvent.innings,
          status: sumEvent.status,
          overview: sumEvent.overview,
          highlights: Array.isArray(sumEvent.highlights)
            ? sumEvent.highlights.slice(0, 3)
            : [],
          provider: sumEvent.provider,
          model: sumEvent.model,
          updated_at: sumEvent.updated_at,
        };
        setInningsSummaries((prev) => ({ ...prev, [key]: normalized }));
        return;
      }

      if (event.type === "chat") {
        const chatEvent = event as WsChatEvent;
        if (chatEvent.match_id !== matchId) return;
        callbacksRef.current?.onChatMessage?.(chatEvent);
      }
    },
    [commitSyncState, recoverSequenceGap, refreshAuthoritativeMatch]
  );

  const openSocket = useCallback(
    (gen: number, isReconnect: boolean) => {
      if (
        !mountedRef.current ||
        gen !== sessionGenRef.current ||
        backgroundedRef.current
      ) {
        return;
      }
      clearReconnectTimer();
      closeCurrentSocket();

      setConnectionState(isReconnect ? "reconnecting" : "connecting");

      // Public live match stream — never pass JWT unless backend enables WS_REQUIRE_AUTH.
      const wsUrl = buildMatchWsUrl(matchId, syncRef.current.contiguousSeq);
      const socket = new WebSocket(wsUrl);
      socketRef.current = socket;

      socket.onopen = () => {
        if (!mountedRef.current || gen !== sessionGenRef.current) {
          socket.close(1000, "Stale socket");
          return;
        }
        setConnectionState("connected");

        if (isReconnect || syncRef.current.needsGapRecovery) {
          void recoverSequenceGap(gen, syncRef.current.needsGapRecovery).then(
            (ok) => {
              if (!mountedRef.current || gen !== sessionGenRef.current) return;
              if (ok && !syncRef.current.needsGapRecovery) {
                attemptRef.current = 0;
                setReconnectAttempt(0);
              }
              if (isReconnect) {
                callbacksRef.current?.onReconnected?.();
              }
            }
          );
        } else {
          attemptRef.current = 0;
          setReconnectAttempt(0);
        }
      };

      socket.onmessage = (messageEvent) => {
        if (!mountedRef.current || gen !== sessionGenRef.current) return;
        if (typeof messageEvent.data !== "string") return;
        try {
          const parsed = JSON.parse(messageEvent.data) as WsIncomingEvent;
          if (parsed && typeof parsed.type === "string") {
            handleWsEvent(parsed, gen);
          }
        } catch {
          // Ignore malformed JSON frames without crashing the live stream.
        }
      };

      socket.onerror = () => {
        // onclose always follows and handles exponential backoff reconnect.
      };

      socket.onclose = () => {
        if (!mountedRef.current || gen !== sessionGenRef.current) return;
        if (socketRef.current === socket) {
          socketRef.current = null;
        }
        if (backgroundedRef.current) {
          setConnectionState("disconnected");
          return;
        }
        scheduleReconnect(gen);
      };
    },
    [
      clearReconnectTimer,
      closeCurrentSocket,
      handleWsEvent,
      matchId,
      recoverSequenceGap,
      scheduleReconnect,
    ]
  );

  useEffect(() => {
    openSocketRef.current = openSocket;
  }, [openSocket]);

  // Primary match-scoped hydration + WebSocket lifecycle.
  useEffect(() => {
    mountedRef.current = true;
    const gen = ++sessionGenRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    backgroundedRef.current = AppState.currentState === "background";

    syncRef.current = createInitialSyncState(matchId);
    setMatch(null);
    setServerScorecard(null);
    setInningsSummaries({});
    setBallsAsc([]);
    setBallsDesc([]);
    setLastSeq(0);
    setBufferedCount(0);
    setIsSynchronized(false);
    setIsSyncingGap(false);
    setGapRecoveries(0);
    attemptRef.current = 0;
    setReconnectAttempt(0);

    async function hydrateAndConnect() {
      setIsLoading(true);
      setError(null);
      setConnectionState("connecting");

      try {
        const [initialMatch, ballsRes, initialScorecard] = await Promise.all([
          apiClient.fetchMatch(matchId, controller.signal),
          apiClient.fetchBallsSince(matchId, 0, controller.signal),
          apiClient.fetchScorecard(matchId, controller.signal).catch(() => null),
        ]);
        if (!mountedRef.current || gen !== sessionGenRef.current) return;

        const hydrated = applyRestHydration(
          syncRef.current,
          initialMatch,
          ballsRes.balls
        );
        commitSyncState(hydrated);
        if (initialScorecard) {
          setServerScorecard(initialScorecard);
        }
        if (hydrated.match) {
          callbacksRef.current?.onInitialHydrated?.(
            hydrated.match,
            hydrated.contiguousSeq
          );
        }
        setIsLoading(false);

        if (!backgroundedRef.current) {
          openSocketRef.current?.(gen, false);
        } else {
          setConnectionState("disconnected");
        }
      } catch (err) {
        if (isAbortError(err)) return;
        if (!mountedRef.current || gen !== sessionGenRef.current) return;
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
      sessionGenRef.current += 1;
      controller.abort();
      abortControllerRef.current = null;
      clearReconnectTimer();
      closeCurrentSocket();
    };
  }, [clearReconnectTimer, closeCurrentSocket, commitSyncState, matchId, reloadNonce]);

  // React Native AppState lifecycle: suspend socket in background, recover cleanly on foreground.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      const prevAppState = appStateRef.current;
      appStateRef.current = nextAppState;

      if (!mountedRef.current) return;
      const gen = sessionGenRef.current;

      if (nextAppState === "background") {
        backgroundedRef.current = true;
        clearReconnectTimer();
        closeCurrentSocket();
        setConnectionState("disconnected");
        return;
      }

      if (nextAppState === "active" && (prevAppState === "background" || backgroundedRef.current)) {
        backgroundedRef.current = false;
        if (!syncRef.current.hasHydrated) return;

        attemptRef.current = 0;
        setReconnectAttempt(0);
        setConnectionState("reconnecting");

        // Recover missed deliveries via REST first, then re-open socket at latest contiguousSeq.
        void recoverSequenceGap(gen, false).finally(() => {
          if (
            !mountedRef.current ||
            gen !== sessionGenRef.current ||
            backgroundedRef.current
          ) {
            return;
          }
          openSocketRef.current?.(gen, true);
        });
      }
    });

    return () => {
      subscription.remove();
    };
  }, [clearReconnectTimer, closeCurrentSocket, recoverSequenceGap]);

  const retryLoad = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const refresh = useCallback(() => {
    const gen = sessionGenRef.current;
    if (!syncRef.current.hasHydrated) {
      setReloadNonce((n) => n + 1);
      return;
    }
    setIsRefreshing(true);
    void recoverSequenceGap(gen, false).finally(() => {
      if (!mountedRef.current || gen !== sessionGenRef.current) return;
      setIsRefreshing(false);
      if (
        !backgroundedRef.current &&
        (!socketRef.current || socketRef.current.readyState !== WebSocket.OPEN)
      ) {
        attemptRef.current = 0;
        setReconnectAttempt(0);
        openSocketRef.current?.(gen, true);
      }
    });
  }, [recoverSequenceGap]);

  const reconnectNow = useCallback(() => {
    const gen = sessionGenRef.current;
    if (!syncRef.current.hasHydrated || backgroundedRef.current) return;
    attemptRef.current = 0;
    setReconnectAttempt(0);
    setConnectionState("reconnecting");
    void recoverSequenceGap(gen, false).finally(() => {
      if (!mountedRef.current || gen !== sessionGenRef.current || backgroundedRef.current) {
        return;
      }
      openSocketRef.current?.(gen, true);
    });
  }, [recoverSequenceGap]);

  const refreshMatchState = useCallback(async () => {
    await recoverSequenceGap(sessionGenRef.current, false);
  }, [recoverSequenceGap]);

  const requestInningsSummary = useCallback(
    async (cycleNumber: number, innings: number) => {
      const key = `${cycleNumber}:${innings}`;
      const gen = sessionGenRef.current;
      try {
        const summary = await apiClient.fetchInningsSummary(
          matchId,
          innings,
          cycleNumber,
          abortControllerRef.current?.signal
        );
        if (!mountedRef.current || gen !== sessionGenRef.current) return;
        setInningsSummaries((prev) => ({ ...prev, [key]: summary }));
      } catch (err) {
        if (isAbortError(err)) return;
        if (!mountedRef.current || gen !== sessionGenRef.current) return;
        setInningsSummaries((prev) =>
          prev[key]?.status === "ready"
            ? prev
            : {
                ...prev,
                [key]: {
                  match_id: matchId,
                  cycle_number: cycleNumber,
                  innings,
                  status: "unavailable",
                  overview: null,
                  highlights: [],
                  provider: null,
                  model: null,
                  updated_at: null,
                },
              }
        );
      }
    },
    [matchId]
  );

  const scorecard = useMemo<MatchScorecardResponse | null>(() => {
    if (!match) return null;
    // Require exact snapshot match (same cycle, innings, status, and last_seq)
    // so Live Match Situation and Innings Report can never jump ahead of Scoreboard.
    if (
      serverScorecard &&
      serverScorecard.match_id === match.id &&
      serverScorecard.cycle_number === match.cycle_number &&
      serverScorecard.last_seq === match.last_seq &&
      serverScorecard.innings === match.innings &&
      serverScorecard.status === match.status
    ) {
      return serverScorecard;
    }
    return buildMatchScorecard(match, ballsAsc);
  }, [ballsAsc, match, serverScorecard]);

  return {
    match,
    scorecard,
    inningsSummaries,
    ballsAsc,
    ballsDesc,
    connectionState,
    isLoading,
    isRefreshing,
    isSyncingGap,
    isSynchronized,
    error,
    lastSeq,
    bufferedCount,
    reconnectAttempt,
    gapRecoveries,
    retryLoad,
    refresh,
    refreshMatchState,
    reconnectNow,
    requestInningsSummary,
  };
}
