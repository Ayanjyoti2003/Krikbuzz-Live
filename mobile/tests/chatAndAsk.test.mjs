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

const chat = loadTsModule(path.join(sharedRoot, "lib/chat.ts"));
const ask = loadTsModule(path.join(sharedRoot, "lib/ask.ts"));
const sync = loadTsModule("src/features/matches/matchSync.ts");

function makeMsg(id, createdAt, overrides = {}) {
  return {
    id,
    match_id: "demo",
    user_id: "u1",
    user_name: "Alice",
    message: `Message ${id}`,
    created_at: createdAt,
    ...overrides,
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// --- Chat tests ---
test("chat validation enforces non-empty and 500-char limit", () => {
  assert.ok(chat.validateChatMessage(""));
  assert.ok(chat.validateChatMessage("   "));
  assert.ok(chat.validateChatMessage("a".repeat(501)));
  assert.equal(chat.validateChatMessage("Great bowling!"), null);
  assert.equal(chat.validateChatMessage("a".repeat(500)), null);
});

test("chat merges WS message arriving during REST hydration without losing or duplicating", () => {
  // WS delivers live message m3 while REST history [m1, m2] is in flight.
  let state = chat.mergeChatMessage([], makeMsg("m3", "2026-12-27T10:00:03Z"));
  assert.deepEqual(state.map((m) => m.id), ["m3"]);

  // REST resolves with older history [m1, m2] AND also includes m3.
  state = chat.mergeChatHistory(state, [
    makeMsg("m1", "2026-12-27T10:00:01+00:00"),
    makeMsg("m2", "2026-12-27T10:00:02.000Z"),
    makeMsg("m3", "2026-12-27T10:00:03Z"),
  ]);
  assert.deepEqual(state.map((m) => m.id), ["m1", "m2", "m3"]);

  // Re-receiving identical history returns the exact same reference (no wasted rerender).
  const unchanged = chat.mergeChatHistory(state, [
    makeMsg("m1", "2026-12-27T10:00:01+00:00"),
    makeMsg("m2", "2026-12-27T10:00:02.000Z"),
  ]);
  assert.equal(unchanged, state);
});

test("chat error classification handles 401, 422 moderation/validation, 429, 503, and timeout", () => {
  assert.equal(chat.classifyChatSendError(401, "Expired").kind, "auth");

  const modErr = chat.classifyChatSendError(
    422,
    "Message blocked by moderation: hate_speech internal detail"
  );
  assert.equal(modErr.kind, "moderation");
  assert.ok(!modErr.message.includes("hate_speech"));

  assert.equal(chat.classifyChatSendError(422, "Message cannot be empty").kind, "error");
  assert.equal(chat.classifyChatSendError(429, "Too many").kind, "rate_limit");
  assert.equal(chat.classifyChatSendError(503, "Provider down").kind, "unavailable");
  assert.equal(chat.classifyChatSendError(0, "Request timed out.").kind, "network");
});

test("chat hook never optimistically adds unmoderated message and preserves input on failure", () => {
  const hookSrc = fs.readFileSync(
    path.join(mobileRoot, "src/features/chat/useChat.ts"),
    "utf8"
  );
  const panelSrc = fs.readFileSync(
    path.join(mobileRoot, "src/features/chat/components/ChatPanel.tsx"),
    "utf8"
  );
  // Hook calls sendChatMessage and only merges saved response AFTER await resolves.
  assert.ok(hookSrc.includes("const saved = await runAuthenticatedRequest("));
  assert.ok(hookSrc.includes("pendingHistoryRefreshRef"));
  assert.ok(panelSrc.includes("if (result.ok) {\n      setDraft(\"\");"));
});

test("chat chronological merge preserves order across timezone offsets and reconnect", () => {
  const initial = [
    makeMsg("a", "2026-12-27T10:00:05.000Z"),
    makeMsg("c", "2026-12-27T10:00:10+00:00"),
  ];
  const merged = chat.mergeChatHistory(initial, [
    makeMsg("b", "2026-12-27T10:00:07.500Z"),
    makeMsg("a", "2026-12-27T10:00:05Z"),
  ]);
  assert.deepEqual(merged.map((m) => m.id), ["a", "b", "c"]);
});

// --- Ask the Match tests ---
test("ask validation rejects empty, 1-char, and oversized questions", () => {
  assert.ok(ask.validateAskQuestion(""));
  assert.ok(ask.validateAskQuestion("  "));
  assert.ok(ask.validateAskQuestion("?"));
  assert.ok(ask.validateAskQuestion("q".repeat(501)));
  assert.equal(ask.validateAskQuestion("What is the current score?"), null);
  assert.ok(ask.SUGGESTED_ASK_QUESTIONS.length >= 4);
});

test("ask error classification maps 401, 422, 429, 503, and timeout/network", () => {
  assert.equal(ask.classifyAskError(401, "").kind, "auth");
  assert.equal(ask.classifyAskError(422, "Too short").kind, "validation");
  assert.equal(ask.classifyAskError(429, "Rate limit").kind, "rate_limit");
  assert.equal(ask.classifyAskError(503, "Down").kind, "unavailable");
  assert.equal(ask.classifyAskError(0, "Request timed out.").kind, "network");
});

test("ask lifecycle preserves multiple entries, verbatim uncertainty, and retry state", () => {
  let entries = [
    ask.createPendingAskEntry("e1", "What is the weather at the stadium?", "2026-12-27T10:00:00Z"),
  ];
  assert.equal(entries[0].status, "pending");

  const refusal = "Stadium weather information is unavailable in the current match records.";
  entries = ask.resolveAskEntry(entries, "e1", refusal);
  assert.equal(entries[0].status, "answered");
  assert.equal(entries[0].answer, refusal);

  entries = [...entries, ask.createPendingAskEntry("e2", "Who is top scorer?", "2026-12-27T10:00:05Z")];
  entries = ask.failAskEntry(entries, "e2", "Request timed out.");
  assert.equal(entries[1].status, "error");

  entries = ask.retryAskEntry(entries, "e2");
  assert.equal(entries[1].status, "pending");
  assert.equal(entries[1].error, null);

  entries = ask.resolveAskEntry(entries, "e2", "R. Sharma with 42 runs.");
  assert.deepEqual(entries.map((e) => e.id), ["e1", "e2"]);
  assert.equal(entries[1].status, "answered");
});

// --- WebSocket regression tests ---
test("single match-scoped WebSocket routes chat without advancing ball contiguousSeq", () => {
  const hookSrc = fs.readFileSync(
    path.join(mobileRoot, "src/features/matches/useLiveMatch.ts"),
    "utf8"
  );
  assert.equal((hookSrc.match(/new WebSocket\(/g) ?? []).length, 1);
  assert.ok(hookSrc.includes('event.type === "ball"'));
  assert.ok(hookSrc.includes('event.type === "prediction_locked"'));
  assert.ok(hookSrc.includes('event.type === "prediction_scored"'));
  assert.ok(hookSrc.includes('event.type === "leaderboard_updated"'));
  assert.ok(hookSrc.includes('event.type === "chat"'));

  const syncState = sync.createInitialSyncState("demo");
  assert.equal(syncState.contiguousSeq, 0);
  // Ensure chat events are not mutated into matchSync state.
  const chatHookIdx = hookSrc.indexOf('event.type === "chat"');
  const chatBlockEnd = hookSrc.indexOf("},", chatHookIdx);
  const chatBlock = hookSrc.slice(chatHookIdx, chatBlockEnd);
  assert.ok(!chatBlock.includes("syncRef"));
  assert.ok(!chatBlock.includes("commitSyncState"));
});

console.log(`\nALL ${passed} MOBILE CHAT & ASK TESTS PASSED`);
