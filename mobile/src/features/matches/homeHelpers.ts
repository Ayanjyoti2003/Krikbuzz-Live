// Pure, platform-independent helpers for the mobile homepage match discovery UI.
// Contains zero React, React Native, or network dependencies for direct unit testing.

import type { MatchResponse } from "@krikbuzz/shared/types/match";

export type MatchFilter = "all" | "live" | "upcoming" | "results";

export interface MatchFilterOption {
  key: MatchFilter;
  label: string;
}

export const MATCH_FILTERS: readonly MatchFilterOption[] = [
  { key: "all", label: "All" },
  { key: "live", label: "Live" },
  { key: "upcoming", label: "Upcoming" },
  { key: "results", label: "Results" },
];

export interface GroupedMatches {
  live: MatchResponse[];
  upcoming: MatchResponse[];
  completed: MatchResponse[];
}

export interface MatchSituationSummary {
  primaryText: string;
  secondaryText: string | null;
  tone: "live" | "chase" | "result" | "neutral";
}

export function shouldShowFilterBar(totalMatchCount: number): boolean {
  return totalMatchCount > 1;
}

export function filterMatches(
  matches: MatchResponse[],
  filter: MatchFilter
): MatchResponse[] {
  switch (filter) {
    case "live":
      return matches.filter(
        (m) => m.status === "live" || m.status === "innings_break"
      );
    case "upcoming":
      return matches.filter((m) => m.status === "scheduled");
    case "results":
      return matches.filter((m) => m.status === "completed");
    case "all":
    default:
      return matches;
  }
}

export function pickFeaturedMatch(
  matches: MatchResponse[],
  preferredId: string
): MatchResponse | null {
  if (matches.length === 0) return null;

  const live = matches.filter((m) => m.status === "live");
  const breaks = matches.filter((m) => m.status === "innings_break");
  const upcoming = matches.filter((m) => m.status === "scheduled");

  return (
    live.find((m) => m.id === preferredId) ??
    live[0] ??
    breaks.find((m) => m.id === preferredId) ??
    breaks[0] ??
    matches.find((m) => m.id === preferredId) ??
    upcoming[0] ??
    matches[0]
  );
}

export function groupMatchesByStatus(
  matches: MatchResponse[],
  excludeId?: string | null
): GroupedMatches {
  const live: MatchResponse[] = [];
  const upcoming: MatchResponse[] = [];
  const completed: MatchResponse[] = [];

  for (const match of matches) {
    if (excludeId && match.id === excludeId) continue;
    if (match.status === "live" || match.status === "innings_break") {
      live.push(match);
    } else if (match.status === "scheduled") {
      upcoming.push(match);
    } else {
      completed.push(match);
    }
  }

  return { live, upcoming, completed };
}

export function getMatchCreaseText(match: MatchResponse): string | null {
  if (match.status !== "live") return null;
  const striker = match.striker?.trim() || null;
  const nonStriker = match.non_striker?.trim() || null;

  if (striker && nonStriker) {
    return `${striker}* · ${nonStriker}`;
  }
  if (striker) {
    return `${striker}*`;
  }
  if (nonStriker) {
    return nonStriker;
  }
  return null;
}

export function buildMatchSituationSummary(
  match: MatchResponse
): MatchSituationSummary {
  if (match.status === "completed") {
    return {
      primaryText: match.result || "Match completed",
      secondaryText: null,
      tone: "result",
    };
  }

  if (match.status === "scheduled") {
    return {
      primaryText: `${match.total_overs}-over match · Yet to start`,
      secondaryText: null,
      tone: "neutral",
    };
  }

  if (match.status === "innings_break") {
    const targetText =
      match.target !== null ? `Target ${match.target}` : "2nd innings next";
    return {
      primaryText: `Innings break · ${targetText}`,
      secondaryText:
        match.first_innings_runs !== null &&
        match.first_innings_wickets !== null
          ? `1st inn: ${match.first_innings_runs}/${match.first_innings_wickets}${
              match.first_innings_overs
                ? ` (${match.first_innings_overs} ov)`
                : ""
            }`
          : null,
      tone: "neutral",
    };
  }

  // Live chase (2nd innings with authoritative target)
  if (match.innings === 2 && match.target !== null) {
    const runsNeeded = Math.max(0, match.target - match.runs);
    const hasValidBalls =
      Number.isFinite(match.total_overs) &&
      match.total_overs > 0 &&
      Number.isInteger(match.legal_balls) &&
      match.legal_balls >= 0;

    const primaryText = hasValidBalls
      ? `Need ${runsNeeded} from ${Math.max(
          0,
          match.total_overs * 6 - match.legal_balls
        )} ball${
          Math.max(0, match.total_overs * 6 - match.legal_balls) === 1 ? "" : "s"
        }`
      : `Target ${match.target} · Need ${runsNeeded}`;

    const rateParts = [`RR ${match.run_rate.toFixed(2)}`];
    if (match.required_run_rate !== null) {
      rateParts.push(`RRR ${match.required_run_rate.toFixed(2)}`);
    }

    return {
      primaryText,
      secondaryText: rateParts.join(" · "),
      tone: "chase",
    };
  }

  // Live 1st innings
  return {
    primaryText:
      match.legal_balls > 0
        ? `1st innings in progress`
        : "1st innings about to begin",
    secondaryText:
      match.legal_balls > 0 ? `RR ${match.run_rate.toFixed(2)}` : null,
    tone: "live",
  };
}

export function formatUpdatedAgo(
  lastUpdatedAt: Date | number | null,
  nowMs: number = Date.now()
): string | null {
  if (lastUpdatedAt === null) return null;
  const ts =
    typeof lastUpdatedAt === "number"
      ? lastUpdatedAt
      : lastUpdatedAt.getTime();
  if (!Number.isFinite(ts)) return null;

  const elapsedSeconds = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (elapsedSeconds < 5) return "Updated just now";
  if (elapsedSeconds < 60) return `Updated ${elapsedSeconds}s ago`;
  const mins = Math.floor(elapsedSeconds / 60);
  if (mins < 60) return `Updated ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return `Updated ${hours}h ago`;
}
