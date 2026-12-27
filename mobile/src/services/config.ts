import { buildMatchWsUrl as buildSharedWsUrl } from "@krikbuzz/shared/api/client";

/**
 * Mobile environment configuration.
 * - Android Emulator: http://10.0.2.2:8000 / ws://10.0.2.2:8000 (never localhost)
 * - Physical Device:  http://<YOUR_LAN_IP>:8000 / ws://<YOUR_LAN_IP>:8000
 * - Production:       https://<api-domain> / wss://<api-domain>
 */
export const API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_BASE_URL ?? "http://10.0.2.2:8000"
).replace(/\/+$/, "");

export const WS_BASE_URL = (
  process.env.EXPO_PUBLIC_WS_BASE_URL ?? "ws://10.0.2.2:8000"
).replace(/\/+$/, "");

export const DEMO_MATCH_ID = process.env.EXPO_PUBLIC_DEMO_MATCH_ID ?? "demo";

export function buildMatchWsUrl(
  matchId: string,
  since: number,
  token?: string | null
): string {
  return buildSharedWsUrl(WS_BASE_URL, matchId, since, token);
}
