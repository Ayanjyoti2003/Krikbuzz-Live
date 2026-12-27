# Krikbuzz Live

Real-time AI-powered cricket match centre built as a monorepo combining a FastAPI backend, Supabase PostgreSQL database, Next.js web frontend, Expo React Native Android app, and shared TypeScript domain package.

## Key Features

- **Live Match Engine & Scoreboard**: Continuous background simulator for demo match `demo` with deterministic cricket scoring rules (dots, runs, boundaries, wides, no-balls, byes, leg-byes, wickets, legal-ball overs, strike rotation, innings transitions, and cycle resets).
- **Ordered Real-Time Streaming**: Single match-scoped WebSocket (`/ws?matchId=demo&since=<seq>`) supporting atomic sequence numbering, replay-to-live handoff without gaps or duplicates, and exponential-backoff reconnection.
- **Full Scorecard & Match Situation**: Striker/non-striker tracking, batting/bowling scorecards, fall of wickets, partnerships, current-over strip, key moments, and chase metrics computed from persisted deliveries.
- **Multi-Provider AI Gateway**: Centralized routing with Google Gemini (`gemini-3.1-flash-lite` primary, `gemini-3.8-flash` reserved) and Groq (`openai/gpt-oss-20b` fallback, `openai/gpt-oss-safeguard-20b` moderation fallback), atomic per-model RPM/daily quotas, circuit breakers, and deterministic fallbacks.
- **Hybrid AI Commentary**: Immediate deterministic commentary for every ball plus selective asynchronous AI commentary for high-priority events (wickets, boundaries, milestones, innings/match transitions).
- **AI Innings Summary**: Asynchronous, persisted innings overview with three factual highlights generated when an innings completes (idempotent per match, cycle, and innings).
- **Grounded Ask the Match**: Q&A endpoint grounded exclusively in compact PostgreSQL match context.
- **Predictions & Live Leaderboard**: Next-over run-bucket predictions (`0-5`, `6-10`, `11+`), strict immediate-next-over eligibility hardening, atomic locking at over start, exactly-once scoring (`10` exact, `3` adjacent, `0` otherwise), and live rankings.
- **AI-Moderated Fan Chat**: Persistent chat with JWT authentication, sliding-window rate limiting, layered deterministic + AI moderation, and fail-closed rejection (`422` / `503`) when moderation cannot approve a message.
- **Admin AI Observability**: Read-only `GET /api/admin/ai/status` endpoint protected by admin role authorization.
- **Android Push Notification Foundation**: Expo Notifications + FCM V1 client configuration, `match-updates` Android channel, opt-in profile toggle, listener lifecycle, and EAS development build profiles. *(Backend push-token storage and dispatch are not yet implemented.)*

## Technology Stack

| Layer | Technologies |
|---|---|
| Backend | Python 3.12+, FastAPI, SQLAlchemy, Alembic, Psycopg 3, Pydantic Settings, Argon2 (`pwdlib`), JWT (`python-jose`), `httpx`, `groq`, `pytest` |
| Database | PostgreSQL (Supabase) with transactional row locking (`SELECT ... FOR UPDATE`) |
| AI Providers | Google Gemini Developer API (primary), Groq API (fallback), deterministic fallbacks |
| Web Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS |
| Mobile App | Expo SDK 58 (`~58.1.5`), React Native `0.88.2`, Expo Router, TypeScript, Expo SecureStore, Expo Audio, Expo Haptics, Expo Notifications |
| Shared Package | `@krikbuzz/shared` (TypeScript types, API client factory, JWT helpers, cricket domain logic) |

## Architecture Overview

```text
krikbuzz/
├── backend/              # FastAPI API, SQLAlchemy models, Alembic migrations, simulator, WS hub, AI gateway, pytest suite
├── frontend/             # Next.js 16 App Router web application
├── mobile/               # Expo SDK 58 React Native Android app (EAS-configured)
├── packages/shared/      # Shared TypeScript contracts, API client, and cricket logic
└── docs/                 # Architecture, development, security, and historical integration docs
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for component boundaries, data flows, WebSocket replay design, and AI fallback routing.

## Screenshots

<!-- Add verified screenshots under docs/screenshots/ and link them here -->
- **Web Live Match Centre**: *Placeholder — screenshot pending*
- **Mobile Homepage & Live Match Situation**: *Placeholder — screenshot pending*
- **Predictions, Leaderboard, Chat & Ask**: *Placeholder — screenshot pending*
- **Profile & Notification Settings**: *Placeholder — screenshot pending*

## Quick Start

Full setup, troubleshooting, and migration notes are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

### 1. Backend

```powershell
cd backend
py -3.12 -m venv venv
.\venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
Copy-Item .env.example .env
# Edit backend/.env with DATABASE_URL, JWT_SECRET, and optional GOOGLE_AI_API_KEY / GROQ_API_KEY
alembic upgrade head
uvicorn app.main:app --port 8000
```

Generate a strong JWT secret:

```powershell
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

API docs: `http://127.0.0.1:8000/docs`

### 2. Web Frontend

```powershell
cd frontend
npm ci
Copy-Item .env.example .env.local
npm run dev
```

Default web URL: `http://localhost:3000`

### 3. Android Mobile App (Expo)

```powershell
cd mobile
npm ci --include=dev
Copy-Item .env.example .env
# For Android emulator keep 10.0.2.2; for physical phone use your LAN IP or HTTPS/WSS tunnel URL
npx expo start
```

