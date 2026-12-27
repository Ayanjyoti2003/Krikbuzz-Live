// Pure, platform-independent deterministic scorecard & key-moments calculator.
// Mirrors backend/app/services/scorecard.py without calling AI or fabricating stats.

import type {
  BallResponse,
  BatterScorecardRow,
  BowlerScorecardRow,
  CreaseBatter,
  ExtrasBreakdown,
  FallOfWicketEntry,
  InningsScorecard,
  KeyMoment,
  KeyMomentKind,
  MatchResponse,
  MatchScorecardResponse,
  PartnershipEntry,
} from "../types/match";

export function formatOversFromLegalBalls(legalBalls: number): string {
  const safe = Math.max(0, Math.floor(legalBalls));
  return `${Math.floor(safe / 6)}.${safe % 6}`;
}

export function calcRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Math.round(((runs * 6) / legalBalls) * 100) / 100;
}

export function calcRequiredRunRate(
  runs: number,
  target: number | null,
  legalBalls: number,
  totalOvers: number
): number | null {
  if (target === null) return null;
  const remainingRuns = target - runs;
  if (remainingRuns <= 0) return 0;
  const remainingBalls = totalOvers * 6 - legalBalls;
  if (remainingBalls <= 0) return null;
  return Math.round(((remainingRuns * 6) / remainingBalls) * 100) / 100;
}

export function formatDismissalLabel(
  dismissalType: string | null,
  bowler: string
): string {
  const kind = (dismissalType ?? "").toLowerCase();
  switch (kind) {
    case "bowled":
      return `b ${bowler}`;
    case "lbw":
      return `lbw b ${bowler}`;
    case "caught":
      return `caught (b ${bowler})`;
    case "stumped":
      return `stumped (b ${bowler})`;
    case "hit_wicket":
      return `hit wicket (b ${bowler})`;
    case "run_out":
      return "run out";
    default:
      return "out";
  }
}

function buildExtras(balls: BallResponse[]): ExtrasBreakdown {
  let wides = 0;
  let no_balls = 0;
  let byes = 0;
  let leg_byes = 0;
  let total = 0;
  for (const b of balls) {
    total += b.extras;
    if (b.extra_type === "wide") wides += b.extras;
    else if (b.extra_type === "no_ball") no_balls += b.extras;
    else if (b.extra_type === "bye") byes += b.extras;
    else if (b.extra_type === "leg_bye") leg_byes += b.extras;
  }
  return { wides, no_balls, byes, leg_byes, total };
}

function computeMaidens(balls: BallResponse[]): Map<string, number> {
  const overs = new Map<
    number,
    { legalBalls: number; bowlerRuns: number; bowlers: Set<string> }
  >();
  for (const b of balls) {
    let entry = overs.get(b.over_number);
    if (!entry) {
      entry = { legalBalls: 0, bowlerRuns: 0, bowlers: new Set() };
      overs.set(b.over_number, entry);
    }
    entry.bowlers.add(b.bowler);
    if (b.is_legal_delivery) entry.legalBalls += 1;
    if (b.extra_type !== "bye" && b.extra_type !== "leg_bye") {
      entry.bowlerRuns += b.total_runs;
    }
  }
  const maidens = new Map<string, number>();
  for (const entry of overs.values()) {
    if (
      entry.legalBalls === 6 &&
      entry.bowlerRuns === 0 &&
      entry.bowlers.size === 1
    ) {
      const bowler = Array.from(entry.bowlers)[0];
      maidens.set(bowler, (maidens.get(bowler) ?? 0) + 1);
    }
  }
  return maidens;
}

