"""Reproducible 50-client concurrent WebSocket benchmark for Krikbuzz Live.

Spawns an isolated local FastAPI/Uvicorn server backed by a temporary SQLite
database (WAL mode) with external AI providers disabled. Never connects to the
public Cloudflare tunnel, production Supabase database, or port 8000.

Usage (from backend/):
    .\\venv\\Scripts\\python.exe benchmarks\\benchmark_ws_50.py --duration 300
"""

from __future__ import annotations

import argparse
import asyncio
import ctypes
import ctypes.wintypes
import json
import math
import os
import random
import secrets
import socket
import subprocess
import sys
import tempfile
import time
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
import websockets

BACKEND_DIR = Path(__file__).resolve().parent.parent


# ---------------------------------------------------------------------------
# Internal isolated server wrapper (invoked via --_serve)
# ---------------------------------------------------------------------------

def _run_isolated_server(host: str, port: int, db_path: str) -> None:
    """Boot unmodified app.main:app against a temporary SQLite WAL database."""
    import sqlalchemy
    from sqlalchemy import event

    orig_create_engine = sqlalchemy.create_engine

    def _sqlite_safe_create_engine(url: Any, *args: Any, **kwargs: Any) -> Any:
        url_str = str(url)
        if url_str.startswith("sqlite:"):
            connect_args = dict(kwargs.pop("connect_args", None) or {})
            connect_args["check_same_thread"] = False
            connect_args["timeout"] = 30
            engine = orig_create_engine(url, *args, connect_args=connect_args, **kwargs)

            @event.listens_for(engine, "connect")
            def _set_sqlite_pragmas(dbapi_conn: Any, _rec: Any) -> None:
                cur = dbapi_conn.cursor()
                cur.execute("PRAGMA journal_mode=WAL;")
                cur.execute("PRAGMA busy_timeout=30000;")
                cur.close()

            return engine
        return orig_create_engine(url, *args, **kwargs)

    sqlalchemy.create_engine = _sqlite_safe_create_engine

    if str(BACKEND_DIR) not in sys.path:
        sys.path.insert(0, str(BACKEND_DIR))

    import uvicorn
    from app.main import app

    uvicorn.run(app, host=host, port=port, workers=1, log_level="warning")


# ---------------------------------------------------------------------------
# Cross-platform process CPU/memory sampling (zero extra dependencies)
# ---------------------------------------------------------------------------

