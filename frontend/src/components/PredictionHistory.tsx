import { PredictionStatusBadge } from "@/components/PredictionStatus";
import { formatBucketLabel, formatOverNumber } from "@/lib/predictions";
import type { PredictionResponse } from "@/types/predictions";

interface PredictionHistoryProps {
  predictions: PredictionResponse[];
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  onRequireAuth: (message?: string) => void;
  onRetry: () => void;
}

export function PredictionHistory({
  predictions,
  isAuthenticated,
  isLoading,
  error,
  onRequireAuth,
  onRetry,
}: PredictionHistoryProps) {
  return (
    <section
      aria-label="Prediction History"
      className="rounded-2xl border border-[#263041] bg-[#151b23] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#263041]/80 pb-3">
        <div>
          <h2 className="text-sm font-semibold text-white sm:text-base">
            My Prediction History
          </h2>
          <p className="text-[11px] text-[#7c8a9d]">
            Persisted picks across this match (exact 10 pts · adjacent 3 pts)
          </p>
        </div>
        {isAuthenticated && predictions.length > 0 && (
          <span className="font-mono text-xs text-[#9aa7b8] tabular-nums">
            {predictions.length} {predictions.length === 1 ? "pick" : "picks"}
          </span>
        )}
      </div>

      {!isAuthenticated ? (
        <div className="py-7 text-center">
          <p className="text-xs text-[#9aa7b8]">
            Sign in to track your submitted predictions and points.
          </p>
          <button
            type="button"
            onClick={() => onRequireAuth("Sign in to view your prediction history.")}
            className="mt-3 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3.5 py-1.5 text-xs font-semibold text-blue-200 transition hover:bg-blue-500/25 cursor-pointer"
          >
            Sign In
          </button>
        </div>
      ) : isLoading ? (
        <div className="mt-3 space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-10 animate-pulse rounded-lg bg-[#1b2330]" />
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
      ) : predictions.length === 0 ? (
        <div className="py-7 text-center">
          <p className="text-xs font-medium text-[#c5d1e0]">
            No predictions submitted yet
          </p>
          <p className="mt-1 text-[11px] text-[#7c8a9d]">
            Pick a run bucket for the upcoming over to get started.
          </p>
        </div>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[460px] text-left text-xs">
            <thead>
              <tr className="border-b border-[#263041]/70 text-[10px] font-semibold uppercase tracking-wider text-[#7c8a9d]">
                <th className="py-2 pr-3">Innings</th>
                <th className="py-2 pr-3">Over</th>
                <th className="py-2 pr-3">Pick</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3 text-right">Actual Runs</th>
                <th className="py-2 text-right">Points</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#263041]/50">
              {predictions.map((pred) => (
                <tr key={pred.id} className="hover:bg-[#1b2330]/50">
                  <td className="py-2.5 pr-3 text-[#c5d1e0]">
                    Inn {pred.innings}
                    <span className="ml-1.5 text-[10px] text-[#6d7b8f]">
                      (C{pred.cycle_number})
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 font-mono font-semibold text-white">
                    {formatOverNumber(pred.over)}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-[#e6edf3]">
                    {formatBucketLabel(pred.bucket)}
                  </td>
                  <td className="py-2.5 pr-3">
                    <PredictionStatusBadge prediction={pred} />
                  </td>
                  <td className="py-2.5 pr-3 text-right font-mono text-[#c5d1e0] tabular-nums">
                    {pred.actual_runs !== null ? pred.actual_runs : "—"}
                  </td>
                  <td
                    className={`py-2.5 text-right font-mono font-bold tabular-nums ${
                      pred.points_awarded === 10
                        ? "text-emerald-300"
                        : pred.points_awarded === 3
                          ? "text-blue-300"
                          : "text-[#9aa7b8]"
                    }`}
                  >
                    {pred.points_awarded !== null ? pred.points_awarded : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
