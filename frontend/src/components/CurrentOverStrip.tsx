import { getDeliveryVisual, type DeliveryTone } from "@/lib/delivery";
import type { BallResponse, MatchResponse } from "@/types/match";
import { selectCurrentOver } from "@/lib/delivery";

const TONE_CLASSES: Record<DeliveryTone, string> = {
  dot: "border-[#2f3b4f] bg-[#1b2330] text-[#8b98a9]",
  runs: "border-[#394860] bg-[#243043] text-[#e6edf3]",
  four: "border-blue-500/50 bg-blue-500/20 text-blue-200 ring-1 ring-blue-500/20",
  six: "border-emerald-500/55 bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/20",
  wicket: "border-red-500/60 bg-red-500/25 text-red-200 ring-1 ring-red-500/25",
  wide: "border-amber-500/45 bg-amber-500/20 text-amber-200",
  no_ball: "border-amber-500/45 bg-amber-500/20 text-amber-200",
  bye: "border-sky-500/40 bg-sky-500/15 text-sky-200",
};

interface CurrentOverStripProps {
  match: MatchResponse;
  ballsAsc: BallResponse[];
}

export function CurrentOverStrip({ match, ballsAsc }: CurrentOverStripProps) {
  const over = selectCurrentOver(match, ballsAsc);

  return (
    <section
      aria-label="Current Over"
      className="rounded-2xl border border-[#263041] bg-[#151b23] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-white">
            {over ? `Over ${over.overNumber + 1}` : "Current Over"}
          </h2>
          {over && (
            <span className="font-mono text-[11px] text-[#7c8a9d]">
              ({over.overNumber}.1 – {over.overNumber}.6)
            </span>
          )}
          {over?.isCompleted && (
            <span className="rounded-full border border-[#2f3c50] bg-[#1b2330] px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[#9aa7b8]">
              Complete
            </span>
          )}
        </div>

        {over && (
          <div className="flex items-center gap-3 text-xs text-[#9aa7b8]">
            <span>
              Runs:{" "}
              <span className="font-mono font-semibold text-white tabular-nums">
                {over.runsInOver}
              </span>
            </span>
            {over.wicketsInOver > 0 && (
              <span>
                Wickets:{" "}
                <span className="font-mono font-semibold text-red-300 tabular-nums">
                  {over.wicketsInOver}
                </span>
              </span>
            )}
          </div>
        )}
      </div>

      {!over || over.deliveries.length === 0 ? (
        <p className="mt-3 text-xs text-[#7c8a9d]">
          Waiting for the first delivery of this innings…
        </p>
      ) : (
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          {over.deliveries.map((ball) => {
            const visual = getDeliveryVisual(ball);
            return (
              <div
                key={ball.id}
                title={`${ball.over_display} · ${ball.batter} vs ${ball.bowler} — ${visual.ariaLabel} (${ball.total_runs} total)`}
                aria-label={`${ball.over_display}: ${visual.ariaLabel}`}
                className={`flex h-10 min-w-[40px] items-center justify-center rounded-full border px-2.5 font-mono text-xs font-bold tabular-nums transition-transform hover:scale-105 ${TONE_CLASSES[visual.tone]}`}
              >
                {visual.label}
              </div>
            );
          })}

          {/* Subtle remaining legal-delivery placeholders */}
          {Array.from({ length: Math.max(0, 6 - over.legalDeliveries) }).map(
            (_, idx) => (
              <div
                key={`slot-${idx}`}
                aria-hidden="true"
                className="flex h-10 w-10 items-center justify-center rounded-full border border-dashed border-[#2b3648] bg-[#11161f]/60 text-[10px] text-[#4c596b]"
              >
                {over.legalDeliveries + idx + 1}
              </div>
            )
          )}
        </div>
      )}

      {/* Compact legend */}
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[#263041]/70 pt-3 text-[11px] text-[#7c8a9d]">
        <LegendItem color="bg-blue-400" label="4 Four" />
        <LegendItem color="bg-emerald-400" label="6 Six" />
        <LegendItem color="bg-red-400" label="W Wicket" />
        <LegendItem color="bg-amber-400" label="Wd / Nb Extra" />
        <LegendItem color="bg-sky-400" label="b / lb Bye" />
      </div>
    </section>
  );
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`h-2 w-2 rounded-full ${color}`} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
