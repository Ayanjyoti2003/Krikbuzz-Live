import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const frontendRoot = path.resolve(import.meta.dirname, "..");

const sharedRoot = path.resolve(frontendRoot, "..", "packages", "shared", "src");

function resolveTsFile(baseDir, specifier) {
  let target;
  if (specifier.startsWith("@krikbuzz/shared/")) {
    target = path.join(sharedRoot, specifier.slice("@krikbuzz/shared/".length));
  } else if (specifier === "@krikbuzz/shared") {
    target = path.join(sharedRoot, "index.ts");
  } else if (specifier.startsWith("@/")) {
    target = path.join(frontendRoot, "src", specifier.slice(2));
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
    : path.join(frontendRoot, fileOrRelPath);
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
    if (resolved) {
      return loadTsModule(resolved);
    }
    return require(specifier);
  };

  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", out);
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

const chat = loadTsModule("src/lib/chat.ts");
const ask = loadTsModule("src/lib/ask.ts");
const delivery = loadTsModule("src/lib/delivery.ts");
const matchState = loadTsModule("src/lib/matchState.ts");
const predictions = loadTsModule("src/lib/predictions.ts");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// --- Chat Tests ---
test("chat validation enforces empty and 500-char limits", () => {
  assert.ok(chat.validateChatMessage(""));
  assert.ok(chat.validateChatMessage("    "));
  assert.ok(chat.validateChatMessage("x".repeat(501)));
  assert.equal(chat.validateChatMessage("Great over!"), null);
  assert.equal(chat.validateChatMessage("x".repeat(500)), null);
});

test("chat mergeChatMessage deduplicates REST/WS delivery and orders chronologically", () => {
  const m1 = {
    id: "m1",
    match_id: "demo",
    user_id: "u1",
    user_name: "Alice",
    message: "First",
    created_at: "2026-12-26T16:00:01Z",
  };
  const m2 = {
    id: "m2",
    match_id: "demo",
    user_id: "u2",
    user_name: "Bob",
    message: "Second",
    created_at: "2026-12-26T16:00:02Z",
  };
  let list = chat.mergeChatMessage([], m2);
  list = chat.mergeChatMessage(list, m1);
  // Re-deliver same message from WS after REST
  const deduped = chat.mergeChatMessage(list, { ...m1 });
  assert.equal(deduped, list);
  assert.deepEqual(deduped.map((m) => m.id), ["m1", "m2"]);
});

test("chat mergeChatHistory handles reconnect refresh without duplicates", () => {
  const existing = [
    { id: "m1", match_id: "demo", user_id: "u1", user_name: "A", message: "1", created_at: "2026-12-26T16:00:01Z" },
    { id: "m3", match_id: "demo", user_id: "u1", user_name: "A", message: "3", created_at: "2026-12-26T16:00:03Z" },
  ];
  const history = [
    { id: "m1", match_id: "demo", user_id: "u1", user_name: "A", message: "1", created_at: "2026-12-26T16:00:01Z" },
    { id: "m2", match_id: "demo", user_id: "u2", user_name: "B", message: "2", created_at: "2026-12-26T16:00:02Z" },
  ];
  const merged = chat.mergeChatHistory(existing, history);
  assert.deepEqual(merged.map((m) => m.id), ["m1", "m2", "m3"]);
});

test("chat error classification handles 401, 422, 429, and 503 safely", () => {
  assert.equal(chat.classifyChatSendError(401, "Unauthorized").kind, "auth");

  const modErr = chat.classifyChatSendError(
    422,
    "Message blocked by moderation: internal category list leaked"
  );
  assert.equal(modErr.kind, "moderation");
  assert.ok(!modErr.message.includes("internal category"));

  const valErr = chat.classifyChatSendError(422, "Message cannot be empty");
  assert.equal(valErr.kind, "error");

  const rlErr = chat.classifyChatSendError(429, "Too many requests");
  assert.equal(rlErr.kind, "rate_limit");
  assert.ok(rlErr.message.includes("5"));
  assert.ok(rlErr.message.includes("10"));

  const unavail = chat.classifyChatSendError(503, "Groq API key error");
  assert.equal(unavail.kind, "unavailable");
  assert.ok(!unavail.message.toLowerCase().includes("groq"));
});

// --- Ask the Match Tests ---
test("ask validation rejects empty, 1-char, and oversized questions", () => {
  assert.ok(ask.validateAskQuestion(""));
  assert.ok(ask.validateAskQuestion(" "));
  assert.ok(ask.validateAskQuestion("?"));
  assert.ok(ask.validateAskQuestion("q".repeat(501)));
  assert.equal(ask.validateAskQuestion("Who is top scorer?"), null);
  assert.ok(ask.SUGGESTED_ASK_QUESTIONS.length >= 6);
});

test("ask lifecycle preserves multiple session questions and handles errors", () => {
  let entries = [ask.createPendingAskEntry("a1", "What is the current score?", "2026-12-26T16:00:00Z")];
  assert.equal(entries[0].status, "pending");

  entries = ask.resolveAskEntry(entries, "a1", "Team A are 45/1 in 5.2 overs.");
  assert.equal(entries[0].status, "answered");
  assert.equal(entries[0].answer, "Team A are 45/1 in 5.2 overs.");

  entries = [...entries, ask.createPendingAskEntry("a2", "What is the stadium weather?", "2026-12-26T16:00:05Z")];
  entries = ask.failAskEntry(entries, "a2", "Service error");
  assert.equal(entries.length, 2);
  assert.equal(entries[0].status, "answered");
  assert.equal(entries[1].status, "error");
  assert.equal(entries[1].error, "Service error");
});

// --- Regression Tests (Phases 4.1 & 4.2) ---
test("regression: commentary attachment, cycle isolation, and delivery visuals", () => {
  const baseBall = {
    id: "b1", match_id: "demo", seq: 1, cycle_number: 2, innings: 1,
    over_number: 0, delivery_number: 1, over_display: "0.1",
    batter: "A", bowler: "B", batter_runs: 4, extras: 0, extra_type: null,
    total_runs: 4, is_wicket: false, dismissal_type: null, is_legal_delivery: true,
    commentary: null, commentary_source: null, ai_commentary: null, created_at: "2026-12-26T16:00:00Z",
  };
  assert.equal(delivery.getDeliveryVisual(baseBall).tone, "four");
  const patched = matchState.attachCommentary(baseBall, {
    type: "commentary", match_id: "demo", ball_id: "b1", seq: 1, innings: 1,
    over_display: "0.1", commentary: "Four through covers!", source: "groq", model: "openai/gpt-oss-20b", created_at: "2026-12-26T16:00:01Z",
  });
  assert.equal(patched.ai_commentary, "Four through covers!");
  assert.equal(patched.commentary_source, "groq");

  const map = new Map([
    [1, { ...baseBall, seq: 1, cycle_number: 1 }],
    [2, { ...baseBall, seq: 2, cycle_number: 2 }],
  ]);
  assert.deepEqual(matchState.getCycleBallsAsc(map, 2).map((b) => b.seq), [2]);
});

test("regression: prediction candidate respects wide-started over and locking event", () => {
  const match = { id: "demo", status: "live", total_overs: 20, innings: 1, legal_balls: 0, wickets: 0, cycle_number: 1 };
  const wide = { id: "w1", match_id: "demo", seq: 1, cycle_number: 1, innings: 1, over_number: 0, delivery_number: 1, extra_type: "wide", is_legal_delivery: false };
  assert.deepEqual(predictions.derivePredictionCandidate(match, [wide]), {
    innings: 1, over: 1, lockedActiveOver: 0,
  });
  const preds = [{ id: "p1", match_id: "demo", cycle_number: 1, innings: 1, over: 0, status: "pending", locked_at: null }];
  const locked = predictions.applyPredictionLockedEvent(preds, {
    type: "prediction_locked", match_id: "demo", cycle_number: 1, innings: 1, over: 0, locked_count: 1, locked_at: "2026-12-26T16:00:00Z",
  });
  assert.equal(locked[0].status, "locked");
});

const auth = loadTsModule("src/lib/auth.ts");

test("auth JWT expiry detection handles future, expired, and malformed tokens", () => {
  const b64 = (obj) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const validTok = `h.${b64({ sub: "u1", exp: nowSec + 3600 })}.s`;
  const expiredTok = `h.${b64({ sub: "u1", exp: nowSec - 10 })}.s`;
  const nearExpTok = `h.${b64({ sub: "u1", exp: nowSec + 10 })}.s`;

  assert.equal(auth.isJwtExpired(validTok), false);
  assert.equal(auth.isJwtExpired(expiredTok), true);
  assert.equal(auth.isJwtExpired(nearExpTok), true); // inside 30s skew window
  assert.equal(auth.isJwtExpired("not-a-jwt"), false);
  assert.equal(auth.parseJwtExpiryMs("bad"), null);
});

console.log(`\nALL ${passed} PHASE 4.3 & REGRESSION LOGIC TESTS PASSED`);
