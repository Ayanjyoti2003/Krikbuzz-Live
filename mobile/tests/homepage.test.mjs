import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const mobileRoot = path.resolve(import.meta.dirname, "..");
const sharedRoot = path.resolve(mobileRoot, "..", "packages", "shared", "src");

function loadTsModule(relPath) {
  const fullPath = path.join(mobileRoot, relPath);
  const src = fs.readFileSync(fullPath, "utf8");
  const out = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  const customRequire = (specifier) => {
    if (specifier.startsWith("@krikbuzz/shared/")) {
      const target = path.join(sharedRoot, specifier.slice("@krikbuzz/shared/".length) + ".ts");
      return loadTsModule(path.relative(mobileRoot, target));
    }
    return require(specifier);
  };

  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", out);
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

const helpers = loadTsModule("src/features/matches/homeHelpers.ts");

function makeMatch(overrides = {}) {
  return {
    id: "m1",
    status: "live",
    team_a: "Mumbai Mavericks",
    team_b: "Bengaluru Strikers",
    total_overs: 20,
    batting_team: "Bengaluru Strikers",
    bowling_team: "Mumbai Mavericks",
    innings: 2,
    runs: 28,
    wickets: 1,
    legal_balls: 24,
    overs: "4.0",
    run_rate: 7.0,
    target: 212,
    required_run_rate: 11.5,
    first_innings_runs: 211,
    first_innings_wickets: 1,
    first_innings_legal_balls: 120,
    first_innings_overs: "20.0",
    result: null,
    striker: "V. Kohli",
    non_striker: "R. Patidar",
    last_seq: 100,
    cycle_number: 1,
    created_at: "2026-12-27T10:00:00Z",
    updated_at: "2026-12-27T10:10:00Z",
    ...overrides,
  };
}

// 1. Filter bar visibility
assert.equal(helpers.shouldShowFilterBar(0), false);
assert.equal(helpers.shouldShowFilterBar(1), false);
assert.equal(helpers.shouldShowFilterBar(2), true);

// 2. Filtering and grouping
const liveDemo = makeMatch({ id: "demo", status: "live" });
const innBreak = makeMatch({ id: "m-break", status: "innings_break", innings: 1 });
const upcoming = makeMatch({ id: "m-up", status: "scheduled", innings: 1, runs: 0, wickets: 0, legal_balls: 0, overs: "0.0", target: null, first_innings_runs: null, first_innings_wickets: null, first_innings_overs: null });
const completed = makeMatch({ id: "m-done", status: "completed", result: "Mumbai Mavericks won by 10 runs" });
const all = [completed, upcoming, innBreak, liveDemo];

assert.equal(helpers.filterMatches(all, "all").length, 4);
assert.deepEqual(
  helpers.filterMatches(all, "live").map((m) => m.id),
  ["m-break", "demo"]
);
assert.deepEqual(
  helpers.filterMatches(all, "upcoming").map((m) => m.id),
  ["m-up"]
);
assert.deepEqual(
  helpers.filterMatches(all, "results").map((m) => m.id),
  ["m-done"]
);

const featured = helpers.pickFeaturedMatch(all, "demo");
assert.equal(featured.id, "demo");
assert.equal(helpers.pickFeaturedMatch([], "demo"), null);
assert.equal(
  helpers.pickFeaturedMatch([completed, upcoming], "demo").id,
  "m-up"
);

const grouped = helpers.groupMatchesByStatus(all, featured.id);
assert.deepEqual(grouped.live.map((m) => m.id), ["m-break"]);
assert.deepEqual(grouped.upcoming.map((m) => m.id), ["m-up"]);
assert.deepEqual(grouped.completed.map((m) => m.id), ["m-done"]);

// 3. Authoritative crease line (no fabrication)
assert.equal(helpers.getMatchCreaseText(liveDemo), "V. Kohli* · R. Patidar");
assert.equal(
  helpers.getMatchCreaseText(makeMatch({ striker: null, non_striker: null })),
  null
);
assert.equal(
  helpers.getMatchCreaseText(makeMatch({ striker: "R. Sharma", non_striker: null })),
  "R. Sharma*"
);
assert.equal(helpers.getMatchCreaseText(completed), null);
assert.equal(helpers.getMatchCreaseText(upcoming), null);

// 4. Match situation summaries across all statuses
const chaseSum = helpers.buildMatchSituationSummary(liveDemo);
assert.equal(chaseSum.tone, "chase");
assert.equal(chaseSum.primaryText, "Need 184 from 96 balls");
assert.equal(chaseSum.secondaryText, "RR 7.00 · RRR 11.50");

const breakSum = helpers.buildMatchSituationSummary(innBreak);
assert.equal(breakSum.tone, "neutral");
assert.match(breakSum.primaryText, /Innings break/);
assert.match(breakSum.primaryText, /Target 212/);
assert.match(breakSum.secondaryText, /211\/1 \(20\.0 ov\)/);

const firstInnLive = helpers.buildMatchSituationSummary(
  makeMatch({ innings: 1, target: null, legal_balls: 12, run_rate: 8.5 })
);
assert.equal(firstInnLive.tone, "live");
assert.equal(firstInnLive.secondaryText, "RR 8.50");

const upcomingSum = helpers.buildMatchSituationSummary(upcoming);
assert.equal(upcomingSum.primaryText, "20-over match · Yet to start");

const resultSum = helpers.buildMatchSituationSummary(completed);
assert.equal(resultSum.tone, "result");
assert.equal(resultSum.primaryText, "Mumbai Mavericks won by 10 runs");

// 5. Relative updated label
assert.equal(helpers.formatUpdatedAgo(null, 10_000), null);
assert.equal(helpers.formatUpdatedAgo(10_000, 12_000), "Updated just now");
assert.equal(helpers.formatUpdatedAgo(10_000, 32_000), "Updated 22s ago");
assert.equal(helpers.formatUpdatedAgo(0, 180_000), "Updated 3m ago");
assert.equal(helpers.formatUpdatedAgo(0, 7_200_000), "Updated 2h ago");

// 6. Homepage architecture & copy guards
const indexSrc = fs.readFileSync(path.join(mobileRoot, "app/index.tsx"), "utf8");
const cardSrc = fs.readFileSync(path.join(mobileRoot, "src/components/MatchCard.tsx"), "utf8");

assert.equal(indexSrc.includes("ProfileIcon"), true);
assert.equal(indexSrc.includes("getTeamInitials(user.name)"), false);
assert.equal(indexSrc.includes("⚙"), false);
assert.equal(/Sign Out|logout/i.test(indexSrc), false);
assert.equal(/new\s+WebSocket\s*\(/.test(indexSrc), false);
assert.equal(/FastAPI/i.test(indexSrc), false);
assert.equal(indexSrc.includes("FEATURED LIVE MATCH"), false);
assert.equal(indexSrc.includes("API_BASE_URL"), false);
for (const label of ['"Scorecard"', '"Predict"', '"Chat"', '"Ask"']) {
  assert.equal(indexSrc.includes(label), true, `Missing quick action ${label}`);
}
assert.equal(cardSrc.includes("const isSecondInnings = match.innings === 2;"), true);
// Phase 8.5D guards: timestamp label removed from homepage while refresh logic stays intact;
// ProfileIcon uses bundled smooth silhouette PNG rather than improvised geometric borders.
assert.equal(indexSrc.includes("formatUpdatedAgo"), false);
assert.equal(indexSrc.includes("updatedLabel"), false);
assert.equal(indexSrc.includes("refreshSilently"), true);
assert.equal(indexSrc.includes("onRefresh={refresh}"), true);
const profileIconSrc = fs.readFileSync(
  path.join(mobileRoot, "src/components/ProfileIcon.tsx"),
  "utf8"
);
assert.equal(profileIconSrc.includes("profile_silhouette.png"), true);
assert.equal(profileIconSrc.includes("tintColor"), true);

console.log("HOMEPAGE_TESTS_OK");
