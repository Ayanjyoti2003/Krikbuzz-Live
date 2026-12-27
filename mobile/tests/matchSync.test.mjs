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
const delivery = loadTsModule(path.join(sharedRoot, "lib/delivery.ts"));
const apiClientMod = loadTsModule(path.join(sharedRoot, "api/client.ts"));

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
    delivery_number: seq,
    over_display: `0.${seq}`,
    batter: "R. Sharma",
    bowler: "K. Sharma",
    batter_runs: 1,
    extras: 0,
    extra_type: null,
    total_runs: 1,
    is_wicket: false,
    dismissal_type: null,
    is_legal_delivery: true,
    commentary: null,
    commentary_source: null,
    ai_commentary: null,
    created_at: `2026-12-26T16:00:${String(seq % 60).padStart(2, "0")}Z`,
    ...overrides,
  };
}

function makeWsBall(seq, overrides = {}, matchOverrides = undefined) {
  const ball = makeBall(seq, overrides);
  return {
    ...ball,
    type: "ball",
    ...(matchOverrides
      ? {
          match_state: {
            status: "live",
            batting_team: "Mumbai Mavericks",
            bowling_team: "Bengaluru Strikers",
            runs: seq,
            wickets: 0,
            legal_balls: seq,
            overs: `0.${seq}`,
            run_rate: 6.0,
            target: null,
            required_run_rate: null,
            last_seq: seq,
            cycle_number: 1,
            result: null,
            ...matchOverrides,
          },
        }
      : {}),
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("normal next sequence advances contiguous cursor and updates scoreboard", () => {
  let state = sync.createInitialSyncState("demo");
  state = sync.applyRestHydration(state, makeMatch({ last_seq: 101, runs: 10 }), [
    makeBall(101, { total_runs: 1 }),
  ]);
  assert.equal(state.contiguousSeq, 101);
  assert.equal(state.isSynchronized, true);

  const res = sync.applyIncomingWsBall(
    state,
    makeWsBall(102, { batter_runs: 4, total_runs: 4 }, { runs: 14, legal_balls: 2, overs: "0.2" })
  );
  assert.equal(res.changed, true);
  assert.equal(res.needsGapRecovery, false);
  assert.equal(res.state.contiguousSeq, 102);
  assert.equal(res.state.match.runs, 14);
  assert.equal(res.state.isSynchronized, true);
});

test("duplicate sequence is ignored without duplicating balls", () => {
  let state = sync.createInitialSyncState("demo");
  state = sync.applyRestHydration(state, makeMatch({ last_seq: 103, runs: 6 }), [
    makeBall(101),
    makeBall(102),
    makeBall(103),
  ]);

  const res = sync.applyIncomingWsBall(state, makeWsBall(103, { batter_runs: 4, total_runs: 4 }));
  assert.equal(res.reason, "duplicate");
  assert.equal(res.changed, false);
  assert.equal(res.state.contiguousSeq, 103);
  assert.equal(sync.selectCurrentCycleBallsAsc(res.state).length, 3);
});

test("out-of-order seq 105 after 103 buffers 105 and holds contiguousSeq at 103 until 104 arrives", () => {
  let state = sync.createInitialSyncState("demo");
  state = sync.applyRestHydration(state, makeMatch({ last_seq: 103, runs: 6 }), [
    makeBall(101),
    makeBall(102),
    makeBall(103),
  ]);

  // Receive 105 while 104 is missing.
  const gapRes = sync.applyIncomingWsBall(
    state,
    makeWsBall(105, { batter_runs: 6, total_runs: 6 }, { runs: 13, last_seq: 105 })
  );
  assert.equal(gapRes.reason, "gap");
  assert.equal(gapRes.needsGapRecovery, true);
  assert.equal(gapRes.state.contiguousSeq, 103);
  assert.equal(gapRes.state.isSynchronized, false);
  assert.equal(gapRes.state.bufferedBySeq.size, 1);
  // Scoreboard must NOT jump ahead of missing seq 104.
  assert.equal(gapRes.state.match.runs, 6);
  // Visible contiguous feed stops at 103.
  assert.deepEqual(
    sync.selectCurrentCycleBallsAsc(gapRes.state).map((b) => b.seq),
    [101, 102, 103]
  );

  // If 104 arrives directly over WS, both 104 and buffered 105 drain in order!
  const fillRes = sync.applyIncomingWsBall(
    gapRes.state,
    makeWsBall(104, { batter_runs: 1, total_runs: 1 }, { runs: 7, last_seq: 104 })
  );
  assert.equal(fillRes.reason, "applied");
  assert.equal(fillRes.needsGapRecovery, false);
  assert.equal(fillRes.state.contiguousSeq, 105);
  assert.equal(fillRes.state.bufferedBySeq.size, 0);
  assert.equal(fillRes.state.isSynchronized, true);
  assert.equal(fillRes.state.match.runs, 13);
  assert.deepEqual(
    sync.selectCurrentCycleBallsAsc(fillRes.state).map((b) => b.seq),
    [101, 102, 103, 104, 105]
  );
});

test("REST gap recovery merges recovered 104 with buffered 105 and refuses to jump over still-missing 104", () => {
  let state = sync.createInitialSyncState("demo");
  state = sync.applyRestHydration(state, makeMatch({ last_seq: 103, runs: 3 }), [
    makeBall(101),
    makeBall(102),
    makeBall(103),
  ]);
  state = sync.applyIncomingWsBall(
    state,
    makeWsBall(105, { batter_runs: 4, total_runs: 4 }, { runs: 8, last_seq: 105 })
  ).state;

  // Partial REST response missing 104 must NOT advance contiguousSeq past 103.
  const stillMissing = sync.applyRestRecovery(
    state,
    makeMatch({ last_seq: 105, runs: 8 }),
    [makeBall(105, { batter_runs: 4, total_runs: 4 })]
  );
  assert.equal(stillMissing.contiguousSeq, 103);
  assert.equal(stillMissing.needsGapRecovery, true);
  assert.equal(stillMissing.isSynchronized, false);

  // Full REST recovery supplies 104 -> drains buffered 105 cleanly!
  const recovered = sync.applyRestRecovery(
    stillMissing,
    makeMatch({ last_seq: 105, runs: 8 }),
    [makeBall(104, { batter_runs: 1, total_runs: 1 })]
  );
  assert.equal(recovered.contiguousSeq, 105);
  assert.equal(recovered.needsGapRecovery, false);
  assert.equal(recovered.isSynchronized, true);
  assert.equal(recovered.bufferedBySeq.size, 0);
  assert.deepEqual(
    sync.selectCurrentCycleBallsAsc(recovered).map((b) => b.seq),
    [101, 102, 103, 104, 105]
  );
});

test("stale REST response never overwrites newer live WebSocket match state", () => {
  let state = sync.createInitialSyncState("demo");
  state = sync.applyRestHydration(state, makeMatch({ last_seq: 10, runs: 20 }), [
    makeBall(10),
  ]);
  state = sync.applyIncomingWsBall(
    state,
    makeWsBall(11, { batter_runs: 6, total_runs: 6 }, { last_seq: 11, runs: 26 })
  ).state;

  const afterStaleRest = sync.applyRestRecovery(
    state,
    makeMatch({ last_seq: 10, runs: 20 }),
    [makeBall(10)]
  );
  assert.equal(afterStaleRest.match.last_seq, 11);
  assert.equal(afterStaleRest.match.runs, 26);
  assert.equal(afterStaleRest.contiguousSeq, 11);
});

test("async commentary attaches whether arriving before, after, or duplicated", () => {
  let state = sync.createInitialSyncState("demo");
  state = sync.applyRestHydration(state, makeMatch({ last_seq: 1 }), [makeBall(1)]);

  // Commentary arrives BEFORE ball 2.
  const commBefore = {
    type: "commentary",
    match_id: "demo",
    ball_id: "b-2",
    seq: 2,
    innings: 1,
    over_display: "0.2",
    commentary: "Smashed over mid-wicket for six!",
    source: "groq",
    model: "openai/gpt-oss-20b",
    created_at: "2026-12-26T16:00:03Z",
  };
  const preRes = sync.applyIncomingWsCommentary(state, commBefore);
  assert.equal(preRes.state.pendingCommentaryBySeq.size, 1);

  // Duplicate pending commentary is ignored.
  const preDup = sync.applyIncomingWsCommentary(preRes.state, commBefore);
  assert.equal(preDup.reason, "duplicate");

  // Ball 2 arrives -> pending commentary attaches immediately.
  const ballRes = sync.applyIncomingWsBall(
    preRes.state,
    makeWsBall(2, { batter_runs: 6, total_runs: 6 }, { last_seq: 2, runs: 7 })
  );
  const b2 = ballRes.state.ballsBySeq.get(2);
  assert.equal(b2.ai_commentary, "Smashed over mid-wicket for six!");
  assert.equal(b2.commentary_source, "groq");
  assert.equal(ballRes.state.pendingCommentaryBySeq.size, 0);

  // Duplicate commentary arriving AFTER attachment is a no-op.
  const postDup = sync.applyIncomingWsCommentary(ballRes.state, commBefore);
  assert.equal(postDup.changed, false);
  assert.equal(postDup.reason, "duplicate");
});

test("exponential reconnect backoff respects min, max, and jitter bounds", () => {
  assert.equal(sync.computeReconnectDelayMs(0, () => 0), 1000);
  assert.equal(sync.computeReconnectDelayMs(1, () => 0), 2000);
  assert.equal(sync.computeReconnectDelayMs(2, () => 0), 4000);
  assert.equal(sync.computeReconnectDelayMs(3, () => 0), 8000);
  assert.equal(sync.computeReconnectDelayMs(4, () => 0), 15000);
  assert.equal(sync.computeReconnectDelayMs(10, () => 0), 15000);
  assert.equal(sync.computeReconnectDelayMs(0, () => 0.99), 1000 + Math.floor(0.99 * 350));
  assert.equal(
    apiClientMod.buildMatchWsUrl("ws://10.0.2.2:8000/", "demo", 104),
    "ws://10.0.2.2:8000/ws?matchId=demo&since=104"
  );
});

test("innings transition and cycle rollover isolate rendered balls while keeping seq monotonic", () => {
  let state = sync.createInitialSyncState("demo");
  state = sync.applyRestHydration(state, makeMatch({ last_seq: 20, cycle_number: 1, innings: 1 }), [
    makeBall(19, { cycle_number: 1, innings: 1 }),
    makeBall(20, { cycle_number: 1, innings: 1 }),
  ]);

  const statusRes = sync.applyIncomingWsMatchStatus(state, {
    type: "match_status",
    match_id: "demo",
    status: "live",
    innings: 2,
    cycle_number: 1,
    batting_team: "Bengaluru Strikers",
    bowling_team: "Mumbai Mavericks",
    runs: 0,
    wickets: 0,
    overs: "0.0",
    target: 185,
    result: null,
    last_seq: 20,
  });
  assert.equal(statusRes.state.match.innings, 2);
  assert.equal(statusRes.state.match.target, 185);
  assert.equal(statusRes.state.contiguousSeq, 20);

  // New demo cycle clears older cycle balls from display without lowering contiguousSeq.
  const nextCycle = sync.applyIncomingWsMatchStatus(statusRes.state, {
    type: "match_status",
    match_id: "demo",
    status: "live",
    innings: 1,
    cycle_number: 2,
    batting_team: "Mumbai Mavericks",
    bowling_team: "Bengaluru Strikers",
    runs: 0,
    wickets: 0,
    overs: "0.0",
    target: null,
    result: null,
    last_seq: 20,
  });
  assert.equal(nextCycle.state.match.cycle_number, 2);
  assert.equal(nextCycle.state.contiguousSeq, 20);
  assert.deepEqual(sync.selectCurrentCycleBallsAsc(nextCycle.state), []);
});

test("wide and no-ball deliveries do not consume legal delivery slots in CurrentOverStrip", () => {
  const match = makeMatch({ legal_balls: 2, overs: "0.2", runs: 10, last_seq: 4 });
  const balls = [
    makeBall(1, { over_number: 0, delivery_number: 1, over_display: "0.1", extra_type: "wide", extras: 1, batter_runs: 0, total_runs: 1, is_legal_delivery: false }),
    makeBall(2, { over_number: 0, delivery_number: 1, over_display: "0.1", extra_type: "no_ball", extras: 1, batter_runs: 4, total_runs: 5, is_legal_delivery: false }),
    makeBall(3, { over_number: 0, delivery_number: 1, over_display: "0.1", batter_runs: 4, total_runs: 4, is_legal_delivery: true }),
    makeBall(4, { over_number: 0, delivery_number: 2, over_display: "0.2", batter_runs: 0, total_runs: 0, is_legal_delivery: true }),
  ];

  const over = delivery.selectCurrentOver(match, balls);
  assert.ok(over);
  assert.equal(over.deliveries.length, 4);
  assert.equal(over.legalDeliveries, 2);
  assert.equal(over.runsInOver, 10);
  assert.equal(over.isCompleted, false);
  assert.equal(delivery.getDeliveryVisual(balls[0]).tone, "wide");
  assert.equal(delivery.getDeliveryVisual(balls[1]).tone, "no_ball");
  assert.equal(delivery.getDeliveryVisual(balls[2]).tone, "four");
  assert.equal(delivery.getDeliveryVisual(balls[3]).tone, "dot");
});

console.log(`\nALL ${passed} MOBILE MATCH SYNC TESTS PASSED`);
