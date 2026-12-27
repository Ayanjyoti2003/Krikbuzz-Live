"use client";

import { useEffect, useRef } from "react";

import { AskInput } from "@/components/AskInput";
import { AskMessage } from "@/components/AskMessage";
import { SUGGESTED_ASK_QUESTIONS } from "@/lib/ask";
import type { AskEntry } from "@/types/chat";

interface AskMatchPanelProps {
  entries: AskEntry[];
  isAsking: boolean;
  validationError: string | null;
  onAsk: (question: string) => Promise<boolean>;
  onClearValidationError: () => void;
  onClearHistory: () => void;
}

export function AskMatchPanel({
  entries,
  isAsking,
  validationError,
  onAsk,
  onClearValidationError,
  onClearHistory,
}: AskMatchPanelProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries.length, isAsking]);

  return (
    <section
      aria-label="Ask the Match"
      className="rounded-2xl border border-[#263041] bg-[#151b23] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#263041]/80 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-white sm:text-base">
              Ask the Match
            </h2>
            <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
              Grounded AI
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-[#7c8a9d]">
            Answers strictly from live database records — never invents stats.
          </p>
        </div>

        {entries.length > 0 && (
          <button
            type="button"
            onClick={onClearHistory}
            className="rounded-md border border-[#2f3c50] px-2 py-1 text-[11px] text-[#9aa7b8] transition hover:bg-[#1b2330] hover:text-white cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>

      {/* Suggested quick questions */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {SUGGESTED_ASK_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={isAsking}
            onClick={() => void onAsk(q)}
            className="rounded-full border border-[#2c384b] bg-[#1b2330] px-2.5 py-1 text-[11px] text-[#c5d1e0] transition hover:border-cyan-500/45 hover:bg-cyan-500/10 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Conversation history */}
      {entries.length > 0 && (
        <div
          ref={scrollRef}
          className="mt-3.5 max-h-80 space-y-3 overflow-y-auto rounded-xl border border-[#263041]/70 bg-[#10151d] p-3"
        >
          {entries.map((entry) => (
            <AskMessage key={entry.id} entry={entry} />
          ))}
        </div>
      )}

      <div className="mt-3.5">
        <AskInput
          isAsking={isAsking}
          validationError={validationError}
          onAsk={onAsk}
          onInputChange={onClearValidationError}
        />
      </div>
    </section>
  );
}
