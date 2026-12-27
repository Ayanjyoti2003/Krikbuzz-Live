"use client";

import { useMemo, useState } from "react";

import { PredictionOption } from "@/components/PredictionOption";
import { PredictionStatusBadge } from "@/components/PredictionStatus";
import type { SubmitPredictionOutcome } from "@/hooks/usePredictions";
import { formatInningsLabel } from "@/lib/delivery";
import {
  PREDICTION_BUCKETS,
  classifyPredictionOutcome,
  derivePredictionCandidate,
  formatBucketLabel,
  formatOverNumber,
  isCandidateClosed,
} from "@/lib/predictions";
import type { BallResponse, MatchResponse } from "@/types/match";
import type {
  AllowedBucket,
  PredictionResponse,
  WsPredictionScoredEvent,
} from "@/types/predictions";

interface PredictionPanelProps {
  match: MatchResponse;
  ballsAsc: BallResponse[];
  predictions: PredictionResponse[];
  isAuthenticated: boolean;
  isSubmitting: boolean;
  lastScoredNotice: WsPredictionScoredEvent | null;
  onSubmit: (
    innings: 1 | 2,
    over: number,
    bucket: AllowedBucket
  ) => Promise<SubmitPredictionOutcome>;
  onRequireAuth: (message?: string) => void;
}

