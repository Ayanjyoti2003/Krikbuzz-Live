import type { BallResponse, MatchResponse } from "../types/match";
import type {
  AllowedBucket,
  LeaderboardEntry,
  PredictionCandidate,
  PredictionResponse,
  WsPredictionLockedEvent,
  WsPredictionScoredEvent,
} from "../types/predictions";

export interface BucketMeta {
  value: AllowedBucket;
  label: string;
  hint: string;
}

export const PREDICTION_BUCKETS: BucketMeta[] = [
  { value: "0-5", label: "0–5 runs", hint: "Tight over" },
  { value: "6-10", label: "6–10 runs", hint: "Par scoring" },
  { value: "11+", label: "11+ runs", hint: "Big over" },
];

export const PREDICTION_SCORING_RULES = {
  exact: 10,
  adjacent: 3,
  incorrect: 0,
} as const;

export function formatOverNumber(zeroBasedOver: number): string {
  return `Over ${zeroBasedOver + 1}`;
}

export function formatBucketLabel(bucket: string): string {
  if (bucket === "0-5") return "0–5 runs";
  if (bucket === "6-10") return "6–10 runs";
  if (bucket === "11+") return "11+ runs";
  return bucket;
}

export function isOverStarted(
  match: MatchResponse,
  ballsAsc: BallResponse[],
  innings: number,
  zeroBasedOver: number
): boolean {
  if (innings < match.innings) return true;
  if (innings > match.innings) return false;
  if (match.legal_balls > zeroBasedOver * 6) return true;
  return ballsAsc.some(
    (b) =>
      b.cycle_number === match.cycle_number &&
      b.innings === innings &&
      b.over_number === zeroBasedOver
  );
}

export function derivePredictionCandidate(
  match: MatchResponse,
  ballsAsc: BallResponse[]
): PredictionCandidate | null {
  if (match.status === "completed" || Boolean(match.result)) return null;
  if (match.innings !== 1 && match.innings !== 2) return null;
  if (match.total_overs <= 0) return null;

  if (match.status === "innings_break") {
    if (match.innings !== 1) return null;
    if (isOverStarted(match, ballsAsc, 2, 0)) return null;
    return {
      innings: 2,
      over: 0,
      lockedActiveOver: null,
      reason: "Innings break — predict the opening over of the 2nd innings.",
    };
  }

  // Defensive parity with backend get_next_eligible_over safeguards.
  if (match.wickets >= 10) return null;
  if (match.legal_balls >= match.total_overs * 6) return null;
  if (
    match.innings === 2 &&
    match.target !== null &&
    match.target !== undefined &&
    match.runs >= match.target
  ) {
    return null;
  }

  const innings = (match.innings === 2 ? 2 : 1) as 1 | 2;
  const currentOver = Math.floor(match.legal_balls / 6);
  if (currentOver >= match.total_overs) return null;

  const started = isOverStarted(match, ballsAsc, innings, currentOver);
  if (!started) {
    return { innings, over: currentOver, lockedActiveOver: null };
  }
  const nextOver = currentOver + 1;
  if (nextOver >= match.total_overs) {
    return {
      innings,
      over: currentOver,
      lockedActiveOver: currentOver,
      reason: "Final over of the innings is already underway.",
    };
  }
  return { innings, over: nextOver, lockedActiveOver: currentOver };
}

export function isCandidateClosed(
  match: MatchResponse,
  ballsAsc: BallResponse[],
  candidate: PredictionCandidate | null
): boolean {
  if (!candidate) return true;
  if (match.status === "completed" || Boolean(match.result)) return true;
  if (match.status === "innings_break") {
    return candidate.innings !== 2 || candidate.over !== 0;
  }
  if (match.wickets >= 10) return true;
  if (match.legal_balls >= match.total_overs * 6) return true;
  if (
    match.innings === 2 &&
    match.target !== null &&
    match.target !== undefined &&
    match.runs >= match.target
  ) {
    return true;
  }
  if (candidate.over >= match.total_overs) return true;
  return isOverStarted(match, ballsAsc, candidate.innings, candidate.over);
}

export type PredictionOutcomeKind = "exact" | "close" | "incorrect" | null;

export function classifyPredictionOutcome(
  prediction: PredictionResponse
): PredictionOutcomeKind {
  if (prediction.status !== "scored" || prediction.points_awarded === null) {
    return null;
  }
  if (prediction.points_awarded === 10) return "exact";
  if (prediction.points_awarded === 3) return "close";
  return "incorrect";
}

export type PredictionStatusLabel =
  | "Pending"
  | "Locked"
  | "Exact (+10)"
  | "Adjacent (+3)"
  | "Incorrect (0)"
  | "Scored";

export function formatPredictionStatusLabel(
  prediction: PredictionResponse
): PredictionStatusLabel {
  if (prediction.status === "pending") return "Pending";
  if (prediction.status === "locked") return "Locked";
  if (prediction.status === "scored") {
    const outcome = classifyPredictionOutcome(prediction);
    if (outcome === "exact") return "Exact (+10)";
    if (outcome === "close") return "Adjacent (+3)";
    if (outcome === "incorrect") return "Incorrect (0)";
    return "Scored";
  }
  return "Pending";
}

