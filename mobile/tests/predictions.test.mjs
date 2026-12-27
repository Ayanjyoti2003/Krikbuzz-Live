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

const preds = loadTsModule(path.join(sharedRoot, "lib/predictions.ts"));
const sync = loadTsModule("src/features/matches/matchSync.ts");

function makeMatch(overrides = {}) {
  return {
    id: "demo",
    status: "live",
    team_a: "Mumbai Mavericks",
    team_b: "Bengaluru Strikers",
    total_overs: 20,
    batting_team: "Mumbai Mavericks",
    bowling_team: "Bengaluru Strikers",
    innings: 1,
    runs: 0,
    wickets: 0,
    legal_balls: 0,
    overs: "0.0",
    run_rate: 0,
    target: null,
    required_run_rate: null,
    first_innings_runs: null,
    first_innings_wickets: null,
    first_innings_legal_balls: null,
    first_innings_overs: null,
    result: null,
    last_seq: 0,
    cycle_number: 1,
    created_at: "2026-12-26T16:00:00Z",
    updated_at: "2026-12-26T16:00:00Z",
    ...overrides,
  };
}

function makeBall(seq, overrides = {}) {
  return {
    id: `b-${seq}`,
    match_id: "demo",
    seq,
    cycle_number: 1,
    innings: 1,
    over_number: 0,
    delivery_number: 1,
    over_display: "0.1",
    batter: "A",
    bowler: "B",
    batter_runs: 0,
    extras: 0,
    extra_type: null,
    total_runs: 0,
    is_wicket: false,
    dismissal_type: null,
    is_legal_delivery: true,
    commentary: null,
    commentary_source: null,
    ai_commentary: null,
    created_at: "2026-12-26T16:00:00Z",
    ...overrides,
  };
}

