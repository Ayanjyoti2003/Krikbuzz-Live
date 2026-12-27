import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyPredictionLockedEvent,
  areLeaderboardsEqual,
  classifyPredictionSubmitError,
  makePredictionEventKey,
  mergePredictionsList,
  sortLeaderboardEntries,
  upsertPrediction,
} from "@krikbuzz/shared/lib/predictions";
import type {
  AllowedBucket,
  LeaderboardEntry,
  PredictionResponse,
  WsLeaderboardUpdatedEvent,
  WsPredictionLockedEvent,
  WsPredictionScoredEvent,
} from "@krikbuzz/shared/types/predictions";

import { ApiError, apiClient, runAuthenticatedRequest } from "@/services/api";

export interface UsePredictionsOptions {
  matchId: string;
  token: string | null;
  onUnauthorized: (reason?: string) => void | Promise<void>;
  onConflictRefreshMatch?: () => Promise<void> | void;
}

export interface SubmitPredictionOutcome {
  ok: boolean;
  status?: number;
  error?: string;
  prediction?: PredictionResponse;
}

export interface UsePredictionsState {
  predictions: PredictionResponse[];
  leaderboard: LeaderboardEntry[];
  predictionsLoading: boolean;
  leaderboardLoading: boolean;
  predictionsError: string | null;
  leaderboardError: string | null;
  isSubmitting: boolean;
  lastScoredNotice: WsPredictionScoredEvent | null;
  submit: (
    innings: 1 | 2,
    over: number,
    bucket: AllowedBucket
  ) => Promise<SubmitPredictionOutcome>;
  refreshPredictions: () => Promise<void>;
  refreshLeaderboard: () => Promise<void>;
  refreshAll: () => Promise<void>;
  handlePredictionLocked: (event: WsPredictionLockedEvent) => void;
  handlePredictionScored: (event: WsPredictionScoredEvent) => void;
  handleLeaderboardUpdated: (event: WsLeaderboardUpdatedEvent) => void;
  handleReconnected: () => void;
}

const DEBOUNCE_REFRESH_MS = 350;
const LB_WS_FRESH_MS = 1_200;

