# Architecture Overview — Krikbuzz Live

## 1. High-Level System Architecture

```text
+-------------------+       HTTPS REST / WSS       +-------------------------+
|  Next.js Web App  | <--------------------------> |                         |
|    (frontend/)    |                              |    FastAPI Backend      |
+-------------------+                              |       (backend/)        |
                                                   |  - Auth (JWT / Argon2)  |
+-------------------+       HTTPS REST / WSS       |  - Scoring & Simulator  |
| Expo Android App  | <--------------------------> |  - Scorecard & Summary  |
|     (mobile/)     |                              |  - Predictions & Chat   |
+-------------------+                              |  - Single WS Hub        |
         |                                         |  - Multi-Provider AI    |
         | imports                                 +------------+------------+
         v                                                      |
+-------------------+                         +-----------------+-----------------+
| @krikbuzz/shared  |                         |                                   |
| (packages/shared) |                         v                                   v
+-------------------+              +--------------------+             +-----------------------+
                                   | Supabase Postgres  |             | AI Providers          |
                                   | (SQLAlchemy +      |             | - Google Gemini       |
                                   |  Alembic)          |             | - Groq Fallback       |
                                   +--------------------+             | - Deterministic Logic |
                                                                      +-----------------------+
```

## 2. Repository Components

- **`backend/` (FastAPI + SQLAlchemy + Alembic)**
  - `app/main.py`: FastAPI entrypoint, CORS configuration (`allow_origins=[settings.FRONTEND_URL]`), router registration, lifespan startup/shutdown for the demo simulator and commentary worker.
  - `app/config.py`: Pydantic Settings reading environment variables from `backend/.env`.
  - `app/database.py`: SQLAlchemy engine and session management against PostgreSQL.
  - `app/core/`: JWT/Argon2 security helpers (`security.py`) and runtime coordination (`runtime.py`).
  - `app/models/`: SQLAlchemy models for `users`, `matches`, `balls`, `ball_commentaries`, `predictions`, `scored_overs`, `chat_messages`, and `innings_summaries`.
  - `app/schemas/`: Pydantic request/response contracts.
  - `app/routers/`:
    - `auth.py` (`/api/auth`) — signup and login
    - `matches.py` (`/api/matches`) — match list, snapshot, ordered balls, scorecard, innings summary
    - `ai.py` (`/api/matches`) — grounded Ask-the-Match endpoint
    - `predictions.py` (`/api/matches`) — prediction submission, user history, public leaderboard
    - `chat.py` (`/api/matches`) — moderated fan chat read/write
    - `admin.py` (`/api/admin`) — read-only `GET /api/admin/ai/status`
    - `ws.py` (`/ws`) — match-scoped WebSocket endpoint
  - `app/services/`: Deterministic scoring (`scoring.py`), atomic persistence (`match_service.py`), demo simulator (`simulator.py`), scorecard aggregation (`scorecard.py`), prediction lifecycle (`predictions.py`), fan chat (`chat.py`), layered moderation (`moderation.py`), match context builder (`match_context.py`), Ask-the-Match (`ask_service.py`), async commentary worker (`commentary_worker.py`), innings summaries (`innings_summary.py`), and ordered WebSocket hub (`ws_hub.py`).
  - `app/services/ai/`: Central `AIGateway`, `task_router.py`, `quota_manager.py`, `circuit_breaker.py`, `usage_tracker.py`, `fallbacks.py`, and provider adapters (`google_provider.py`, `groq_provider.py`).

- **`frontend/` (Next.js 16 + React 19 + Tailwind CSS)**
  - App Router UI (`src/app/`), match centre components (`src/components/`), hooks (`src/hooks/useLiveMatch.ts`, `useAuth.ts`, `usePredictions.ts`, `useChat.ts`, `useAskMatch.ts`), and API/domain helpers (`src/lib/`).
  - Pure logic regression test in `tests/phase43_logic.test.mjs`.

- **`mobile/` (Expo SDK 58 + React Native 0.88.2 + Expo Router)**
  - File-based routes under `app/` (`index.tsx`, `login.tsx`, `signup.tsx`, `profile.tsx`, `match/[id].tsx`).
  - Feature modules under `src/features/`: `auth`, `matches`, `predictions`, `chat`, `ask`, `audio`, and `notifications`.
  - Encrypted persistence via `expo-secure-store` for JWT sessions, sound preferences, and notification preferences.
  - Metro configured in `metro.config.js` to watch and resolve `../packages/shared`.
  - Android push client foundation uses `expo-notifications`, `expo-device`, `expo-constants`, and `expo-dev-client` with FCM V1 configuration (`mobile/eas.json` and locally supplied `mobile/google-services.json`).

