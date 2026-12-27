"use client";

import { useEffect, useRef } from "react";

import { ChatInput } from "@/components/ChatInput";
import { ChatMessage } from "@/components/ChatMessage";
import type { SendChatOutcome } from "@/hooks/useChat";
import type { ChatSendErrorDisplay } from "@/lib/chat";
import type { ChatMessageResponse } from "@/types/chat";
import type { ConnectionState } from "@/types/match";

interface ChatPanelProps {
  messages: ChatMessageResponse[];
  currentUserId: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isSending: boolean;
  loadError: string | null;
  sendError: ChatSendErrorDisplay | null;
  connectionState: ConnectionState;
  onSend: (message: string) => Promise<SendChatOutcome>;
  onClearSendError: () => void;
  onRetry: () => void;
  onRequireAuth: (message?: string) => void;
}

export function ChatPanel({
  messages,
  currentUserId,
  isAuthenticated,
  isLoading,
  isSending,
  loadError,
  sendError,
  connectionState,
  onSend,
  onClearSendError,
  onRetry,
  onRequireAuth,
}: ChatPanelProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef<number>(0);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Auto-scroll on initial load or when user is already near the bottom.
    if (prevCountRef.current === 0 || distanceFromBottom < 120) {
      el.scrollTop = el.scrollHeight;
    }
    prevCountRef.current = messages.length;
  }, [messages.length]);

  const sendErrorTone =
    sendError?.kind === "moderation"
      ? "border-red-500/40 bg-red-500/10 text-red-200"
      : sendError?.kind === "rate_limit"
        ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
        : sendError?.kind === "unavailable"
          ? "border-amber-500/35 bg-amber-500/10 text-amber-100"
          : "border-red-500/35 bg-red-500/10 text-red-200";

  return (
    <section
      aria-label="Live Fan Chat"
      className="flex flex-col rounded-2xl border border-[#263041] bg-[#151b23] p-4 sm:p-5"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[#263041]/80 pb-3">
        <div>
          <h2 className="text-sm font-semibold text-white sm:text-base">
            Fan Chat
          </h2>
          <p className="text-[11px] text-[#7c8a9d]">
            Moderated live discussion · max 5 msgs / 10s
          </p>
        </div>
        <span className="rounded-md border border-[#2f3c50] bg-[#1b2330] px-2 py-0.5 font-mono text-[10px] text-[#9aa7b8] tabular-nums">
          {messages.length}
        </span>
      </div>

      {connectionState === "reconnecting" && (
        <div
          role="status"
          className="mt-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200"
        >
          Reconnecting live chat… missed messages will sync automatically.
        </div>
      )}

      {/* Message list */}
      <div
        ref={scrollContainerRef}
        className="mt-3 max-h-72 min-h-[168px] flex-1 space-y-2.5 overflow-y-auto pr-1"
      >
        {isLoading ? (
          <div className="space-y-2 py-1">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-11 animate-pulse rounded-xl bg-[#1b2330]" />
            ))}
          </div>
        ) : loadError ? (
          <div className="py-8 text-center">
            <p className="text-xs text-red-200">{loadError}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-2.5 rounded-lg border border-[#334157] px-3 py-1 text-xs font-medium text-[#d5deea] hover:bg-[#1b2330] cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : messages.length === 0 ? (
          <div className="py-10 text-center">
            <p className="text-xs font-medium text-[#c5d1e0]">
              No messages yet
            </p>
            <p className="mt-1 text-[11px] text-[#7c8a9d]">
              Be the first fan to react to the match.
            </p>
          </div>
        ) : (
          messages.map((msg) => (
            <ChatMessage
              key={msg.id}
              message={msg}
              isOwnMessage={
                currentUserId !== null && msg.user_id === currentUserId
              }
            />
          ))
        )}
      </div>

      {/* Feedback for 401 / 422 / 429 / 503 */}
      {sendError && (
        <div
          role="alert"
          className={`mt-2.5 flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${sendErrorTone}`}
        >
          <span>{sendError.message}</span>
          <button
            type="button"
            onClick={onClearSendError}
            aria-label="Dismiss error"
            className="shrink-0 text-current/70 hover:text-current cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      <div className="mt-3 border-t border-[#263041]/70 pt-3">
        <ChatInput
          isAuthenticated={isAuthenticated}
          isSending={isSending}
          onSend={onSend}
          onRequireAuth={onRequireAuth}
          onInputChange={onClearSendError}
        />
      </div>
    </section>
  );
}
