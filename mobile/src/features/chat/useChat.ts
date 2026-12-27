import { useCallback, useEffect, useRef, useState } from "react";
import {
  classifyChatSendError,
  mergeChatHistory,
  mergeChatMessage,
  validateChatMessage,
  wsEventToChatMessage,
  type ChatSendErrorDisplay,
} from "@krikbuzz/shared/lib/chat";
import {
  CHAT_LIMITS,
  type ChatMessageResponse,
  type WsChatEvent,
} from "@krikbuzz/shared/types/chat";

import { ApiError, apiClient, runAuthenticatedRequest } from "@/services/api";

export interface UseChatOptions {
  matchId: string;
  token: string | null;
  onUnauthorized: (reason?: string) => void | Promise<void>;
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

/**
 * Match-scoped fan chat state:
 * - Loads recent history via `GET /api/matches/{id}/chat?limit=50`
 * - Receives live `chat` events via the shared Phase 5.3 WebSocket
 * - Merges REST + WS safely by stable message ID (no loss during hydration, no duplicates)
 * - Runs a queued follow-up refresh if reconnect happens while a history fetch is in flight
 * - Never optimistically renders unmoderated messages before HTTP 200
 */
export function useChat({
  matchId,
  token,
  onUnauthorized,
}: UseChatOptions): UseChatState {
  const [messages, setMessages] = useState<ChatMessageResponse[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSending, setIsSending] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<ChatSendErrorDisplay | null>(null);

  const tokenRef = useRef<string | null>(token);
  const mountedRef = useRef(true);
  const historyInFlightRef = useRef(false);
  const pendingHistoryRefreshRef = useRef(false);
  const sendingRef = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onUnauthorizedRef = useRef(onUnauthorized);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [matchId]);

  const refreshHistory = useCallback(async () => {
    if (historyInFlightRef.current) {
      // Queue another pass so messages missed before a concurrent reconnect are fetched.
      pendingHistoryRefreshRef.current = true;
      return;
    }
    historyInFlightRef.current = true;
    try {
      do {
        pendingHistoryRefreshRef.current = false;
        const res = await apiClient.fetchChatHistory(matchId, CHAT_LIMITS.historyLimit);
        if (!mountedRef.current) return;
        setMessages((prev) => mergeChatHistory(prev, res.messages));
        setLoadError(null);
      } while (pendingHistoryRefreshRef.current && mountedRef.current);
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
    setMessages([]);
    setLoadError(null);
    setSendError(null);
    setIsLoading(true);
    void refreshHistory();
  }, [matchId, refreshHistory]);

  const handleWsChatMessage = useCallback(
    (event: WsChatEvent) => {
      if (!mountedRef.current || event.match_id !== matchId) return;
      const normalized = wsEventToChatMessage(event);
      setMessages((prev) => mergeChatMessage(prev, normalized));
    },
    [matchId]
  );

  const handleReconnected = useCallback(() => {
    // Chat events are not replayed historically on WS reconnect; reconcile via REST.
    if (refreshTimerRef.current !== null) {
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
        const display: ChatSendErrorDisplay = {
          kind: "error",
          message: validationError,
        };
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
        // Strictly wait for server moderation + persistence before displaying.
        const saved = await runAuthenticatedRequest(
          activeToken,
          (tok) => apiClient.sendChatMessage(matchId, rawMessage.trim(), tok),
          (reason) => onUnauthorizedRef.current(reason)
        );
        if (mountedRef.current) {
          setMessages((prev) => mergeChatMessage(prev, saved));
        }
        return { ok: true };
      } catch (err) {
        const status = err instanceof ApiError ? err.status : 0;
        const detail =
          err instanceof Error
            ? err.message
            : "Unable to send your message right now.";
        const display = classifyChatSendError(status, detail);
        if (mountedRef.current) {
          setSendError(display);
        }
        return { ok: false, status: status || undefined, error: display };
      } finally {
        sendingRef.current = false;
        if (mountedRef.current) {
          setIsSending(false);
        }
      }
    },
    [matchId]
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
