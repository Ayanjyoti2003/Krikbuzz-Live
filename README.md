# Krikbuzz Live

### Every ball. Every moment. Every fan.

**Krikbuzz Live** is an AI-powered, real-time cricket match centre that brings live match updates, intelligent insights, predictions, and fan interaction together in one platform.

Built as a full-stack monorepo, the project combines a Next.js web application, a dedicated Android application, a FastAPI backend, PostgreSQL persistence, and a shared TypeScript package. WebSocket streaming powers live match updates, while a multi-provider AI gateway supports commentary, innings summaries, content moderation, and cricket-focused Q&A.

**Technology:** Next.js · React Native · FastAPI · PostgreSQL · WebSockets · Google Gemini · Groq

---

## Features

### Live Match Centre

- Continuously running demo match powered by a deterministic cricket simulation engine.
- Live scoreboard displaying the striker, non-striker, bowler, and current match situation.
- Ball-by-ball updates with legal-ball tracking, strike rotation, extras, and wickets.
- Detailed scorecards, partnerships, fall of wickets, current-over breakdown, and chase metrics.
- Innings transitions and automatic demo-match cycle resets.

### Real-Time Infrastructure

- Match-scoped WebSocket connections for live delivery updates.
- Atomic, persistent sequence numbering for match events.
- Replay-to-live handoff designed to prevent missing or duplicated deliveries.
- Reconnection with exponential backoff and sequence-based recovery.
- Shared event contracts across web and mobile clients.

### AI-Powered Match Intelligence

- Multi-provider AI gateway integrating Google Gemini and Groq.
- Hybrid ball commentary: immediate deterministic updates for every delivery, with asynchronous AI commentary for selected high-priority events.
- AI-generated innings summaries with three factual highlights.
- **Ask the Match:** Questions answered using persisted match data.
- Layered AI and deterministic moderation for fan chat.
- Provider quotas, circuit breakers, priority routing, and deterministic fallbacks.

### Predictions and Leaderboard

- Predict the next over's run range: `0–5`, `6–10`, or `11+`.
- Predictions are locked at the beginning of the relevant over.
- Automated scoring: 10 points for an exact prediction, 3 for an adjacent prediction, and 0 otherwise.
- Live leaderboard with persisted prediction results.

### Fan Interaction

- Authenticated fan chat with persistent messages.
- Sliding-window rate limiting.
- Layered content moderation with fail-closed behaviour.
- Live chat updates and match-focused AI interaction.

### Android Application

- Dedicated Android experience built with Expo and React Native.
- Authentication and secure token storage using Expo SecureStore.
- Live match centre, predictions, leaderboard, chat, and Ask the Match.
- Audio and haptic feedback capabilities.
- Android notification client foundation using Expo Notifications and Firebase Cloud Messaging V1.

**Notification status:** The Android client configuration and notification settings are implemented. Backend push-token registration and notification dispatch are not yet implemented.

---

## Screenshots

| Home | Live Match Centre | Commentary |
| :---: | :---: | :---: |
| <img src="docs/screenshots/01-home.png" alt="Krikbuzz Live Home screen" width="240" /> | <img src="docs/screenshots/02-live-match-centre.png" alt="Live Match Centre" width="240" /> | <img src="docs/screenshots/03-commentary.png" alt="Ball-by-ball Commentary" width="240" /> |

| Predictions | Leaderboard | Ask the Match |
| :---: | :---: | :---: |
| <img src="docs/screenshots/04-predictions.png" alt="Next-Over Predictions" width="240" /> | <img src="docs/screenshots/05-leaderboard.png" alt="Live Leaderboard" width="240" /> | <img src="docs/screenshots/06-ask-the-match.png" alt="Ask the Match AI" width="240" /> |

---

## Technology Stack

| Component | Technologies |
|---|---|
| Backend | Python 3.12+, FastAPI, SQLAlchemy, Alembic |
| Database | PostgreSQL, Supabase |
| Web Application | Next.js 16, React 19, TypeScript, Tailwind CSS |
| Android Application | Expo SDK 58, React Native 0.88, Expo Router |
| Shared Package | TypeScript, `@krikbuzz/shared` |
| AI Providers | Google Gemini Developer API, Groq API |
| Authentication | JWT, Argon2, Expo SecureStore |
| Real-Time Communication | WebSockets, sequence-based event replay |
| Notifications | Expo Notifications, Firebase Cloud Messaging V1 |
| Testing | Pytest, TypeScript checks, Node.js test suites |
| Mobile Builds | EAS Build |

