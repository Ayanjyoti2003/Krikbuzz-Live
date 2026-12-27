// Shared platform-independent types for matches, balls, and WebSocket events.

import type { WsChatEvent } from "./chat";
import type {
  WsLeaderboardUpdatedEvent,
  WsPredictionLockedEvent,
  WsPredictionScoredEvent,
} from "./predictions";

export type MatchStatus = "scheduled" | "live" | "innings_break" | "completed";
export type ExtraType = "wide" | "no_ball" | "bye" | "leg_bye";
export type CommentarySource = "groq" | "fallback";

export interface MatchResponse {
  id: string;
  status: MatchStatus;
  team_a: string;
  team_b: string;
  total_overs: number;
  batting_team: string;
  bowling_team: string;
  innings: number;
  runs: number;
  wickets: number;
  legal_balls: number;
  overs: string;
  run_rate: number;
  target: number | null;
  required_run_rate: number | null;
  first_innings_runs: number | null;
  first_innings_wickets: number | null;
  first_innings_legal_balls: number | null;
  first_innings_overs: string | null;
  result: string | null;
  striker?: string | null;
  non_striker?: string | null;
  last_seq: number;
  cycle_number: number;
  created_at: string;
  updated_at: string;
}

export interface BallResponse {
  id: string;
  match_id: string;
  seq: number;
  cycle_number: number;
  innings: number;
  over_number: number;
  delivery_number: number;
  over_display: string;
  batter: string;
  non_striker?: string | null;
  bowler: string;
  batter_runs: number;
  extras: number;
  extra_type: ExtraType | null;
  total_runs: number;
  is_wicket: boolean;
  dismissal_type: string | null;
  dismissed_batter?: string | null;
  is_legal_delivery: boolean;
  commentary: string | null;
  commentary_source: CommentarySource | null;
  ai_commentary: string | null;
  created_at: string;
}

export interface BallsListResponse {
  balls: BallResponse[];
}

export interface WsMatchStateSnapshot {
  status: MatchStatus;
  batting_team: string;
  bowling_team: string;
  runs: number;
  wickets: number;
  legal_balls: number;
  overs: string;
  run_rate: number;
  target: number | null;
  required_run_rate: number | null;
  last_seq: number;
  cycle_number: number;
  result: string | null;
  striker?: string | null;
  non_striker?: string | null;
}

export interface WsBallEvent extends BallResponse {
  type: "ball";
  match_state?: WsMatchStateSnapshot;
}

export interface WsCommentaryEvent {
  type: "commentary";
  match_id: string;
  ball_id: string;
  seq: number;
  innings: number;
  over_display: string;
  commentary: string;
  source: CommentarySource;
  model: string | null;
  created_at: string;
}

export interface WsMatchStatusEvent {
  type: "match_status";
  match_id: string;
  status: MatchStatus;
  innings: number;
  cycle_number: number;
  batting_team: string;
  bowling_team: string;
  runs: number;
  wickets: number;
  overs: string;
  target: number | null;
  result: string | null;
  striker?: string | null;
  non_striker?: string | null;
  last_seq: number;
}

export type WsIncomingEvent =
  | WsBallEvent
  | WsCommentaryEvent
  | WsMatchStatusEvent
  | WsInningsSummaryEvent
  | WsPredictionLockedEvent
  | WsPredictionScoredEvent
  | WsLeaderboardUpdatedEvent
  | WsChatEvent
  | { type: string; [key: string]: unknown };

export type ConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

export interface ExtrasBreakdown {
  wides: number;
  no_balls: number;
  byes: number;
  leg_byes: number;
  total: number;
}

export interface BatterScorecardRow {
  name: string;
  runs: number;
  balls_faced: number;
  fours: number;
  sixes: number;
  strike_rate: number | null;
  is_out: boolean;
  dismissal_type: string | null;
  dismissal: string;
}

export interface CreaseBatter extends BatterScorecardRow {
  is_striker: boolean;
}

export interface BowlerScorecardRow {
  name: string;
  overs: string;
  legal_balls: number;
  maidens: number;
  runs_conceded: number;
  wickets: number;
  economy: number | null;
}

export interface FallOfWicketEntry {
  wicket_number: number;
  score: number;
  overs: string;
  batter: string;
  dismissal_type: string | null;
  dismissal: string;
  bowler: string;
  seq: number;
}

export interface PartnershipEntry {
  wicket_number: number;
  runs: number;
  balls: number;
  batter_1: string | null;
  batter_2: string | null;
  batter_1_runs: number | null;
  batter_2_runs: number | null;
  is_current: boolean;
}

export interface InningsScorecard {
  innings: number;
  batting_team: string;
  bowling_team: string;
  runs: number;
  wickets: number;
  legal_balls: number;
  overs: string;
  run_rate: number;
  target: number | null;
  runs_remaining: number | null;
  balls_remaining: number | null;
  required_run_rate: number | null;
  extras: ExtrasBreakdown;
  batting: BatterScorecardRow[];
  bowling: BowlerScorecardRow[];
  fall_of_wickets: FallOfWicketEntry[];
  partnerships: PartnershipEntry[];
  is_completed: boolean;
}

export interface CurrentCreaseState {
  strike_is_authoritative: boolean;
  striker: CreaseBatter | null;
  non_striker: CreaseBatter | null;
  bowler: BowlerScorecardRow | null;
}

export type KeyMomentKind =
  | "wicket"
  | "six"
  | "four"
  | "team_milestone"
  | "end_of_over"
  | "innings_completed"
  | "match_completed";

export interface KeyMoment {
  id: string;
  kind: KeyMomentKind;
  title: string;
  description: string;
  innings: number;
  over_display: string;
  seq: number;
  score: string;
  has_ai_commentary: boolean;
}

export interface MatchScorecardResponse {
  match_id: string;
  cycle_number: number;
  status: MatchStatus;
  innings: number;
  last_seq: number;
  current_crease: CurrentCreaseState;
  innings_scorecards: InningsScorecard[];
  key_moments: KeyMoment[];
  unsupported_fields: string[];
}

export type InningsSummaryStatus = "pending" | "ready" | "unavailable";

export interface InningsSummaryResponse {
  match_id: string;
  cycle_number: number;
  innings: number;
  status: InningsSummaryStatus;
  overview: string | null;
  highlights: string[];
  provider: string | null;
  model: string | null;
  updated_at: string | null;
}

export interface WsInningsSummaryEvent extends InningsSummaryResponse {
  type: "innings_summary";
}