function buildBattingAndFow(balls: BallResponse[]): {
  batting: BatterScorecardRow[];
  fow: FallOfWicketEntry[];
} {
  const order: string[] = [];
  const stats = new Map<
    string,
    {
      name: string;
      runs: number;
      balls_faced: number;
      fours: number;
      sixes: number;
      is_out: boolean;
      dismissal_type: string | null;
      dismissal: string | null;
    }
  >();
  const fow: FallOfWicketEntry[] = [];

  const ensureBatter = (name: string) => {
    let row = stats.get(name);
    if (!row) {
      order.push(name);
      row = {
        name,
        runs: 0,
        balls_faced: 0,
        fours: 0,
        sixes: 0,
        is_out: false,
        dismissal_type: null,
        dismissal: null,
      };
      stats.set(name, row);
    }
    return row;
  };

  let runningRuns = 0;
  let runningWickets = 0;
  let runningLegal = 0;

  for (const b of balls) {
    const bat = ensureBatter(b.batter);
    if (b.non_striker) ensureBatter(b.non_striker);

    bat.runs += b.batter_runs;
    if (b.extra_type !== "wide") bat.balls_faced += 1;
    if (b.batter_runs === 4) bat.fours += 1;
    else if (b.batter_runs === 6) bat.sixes += 1;

    runningRuns += b.total_runs;
    if (b.is_legal_delivery) runningLegal += 1;

    if (b.is_wicket) {
      runningWickets += 1;
      const outName = b.dismissed_batter || b.batter;
      const outBat = ensureBatter(outName);
      outBat.is_out = true;
      outBat.dismissal_type = b.dismissal_type;
      outBat.dismissal = formatDismissalLabel(b.dismissal_type, b.bowler);
      fow.push({
        wicket_number: runningWickets,
        score: runningRuns,
        overs: formatOversFromLegalBalls(runningLegal),
        batter: outName,
        dismissal_type: b.dismissal_type,
        dismissal: outBat.dismissal,
        bowler: b.bowler,
        seq: b.seq,
      });
    }
  }

  const batting: BatterScorecardRow[] = order.map((name) => {
    const s = stats.get(name)!;
    const sr =
      s.balls_faced > 0
        ? Math.round(((s.runs * 100) / s.balls_faced) * 100) / 100
        : null;
    return {
      name: s.name,
      runs: s.runs,
      balls_faced: s.balls_faced,
      fours: s.fours,
      sixes: s.sixes,
      strike_rate: sr,
      is_out: s.is_out,
      dismissal_type: s.dismissal_type,
      dismissal: s.is_out && s.dismissal ? s.dismissal : "not out",
    };
  });

  return { batting, fow };
}

function buildBowling(balls: BallResponse[]): BowlerScorecardRow[] {
  const order: string[] = [];
  const stats = new Map<
    string,
    { name: string; legal_balls: number; runs_conceded: number; wickets: number }
  >();
  const maidens = computeMaidens(balls);

  for (const b of balls) {
    let row = stats.get(b.bowler);
    if (!row) {
      order.push(b.bowler);
      row = { name: b.bowler, legal_balls: 0, runs_conceded: 0, wickets: 0 };
      stats.set(b.bowler, row);
    }
    if (b.is_legal_delivery) row.legal_balls += 1;
    if (b.extra_type !== "bye" && b.extra_type !== "leg_bye") {
      row.runs_conceded += b.total_runs;
    }
    if (b.is_wicket && (b.dismissal_type ?? "").toLowerCase() !== "run_out") {
      row.wickets += 1;
    }
  }

  return order.map((name) => {
    const s = stats.get(name)!;
    return {
      name: s.name,
      overs: formatOversFromLegalBalls(s.legal_balls),
      legal_balls: s.legal_balls,
      maidens: maidens.get(name) ?? 0,
      runs_conceded: s.runs_conceded,
      wickets: s.wickets,
      economy:
        s.legal_balls > 0 ? calcRunRate(s.runs_conceded, s.legal_balls) : null,
    };
  });
}

function buildPartnerships(
  balls: BallResponse[],
  inningsEnded: boolean
): PartnershipEntry[] {
  if (balls.length === 0) return [];
  const out: PartnershipEntry[] = [];
  let wicketIdx = 1;
  let runs = 0;
  let legalBalls = 0;
  let pairOrder: string[] = [];
  let pairRuns = new Map<string, number>();
  let hasNonStriker = false;

  const flush = (isCurrent: boolean) => {
    if (runs === 0 && legalBalls === 0 && pairOrder.length === 0) return;
    const b1 = pairOrder[0] ?? null;
    const b2 = pairOrder[1] ?? null;
    out.push({
      wicket_number: wicketIdx,
      runs,
      balls: legalBalls,
      batter_1: b1,
      batter_2: hasNonStriker ? b2 : null,
      batter_1_runs: b1 ? pairRuns.get(b1) ?? 0 : null,
      batter_2_runs: hasNonStriker && b2 ? pairRuns.get(b2) ?? 0 : null,
      is_current: isCurrent,
    });
  };

  for (const b of balls) {
    if (b.non_striker) hasNonStriker = true;
    if (!pairRuns.has(b.batter)) {
      pairOrder.push(b.batter);
      pairRuns.set(b.batter, 0);
    }
    if (b.non_striker && !pairRuns.has(b.non_striker)) {
      pairOrder.push(b.non_striker);
      pairRuns.set(b.non_striker, 0);
    }
    runs += b.total_runs;
    pairRuns.set(b.batter, (pairRuns.get(b.batter) ?? 0) + b.batter_runs);
    if (b.is_legal_delivery) legalBalls += 1;

    if (b.is_wicket) {
      flush(false);
      wicketIdx += 1;
      runs = 0;
      legalBalls = 0;
      pairOrder = [];
      pairRuns = new Map();
      hasNonStriker = false;
    }
  }

  if (runs > 0 || legalBalls > 0 || pairOrder.length > 0) {
    flush(!inningsEnded);
  }
  return out;
}

