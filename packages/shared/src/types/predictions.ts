// Shared platform-independent types for auth, predictions, and leaderboard.

export type AllowedBucket = "0-5" | "6-10" | "11+";
export type PredictionStatus = "pending" | "locked" | "scored";

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}

export interface PredictionCreateRequest {
  innings: 1 | 2;
  /** Zero-based over number matching backend Ball.over_number. */
  over: number;
  bucket: AllowedBucket;
}

export interface PredictionResponse {
  id: string;
  match_id: string;
  user_id: string;
  cycle_number: number;
  innings: number;
  /** Zero-based over number matching backend Ball.over_number. */
  over: number;
  bucket: AllowedBucket | string;
  status: PredictionStatus | string;
  actual_runs: number | null;
  actual_bucket: string | null;
  points_awarded: number | null;
  locked_at: string | null;
  scored_at: string | null;
  created_at: string;
}

export interface PredictionListResponse {
  predictions: PredictionResponse[];
}

export interface LeaderboardEntry {
  rank: number;
  user_id: string;
  user_name: string;
  total_points: number;
  predictions_scored: number;
  exact_hits: number;
}

export interface LeaderboardResponse {
  match_id: string;
  leaderboard: LeaderboardEntry[];
}

export interface WsPredictionLockedEvent {
  type: "prediction_locked";
  match_id: string;
  cycle_number: number;
  innings: number;
  over: number;
  locked_count: number;
  locked_at: string;
}

export interface WsPredictionScoredEvent {
  type: "prediction_scored";
  match_id: string;
  cycle_number: number;
  innings: number;
  over: number;
  actual_runs: number;
  actual_bucket: string;
  legal_balls_in_over: number;
  predictions_scored: number;
  scored_at: string;
}

export interface WsLeaderboardUpdatedEvent {
  type: "leaderboard_updated";
  match_id: string;
  leaderboard: LeaderboardEntry[];
}

export interface PredictionCandidate {
  innings: 1 | 2;
  /** Zero-based over index submitted to backend. */
  over: number;
  /** Optional 0-based active over that is already locked/in-progress. */
  lockedActiveOver: number | null;
  reason?: string;
}
