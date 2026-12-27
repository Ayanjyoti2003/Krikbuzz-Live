import { classifyPredictionOutcome } from "@/lib/predictions";
import type { PredictionResponse } from "@/types/predictions";

interface PredictionStatusBadgeProps {
  prediction: PredictionResponse;
}

export function PredictionStatusBadge({ prediction }: PredictionStatusBadgeProps) {
  if (prediction.status === "pending") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-[#334157] bg-[#1b2330] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#cfd8e3]">
        <span className="h-1.5 w-1.5 rounded-full bg-blue-400" />
        Pending
      </span>
    );
  }

  if (prediction.status === "locked") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-200">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
        Locked
      </span>
    );
  }

  const outcome = classifyPredictionOutcome(prediction);
  if (outcome === "exact") {
    return (
      <span className="inline-flex items-center rounded-full border border-emerald-500/45 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-200">
        Exact · +{prediction.points_awarded}
      </span>
    );
  }
  if (outcome === "close") {
    return (
      <span className="inline-flex items-center rounded-full border border-blue-500/45 bg-blue-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-blue-200">
        Close · +{prediction.points_awarded}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full border border-red-500/35 bg-red-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-red-200">
      Miss · {prediction.points_awarded ?? 0}
    </span>
  );
}
