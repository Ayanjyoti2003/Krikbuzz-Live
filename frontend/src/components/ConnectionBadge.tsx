import type { ConnectionState } from "@/types/match";

interface ConnectionBadgeProps {
  state: ConnectionState;
  reconnectAttempt?: number;
  onReconnect?: () => void;
}

const STATE_CONFIG: Record<
  ConnectionState,
  { label: string; dotClass: string; badgeClass: string }
> = {
  connected: {
    label: "Connected",
    dotClass: "bg-emerald-400",
    badgeClass: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  },
  connecting: {
    label: "Connecting",
    dotClass: "bg-blue-400 animate-pulse",
    badgeClass: "border-blue-500/30 bg-blue-500/10 text-blue-300",
  },
  reconnecting: {
    label: "Reconnecting",
    dotClass: "bg-amber-400 animate-pulse",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  },
  disconnected: {
    label: "Disconnected",
    dotClass: "bg-red-400",
    badgeClass: "border-red-500/30 bg-red-500/10 text-red-300",
  },
};

export function ConnectionBadge({
  state,
  reconnectAttempt = 0,
  onReconnect,
}: ConnectionBadgeProps) {
  const cfg = STATE_CONFIG[state];
  const label =
    state === "reconnecting" && reconnectAttempt > 0
      ? `Reconnecting (${reconnectAttempt})`
      : cfg.label;

  if ((state === "disconnected" || state === "reconnecting") && onReconnect) {
    return (
      <button
        type="button"
        onClick={onReconnect}
        title="Click to reconnect immediately"
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition hover:brightness-110 cursor-pointer ${cfg.badgeClass}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${cfg.dotClass}`} />
        <span>{label}</span>
      </button>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${cfg.badgeClass}`}
      aria-live="polite"
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dotClass}`} />
      <span>{label}</span>
    </span>
  );
}
