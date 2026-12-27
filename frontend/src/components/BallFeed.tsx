"use client";

import { useMemo, useState } from "react";

import { BallFeedItem } from "@/components/BallFeedItem";
import type { BallResponse } from "@/types/match";

type InningsFilter = "all" | 1 | 2;

interface BallFeedProps {
  ballsAsc: BallResponse[];
  lastLiveSeq: number | null;
}

export function BallFeed({ ballsAsc, lastLiveSeq }: BallFeedProps) {
  const [inningsFilter, setInningsFilter] = useState<InningsFilter>("all");

  const hasBothInnings = useMemo(() => {
    const seen = new Set<number>();
    for (const b of ballsAsc) {
      seen.add(b.innings);
      if (seen.size > 1) return true;
    }
    return false;
  }, [ballsAsc]);

  const displayedBalls = useMemo(() => {
    const filtered =
      inningsFilter === "all"
        ? ballsAsc
        : ballsAsc.filter((b) => b.innings === inningsFilter);
    return [...filtered].reverse();
  }, [ballsAsc, inningsFilter]);

  return (
    <section
      aria-label="Ball-by-ball commentary"
      className="rounded-2xl border border-[#263041] bg-[#151b23] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#263041]/80 pb-3.5">
        <div>
          <h2 className="text-sm font-semibold text-white sm:text-base">
            Ball-by-Ball Feed
          </h2>
          <p className="text-[11px] text-[#7c8a9d]">
            Newest delivery first · {displayedBalls.length}{" "}
            {displayedBalls.length === 1 ? "delivery" : "deliveries"} in current cycle
          </p>
        </div>

        {hasBothInnings && (
          <div
            className="inline-flex rounded-lg border border-[#263041] bg-[#11161f] p-0.5 text-xs"
            role="tablist"
            aria-label="Filter deliveries by innings"
          >
            {(["all", 1, 2] as const).map((tab) => {
              const active = inningsFilter === tab;
              return (
                <button
                  key={String(tab)}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setInningsFilter(tab)}
                  className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                    active
                      ? "bg-blue-600 text-white"
                      : "text-[#8b98a9] hover:text-white"
                  }`}
                >
                  {tab === "all" ? "All" : `Inn ${tab}`}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {displayedBalls.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-sm font-medium text-[#c5d1e0]">
            No deliveries bowled yet
          </p>
          <p className="mt-1 text-xs text-[#7c8a9d]">
            Ball-by-ball updates and commentary will stream in automatically.
          </p>
        </div>
      ) : (
        <div className="mt-3.5 flex flex-col gap-2.5">
          {displayedBalls.map((ball) => (
            <BallFeedItem
              key={ball.id}
              ball={ball}
              isLatestLive={lastLiveSeq !== null && ball.seq === lastLiveSeq}
            />
          ))}
        </div>
      )}
    </section>
  );
}
