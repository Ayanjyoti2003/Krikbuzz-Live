# Krikbuzz Live — 50 Concurrent Client WebSocket Benchmark

**Date (UTC):** `2026-12-27T18:27:58Z`  
**Script:** [benchmark_ws_50.py](file:///c:/Users/AyanB/Projects/A/krikbuzz/backend/benchmarks/benchmark_ws_50.py)  
**Overall Result:** **PASS** (`9/9` automated assertions passed, exit code `0`)

## 1. Objective & Isolation Setup

Verify that the unmodified FastAPI backend (`app.main:app`) and `MatchWebSocketHub` can reliably serve **50 simultaneous WebSocket clients** on the same `demo` match across a sustained **5-minute** window, including active client disconnections, sequence-based replay (`since=<seq>`), and replay-to-live transitions.

Isolation safeguards:
- **Database:** Temporary file-backed **SQLite (WAL mode)** created per run and deleted on exit, migrated from scratch via `alembic upgrade head`. Does **not** touch Supabase PostgreSQL.
- **Network:** Local loopback (`127.0.0.1:50615`, auto-selected free port). Does **not** target port `8000` or the Cloudflare Quick Tunnel.
- **AI Providers:** Disabled (`GOOGLE_AI_ENABLED=false`, `GROQ_API_KEY=""`, `COMMENTARY_MODE=off`, `COMMENTARY_WORKER_ENABLED=true`) so deterministic `commentary` events still broadcast without making external API calls.
- **Workers:** `1` Uvicorn worker (`Python 3.12.1`, `win32`).
- **Workload:** `35` steady clients + `15` churning clients (`disconnect -> stay offline for 2–4 balls -> reconnect with since=<last_seq>`), simulator interval `3.0s`.

## 2. Execution Instructions

From `backend/`:

```powershell
.\venv\Scripts\python.exe benchmarks\benchmark_ws_50.py --clients 50 --churn-clients 15 --duration 300 --interval 3.0
```

Optional flags:
- `--clients <N>` — total concurrent clients (default: `50`)
- `--churn-clients <M>` — clients performing rolling disconnect/reconnect cycles (default: `15`)
- `--duration <seconds>` — sustained run duration (default: `300`)
- `--interval <seconds>` — simulator ball interval (default: `3.0`)
- `--port <port>` — fixed local port (default: `0`, auto-select free port)
- `--json-out <path>` — write full JSON summary to disk

The script terminates the entire spawned server process tree (including Windows venv child processes) and cleans up the temporary SQLite directory automatically.

## 3. Measured Results

### Connections, Delivery & Throughput

| Metric | Measured Value |
|---|---|
| Target / actual duration | `300.0 s` / `302.53 s` |
| Initial connections | **`50 / 50`** |
| Authoritative balls generated | `100` (`seq 2` through `101`, baseline `seq 1`) |
| Steady client delivery success rate | **`100.0%`** (`3,500 / 3,500` expected ball deliveries) |
| Missing steady `ball` events | **`0`** |
| Duplicate `ball` events (all 50 clients) | **`0`** |
| Out-of-order `ball` events (all 50 clients) | **`0`** |
| Total `ball` events delivered (all clients) | `4,986` (`16.48` ball events/s) |
| Total WebSocket messages delivered | `10,250` (`33.88` msgs/s) |
| Event type breakdown | `ball`: `4,986` · `commentary`: `4,578` · `prediction_scored`: `686` |

### Latency Measurements

Server-side event timestamps (`ball.created_at` UTC) reflect when the `Ball` record was created inside the database transaction — the protocol does **not** emit a separate `published_at` timestamp. Accordingly, two distinct latency metrics are reported below:

| Metric | Samples | p50 | p95 | p99 | Max | Mean |
|---|---:|---:|---:|---:|---:|---:|
| **Persist-to-client-receive** (`client_recv_utc - ball.created_at_utc`) | `4,565` | `6.76 ms` | `9.49 ms` | `25.16 ms` | `67.76 ms` | `6.99 ms` |
| **Hub fan-out spread** (`max_recv - min_recv` across 35 steady clients per `seq`) | `100` | `2.86 ms` | `3.97 ms` | `4.14 ms` | `4.45 ms` | — |
| **Reconnect first replay ball** (reconnect start → first replayed `ball`) | `133` | `3.90 ms` | `5.51 ms` | `6.58 ms` | `7.80 ms` | — |

### Reconnection & Replay Recovery

| Metric | Measured Value |
|---|---|
| Reconnection attempts / successes / failures | `133` / **`133`** / `0` |
| Reconnection success rate | **`100.0%`** |
| Replay-to-live continuity checks passed | **`133 / 133`** (`100.0%`) |
| Replay gaps or duplicates detected | **`0`** |

### Server Resource Usage (Aggregated Process Tree)

Sampled every `5 s` across the spawned Uvicorn process tree (Windows `GetProcessTimes` + `GetProcessMemoryInfo`):

| Metric | Measured Value |
|---|---|
| CPU % (`60` samples) | avg **`0.76%`**, peak **`2.19%`** |
| RSS / Working Set MB (`61` samples) | initial `103.80 MB` · avg `88.76 MB` · peak `109.44 MB` · final `65.36 MB` |
| Client exceptions | **`0`** |
| Server log errors / tracebacks | **`0`** |

*(Working-set memory dropped from `109.0 MB` at `t=150s` to `64.7 MB` at `t=271s` due to normal Windows OS working-set trimming of inactive pages; no upward leak trend was observed.)*

## 4. Automated Assertions

| Assertion | Result | Detail |
|---|---|---|
| `all_initial_connections_succeeded` | PASS | `50/50` |
| `zero_missing_steady_ball_events` | PASS | `missing=0` |
| `zero_duplicate_ball_events` | PASS | `duplicates=0` |
| `zero_out_of_order_ball_events` | PASS | `out_of_order=0` |
| `reconnection_success_100_pct` | PASS | `133/133` |
| `replay_recovery_100_pct` | PASS | `133/133` |
| `zero_client_exceptions` | PASS | `exceptions=0` |
| `zero_server_errors` | PASS | `server_errors=0` |
| `authoritative_balls_observed` | PASS | `balls=100` |

## 5. Limitations & Caveats

- **Database difference:** Executed against local SQLite (WAL mode) rather than remote Supabase PostgreSQL. Absolute `persist_to_client_receive` latency in production will additionally include PostgreSQL network round-trip and row-locking latency (`SELECT ... FOR UPDATE`).
- **Network difference:** Loopback (`127.0.0.1`) excludes mobile-data/Wi-Fi RTT, TLS handshake overhead, and Cloudflare Quick Tunnel latency. Sub-10 ms loopback timings must **not** be extrapolated as WAN/mobile latencies.
- **No separate `published_at` field:** `persist_to_client_receive` combines DB persistence/commit, task scheduling, hub enqueue, and WS loopback send; `hub_fanout_spread` isolates the in-memory broadcast spread across all 35 steady clients.
- **AI & concurrent write load excluded:** External Gemini/Groq calls, prediction submissions, and moderated chat writes were intentionally excluded to isolate WebSocket hub and replay behavior without touching Supabase or AI quotas.
- **Single-process architecture:** Validated for `workers=1`. Multi-worker horizontal scaling still requires shared pub/sub and locking (e.g., Redis).
- **Pre-production validation note:** A 15-second smoke test passed all functional assertions (`50/50` connected, `8/8` replays) but surfaced a Windows venv launcher cleanup bug (`WinError 32` leaving the child Uvicorn PID holding SQLite and reporting only the `4.34 MB` shim RSS) and `15.6 ms` `time.monotonic()` timer granularity. Both were fixed in `benchmark_ws_50.py` (process-tree sampling/termination + `time.perf_counter()`) before running the full 300-second benchmark above.
