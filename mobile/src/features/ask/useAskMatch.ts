import { useCallback, useEffect, useRef, useState } from "react";
import {
  classifyAskError,
  createPendingAskEntry,
  failAskEntry,
  resolveAskEntry,
  retryAskEntry,
  validateAskQuestion,
} from "@krikbuzz/shared/lib/ask";
import type { AskEntry } from "@krikbuzz/shared/types/chat";

import { ApiError, apiClient } from "@/services/api";

export interface UseAskMatchState {
  entries: AskEntry[];
  isAsking: boolean;
  validationError: string | null;
  clearValidationError: () => void;
  ask: (rawQuestion: string) => Promise<boolean>;
  retry: (entryId: string) => Promise<boolean>;
  clearHistory: () => void;
}

/**
 * Public grounded Ask-the-Match hook (`POST /api/matches/{id}/ask`).
 * Preserves backend answers verbatim (including uncertainty/refusal responses)
 * and keeps session Q&A entries intact across tab switches.
 */
export function useAskMatch(matchId: string): UseAskMatchState {
  const [entries, setEntries] = useState<AskEntry[]>([]);
  const [isAsking, setIsAsking] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const counterRef = useRef(0);
  const entriesRef = useRef<AskEntry[]>([]);

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setEntries([]);
    setValidationError(null);
  }, [matchId]);

  const clearValidationError = useCallback(() => {
    setValidationError(null);
  }, []);

  const clearHistory = useCallback(() => {
    setEntries([]);
    setValidationError(null);
  }, []);

  const runAskRequest = useCallback(
    async (entryId: string, question: string): Promise<boolean> => {
      inFlightRef.current = true;
      setIsAsking(true);
      try {
        const res = await apiClient.askMatch(matchId, question);
        if (mountedRef.current) {
          setEntries((prev) => resolveAskEntry(prev, entryId, res.answer));
        }
        return true;
      } catch (err) {
        const status = err instanceof ApiError ? err.status : 0;
        const detail =
          err instanceof Error
            ? err.message
            : "Unable to get an answer right now.";
        const classified = classifyAskError(status, detail);
        if (mountedRef.current) {
          setEntries((prev) => failAskEntry(prev, entryId, classified.message));
        }
        return false;
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) {
          setIsAsking(false);
        }
      }
    },
    [matchId]
  );

  const ask = useCallback(
    async (rawQuestion: string): Promise<boolean> => {
      if (inFlightRef.current) {
        return false;
      }

      const error = validateAskQuestion(rawQuestion);
      if (error) {
        setValidationError(error);
        return false;
      }

      setValidationError(null);
      counterRef.current += 1;
      const entryId = `ask-${Date.now()}-${counterRef.current}`;
      const pending = createPendingAskEntry(entryId, rawQuestion);
      setEntries((prev) => [...prev, pending]);

      return runAskRequest(entryId, pending.question);
    },
    [runAskRequest]
  );

  const retry = useCallback(
    async (entryId: string): Promise<boolean> => {
      if (inFlightRef.current) return false;
      const existing = entriesRef.current.find((e) => e.id === entryId);
      if (!existing || existing.status !== "error") return false;

      setValidationError(null);
      setEntries((prev) => retryAskEntry(prev, entryId));
      return runAskRequest(entryId, existing.question);
    },
    [runAskRequest]
  );

  return {
    entries,
    isAsking,
    validationError,
    clearValidationError,
    ask,
    retry,
    clearHistory,
  };
}
