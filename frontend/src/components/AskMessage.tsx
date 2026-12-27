import type { AskEntry } from "@/types/chat";

interface AskMessageProps {
  entry: AskEntry;
}

export function AskMessage({ entry }: AskMessageProps) {
  return (
    <div className="space-y-2">
      {/* User question */}
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-xl border border-blue-500/35 bg-blue-600/20 px-3 py-2 text-xs text-[#edf4ff] sm:text-[13px]">
          <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-blue-200">
            You
          </div>
          <p className="break-words leading-relaxed">{entry.question}</p>
        </div>
      </div>

      {/* AI answer / loading / error */}
      <div className="flex justify-start">
        <div className="max-w-[92%] rounded-xl border border-cyan-500/30 bg-[#182230] px-3 py-2.5 text-xs text-[#dce5f0] sm:text-[13px]">
          <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded bg-cyan-500/20 text-[9px]">
              AI
            </span>
            <span>Match Assistant</span>
          </div>

          {entry.status === "pending" && (
            <p className="italic text-[#8b98a9]">Checking live match records…</p>
          )}

          {entry.status === "answered" && entry.answer && (
            <p className="whitespace-pre-wrap break-words leading-relaxed">
              {entry.answer}
            </p>
          )}

          {entry.status === "error" && (
            <p role="alert" className="text-red-200">
              {entry.error ?? "Unable to answer that question right now."}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
