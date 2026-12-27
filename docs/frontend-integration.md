# Krikbuzz Live — Frontend Integration Contracts (Phase 4.1)

Derived directly from the live FastAPI backend at `http://127.0.0.1:8000` (`backend/app/schemas/match.py`, `backend/app/routers/matches.py`, `backend/app/routers/ws.py`, `backend/app/services/match_service.py`, `backend/app/services/commentary_worker.py`, `backend/app/services/simulator.py`).

## Base URLs & CORS

- REST base URL: `http://127.0.0.1:8000` (configurable via `NEXT_PUBLIC_API_BASE_URL`)
- WebSocket base URL: `ws://127.0.0.1:8000` (configurable via `NEXT_PUBLIC_WS_BASE_URL`)
- Demo match ID: `demo` (configurable via `NEXT_PUBLIC_DEMO_MATCH_ID`)
- Backend CORS allows `FRONTEND_URL` (default `http://localhost:3000`). Open the frontend via `http://localhost:3000` in development.

## REST Endpoints (Phase 4.1 scope)

### `GET /api/matches`
Returns `MatchResponse[]`.

### `GET /api/matches/{match_id}`
Returns `MatchResponse` (`404` if not found):

```json
{
  "id": "demo",
  "status": "live",
  "team_a": "Mumbai Mavericks",
  "team_b": "Bengaluru Strikers",
  "total_overs": 20,
  "batting_team": "Mumbai Mavericks",
  "bowling_team": "Bengaluru Strikers",
  "innings": 1,
  "runs": 118,
  "wickets": 0,
  "legal_balls": 56,
  "overs": "9.2",
  "run_rate": 12.64,
  "target": null,
  "required_run_rate": null,
  "first_innings_runs": null,
  "first_innings_wickets": null,
  "first_innings_legal_balls": null,
  "first_innings_overs": null,
  "result": null,
  "last_seq": 1551,
  "cycle_number": 7,
  "created_at": "2026-12-26T09:36:48.272625Z",
  "updated_at": "2026-12-26T15:10:22.748452Z"
}
```

- `status`: `"scheduled" | "live" | "innings_break" | "completed"`
- `innings`: `1 | 2`
- `cycle_number`: monotonically incremented when the endless `demo` match restarts after completion while keeping `last_seq` strictly increasing and preserving prior deliveries.

### `GET /api/matches/{match_id}/balls?since=0`
Returns `{ "balls": BallResponse[] }` ordered strictly ascending by `seq` where `seq > since` (`404` if match missing, `422` if `since < 0`).

```json
{
  "id": "3c254274-bd30-4e43-a39d-20c443ed7587",
  "match_id": "demo",
  "seq": 1551,
  "cycle_number": 7,
  "innings": 1,
  "over_number": 9,
  "delivery_number": 2,
  "over_display": "9.2",
  "batter": "R. Sharma",
  "bowler": "K. Sharma",
  "batter_runs": 0,
  "extras": 0,
  "extra_type": null,
  "total_runs": 0,
  "is_wicket": false,
  "dismissal_type": null,
  "is_legal_delivery": true,
  "commentary": "9.2: K. Sharma to R. Sharma, dot ball.",
  "commentary_source": "fallback",
  "ai_commentary": "9.2: K. Sharma to R. Sharma, dot ball.",
  "created_at": "2026-12-26T15:10:22.748452Z"
}
```

- `over_number`: **0-based** (`0` covers deliveries `0.1`–`0.6`).
- `delivery_number`: **1-based legal slot** (`1`–`6`). Wides and no-balls share the slot to be re-bowled next and have `is_legal_delivery: false`.
- `extra_type`: `"wide" | "no_ball" | "bye" | "leg_bye" | null`
- `commentary_source`: `"groq" | "fallback" | null`

## WebSocket Protocol

Connect to:

`ws://127.0.0.1:8000/ws?matchId=demo&since=<last_seq>`

The backend replays all persisted balls with `seq > since` in ascending order, buffers concurrent live deliveries during replay, deduplicates strictly by `seq`, and then streams live events.

### Events consumed in Phase 4.1

1. **`ball`**: All `BallResponse` fields plus `"type": "ball"` and optional `"match_state"`:
   ```json
   {
     "type": "ball",
     "id": "...",
     "seq": 1552,
     "match_id": "demo",
     "cycle_number": 7,
     "innings": 1,
     "over_number": 9,
     "delivery_number": 3,
     "over_display": "9.3",
     "batter": "R. Sharma",
     "bowler": "K. Sharma",
     "batter_runs": 4,
     "extras": 0,
     "extra_type": null,
     "total_runs": 4,
     "is_wicket": false,
     "dismissal_type": null,
     "is_legal_delivery": true,
     "commentary": "...",
     "commentary_source": null,
     "ai_commentary": null,
     "created_at": "...",
     "match_state": {
       "status": "live",
       "batting_team": "Mumbai Mavericks",
       "bowling_team": "Bengaluru Strikers",
       "runs": 122,
       "wickets": 0,
       "legal_balls": 57,
       "overs": "9.3",
       "run_rate": 12.84,
       "target": null,
       "required_run_rate": null,
       "last_seq": 1552,
       "cycle_number": 7,
       "result": null
     }
   }
   ```
   *(Note: `match_state` is present on live simulator deliveries; replayed balls omit `match_state`.)*

