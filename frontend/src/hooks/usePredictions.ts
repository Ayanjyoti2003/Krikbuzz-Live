"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  ApiError,
  fetchLeaderboard,
  fetchMyPredictions,
  submitPrediction,
} from "@/lib/api";
import { applyPredictionLockedEvent, upsertPrediction } from "@/lib/predictions";
import type {
  AllowedBucket,
  LeaderboardEntry,
  PredictionResponse,
  WsLeaderboardUpdatedEvent,
  WsPredictionLockedEvent,
  WsPredictionScoredEvent,
} from "@/types/predictions";

export interface UsePredictionsOptions {
  matchId: string;
  token: string | null;
  onUnauthorized: () => void;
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
  handlePredictionLocked: (event: WsPredictionLockedEvent) => void;
  handlePredictionScored: (event: WsPredictionScoredEvent) => void;
  handleLeaderboardUpdated: (event: WsLeaderboardUpdatedEvent) => void;
  handleReconnected: () => void;
}

const DEBOUNCE_REFRESH_MS = 350;

export function usePredictions({
  matchId,
  token,
  onUnauthorized,
}: UsePredictionsOptions): UsePredictionsState {
  const [predictions, setPredictions] = useState<PredictionResponse[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [predictionsLoading, setPredictionsLoading] = useState<boolean>(false);
  const [leaderboardLoading, setLeaderboardLoading] = useState<boolean>(true);
  const [predictionsError, setPredictionsError] = useState<string | null>(null);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [lastScoredNotice, setLastScoredNotice] =
    useState<WsPredictionScoredEvent | null>(null);

  const tokenRef = useRef<string | null>(token);
  const mountedRef = useRef<boolean>(true);
  const seenEventKeysRef = useRef<Set<string>>(new Set());
  const predRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lbRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const predInFlightRef = useRef<boolean>(false);
  const lbInFlightRef = useRef<boolean>(false);
  const lastLbWsAtRef = useRef<number>(0);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (predRefreshTimerRef.current) clearTimeout(predRefreshTimerRef.current);
      if (lbRefreshTimerRef.current) clearTimeout(lbRefreshTimerRef.current);
    };
  }, []);

  const refreshLeaderboard = useCallback(async () => {
    if (lbInFlightRef.current) return;
    lbInFlightRef.current = true;
    try {
      const res = await fetchLeaderboard(matchId);
      if (!mountedRef.current) return;
      setLeaderboard(res.leaderboard);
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
      const res = await fetchMyPredictions(matchId, activeToken);
      if (!mountedRef.current || tokenRef.current !== activeToken) return;
      setPredictions(res.predictions);
      setPredictionsError(null);
    } catch (err) {
      if (!mountedRef.current || tokenRef.current !== activeToken) return;
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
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
  }, [matchId, onUnauthorized]);

  const schedulePredictionsRefresh = useCallback(() => {
    if (!tokenRef.current) return;
    if (predRefreshTimerRef.current) {
      clearTimeout(predRefreshTimerRef.current);
    }
    predRefreshTimerRef.current = setTimeout(() => {
      predRefreshTimerRef.current = null;
      void refreshPredictions();
    }, DEBOUNCE_REFRESH_MS);
  }, [refreshPredictions]);

  const scheduleLeaderboardRefresh = useCallback(() => {
    if (lbRefreshTimerRef.current) {
      clearTimeout(lbRefreshTimerRef.current);
    }
    lbRefreshTimerRef.current = setTimeout(() => {
      lbRefreshTimerRef.current = null;
      // Skip redundant REST fetch if a fresh WS leaderboard_updated already arrived.
      if (Date.now() - lastLbWsAtRef.current < 1000) return;
      void refreshLeaderboard();
    }, DEBOUNCE_REFRESH_MS);
  }, [refreshLeaderboard]);

  // Initial leaderboard fetch (public)
  useEffect(() => {
    queueMicrotask(() => {
      setLeaderboardLoading(true);
      void refreshLeaderboard();
    });
  }, [matchId, refreshLeaderboard]);

  // Fetch authenticated user's prediction history whenever token changes
  useEffect(() => {
    queueMicrotask(() => {
      if (!token) {
        setPredictions([]);
        setPredictionsError(null);
        setPredictionsLoading(false);
        return;
      }
      setPredictionsLoading(true);
      void refreshPredictions();
    });
  }, [matchId, token, refreshPredictions]);

  const handlePredictionLocked = useCallback(
    (event: WsPredictionLockedEvent) => {
      const key = `lock:${event.cycle_number}:${event.innings}:${event.over}`;
      if (seenEventKeysRef.current.has(key)) return;
      seenEventKeysRef.current.add(key);

      setPredictions((prev) => applyPredictionLockedEvent(prev, event));
    },
    []
  );

  const handlePredictionScored = useCallback(
    (event: WsPredictionScoredEvent) => {
      const key = `score:${event.cycle_number}:${event.innings}:${event.over}`;
      if (seenEventKeysRef.current.has(key)) return;
      seenEventKeysRef.current.add(key);

      setLastScoredNotice(event);
      // Backend event does not include per-user points_awarded; refresh authoritatively.
      schedulePredictionsRefresh();
      scheduleLeaderboardRefresh();
    },
    [scheduleLeaderboardRefresh, schedulePredictionsRefresh]
  );

  const handleLeaderboardUpdated = useCallback(
    (event: WsLeaderboardUpdatedEvent) => {
      lastLbWsAtRef.current = Date.now();
      setLeaderboard(event.leaderboard);
      setLeaderboardError(null);
      setLeaderboardLoading(false);
    },
    []
  );

  const handleReconnected = useCallback(() => {
    // Prediction/leaderboard WS events are not replayed historically; resync via REST.
    scheduleLeaderboardRefresh();
    schedulePredictionsRefresh();
  }, [scheduleLeaderboardRefresh, schedulePredictionsRefresh]);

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

      setIsSubmitting(true);
      try {
        const created = await submitPrediction(
          matchId,
          { innings, over, bucket },
          activeToken
        );
        if (mountedRef.current) {
          setPredictions((prev) => upsertPrediction(prev, created));
          setPredictionsError(null);
        }
        return { ok: true, prediction: created };
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.status === 401) {
            onUnauthorized();
            return {
              ok: false,
              status: 401,
              error: "Session expired. Please sign in again to predict.",
            };
          }
          if (err.status === 409) {
            // Authoritative window closed or duplicate — refresh predictions cleanly.
            void refreshPredictions();
            return { ok: false, status: 409, error: err.message };
          }
          return { ok: false, status: err.status, error: err.message };
        }
        return {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : "Network error while submitting prediction.",
        };
      } finally {
        if (mountedRef.current) {
          setIsSubmitting(false);
        }
      }
    },
    [matchId, onUnauthorized, refreshPredictions]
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
    handlePredictionLocked,
    handlePredictionScored,
    handleLeaderboardUpdated,
    handleReconnected,
  };
}
