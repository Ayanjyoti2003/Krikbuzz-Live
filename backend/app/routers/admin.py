"""Read-only administrative observability endpoints for the AI gateway.

All metrics exposed here are process-local, in-memory snapshots that reset on
server restart and represent only the current worker process.
"""

from __future__ import annotations

import logging
import re
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.config import settings
from app.core.runtime import (
    ai_gateway as default_ai_gateway,
    commentary_worker as default_commentary_worker,
)
from app.core.security import require_admin
from app.models.user import User

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/api/admin",
    tags=["Admin"],
)

_PROCESS_NOTES = (
    "In-memory quota, circuit-breaker, usage, and commentary queue counters "
    "reflect only the current process and reset on server restart."
)

# Exact lowercase keys that must never leave this endpoint (avoids false hits
# on legitimate counter names like input_tokens / total_tokens / tokens_used_day).
_FORBIDDEN_KEYS = frozenset(
    {
        "api_key",
        "apikey",
        "google_ai_api_key",
        "groq_api_key",
        "secret",
        "jwt_secret",
        "password",
        "password_hash",
        "jwt",
        "access_token",
        "refresh_token",
        "token",
        "authorization",
        "cookie",
        "set-cookie",
        "database_url",
        "db_url",
        "dsn",
        "connection_string",
        "prompt",
        "system_prompt",
        "user_prompt",
        "question",
        "user_question",
        "message",
        "chat_message",
        "email",
        "user_email",
        "raw_error",
        "traceback",
        "stack_trace",
        "env",
    }
)

_SECRET_VALUE_PATTERNS = (
    re.compile(r"AIza[0-9A-Za-z\-_]{16,}"),
    re.compile(r"gsk_[0-9A-Za-z]{16,}"),
    re.compile(r"eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+"),
    re.compile(r"(?:postgres(?:ql)?(?:\+\w+)?|mysql|sqlite|mongodb)://\S+", re.IGNORECASE),
    re.compile(r"key=[0-9A-Za-z\-_]{10,}", re.IGNORECASE),
    re.compile(r"Bearer\s+[A-Za-z0-9\-_\.=]+", re.IGNORECASE),
)

_SENSITIVE_RUNTIME_VALUES = tuple(
    val
    for val in (
        settings.GOOGLE_AI_API_KEY,
        settings.GROQ_API_KEY,
        settings.JWT_SECRET,
        settings.DATABASE_URL,
    )
    if val and len(val) >= 6
)


def _sanitize_string(value: str) -> str:
    cleaned = value
    for secret in _SENSITIVE_RUNTIME_VALUES:
        if secret in cleaned:
            cleaned = cleaned.replace(secret, "[REDACTED]")
    for pattern in _SECRET_VALUE_PATTERNS:
        cleaned = pattern.sub("[REDACTED]", cleaned)
    return cleaned


def _sanitize_value(value: Any) -> Any:
    if isinstance(value, dict):
        sanitized: dict[str, Any] = {}
        for k, v in value.items():
            key_str = str(k)
            if key_str.lower() in _FORBIDDEN_KEYS:
                continue
            sanitized[key_str] = _sanitize_value(v)
        return sanitized
    if isinstance(value, list):
        return [_sanitize_value(item) for item in value]
    if isinstance(value, tuple):
        return [_sanitize_value(item) for item in value]
    if isinstance(value, str):
        return _sanitize_string(value)
    if isinstance(value, (bool, int, float)) or value is None:
        return value
    return _sanitize_string(str(value))


