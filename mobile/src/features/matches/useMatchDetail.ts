import { useCallback, useEffect, useRef, useState } from "react";
import type { MatchResponse } from "@krikbuzz/shared/types/match";

import { apiClient } from "@/services/api";

export function useMatchDetail(matchId: string) {
  const [match, setMatch] = useState<MatchResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (mode: "initial" | "refresh") => {
      if (mode === "initial") setIsLoading(true);
      else setIsRefreshing(true);
      setError(null);

      try {
        const data = await apiClient.fetchMatch(matchId);
        if (!mountedRef.current) return;
        setMatch(data);
      } catch (err) {
        if (!mountedRef.current) return;
        setMatch(null);
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load match details from the backend."
        );
      } finally {
        if (!mountedRef.current) return;
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [matchId]
  );

  useEffect(() => {
    void load("initial");
  }, [load]);

  return {
    match,
    isLoading,
    isRefreshing,
    error,
    reload: () => void load("initial"),
    refresh: () => void load("refresh"),
  };
}