export function buildKeyMoments(
  match: MatchResponse,
  cycleBallsAsc: BallResponse[]
): KeyMoment[] {
  const moments: KeyMoment[] = [];
  const seenIds = new Set<string>();

  const push = (m: KeyMoment) => {
    if (seenIds.has(m.id)) return;
    seenIds.add(m.id);
    moments.push(m);
  };

  for (const innNum of [1, 2]) {
    const innBalls = cycleBallsAsc.filter((b) => b.innings === innNum);
    if (innBalls.length === 0) continue;

    let runningRuns = 0;
    let runningWickets = 0;
    let runningLegal = 0;

    for (const b of innBalls) {
      const prevRuns = runningRuns;
      runningRuns += b.total_runs;
      if (b.is_wicket) runningWickets += 1;
      if (b.is_legal_delivery) runningLegal += 1;

      const oversStr = formatOversFromLegalBalls(runningLegal);
      const scoreStr = `${runningRuns}/${runningWickets}`;
      const baseId = `${match.id}:${match.cycle_number}:${b.seq}`;
      const hasAi = Boolean(b.ai_commentary);

      if (b.is_wicket) {
        const outName = b.dismissed_batter || b.batter;
        push({
          id: `${baseId}:wicket`,
          kind: "wicket",
          title: "Wicket",
          description:
            b.ai_commentary ||
            `WICKET! ${outName} ${formatDismissalLabel(b.dismissal_type, b.bowler)} (${scoreStr}).`,
          innings: innNum,
          over_display: b.over_display,
          seq: b.seq,
          score: scoreStr,
          has_ai_commentary: hasAi,
        });
      } else if (b.batter_runs === 6) {
        push({
          id: `${baseId}:six`,
          kind: "six",
          title: "Six",
          description:
            b.ai_commentary ||
            `SIX by ${b.batter} off ${b.bowler} (${scoreStr}).`,
          innings: innNum,
          over_display: b.over_display,
          seq: b.seq,
          score: scoreStr,
          has_ai_commentary: hasAi,
        });
      } else if (b.batter_runs === 4) {
        push({
          id: `${baseId}:four`,
          kind: "four",
          title: "Four",
          description:
            b.ai_commentary ||
            `FOUR by ${b.batter} off ${b.bowler} (${scoreStr}).`,
          innings: innNum,
          over_display: b.over_display,
          seq: b.seq,
          score: scoreStr,
          has_ai_commentary: hasAi,
        });
      }

      if (
        runningRuns >= 50 &&
        Math.floor(prevRuns / 50) < Math.floor(runningRuns / 50)
      ) {
        const milestone = Math.floor(runningRuns / 50) * 50;
        push({
          id: `${baseId}:milestone:${milestone}`,
          kind: "team_milestone",
          title: `Team ${milestone}`,
          description: `Team ${milestone} reached (${scoreStr} in ${oversStr} ov).`,
          innings: innNum,
          over_display: b.over_display,
          seq: b.seq,
          score: scoreStr,
          has_ai_commentary: false,
        });
      }

      if (b.is_legal_delivery && runningLegal > 0 && runningLegal % 6 === 0) {
        const overNum = b.over_number + 1;
        push({
          id: `${baseId}:end_of_over:${overNum}`,
          kind: "end_of_over",
          title: `End of Over ${overNum}`,
          description: `Over ${overNum} completed: ${scoreStr}.`,
          innings: innNum,
          over_display: b.over_display,
          seq: b.seq,
          score: scoreStr,
          has_ai_commentary: false,
        });
      }
    }

    const lastBall = innBalls[innBalls.length - 1];
    if (
      innNum === 1 &&
      (match.innings === 2 ||
        match.status === "innings_break" ||
        match.status === "completed")
    ) {
      push({
        id: `${match.id}:${match.cycle_number}:${lastBall.seq}:innings_complete`,
        kind: "innings_completed",
        title: "Innings Complete",
        description: `1st innings ended at ${runningRuns}/${runningWickets} (${formatOversFromLegalBalls(runningLegal)} ov).`,
        innings: 1,
        over_display: lastBall.over_display,
        seq: lastBall.seq,
        score: `${runningRuns}/${runningWickets}`,
        has_ai_commentary: false,
      });
    } else if (innNum === 2 && match.status === "completed") {
      push({
        id: `${match.id}:${match.cycle_number}:${lastBall.seq}:match_complete`,
        kind: "match_completed",
        title: "Match Complete",
        description:
          match.result || `Match ended at ${runningRuns}/${runningWickets}.`,
        innings: 2,
        over_display: lastBall.over_display,
        seq: lastBall.seq,
        score: `${runningRuns}/${runningWickets}`,
        has_ai_commentary: false,
      });
    }
  }

  const priorityOrder: Record<KeyMomentKind, number> = {
    wicket: 0,
    six: 0,
    four: 0,
    team_milestone: 1,
    end_of_over: 1,
    innings_completed: 2,
    match_completed: 2,
  };
  moments.sort((a, b) =>
    a.seq !== b.seq ? a.seq - b.seq : priorityOrder[a.kind] - priorityOrder[b.kind]
  );
  return moments;
}

