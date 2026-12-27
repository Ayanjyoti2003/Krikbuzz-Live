import { buildMatchWsUrl as buildSharedWsUrl } from "@krikbuzz/shared/api/client";

export const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:8000"
).replace(/\/+$/, "");

export const WS_BASE_URL = (
  process.env.NEXT_PUBLIC_WS_BASE_URL ?? "ws://127.0.0.1:8000"
).replace(/\/+$/, "");

export const DEMO_MATCH_ID = process.env.NEXT_PUBLIC_DEMO_MATCH_ID ?? "demo";

export function buildMatchWsUrl(matchId: string, since: number): string {
  return buildSharedWsUrl(WS_BASE_URL, matchId, since);
}
