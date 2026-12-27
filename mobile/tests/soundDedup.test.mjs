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

const audio = loadTsModule("src/features/audio/soundDedup.ts");

function makeMatch(overrides = {}) {
  return {
    id: "demo",
    status: "live",
    team_a: "Team A",
    team_b: "Team B",
    total_overs: 20,
    batting_team: "Team A",
    bowling_team: "Team B",
    innings: 1,
    runs: 50,
    wickets: 1,
    legal_balls: 30,
    overs: "5.0",
    run_rate: 10,
    target: null,
    required_run_rate: null,
    first_innings_runs: null,
    first_innings_wickets: null,
    first_innings_legal_balls: null,
    first_innings_overs: null,
    result: null,
    last_seq: 100,
    cycle_number: 2,
    created_at: "2026-12-27T10:00:00Z",
    updated_at: "2026-12-27T10:00:00Z",
    ...overrides,
  };
}

function makeBall(seq, overrides = {}) {
  return {
    id: `b-${seq}`,
    match_id: "demo",
    seq,
    cycle_number: 2,
    innings: 1,
    over_number: 5,
    delivery_number: 1,
    over_display: "5.1",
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
    created_at: "2026-12-27T10:00:00Z",
    ...overrides,
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("default sound preferences use conservative volume and opt-in ambience", () => {
  const p = audio.DEFAULT_SOUND_PREFERENCES;
  assert.equal(p.masterEnabled, true);
  assert.equal(p.crowdAmbienceEnabled, false);
  assert.ok(p.sfxVolume <= 0.5);
  assert.ok(p.ambienceVolume <= 0.25);
  assert.equal(audio.shouldPlayAmbience(p, true, true), false);
  assert.equal(
    audio.shouldPlayAmbience({ ...p, crowdAmbienceEnabled: true }, true, false),
    false
  );
  assert.equal(
    audio.shouldPlayAmbience({ ...p, crowdAmbienceEnabled: true }, false, true),
    false
  );
  assert.equal(
    audio.shouldPlayAmbience({ ...p, crowdAmbienceEnabled: true }, true, true),
    true
  );
});

test("ball classifier triggers only on 4, 6, and wicket", () => {
  assert.equal(audio.classifyBallSound(makeBall(1, { batter_runs: 0 })), null);
  assert.equal(audio.classifyBallSound(makeBall(2, { batter_runs: 1 })), null);
  assert.equal(audio.classifyBallSound(makeBall(3, { batter_runs: 2 })), null);
  assert.equal(audio.classifyBallSound(makeBall(4, { batter_runs: 4 })), "four");
  assert.equal(audio.classifyBallSound(makeBall(5, { batter_runs: 6 })), "six");
  assert.equal(audio.classifyBallSound(makeBall(6, { is_wicket: true })), "wicket");
  assert.equal(
    audio.classifyBallSound(makeBall(7, { is_wicket: true, batter_runs: 4 })),
    "wicket"
  );
});

test("anchor suppresses historical sounds, live events fire once, replay never bursts", () => {
  let tracker = audio.createSoundTracker();
  tracker = audio.anchorSoundTracker(tracker, makeMatch({ last_seq: 100 }), 100);

  // Historical seq 100 or replay seq 101 must NOT play.
  const hist = audio.evaluateBallForSound(tracker, makeBall(100, { batter_runs: 6 }), true);
  assert.equal(hist.sound, null);
  const replay = audio.evaluateBallForSound(hist.tracker, makeBall(101, { batter_runs: 4 }), false);
  assert.equal(replay.sound, null);
  assert.equal(replay.tracker.baselineSeq, 101);

  // New live six triggers ONCE.
  const live6 = audio.evaluateBallForSound(replay.tracker, makeBall(102, { batter_runs: 6 }), true);
  assert.equal(live6.sound, "six");

  // Duplicate seq 102 is suppressed.
  const dup6 = audio.evaluateBallForSound(live6.tracker, makeBall(102, { batter_runs: 6 }), true);
  assert.equal(dup6.sound, null);
});

test("status transitions fire once on live innings break / completion and never on hydration", () => {
  let tracker = audio.createSoundTracker();
  tracker = audio.anchorSoundTracker(tracker, makeMatch({ status: "live", cycle_number: 2 }), 100);

  const brk = audio.evaluateStatusForSound(
    tracker,
    makeMatch({ status: "innings_break", cycle_number: 2 }),
    true
  );
  assert.equal(brk.sound, "innings_complete");

  // Duplicate status event suppressed.
  const dupBrk = audio.evaluateStatusForSound(
    brk.tracker,
    makeMatch({ status: "innings_break", cycle_number: 2 }),
    true
  );
  assert.equal(dupBrk.sound, null);

  // Live completion triggers match_won once.
  const win = audio.evaluateStatusForSound(
    dupBrk.tracker,
    makeMatch({ status: "completed", cycle_number: 2 }),
    true
  );
  assert.equal(win.sound, "match_won");

  // Non-live recovery status never triggers.
  const rec = audio.evaluateStatusForSound(
    tracker,
    makeMatch({ status: "completed", cycle_number: 3 }),
    false
  );
  assert.equal(rec.sound, null);
});

console.log(`\nALL ${passed} MOBILE SOUND DEDUP TESTS PASSED`);