export function buildMatchScorecard(
  match: MatchResponse,
  ballsAsc: BallResponse[]
): MatchScorecardResponse {
  // Deduplicate by seq and bound strictly to match.last_seq so replays or
  // slightly-ahead REST ball lists can never desync scorecard from scoreboard.
  const dedupedBySeq = new Map<number, BallResponse>();
  for (const b of ballsAsc) {
    if (b.cycle_number === match.cycle_number && b.seq <= match.last_seq) {
      dedupedBySeq.set(b.seq, b);
    }
  }
  const cycleBalls = Array.from(dedupedBySeq.values()).sort(
    (a, b) => a.seq - b.seq
  );

  const presentInningsSet = new Set<number>(cycleBalls.map((b) => b.innings));
  presentInningsSet.add(match.innings);
  const presentInnings = Array.from(presentInningsSet).sort((a, b) => a - b);

  const inningsScorecards: InningsScorecard[] = presentInnings.map((innNum) => {
    const innBalls = cycleBalls.filter((b) => b.innings === innNum);
    const battingTeam =
      innNum === match.innings ? match.batting_team : match.bowling_team;
    const bowlingTeam =
      innNum === match.innings ? match.bowling_team : match.batting_team;

    const runs = innBalls.reduce((sum, b) => sum + b.total_runs, 0);
    const wickets = innBalls.reduce((sum, b) => sum + (b.is_wicket ? 1 : 0), 0);
    const legalBalls = innBalls.reduce(
      (sum, b) => sum + (b.is_legal_delivery ? 1 : 0),
      0
    );
    const extras = buildExtras(innBalls);
    const { batting, fow } = buildBattingAndFow(innBalls);
    const bowling = buildBowling(innBalls);
    const inningsEnded =
      innNum < match.innings ||
      match.status === "innings_break" ||
      match.status === "completed" ||
      wickets >= 10 ||
      legalBalls >= match.total_overs * 6;
    const partnerships = buildPartnerships(innBalls, inningsEnded);

    const target = innNum === 2 ? match.target : null;
    const runsRemaining = target !== null ? Math.max(0, target - runs) : null;
    const ballsRemaining =
      target !== null ? Math.max(0, match.total_overs * 6 - legalBalls) : null;

    return {
      innings: innNum,
      batting_team: battingTeam,
      bowling_team: bowlingTeam,
      runs,
      wickets,
      legal_balls: legalBalls,
      overs: formatOversFromLegalBalls(legalBalls),
      run_rate: calcRunRate(runs, legalBalls),
      target,
      runs_remaining: runsRemaining,
      balls_remaining: ballsRemaining,
      required_run_rate: calcRequiredRunRate(
        runs,
        target,
        legalBalls,
        match.total_overs
      ),
      extras,
      batting,
      bowling,
      fall_of_wickets: fow,
      partnerships,
      is_completed: inningsEnded,
    };
  });

  const currentCard = inningsScorecards.find((c) => c.innings === match.innings);
  const currentBalls = cycleBalls.filter((b) => b.innings === match.innings);
  const batByName = new Map(
    (currentCard?.batting ?? []).map((row) => [row.name, row])
  );
  const bowlByName = new Map(
    (currentCard?.bowling ?? []).map((row) => [row.name, row])
  );

  const strikerName = match.striker ?? null;
  const nonStrikerName = match.non_striker ?? null;
  const strikeIsAuthoritative = Boolean(strikerName || nonStrikerName);

  const toCreaseBatter = (
    name: string | null,
    isStriker: boolean
  ): CreaseBatter | null => {
    if (!name) return null;
    const row = batByName.get(name);
    if (row) return { ...row, is_striker: isStriker };
    return {
      name,
      runs: 0,
      balls_faced: 0,
      fours: 0,
      sixes: 0,
      strike_rate: null,
      is_out: false,
      dismissal_type: null,
      dismissal: "not out",
      is_striker: isStriker,
    };
  };

  const currentBowlerName =
    currentBalls.length > 0
      ? currentBalls[currentBalls.length - 1].bowler
      : null;

  return {
    match_id: match.id,
    cycle_number: match.cycle_number,
    status: match.status,
    innings: match.innings,
    last_seq: match.last_seq,
    current_crease: {
      strike_is_authoritative: strikeIsAuthoritative,
      striker:
        match.status === "live" ? toCreaseBatter(strikerName, true) : null,
      non_striker:
        match.status === "live" ? toCreaseBatter(nonStrikerName, false) : null,
      bowler:
        match.status === "live" && currentBowlerName
          ? bowlByName.get(currentBowlerName) ?? null
          : null,
    },
    innings_scorecards: inningsScorecards,
    key_moments: buildKeyMoments(match, cycleBalls),
    unsupported_fields: [
      "dismissal_fielder",
      "batter_biography_and_career_stats",
    ],
  };
}

