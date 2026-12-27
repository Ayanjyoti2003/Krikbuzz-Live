export function MatchLoadingSkeleton() {
  return (
    <div className="min-h-screen bg-[#0d1117]">
      <div className="border-b border-[#263041] bg-[#11161f] px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-6xl animate-pulse space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="h-8 w-8 rounded-lg bg-[#222c3c]" />
              <div className="h-4 w-32 rounded bg-[#222c3c]" />
            </div>
            <div className="h-6 w-24 rounded-full bg-[#222c3c]" />
          </div>
          <div className="h-6 w-64 rounded bg-[#222c3c]" />
        </div>
      </div>

      <main className="mx-auto max-w-6xl space-y-4 px-4 py-6 sm:px-6">
        <div className="h-44 animate-pulse rounded-2xl border border-[#263041] bg-[#151b23]" />
        <div className="h-28 animate-pulse rounded-2xl border border-[#263041] bg-[#151b23]" />
        <div className="space-y-2.5 rounded-2xl border border-[#263041] bg-[#151b23] p-5">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl bg-[#1b2330]" />
          ))}
        </div>
      </main>
    </div>
  );
}

export function MatchErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0d1117] px-4">
      <div className="w-full max-w-md rounded-2xl border border-red-500/30 bg-[#151b23] p-6 text-center shadow-xl">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-red-500/40 bg-red-500/15 text-lg font-bold text-red-300">
          !
        </div>
        <h1 className="mt-4 text-lg font-semibold text-white">
          Could not load live match
        </h1>
        <p className="mt-2 text-sm text-[#9aa7b8]">{message}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-5 inline-flex items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-500 cursor-pointer"
        >
          Retry Connection
        </button>
      </div>
    </div>
  );
}