---

## Architecture

Krikbuzz Live follows a modular monorepo architecture. The web and Android clients share domain contracts and API utilities while communicating with a centralized FastAPI backend.

```mermaid
flowchart TB
    subgraph Clients["Client Applications"]
        WEB["Next.js Web Application"]
        MOB["Expo Android Application"]
    end

    SHARED["Shared TypeScript Package"]

    subgraph Backend["FastAPI Backend"]
        API["REST API and Authentication"]
        WS["WebSocket Hub"]
        SIM["Demo Match Simulator"]
        AI["Multi-Provider AI Gateway"]
    end

    DB[("Supabase PostgreSQL")]
    GEM["Google Gemini"]
    GROQ["Groq"]

    WEB --> SHARED
    MOB --> SHARED

    SHARED --> API
    SHARED --> WS

    API <--> DB
    SIM --> DB
    SIM --> WS
    WS --> WEB
    WS --> MOB

    AI <--> GEM
    AI <--> GROQ
    API --> AI
```

### Repository Structure

```text
krikbuzz-live/
│
├── backend/              # FastAPI backend, database models,
│                         # migrations, simulator, WebSocket hub,
│                         # AI gateway and tests
│
├── frontend/             # Next.js web application
│
├── mobile/               # Expo React Native Android application
│
├── packages/
│   └── shared/           # Shared TypeScript contracts,
│                         # API client and cricket logic
│
└── docs/                 # Architecture, development and
                          # security documentation
```

For more detailed technical information, see:

- [Architecture](docs/ARCHITECTURE.md)
- [Development Guide](docs/DEVELOPMENT.md)
- [Security Notes](docs/SECURITY.md)

---

## Getting Started

### Prerequisites

- Python 3.12+
- Node.js and npm
- PostgreSQL database or a Supabase PostgreSQL instance
- Android development environment or Expo Go
- Gemini and/or Groq API credentials for AI-powered functionality

### 1. Clone the Repository

```bash
git clone https://github.com/Ayanjyoti2003/Krikbuzz-Live.git
cd Krikbuzz-Live
```

### 2. Backend Setup

```powershell
cd backend

py -3.12 -m venv venv
.\venv\Scripts\Activate.ps1

python -m pip install --upgrade pip
pip install -r requirements.txt

Copy-Item .env.example .env
```

Configure `backend/.env` with the required database connection and JWT secret. Add AI provider credentials if AI features are to be enabled.

Apply database migrations and start the API:

```powershell
alembic upgrade head
uvicorn app.main:app --port 8000
```

Backend API documentation:

`http://127.0.0.1:8000/docs`

### 3. Web Application

Open another terminal:

```powershell
cd frontend

npm ci
Copy-Item .env.example .env.local

npm run dev
```

Web application:

`http://localhost:3000`

### 4. Android Application

Open another terminal:

```powershell
cd mobile

npm ci --include=dev
Copy-Item .env.example .env

npx expo start
```

Configure the API and WebSocket base URLs in `mobile/.env`.

- Android emulator: use `10.0.2.2` to access the host machine.
- Physical Android device: use the computer's LAN IP address when both devices are on the same network, or a reachable HTTPS/WSS endpoint.

**Android notifications:** Remote push notifications require a suitable development or production build. Expo Go is not sufficient for testing the configured native notification functionality.

For complete setup instructions and troubleshooting, consult the [Development Guide](docs/DEVELOPMENT.md).

---

## Environment Configuration

Only example environment templates are committed. Real environment files and credentials are excluded from version control.

| File | Purpose |
|---|---|
| `backend/.env.example` | Database, JWT, AI providers, simulator and backend configuration |
| `frontend/.env.example` | Web API and WebSocket endpoints |
| `mobile/.env.example` | Mobile API and WebSocket endpoints |

The Android application also requires a locally supplied Firebase configuration file:

`mobile/google-services.json`

This file is excluded from Git and must match the Android package identifier `com.krikbuzz.live`.

**Never commit database credentials, JWT secrets, AI API keys, Firebase service-account JSON files, signing keys, or other private credentials.**

---

## Database Migrations

Database schema changes are managed using Alembic.

From the backend directory:

```powershell
alembic upgrade head
alembic current
```

Current migration history:

| Revision | Description |
|---|---|
| `0001` | User accounts and roles |
| `0002` | Matches and ball-by-ball records |
| `0003` | AI commentary, predictions, scored overs and chat |
| `0004` | Strike tracking and dismissed-batter fields |
| `0005` | Persisted innings summaries |