export function findPredictionForOver(
  predictions: PredictionResponse[],
  cycleNumber: number,
  innings: number,
  zeroBasedOver: number
): PredictionResponse | null {
  return (
    predictions.find(
      (p) =>
        p.cycle_number === cycleNumber &&
        p.innings === innings &&
        p.over === zeroBasedOver
    ) ?? null
  );
}

export function applyPredictionLockedEvent(
  predictions: PredictionResponse[],
  event: WsPredictionLockedEvent
): PredictionResponse[] {
  let changed = false;
  const next = predictions.map((pred) => {
    if (
      pred.match_id === event.match_id &&
      pred.cycle_number === event.cycle_number &&
      pred.innings === event.innings &&
      pred.over === event.over &&
      pred.status === "pending"
    ) {
      changed = true;
      return { ...pred, status: "locked", locked_at: event.locked_at };
    }
    return pred;
  });
  return changed ? next : predictions;
}

export function makePredictionEventKey(
  event: WsPredictionLockedEvent | WsPredictionScoredEvent
): string {
  const prefix = event.type === "prediction_locked" ? "lock" : "score";
  return `${prefix}:${event.match_id}:${event.cycle_number}:${event.innings}:${event.over}`;
}

export function sortPredictionsDesc(
  predictions: PredictionResponse[]
): PredictionResponse[] {
  return [...predictions].sort((a, b) => {
    if (b.cycle_number !== a.cycle_number) return b.cycle_number - a.cycle_number;
    if (b.innings !== a.innings) return b.innings - a.innings;
    return b.over - a.over;
  });
}

export function upsertPrediction(
  predictions: PredictionResponse[],
  incoming: PredictionResponse
): PredictionResponse[] {
  const idx = predictions.findIndex((p) => p.id === incoming.id);
  const next =
    idx === -1
      ? [incoming, ...predictions]
      : predictions.map((p, i) => (i === idx ? incoming : p));
  return sortPredictionsDesc(next);
}

/**
 * Deduplicate and merge REST prediction history with any locally held records
 * (e.g., a newly confirmed POST response or an already-received lock event).
 */
export function mergePredictionsList(
  existing: PredictionResponse[],
  authoritativeRest: PredictionResponse[]
): PredictionResponse[] {
  const byId = new Map<string, PredictionResponse>();
  for (const pred of existing) {
    byId.set(pred.id, pred);
  }
  for (const incoming of authoritativeRest) {
    const prev = byId.get(incoming.id);
    // Preserve newer locked/scored status if a stale REST read returned pending.
    if (prev && prev.status !== "pending" && incoming.status === "pending") {
      continue;
    }
    if (prev && prev.status === "scored" && incoming.status === "locked") {
      continue;
    }
    byId.set(incoming.id, incoming);
  }
  return sortPredictionsDesc(Array.from(byId.values()));
}

/**
 * Sort leaderboard entries defensively using the exact backend SQL tie-break:
 * total_points DESC, exact_hits DESC, user_name ASC.
 * Preserves backend-supplied rank values when present and positive.
 */
export function sortLeaderboardEntries(
  entries: LeaderboardEntry[]
): LeaderboardEntry[] {
  const seen = new Set<string>();
  const unique: LeaderboardEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.user_id)) continue;
    seen.add(entry.user_id);
    unique.push(entry);
  }
  unique.sort((a, b) => {
    if (b.total_points !== a.total_points) return b.total_points - a.total_points;
    if (b.exact_hits !== a.exact_hits) return b.exact_hits - a.exact_hits;
    return a.user_name.localeCompare(b.user_name);
  });
  return unique;
}

export function areLeaderboardsEqual(
  a: LeaderboardEntry[],
  b: LeaderboardEntry[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left.rank !== right.rank ||
      left.user_id !== right.user_id ||
      left.user_name !== right.user_name ||
      left.total_points !== right.total_points ||
      left.predictions_scored !== right.predictions_scored ||
      left.exact_hits !== right.exact_hits
    ) {
      return false;
    }
  }
  return true;
}

export function classifyPredictionSubmitError(
  status: number,
  detail: string
): {
  kind: "auth" | "conflict" | "validation" | "rate_limit" | "unavailable" | "network" | "error";
  message: string;
  shouldRefreshState: boolean;
} {
  if (status === 401) {
    return {
      kind: "auth",
      message: "Your session expired. Please sign in again to predict.",
      shouldRefreshState: false,
    };
  }
  if (status === 409) {
    return {
      kind: "conflict",
      message:
        detail ||
        "This over is already locked or you already submitted a prediction for it.",
      shouldRefreshState: true,
    };
  }
  if (status === 422 || status === 400) {
    return {
      kind: "validation",
      message: detail || "Invalid prediction selection. Please try again.",
      shouldRefreshState: false,
    };
  }
  if (status === 429) {
    return {
      kind: "rate_limit",
      message: "Too many requests right now. Please wait a moment and try again.",
      shouldRefreshState: false,
    };
  }
  if (status === 503) {
    return {
      kind: "unavailable",
      message: "Predictions are temporarily unavailable. Please try again shortly.",
      shouldRefreshState: false,
    };
  }
  if (status === 0) {
    return {
      kind: "network",
      message: detail || "Network error. Check your connection and try again.",
      shouldRefreshState: false,
    };
  }
  return {
    kind: "error",
    message: detail || "Unable to submit prediction. Please try again.",
    shouldRefreshState: false,
  };
}
