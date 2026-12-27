"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { askMatch } from "@/lib/api";
import {
  createPendingAskEntry,
  failAskEntry,
  resolveAskEntry,
  validateAskQuestion,
} from "@/lib/ask";
import type { AskEntry } from "@/types/chat";

export interface UseAskMatchState {
  entries: AskEntry[];
  isAsking: boolean;
  validationError: string | null;
  clearValidationError: () => void;
  ask: (rawQuestion: string) => Promise<boolean>;
  clearHistory: () => void;
}

export function useAskMatch(matchId: string): UseAskMatchState {
  const [entries, setEntries] = useState<AskEntry[]>([]);
  const [isAsking, setIsAsking] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const mountedRef = useRef<boolean>(true);
  const inFlightRef = useRef<boolean>(false);
  const counterRef = useRef<number>(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset history only if matchId itself changes.
  useEffect(() => {
    queueMicrotask(() => {
      setEntries([]);
      setValidationError(null);
    });
  }, [matchId]);

  const clearValidationError = useCallback(() => {
    setValidationError(null);
  }, []);

  const clearHistory = useCallback(() => {
    setEntries([]);
    setValidationError(null);
  }, []);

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

      inFlightRef.current = true;
      setIsAsking(true);
      setValidationError(null);

      counterRef.current += 1;
      const entryId = `ask-${Date.now()}-${counterRef.current}`;
      const pending = createPendingAskEntry(entryId, rawQuestion);
      setEntries((prev) => [...prev, pending]);

      try {
        const res = await askMatch(matchId, pending.question);
        if (mountedRef.current) {
          setEntries((prev) => resolveAskEntry(prev, entryId, res.answer));
        }
        return true;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to get an answer right now. Please try again.";
        if (mountedRef.current) {
          setEntries((prev) => failAskEntry(prev, entryId, msg));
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

  return {
    entries,
    isAsking,
    validationError,
    clearValidationError,
    ask,
    clearHistory,
  };
}
