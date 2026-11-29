# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""EMN match scoring, combining, and extraction utilities."""

from __future__ import annotations

import copy
import json
import math
from datetime import datetime, timezone
from typing import Any, Optional

from ..engine.scoring import calculate_final_score
from .version import EMN_SCHEMA_VERSION


def calculate_emn_scores(emn_input: dict[str, Any] | str) -> dict[str, Any]:
    emn = json.loads(emn_input) if isinstance(emn_input, str) else emn_input
    if not isinstance(emn, dict):
        raise ValueError("Invalid EMN input: expected a dict or JSON string.")

    meta = emn.get("metadata") or {}
    master_players = meta.get("players") or []
    teams = meta.get("teams") or []
    match_format = meta.get("matchFormat") or {}
    format_type = match_format.get("type", "BEST_OF_N")
    target = match_format.get("target")

    scores: dict[str, int | float] = {p["id"]: 0 for p in master_players if isinstance(p, dict) and p.get("id")}
    team_scores: dict[str, int | float] = {t["id"]: 0 for t in teams if isinstance(t, dict) and t.get("id")}
    game_scores: list[dict[str, Any]] = []
    games = emn.get("games") or []

    for idx, game in enumerate(games):
        game_index = game["gameIndex"] if isinstance(game.get("gameIndex"), int) else idx
        seat_players = game.get("playersOverride") or [
            master_players[s]["id"] if s < len(master_players) else f"p-0{s + 1}"
            for s in range(4)
        ]
        for pid in seat_players:
            if pid and pid not in scores:
                scores[pid] = 0

        final_score = [0, 0]
        gd = game.get("gameData")
        if isinstance(gd, dict):
            gd_meta = gd.get("metadata") or {}
            fs = gd_meta.get("finalScore")
            if isinstance(fs, list) and len(fs) == 2 and all(isinstance(x, (int, float)) for x in fs):
                final_score = [int(fs[0]), int(fs[1])]
            elif isinstance(gd.get("deals"), list) and len(gd["deals"]) > 0:
                try:
                    s0, s1 = calculate_final_score(gd)
                    final_score = [s0, s1]
                except Exception:
                    final_score = [0, 0]

        ruleset = (gd.get("metadata") or {}).get("ruleset") if isinstance(gd, dict) else None
        is_num_deals = bool(
            format_type in ("PROGRESSIVE", "DUPLICATE")
            or (isinstance(ruleset, dict) and isinstance(ruleset.get("num_deals"), int) and ruleset["num_deals"] > 0)
        )

        t0, t1 = final_score[0], final_score[1]
        winner_seats: list[int] = []
        winning_pids: list[str] = []
        if t0 > t1:
            winner_seats = [0, 2]
            winning_pids = [p for p in (seat_players[0], seat_players[2]) if p]
        elif t1 > t0:
            winner_seats = [1, 3]
            winning_pids = [p for p in (seat_players[1], seat_players[3]) if p]

        if is_num_deals:
            for s, pts in ((0, t0), (2, t0), (1, t1), (3, t1)):
                if seat_players[s]:
                    scores[seat_players[s]] = scores.get(seat_players[s], 0) + pts
            for t in teams:
                pids = t.get("playerIds") or []
                if pids:
                    if seat_players[0] in pids or seat_players[2] in pids:
                        team_scores[t["id"]] = team_scores.get(t["id"], 0) + t0
                    if seat_players[1] in pids or seat_players[3] in pids:
                        team_scores[t["id"]] = team_scores.get(t["id"], 0) + t1
        else:
            if t0 > t1:
                for s in (0, 2):
                    if seat_players[s]:
                        scores[seat_players[s]] = scores.get(seat_players[s], 0) + 1
            elif t1 > t0:
                for s in (1, 3):
                    if seat_players[s]:
                        scores[seat_players[s]] = scores.get(seat_players[s], 0) + 1
            for t in teams:
                pids = t.get("playerIds") or []
                if pids:
                    has_t0 = seat_players[0] in pids or seat_players[2] in pids
                    has_t1 = seat_players[1] in pids or seat_players[3] in pids
                    if has_t0 and t0 > t1:
                        team_scores[t["id"]] = team_scores.get(t["id"], 0) + 1
                    elif has_t1 and t1 > t0:
                        team_scores[t["id"]] = team_scores.get(t["id"], 0) + 1

        game_scores.append(
            {
                "gameIndex": game_index,
                "finalScore": final_score,
                "winnerSeats": winner_seats,
                "winningPlayerIds": winning_pids,
            }
        )

    max_score = max(scores.values()) if scores else 0
    winners = [pid for pid, sc in scores.items() if sc == max_score] if max_score > 0 else []
    status = "COMPLETED" if games and winners else "IN_PROGRESS"

    if target and target > 0:
        if format_type == "BEST_OF_N":
            wins_needed = math.ceil(target / 2)
            status = (
                "COMPLETED"
                if any(scores[w] >= wins_needed for w in winners) or len(games) >= target
                else "IN_PROGRESS"
            )
        elif format_type == "TARGET_SCORE":
            status = "COMPLETED" if any(scores[w] >= target for w in winners) else "IN_PROGRESS"
        elif format_type == "DUPLICATE":
            deals_count = sum(len((g.get("gameData") or {}).get("deals") or []) for g in games)
            if deals_count > 0:
                completed = (
                    all(len((g.get("gameData") or {}).get("deals") or []) >= target for g in games)
                    or deals_count >= target
                )
                status = "COMPLETED" if completed else "IN_PROGRESS"

    result: dict[str, Any] = {
        "status": status,
        "winner": winners,
        "scores": scores,
        "gameScores": game_scores,
    }
    if teams:
        result["teamScores"] = team_scores
    return result


