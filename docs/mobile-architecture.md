# Krikbuzz Live — React Native / Expo Reuse Architecture

This document prepares the existing Next.js + FastAPI codebase for a future React Native / Expo phone application **without** moving files or introducing a monorepo prematurely.

## 1. Shared TypeScript Interfaces (Directly Reusable)

The following files contain **zero** DOM, `window`, or `localStorage` dependencies and can be copied verbatim or extracted into a shared package:

- `frontend/src/types/match.ts` — `MatchResponse`, `BallResponse`, `BallsListResponse`, `WsBallEvent`, `WsCommentaryEvent`, `WsMatchStatusEvent`, `WsIncomingEvent`, `ConnectionState`
- `frontend/src/types/predictions.ts` — `AllowedBucket`, `PredictionStatus`, `AuthUser`, `AuthResponse`, `PredictionCreateRequest`, `PredictionResponse`, `LeaderboardEntry`, `LeaderboardResponse`, `WsPredictionLockedEvent`, `WsPredictionScoredEvent`, `WsLeaderboardUpdatedEvent`, `PredictionCandidate`
- `frontend/src/types/chat.ts` — `CHAT_LIMITS`, `ASK_LIMITS`, `ChatCreateRequest`, `ChatMessageResponse`, `ChatListResponse`, `WsChatEvent`, `AskRequest`, `AskResponse`, `AskEntry`

## 2. REST Endpoint Contracts

Base URL is injected via platform config (never hardcoded):

| Method | Path | Auth | Body / Query | Response |
|---|---|---|---|---|
| `GET` | `/api/health` | Public | — | `{ status: "ok" }` |
| `POST` | `/api/auth/signup` | Public | `{ name, email, password }` | `AuthResponse` (`409` duplicate) |
| `POST` | `/api/auth/login` | Public | `{ email, password }` | `AuthResponse` (`401` invalid) |
| `GET` | `/api/matches` | Public | — | `MatchResponse[]` |
| `GET` | `/api/matches/{id}` | Public | — | `MatchResponse` |
| `GET` | `/api/matches/{id}/balls?since=0` | Public | `since >= 0` | `BallsListResponse` |
| `POST` | `/api/matches/{id}/ask` | Public | `{ question }` (`2..500`) | `{ answer }` |
| `POST` | `/api/matches/{id}/predictions` | Bearer JWT | `{ innings: 1\|2, over: 0-based, bucket }` | `PredictionResponse` (`401`/`409`) |
| `GET` | `/api/matches/{id}/predictions` | Bearer JWT | — | `PredictionListResponse` |
| `GET` | `/api/matches/{id}/leaderboard` | Public | — | `LeaderboardResponse` |
| `GET` | `/api/matches/{id}/chat?limit=50` | Public | `limit: 1..200` | `ChatListResponse` |
| `POST` | `/api/matches/{id}/chat` | Bearer JWT | `{ message }` (`1..500`) | `ChatMessageResponse` (`401`/`422`/`429`/`503`) |

## 3. JWT Authentication Flow

1. `POST /api/auth/signup` or `/login` returns `{ token, user }`.
2. Attach `Authorization: Bearer <token>` on protected requests.
3. On `401`, clear local session and prompt re-authentication.
4. **Web storage limitation:** The Next.js frontend currently persists `{ token, user }` in `localStorage` (`krikbuzz_live_auth_v1`) with client-side `exp` decoding strictly for UX expiry detection (signature verification always happens on the backend). `localStorage` is readable by any JavaScript running in the same origin (XSS risk); a future production hardening pass can move web auth to `HttpOnly; Secure; SameSite` cookies.
5. **Expo / mobile storage:** Use `expo-secure-store` (Keychain / Keystore) — **never** `AsyncStorage` or `localStorage` — behind a small `AuthStorage` interface (`load()`, `save(session)`, `clear()`).

## 4. WebSocket Connection & Reconnect Behavior

- Endpoint: `wss://<host>/ws?matchId=<id>&since=<contiguousSeq>` (optional `&token=<jwt>` when auth is required).
- Same single connection per match carries **all** real-time events:
  - `ball`
  - `commentary` (async; may arrive before or after its `ball` — buffer by `seq`!)
  - `match_status`
  - `prediction_locked`
  - `prediction_scored`
  - `leaderboard_updated`
  - `chat`
- Exponential backoff: `[1000, 2000, 4000, 8000, 15000]` ms + `0..250ms` jitter.
- **Mobile-specific additions:** Close/pause socket or trigger reconnect check when `AppState` transitions `background` → `active`, and use `NetInfo` to retry immediately when connectivity returns.