export function PredictionPanel({
  match,
  ballsAsc,
  predictions,
  isAuthenticated,
  isSubmitting,
  lastScoredNotice,
  onSubmit,
  onRequireAuth,
}: PredictionPanelProps) {
  const [selectedBucket, setSelectedBucket] = useState<AllowedBucket | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const candidate = useMemo(
    () => derivePredictionCandidate(match, ballsAsc),
    [match, ballsAsc]
  );

  const candidateClosed = useMemo(
    () => isCandidateClosed(match, ballsAsc, candidate),
    [match, ballsAsc, candidate]
  );

  const candidatePrediction = useMemo(() => {
    if (!candidate) return null;
    return (
      predictions.find(
        (p) =>
          p.cycle_number === match.cycle_number &&
          p.innings === candidate.innings &&
          p.over === candidate.over
      ) ?? null
    );
  }, [candidate, match.cycle_number, predictions]);

  const activeLockedPrediction = useMemo(() => {
    if (!candidate || candidate.lockedActiveOver === null) return null;
    if (candidate.lockedActiveOver === candidate.over) return null;
    return (
      predictions.find(
        (p) =>
          p.cycle_number === match.cycle_number &&
          p.innings === match.innings &&
          p.over === candidate.lockedActiveOver
      ) ?? null
    );
  }, [candidate, match.cycle_number, match.innings, predictions]);

  const recentScoredForCurrentCycle = useMemo(() => {
    if (
      !lastScoredNotice ||
      lastScoredNotice.cycle_number !== match.cycle_number
    ) {
      return null;
    }
    return (
      predictions.find(
        (p) =>
          p.cycle_number === lastScoredNotice.cycle_number &&
          p.innings === lastScoredNotice.innings &&
          p.over === lastScoredNotice.over &&
          p.status === "scored"
      ) ?? null
    );
  }, [lastScoredNotice, match.cycle_number, predictions]);

  const handleConfirm = async () => {
    setFeedback(null);
    if (!candidate || candidateClosed) {
      setFeedback({
        kind: "error",
        text: "Prediction window for this over is closed.",
      });
      return;
    }
    if (!isAuthenticated) {
      onRequireAuth("Sign in to submit your next-over prediction.");
      return;
    }
    if (!selectedBucket) {
      setFeedback({ kind: "error", text: "Select a run range first." });
      return;
    }

    const result = await onSubmit(candidate.innings, candidate.over, selectedBucket);
    if (result.ok) {
      setSelectedBucket(null);
      setFeedback({
        kind: "success",
        text: `Prediction saved for ${formatInningsLabel(candidate.innings)}, ${formatOverNumber(candidate.over)}.`,
      });
    } else if (result.status === 401) {
      onRequireAuth(result.error);
    } else {
      setFeedback({
        kind: "error",
        text: result.error ?? "Unable to submit prediction.",
      });
    }
  };

  return (
    <section
      aria-label="Next-Over Prediction"
      className="rounded-2xl border border-[#263041] bg-[#151b23] p-4 sm:p-5"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white sm:text-base">
            Predict the Over
          </h2>
          <p className="mt-0.5 text-[11px] text-[#8b98a9]">
            Exact: <span className="font-semibold text-emerald-300">10 pts</span> ·
            Adjacent: <span className="font-semibold text-blue-300">3 pts</span> ·
            Miss: <span className="font-semibold text-[#9aa7b8]">0 pts</span>
          </p>
        </div>
        {candidate && (
          <span className="shrink-0 rounded-md border border-blue-500/30 bg-blue-500/10 px-2 py-1 font-mono text-[11px] font-semibold text-blue-300">
            {formatOverNumber(candidate.over)}
          </span>
        )}
      </div>

      {/* Live status of the currently active (locked) over prediction */}
      {activeLockedPrediction && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
          <div className="min-w-0">
            <span className="font-semibold text-amber-200">
              {formatOverNumber(activeLockedPrediction.over)} in play
            </span>
            <span className="ml-2 text-[#cfd8e3]">
              Pick:{" "}
              <span className="font-mono font-semibold text-white">
                {formatBucketLabel(activeLockedPrediction.bucket)}
              </span>
            </span>
          </div>
          <PredictionStatusBadge prediction={activeLockedPrediction} />
        </div>
      )}

      {/* Main target over area */}
      {!candidate ? (
        <div className="mt-4 rounded-xl border border-[#263041] bg-[#1b2330] px-4 py-4 text-center text-xs text-[#9aa7b8]">
          Match completed — predictions are closed until the next match begins.
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-[#9aa7b8]">
            <span>
              {formatInningsLabel(candidate.innings)} ·{" "}
              <strong className="text-white">
                {formatOverNumber(candidate.over)}
              </strong>
            </span>
            {candidateClosed ? (
              <span className="font-medium text-amber-300">
                Closed — over started
              </span>
            ) : (
              <span className="text-emerald-300">
                Open until first ball
              </span>
            )}
          </div>

          {candidate.reason && (
            <p className="text-[11px] text-[#8b98a9]">{candidate.reason}</p>
          )}

          {candidatePrediction ? (
            <div className="rounded-xl border border-[#2d3a4f] bg-[#1b2330] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[#9aa7b8]">Your prediction</span>
                <PredictionStatusBadge prediction={candidatePrediction} />
              </div>
              <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-mono text-lg font-bold text-white tabular-nums">
                  {formatBucketLabel(candidatePrediction.bucket)}
                </span>
                {candidatePrediction.status === "scored" && (
                  <span className="text-xs text-[#cfd8e3]">
                    Actual:{" "}
                    <strong className="font-mono text-white">
                      {candidatePrediction.actual_runs}
                    </strong>{" "}
                    runs ({candidatePrediction.points_awarded ?? 0} pts)
                  </span>
                )}
              </div>
              {candidatePrediction.status === "pending" && (
                <p className="mt-1.5 text-[11px] text-[#7c8a9d]">
                  Locks automatically when the first delivery (including wides or no-balls) is bowled.
                </p>
              )}
              {candidatePrediction.status === "locked" && (
                <p className="mt-1.5 text-[11px] text-amber-200/80">
                  Locked in — waiting for all 6 legal balls to complete.
                </p>
              )}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2">
                {PREDICTION_BUCKETS.map((bucket) => (
                  <PredictionOption
                    key={bucket.value}
                    value={bucket.value}
                    label={bucket.label}
                    hint={bucket.hint}
                    selected={selectedBucket === bucket.value}
                    disabled={candidateClosed || isSubmitting}
                    onSelect={(val) => {
                      setSelectedBucket(val);
                      setFeedback(null);
                    }}
                  />
                ))}
              </div>

              <button
                type="button"
                disabled={candidateClosed || isSubmitting || (isAuthenticated && !selectedBucket)}
                onClick={handleConfirm}
                className="w-full rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:bg-[#243043] disabled:text-[#6d7b8f] cursor-pointer"
              >
                {!isAuthenticated
                  ? "Sign in to Submit Prediction"
                  : isSubmitting
                    ? "Submitting…"
                    : candidateClosed
                      ? "Over Closed"
                      : `Lock Pick for ${formatOverNumber(candidate.over)}`}
              </button>
            </>
          )}
        </div>
      )}

      {/* Subtle latest scored outcome toast-card */}
      {recentScoredForCurrentCycle && (
        <div
          className={`mt-3 rounded-xl border px-3 py-2 text-xs ${
            classifyPredictionOutcome(recentScoredForCurrentCycle) === "exact"
              ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
              : classifyPredictionOutcome(recentScoredForCurrentCycle) === "close"
                ? "border-blue-500/35 bg-blue-500/10 text-blue-200"
                : "border-[#2f3c50] bg-[#1b2330] text-[#cfd8e3]"
          }`}
        >
          <span className="font-semibold">
            {formatOverNumber(recentScoredForCurrentCycle.over)} scored:
          </span>{" "}
          {recentScoredForCurrentCycle.actual_runs} runs (
          {recentScoredForCurrentCycle.actual_bucket}) · You earned{" "}
          <strong className="font-mono">
            +{recentScoredForCurrentCycle.points_awarded ?? 0} pts
          </strong>
        </div>
      )}

      {feedback && (
        <p
          role={feedback.kind === "error" ? "alert" : "status"}
          className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
            feedback.kind === "error"
              ? "border-red-500/35 bg-red-500/10 text-red-200"
              : "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
          }`}
        >
          {feedback.text}
        </p>
      )}
    </section>
  );
}
