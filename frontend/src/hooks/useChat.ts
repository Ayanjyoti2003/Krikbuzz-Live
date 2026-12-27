"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, fetchChatHistory, sendChatMessage } from "@/lib/api";
import {
  classifyChatSendError,
  mergeChatHistory,
  mergeChatMessage,
  validateChatMessage,
  wsEventToChatMessage,
  type ChatSendErrorDisplay,
} from "@/lib/chat";
import { CHAT_LIMITS, type ChatMessageResponse, type WsChatEvent } from "@/types/chat";

export interface UseChatOptions {
  matchId: string;
  token: string | null;
  onUnauthorized: () => void;
}

export interface SendChatOutcome {
  ok: boolean;
  status?: number;
  error?: ChatSendErrorDisplay;
}

export interface UseChatState {
  messages: ChatMessageResponse[];
  isLoading: boolean;
  isSending: boolean;
  loadError: string | null;
  sendError: ChatSendErrorDisplay | null;
  clearSendError: () => void;
  send: (rawMessage: string) => Promise<SendChatOutcome>;
  refreshHistory: () => Promise<void>;
  handleWsChatMessage: (event: WsChatEvent) => void;
  handleReconnected: () => void;
}

const RECONNECT_REFRESH_DEBOUNCE_MS = 300;

export function useChat({
  matchId,
  token,
  onUnauthorized,
}: UseChatOptions): UseChatState {
  const [messages, setMessages] = useState<ChatMessageResponse[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSending, setIsSending] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<ChatSendErrorDisplay | null>(null);

  const tokenRef = useRef<string | null>(token);
  const mountedRef = useRef<boolean>(true);
  const historyInFlightRef = useRef<boolean>(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendingRef = useRef<boolean>(false);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  const refreshHistory = useCallback(async () => {
    if (historyInFlightRef.current) return;
    historyInFlightRef.current = true;
    try {
      const res = await fetchChatHistory(matchId, CHAT_LIMITS.historyLimit);
      if (!mountedRef.current) return;
      setMessages((prev) => mergeChatHistory(prev, res.messages));
      setLoadError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(
        err instanceof Error ? err.message : "Failed to load chat history."
      );
    } finally {
      historyInFlightRef.current = false;
      if (mountedRef.current) {
        setIsLoading(false);
      }
    }
  }, [matchId]);

  useEffect(() => {
    queueMicrotask(() => {
      setMessages([]);
      setIsLoading(true);
      void refreshHistory();
    });
  }, [matchId, refreshHistory]);

  const handleWsChatMessage = useCallback((event: WsChatEvent) => {
    if (!mountedRef.current) return;
    const normalized = wsEventToChatMessage(event);
    setMessages((prev) => mergeChatMessage(prev, normalized));
  }, []);

  const handleReconnected = useCallback(() => {
    // Chat messages are not replayed on WebSocket reconnect; resync via REST.
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      void refreshHistory();
    }, RECONNECT_REFRESH_DEBOUNCE_MS);
  }, [refreshHistory]);

  const clearSendError = useCallback(() => {
    setSendError(null);
  }, []);

  const send = useCallback(
    async (rawMessage: string): Promise<SendChatOutcome> => {
      if (sendingRef.current) {
        return { ok: false };
      }

      const validationError = validateChatMessage(rawMessage);
      if (validationError) {
        const display: ChatSendErrorDisplay = { kind: "error", message: validationError };
        setSendError(display);
        return { ok: false, status: 422, error: display };
      }

      const activeToken = tokenRef.current;
      if (!activeToken) {
        const display = classifyChatSendError(401, undefined);
        setSendError(display);
        return { ok: false, status: 401, error: display };
      }

      sendingRef.current = true;
      setIsSending(true);
      setSendError(null);

      try {
        // Never optimistically render before server moderation + persistence confirm.
        const saved = await sendChatMessage(matchId, rawMessage.trim(), activeToken);
        if (mountedRef.current) {
          setMessages((prev) => mergeChatMessage(prev, saved));
        }
        return { ok: true };
      } catch (err) {
        if (err instanceof ApiError) {
          const display = classifyChatSendError(err.status, err.message);
          if (mountedRef.current) {
            setSendError(display);
          }
          if (err.status === 401) {
            onUnauthorized();
          }
          return { ok: false, status: err.status, error: display };
        }
        const display = classifyChatSendError(
          undefined,
          err instanceof Error ? err.message : undefined
        );
        if (mountedRef.current) {
          setSendError(display);
        }
        return { ok: false, error: display };
      } finally {
        sendingRef.current = false;
        if (mountedRef.current) {
          setIsSending(false);
        }
      }
    },
    [matchId, onUnauthorized]
  );

  return {
    messages,
    isLoading,
    isSending,
    loadError,
    sendError,
    clearSendError,
    send,
    refreshHistory,
    handleWsChatMessage,
    handleReconnected,
  };
}
