import { useCallback, useEffect, useRef, useState } from "react";
import type { MatchResponse } from "@krikbuzz/shared/types/match";

import { apiClient } from "@/services/api";

type LoadMode = "initial" | "refresh" | "silent";

export function useMatches() {
  const [matches, setMatches] = useState<MatchResponse[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (mode: LoadMode) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;

    if (mode === "initial") {
      setIsLoading(true);
      setError(null);
    } else if (mode === "refresh") {
      setIsRefreshing(true);
      setError(null);
    }

    try {
      const data = await apiClient.fetchMatches();
      if (!mountedRef.current) return;
      setMatches(data);
      setError(null);
      setLastUpdatedAt(new Date());
    } catch (err) {
      if (!mountedRef.current) return;
      // Preserve previously loaded matches during transient pull-to-refresh or
      // silent focus-return failures so visible scores never flicker away.
      if (mode === "initial") {
        setMatches([]);
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load matches right now."
        );
      } else if (mode === "refresh") {
        setError(
          err instanceof Error
            ? err.message
            : "Unable to refresh matches right now."
        );
      }
    } finally {
      inFlightRef.current = false;
      if (!mountedRef.current) return;
      if (mode === "initial") setIsLoading(false);
      else if (mode === "refresh") setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load("initial");
  }, [load]);

  const reload = useCallback(() => {
    void load("initial");
  }, [load]);

  const refresh = useCallback(() => {
    void load("refresh");
  }, [load]);

  const refreshSilently = useCallback(() => {
    void load("silent");
  }, [load]);

  return {
    matches,
    isLoading,
    isRefreshing,
    error,
    lastUpdatedAt,
    reload,
    refresh,
    refreshSilently,
  };
}
