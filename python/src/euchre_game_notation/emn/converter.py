# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""EMN binary (.emnb) and JSON conversion utilities (schemas/emn/emn.proto)."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

from .._proto_wire import (
    WIRE_64BIT,
    WIRE_LEN,
    WIRE_VARINT,
    decode_double,
    encode_bytes_field,
    encode_double_field,
    encode_string_field,
    encode_varint_field,
    iter_fields,
    to_int32,
)
from ..converter import (
    MAGIC_BYTE_EMN,
    _decode_id,
    _encode_id,
    binary_to_egn,
    pack_egn_file,
    unpack_egn_file,
)

MAX_EMN_BINARY_DATA_BYTES = 16 * 1024 * 1024

_MATCH_TYPE_TO_INT = {
    "BEST_OF_N": 0,
    "PROGRESSIVE": 1,
    "ROUND_ROBIN": 2,
    "CUSTOM": 3,
    "FIXED_GAMES": 4,
    "TARGET_SCORE": 5,
    "ELIMINATION": 6,
    "SWISS": 7,
    "TIMED": 8,
    "SINGLE_GAME": 9,
    "DUPLICATE": 10,
}
_INT_TO_MATCH_TYPE = {v: k for k, v in _MATCH_TYPE_TO_INT.items()}

_STATUS_TO_INT = {"COMPLETED": 0, "IN_PROGRESS": 1, "FORFEIT": 2, "DRAW": 3}
_INT_TO_STATUS = {v: k for k, v in _STATUS_TO_INT.items()}


def detect_emn_binary_format_from_data(data: bytes | bytearray) -> bool:
    return len(data) > 0 and data[0] == MAGIC_BYTE_EMN


def detect_emn_binary_format(file_path: str | Path) -> bool:
    try:
        return detect_emn_binary_format_from_data(Path(file_path).read_bytes())
    except OSError:
        return False


def _encode_match_player(p: dict[str, Any]) -> bytes:
    parts = bytearray()
    if p.get("id"):
        parts += encode_string_field(1, str(p["id"]))
    if p.get("name"):
        parts += encode_string_field(2, str(p["name"]))
    for id_obj in p.get("playerIds") or []:
        parts += encode_bytes_field(3, _encode_id(id_obj))
    return bytes(parts)


