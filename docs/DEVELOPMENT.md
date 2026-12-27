# Development Guide — Krikbuzz Live

## 1. Prerequisites

- **Python**: 3.12+ (virtual environment recommended)
- **Node.js**: 22.x LTS and npm 10+/11+
- **PostgreSQL**: Supabase PostgreSQL project (Session pooler URI with `postgresql+psycopg://`)
- **Optional**:
  - Google AI Studio API key (`GOOGLE_AI_API_KEY`) for Gemini primary AI routing
  - Groq API key (`GROQ_API_KEY`) for Groq fallback AI routing
  - Expo account & EAS CLI (`eas-cli`) for Android development builds
  - Firebase project + `google-services.json` (for `com.krikbuzz.live`) for FCM V1 push builds

## 2. Backend Setup (`backend/`)

```powershell
cd backend
py -3.12 -m venv venv
.\venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
Copy-Item .env.example .env
```

Generate a random JWT secret and place it in `backend/.env`:

```powershell
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Configure `DATABASE_URL` using the Supabase Session pooler connection string with scheme `postgresql+psycopg://` and a URL-encoded password (e.g., `@` → `%40`). AI API keys are optional for local development; commentary and Ask fall back deterministically, while chat moderation fails closed (`HTTP 503`) if no moderation provider is reachable.

### Database Migrations

Always run migrations before starting the server:

```powershell
cd backend
.\venv\Scripts\Activate.ps1
alembic upgrade head
alembic current
```

`backend/alembic/env.py` reads `settings.DATABASE_URL` directly in Python so percent-encoded passwords work without `ConfigParser` escaping issues.

### Start Backend

```powershell
cd backend
.\venv\Scripts\Activate.ps1
uvicorn app.main:app --port 8000
```

> Keep a single worker (`--workers 1` default) while the simulator, WebSocket hub, rate limiter, and AI quota manager run in-process. Avoid `--reload` when running long live-demo sessions to prevent duplicate restart interruptions.

Health check: `http://127.0.0.1:8000/api/health`
Swagger UI: `http://127.0.0.1:8000/docs`

## 3. Web Frontend Setup (`frontend/`)

```powershell
cd frontend
npm ci
Copy-Item .env.example .env.local
npm run dev
```

Default URL: `http://localhost:3000`. Ensure `FRONTEND_URL` in `backend/.env` matches the exact web origin (no trailing slash) for CORS.

## 4. Mobile Setup (`mobile/`)

```powershell
cd mobile
npm ci --include=dev
Copy-Item .env.example .env
npx expo start
```

### API Base URLs

- **Android Emulator**: `http://10.0.2.2:8000` / `ws://10.0.2.2:8000` (never `localhost`)
- **Physical Device (same Wi-Fi)**: `http://<YOUR_LAN_IP>:8000` / `ws://<YOUR_LAN_IP>:8000`
- **Mobile Data / Remote Evaluation**: `https://<public-host>` / `wss://<public-host>`

### Android Development Build (Push Notifications / Native Modules)

Expo SDK 58 pins exact versions of `react`, `react-dom`, `react-native-reanimated`, and `react-native-worklets` in `mobile/package.json` (`19.3.0`, `19.3.0`, `4.7.1`, `0.13.3`) so `npm ci --include=dev` and Android CMake compilation succeed cleanly.

1. Place your Firebase `google-services.json` (with `package_name` = `com.krikbuzz.live`) at `mobile/google-services.json`. This file is ignored by `.gitignore`.
2. Log in with `eas login` and verify `owner` and `extra.eas.projectId` in `mobile/app.json`.
3. Upload your Firebase **FCM V1 service account JSON** via `eas credentials` (Android → Push Notifications). Never commit service-account JSON keys.
4. Run the build:

```powershell
cd mobile
eas build --platform android --profile development
```

## 5. Testing & Validation

### Backend

```powershell
cd backend
.\venv\Scripts\pytest.exe -v
```

Optional PostgreSQL concurrency tests:

```powershell
cd backend
$env:TEST_DATABASE_URL = (.\venv\Scripts\python.exe -c "from app.config import settings; print(settings.DATABASE_URL)")
.\venv\Scripts\pytest.exe tests/test_persistence.py -k postgres -v
Remove-Item Env:TEST_DATABASE_URL
```

### Frontend

```powershell
cd frontend
npm run typecheck
npm run lint
node tests/phase43_logic.test.mjs
```

### Mobile

```powershell
cd mobile
npm run typecheck
Get-ChildItem tests\*.test.mjs | Sort-Object Name | ForEach-Object { node $_.FullName }
npx expo-doctor
npx expo install --check
```

## 6. Troubleshooting

- **`npm ci` fails with `ERESOLVE` on `react-dom`**: Verify `react` and `react-dom` are both pinned to `19.3.0` in `mobile/package.json` (matching Expo SDK 58's `bundledNativeModules.json`).
- **`:expo-modules-core:buildCMakeDebug` mentions `WORKLETS_STABLE_API_TARGET`**: Ensure `react-native-reanimated` (`4.7.1`) and `react-native-worklets` (`0.13.3`) remain pinned in `mobile/package.json` rather than floating to `4.9.x` / `0.15.x`.
- **Chat returns HTTP `503`**: Moderation fails closed when no AI provider is configured, reachable, or within quota. Check `GOOGLE_AI_API_KEY` / `GROQ_API_KEY` and `GET /api/admin/ai/status` (as admin).
- **WebSocket stays disconnected on Android phone**: Confirm `EXPO_PUBLIC_API_BASE_URL` and `EXPO_PUBLIC_WS_BASE_URL` are not set to `localhost` or `10.0.2.2` when running on a physical device.
- **No push notifications in Expo Go**: Remote Android push requires an EAS development build or standalone APK/AAB on a physical device.
- **Demo match stops advancing after schema pull**: Run `alembic upgrade head` in `backend/` and restart Uvicorn as a single worker.