## 5. Event Payloads & Match-State Synchronization

See [frontend-integration.md](file:///c:/Users/AyanB/Projects/A/krikbuzz/docs/frontend-integration.md) for full JSON payloads.
- Track `ballsBySeq: Map<number, BallResponse>` for O(1) duplicate suppression.
- Track `contiguousSeq` separately from `maxSeenSeq`. If `ball.seq > contiguousSeq + 1`, fetch `GET /api/matches/{id}/balls?since={contiguousSeq}` and `GET /api/matches/{id}` to fill gaps cleanly.
- Filter displayed current-over and feed rows by `ball.cycle_number === match.cycle_number`.

## 6. Chat History & Deduplication

- Load initial `GET /api/matches/{id}/chat?limit=50`.
- Because `chat` events are **not** replayed over WebSocket on reconnect, call `GET /api/matches/{id}/chat` after reconnect and merge using `mergeChatHistory(existing, history)` (deduped by `id`, sorted by `created_at` then `id`).
- Never optimistically display a chat message before the server returns `200`.

## 7. Prediction Eligibility & Submission

- Backend `over` is **0-based**; display **1-based** (`formatOverNumber(over)`).
- Always derive the UI candidate using `derivePredictionCandidate(match, ballsAsc)` (checks both `legal_balls` **and** whether any ball — including wide/no-ball — already exists for `(cycle_number, innings, over_number)`).
- Backend independently enforces **immediate next eligible over only** inside `SELECT ... FOR UPDATE` and rejects invalid/stale/future/duplicate picks with HTTP `409`.
- Refresh `predictions` and `leaderboard` via REST after reconnect and after `prediction_scored`.

## 8. Environment Configuration

| Variable | Web (Next.js) | Mobile (Expo) |
|---|---|---|
| REST API URL | `NEXT_PUBLIC_API_BASE_URL` | `EXPO_PUBLIC_API_BASE_URL` |
| WebSocket URL | `NEXT_PUBLIC_WS_BASE_URL` | `EXPO_PUBLIC_WS_BASE_URL` |
| Demo match ID | `NEXT_PUBLIC_DEMO_MATCH_ID` | `EXPO_PUBLIC_DEMO_MATCH_ID` |

*(On physical phones in local dev, replace `127.0.0.1` with your LAN IP or HTTPS tunnel — `localhost` on a phone refers to the phone itself.)*

## 9. Recommended Future Shared Package Layout

When you start the Expo app, extract the already-clean pure modules into a workspace package (e.g. `packages/shared/`):

```text
krikbuzz/
  backend/              # FastAPI (unchanged)
  frontend/             # Next.js web app
  mobile/               # Future React Native / Expo app
  packages/
    shared/             # Platform-agnostic TS package
      src/
        types/          # match.ts, predictions.ts, chat.ts
        api/            # Parameterized createApiClient({ baseUrl })
        lib/            # delivery.ts, matchState.ts, predictions.ts, chat.ts, ask.ts, jwt.ts
```

### Reuse Matrix

| Module | Reusable As-Is | Needs Thin Platform Adapter |
|---|---|---|
| `src/types/*.ts` | Yes (100%) | — |
| `src/lib/delivery.ts` | Yes (100%) | — |
| `src/lib/matchState.ts` | Yes (100%) | — |
| `src/lib/predictions.ts` | Yes (100%) | — |
| `src/lib/chat.ts` | Yes (100%) | — |
| `src/lib/ask.ts` | Yes (100%) | — |
| `src/lib/api.ts` | Logic yes | Inject `baseUrl` instead of reading `process.env.NEXT_PUBLIC_*` |
| `src/lib/auth.ts` | JWT parser yes | Swap `localStorage` for `expo-secure-store`; replace `atob` if runtime lacks global `atob` |
| `src/hooks/useLiveMatch.ts` | Core logic yes | Pass platform `wsUrl` + `AppState`/`NetInfo` lifecycle triggers |
| `src/hooks/usePredictions.ts`, `useChat.ts`, `useAskMatch.ts` | Yes (~95%) | Reuse with shared `apiClient` |
| `src/components/*.tsx` | No | Rebuild with React Native primitives (`View`, `Text`, `FlatList`, `Pressable`) |

*(Note: Currently `frontend/src/lib/api.ts` imports `API_BASE_URL` from `config.ts`; making `createApiClient(baseUrl)` parameterized is a 10-line refactor when Expo begins.)*
