import { LeaderboardRow } from "@/components/LeaderboardRow";
import type { LeaderboardEntry } from "@/types/predictions";

interface LeaderboardProps {
  entries: LeaderboardEntry[];
  currentUserId: string | null;
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
}

export function Leaderboard({
  entries,
  currentUserId,
  isLoading,
  error,
  onRetry,
}: LeaderboardProps) {
  return (
    <section
      aria-label="Prediction Leaderboard"
      className="rounded-2xl border border-[#263041] bg-[#151b23] p-4 sm:p-5"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[#263041]/80 pb-3">
        <div>
          <h2 className="text-sm font-semibold text-white sm:text-base">
            Leaderboard
          </h2>
          <p className="text-[11px] text-[#7c8a9d]">
            Live rankings updated after every scored over
          </p>
        </div>
        <span className="rounded-md border border-[#2f3c50] bg-[#1b2330] px-2 py-0.5 font-mono text-[10px] text-[#9aa7b8] tabular-nums">
          {entries.length} {entries.length === 1 ? "fan" : "fans"}
        </span>
      </div>

      {isLoading ? (
        <div className="mt-3 space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-12 animate-pulse rounded-xl bg-[#1b2330]" />
          ))}
        </div>
      ) : error ? (
        <div className="py-6 text-center">
          <p className="text-xs text-red-200">{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-2.5 rounded-lg border border-[#334157] px-3 py-1 text-xs font-medium text-[#d5deea] hover:bg-[#1b2330] cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : entries.length === 0 ? (
        <div className="py-7 text-center">
          <p className="text-xs font-medium text-[#c5d1e0]">
            No scores on the board yet
          </p>
          <p className="mt-1 text-[11px] text-[#7c8a9d]">
            Rankings appear once the first predicted over completes.
          </p>
        </div>
      ) : (
        <ol className="mt-3 space-y-2">
          {entries.map((entry) => (
            <LeaderboardRow
              key={entry.user_id}
              entry={entry}
              isCurrentUser={
                currentUserId !== null && entry.user_id === currentUserId
              }
            />
          ))}
        </ol>
      )}
    </section>
  );
}