2. **`commentary`**: Arrives asynchronously after ball persistence/broadcast (may even arrive out of order relative to a slow client state):
   ```json
   {
     "type": "commentary",
     "match_id": "demo",
     "ball_id": "...",
     "seq": 1552,
     "innings": 1,
     "over_display": "9.3",
     "commentary": "...",
     "source": "groq",
     "model": "openai/gpt-oss-20b",
     "created_at": "..."
   }
   ```
   *(Note: the WS field is `source`, whereas REST `BallResponse` uses `commentary_source`.)*

3. **`match_status`**: Emitted on innings transition or new demo cycle:
   ```json
   {
     "type": "match_status",
     "match_id": "demo",
     "status": "live",
     "innings": 2,
     "cycle_number": 7,
     "batting_team": "Bengaluru Strikers",
     "bowling_team": "Mumbai Mavericks",
     "runs": 0,
     "wickets": 0,
     "overs": "0.0",
     "target": 185,
     "result": null,
     "last_seq": 1620
   }
   ```

4. **Other event types** (`prediction_locked`, `prediction_scored`, `leaderboard_updated`, `chat`) are ignored cleanly in Phase 4.1.

## Frontend Sync Rules

- Filter displayed current-over and ball-by-ball items to `ball.cycle_number === match.cycle_number` so prior demo cycles do not mix into the current match view, while tracking `lastSeq` globally across all deliveries so `since=<last_seq>` stays monotonic.
- On `ball` with `seq <= lastSeq`: ignore (duplicate guard).
- On `ball` with `seq > lastSeq + 1`: gap detected → fetch `GET /api/matches/{id}/balls?since={lastSeq}` (and refresh `GET /api/matches/{id}`), merge sorted & deduplicated by `seq`.
- On `commentary`: update matching ball by `ball_id`/`seq` in place without duplicating the ball; if the ball is not yet in state, store in a pending map keyed by `seq` and attach when the ball arrives.
- Reconnect automatically with capped exponential backoff (`1s → 2s → 4s → 8s → 15s` with jitter) using `since=<lastSeq>`.

---

## Phase 4.2 — Predictions, Leaderboard & Minimal Auth Contracts

Derived directly from `backend/app/routers/predictions.py`, `backend/app/schemas/features.py`, `backend/app/services/predictions.py`, `backend/app/routers/auth.py`, `backend/app/schemas/auth.py`, and `backend/app/models/features.py`.

### Authentication Endpoints

- `POST /api/auth/signup` — Request: `{ "name", "email", "password" }` → `200 { "token", "user": { "id", "name", "email", "role" } }`, `409` if email exists.
- `POST /api/auth/login` — Request: `{ "email", "password" }` → `200 { "token", "user": { "id", "name", "email", "role" } }`, `401` if invalid.
- Protected requests send `Authorization: Bearer <token>`.

### Prediction & Leaderboard Endpoints

#### `POST /api/matches/{match_id}/predictions` *(JWT required)*
Request:
```json
{
  "innings": 1,
  "over": 5,
  "bucket": "6-10"
}
```
- `innings`: `1 | 2`
- `over`: **0-based** integer matching `Ball.over_number` (`0` = Over 1 / `0.1–0.6`, `5` = Over 6 / `5.1–5.6`). The UI displays 1-based over numbers (`Over 1`, `Over 2`, …).
- `bucket`: `"0-5" | "6-10" | "11+"`
- Response (`200`): `PredictionResponse`
  ```json
  {
    "id": "...",
    "match_id": "demo",
    "user_id": "...",
    "cycle_number": 7,
    "innings": 1,
    "over": 5,
    "bucket": "6-10",
    "status": "pending",
    "actual_runs": null,
    "actual_bucket": null,
    "points_awarded": null,
    "locked_at": null,
    "scored_at": null,
    "created_at": "..."
  }
  ```
- Errors: `401` (unauthenticated/expired), `404` (match not found), `409` (duplicate prediction for same user/cycle/innings/over OR prediction window closed / over already started), `400` (invalid value), `422` (validation).

#### `GET /api/matches/{match_id}/predictions` *(JWT required)*
Returns `{ "predictions": PredictionResponse[] }` ordered by `cycle_number DESC, innings DESC, over DESC`.

