"use client";

import { useState, type FormEvent } from "react";

import { ASK_LIMITS } from "@/types/chat";

interface AskInputProps {
  isAsking: boolean;
  validationError: string | null;
  onAsk: (question: string) => Promise<boolean>;
  onInputChange?: () => void;
}

export function AskInput({
  isAsking,
  validationError,
  onAsk,
  onInputChange,
}: AskInputProps) {
  const [question, setQuestion] = useState("");
  const trimmedLen = question.trim().length;
  const overLimit = question.length > ASK_LIMITS.maxLength;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isAsking) return;
    const ok = await onAsk(question);
    if (ok) {
      setQuestion("");
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-1.5">
      <div className="flex items-center gap-2">
        <label htmlFor="ask-match-input" className="sr-only">
          Ask a question about the match
        </label>
        <input
          id="ask-match-input"
          type="text"
          value={question}
          maxLength={ASK_LIMITS.maxLength + 20}
          disabled={isAsking}
          onChange={(e) => {
            setQuestion(e.target.value);
            onInputChange?.();
          }}
          placeholder="Ask about score, top scorer, wickets, run rate…"
          className="flex-1 min-w-0 rounded-xl border border-[#2a3648] bg-[#0f141c] px-3 py-2 text-xs text-white placeholder-[#5e6c80] focus:border-cyan-500 focus:outline-none disabled:opacity-60 sm:text-sm"
        />
        <button
          type="submit"
          disabled={isAsking || trimmedLen === 0 || overLimit}
          className="shrink-0 rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:cursor-not-allowed disabled:bg-[#243043] disabled:text-[#6d7b8f] cursor-pointer sm:text-sm"
        >
          {isAsking ? "Asking…" : "Ask"}
        </button>
      </div>

      {validationError && (
        <p role="alert" className="text-[11px] text-red-200">
          {validationError}
        </p>
      )}
    </form>
  );
}
