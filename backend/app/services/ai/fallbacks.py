"""Centralized deterministic fallbacks shared across AI features."""

from __future__ import annotations

from app.services.ask_service import _deterministic_grounded_fallback as build_grounded_ask_fallback
from app.services.commentary_worker import build_fallback_commentary

__all__ = [
    "build_fallback_commentary",
    "build_grounded_ask_fallback",
]
