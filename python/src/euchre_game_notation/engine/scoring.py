# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""EGN scoring engine."""

from __future__ import annotations

import copy
from typing import Any, Optional

from ..bitpacker import unpack_deal
from .rules import compile_deal_steps


def calculate_deal_score_change(
    deal: dict[str, Any] | str,
    metadata: Optional[dict[str, Any]] = None,
    deal_index: int = 0,
) -> tuple[int, int]:
    unpacked = unpack_deal(deal, deal_index) if isinstance(deal, str) else deal
    steps = compile_deal_steps(unpacked, metadata or {})
    if steps and "scoreChange" in steps[0]:
        sc = steps[0]["scoreChange"]
        return int(sc[0]), int(sc[1])
    return (0, 0)


def calculate_final_score(egn: dict[str, Any]) -> tuple[int, int]:
    meta = egn.get("metadata") or {}
    init_score = meta.get("initialScore")
    if isinstance(init_score, list) and len(init_score) == 2:
        t0, t1 = int(init_score[0]), int(init_score[1])
    else:
        t0, t1 = 0, 0

    for idx, deal in enumerate(egn.get("deals") or []):
        d0, d1 = calculate_deal_score_change(deal, meta, idx)
        t0 += d0
        t1 += d1
    return (t0, t1)


def add_final_score_to_egn(egn: dict[str, Any]) -> dict[str, Any]:
    cloned = copy.deepcopy(egn)
    if not cloned.get("metadata"):
        raise ValueError("Cannot add finalScore: EGN file is missing metadata object.")
    s0, s1 = calculate_final_score(cloned)
    cloned["metadata"]["finalScore"] = [s0, s1]
    return cloned
