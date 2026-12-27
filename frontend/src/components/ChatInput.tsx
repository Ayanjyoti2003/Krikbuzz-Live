"use client";

import { useState, type FormEvent, type KeyboardEvent } from "react";

import { CHAT_LIMITS } from "@/types/chat";

interface ChatInputProps {
  isAuthenticated: boolean;
  isSending: boolean;
  onSend: (message: string) => Promise<{ ok: boolean }>;
  onRequireAuth: (message?: string) => void;
  onInputChange?: () => void;
}

export function ChatInput({
  isAuthenticated,
  isSending,
  onSend,
  onRequireAuth,
  onInputChange,
}: ChatInputProps) {
  const [value, setValue] = useState("");

  const trimmedLength = value.trim().length;
  const overLimit = value.length > CHAT_LIMITS.maxLength;
  const canSubmit =
    isAuthenticated && !isSending && trimmedLength >= CHAT_LIMITS.minLength && !overLimit;

  const submitCurrent = async () => {
    if (!isAuthenticated) {
      onRequireAuth("Sign in to join the live fan chat.");
      return;
    }
    if (!canSubmit) return;
    const outcome = await onSend(value);
    if (outcome.ok) {
      setValue("");
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitCurrent();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitCurrent();
    }
  };

  if (!isAuthenticated) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#2a3648] bg-[#11161f] px-3 py-2.5">
        <span className="text-xs text-[#8b98a9]">
          Sign in to post in live fan chat.
        </span>
        <button
          type="button"
          onClick={() => onRequireAuth("Sign in to join the live fan chat.")}
          className="rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-1.5 text-xs font-semibold text-blue-200 transition hover:bg-blue-500/25 cursor-pointer"
        >
          Sign In
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-1.5">
      <div className="flex items-end gap-2">
        <label htmlFor="fan-chat-input" className="sr-only">
          Fan chat message
        </label>
        <textarea
          id="fan-chat-input"
          rows={1}
          value={value}
          maxLength={CHAT_LIMITS.maxLength + 20}
          disabled={isSending}
          onChange={(e) => {
            setValue(e.target.value);
            onInputChange?.();
          }}
          onKeyDown={handleKeyDown}
          placeholder="Cheer, react, or share your take…"
          className="min-h-[38px] max-h-24 flex-1 resize-none rounded-xl border border-[#2a3648] bg-[#0f141c] px-3 py-2 text-xs text-white placeholder-[#5e6c80] focus:border-blue-500 focus:outline-none disabled:opacity-60 sm:text-sm"
        />
        <button
          type="submit"
          disabled={!canSubmit}
          className="shrink-0 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:bg-[#243043] disabled:text-[#6d7b8f] cursor-pointer sm:text-sm"
        >
          {isSending ? "Sending…" : "Send"}
        </button>
      </div>

      <div className="flex items-center justify-between text-[10px] text-[#6d7b8f]">
        <span>Enter to send · moderated before posting</span>
        <span
          className={`font-mono tabular-nums ${
            overLimit ? "text-red-300 font-semibold" : ""
          }`}
        >
          {value.length}/{CHAT_LIMITS.maxLength}
        </span>
      </div>
    </form>
  );
}
