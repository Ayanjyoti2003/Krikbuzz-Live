# Krikbuzz Live — Deployment Readiness Checklist

## Backend Environment Variables (`backend/.env` or host secret manager)

- [ ] `ENVIRONMENT=production`
- [ ] `DATABASE_URL` — Supabase PostgreSQL **Session pooler** or direct URI (`postgresql+psycopg://...`) with URL-encoded password; **never** commit to Git
- [ ] `JWT_SECRET` — cryptographically random `>= 48` bytes (`python -c "import secrets; print(secrets.token_urlsafe(48))"`); rotate if previously used in dev
- [ ] `JWT_ALGORITHM=HS256`
- [ ] `ACCESS_TOKEN_EXPIRE_MINUTES` — confirm desired session lifetime (default `1440` = 24h)
- [ ] `GROQ_API_KEY` — valid server-side key (never expose to frontend or mobile bundles)
- [ ] `GROQ_MODEL=openai/gpt-oss-20b` (or upgraded paid-tier model)
- [ ] `GROQ_TIMEOUT_SECONDS=6.0`
- [ ] `GROQ_RPM_LIMIT`, `GROQ_RESERVED_RPM_FOR_HIGH_PRIORITY`, `GROQ_RESERVED_RPM_FOR_MODERATION`, `GROQ_RATE_LIMIT_DEFAULT_COOLDOWN_SECONDS` — tune to your actual Groq plan
- [ ] `COMMENTARY_MODE=highlights` (recommended on free tier; `all` on paid tier; `off` to disable AI calls)
- [ ] `COMMENTARY_ROUTINE_SAMPLE_EVERY=0`
- [ ] `FRONTEND_URL` — exact production HTTPS origin (no trailing slash) so CORS matches cleanly
- [ ] `SIMULATOR_ENABLED=true` (keep `true` on **exactly one** worker/instance so two processes do not fight over the simulator)
- [ ] `WS_REQUIRE_AUTH` — keep `false` for public match viewing, or set `true` if WebSockets must require JWT

## Frontend Environment Variables (`frontend/.env.local` / hosting dashboard)

- [ ] `NEXT_PUBLIC_API_BASE_URL` — production `https://` backend origin (no trailing slash)
- [ ] `NEXT_PUBLIC_WS_BASE_URL` — production `wss://` backend origin (no trailing slash)
- [ ] `NEXT_PUBLIC_DEMO_MATCH_ID=demo`
- [ ] Confirm **zero** secrets (`DATABASE_URL`, `JWT_SECRET`, `GROQ_API_KEY`) use `NEXT_PUBLIC_*`

## Security & Git Hygiene

- [ ] Verify `.gitignore` excludes `.env`, `.env.*` (except `!.env.example`), `venv/`, `node_modules/`, `.next/`
- [ ] Confirm `git status` shows no real `.env` or `.env.local` files tracked
- [ ] Rotate any database password or API key that was ever pasted into logs or chat
- [ ] Understand current web auth limitation: JWT stored in `localStorage` is vulnerable to XSS; migrate to `HttpOnly; Secure; SameSite` cookies before high-stakes production use

## Database & Migrations

- [ ] Run `alembic upgrade head` against the production database **before** starting the API server
- [ ] Confirm `alembic current` reports `0003_add_ai_predictions_chat (head)`
- [ ] Confirm Supabase backups / point-in-time recovery are enabled

## Build, Start & Smoke Checks

- [ ] Backend: `uvicorn app.main:app --host 0.0.0.0 --port 8000` (single worker while in-memory WS hub, chat rate limiter, AI quota gate, and demo simulator are active)
- [ ] Frontend: `npm run typecheck && npm run lint && npm run build && npm start`
- [ ] Verify `GET /api/health` → `200 {"status": "ok"}`
- [ ] Verify `GET /api/matches/demo` → `200` with live score advancing
- [ ] Verify `wss://.../ws?matchId=demo&since=0` streams `ball`, `commentary`, and reconnects cleanly
- [ ] Verify HTTPS CORS header matches exact `FRONTEND_URL`
- [ ] Verify `POST /api/matches/demo/ask` answers from DB (even if Groq returns `429`)
- [ ] Verify `POST /api/matches/demo/chat` rejects unauthenticated (`401`), abusive (`422`), rate-limited (`429`), and fails closed (`503`) if Groq is unreachable

## Known Single-Process Architecture Notes (Pre-Redis)

Before scaling horizontally to multiple backend workers/replicas, migrate these 4 in-memory single-process components to Redis / shared storage:
1. `MatchWebSocketHub` (pub/sub fan-out across workers)
2. `SlidingWindowRateLimiter` (chat `5` msgs / `10s` per user across workers)
3. `AIQuotaCoordinator` (shared Groq RPM window & `429` cooldown across workers)
4. `DemoSimulator` (ensure only one leader instance drives the demo match)
