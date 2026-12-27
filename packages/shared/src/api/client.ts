// Parameterized, platform-independent REST API client factory.

import type {
  AskResponse,
  ChatListResponse,
  ChatMessageResponse,
} from "../types/chat";
import type {
  PushNotificationStatusResponse,
  PushTokenRegisterRequest,
} from "../types/notifications";
import type {
  BallsListResponse,
  InningsSummaryResponse,
  MatchResponse,
  MatchScorecardResponse,
} from "../types/match";
import type {
  AuthResponse,
  LeaderboardResponse,
  PredictionCreateRequest,
  PredictionListResponse,
  PredictionResponse,
} from "../types/predictions";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  token?: string | null;
  signal?: AbortSignal;
}

export function buildMatchWsUrl(
  wsBaseUrl: string,
  matchId: string,
  since: number,
  token?: string | null
): string {
  const cleanBase = wsBaseUrl.replace(/\/+$/, "");
  const safeSince = Math.max(0, Math.floor(since));
  const query = `matchId=${encodeURIComponent(matchId)}&since=${safeSince}`;
  if (token) {
    return `${cleanBase}/ws?${query}&token=${encodeURIComponent(token)}`;
  }
  return `${cleanBase}/ws?${query}`;
}

export interface ApiClientOptions {
  timeoutMs?: number;
}

export function createApiClient(
  baseUrl: string,
  clientOptions: ApiClientOptions = {}
) {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const defaultTimeoutMs = clientOptions.timeoutMs ?? 12_000;

  async function requestJson<T>(
    path: string,
    options: RequestOptions = {}
  ): Promise<T> {
    const url = `${normalizedBase}${path}`;
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (options.token) {
      headers["Authorization"] = `Bearer ${options.token}`;
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, defaultTimeoutMs);

    const onExternalAbort = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timeoutId);
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method ?? "GET",
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        cache: "no-store",
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new ApiError(
          "Request timed out. Please check your connection and try again.",
          0
        );
      }
      if (err instanceof Error && err.name === "AbortError") {
        throw err;
      }
      throw new ApiError(
        "Unable to reach the Krikbuzz Live backend. Verify the API server is running.",
        0
      );
    } finally {
      clearTimeout(timeoutId);
      options.signal?.removeEventListener("abort", onExternalAbort);
    }

    if (!response.ok) {
      let detail = `Request failed (${response.status})`;
      try {
        const body = (await response.json()) as { detail?: unknown };
        if (typeof body?.detail === "string") {
          detail = body.detail;
        } else if (Array.isArray(body?.detail) && body.detail.length > 0) {
          const first = body.detail[0] as { msg?: unknown };
          if (typeof first?.msg === "string") {
            detail = first.msg;
          }
        }
      } catch {
        // keep default detail
      }
      throw new ApiError(detail, response.status);
    }

    return (await response.json()) as T;
  }

  return {
    fetchMatches(signal?: AbortSignal): Promise<MatchResponse[]> {
      return requestJson<MatchResponse[]>("/api/matches", { signal });
    },
    fetchMatch(matchId: string, signal?: AbortSignal): Promise<MatchResponse> {
      return requestJson<MatchResponse>(
        `/api/matches/${encodeURIComponent(matchId)}`,
        { signal }
      );
    },
    fetchBallsSince(
      matchId: string,
      since: number,
      signal?: AbortSignal
    ): Promise<BallsListResponse> {
      const safeSince = Math.max(0, Math.floor(since));
      return requestJson<BallsListResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/balls?since=${safeSince}`,
        { signal }
      );
    },
    fetchScorecard(
      matchId: string,
      signal?: AbortSignal
    ): Promise<MatchScorecardResponse> {
      return requestJson<MatchScorecardResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/scorecard`,
        { signal }
      );
    },
    fetchInningsSummary(
      matchId: string,
      innings: number,
      cycle?: number,
      signal?: AbortSignal
    ): Promise<InningsSummaryResponse> {
      const cycleParam =
        cycle !== undefined ? `&cycle=${Math.max(1, Math.floor(cycle))}` : "";
      return requestJson<InningsSummaryResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/innings-summary?innings=${Math.floor(innings)}${cycleParam}`,
        { signal }
      );
    },
    signupUser(payload: {
      name: string;
      email: string;
      password: string;
    }): Promise<AuthResponse> {
      return requestJson<AuthResponse>("/api/auth/signup", {
        method: "POST",
        body: payload,
      });
    },
    loginUser(payload: {
      email: string;
      password: string;
    }): Promise<AuthResponse> {
      return requestJson<AuthResponse>("/api/auth/login", {
        method: "POST",
        body: payload,
      });
    },
    submitPrediction(
      matchId: string,
      payload: PredictionCreateRequest,
      token: string
    ): Promise<PredictionResponse> {
      return requestJson<PredictionResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/predictions`,
        {
          method: "POST",
          body: payload,
          token,
        }
      );
    },
    fetchMyPredictions(
      matchId: string,
      token: string,
      signal?: AbortSignal
    ): Promise<PredictionListResponse> {
      return requestJson<PredictionListResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/predictions`,
        { token, signal }
      );
    },
    fetchLeaderboard(
      matchId: string,
      signal?: AbortSignal
    ): Promise<LeaderboardResponse> {
      return requestJson<LeaderboardResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
        { signal }
      );
    },
    fetchChatHistory(
      matchId: string,
      limit: number = 50,
      signal?: AbortSignal
    ): Promise<ChatListResponse> {
      const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
      return requestJson<ChatListResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/chat?limit=${safeLimit}`,
        { signal }
      );
    },
    sendChatMessage(
      matchId: string,
      message: string,
      token: string
    ): Promise<ChatMessageResponse> {
      return requestJson<ChatMessageResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/chat`,
        {
          method: "POST",
          body: { message },
          token,
        }
      );
    },
    askMatch(
      matchId: string,
      question: string,
      signal?: AbortSignal
    ): Promise<AskResponse> {
      return requestJson<AskResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/ask`,
        {
          method: "POST",
          body: { question },
          signal,
        }
      );
    },
    registerPushToken(
      payload: PushTokenRegisterRequest,
      token: string
    ): Promise<PushNotificationStatusResponse> {
      return requestJson<PushNotificationStatusResponse>(
        "/api/notifications/tokens",
        {
          method: "POST",
          body: payload,
          token,
        }
      );
    },
    removePushToken(
      pushToken: string,
      token: string
    ): Promise<PushNotificationStatusResponse> {
      return requestJson<PushNotificationStatusResponse>(
        "/api/notifications/tokens",
        {
          method: "DELETE",
          body: { token: pushToken },
          token,
        }
      );
    },
    updatePushPreferences(
      enabled: boolean,
      token: string
    ): Promise<PushNotificationStatusResponse> {
      return requestJson<PushNotificationStatusResponse>(
        "/api/notifications/preferences",
        {
          method: "PATCH",
          body: { enabled },
          token,
        }
      );
    },
    fetchPushStatus(
      token: string,
      signal?: AbortSignal
    ): Promise<PushNotificationStatusResponse> {
      return requestJson<PushNotificationStatusResponse>(
        "/api/notifications/status",
        {
          token,
          signal,
        }
      );
    },
  };
}
