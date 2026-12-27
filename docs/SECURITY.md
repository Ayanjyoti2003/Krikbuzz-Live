# Security Guidelines & Current Posture — Krikbuzz Live

## 1. Secret Management

- **Never commit secrets**: `.gitignore`, `frontend/.gitignore`, and `mobile/.gitignore` exclude `.env`, `.env.*` (except `!.env.example`), virtual environments, keystores (`*.jks`, `*.keystore`), private keys/certificates (`*.p8`, `*.p12`, `*.key`, `*.pem`, `*.mobileprovision`), local SQLite files, and Firebase credentials (`google-services.json`, `GoogleService-Info.plist`, `*firebase-adminsdk*.json`, `service-account*.json`, `*-service-account*.json`).
- **Client vs. server boundaries**:
  - Server-only secrets (`DATABASE_URL`, `JWT_SECRET`, `GOOGLE_AI_API_KEY`, `GROQ_API_KEY`, and Firebase Admin / FCM V1 service-account keys) must live only in `backend/.env`, host secret managers, or EAS credentials.
  - Only public URLs and match IDs may use `NEXT_PUBLIC_*` or `EXPO_PUBLIC_*`.
- **`google-services.json` policy**: Treated as a locally supplied Firebase client configuration file and excluded from Git via root `.gitignore`. Supply it locally before Android builds (package name: `com.krikbuzz.live`).
- **Push tokens**: The mobile notification client retains any Expo push token strictly in memory (`pushTokenRef`) and never logs or displays it in the UI.
- **Admin status endpoint**: `GET /api/admin/ai/status` exposes provider key configuration strictly as booleans and redacts secrets from diagnostic strings.

## 2. Authentication & Authorization

- **Password hashing**: Argon2 via `pwdlib[argon2]`.
- **Tokens**: HS256 JWTs signed with `JWT_SECRET` (generate at least 48 random bytes for deployments).
- **Storage**:
  - Mobile app stores session tokens in encrypted Keychain/Keystore storage via `expo-secure-store`.
  - Web app currently stores JWTs in `localStorage`. *(Known limitation: susceptible to XSS; migrate to `HttpOnly; Secure; SameSite` cookies before high-stakes production deployment.)*
- **Role checks**: Administrative routes enforce server-side role verification (`require_admin`); client-supplied roles are never trusted.
- **Prediction eligibility**: Enforced atomically server-side inside the `SELECT ... FOR UPDATE` database transaction — clients cannot bypass over-start locking or submit predictions for arbitrary future overs/innings.

## 3. API, WebSocket & Chat Safety

- **CORS**: `CORSMiddleware` explicitly allows `settings.FRONTEND_URL` (do not use wildcard `*` with credentials).
- **WebSocket auth**: When `WS_REQUIRE_AUTH=true`, connections require a valid JWT. When `false` (default for public demo viewing), any provided token is still validated.
- **Fail-closed chat moderation**: `POST /api/matches/{match_id}/chat` validates input length, runs deterministic checks, and invokes AI moderation before persisting or broadcasting any message. If moderation rejects content, HTTP `422` is returned. If moderation is unavailable or errors out, HTTP `503` is returned and the message is **never** saved or broadcast.
- **Rate limiting**: Per-user sliding-window chat rate limit (default `5` messages per `10` seconds, returning HTTP `429`).
- **Prompt injection controls**: Ask-the-Match and moderation treat user messages and match text as untrusted data bounded by context/delimiter guards and strict JSON response validation.
- **Notification tap validation**: Deep-link `matchId` payloads in the mobile notification handler are validated against `/^[a-zA-Z0-9_-]{1,64}$/` before navigation.

## 4. Known Deployment Limitations

- In-memory rate limiter, WebSocket hub, AI quota tracking, and simulator require running a single backend worker until migrated to shared infrastructure (e.g., Redis).
- Use HTTPS and WSS in any public or non-local deployment.
- Rotate any API key, JWT secret, or database password if it is ever accidentally shared, logged, or committed.
- If a secret is ever discovered in Git history, stop before pushing and rotate the credential before rewriting history.