export function usePredictions({
  matchId,
  token,
  onUnauthorized,
  onConflictRefreshMatch,
}: UsePredictionsOptions): UsePredictionsState {
  const [predictions, setPredictions] = useState<PredictionResponse[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [predictionsLoading, setPredictionsLoading] = useState(false);
  const [leaderboardLoading, setLeaderboardLoading] = useState(true);
  const [predictionsError, setPredictionsError] = useState<string | null>(null);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [lastScoredNotice, setLastScoredNotice] =
    useState<WsPredictionScoredEvent | null>(null);

  const tokenRef = useRef<string | null>(token);
  const mountedRef = useRef(true);
  const submitInFlightRef = useRef(false);
  const predInFlightRef = useRef(false);
  const lbInFlightRef = useRef(false);
  const seenEventKeysRef = useRef<Set<string>>(new Set());
  const predRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lbRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastLbWsAtRef = useRef(0);
  const onUnauthorizedRef = useRef(onUnauthorized);
  const onConflictRefreshMatchRef = useRef(onConflictRefreshMatch);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    onConflictRefreshMatchRef.current = onConflictRefreshMatch;
  }, [onConflictRefreshMatch]);

  useEffect(() => {
    mountedRef.current = true;
    seenEventKeysRef.current.clear();
    return () => {
      mountedRef.current = false;
      if (predRefreshTimerRef.current !== null) {
        clearTimeout(predRefreshTimerRef.current);
        predRefreshTimerRef.current = null;
      }
      if (lbRefreshTimerRef.current !== null) {
        clearTimeout(lbRefreshTimerRef.current);
        lbRefreshTimerRef.current = null;
      }
    };
  }, [matchId]);

  const refreshLeaderboard = useCallback(async () => {
    if (lbInFlightRef.current) return;
    lbInFlightRef.current = true;
    try {
      const res = await apiClient.fetchLeaderboard(matchId);
      if (!mountedRef.current) return;
      const sorted = sortLeaderboardEntries(res.leaderboard);
      setLeaderboard((prev) => (areLeaderboardsEqual(prev, sorted) ? prev : sorted));
      setLeaderboardError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setLeaderboardError(
        err instanceof Error ? err.message : "Failed to load leaderboard."
      );
    } finally {
      lbInFlightRef.current = false;
      if (mountedRef.current) {
        setLeaderboardLoading(false);
      }
    }
  }, [matchId]);

  const refreshPredictions = useCallback(async () => {
    const activeToken = tokenRef.current;
    if (!activeToken) {
      setPredictions([]);
      setPredictionsError(null);
      setPredictionsLoading(false);
      return;
    }
    if (predInFlightRef.current) return;
    predInFlightRef.current = true;
    try {
      const res = await runAuthenticatedRequest(
        activeToken,
        (tok) => apiClient.fetchMyPredictions(matchId, tok),
        (reason) => onUnauthorizedRef.current(reason)
      );
      if (!mountedRef.current || tokenRef.current !== activeToken) return;
      setPredictions((prev) => mergePredictionsList(prev, res.predictions));
      setPredictionsError(null);
    } catch (err) {
      if (!mountedRef.current || tokenRef.current !== activeToken) return;
      if (err instanceof ApiError && err.status === 401) {
        setPredictions([]);
        setPredictionsError("Your session expired. Please sign in again.");
      } else {
        setPredictionsError(
          err instanceof Error
            ? err.message
            : "Failed to load prediction history."
        );
      }
    } finally {
      predInFlightRef.current = false;
      if (mountedRef.current) {
        setPredictionsLoading(false);
      }
    }
  }, [matchId]);

  const schedulePredictionsRefresh = useCallback(() => {
    if (!tokenRef.current) return;
    if (predRefreshTimerRef.current !== null) {
      clearTimeout(predRefreshTimerRef.current);
    }
    predRefreshTimerRef.current = setTimeout(() => {
      predRefreshTimerRef.current = null;
      void refreshPredictions();
    }, DEBOUNCE_REFRESH_MS);
  }, [refreshPredictions]);

  const scheduleLeaderboardRefresh = useCallback(() => {
    if (lbRefreshTimerRef.current !== null) {
      clearTimeout(lbRefreshTimerRef.current);
    }
    lbRefreshTimerRef.current = setTimeout(() => {
      lbRefreshTimerRef.current = null;
      if (Date.now() - lastLbWsAtRef.current < LB_WS_FRESH_MS) return;
      void refreshLeaderboard();
    }, DEBOUNCE_REFRESH_MS);
  }, [refreshLeaderboard]);

  // Initial public leaderboard fetch.
  useEffect(() => {
    setLeaderboardLoading(true);
    setLeaderboardError(null);
    void refreshLeaderboard();
  }, [matchId, refreshLeaderboard]);

  // Fetch private prediction history whenever match or auth token changes.
  useEffect(() => {
    if (!token) {
      setPredictions([]);
      setPredictionsError(null);
      setPredictionsLoading(false);
      return;
    }
    setPredictions([]);
    setPredictionsLoading(true);
    setPredictionsError(null);
    void refreshPredictions();
  }, [matchId, token, refreshPredictions]);

  const handlePredictionLocked = useCallback((event: WsPredictionLockedEvent) => {
    const key = makePredictionEventKey(event);
    if (seenEventKeysRef.current.has(key)) return;
    seenEventKeysRef.current.add(key);

    setPredictions((prev) => applyPredictionLockedEvent(prev, event));
  }, []);

  const handlePredictionScored = useCallback(
    (event: WsPredictionScoredEvent) => {
      const key = makePredictionEventKey(event);
      if (seenEventKeysRef.current.has(key)) return;
      seenEventKeysRef.current.add(key);

      setLastScoredNotice(event);
      // Backend prediction_scored omits per-user points_awarded — refresh authoritatively.
      schedulePredictionsRefresh();
      scheduleLeaderboardRefresh();
    },
    [scheduleLeaderboardRefresh, schedulePredictionsRefresh]
  );

  const handleLeaderboardUpdated = useCallback((event: WsLeaderboardUpdatedEvent) => {
    lastLbWsAtRef.current = Date.now();
    const sorted = sortLeaderboardEntries(event.leaderboard);
    setLeaderboard((prev) => (areLeaderboardsEqual(prev, sorted) ? prev : sorted));
    setLeaderboardError(null);
    setLeaderboardLoading(false);
  }, []);

  const handleReconnected = useCallback(() => {
    // Prediction and leaderboard events are not historically replayed on WS.
    void refreshLeaderboard();
    if (tokenRef.current) {
      void refreshPredictions();
    }
  }, [refreshLeaderboard, refreshPredictions]);

  const refreshAll = useCallback(async () => {
    await Promise.all([
      refreshLeaderboard(),
      tokenRef.current ? refreshPredictions() : Promise.resolve(),
    ]);
  }, [refreshLeaderboard, refreshPredictions]);

  const submit = useCallback(
    async (
      innings: 1 | 2,
      over: number,
      bucket: AllowedBucket
    ): Promise<SubmitPredictionOutcome> => {
      const activeToken = tokenRef.current;
      if (!activeToken) {
        return {
          ok: false,
          status: 401,
          error: "Please sign in to submit a prediction.",
        };
      }
      if (submitInFlightRef.current) {
        return {
          ok: false,
          error: "Submission already in progress.",
        };
      }

      submitInFlightRef.current = true;
      setIsSubmitting(true);
      try {
        const created = await runAuthenticatedRequest(
          activeToken,
          (tok) => apiClient.submitPrediction(matchId, { innings, over, bucket }, tok),
          (reason) => onUnauthorizedRef.current(reason)
        );
        if (mountedRef.current) {
          setPredictions((prev) => upsertPrediction(prev, created));
          setPredictionsError(null);
        }
        // Reconcile full history authoritatively in background.
        schedulePredictionsRefresh();
        return { ok: true, prediction: created };
      } catch (err) {
        const status = err instanceof ApiError ? err.status : 0;
        const detail =
          err instanceof Error
            ? err.message
            : "Network error while submitting prediction.";
        const classified = classifyPredictionSubmitError(status, detail);
        if (classified.shouldRefreshState) {
          await Promise.all([
            refreshPredictions(),
            Promise.resolve(onConflictRefreshMatchRef.current?.()),
          ]);
        }
        return {
          ok: false,
          status: status || undefined,
          error: classified.message,
        };
      } finally {
        submitInFlightRef.current = false;
        if (mountedRef.current) {
          setIsSubmitting(false);
        }
      }
    },
    [matchId, refreshPredictions, schedulePredictionsRefresh]
  );

  return {
    predictions,
    leaderboard,
    predictionsLoading,
    leaderboardLoading,
    predictionsError,
    leaderboardError,
    isSubmitting,
    lastScoredNotice,
    submit,
    refreshPredictions,
    refreshLeaderboard,
    refreshAll,
    handlePredictionLocked,
    handlePredictionScored,
    handleLeaderboardUpdated,
    handleReconnected,
  };
}
