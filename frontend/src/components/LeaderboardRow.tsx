import type { LeaderboardEntry } from "@/types/predictions";

interface LeaderboardRowProps {
  entry: LeaderboardEntry;
  isCurrentUser: boolean;
}

const RANK_STYLES: Record<number, string> = {
  1: "border-amber-400/50 bg-amber-400/20 text-amber-200",
  2: "border-slate-300/40 bg-slate-300/15 text-slate-200",
  3: "border-orange-400/40 bg-orange-500/15 text-orange-200",
};

export function LeaderboardRow({ entry, isCurrentUser }: LeaderboardRowProps) {
  const rankBadgeClass =
    RANK_STYLES[entry.rank] ?? "border-[#2f3c50] bg-[#141a23] text-[#9aa7b8]";

  return (
    <li
      className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 transition ${
        isCurrentUser
          ? "border-blue-500/50 bg-blue-500/15"
          : "border-[#263041] bg-[#1b2330]/70"
      }`}
    >
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border font-mono text-xs font-bold tabular-nums ${rankBadgeClass}`}
      >
        {entry.rank}
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-semibold text-white">
            {entry.user_name}
          </span>
          {isCurrentUser && (
            <span className="shrink-0 rounded border border-blue-400/40 bg-blue-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-blue-200">
              You
            </span>
          )}
        </div>
        <p className="text-[11px] text-[#7c8a9d] tabular-nums">
          {entry.predictions_scored} scored · {entry.exact_hits} exact
        </p>
      </div>

      <div className="text-right">
        <div className="font-mono text-base font-extrabold text-white tabular-nums">
          {entry.total_points}
        </div>
        <div className="text-[10px] uppercase tracking-wider text-[#6d7b8f]">
          pts
        </div>
      </div>
    </li>
  );
}