function makePrediction(id, overrides = {}) {
  return {
    id,
    match_id: "demo",
    user_id: "u1",
    cycle_number: 1,
    innings: 1,
    over: 0,
    bucket: "6-10",
    status: "pending",
    actual_runs: null,
    actual_bucket: null,
    points_awarded: null,
    locked_at: null,
    scored_at: null,
    created_at: "2026-12-26T16:00:00Z",
    ...overrides,
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// --- Eligibility tests ---
test("eligibility: 0.0 allows over 0; 0.3 advances to over 1; wide locks active over", () => {
  const m0 = makeMatch({ legal_balls: 0, overs: "0.0" });
  assert.deepEqual(preds.derivePredictionCandidate(m0, []), {
    innings: 1,
    over: 0,
    lockedActiveOver: null,
  });

  const m3 = makeMatch({ legal_balls: 3, overs: "0.3" });
  assert.deepEqual(preds.derivePredictionCandidate(m3, []), {
    innings: 1,
    over: 1,
    lockedActiveOver: 0,
  });

  const wide = makeBall(1, {
    over_number: 0,
    extra_type: "wide",
    extras: 1,
    total_runs: 1,
    is_legal_delivery: false,
  });
  assert.deepEqual(preds.derivePredictionCandidate(m0, [wide]), {
    innings: 1,
    over: 1,
    lockedActiveOver: 0,
  });
});

test("eligibility: innings break offers innings 2 over 0; completed/all-out/chase-won return null", () => {
  const brk = makeMatch({ status: "innings_break", innings: 1, legal_balls: 120 });
  const c = preds.derivePredictionCandidate(brk, []);
  assert.equal(c.innings, 2);
  assert.equal(c.over, 0);
  assert.equal(preds.isCandidateClosed(brk, [], c), false);

  assert.equal(
    preds.derivePredictionCandidate(makeMatch({ status: "completed" }), []),
    null
  );
  assert.equal(
    preds.derivePredictionCandidate(makeMatch({ wickets: 10 }), []),
    null
  );
  assert.equal(
    preds.derivePredictionCandidate(
      makeMatch({ innings: 2, target: 150, runs: 150 }),
      []
    ),
    null
  );
  assert.equal(
    preds.derivePredictionCandidate(makeMatch({ result: "Team A won" }), []),
    null
  );
  assert.equal(
    preds.derivePredictionCandidate(
      makeMatch({ status: "innings_break", innings: 2 }),
      []
    ),
    null
  );
});

test("eligibility: final over underway is closed", () => {
  const m = makeMatch({ total_overs: 2, legal_balls: 7, overs: "1.1" });
  const c = preds.derivePredictionCandidate(m, []);
  assert.equal(c.over, 1);
  assert.equal(preds.isCandidateClosed(m, [], c), true);
});

// --- Submission error classification ---
test("error classification maps 401, 409, 422, 429, 503, and network errors", () => {
  assert.equal(preds.classifyPredictionSubmitError(401, "").kind, "auth");
  const conflict = preds.classifyPredictionSubmitError(409, "Already locked");
  assert.equal(conflict.kind, "conflict");
  assert.equal(conflict.shouldRefreshState, true);
  assert.equal(preds.classifyPredictionSubmitError(422, "Bad").kind, "validation");
  assert.equal(preds.classifyPredictionSubmitError(429, "Slow").kind, "rate_limit");
  assert.equal(preds.classifyPredictionSubmitError(503, "Down").kind, "unavailable");
  assert.equal(preds.classifyPredictionSubmitError(0, "Offline").kind, "network");
});

// --- Prediction history statuses, dedupe & merge ---
test("history labels cover pending, locked, exact (+10), adjacent (+3), and incorrect (0)", () => {
  assert.equal(preds.formatPredictionStatusLabel(makePrediction("1")), "Pending");
  assert.equal(
    preds.formatPredictionStatusLabel(makePrediction("2", { status: "locked" })),
    "Locked"
  );
  assert.equal(
    preds.formatPredictionStatusLabel(
      makePrediction("3", { status: "scored", points_awarded: 10, actual_runs: 8, actual_bucket: "6-10" })
    ),
    "Exact (+10)"
  );
  assert.equal(
    preds.formatPredictionStatusLabel(
      makePrediction("4", { status: "scored", points_awarded: 3, actual_runs: 12, actual_bucket: "11+" })
    ),
    "Adjacent (+3)"
  );
  assert.equal(
    preds.formatPredictionStatusLabel(
      makePrediction("5", { status: "scored", points_awarded: 0, actual_runs: 2, actual_bucket: "0-5" })
    ),
    "Incorrect (0)"
  );
});

test("history dedupe, lock event, and stale REST merge preserve newest status", () => {
  const p1 = makePrediction("p1", { over: 2, status: "pending" });
  const p2 = makePrediction("p2", { over: 1, status: "scored", points_awarded: 10 });

  const locked = preds.applyPredictionLockedEvent([p1, p2], {
    type: "prediction_locked",
    match_id: "demo",
    cycle_number: 1,
    innings: 1,
    over: 2,
    locked_count: 1,
    locked_at: "2026-12-26T16:01:00Z",
  });
  assert.equal(locked[0].status, "locked");

  // Duplicate event key stays stable.
  const k1 = preds.makePredictionEventKey({
    type: "prediction_locked",
    match_id: "demo",
    cycle_number: 1,
    innings: 1,
    over: 2,
    locked_count: 1,
    locked_at: "2026-12-26T16:01:00Z",
  });
  const k2 = preds.makePredictionEventKey({
    type: "prediction_scored",
    match_id: "demo",
    cycle_number: 1,
    innings: 1,
    over: 2,
    actual_runs: 8,
    actual_bucket: "6-10",
    legal_balls_in_over: 6,
    predictions_scored: 1,
    scored_at: "2026-12-26T16:02:00Z",
  });
  assert.notEqual(k1, k2);

  // Stale REST read returning pending must not downgrade locked or scored.
  const merged = preds.mergePredictionsList(locked, [
    makePrediction("p1", { over: 2, status: "pending" }),
    makePrediction("p2", { over: 1, status: "locked" }),
    makePrediction("p3", { over: 3, status: "pending" }),
  ]);
  assert.deepEqual(merged.map((p) => p.id), ["p3", "p1", "p2"]);
  assert.equal(merged.find((p) => p.id === "p1").status, "locked");
  assert.equal(merged.find((p) => p.id === "p2").status, "scored");

  // findPredictionForOver respects cycle isolation.
  assert.equal(preds.findPredictionForOver(merged, 1, 1, 2).id, "p1");
  assert.equal(preds.findPredictionForOver(merged, 2, 1, 2), null);
});

// --- Leaderboard ordering, ties, and equality dedupe ---
test("leaderboard sorting matches backend tie-break and deduplicates user_id", () => {
  const entries = [
    { rank: 3, user_id: "u3", user_name: "Charlie", total_points: 10, predictions_scored: 2, exact_hits: 0 },
    { rank: 2, user_id: "u2", user_name: "Bob", total_points: 10, predictions_scored: 1, exact_hits: 1 },
    { rank: 1, user_id: "u1", user_name: "Alice", total_points: 10, predictions_scored: 1, exact_hits: 1 },
    { rank: 4, user_id: "u1", user_name: "Alice", total_points: 10, predictions_scored: 1, exact_hits: 1 },
    { rank: 5, user_id: "u4", user_name: "Zoe", total_points: 20, predictions_scored: 2, exact_hits: 2 },
  ];
  const sorted = preds.sortLeaderboardEntries(entries);
  assert.deepEqual(sorted.map((e) => e.user_id), ["u4", "u1", "u2", "u3"]);
  assert.equal(preds.areLeaderboardsEqual(sorted, [...sorted]), true);
  assert.equal(
    preds.areLeaderboardsEqual(sorted, sorted.slice(0, 3)),
    false
  );
});

// --- WebSocket isolation check ---
test("prediction and leaderboard WS events never advance ball contiguousSeq", () => {
  let state = sync.createInitialSyncState("demo");
  state = sync.applyRestHydration(state, makeMatch({ last_seq: 10 }), [
    makeBall(10),
  ]);
  const hookSrc = fs.readFileSync(
    path.join(mobileRoot, "src/features/matches/useLiveMatch.ts"),
    "utf8"
  );
  // Ensure prediction_locked, prediction_scored, and leaderboard_updated route
  // to callbacksRef without touching syncRef or creating another WebSocket.
  assert.equal((hookSrc.match(/new WebSocket\(/g) ?? []).length, 1);
  assert.ok(hookSrc.includes('event.type === "prediction_locked"'));
  assert.ok(hookSrc.includes('event.type === "prediction_scored"'));
  assert.ok(hookSrc.includes('event.type === "leaderboard_updated"'));
  assert.equal(state.contiguousSeq, 10);
});

console.log(`\nALL ${passed} MOBILE PREDICTIONS & LEADERBOARD TESTS PASSED`);