#### `GET /api/matches/{match_id}/leaderboard` *(public)*
Returns:
```json
{
  "match_id": "demo",
  "leaderboard": [
    {
      "rank": 1,
      "user_id": "...",
      "user_name": "Alice",
      "total_points": 10,
      "predictions_scored": 1,
      "exact_hits": 1
    }
  ]
}
```
Private user fields (`email`, `password_hash`, `role`) are never returned.

### WebSocket Prediction & Leaderboard Events

1. **`prediction_locked`**
   ```json
   {
     "type": "prediction_locked",
     "match_id": "demo",
     "cycle_number": 7,
     "innings": 1,
     "over": 5,
     "locked_count": 2,
     "locked_at": "..."
   }
   ```
2. **`prediction_scored`**
   ```json
   {
     "type": "prediction_scored",
     "match_id": "demo",
     "cycle_number": 7,
     "innings": 1,
     "over": 5,
     "actual_runs": 11,
     "actual_bucket": "11+",
     "legal_balls_in_over": 6,
     "predictions_scored": 2,
     "scored_at": "..."
   }
   ```
3. **`leaderboard_updated`**
   ```json
   {
     "type": "leaderboard_updated",
     "match_id": "demo",
     "leaderboard": [ { "rank": 1, "user_id": "...", "user_name": "Alice", "total_points": 10, "predictions_scored": 1, "exact_hits": 1 } ]
   }
   ```

### Documented Contract Notes / Gaps
- **No `next_eligible_over` field:** The frontend derives a candidate upcoming over from `match` and `balls` (checking both `legal_balls` and whether *any* ball — including a wide or no-ball — already exists for that `(cycle_number, innings, over_number)`). The backend remains authoritative and rejects invalid/late submissions with `409`.
- **No historical WS replay for prediction/leaderboard events:** Only `ball` rows are replayed on reconnect (`since=N`). On reconnect, the frontend triggers an authoritative REST refresh for `leaderboard` and (when authenticated) `predictions`.
- **No `/api/auth/me` endpoint:** The frontend stores `{ token, user }` returned by `/login` or `/signup` and clears the session if any protected call returns `401`.
- **No per-user `points_awarded` in `prediction_scored`:** On `prediction_scored`, the frontend triggers a debounced REST refresh of `GET /api/matches/{match_id}/predictions` (and `leaderboard` if no fresh `leaderboard_updated` arrives).
- **Incomplete overs:** Under backend rules, an over ended before 6 legal balls (all-out or chase completed) is not scored.

---

## Phase 4.3 — Fan Chat & Ask the Match Contracts

Derived directly from `backend/app/routers/chat.py`, `backend/app/routers/ai.py`, `backend/app/services/chat.py`, `backend/app/schemas/features.py`, and `backend/app/config.py`.

### Fan Chat Endpoints

#### `GET /api/matches/{match_id}/chat?limit=50` *(public)*
- `limit`: `1..200` (default `50`).
- Response (`200`):
  ```json
  {
    "messages": [
      {
        "id": "...",
        "match_id": "demo",
        "user_id": "...",
        "user_name": "Alice",
        "message": "What a shot!",
        "created_at": "2026-12-26T16:30:00Z"
      }
    ]
  }
  ```
- Ordered chronologically (oldest to newest). Private user fields (`email`, `password_hash`, `role`) are never returned.

#### `POST /api/matches/{match_id}/chat` *(JWT required)*
- Request: `{ "message": string }` (`1..500` chars; trimmed must be non-empty).
- Response (`200`): `ChatMessageResponse` (same object shape as above).
- Errors:
  - `401`: unauthenticated or expired JWT.
  - `404`: match not found.
  - `422`: empty/too-long message **or** blocked by fail-closed AI moderation.
  - `429`: rate limit exceeded (`5` messages per `10` seconds per user).
  - `503`: moderation service temporarily unavailable (fail-closed — message was not stored or broadcast).

#### WebSocket `chat` event
Broadcast on the existing `/ws?matchId=demo&since=<seq>` connection after persistence:
```json
{
  "type": "chat",
  "id": "...",
  "match_id": "demo",
  "user_id": "...",
  "user_name": "Alice",
  "message": "What a shot!",
  "created_at": "2026-12-26T16:30:00Z"
}
```
- **Contract note:** `chat` events are **not** replayed historically through WebSocket (`since=N` replays only `ball` rows). On WebSocket reconnect, the frontend refreshes `GET /api/matches/{match_id}/chat` and deduplicates by message `id`.

### Ask the Match Endpoint

#### `POST /api/matches/{match_id}/ask` *(public)*
- Request: `{ "question": string }` (`2..500` chars).
- Response (`200`): `{ "answer": string }` (grounded exclusively in PostgreSQL match context; explicitly states when information is unavailable).
- Errors: `404` (match not found), `422` (validation failure).
