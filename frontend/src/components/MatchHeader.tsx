import { ConnectionBadge } from "@/components/ConnectionBadge";
import {
  formatInningsLabel,
  formatStatusLabel,
  getTeamInitials,
} from "@/lib/delivery";
import type { ConnectionState, MatchResponse } from "@/types/match";
import type { AuthUser } from "@/types/predictions";

interface MatchHeaderProps {
  match: MatchResponse;
  connectionState: ConnectionState;
  reconnectAttempt: number;
  onReconnect: () => void;
  user: AuthUser | null;
  isAuthHydrated?: boolean;
  onSignInClick: () => void;
  onSignOut: () => void;
}

export function MatchHeader({
  match,
  connectionState,
  reconnectAttempt,
  onReconnect,
  user,
  isAuthHydrated = true,
  onSignInClick,
  onSignOut,
}: MatchHeaderProps) {
  const isLive = match.status === "live";
  const teamAInitials = getTeamInitials(match.team_a);
  const teamBInitials = getTeamInitials(match.team_b);
  const teamABatting = match.batting_team === match.team_a;
  const teamBBatting = match.batting_team === match.team_b;

  return (
    <header className="border-b border-[#263041] bg-[#11161f]/95 backdrop-blur-sm">
      <div className="mx-auto max-w-6xl px-4 py-3.5 sm:px-6">
        {/* Top brand & status bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#263041]/70">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-xs font-extrabold tracking-tight text-white shadow-sm shadow-blue-950/60">
              KB
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight text-white">
                  Krikbuzz Live
                </span>
                <span className="hidden rounded border border-[#263041] bg-[#1b2330] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[#8b98a9] sm:inline">
                  {match.total_overs}-over match
                </span>
              </div>
              <p className="truncate text-[11px] text-[#8b98a9]">
                Match Centre · ID <span className="font-mono text-[#c5d1e0]">{match.id}</span>
                <span className="mx-1.5">·</span>
                Cycle {match.cycle_number}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isLive ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-live-pulse" />
                Live
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full border border-[#2f3c50] bg-[#1b2330] px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#c5d1e0]">
                {formatStatusLabel(match.status)}
              </span>
            )}
            <ConnectionBadge
              state={connectionState}
              reconnectAttempt={reconnectAttempt}
              onReconnect={onReconnect}
            />
            {!isAuthHydrated ? (
              <span
                aria-hidden="true"
                className="h-6 w-16 animate-pulse rounded-full border border-[#263041] bg-[#1b2330]"
              />
            ) : user ? (
              <div className="flex items-center gap-1.5 rounded-full border border-[#2f3c50] bg-[#1b2330] pl-2.5 pr-1 py-0.5 text-xs">
                <span className="max-w-[96px] truncate font-medium text-[#e6edf3]">
                  {user.name}
                </span>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="rounded-full bg-[#243043] px-2 py-0.5 text-[10px] font-semibold text-[#9aa7b8] transition hover:bg-[#31415a] hover:text-white cursor-pointer"
                >
                  Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onSignInClick}
                className="rounded-full border border-blue-500/40 bg-blue-500/15 px-3 py-1 text-xs font-semibold text-blue-200 transition hover:bg-blue-500/25 cursor-pointer"
              >
                Sign In
              </button>
            )}
          </div>
        </div>

        {/* Teams matchup row */}
        <div className="mt-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <div
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${
                  teamABatting
                    ? "border-blue-500/60 bg-blue-500/20 text-blue-200"
                    : "border-[#2f3c50] bg-[#1b2330] text-[#b4c0cf]"
                }`}
                aria-hidden="true"
              >
                {teamAInitials}
              </div>
              <span
                className={`truncate text-sm font-semibold sm:text-base ${
                  teamABatting ? "text-white" : "text-[#9aa7b8]"
                }`}
              >
                {match.team_a}
              </span>
              {teamABatting && isLive && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-400" title="Currently batting" />
              )}
            </div>

            <span className="text-xs font-semibold uppercase tracking-widest text-[#5d6b7f]">
              vs
            </span>

            <div className="flex items-center gap-2 min-w-0">
              <div
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${
                  teamBBatting
                    ? "border-blue-500/60 bg-blue-500/20 text-blue-200"
                    : "border-[#2f3c50] bg-[#1b2330] text-[#b4c0cf]"
                }`}
                aria-hidden="true"
              >
                {teamBInitials}
              </div>
              <span
                className={`truncate text-sm font-semibold sm:text-base ${
                  teamBBatting ? "text-white" : "text-[#9aa7b8]"
                }`}
              >
                {match.team_b}
              </span>
              {teamBBatting && isLive && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-400" title="Currently batting" />
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-[#9aa7b8]">
            <span className="rounded-md border border-blue-500/25 bg-blue-500/10 px-2 py-1 font-medium text-blue-300">
              {formatInningsLabel(match.innings)}
            </span>
            <span className="text-[#69778b]">·</span>
            <span>{formatStatusLabel(match.status)}</span>
          </div>
        </div>
      </div>
    </header>
  );
}
