import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const mobileRoot = path.resolve(import.meta.dirname, "..");
const sharedRoot = path.resolve(mobileRoot, "..", "packages", "shared", "src");

function resolveTsFile(baseDir, specifier) {
  let target;
  if (specifier.startsWith("@krikbuzz/shared/")) {
    target = path.join(sharedRoot, specifier.slice("@krikbuzz/shared/".length));
  } else if (specifier === "@krikbuzz/shared") {
    target = path.join(sharedRoot, "index.ts");
  } else if (specifier.startsWith("@/")) {
    target = path.join(mobileRoot, "src", specifier.slice(2));
  } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
    target = path.resolve(baseDir, specifier);
  } else {
    return null;
  }
  if (!target.endsWith(".ts")) target += ".ts";
  return target;
}

function loadTsModule(fileOrRelPath) {
  const fullPath = path.isAbsolute(fileOrRelPath)
    ? fileOrRelPath
    : path.join(mobileRoot, fileOrRelPath);
  const src = fs.readFileSync(fullPath, "utf8");
  const out = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  const baseDir = path.dirname(fullPath);
  const customRequire = (specifier) => {
    const resolved = resolveTsFile(baseDir, specifier);
    if (resolved) return loadTsModule(resolved);
    return require(specifier);
  };

  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", out);
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

const sync = loadTsModule("src/features/matches/matchSync.ts");
const scorecardMod = loadTsModule(path.join(sharedRoot, "lib/scorecard.ts"));

function makeMatch(overrides = {}) {
  return {
    id: "demo",
    status: "live",
    team_a: "Mumbai Mavericks",
    team_b: "Bengaluru Strikers",
    total_overs: 20,
    batting_team: "Bengaluru Strikers",
    bowling_team: "Mumbai Mavericks",
    innings: 2,
    runs: 0,
    wickets: 0,
    legal_balls: 0,
    overs: "0.0",
    run_rate: 0,
    target: 180,
    required_run_rate: 9,
    first_innings_runs: 179,
    first_innings_wickets: 6,
    first_innings_legal_balls: 120,
    first_innings_overs: "20.0",
    result: null,
    striker: "V. Kohli",
    non_striker: "R. Patidar",
    last_seq: 0,
    cycle_number: 1,
    created_at: "2026-12-27T10:00:00Z",
    updated_at: "2026-12-27T10:00:00Z",
    ...overrides,
  };
}

function makeBallEvent(seq, overrides = {}) {
  return {
    type: "ball",
    id: `b-${seq}`,
    match_id: "demo",
    seq,
    cycle_number: 1,
    innings: 2,
    over_number: 0,
    delivery_number: seq,
    over_display: `0.${seq}`,
    batter: "V. Kohli",
    non_striker: "R. Patidar",
    bowler: "P. Chawla",
    batter_runs: 0,
    extras: 0,
    extra_type: null,
    total_runs: 0,
    is_wicket: false,
    dismissal_type: null,
    dismissed_batter: null,
    is_legal_delivery: true,
    commentary: null,
    commentary_source: null,
    ai_commentary: null,
    created_at: `2026-12-27T10:00:0${Math.min(9, seq)}Z`,
    ...overrides,
  };
}

// 1. Live striker/non-striker rendering, odd run swap, wide, bye, wicket, partnership reset & replay safety
{
  let state = sync.createInitialSyncState("demo");
  state = sync.applyRestHydration(state, makeMatch(), []);

  // Ball 1: V. Kohli hits 4 (even -> keeps strike)
  state = sync.applyIncomingWsBall(
    state,
    makeBallEvent(1, {
      batter: "V. Kohli",
      non_striker: "R. Patidar",
      batter_runs: 4,
      total_runs: 4,
      match_state: {
        status: "live",
        batting_team: "Bengaluru Strikers",
        bowling_team: "Mumbai Mavericks",
        runs: 4,
        wickets: 0,
        legal_balls: 1,
        overs: "0.1",
        run_rate: 24,
        target: 180,
        required_run_rate: 8.87,
        last_seq: 1,
        cycle_number: 1,
        result: null,
        striker: "V. Kohli",
        non_striker: "R. Patidar",
      },
    })
  ).state;

  // Ball 2: Wide (1 extra) -> does not count as ball faced, striker unchanged
  const wideEvt = makeBallEvent(2, {
    delivery_number: 2,
    over_display: "0.2",
    batter: "V. Kohli",
    non_striker: "R. Patidar",
    extra_type: "wide",
    extras: 1,
    total_runs: 1,
    is_legal_delivery: false,
    match_state: {
      status: "live",
      batting_team: "Bengaluru Strikers",
      bowling_team: "Mumbai Mavericks",
      runs: 5,
      wickets: 0,
      legal_balls: 1,
      overs: "0.1",
      run_rate: 30,
      target: 180,
      required_run_rate: 8.82,
      last_seq: 2,
      cycle_number: 1,
      result: null,
      striker: "V. Kohli",
      non_striker: "R. Patidar",
    },
  });
  state = sync.applyIncomingWsBall(state, wideEvt).state;
  // Duplicate replay must be ignored and never double-count
  const dupRes = sync.applyIncomingWsBall(state, wideEvt);
  assert.equal(dupRes.reason, "duplicate");
  state = dupRes.state;

  // Ball 3: Single -> authoritative strike moves to R. Patidar
  state = sync.applyIncomingWsBall(
    state,
    makeBallEvent(3, {
      delivery_number: 2,
      over_display: "0.2",
      batter: "V. Kohli",
      non_striker: "R. Patidar",
      batter_runs: 1,
      total_runs: 1,
      match_state: {
        status: "live",
        batting_team: "Bengaluru Strikers",
        bowling_team: "Mumbai Mavericks",
        runs: 6,
        wickets: 0,
        legal_balls: 2,
        overs: "0.2",
        run_rate: 18,
        target: 180,
        required_run_rate: 8.85,
        last_seq: 3,
        cycle_number: 1,
        result: null,
        striker: "R. Patidar",
        non_striker: "V. Kohli",
      },
    })
  ).state;

  // Ball 4: 2 byes (not charged to bowler, counts as ball faced)
  state = sync.applyIncomingWsBall(
    state,
    makeBallEvent(4, {
      delivery_number: 3,
      over_display: "0.3",
      batter: "R. Patidar",
      non_striker: "V. Kohli",
      extra_type: "bye",
      extras: 2,
      total_runs: 2,
      match_state: {
        status: "live",
        batting_team: "Bengaluru Strikers",
        bowling_team: "Mumbai Mavericks",
        runs: 8,
        wickets: 0,
        legal_balls: 3,
        overs: "0.3",
        run_rate: 16,
        target: 180,
        required_run_rate: 8.82,
        last_seq: 4,
        cycle_number: 1,
        result: null,
        striker: "R. Patidar",
        non_striker: "V. Kohli",
      },
    })
  ).state;

  const ballsAsc = sync.selectCurrentCycleBallsAsc(state);
  const sc = scorecardMod.buildMatchScorecard(state.match, ballsAsc);
  const sit = scorecardMod.selectLiveMatchSituation(sc);

  assert.ok(sit);
  assert.equal(sit.strike_is_authoritative, true);
  assert.equal(sit.striker.name, "R. Patidar");
  assert.equal(sit.striker.runs, 0);
  assert.equal(sit.striker.balls_faced, 1);
  assert.equal(sit.non_striker.name, "V. Kohli");
  assert.equal(sit.non_striker.runs, 5);
  assert.equal(sit.non_striker.balls_faced, 2); // wide excluded
  assert.equal(sit.partnership.runs, 8);
  assert.equal(sit.partnership.balls, 3);
  assert.equal(sit.bowler.name, "P. Chawla");
  assert.equal(sit.bowler_figures, "0.3 - 0 - 6 - 0"); // 2 byes excluded from bowler runs

  // Ball 5: Wicket! R. Patidar dismissed; G. Maxwell comes in; partnership resets (null until next ball)
  state = sync.applyIncomingWsBall(
    state,
    makeBallEvent(5, {
      delivery_number: 4,
      over_display: "0.4",
      batter: "R. Patidar",
      non_striker: "V. Kohli",
      is_wicket: true,
      dismissal_type: "bowled",
      dismissed_batter: "R. Patidar",
      match_state: {
        status: "live",
        batting_team: "Bengaluru Strikers",
        bowling_team: "Mumbai Mavericks",
        runs: 8,
        wickets: 1,
        legal_balls: 4,
        overs: "0.4",
        run_rate: 12,
        target: 180,
        required_run_rate: 8.9,
        last_seq: 5,
        cycle_number: 1,
        result: null,
        striker: "G. Maxwell",
        non_striker: "V. Kohli",
      },
    })
  ).state;

  const scAfterWkt = scorecardMod.buildMatchScorecard(
    state.match,
    sync.selectCurrentCycleBallsAsc(state)
  );
  const sitAfterWkt = scorecardMod.selectLiveMatchSituation(scAfterWkt);
  assert.equal(sitAfterWkt.striker.name, "G. Maxwell");
  assert.equal(sitAfterWkt.striker.runs, 0);
  assert.equal(sitAfterWkt.striker.balls_faced, 0);
  assert.equal(sitAfterWkt.striker.strike_rate, null);
  assert.equal(sitAfterWkt.partnership, null); // reset — never fabricate 0/0 before next delivery
  assert.equal(sitAfterWkt.bowler_figures, "0.4 - 0 - 6 - 1");

  // Ball 6: New partnership begins with G. Maxwell single
  state = sync.applyIncomingWsBall(
    state,
    makeBallEvent(6, {
      delivery_number: 5,
      over_display: "0.5",
      batter: "G. Maxwell",
      non_striker: "V. Kohli",
      batter_runs: 1,
      total_runs: 1,
      match_state: {
        status: "live",
        batting_team: "Bengaluru Strikers",
        bowling_team: "Mumbai Mavericks",
        runs: 9,
        wickets: 1,
        legal_balls: 5,
        overs: "0.5",
        run_rate: 10.8,
        target: 180,
        required_run_rate: 8.92,
        last_seq: 6,
        cycle_number: 1,
        result: null,
        striker: "V. Kohli",
        non_striker: "G. Maxwell",
      },
    })
  ).state;

  const scNewStand = scorecardMod.buildMatchScorecard(
    state.match,
    sync.selectCurrentCycleBallsAsc(state)
  );
  const sitNewStand = scorecardMod.selectLiveMatchSituation(scNewStand);
  assert.equal(sitNewStand.striker.name, "V. Kohli");
  assert.equal(sitNewStand.non_striker.name, "G. Maxwell");
  assert.equal(sitNewStand.partnership.runs, 1);
  assert.equal(sitNewStand.partnership.balls, 1);
}

// 2. Legacy / missing strike data never fabricates names or zeros
{
  const legacyMatch = makeMatch({
    striker: null,
    non_striker: null,
    runs: 2,
    legal_balls: 0,
    last_seq: 1,
  });
  const legacyBall = {
    ...makeBallEvent(1, {
      non_striker: null,
      extra_type: "wide",
      extras: 2,
      total_runs: 2,
      is_legal_delivery: false,
    }),
  };
  delete legacyBall.type;
  const sc = scorecardMod.buildMatchScorecard(legacyMatch, [legacyBall]);
  const sit = scorecardMod.selectLiveMatchSituation(sc);
  assert.equal(sit.strike_is_authoritative, false);
  assert.equal(sit.striker, null);
  assert.equal(sit.non_striker, null);
  assert.equal(sit.bowler_economy, "—"); // 0 legal balls -> never 0.00
}

// 3. Non-live statuses hide the Live Match Situation card
{
  const completedMatch = makeMatch({ status: "completed", result: "Won by 5 wickets" });
  const sc = scorecardMod.buildMatchScorecard(completedMatch, []);
  assert.equal(scorecardMod.selectLiveMatchSituation(sc), null);
}

// 4. Architecture guard: no WebSocket instantiated inside LiveMatchSituationCard or match/[id].tsx
{
  const cardSrc = fs.readFileSync(
    path.join(mobileRoot, "src/features/matches/components/LiveMatchSituationCard.tsx"),
    "utf8"
  );
  const screenSrc = fs.readFileSync(
    path.join(mobileRoot, "app/match/[id].tsx"),
    "utf8"
  );
  assert.equal(/new\s+WebSocket\s*\(/.test(cardSrc), false);
  assert.equal(/new\s+WebSocket\s*\(/.test(screenSrc), false);
  // No redundant LIVE pill text in the LiveMatchSituationCard
  assert.equal(/>\s*LIVE\s*</.test(cardSrc), false);
  // Phase 8.5D guard: cricket-ball graphic replaces generic red dot for current bowler
  assert.equal(cardSrc.includes("CricketBallIcon"), true);
  assert.equal(cardSrc.includes("ballDot"), false);
  const ballIconSrc = fs.readFileSync(
    path.join(mobileRoot, "src/components/CricketBallIcon.tsx"),
    "utf8"
  );
  assert.equal(ballIconSrc.includes("cricket_ball.png"), true);
}

// 5. Snapshot consistency guards (prevents Scoreboard 18/1 vs Innings Report 21/2)
{
  const matchAt1 = makeMatch({
    runs: 4,
    wickets: 0,
    legal_balls: 1,
    overs: "0.1",
    last_seq: 1,
    striker: "V. Kohli",
    non_striker: "R. Patidar",
  });
  const ballsAhead = [
    { ...makeBallEvent(1, { batter_runs: 4, total_runs: 4 }), type: undefined },
    { ...makeBallEvent(2, { batter_runs: 6, total_runs: 6 }), type: undefined },
    {
      ...makeBallEvent(3, {
        is_wicket: true,
        dismissal_type: "bowled",
        dismissed_batter: "V. Kohli",
      }),
      type: undefined,
    },
  ];
  const scBounded = scorecardMod.buildMatchScorecard(matchAt1, ballsAhead);
  assert.equal(scBounded.innings_scorecards[0].runs, 4);
  assert.equal(scBounded.innings_scorecards[0].wickets, 0);
  assert.equal(scBounded.innings_scorecards[0].overs, "0.1");

  const hookSrc = fs.readFileSync(
    path.join(mobileRoot, "src/features/matches/useLiveMatch.ts"),
    "utf8"
  );
  assert.equal(hookSrc.includes("serverScorecard.last_seq === match.last_seq"), true);
  assert.equal(hookSrc.includes("serverScorecard.last_seq >= match.last_seq"), false);

  const reportSrc = fs.readFileSync(
    path.join(mobileRoot, "src/features/matches/components/InningsReportCard.tsx"),
    "utf8"
  );
  assert.equal(reportSrc.includes("scorecard.cycle_number, scorecard.innings"), true);
}

console.log("LIVE_MATCH_SITUATION_TESTS_OK");