class _PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("cb", ctypes.wintypes.DWORD),
        ("PageFaultCount", ctypes.wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


class _FILETIME(ctypes.Structure):
    _fields_ = [
        ("dwLowDateTime", ctypes.wintypes.DWORD),
        ("dwHighDateTime", ctypes.wintypes.DWORD),
    ]


def _filetime_to_seconds(ft: _FILETIME) -> float:
    return ((ft.dwHighDateTime << 32) | ft.dwLowDateTime) / 10_000_000.0


class _PROCESSENTRY32(ctypes.Structure):
    _fields_ = [
        ("dwSize", ctypes.wintypes.DWORD),
        ("cntUsage", ctypes.wintypes.DWORD),
        ("th32ProcessID", ctypes.wintypes.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", ctypes.wintypes.DWORD),
        ("cntThreads", ctypes.wintypes.DWORD),
        ("th32ParentProcessID", ctypes.wintypes.DWORD),
        ("pcPriClassBase", ctypes.c_long),
        ("dwFlags", ctypes.wintypes.DWORD),
        ("szExeFile", ctypes.c_char * 260),
    ]


def _get_process_tree_pids(root_pid: int) -> list[int]:
    """Return root_pid plus all descendant PIDs (handles Windows venv shim)."""
    if sys.platform != "win32":
        return [root_pid]
    TH32CS_SNAPPROCESS = 0x00000002
    kernel32 = ctypes.windll.kernel32
    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snap == ctypes.c_void_p(-1).value:
        return [root_pid]
    children_map: dict[int, list[int]] = defaultdict(list)
    try:
        entry = _PROCESSENTRY32()
        entry.dwSize = ctypes.sizeof(_PROCESSENTRY32)
        if kernel32.Process32First(snap, ctypes.byref(entry)):
            while True:
                children_map[int(entry.th32ParentProcessID)].append(int(entry.th32ProcessID))
                if not kernel32.Process32Next(snap, ctypes.byref(entry)):
                    break
    finally:
        kernel32.CloseHandle(snap)

    pids: list[int] = []
    stack = [root_pid]
    seen: set[int] = set()
    while stack:
        pid = stack.pop()
        if pid in seen:
            continue
        seen.add(pid)
        pids.append(pid)
        stack.extend(children_map.get(pid, []))
    return pids


def _terminate_process_tree(proc: subprocess.Popen[Any]) -> None:
    """Terminate proc and all child processes cleanly (prevents orphaned venv children)."""
    if proc.poll() is not None:
        return
    if sys.platform == "win32":
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            pass
    else:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


def _sample_single_process(pid: int) -> tuple[float, float] | None:
    """Return (cpu_seconds_total, rss_mb) for one pid, or None if unavailable."""
    if sys.platform == "win32":
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        PROCESS_VM_READ = 0x0010
        kernel32 = ctypes.windll.kernel32
        psapi = ctypes.windll.psapi
        handle = kernel32.OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, False, pid
        )
        if not handle:
            return None
        try:
            creation = _FILETIME()
            exit_t = _FILETIME()
            kernel_t = _FILETIME()
            user_t = _FILETIME()
            if not kernel32.GetProcessTimes(
                handle,
                ctypes.byref(creation),
                ctypes.byref(exit_t),
                ctypes.byref(kernel_t),
                ctypes.byref(user_t),
            ):
                return None
            cpu_s = _filetime_to_seconds(kernel_t) + _filetime_to_seconds(user_t)

            mem = _PROCESS_MEMORY_COUNTERS()
            mem.cb = ctypes.sizeof(_PROCESS_MEMORY_COUNTERS)
            if not psapi.GetProcessMemoryInfo(handle, ctypes.byref(mem), mem.cb):
                return None
            rss_mb = mem.WorkingSetSize / (1024 * 1024)
            return cpu_s, rss_mb
        finally:
            kernel32.CloseHandle(handle)

    # Linux fallback
    try:
        clk = os.sysconf("SC_CLK_TCK")
        with open(f"/proc/{pid}/stat", "r", encoding="utf-8") as f:
            parts = f.read().split()
        cpu_s = (int(parts[13]) + int(parts[14])) / clk
        rss_mb = 0.0
        with open(f"/proc/{pid}/status", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    rss_mb = int(line.split()[1]) / 1024.0
                    break
        return cpu_s, rss_mb
    except OSError:
        return None


def _sample_process(root_pid: int) -> tuple[float, float] | None:
    """Aggregate (cpu_seconds_total, rss_mb) across root_pid and descendants."""
    total_cpu = 0.0
    total_rss = 0.0
    found = False
    for pid in _get_process_tree_pids(root_pid):
        sample = _sample_single_process(pid)
        if sample is not None:
            total_cpu += sample[0]
            total_rss += sample[1]
            found = True
    return (total_cpu, total_rss) if found else None


# ---------------------------------------------------------------------------
# Stats helpers
# ---------------------------------------------------------------------------

def percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    rank = (pct / 100.0) * (len(ordered) - 1)
    lo = math.floor(rank)
    hi = math.ceil(rank)
    if lo == hi:
        return ordered[lo]
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (rank - lo)


def parse_iso_utc(value: str) -> datetime:
    normalized = value.replace("Z", "+00:00")
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


# ---------------------------------------------------------------------------
# Client state & runners
# ---------------------------------------------------------------------------

@dataclass
class ReplayCheck:
    client_id: str
    since_seq: int
    disconnect_at: float
    reconnect_at: float
    first_ball_seq: int | None = None
    first_replay_latency_ms: float | None = None
    seen_seqs: list[int] = field(default_factory=list)
    ok: bool = False
    reason: str = ""


@dataclass
class ClientMetrics:
    client_id: str
    is_churn: bool
    initial_connected: bool = False
    ball_seqs: list[int] = field(default_factory=list)
    duplicate_seqs: list[int] = field(default_factory=list)
    out_of_order_pairs: list[tuple[int, int]] = field(default_factory=list)
    event_counts: Counter[str] = field(default_factory=Counter)
    total_messages: int = 0
    persist_to_recv_ms: list[float] = field(default_factory=list)
    reconnect_attempts: int = 0
    reconnect_successes: int = 0
    reconnect_failures: int = 0
    replay_checks: list[ReplayCheck] = field(default_factory=list)
    exceptions: list[str] = field(default_factory=list)
    _seen_ball_set: set[int] = field(default_factory=set)
    _last_seq: int = 0

    def record_ball(
        self,
        seq: int,
        created_at: str | None,
        is_live: bool,
        recv_wall: datetime,
        recv_mono: float,
        live_fanout: dict[int, list[float]],
    ) -> None:
        if seq in self._seen_ball_set:
            self.duplicate_seqs.append(seq)
        else:
            self._seen_ball_set.add(seq)
        if self._last_seq and seq < self._last_seq:
            self.out_of_order_pairs.append((self._last_seq, seq))
        self._last_seq = max(self._last_seq, seq)
        self.ball_seqs.append(seq)

        if is_live:
            live_fanout[seq].append(recv_mono)
            if created_at:
                try:
                    created_dt = parse_iso_utc(created_at)
                    lat_ms = (recv_wall - created_dt).total_seconds() * 1000.0
                    # Guard against tiny negative skew from clock resolution
                    self.persist_to_recv_ms.append(max(0.0, lat_ms))
                except Exception:
                    pass


async def _wait_for_health(base_url: str, timeout: float = 25.0) -> None:
    deadline = time.monotonic() + timeout
    async with httpx.AsyncClient(timeout=3.0) as client:
        while time.monotonic() < deadline:
            try:
                resp = await client.get(f"{base_url}/api/health")
                if resp.status_code == 200:
                    return
            except Exception:
                pass
            await asyncio.sleep(0.25)
    raise RuntimeError(f"Isolated server did not become healthy within {timeout}s")


async def _fetch_all_balls(base_url: str, match_id: str) -> list[dict[str, Any]]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(f"{base_url}/api/matches/{match_id}/balls", params={"since": 0})
        resp.raise_for_status()
        return list(resp.json().get("balls", []))


async def _run_steady_client(
    client_id: str,
    ws_base: str,
    match_id: str,
    initial_since: int,
    stop_event: asyncio.Event,
    metrics: ClientMetrics,
    ready_event: asyncio.Event,
    live_fanout: dict[int, list[float]],
) -> None:
    url = f"{ws_base}/ws?matchId={match_id}&since={initial_since}"
    try:
        async with websockets.connect(url, open_timeout=10, ping_interval=20, ping_timeout=20) as ws:
            metrics.initial_connected = True
            ready_event.set()
            while not stop_event.is_set():
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=1.0)
                except asyncio.TimeoutError:
                    continue
                except websockets.ConnectionClosed:
                    if not stop_event.is_set():
                        metrics.exceptions.append("unexpected_close")
                    break

                recv_mono = time.perf_counter()
                recv_wall = datetime.now(timezone.utc)
                msg = json.loads(raw)
                evt_type = str(msg.get("type", "unknown"))
                metrics.total_messages += 1
                metrics.event_counts[evt_type] += 1
                if evt_type == "ball" and isinstance(msg.get("seq"), int):
                    metrics.record_ball(
                        seq=msg["seq"],
                        created_at=msg.get("created_at"),
                        is_live=True,
                        recv_wall=recv_wall,
                        recv_mono=recv_mono,
                        live_fanout=live_fanout,
                    )
    except Exception as exc:
        metrics.exceptions.append(f"{type(exc).__name__}: {exc}")
        ready_event.set()


async def _run_churn_client(
    client_id: str,
    ws_base: str,
    match_id: str,
    initial_since: int,
    stop_event: asyncio.Event,
    metrics: ClientMetrics,
    ready_event: asyncio.Event,
    live_fanout: dict[int, list[float]],
    interval_seconds: float,
    rng_seed: int,
) -> None:
    rng = random.Random(rng_seed)
    since = initial_since
    is_first_conn = True

    while not stop_event.is_set():
        url = f"{ws_base}/ws?matchId={match_id}&since={since}"
        active_replay: ReplayCheck | None = None
        conn_start = time.perf_counter()
        if not is_first_conn:
            metrics.reconnect_attempts += 1
            active_replay = ReplayCheck(
                client_id=client_id,
                since_seq=since,
                disconnect_at=conn_start,
                reconnect_at=conn_start,
            )
            metrics.replay_checks.append(active_replay)

        # Stay connected for 18-32s (6-10 balls) before simulating a disconnect
        stay_duration = rng.uniform(max(8.0, interval_seconds * 5), max(14.0, interval_seconds * 10))
        stay_deadline = time.perf_counter() + stay_duration

        try:
            async with websockets.connect(url, open_timeout=10, ping_interval=20, ping_timeout=20) as ws:
                if is_first_conn:
                    metrics.initial_connected = True
                    ready_event.set()
                    is_first_conn = False
                else:
                    metrics.reconnect_successes += 1

                while not stop_event.is_set() and time.perf_counter() < stay_deadline:
                    try:
                        raw = await asyncio.wait_for(ws.recv(), timeout=0.5)
                    except asyncio.TimeoutError:
                        continue
                    except websockets.ConnectionClosed:
                        if not stop_event.is_set():
                            metrics.exceptions.append("unexpected_close_during_churn")
                        break

                    recv_mono = time.perf_counter()
                    recv_wall = datetime.now(timezone.utc)
                    msg = json.loads(raw)
                    evt_type = str(msg.get("type", "unknown"))
                    metrics.total_messages += 1
                    metrics.event_counts[evt_type] += 1
                    if evt_type == "ball" and isinstance(msg.get("seq"), int):
                        seq = msg["seq"]
                        is_replay_evt = active_replay is not None and (recv_mono - conn_start) < 0.75
                        if active_replay is not None:
                            if active_replay.first_ball_seq is None:
                                active_replay.first_ball_seq = seq
                                active_replay.first_replay_latency_ms = (recv_mono - conn_start) * 1000.0
                            active_replay.seen_seqs.append(seq)
                        metrics.record_ball(
                            seq=seq,
                            created_at=msg.get("created_at"),
                            is_live=not is_replay_evt,
                            recv_wall=recv_wall,
                            recv_mono=recv_mono,
                            live_fanout=live_fanout,
                        )
                        since = max(since, seq)
        except Exception as exc:
            metrics.exceptions.append(f"{type(exc).__name__}: {exc}")
            if is_first_conn:
                ready_event.set()
                is_first_conn = False
            else:
                metrics.reconnect_failures += 1

        if stop_event.is_set():
            break

        # Pause long enough for 2-4 deliveries to happen while offline
        offline_s = rng.uniform(max(4.0, interval_seconds * 2.2), max(7.0, interval_seconds * 3.8))
        remaining = max(0.0, offline_s)
        offline_end = time.monotonic() + remaining
        while not stop_event.is_set() and time.monotonic() < offline_end:
            await asyncio.sleep(0.2)


# ---------------------------------------------------------------------------
# Benchmark orchestration
# ---------------------------------------------------------------------------

async def _run_benchmark(args: argparse.Namespace) -> int:
    if args.churn_clients >= args.clients:
        raise ValueError("--churn-clients must be strictly less than --clients")

    port = args.port or find_free_port()
    base_url = f"http://127.0.0.1:{port}"
    ws_base = f"ws://127.0.0.1:{port}"
    match_id = "demo"

    with tempfile.TemporaryDirectory(prefix="krikbuzz-bench-", ignore_cleanup_errors=True) as tmpdir:
        tmp_path = Path(tmpdir)
        db_file = tmp_path / "bench.sqlite3"
        db_url = f"sqlite:///{db_file.as_posix()}"
        server_log = tmp_path / "uvicorn.log"

        child_env = os.environ.copy()
        child_env.update(
            {
                "DATABASE_URL": db_url,
                "JWT_SECRET": secrets.token_urlsafe(32),
                "ENVIRONMENT": "benchmark",
                "GOOGLE_AI_ENABLED": "false",
                "GOOGLE_AI_API_KEY": "",
                "GROQ_API_KEY": "",
                "COMMENTARY_MODE": "off",
                "COMMENTARY_WORKER_ENABLED": "true",
                "SIMULATOR_ENABLED": "true",
                "SIMULATOR_INTERVAL_SECONDS": str(args.interval),
                "SIMULATOR_SEED": "42",
                "DEMO_MATCH_ID": match_id,
                "DEMO_MATCH_OVERS": "20",
                "WS_REQUIRE_AUTH": "false",
                "WS_MAX_PENDING_MESSAGES": "1000",
                "WS_SEND_TIMEOUT_SECONDS": "5.0",
            }
        )

        # 1. Apply Alembic migrations against isolated temp SQLite database
        print(f"[bench] Applying Alembic migrations to isolated DB ({db_file.name})...")
        mig = subprocess.run(
            [sys.executable, "-m", "alembic", "upgrade", "head"],
            cwd=str(BACKEND_DIR),
            env=child_env,
            capture_output=True,
            text=True,
            check=False,
        )
        if mig.returncode != 0:
            print(f"[bench] Alembic migration failed:\n{mig.stdout}\n{mig.stderr}", file=sys.stderr)
            return 1

        # 2. Spawn isolated single-worker Uvicorn server
        print(f"[bench] Starting isolated Uvicorn on 127.0.0.1:{port} (interval={args.interval}s)...")
        with open(server_log, "w", encoding="utf-8") as log_fh:
            server_proc = subprocess.Popen(
                [
                    sys.executable,
                    str(Path(__file__).resolve()),
                    "--_serve",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(port),
                    "--db-path",
                    str(db_file),
                ],
                cwd=str(BACKEND_DIR),
                env=child_env,
                stdout=log_fh,
                stderr=subprocess.STDOUT,
            )

            cpu_samples_pct: list[float] = []
            rss_samples_mb: list[float] = []
            stop_event = asyncio.Event()
            live_fanout: dict[int, list[float]] = defaultdict(list)

            try:
                await _wait_for_health(base_url, timeout=30.0)
                # Anchor baseline right before connecting clients so all 50 start from the same seq.
                baseline_balls = await _fetch_all_balls(base_url, match_id)
                initial_since = baseline_balls[-1]["seq"] if baseline_balls else 0
                print(f"[bench] Server healthy. Baseline seq={initial_since}. Connecting {args.clients} clients...")

                steady_count = args.clients - args.churn_clients
                all_metrics: list[ClientMetrics] = []
                ready_events: list[asyncio.Event] = []
                tasks: list[asyncio.Task[None]] = []

                for i in range(steady_count):
                    m = ClientMetrics(client_id=f"steady-{i:02d}", is_churn=False)
                    ev = asyncio.Event()
                    all_metrics.append(m)
                    ready_events.append(ev)
                    tasks.append(
                        asyncio.create_task(
                            _run_steady_client(
                                m.client_id, ws_base, match_id, initial_since, stop_event, m, ev, live_fanout
                            )
                        )
                    )

                for i in range(args.churn_clients):
                    m = ClientMetrics(client_id=f"churn-{i:02d}", is_churn=True)
                    ev = asyncio.Event()
                    all_metrics.append(m)
                    ready_events.append(ev)
                    tasks.append(
                        asyncio.create_task(
                            _run_churn_client(
                                m.client_id,
                                ws_base,
                                match_id,
                                initial_since,
                                stop_event,
                                m,
                                ev,
                                live_fanout,
                                args.interval,
                                rng_seed=1000 + i,
                            )
                        )
                    )

                await asyncio.wait_for(
                    asyncio.gather(*(e.wait() for e in ready_events)), timeout=20.0
                )
                connected_ok = sum(1 for m in all_metrics if m.initial_connected)
                print(
                    f"[bench] Initial connections: {connected_ok}/{args.clients} "
                    f"({steady_count} steady, {args.churn_clients} churning). "
                    f"Running for {args.duration:.0f}s..."
                )

                # Resource sampler loop
                prev_sample = _sample_process(server_proc.pid)
                prev_wall = time.monotonic()
                if prev_sample is not None:
                    rss_samples_mb.append(prev_sample[1])

                bench_start = time.monotonic()
                bench_end = bench_start + args.duration
                next_progress = bench_start + min(30.0, max(5.0, args.duration / 4))

                while time.monotonic() < bench_end:
                    await asyncio.sleep(min(5.0, max(0.2, bench_end - time.monotonic())))
                    now_wall = time.monotonic()
                    cur_sample = _sample_process(server_proc.pid)
                    if cur_sample is not None:
                        rss_samples_mb.append(cur_sample[1])
                        if prev_sample is not None and (now_wall - prev_wall) > 0:
                            delta_cpu = cur_sample[0] - prev_sample[0]
                            delta_wall = now_wall - prev_wall
                            cpu_samples_pct.append(max(0.0, (delta_cpu / delta_wall) * 100.0))
                        prev_sample = cur_sample
                        prev_wall = now_wall

                    if now_wall >= next_progress:
                        elapsed = now_wall - bench_start
                        steady_max = max((m._last_seq for m in all_metrics if not m.is_churn), default=0)
                        total_msgs = sum(m.total_messages for m in all_metrics)
                        print(
                            f"[bench] t={elapsed:5.0f}s | max_seq={steady_max} | "
                            f"total_msgs={total_msgs} | rss={rss_samples_mb[-1] if rss_samples_mb else 0:.1f} MB"
                        )
                        next_progress = now_wall + 30.0

                # Allow final in-flight deliveries to drain across all clients
                await asyncio.sleep(0.3)
                final_balls = await _fetch_all_balls(base_url, match_id)
                authoritative_seqs = [
                    b["seq"] for b in final_balls if b["seq"] > initial_since
                ]
                await asyncio.sleep(1.5)
                stop_event.set()
                await asyncio.gather(*tasks, return_exceptions=True)
                total_duration_s = time.monotonic() - bench_start
            finally:
                stop_event.set()
                _terminate_process_tree(server_proc)
                # Brief pause on Windows so SQLite WAL handles release before temp dir cleanup
                await asyncio.sleep(0.3)

        # 3. Inspect server log for exceptions/errors
        log_text = server_log.read_text(encoding="utf-8", errors="replace") if server_log.exists() else ""
        server_error_lines = [
            line.strip()
            for line in log_text.splitlines()
            if any(tok in line for tok in ("ERROR", "CRITICAL", "Traceback (most recent call last)"))
        ]

        # 4. Evaluate accuracy, latency, replay, and throughput
        expected_set = set(authoritative_seqs)
        expected_count = len(authoritative_seqs)

        steady_metrics = [m for m in all_metrics if not m.is_churn]
        churn_metrics = [m for m in all_metrics if m.is_churn]

        # For each steady client, check seq coverage up to that client's final observed seq
        # AND against all authoritative seqs committed strictly before the drain window.
        steady_missing_total = 0
        steady_delivered_total = 0
        steady_expected_total = 0
        for m in steady_metrics:
            got_set = set(m.ball_seqs) & expected_set
            steady_delivered_total += len(got_set)
            steady_expected_total += expected_count
            missing = expected_set - set(m.ball_seqs)
            steady_missing_total += len(missing)

        total_duplicates = sum(len(m.duplicate_seqs) for m in all_metrics)
        total_out_of_order = sum(len(m.out_of_order_pairs) for m in all_metrics)
        total_client_exceptions = sum(len(m.exceptions) for m in all_metrics)

        # Validate every replay check (strict ascending, no gap, no dup across replay->live)
        replay_checks_total = 0
        replay_checks_ok = 0
        replay_latencies_ms: list[float] = []
        replay_failures: list[str] = []
        for m in churn_metrics:
            for chk in m.replay_checks:
                replay_checks_total += 1
                if not chk.seen_seqs:
                    # Reconnect happened right as test ended without new balls — verify against DB
                    missing_after = [s for s in authoritative_seqs if s > chk.since_seq]
                    if not missing_after:
                        chk.ok = True
                        replay_checks_ok += 1
                    else:
                        chk.ok = False
                        chk.reason = f"no balls received after since={chk.since_seq} (missed {missing_after[:5]})"
                        replay_failures.append(f"{chk.client_id}: {chk.reason}")
                    continue

                if chk.first_replay_latency_ms is not None:
                    replay_latencies_ms.append(chk.first_replay_latency_ms)

                # Must start strictly at since + 1 (or next authoritative seq > since) and stay strictly ascending + contiguous
                auth_max = authoritative_seqs[-1] if authoritative_seqs else 0
                bounded_seen = [s for s in chk.seen_seqs if s <= auth_max]
                expected_after = [s for s in authoritative_seqs if s > chk.since_seq]
                expected_slice = expected_after[: len(bounded_seen)]
                if bounded_seen == expected_slice and chk.seen_seqs == sorted(set(chk.seen_seqs)):
                    chk.ok = True
                    replay_checks_ok += 1
                else:
                    chk.ok = False
                    chk.reason = (
                        f"since={chk.since_seq}: expected {expected_slice[:5]}..{expected_slice[-2:]} "
                        f"got {bounded_seen[:5]}..{bounded_seen[-2:]}"
                    )
                    replay_failures.append(f"{chk.client_id}: {chk.reason}")

        # Latency metrics
        all_persist_to_recv_ms = [v for m in all_metrics for v in m.persist_to_recv_ms]
        fanout_spreads_ms: list[float] = []
        for seq, times in live_fanout.items():
            if len(times) >= steady_count and len(times) > 1:
                fanout_spreads_ms.append((max(times) - min(times)) * 1000.0)

        # Event counts & throughput
        event_breakdown: Counter[str] = Counter()
        for m in all_metrics:
            event_breakdown.update(m.event_counts)
        total_messages = sum(m.total_messages for m in all_metrics)
        total_balls_delivered = sum(len(m.ball_seqs) for m in all_metrics)

        total_reconnect_attempts = sum(m.reconnect_attempts for m in churn_metrics)
        total_reconnect_successes = sum(m.reconnect_successes for m in churn_metrics)
        total_reconnect_failures = sum(m.reconnect_failures for m in churn_metrics)

        steady_delivery_rate = (
            (steady_delivered_total / steady_expected_total) * 100.0
            if steady_expected_total > 0
            else 0.0
        )
        reconnect_rate = (
            (total_reconnect_successes / total_reconnect_attempts) * 100.0
            if total_reconnect_attempts > 0
            else 100.0
        )
        replay_rate = (
            (replay_checks_ok / replay_checks_total) * 100.0
            if replay_checks_total > 0
            else 100.0
        )

        # Automated assertions
        assertions: list[tuple[str, bool, str]] = [
            (
                "all_initial_connections_succeeded",
                connected_ok == args.clients,
                f"{connected_ok}/{args.clients}",
            ),
            (
                "zero_missing_steady_ball_events",
                steady_missing_total == 0,
                f"missing={steady_missing_total}",
            ),
            (
                "zero_duplicate_ball_events",
                total_duplicates == 0,
                f"duplicates={total_duplicates}",
            ),
            (
                "zero_out_of_order_ball_events",
                total_out_of_order == 0,
                f"out_of_order={total_out_of_order}",
            ),
            (
                "reconnection_success_100_pct",
                total_reconnect_failures == 0 and total_reconnect_successes == total_reconnect_attempts,
                f"{total_reconnect_successes}/{total_reconnect_attempts}",
            ),
            (
                "replay_recovery_100_pct",
                replay_checks_ok == replay_checks_total,
                f"{replay_checks_ok}/{replay_checks_total}",
            ),
            (
                "zero_client_exceptions",
                total_client_exceptions == 0,
                f"exceptions={total_client_exceptions}",
            ),
            (
                "zero_server_errors",
                len(server_error_lines) == 0,
                f"server_errors={len(server_error_lines)}",
            ),
            (
                "authoritative_balls_observed",
                expected_count > 0,
                f"balls={expected_count}",
            ),
        ]

        all_passed = all(ok for _, ok, _ in assertions)

        summary: dict[str, Any] = {
            "timestamp_utc": datetime.now(timezone.utc).isoformat(),
            "environment": {
                "platform": sys.platform,
                "python": sys.version.split()[0],
                "database": "isolated temporary SQLite (WAL mode)",
                "ai_providers": "disabled (COMMENTARY_MODE=off, deterministic fallback)",
                "workers": 1,
                "host": "127.0.0.1 (loopback)",
                "simulator_interval_seconds": args.interval,
            },
            "config": {
                "total_clients": args.clients,
                "steady_clients": steady_count,
                "churn_clients": args.churn_clients,
                "target_duration_seconds": args.duration,
                "actual_duration_seconds": round(total_duration_s, 2),
                "initial_since_seq": initial_since,
                "authoritative_balls_generated": expected_count,
                "final_seq": authoritative_seqs[-1] if authoritative_seqs else initial_since,
            },
            "connections_and_delivery": {
                "successful_initial_connections": connected_ok,
                "total_clients": args.clients,
                "steady_delivery_success_rate_pct": round(steady_delivery_rate, 3),
                "steady_expected_deliveries": steady_expected_total,
                "steady_received_deliveries": steady_delivered_total,
                "missing_steady_ball_events": steady_missing_total,
                "duplicate_ball_events": total_duplicates,
                "out_of_order_ball_events": total_out_of_order,
                "total_ball_events_delivered": total_balls_delivered,
                "total_ws_messages_delivered": total_messages,
                "event_type_breakdown": dict(sorted(event_breakdown.items())),
                "throughput_ws_msgs_per_sec": round(total_messages / total_duration_s, 2) if total_duration_s > 0 else 0.0,
                "throughput_ball_events_per_sec": round(total_balls_delivered / total_duration_s, 2) if total_duration_s > 0 else 0.0,
            },
            "latency_ms": {
                "persist_to_client_receive": {
                    "note": "Client receive UTC minus server ball.created_at UTC (includes DB persist/commit, hub publish, and loopback WS transfer).",
                    "samples": len(all_persist_to_recv_ms),
                    "p50": round(percentile(all_persist_to_recv_ms, 50), 2),
                    "p95": round(percentile(all_persist_to_recv_ms, 95), 2),
                    "p99": round(percentile(all_persist_to_recv_ms, 99), 2),
                    "max": round(max(all_persist_to_recv_ms), 2) if all_persist_to_recv_ms else 0.0,
                    "mean": round(sum(all_persist_to_recv_ms) / len(all_persist_to_recv_ms), 2) if all_persist_to_recv_ms else 0.0,
                },
                "hub_fanout_spread": {
                    "note": "Time between first and last steady client receiving the same seq (isolates WS hub fan-out + loopback send).",
                    "samples": len(fanout_spreads_ms),
                    "p50": round(percentile(fanout_spreads_ms, 50), 2),
                    "p95": round(percentile(fanout_spreads_ms, 95), 2),
                    "p99": round(percentile(fanout_spreads_ms, 99), 2),
                    "max": round(max(fanout_spreads_ms), 2) if fanout_spreads_ms else 0.0,
                },
                "reconnect_first_replay_ball": {
                    "note": "Elapsed time from client reconnect start to receiving the first replayed ball.",
                    "samples": len(replay_latencies_ms),
                    "p50": round(percentile(replay_latencies_ms, 50), 2),
                    "p95": round(percentile(replay_latencies_ms, 95), 2),
                    "p99": round(percentile(replay_latencies_ms, 99), 2),
                    "max": round(max(replay_latencies_ms), 2) if replay_latencies_ms else 0.0,
                },
            },
            "reconnection_and_replay": {
                "reconnect_attempts": total_reconnect_attempts,
                "reconnect_successes": total_reconnect_successes,
                "reconnect_failures": total_reconnect_failures,
                "reconnect_success_rate_pct": round(reconnect_rate, 3),
                "replay_checks_total": replay_checks_total,
                "replay_checks_passed": replay_checks_ok,
                "replay_recovery_success_rate_pct": round(replay_rate, 3),
                "replay_failures_sample": replay_failures[:10],
            },
            "server_resources": {
                "cpu_samples": len(cpu_samples_pct),
                "cpu_pct_avg": round(sum(cpu_samples_pct) / len(cpu_samples_pct), 2) if cpu_samples_pct else None,
                "cpu_pct_peak": round(max(cpu_samples_pct), 2) if cpu_samples_pct else None,
                "rss_samples": len(rss_samples_mb),
                "rss_mb_initial": round(rss_samples_mb[0], 2) if rss_samples_mb else None,
                "rss_mb_avg": round(sum(rss_samples_mb) / len(rss_samples_mb), 2) if rss_samples_mb else None,
                "rss_mb_peak": round(max(rss_samples_mb), 2) if rss_samples_mb else None,
                "rss_mb_final": round(rss_samples_mb[-1], 2) if rss_samples_mb else None,
            },
            "errors": {
                "client_exceptions": total_client_exceptions,
                "client_exception_samples": [
                    f"{m.client_id}: {e}" for m in all_metrics for e in m.exceptions
                ][:10],
                "server_error_lines": len(server_error_lines),
                "server_error_samples": server_error_lines[:10],
            },
            "assertions": [
                {"name": name, "passed": ok, "detail": detail}
                for name, ok, detail in assertions
            ],
            "passed": all_passed,
        }

        if args.json_out:
            out_path = Path(args.json_out)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")

        print("\n=== KRIKBUZZ LIVE 50-CLIENT BENCHMARK SUMMARY ===")
        print(json.dumps(summary, indent=2))
        print(f"\nRESULT: {'PASS' if all_passed else 'FAIL'}")
        return 0 if all_passed else 1


def main() -> int:
    parser = argparse.ArgumentParser(description="Krikbuzz Live concurrent WebSocket benchmark")
    parser.add_argument("--clients", type=int, default=50)
    parser.add_argument("--churn-clients", type=int, default=15)
    parser.add_argument("--duration", type=float, default=300.0, help="Sustained duration in seconds (default 300)")
    parser.add_argument("--interval", type=float, default=3.0, help="Simulator interval in seconds (default 3.0)")
    parser.add_argument("--port", type=int, default=0, help="Local port (0 = auto-select free port)")
    parser.add_argument("--json-out", type=str, default="", help="Optional path to save JSON summary")
    # Internal server launcher flags
    parser.add_argument("--_serve", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--host", type=str, default="127.0.0.1", help=argparse.SUPPRESS)
    parser.add_argument("--db-path", type=str, default="", help=argparse.SUPPRESS)
    args = parser.parse_args()

    if args._serve:
        _run_isolated_server(args.host, args.port, args.db_path)
        return 0

    return asyncio.run(_run_benchmark(args))


if __name__ == "__main__":
    raise SystemExit(main())