def _decode_match_player(data: bytes) -> dict[str, Any]:
    res: dict[str, Any] = {"id": "", "name": "", "playerIds": []}
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_LEN:
            res["id"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 2 and wt == WIRE_LEN:
            res["name"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 3 and wt == WIRE_LEN:
            res["playerIds"].append(_decode_id(val))  # type: ignore[arg-type]
    return res


def _encode_match_team(t: dict[str, Any]) -> bytes:
    parts = bytearray()
    if t.get("id"):
        parts += encode_string_field(1, str(t["id"]))
    if t.get("name"):
        parts += encode_string_field(2, str(t["name"]))
    for pid in t.get("playerIds") or []:
        parts += encode_string_field(3, str(pid))
    if t.get("color") is not None:
        parts += encode_string_field(4, str(t["color"]))
    return bytes(parts)


def _decode_match_team(data: bytes) -> dict[str, Any]:
    res: dict[str, Any] = {"id": "", "name": ""}
    player_ids: list[str] = []
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_LEN:
            res["id"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 2 and wt == WIRE_LEN:
            res["name"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 3 and wt == WIRE_LEN:
            player_ids.append(val.decode("utf-8"))  # type: ignore[union-attr]
        elif fn == 4 and wt == WIRE_LEN:
            res["color"] = val.decode("utf-8")  # type: ignore[union-attr]
    if player_ids:
        res["playerIds"] = player_ids
    return res


def _encode_match_format(mf: dict[str, Any]) -> bytes:
    parts = bytearray()
    if mf.get("type") is not None:
        t = mf["type"]
        parts += encode_varint_field(1, _MATCH_TYPE_TO_INT[t] if isinstance(t, str) else int(t))
    if mf.get("target") is not None:
        parts += encode_varint_field(2, int(mf["target"]))
    for k, v in (mf.get("parameters") or {}).items():
        entry = encode_string_field(1, str(k)) + encode_string_field(2, str(v))
        parts += encode_bytes_field(3, entry)
    return bytes(parts)


def _decode_match_format(data: bytes) -> dict[str, Any]:
    res: dict[str, Any] = {"type": "BEST_OF_N"}
    params: dict[str, str] = {}
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_VARINT:
            res["type"] = _INT_TO_MATCH_TYPE.get(val, "BEST_OF_N")  # type: ignore[arg-type]
        elif fn == 2 and wt == WIRE_VARINT:
            res["target"] = to_int32(val)  # type: ignore[arg-type]
        elif fn == 3 and wt == WIRE_LEN:
            ek, ev = "", ""
            for sfn, swt, sval in iter_fields(val):  # type: ignore[arg-type]
                if sfn == 1 and swt == WIRE_LEN:
                    ek = sval.decode("utf-8")  # type: ignore[union-attr]
                elif sfn == 2 and swt == WIRE_LEN:
                    ev = sval.decode("utf-8")  # type: ignore[union-attr]
            params[ek] = ev
    if params:
        res["parameters"] = params
    return res


def _encode_match_result(mr: dict[str, Any]) -> bytes:
    parts = bytearray()
    if mr.get("status") is not None:
        st = mr["status"]
        parts += encode_varint_field(1, _STATUS_TO_INT[st] if isinstance(st, str) else int(st))
    for w in mr.get("winner") or []:
        parts += encode_string_field(2, str(w))
    for k, v in (mr.get("scores") or {}).items():
        entry = encode_string_field(1, str(k)) + encode_double_field(2, float(v))
        parts += encode_bytes_field(3, entry)
    return bytes(parts)


def _decode_match_result(data: bytes) -> dict[str, Any]:
    res: dict[str, Any] = {"status": "COMPLETED", "winner": [], "scores": {}}
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_VARINT:
            res["status"] = _INT_TO_STATUS.get(val, "COMPLETED")  # type: ignore[arg-type]
        elif fn == 2 and wt == WIRE_LEN:
            res["winner"].append(val.decode("utf-8"))  # type: ignore[union-attr]
        elif fn == 3 and wt == WIRE_LEN:
            sk, sv = "", 0.0
            for sfn, swt, sval in iter_fields(val):  # type: ignore[arg-type]
                if sfn == 1 and swt == WIRE_LEN:
                    sk = sval.decode("utf-8")  # type: ignore[union-attr]
                elif sfn == 2 and swt == WIRE_64BIT:
                    sv = decode_double(sval)  # type: ignore[arg-type]
            res["scores"][sk] = int(sv) if sv.is_integer() else sv
    return res


def _encode_match_metadata(meta: dict[str, Any]) -> bytes:
    parts = bytearray()
    if meta.get("matchId") is not None:
        parts += encode_string_field(1, str(meta["matchId"]))
    if meta.get("title") is not None:
        parts += encode_string_field(2, str(meta["title"]))
    if meta.get("description") is not None:
        parts += encode_string_field(3, str(meta["description"]))
    for p in meta.get("players") or []:
        parts += encode_bytes_field(4, _encode_match_player(p))
    if meta.get("date") is not None:
        parts += encode_string_field(5, str(meta["date"]))
    if meta.get("matchFormat") is not None:
        parts += encode_bytes_field(6, _encode_match_format(meta["matchFormat"]))
    if meta.get("result") is not None:
        parts += encode_bytes_field(7, _encode_match_result(meta["result"]))
    for t in meta.get("teams") or []:
        parts += encode_bytes_field(8, _encode_match_team(t))
    return bytes(parts)


def _decode_match_metadata(data: bytes) -> dict[str, Any]:
    res: dict[str, Any] = {"players": []}
    teams: list[dict[str, Any]] = []
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_LEN:
            res["matchId"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 2 and wt == WIRE_LEN:
            res["title"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 3 and wt == WIRE_LEN:
            res["description"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 4 and wt == WIRE_LEN:
            res["players"].append(_decode_match_player(val))  # type: ignore[arg-type]
        elif fn == 5 and wt == WIRE_LEN:
            res["date"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 6 and wt == WIRE_LEN:
            res["matchFormat"] = _decode_match_format(val)  # type: ignore[arg-type]
        elif fn == 7 and wt == WIRE_LEN:
            res["result"] = _decode_match_result(val)  # type: ignore[arg-type]
        elif fn == 8 and wt == WIRE_LEN:
            teams.append(_decode_match_team(val))  # type: ignore[arg-type]
    if teams:
        res["teams"] = teams
    return res


def emn_to_binary(emn_file: dict[str, Any], *, condense_games: bool = True) -> bytes:
    """Encode an EMN dict into .emnb Protobuf binary bytes with magic byte 0x02."""
    parts = bytearray()
    if egn_ft := emn_file.get("fileType"):
        parts += encode_string_field(1, str(egn_ft))
    if ver := emn_file.get("version"):
        parts += encode_string_field(2, str(ver))
    if meta := emn_file.get("metadata"):
        parts += encode_bytes_field(3, _encode_match_metadata(meta))
    for g in emn_file.get("games") or []:
        gb = bytearray()
        if g.get("gameIndex") is not None:
            gb += encode_varint_field(1, int(g["gameIndex"]))
        for pid in g.get("playersOverride") or []:
            gb += encode_string_field(2, str(pid))
        game_data = pack_egn_file(g["gameData"]) if condense_games else g["gameData"]
        gb += encode_string_field(3, json.dumps(game_data, separators=(",", ":")))
        parts += encode_bytes_field(4, bytes(gb))
    return bytes([MAGIC_BYTE_EMN]) + bytes(parts)


def binary_to_emn(data: bytes | bytearray, *, unpack_games: bool = False) -> dict[str, Any]:
    """Decode .emnb Protobuf binary bytes (with magic byte 0x02) into an EMN dict."""
    if len(data) > MAX_EMN_BINARY_DATA_BYTES:
        raise ValueError(f"Data size exceeds limit of {MAX_EMN_BINARY_DATA_BYTES} bytes")
    payload = data[1:] if len(data) > 0 and data[0] == MAGIC_BYTE_EMN else data

    emn: dict[str, Any] = {
        "fileType": "Euchre Match Notation",
        "version": "1.1",
        "metadata": {"players": []},
        "games": [],
    }
    for fn, wt, val in iter_fields(payload):
        if fn == 1 and wt == WIRE_LEN:
            emn["fileType"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 2 and wt == WIRE_LEN:
            emn["version"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 3 and wt == WIRE_LEN:
            emn["metadata"] = _decode_match_metadata(val)  # type: ignore[arg-type]
        elif fn == 4 and wt == WIRE_LEN:
            entry: dict[str, Any] = {"gameIndex": 0, "playersOverride": [], "gameData": {}}
            for sfn, swt, sval in iter_fields(val):  # type: ignore[arg-type]
                if sfn == 1 and swt == WIRE_VARINT:
                    entry["gameIndex"] = to_int32(sval)  # type: ignore[arg-type]
                elif sfn == 2 and swt == WIRE_LEN:
                    entry["playersOverride"].append(sval.decode("utf-8"))  # type: ignore[union-attr]
                elif sfn == 3 and swt == WIRE_LEN:
                    entry["gameData"] = json.loads(sval.decode("utf-8"))  # type: ignore[union-attr]
                elif sfn == 4 and swt == WIRE_LEN:
                    entry["gameData"] = binary_to_egn(sval)  # type: ignore[arg-type]
            emn["games"].append(entry)

    return unpack_emn_file(emn) if unpack_games else emn


def unpack_emn_file(emn_file: dict[str, Any]) -> dict[str, Any]:
    cloned = copy.deepcopy(emn_file)
    for g in cloned.get("games") or []:
        if isinstance(g.get("gameData"), dict):
            g["gameData"] = unpack_egn_file(g["gameData"])
    return cloned


def pack_emn_file(emn_file: dict[str, Any]) -> dict[str, Any]:
    cloned = copy.deepcopy(emn_file)
    for g in cloned.get("games") or []:
        if isinstance(g.get("gameData"), dict):
            g["gameData"] = pack_egn_file(g["gameData"])
    return cloned
