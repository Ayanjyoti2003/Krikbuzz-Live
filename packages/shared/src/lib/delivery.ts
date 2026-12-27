import type { BallResponse, MatchResponse, MatchStatus } from "../types/match";

export type DeliveryTone =
  | "dot"
  | "runs"
  | "four"
  | "six"
  | "wicket"
  | "wide"
  | "no_ball"
  | "bye";

export interface DeliveryVisual {
  label: string;
  tone: DeliveryTone;
  ariaLabel: string;
}

export function getTeamInitials(teamName: string): string {
  const parts = teamName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function formatStatusLabel(status: MatchStatus): string {
  switch (status) {
    case "live":
      return "Live";
    case "innings_break":
      return "Innings Break";
    case "completed":
      return "Completed";
    case "scheduled":
      return "Scheduled";
  }
}

export function formatInningsLabel(innings: number): string {
  return innings === 1 ? "1st Innings" : "2nd Innings";
}

export function formatExtraType(extraType: BallResponse["extra_type"]): string {
  switch (extraType) {
    case "wide":
      return "Wide";
    case "no_ball":
      return "No Ball";
    case "bye":
      return "Bye";
    case "leg_bye":
      return "Leg Bye";
    default:
      return "";
  }
}

export function formatDismissal(dismissalType: string | null): string {
  if (!dismissalType) return "Wicket";
  return dismissalType
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function getDeliveryVisual(ball: BallResponse): DeliveryVisual {
  if (ball.is_wicket) {
    const label =
      ball.extra_type === "wide"
        ? "W+Wd"
        : ball.extra_type === "no_ball"
          ? "W+Nb"
          : "W";
    return {
      label,
      tone: "wicket",
      ariaLabel: `Wicket${ball.dismissal_type ? ` (${ball.dismissal_type})` : ""}`,
    };
  }
  if (ball.extra_type === "wide") {
    return {
      label: ball.extras > 1 ? `${ball.extras}wd` : "Wd",
      tone: "wide",
      ariaLabel: `Wide, ${ball.total_runs} run${ball.total_runs === 1 ? "" : "s"}`,
    };
  }
  if (ball.extra_type === "no_ball") {
    return {
      label: ball.batter_runs > 0 ? `Nb+${ball.batter_runs}` : "Nb",
      tone: "no_ball",
      ariaLabel: `No ball, ${ball.total_runs} total run${ball.total_runs === 1 ? "" : "s"}`,
    };
  }
  if (ball.extra_type === "bye") {
    return {
      label: `${ball.extras}b`,
      tone: "bye",
      ariaLabel: `${ball.extras} bye${ball.extras === 1 ? "" : "s"}`,
    };
  }
  if (ball.extra_type === "leg_bye") {
    return {
      label: `${ball.extras}lb`,
      tone: "bye",
      ariaLabel: `${ball.extras} leg bye${ball.extras === 1 ? "" : "s"}`,
    };
  }
  if (ball.batter_runs === 6) {
    return { label: "6", tone: "six", ariaLabel: "Six runs" };
  }
  if (ball.batter_runs === 4) {
    return { label: "4", tone: "four", ariaLabel: "Four runs" };
  }
  if (ball.batter_runs === 0) {
    return { label: "•", tone: "dot", ariaLabel: "Dot ball" };
  }
  return {
    label: String(ball.batter_runs),
    tone: "runs",
    ariaLabel: `${ball.batter_runs} run${ball.batter_runs === 1 ? "" : "s"}`,
  };
}

export interface CurrentOverView {
  overNumber: number;
  deliveries: BallResponse[];
  isCompleted: boolean;
  runsInOver: number;
  wicketsInOver: number;
  legalDeliveries: number;
}

export function selectCurrentOver(
  match: MatchResponse,
  currentCycleBallsAsc: BallResponse[]
): CurrentOverView | null {
  const inningsBalls = currentCycleBallsAsc.filter(
    (b) => b.innings === match.innings
  );
  if (inningsBalls.length === 0) return null;

  const activeOverNumber = Math.floor(match.legal_balls / 6);
  let targetOver = activeOverNumber;
  let deliveries = inningsBalls.filter((b) => b.over_number === activeOverNumber);
  let isCompleted = false;

  if (deliveries.length === 0 && activeOverNumber > 0) {
    targetOver = activeOverNumber - 1;
    deliveries = inningsBalls.filter((b) => b.over_number === targetOver);
    isCompleted = true;
  } else if (deliveries.length > 0) {
    const legalCount = deliveries.filter((d) => d.is_legal_delivery).length;
    isCompleted = legalCount >= 6 || match.status !== "live";
  }

  return {
    overNumber: targetOver,
    deliveries,
    isCompleted,
    runsInOver: deliveries.reduce((acc, b) => acc + b.total_runs, 0),
    wicketsInOver: deliveries.reduce((acc, b) => acc + (b.is_wicket ? 1 : 0), 0),
    legalDeliveries: deliveries.filter((b) => b.is_legal_delivery).length,
  };
}
