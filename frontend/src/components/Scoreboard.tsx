import { formatInningsLabel, getTeamInitials } from "@/lib/delivery";
import type { BallResponse, MatchResponse } from "@/types/match";

interface ScoreboardProps {
  match: MatchResponse;
  latestBall: BallResponse | null;
  lastLiveSeq: number | null;
}

export function Scoreboard({ match, latestBall, lastLiveSeq }: ScoreboardProps) {
  const scoreKey = `${match.cycle_number}-${match.innings}-${match.runs}-${match.wickets}-${match.overs}`;
  const isAnimatingLive = lastLiveSeq !== null && lastLiveSeq === match.last_seq;
  const maxBalls = match.total_overs * 6;
  const progressPct = Math.min(100, maxBalls > 0 ? (match.legal_balls / maxBalls) * 100 : 0);

  return (
    <section
      aria-label="Live Scoreboard"
      className="relative overflow-hidden rounded-2xl border border-[#263041] bg-[#151b23] shadow-lg shadow-black/25"
    >
      {/* Subtle broadcast accent glow */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-blue-600 via-sky-400 to-emerald-500"
        aria-hidden="true"
      />

      <div className="p-4 sm:p-6">
        {/* Main score row */}
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-[#8b98a9]">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500/20 text-[10px] font-bold text-blue-300 border border-blue-500/40">
                {getTeamInitials(match.batting_team)}
              </span>
              <span className="truncate text-[#d5deea]">{match.batting_team}</span>
              <span className="text-[#556377]">·</span>
              <span className="shrink-0 text-blue-300">Batting</span>
            </div>

            <div className="mt-2.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <div
                key={scoreKey}
                className={`font-mono text-4xl font-extrabold tracking-tight text-white tabular-nums sm:text-5xl lg:text-6xl ${
                  isAnimatingLive ? "animate-score-pop" : ""
                }`}
              >
                {match.runs}
                <span className="text-[#5d6b7f]">/</span>
                {match.wickets}
              </div>
              <div className="font-mono text-lg font-medium text-[#9aa7b8] tabular-nums sm:text-xl">
                ({match.overs}{" "}
                <span className="text-sm text-[#6d7b8f]">/ {match.total_overs} ov</span>)
              </div>
            </div>

            {/* Matchup context */}
            <p className="mt-2 text-xs text-[#8b98a9] sm:text-sm">
              {formatInningsLabel(match.innings)} · Bowling:{" "}
              <span className="font-medium text-[#c5d1e0]">{match.bowling_team}</span>
              {latestBall &&
                latestBall.cycle_number === match.cycle_number &&
                latestBall.innings === match.innings && (
                  <>
                    <span className="mx-2 text-[#4c596b]">|</span>
                    <span>
                      Last: <span className="font-medium text-[#e6edf3]">{latestBall.batter}</span>{" "}
                      vs <span className="font-medium text-[#e6edf3]">{latestBall.bowler}</span>
                    </span>
                  </>
                )}
            </p>
          </div>

          {/* Metrics grid */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:flex lg:items-stretch lg:gap-3">
            <MetricCard label="Run Rate" value={match.run_rate.toFixed(2)} />
            <MetricCard
              label="Legal Balls"
              value={`${match.legal_balls}`}
              sub={`of ${maxBalls}`}
            />
            {match.target !== null ? (
              <>
                <MetricCard
                  label="Target"
                  value={String(match.target)}
                  highlight="blue"
                />
                <MetricCard
                  label="Req. RR"
                  value={
                    match.required_run_rate !== null
                      ? match.required_run_rate.toFixed(2)
                      : "—"
                  }
                  highlight={
                    match.required_run_rate !== null &&
                    match.required_run_rate > match.run_rate
                      ? "amber"
                      : "emerald"
                  }
                />
              </>
            ) : (
              <MetricCard
                label="Innings 1"
                value={match.innings === 1 ? "In Play" : "—"}
                sub={`${match.total_overs} overs`}
              />
            )}
          </div>
        </div>

        {/* Innings progress bar */}
        <div className="mt-5">
          <div className="flex items-center justify-between text-[11px] text-[#7c8a9d] mb-1.5">
            <span>Innings progress</span>
            <span className="font-mono tabular-nums">
              {match.overs} / {match.total_overs}.0 overs
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#222c3c]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-sky-400 transition-all duration-500 ease-out"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {/* First innings summary or match result banner */}
        {(match.first_innings_runs !== null || match.result) && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#263041] bg-[#1b2330]/80 px-3.5 py-2.5 text-xs sm:text-sm">
            {match.first_innings_runs !== null && (
              <span className="text-[#9aa7b8]">
                1st Innings ({match.innings === 2 ? match.bowling_team : match.batting_team}):{" "}
                <span className="font-mono font-semibold text-white tabular-nums">
                  {match.first_innings_runs}/{match.first_innings_wickets ?? 0}
                </span>
                {match.first_innings_overs && (
                  <span className="font-mono text-[#7c8a9d]">
                    {" "}
                    ({match.first_innings_overs} ov)
                  </span>
                )}
              </span>
            )}
            {match.result && (
              <span className="font-semibold text-emerald-300">{match.result}</span>
            )}
            {match.status === "innings_break" && !match.result && (
              <span className="font-semibold text-amber-300">
                Innings Break — Target {match.target}
              </span>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function MetricCard({
  label,
  value,
  sub,
  highlight,
}: {
  label: string;
  value: string;
  sub?: string;
  highlight?: "blue" | "emerald" | "amber";
}) {
  const valueColor =
    highlight === "blue"
      ? "text-blue-300"
      : highlight === "emerald"
        ? "text-emerald-300"
        : highlight === "amber"
          ? "text-amber-300"
          : "text-white";

  return (
    <div className="min-w-[96px] rounded-xl border border-[#263041] bg-[#1b2330] px-3 py-2.5">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-[#7c8a9d]">
        {label}
      </div>
      <div className={`mt-1 font-mono text-lg font-bold tabular-nums leading-tight sm:text-xl ${valueColor}`}>
        {value}
      </div>
      {sub && <div className="mt-0.5 text-[10px] text-[#6d7b8f]">{sub}</div>}
    </div>
  );
}
