# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""Canonical SHA-256 hashing & baseline conversion matching src/hashing.ts bit-for-bit."""

from __future__ import annotations

import hashlib
import json
from typing import Any, Callable, Iterable, Optional

DEFAULT_TGN_ANALYSIS_KEYS: frozenset[str] = frozenset(
    {
        "alternativeLines",
        "alternative_lines",
        "calls_annotations",
        "callAnnotations",
        "tricks_annotations",
        "tricksAnnotations",
        "playAnnotations",
        "annotations",
        "notes",
        "tags",
        "phaseNumber",
        "phase_number",
    }
)


def stable_stringify(value: Any) -> str:
    """Deterministic JSON stringifier with sorted keys matching JS JSON.stringify."""
    if isinstance(value, list):
        return "[" + ",".join(stable_stringify(v) for v in value) + "]"
    if isinstance(value, dict):
        items = sorted(value.items(), key=lambda kv: str(kv[0]))
        return "{" + ",".join(
            f"{json.dumps(str(k), ensure_ascii=False)}:{stable_stringify(v)}"
            for k, v in items
        ) + "}"
    if isinstance(value, float) and not isinstance(value, bool) and value.is_integer():
        return json.dumps(int(value), ensure_ascii=False)
    return json.dumps(value, ensure_ascii=False)


def is_empty_structure(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, list):
        return len(value) == 0 or all(is_empty_structure(v) for v in value)
    if isinstance(value, dict):
        return len(value) == 0 or all(is_empty_structure(v) for v in value.values())
    return False


def strip_phase_numbers(value: Any) -> Any:
    if isinstance(value, list):
        return [strip_phase_numbers(v) for v in value]
    if isinstance(value, dict):
        stripped: dict[str, Any] = {}
        for key, child in value.items():
            if key in ("phaseNumber", "phase_number"):
                continue
            proc = (
                ["Pass" if c == "p" else ("Order" if c == "o" else c) for c in child]
                if key == "calls" and isinstance(child, list)
                else child
            )
            sc = strip_phase_numbers(proc)
            if isinstance(sc, list) and (len(sc) == 0 or all(is_empty_structure(x) for x in sc)):
                continue
            if isinstance(sc, dict) and len(sc) == 0:
                continue
            stripped[key] = sc
        return stripped
    return value


def convert_to_baseline_game(
    value: Any,
    analysis_keys: Optional[Iterable[str]] = None,
) -> Any:
    key_set = DEFAULT_TGN_ANALYSIS_KEYS if analysis_keys is None else frozenset(analysis_keys)
    if isinstance(value, list):
        return [convert_to_baseline_game(item, key_set) for item in value]
    if isinstance(value, dict):
        stripped: dict[str, Any] = {}
        for key, child in value.items():
            if key in ("phaseNumber", "phase_number") or key in key_set:
                continue
            proc = (
                ["Pass" if c == "p" else ("Order" if c == "o" else c) for c in child]
                if key == "calls" and isinstance(child, list)
                else child
            )
            sc = convert_to_baseline_game(proc, key_set)
            if isinstance(sc, list) and (len(sc) == 0 or all(is_empty_structure(x) for x in sc)):
                continue
            if isinstance(sc, dict) and len(sc) == 0:
                continue
            stripped[key] = sc
        return stripped
    return value


def _sha256_hex(message: str) -> str:
    return hashlib.sha256(message.encode("utf-8")).hexdigest()


def hash_game(game_obj: Any) -> str:
    return _sha256_hex(stable_stringify(strip_phase_numbers(game_obj)))


def hash_baseline_game(
    game_obj: Any,
    converter: Callable[[Any], Any] = convert_to_baseline_game,
) -> str:
    return _sha256_hex(stable_stringify(converter(game_obj)))


hash_full_game = hash_game
hash_egn = hash_game
hash_full_egn = hash_game
hash_baseline_egn = hash_baseline_game
convert_to_baseline_egn = convert_to_baseline_game