> **Note:** Remote Android push notifications are not supported in Expo Go on modern Expo SDKs. Use an EAS development build (`eas build --platform android --profile development`) to test FCM V1 notifications on a physical device.

## Environment Variables

Only `.env.example` templates are committed. Real `.env`, `.env.local`, and `google-services.json` files are excluded via `.gitignore`.

- `backend/.env.example` — `DATABASE_URL`, `JWT_SECRET`, `FRONTEND_URL`, `GOOGLE_AI_API_KEY`, `GROQ_API_KEY`, simulator settings, AI quota/circuit-breaker settings, chat rate limits, and WebSocket options.
- `frontend/.env.example` — `NEXT_PUBLIC_API_BASE_URL`, `NEXT_PUBLIC_WS_BASE_URL`, `NEXT_PUBLIC_DEMO_MATCH_ID`.
- `mobile/.env.example` — `EXPO_PUBLIC_API_BASE_URL`, `EXPO_PUBLIC_WS_BASE_URL`, `EXPO_PUBLIC_DEMO_MATCH_ID`.
- `mobile/google-services.json` — Locally supplied Firebase Android configuration file for package `com.krikbuzz.live` (excluded from Git; required locally or via EAS secret/file for Android FCM builds).

Never place backend secrets (`DATABASE_URL`, `JWT_SECRET`, `GOOGLE_AI_API_KEY`, `GROQ_API_KEY`, or Firebase service-account keys) in frontend or mobile environment files.

## Database Migrations

```powershell
cd backend
.\venv\Scripts\Activate.ps1
alembic upgrade head
alembic current
```

Migration revisions:
- `0001_create_users_table` — `users` table and `userrole` enum
- `0002_create_matches_and_balls` — `matches` and `balls` tables with `uq_balls_match_seq`
- `0003_add_ai_predictions_chat` — `ball_commentaries`, `predictions`, `scored_overs`, `chat_messages`
- `0004_add_strike_tracking_fields` — nullable striker, non-striker, and dismissed-batter columns
- `0005_add_innings_summaries` — persisted `innings_summaries` table

## Testing & Checks

```powershell
# Backend (from backend/)
.\venv\Scripts\pytest.exe -v

# Frontend (from frontend/)
npm run typecheck
node tests/phase43_logic.test.mjs

# Mobile (from mobile/)
npm run typecheck
Get-ChildItem tests\*.test.mjs | Sort-Object Name | ForEach-Object { node $_.FullName }
npx expo-doctor
npx expo install --check
```

Optional PostgreSQL integration tests run when `TEST_DATABASE_URL` is set.

## Android Development Build (EAS)

The mobile app is pre-configured with `mobile/eas.json` (`development`, `preview`, `production` profiles), `android.package: "com.krikbuzz.live"`, `expo-dev-client`, `expo-notifications`, `expo-device`, and `expo-constants`:

1. Ensure `mobile/google-services.json` is present locally (matching `com.krikbuzz.live`).
2. Authenticate with `eas login` and verify project linkage in `mobile/app.json`.
3. Upload your Firebase **FCM V1 service account JSON** via `eas credentials` (do not commit it).
4. Build the development client:

```powershell
cd mobile
eas build --platform android --profile development
```

## API Overview

- `GET /api/health`
- `POST /api/auth/signup`, `POST /api/auth/login`
- `GET /api/matches`, `GET /api/matches/{match_id}`
- `GET /api/matches/{match_id}/balls?since=0`
- `GET /api/matches/{match_id}/scorecard`
- `GET /api/matches/{match_id}/innings-summary`
- `POST /api/matches/{match_id}/ask`
- `POST /api/matches/{match_id}/predictions`, `GET /api/matches/{match_id}/predictions`
- `GET /api/matches/{match_id}/leaderboard`
- `POST /api/matches/{match_id}/chat`, `GET /api/matches/{match_id}/chat?limit=50`
- `GET /api/admin/ai/status` *(admin JWT required)*
- `WS /ws?matchId=demo&since=<seq>`

## Known Limitations & Demo Mode

- **Demo Simulator**: The default match (`demo`) is continuously simulated by a single in-process background task (`SIMULATOR_ENABLED=true`).
- **Single-Process State**: The WebSocket hub, chat rate limiter, AI quota/circuit-breaker state, and simulator are in-memory single-process components. Multi-worker horizontal scaling requires moving those components to shared infrastructure (e.g., Redis + leader election).
- **Web Token Storage**: The Next.js frontend currently stores JWTs in `localStorage` (mobile uses `Expo SecureStore`). See [docs/SECURITY.md](docs/SECURITY.md).
- **Push Notifications**: Android client foundation and FCM V1 config are implemented, but backend push-token registration and notification dispatch are not yet built.
- **Database Migration Status**: Verify `alembic current` matches `0005_add_innings_summaries` on your target PostgreSQL instance before using innings summaries.

## Project Status & Future Improvements

Current codebase covers the full backend engine, multi-provider AI gateway, Next.js web match centre, Expo Android app, shared TypeScript package, and Android push notification client foundation. Planned next steps include backend push-token registration and Expo Push dispatch, permanent backend hosting (replacing temporary dev tunnels), Redis-backed multi-worker coordination, and `HttpOnly` cookie sessions for the web app.
