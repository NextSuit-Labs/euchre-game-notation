# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""Zero-dependency structural & semantic validators for EGN and EMN files."""

from __future__ import annotations

import re
from typing import Any

from .emn.version import is_supported_emn_schema_version
from .version import is_supported_schema_version

_VALID_MATCH_TYPES = frozenset(
    {
        "BEST_OF_N",
        "PROGRESSIVE",
        "ROUND_ROBIN",
        "CUSTOM",
        "FIXED_GAMES",
        "TARGET_SCORE",
        "ELIMINATION",
        "SWISS",
        "TIMED",
        "SINGLE_GAME",
        "DUPLICATE",
    }
)
_CARD_RE = re.compile(r"^(?:[78N9TJQKAX][SsHhCcDdxtngh]|[LRB]|[2-6][shcd]|JK|[0-9]|1[0-9]|2[01])$")
_UPCARD_RE = re.compile(r"^(?:[78N9TJQKAX][SsHhCcDdxtngh]|[LRB]|B[shdc]|[2-6][shcd]|JK|[0-9]|1[0-9]|2[01])$")


def validate_deal(deal: Any) -> dict[str, Any]:
    errors: list[dict[str, str]] = []
    if isinstance(deal, str):
        return {"isValid": len(deal) > 0, "errors": [] if deal else [{"instancePath": "/", "message": "Empty bitpacked deal string"}]}
    if not isinstance(deal, dict):
        return {"isValid": False, "errors": [{"instancePath": "/", "message": "Deal must be a dict or condensed base64 string"}]}
    init = deal.get("initialState")
    if not isinstance(init, dict):
        errors.append({"instancePath": "/initialState", "message": "Missing initialState object"})
    else:
        if not isinstance(init.get("dealer"), int):
            errors.append({"instancePath": "/initialState/dealer", "message": "dealer must be an integer"})
        up = init.get("upCard")
        if not isinstance(up, str) or not _UPCARD_RE.match(up):
            errors.append({"instancePath": "/initialState/upCard", "message": f"Invalid upCard: {up!r}"})
    if not isinstance(deal.get("phases"), list):
        errors.append({"instancePath": "/phases", "message": "phases must be a list"})
    return {"isValid": len(errors) == 0, "errors": errors}


def validate_egn(data: Any) -> dict[str, Any]:
    errors: list[dict[str, str]] = []
    if not isinstance(data, dict):
        return {"isValid": False, "errors": [{"instancePath": "/", "message": "EGN must be a dict"}]}
    if data.get("fileType") != "Euchre Game Notation":
        errors.append({"instancePath": "/fileType", "message": "fileType must be 'Euchre Game Notation'"})
    ver = data.get("version")
    if not isinstance(ver, str) or not is_supported_schema_version(ver):
        errors.append({"instancePath": "/version", "message": f"Unsupported EGN version: {ver!r}"})
    if not isinstance(data.get("deals"), list):
        errors.append({"instancePath": "/deals", "message": "deals must be a list"})
    else:
        for idx, d in enumerate(data["deals"]):
            dres = validate_deal(d)
            if not dres["isValid"]:
                for e in dres["errors"]:
                    errors.append({"instancePath": f"/deals/{idx}{e['instancePath']}", "message": e["message"]})
    return {"isValid": len(errors) == 0, "errors": errors}


def validate_emn(data: Any) -> dict[str, Any]:
    errors: list[dict[str, str]] = []
    if not isinstance(data, dict):
        return {"isValid": False, "errors": [{"instancePath": "/", "message": "EMN must be a dict"}]}
    if data.get("fileType") != "Euchre Match Notation":
        errors.append({"instancePath": "/fileType", "message": "fileType must be 'Euchre Match Notation'"})
    ver = data.get("version")
    if not isinstance(ver, str) or not is_supported_emn_schema_version(ver):
        errors.append({"instancePath": "/version", "message": f"Unsupported EMN version: {ver!r}"})

    meta = data.get("metadata")
    if not isinstance(meta, dict):
        errors.append({"instancePath": "/metadata", "message": "Missing metadata object"})
        return {"isValid": False, "errors": errors}

    players = meta.get("players")
    master_ids: set[str] = set()
    if not isinstance(players, list) or len(players) == 0:
        errors.append({"instancePath": "/metadata/players", "message": "players must be a non-empty list"})
    else:
        for idx, p in enumerate(players):
            pid = p.get("id") if isinstance(p, dict) else None
            if not isinstance(pid, str) or not pid:
                errors.append({"instancePath": f"/metadata/players/{idx}/id", "message": "Missing player id"})
            elif pid in master_ids:
                errors.append({"instancePath": f"/metadata/players/{idx}/id", "message": f"Duplicate master player ID '{pid}'"})
            else:
                master_ids.add(pid)

    mf = meta.get("matchFormat")
    if mf is not None:
        if not isinstance(mf, dict) or mf.get("type") not in _VALID_MATCH_TYPES:
            errors.append({"instancePath": "/metadata/matchFormat/type", "message": "Invalid matchFormat.type"})
        params = mf.get("parameters") if isinstance(mf, dict) else None
        if params is not None:
            if not isinstance(params, dict):
                errors.append({"instancePath": "/metadata/matchFormat/parameters", "message": "parameters must be a dict"})
            else:
                for k, v in params.items():
                    if not isinstance(v, str) or len(v) > 64:
                        errors.append({"instancePath": f"/metadata/matchFormat/parameters/{k}", "message": "Parameter values must be strings <= 64 chars"})

    teams = meta.get("teams")
    if teams is not None:
        seen_teams: set[str] = set()
        for idx, t in enumerate(teams if isinstance(teams, list) else []):
            tid = t.get("id") if isinstance(t, dict) else None
            if not isinstance(tid, str) or not tid:
                errors.append({"instancePath": f"/metadata/teams/{idx}/id", "message": "Missing team id"})
            elif tid in seen_teams:
                errors.append({"instancePath": f"/metadata/teams/{idx}/id", "message": f"Duplicate team ID '{tid}'"})
            else:
                seen_teams.add(tid)
            for pid in (t.get("playerIds") or [] if isinstance(t, dict) else []):
                if pid not in master_ids:
                    errors.append({"instancePath": f"/metadata/teams/{idx}/playerIds", "message": f"Team player ID '{pid}' not found in metadata.players"})

    games = data.get("games")
    if not isinstance(games, list):
        errors.append({"instancePath": "/games", "message": "games must be a list"})
    else:
        for idx, g in enumerate(games):
            po = g.get("playersOverride") if isinstance(g, dict) else None
            if not isinstance(po, list) or len(po) != 4 or len(set(po)) != 4:
                errors.append({"instancePath": f"/games/{idx}/playersOverride", "message": "playersOverride must have 4 unique player IDs"})
            else:
                for pid in po:
                    if pid not in master_ids:
                        errors.append({"instancePath": f"/games/{idx}/playersOverride", "message": f"Player ID '{pid}' not found in metadata.players"})
            gd = g.get("gameData") if isinstance(g, dict) else None
            gres = validate_egn(gd)
            if not gres["isValid"]:
                for e in gres["errors"]:
                    errors.append({"instancePath": f"/games/{idx}/gameData{e['instancePath']}", "message": e["message"]})

    return {"isValid": len(errors) == 0, "errors": errors}