---

## Testing

The project includes backend tests, frontend logic tests, and mobile test suites.

### Backend

```powershell
cd backend
.\venv\Scripts\pytest.exe -v
```

### Frontend

```powershell
cd frontend
npm run typecheck
node tests/phase43_logic.test.mjs
```

### Mobile

```powershell
cd mobile
npm run typecheck

Get-ChildItem tests\*.test.mjs |
  Sort-Object Name |
  ForEach-Object { node $_.FullName }

npx expo-doctor
npx expo install --check
```

Optional PostgreSQL integration tests can be run when `TEST_DATABASE_URL` is configured.

### WebSocket Load Testing

Krikbuzz Live includes a reproducible 50-client WebSocket benchmark covering concurrent connections, live event delivery, sequence ordering, client reconnections, and replay-to-live continuity.

The five-minute local benchmark completed with 50/50 successful initial connections, 100% steady-client event delivery, and zero missing, duplicate, or out-of-order ball events. All 133 reconnection and replay recovery attempts succeeded.

The benchmark recorded a p95 persist-to-client-receive latency of 9.49 ms in a local loopback environment.

**Test environment:** FastAPI, SQLite WAL, 50 WebSocket clients, and a single backend worker.

These results represent controlled local testing, not production-network performance. Full methodology, metrics, limitations, and execution instructions are available in [`docs/benchmark-50-clients.md`](docs/benchmark-50-clients.md).

---

## Android Development Build

The Android project is configured for EAS Build with development, preview, and production profiles.

```powershell
cd mobile

eas login
eas build --platform android --profile development
```

Firebase FCM V1 credentials must be configured through EAS credentials. Keep service-account files and signing credentials outside the repository.

---

## API Overview

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | Health check |
| POST | `/api/auth/signup` | User registration |
| POST | `/api/auth/login` | User authentication |
| GET | `/api/matches` | List matches |
| GET | `/api/matches/{match_id}` | Match details |
| GET | `/api/matches/{match_id}/balls` | Ball-by-ball history |
| GET | `/api/matches/{match_id}/scorecard` | Full scorecard |
| GET | `/api/matches/{match_id}/innings-summary` | Innings summary |
| POST | `/api/matches/{match_id}/ask` | Ask the Match |
| POST / GET | `/api/matches/{match_id}/predictions` | Predictions |
| GET | `/api/matches/{match_id}/leaderboard` | Leaderboard |
| POST / GET | `/api/matches/{match_id}/chat` | Fan chat |
| GET | `/api/admin/ai/status` | Admin AI status |

**WebSocket endpoint**

```text
/ws?matchId=demo&since=<seq>
```

The `since` parameter supports sequence-based replay when reconnecting to a match stream.

---

## Current Limitations

Krikbuzz Live is a working development project, not yet a production-scale cricket platform. The following limitations are important:

- **Demo Match:** The default `demo` match is driven by a continuously running simulator when `SIMULATOR_ENABLED=true`.
- **Single-Process Runtime:** The WebSocket hub, simulator, chat rate limiter, and AI quota/circuit-breaker state are in-memory components. Multi-worker deployment requires shared infrastructure such as Redis and coordinated simulator leadership.
- **Web Authentication:** The web application currently stores JWTs in `localStorage`; the Android app uses Expo SecureStore.
- **Push Notifications:** Android client setup exists, but backend token registration and notification delivery remain future work.
- **Database:** Apply all migrations through `0005` before using the current innings-summary functionality.

These constraints are documented to make the current implementation and its next engineering steps clear.

---

## Future Improvements

- Backend push-token registration and event-driven notification delivery.
- Permanent backend hosting and deployment infrastructure.
- Redis-backed coordination for scalable WebSocket and simulator workloads.
- Improved web authentication using secure, HttpOnly cookie sessions.
- Additional match data sources and live cricket data integration.
- Expanded monitoring, performance benchmarks, and production hardening.

---

## Documentation

| Document | Description |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | System design, components and data flow |
| [Development](docs/DEVELOPMENT.md) | Setup, commands and troubleshooting |
| [Security](docs/SECURITY.md) | Credentials, authentication and security considerations |

---

## Project

Krikbuzz Live is an independent full-stack engineering project exploring real-time systems, AI integration, mobile development, and interactive sports applications.

**Repository:** [Ayanjyoti2003/Krikbuzz-Live](https://github.com/Ayanjyoti2003/Krikbuzz-Live)