export interface LivePartnershipSummary {
  runs: number;
  balls: number;
  batter_1: string | null;
  batter_2: string | null;
  has_both_batters: boolean;
}

export interface LiveMatchSituation {
  strike_is_authoritative: boolean;
  striker: CreaseBatter | null;
  non_striker: CreaseBatter | null;
  partnership: LivePartnershipSummary | null;
  bowler: BowlerScorecardRow | null;
  bowler_figures: string | null;
  bowler_economy: string;
}

/**
 * Pure view-model selector for the mobile Live Match Situation card.
 * Uses strictly authoritative backend/scorecard fields without calculating
 * strike rotation or fabricating missing players, partnerships, or zeros.
 */
export function selectLiveMatchSituation(
  scorecard: MatchScorecardResponse | null
): LiveMatchSituation | null {
  if (!scorecard || scorecard.status !== "live") return null;

  const activeInnings = scorecard.innings_scorecards.find(
    (card) => card.innings === scorecard.innings
  );
  const currentPartnership =
    activeInnings?.partnerships.find((p) => p.is_current) ?? null;

  const partnership: LivePartnershipSummary | null = currentPartnership
    ? {
        runs: currentPartnership.runs,
        balls: currentPartnership.balls,
        batter_1: currentPartnership.batter_1,
        batter_2: currentPartnership.batter_2,
        has_both_batters: Boolean(
          currentPartnership.batter_1 && currentPartnership.batter_2
        ),
      }
    : null;

  const bowler = scorecard.current_crease.bowler;
  const bowler_figures = bowler
    ? `${bowler.overs} - ${bowler.maidens} - ${bowler.runs_conceded} - ${bowler.wickets}`
    : null;
  const bowler_economy =
    bowler && bowler.economy !== null ? bowler.economy.toFixed(2) : "—";

  return {
    strike_is_authoritative: scorecard.current_crease.strike_is_authoritative,
    striker: scorecard.current_crease.striker,
    non_striker: scorecard.current_crease.non_striker,
    partnership,
    bowler,
    bowler_figures,
    bowler_economy,
  };
}