def add_scores_to_emn(emn: dict[str, Any]) -> dict[str, Any]:
    cloned = copy.deepcopy(emn)
    if not cloned.get("metadata"):
        raise ValueError("Cannot add scores: EMN file is missing metadata object.")
    calc = calculate_emn_scores(cloned)
    cloned["metadata"]["result"] = {
        "status": calc["status"],
        "winner": calc["winner"],
        "scores": calc["scores"],
    }
    return cloned


def extract_egn_from_emn(emn_file: dict[str, Any], game_index: int) -> dict[str, Any]:
    games = emn_file.get("games") or []
    entry = next((g for g in games if g.get("gameIndex") == game_index), None)
    if entry is None:
        if 0 <= game_index < len(games):
            entry = games[game_index]
        else:
            raise IndexError(f"Game index {game_index} not found in EMN file.")
    egn = copy.deepcopy(entry["gameData"])
    player_map = {
        p["id"]: p.get("name", p["id"])
        for p in ((emn_file.get("metadata") or {}).get("players") or [])
        if isinstance(p, dict) and p.get("id")
    }
    egn.setdefault("metadata", {})["players"] = [
        player_map.get(pid, pid) for pid in entry.get("playersOverride") or []
    ]
    return egn


def extract_all_egns_from_emn(emn_file: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        extract_egn_from_emn(emn_file, g.get("gameIndex", idx))
        for idx, g in enumerate(emn_file.get("games") or [])
    ]


def combine_egn_to_emn(
    egn_files: list[dict[str, Any]],
    *,
    format: str = "BEST_OF_N",
    target: Optional[int] = None,
    parameters: Optional[dict[str, str]] = None,
    title: str = "Combined Euchre Match",
    description: Optional[str] = None,
) -> dict[str, Any]:
    master_players: list[dict[str, Any]] = []
    key_to_id: dict[str, str] = {}

    def _player_key(p: Any) -> tuple[str, str, dict[str, Any]]:
        if isinstance(p, str):
            return p, p.strip().lower(), {"name": p}
        pids = p.get("playerIds") or []
        if pids:
            k = f"{pids[0]['source'].strip().lower()}:{pids[0]['id'].strip().lower()}"
        else:
            k = p.get("name", "").strip().lower()
        return p.get("name", ""), k, p

    for egn in egn_files:
        for p in ((egn.get("metadata") or {}).get("players") or []):
            name, key, pobj = _player_key(p)
            if key not in key_to_id:
                pid = f"p-{len(master_players) + 1:02d}"
                key_to_id[key] = pid
                master_players.append(
                    {
                        "id": pid,
                        "name": name,
                        "playerIds": pobj.get("playerIds") or [{"id": pid, "source": "emn-combine"}],
                    }
                )

    games: list[dict[str, Any]] = []
    for idx, egn in enumerate(egn_files):
        gp = (egn.get("metadata") or {}).get("players") or []
        seats: list[str] = []
        for s in range(4):
            if s < len(gp):
                _, k, _ = _player_key(gp[s])
                seats.append(key_to_id.get(k, master_players[s % len(master_players)]["id"]))
            else:
                seats.append(master_players[s % len(master_players)]["id"])
        games.append({"gameIndex": idx, "playersOverride": seats, "gameData": copy.deepcopy(egn)})

    match_format: dict[str, Any] = {"type": format}
    if target is not None:
        match_format["target"] = target
    if parameters:
        match_format["parameters"] = dict(parameters)

    meta: dict[str, Any] = {
        "title": title,
        "date": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "players": master_players,
        "matchFormat": match_format,
    }
    if description is not None:
        meta["description"] = description

    emn_file: dict[str, Any] = {
        "fileType": "Euchre Match Notation",
        "version": EMN_SCHEMA_VERSION,
        "metadata": meta,
        "games": games,
    }
    scored = calculate_emn_scores(emn_file)
    if scored["winner"]:
        emn_file["metadata"]["result"] = {
            "status": scored["status"],
            "winner": scored["winner"],
            "scores": scored["scores"],
        }
    return emn_file
