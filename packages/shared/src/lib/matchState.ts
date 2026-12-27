import type {
  BallResponse,
  MatchResponse,
  WsBallEvent,
  WsCommentaryEvent,
  WsMatchStatusEvent,
} from "../types/match";

export function wsEventToBall(event: WsBallEvent): BallResponse {
  return {
    id: event.id,
    match_id: event.match_id,
    seq: event.seq,
    cycle_number: event.cycle_number,
    innings: event.innings,
    over_number: event.over_number,
    delivery_number: event.delivery_number,
    over_display: event.over_display,
    batter: event.batter,
    non_striker: event.non_striker ?? null,
    bowler: event.bowler,
    batter_runs: event.batter_runs,
    extras: event.extras,
    extra_type: event.extra_type,
    total_runs: event.total_runs,
    is_wicket: event.is_wicket,
    dismissal_type: event.dismissal_type,
    dismissed_batter: event.dismissed_batter ?? null,
    is_legal_delivery: event.is_legal_delivery,
    commentary: event.commentary,
    commentary_source: event.commentary_source,
    ai_commentary: event.ai_commentary,
    created_at: event.created_at,
  };
}

export function attachCommentary(
  ball: BallResponse,
  commentary: WsCommentaryEvent | undefined
): BallResponse {
  if (!commentary) return ball;
  if (
    ball.ai_commentary === commentary.commentary &&
    ball.commentary_source === commentary.source
  ) {
    return ball;
  }
  return {
    ...ball,
    commentary: commentary.commentary,
    ai_commentary: commentary.commentary,
    commentary_source: commentary.source,
  };
}

export function applyBallMatchState(
  prev: MatchResponse,
  event: WsBallEvent
): MatchResponse {
  const snapshot = event.match_state;
  if (!snapshot) {
    return {
      ...prev,
      last_seq: Math.max(prev.last_seq, event.seq),
    };
  }
  if (
    snapshot.last_seq < prev.last_seq &&
    snapshot.cycle_number === prev.cycle_number
  ) {
    return prev;
  }
  return {
    ...prev,
    status: snapshot.status,
    batting_team: snapshot.batting_team,
    bowling_team: snapshot.bowling_team,
    runs: snapshot.runs,
    wickets: snapshot.wickets,
    legal_balls: snapshot.legal_balls,
    overs: snapshot.overs,
    run_rate: snapshot.run_rate,
    target: snapshot.target,
    required_run_rate: snapshot.required_run_rate,
    last_seq: snapshot.last_seq,
    cycle_number: snapshot.cycle_number,
    result: snapshot.result,
    striker:
      snapshot.striker !== undefined ? snapshot.striker : prev.striker ?? null,
    non_striker:
      snapshot.non_striker !== undefined
        ? snapshot.non_striker
        : prev.non_striker ?? null,
    innings: event.innings,
    updated_at: event.created_at,
  };
}

export function applyMatchStatusEvent(
  prev: MatchResponse,
  event: WsMatchStatusEvent
): MatchResponse {
  if (event.last_seq < prev.last_seq && event.cycle_number === prev.cycle_number) {
    return prev;
  }
  return {
    ...prev,
    status: event.status,
    innings: event.innings,
    cycle_number: event.cycle_number,
    batting_team: event.batting_team,
    bowling_team: event.bowling_team,
    runs: event.runs,
    wickets: event.wickets,
    overs: event.overs,
    target: event.target,
    result: event.result,
    last_seq: Math.max(prev.last_seq, event.last_seq),
    legal_balls: event.overs === "0.0" ? 0 : prev.legal_balls,
    run_rate: event.runs === 0 && event.overs === "0.0" ? 0 : prev.run_rate,
    required_run_rate: event.target === null ? null : prev.required_run_rate,
    striker: event.overs === "0.0" ? null : prev.striker ?? null,
    non_striker: event.overs === "0.0" ? null : prev.non_striker ?? null,
  };
}

export function getCycleBallsAsc(
  ballsBySeq: Map<number, BallResponse>,
  cycleNumber: number
): BallResponse[] {
  const result: BallResponse[] = [];
  for (const ball of ballsBySeq.values()) {
    if (ball.cycle_number === cycleNumber) {
      result.push(ball);
    }
  }
  result.sort((a, b) => a.seq - b.seq);
  return result;
}