def _build_gateway_section(gateway: Any) -> dict[str, Any]:
    if gateway is None:
        return {
            "gateway": {
                "initialized": False,
                "available": False,
                "providers": {},
                "routes": {},
                "commentary_dedup_cache_size": None,
            },
            "model_health": [],
            "quotas": {},
            "usage": {
                "storage": "unavailable",
                "metrics": {},
                "commentary_counters": {},
            },
        }

    if hasattr(gateway, "get_admin_status_snapshot"):
        raw = gateway.get_admin_status_snapshot()
    elif hasattr(gateway, "get_status_summary"):
        summary = gateway.get_status_summary() or {}
        providers = summary.get("providers") or {}
        routes_raw = summary.get("routes") or {}
        routes_out = {
            task: {
                "primary": chain[0] if chain else None,
                "fallback": chain[1:] if len(chain) > 1 else [],
                "chain": chain,
            }
            for task, chain in routes_raw.items()
            if isinstance(chain, list)
        }
        raw = {
            "gateway": {
                "initialized": True,
                "available": any(
                    bool(p.get("configured"))
                    for p in providers.values()
                    if isinstance(p, dict)
                ),
                "providers": {
                    name: {"configured": bool(p.get("configured"))}
                    for name, p in providers.items()
                    if isinstance(p, dict)
                },
                "routes": routes_out,
                "commentary_dedup_cache_size": summary.get("commentary_dedup_cache_size"),
            },
            "model_health": [],
            "quotas": summary.get("quotas") or {},
            "usage": summary.get("usage")
            or {"storage": "unknown", "metrics": {}, "commentary_counters": {}},
        }
    else:
        raw = {}

    if not isinstance(raw, dict):
        raw = {}

    gw_info = raw.get("gateway") if isinstance(raw.get("gateway"), dict) else {}
    usage_info = raw.get("usage") if isinstance(raw.get("usage"), dict) else {}

    return {
        "gateway": {
            "initialized": bool(gw_info.get("initialized", True)),
            "available": bool(gw_info.get("available", False)),
            "providers": gw_info.get("providers")
            if isinstance(gw_info.get("providers"), dict)
            else {},
            "routes": gw_info.get("routes")
            if isinstance(gw_info.get("routes"), dict)
            else {},
            "commentary_dedup_cache_size": gw_info.get("commentary_dedup_cache_size"),
        },
        "model_health": raw.get("model_health")
        if isinstance(raw.get("model_health"), list)
        else [],
        "quotas": raw.get("quotas") if isinstance(raw.get("quotas"), dict) else {},
        "usage": {
            "storage": usage_info.get("storage", "in_memory_single_process"),
            "metrics": usage_info.get("metrics")
            if isinstance(usage_info.get("metrics"), dict)
            else {},
            "commentary_counters": usage_info.get("commentary_counters")
            if isinstance(usage_info.get("commentary_counters"), dict)
            else {},
        },
    }


def _build_commentary_queue_section(worker: Any) -> dict[str, Any]:
    if worker is None:
        return {
            "available": False,
            "worker_running": None,
            "status": "unavailable",
            "mode": None,
            "depth": None,
            "capacity": None,
            "enqueued": None,
            "processed": None,
            "dropped": None,
            "evicted": None,
            "deduplicated": None,
            "priority_distribution": {},
        }

    stats: dict[str, Any] = {}
    if hasattr(worker, "queue_stats"):
        raw_stats = worker.queue_stats()
        if isinstance(raw_stats, dict):
            stats = raw_stats

    running = stats.get("worker_running")
    if running is None and hasattr(worker, "is_running"):
        running = bool(worker.is_running)

    if isinstance(running, bool):
        worker_status = "running" if running else "stopped"
    else:
        worker_status = str(stats.get("status") or "unknown")

    depth = stats.get("depth") if "depth" in stats else stats.get("size")
    capacity = stats.get("capacity") if "capacity" in stats else stats.get("maxsize")
    priority_dist = (
        stats.get("priority_distribution")
        if isinstance(stats.get("priority_distribution"), dict)
        else {}
    )

    return {
        "available": True,
        "worker_running": running if isinstance(running, bool) else None,
        "status": worker_status,
        "mode": stats.get("mode"),
        "depth": depth,
        "capacity": capacity,
        "enqueued": stats.get("enqueued"),
        "processed": stats.get("processed"),
        "dropped": stats.get("dropped"),
        "evicted": stats.get("evicted"),
        "deduplicated": stats.get("deduplicated"),
        "priority_distribution": priority_dist,
    }


@router.get("/ai/status")
def get_admin_ai_status(
    request: Request,
    _admin: User = Depends(require_admin),
) -> dict[str, Any]:
    """Return a read-only, sanitized operational snapshot of the AI subsystem."""
    try:
        gateway = getattr(request.app.state, "ai_gateway", default_ai_gateway)
        worker = getattr(request.app.state, "commentary_worker", default_commentary_worker)

        gateway_section = _build_gateway_section(gateway)
        queue_section = _build_commentary_queue_section(worker)

        payload = {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "process_scope": "single_process_in_memory",
            "notes": _PROCESS_NOTES,
            **gateway_section,
            "commentary_queue": queue_section,
        }
        return _sanitize_value(payload)
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Admin AI status collection error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Unable to collect AI status",
        )