- **`packages/shared/` (`@krikbuzz/shared`)**
  - Shared TypeScript interfaces (`types/match.ts`, `types/predictions.ts`, `types/chat.ts`), API client factory (`api/client.ts`), and pure helpers (`delivery.ts`, `matchState.ts`, `scorecard.ts`, `predictions.ts`, `chat.ts`, `ask.ts`, `authValidation.ts`, `jwt.ts`).

## 3. Core Data Model & Transactional Consistency

- **Matches & Balls**: `matches` stores authoritative match state, innings, score, wickets, legal balls, target, striker/non-striker, `last_seq`, and `cycle_number`. `balls` enforces `UniqueConstraint("match_id", "seq")` (`uq_balls_match_seq`).
- **Atomic Delivery Recording**: Every simulated delivery runs inside a single SQLAlchemy transaction holding `SELECT ... FOR UPDATE` on `matches`. Ball insertion, match state update, prediction locking, and completed-over scoring commit together before any WebSocket event is published.
- **0-Based Overs & Extras**: `over_number` is 0-based (`0` = first over). Wides and no-balls do not increment `legal_balls` and do not complete an over; scoring triggers only after 6 legal deliveries.
- **Cycle Isolation**: Demo match restarts increment `cycle_number` while retaining historical records and monotonically increasing `last_seq`.
- **Innings Summaries**: Persisted in `innings_summaries`, unique per `(match_id, cycle_number, innings)`, generated asynchronously on innings completion.

## 4. WebSocket Replay & Reconnection Design

Clients connect to `WS /ws?matchId=demo&since=<last_seq>` (optional JWT via query param or `Authorization` header):

1. Server registers the client under the per-match `asyncio.Lock` in `replaying=True` mode and buffers incoming live events.
2. Persisted balls with `seq > since` are queried from PostgreSQL outside the lock via `asyncio.to_thread`.
3. Under the lock, sorted history and buffered live events are merged with strict `seq > last_sent_seq` deduplication, `replaying` flips to `False`, and a sequential per-client sender task streams events with send-timeout and queue-size bounds.
4. WebSocket event types: `ball`, `commentary`, `match_status`, `innings_summary`, `prediction_locked`, `prediction_scored`, `leaderboard_updated`, and `chat`.
5. On disconnect, clients reconnect with exponential backoff and jitter, passing their last contiguous sequence number (`since=<seq>`) and reconciling REST snapshots (`GET /api/matches/{id}`, `/balls`, `/scorecard`) without overwriting newer live state.

## 5. Authentication & Authorization

- Passwords hashed with Argon2 (`pwdlib[argon2]`).
- Stateless HS256 JWTs issued by `POST /api/auth/signup` and `POST /api/auth/login`.
- Web client stores tokens in `localStorage`; mobile client stores tokens in `expo-secure-store`.
- Protected endpoints require a valid bearer token (`401` when missing/invalid/expired).
- `GET /api/admin/ai/status` enforces server-side admin role verification (`require_admin`).
- Public match viewing is allowed when `WS_REQUIRE_AUTH=false`, while supplied tokens are still validated.

## 6. AI Gateway Routing & Fallback Strategy

All AI calls route through `backend/app/services/ai/gateway.py` with application-level RPM/daily budgets, token limits, and per-model circuit breakers:

| Task | Priority | Primary Target | Fallback Target | Deterministic / Failure Behavior |
|---|---:|---|---|---|
| `moderation` | 3 (highest) | `google:gemini-3.1-flash-lite` | `groq:openai/gpt-oss-safeguard-20b` | **Fail-closed** (`HTTP 503` if unavailable; `422` if rejected) |
| `ask` | 2 | `google:gemini-3.1-flash-lite` | `groq:openai/gpt-oss-20b` | Grounded PostgreSQL stats summary |
| `ask_complex` | 2 | `google:gemini-3.8-flash` | `groq:openai/gpt-oss-20b` | Grounded PostgreSQL stats summary |
| `commentary` | 1 | `google:gemini-3.1-flash-lite` | `groq:openai/gpt-oss-20b` | Immediate deterministic ball commentary retained |
| `innings_summary` | 1 | `google:gemini-3.1-flash-lite` | `groq:openai/gpt-oss-20b` | Does not block match flow or fabricate summaries on failure |

Model identifiers and limits are configurable via `backend/.env`. Commentary runs off the critical ball-persistence path via a bounded `asyncio.Queue` so AI outages never stall cricket scoring or WebSocket delivery.

## 7. Current Deployment Limitations

- **Single-Process Components**: `DemoSimulator`, `MatchWebSocketHub`, in-memory chat rate limiter, and AI quota/circuit-breaker trackers live inside a single FastAPI worker process. Run exactly **one** Uvicorn worker (`--workers 1`) until replaced with Redis/shared state.
- **Push Notifications**: Mobile client setup is complete, but backend token persistence and Expo Push dispatch are not yet implemented.
- **Temporary Dev Exposure**: Testing on physical devices over mobile data has used a temporary Cloudflare Quick Tunnel URL rather than a permanent hosted backend.
