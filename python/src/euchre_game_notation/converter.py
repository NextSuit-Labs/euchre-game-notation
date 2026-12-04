# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""EGN binary (.egnb) and JSON conversion utilities (condensed & expanded)."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any, Literal, Optional

from ._proto_wire import (
    WIRE_LEN,
    WIRE_VARINT,
    decode_packed_int32,
    encode_bool_field,
    encode_bytes_field,
    encode_packed_int32_field,
    encode_string_field,
    encode_varint_field,
    iter_fields,
    to_int32,
)
from .bitpacker import pack_deal, unpack_deal

MAGIC_BYTE_EXPANDED = 0x00
MAGIC_BYTE_CONDENSED = 0x01
MAGIC_BYTE_EMN = 0x02
MAX_BINARY_DATA_BYTES = 8 * 1024 * 1024

_LONER_LEAD_TO_INT = {"LEFT_OF_DEALER": 0, "LEFT_OF_LONER": 1}
_INT_TO_LONER_LEAD = {0: "LEFT_OF_DEALER", 1: "LEFT_OF_LONER"}


# ---------------------------------------------------------------------------
# Shared Metadata / Ruleset / Player Protobuf codecs (egn-common.proto)
# ---------------------------------------------------------------------------


def _encode_id(id_obj: dict[str, Any]) -> bytes:
    parts = bytearray()
    if id_obj.get("id"):
        parts += encode_string_field(1, str(id_obj["id"]))
    if id_obj.get("source"):
        parts += encode_string_field(2, str(id_obj["source"]))
    return bytes(parts)


def _decode_id(data: bytes) -> dict[str, str]:
    res = {"id": "", "source": ""}
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_LEN:
            res["id"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 2 and wt == WIRE_LEN:
            res["source"] = val.decode("utf-8")  # type: ignore[union-attr]
    return res


def _encode_player(player: Any) -> bytes:
    if isinstance(player, str):
        return encode_string_field(1, player)
    inner = bytearray()
    if player.get("name"):
        inner += encode_string_field(1, str(player["name"]))
    for id_obj in player.get("playerIds") or []:
        inner += encode_bytes_field(2, _encode_id(id_obj))
    return encode_bytes_field(2, bytes(inner))


def _decode_player(data: bytes) -> Any:
    name_str: Optional[str] = None
    pwid: Optional[dict[str, Any]] = None
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_LEN:
            name_str = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 2 and wt == WIRE_LEN:
            obj: dict[str, Any] = {"name": ""}
            ids: list[dict[str, str]] = []
            for sfn, swt, sval in iter_fields(val):  # type: ignore[arg-type]
                if sfn == 1 and swt == WIRE_LEN:
                    obj["name"] = sval.decode("utf-8")  # type: ignore[union-attr]
                elif sfn == 2 and swt == WIRE_LEN:
                    ids.append(_decode_id(sval))  # type: ignore[arg-type]
            if ids:
                obj["playerIds"] = ids
            pwid = obj
    if pwid is not None:
        return pwid
    return name_str if name_str is not None else ""


def _encode_ruleset(ruleset: dict[str, Any]) -> bytes:
    parts = bytearray()
    bool_fields = [
        ("std", 1), ("canadian", 4), ("farmers", 6), ("partners_best", 7),
        ("go_under", 8), ("joker", 9), ("allow_no_trump", 10),
        ("fast_break", 11), ("four_trick_tokens", 12), ("defend_alone", 15),
        ("loner_requires_all_tricks", 18), ("super_euchre", 19),
        ("allow_low_no_trump", 20), ("win_by_two", 21),
        ("maker_must_take_one_more", 22), ("dealer_bids_first", 23),
    ]
    int_fields = [
        ("min_rank", 2), ("winning_score", 3), ("loner_march_score", 13),
        ("loner_euchred_score", 14), ("num_players", 16), ("num_deals", 17),
    ]
    for key, fn in bool_fields:
        if key in ruleset and ruleset[key] is not None:
            parts += encode_bool_field(fn, bool(ruleset[key]))
    for key, fn in int_fields:
        if key in ruleset and ruleset[key] is not None:
            parts += encode_varint_field(fn, int(ruleset[key]))
    if "loner_lead" in ruleset and ruleset["loner_lead"] is not None:
        ll = ruleset["loner_lead"]
        ll_int = _LONER_LEAD_TO_INT[ll] if isinstance(ll, str) else int(ll)
        parts += encode_varint_field(5, ll_int)
    return bytes(parts)


def _decode_ruleset(data: bytes) -> dict[str, Any]:
    res: dict[str, Any] = {}
    bool_map = {
        1: "std", 4: "canadian", 6: "farmers", 7: "partners_best",
        8: "go_under", 9: "joker", 10: "allow_no_trump",
        11: "fast_break", 12: "four_trick_tokens", 15: "defend_alone",
        18: "loner_requires_all_tricks", 19: "super_euchre",
        20: "allow_low_no_trump", 21: "win_by_two",
        22: "maker_must_take_one_more", 23: "dealer_bids_first",
    }
    int_map = {
        2: "min_rank", 3: "winning_score", 13: "loner_march_score",
        14: "loner_euchred_score", 16: "num_players", 17: "num_deals",
    }
    for fn, wt, val in iter_fields(data):
        if wt != WIRE_VARINT:
            continue
        assert isinstance(val, int)
        if fn in bool_map:
            res[bool_map[fn]] = bool(val)
        elif fn in int_map:
            res[int_map[fn]] = to_int32(val)
        elif fn == 5:
            res["loner_lead"] = _INT_TO_LONER_LEAD.get(val, "LEFT_OF_DEALER")
    return res


def _encode_metadata(meta: dict[str, Any]) -> bytes:
    parts = bytearray()
    if meta.get("gameId") is not None:
        parts += encode_string_field(1, str(meta["gameId"]))
    if meta.get("title") is not None:
        parts += encode_string_field(2, str(meta["title"]))
    if meta.get("description") is not None:
        parts += encode_string_field(3, str(meta["description"]))
    for player in meta.get("players") or []:
        parts += encode_bytes_field(4, _encode_player(player))
    if meta.get("initialScore"):
        parts += encode_packed_int32_field(5, [int(x) for x in meta["initialScore"]])
    if meta.get("date") is not None:
        parts += encode_string_field(6, str(meta["date"]))
    if meta.get("ruleset") is not None:
        parts += encode_bytes_field(7, _encode_ruleset(meta["ruleset"]))
    if meta.get("finalScore"):
        parts += encode_packed_int32_field(8, [int(x) for x in meta["finalScore"]])
    for tn in meta.get("teamNames") or []:
        parts += encode_string_field(9, str(tn))
    return bytes(parts)


def _decode_metadata(data: bytes) -> dict[str, Any]:
    res: dict[str, Any] = {}
    players: list[Any] = []
    initial_score: list[int] = []
    final_score: list[int] = []
    team_names: list[str] = []
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_LEN:
            res["gameId"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 2 and wt == WIRE_LEN:
            res["title"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 3 and wt == WIRE_LEN:
            res["description"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 4 and wt == WIRE_LEN:
            players.append(_decode_player(val))  # type: ignore[arg-type]
        elif fn == 5:
            if wt == WIRE_LEN:
                initial_score.extend(decode_packed_int32(val))  # type: ignore[arg-type]
            elif wt == WIRE_VARINT:
                initial_score.append(to_int32(val))  # type: ignore[arg-type]
        elif fn == 6 and wt == WIRE_LEN:
            res["date"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 7 and wt == WIRE_LEN:
            res["ruleset"] = _decode_ruleset(val)  # type: ignore[arg-type]
        elif fn == 8:
            if wt == WIRE_LEN:
                final_score.extend(decode_packed_int32(val))  # type: ignore[arg-type]
            elif wt == WIRE_VARINT:
                final_score.append(to_int32(val))  # type: ignore[arg-type]
        elif fn == 9 and wt == WIRE_LEN:
            team_names.append(val.decode("utf-8"))  # type: ignore[union-attr]
    if players:
        res["players"] = players
    if initial_score:
        res["initialScore"] = initial_score
    if final_score:
        res["finalScore"] = final_score
    if team_names:
        res["teamNames"] = team_names
    return res


# ---------------------------------------------------------------------------
# Expanded Deal Protobuf codecs (egn-expanded.proto)
# ---------------------------------------------------------------------------


def _encode_annotation_map(field_number: int, ann_map: dict[Any, Any]) -> bytes:
    parts = bytearray()
    for k, texts in ann_map.items():
        if not str(k).isdigit():
            raise ValueError(f"Invalid annotation map key: {k}. Annotation keys must be numeric.")
        num_k = int(k)
        ann_list = bytearray()
        text_items = texts if isinstance(texts, list) else ([texts] if texts else [])
        for t in text_items:
            ann_list += encode_string_field(1, str(t))
        entry = encode_varint_field(1, num_k) + encode_bytes_field(2, bytes(ann_list))
        parts += encode_bytes_field(field_number, entry)
    return bytes(parts)


def _decode_annotation_entry(data: bytes) -> tuple[str, list[str]]:
    key = 0
    texts: list[str] = []
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_VARINT:
            key = to_int32(val)  # type: ignore[arg-type]
        elif fn == 2 and wt == WIRE_LEN:
            for sfn, swt, sval in iter_fields(val):  # type: ignore[arg-type]
                if sfn == 1 and swt == WIRE_LEN:
                    texts.append(sval.decode("utf-8"))  # type: ignore[union-attr]
    return str(key), texts


def _encode_phase(phase: dict[str, Any]) -> bytes:
    ptype = phase.get("type")
    if ptype == "EUCHRE_BIDDING":
        b = bytearray()
        if phase.get("phaseNumber") is not None:
            b += encode_varint_field(1, int(phase["phaseNumber"]))
        for c in phase.get("calls") or []:
            b += encode_string_field(2, str(c))
        if phase.get("isAlone") is not None:
            b += encode_bool_field(3, bool(phase["isAlone"]))
        if phase.get("aloneDefender") is not None:
            b += encode_varint_field(4, int(phase["aloneDefender"]))
        if phase.get("discard") is not None:
            b += encode_string_field(5, str(phase["discard"]))
        for ex in phase.get("cardExchanges") or []:
            eb = bytearray()
            if ex.get("sender") is not None:
                eb += encode_varint_field(1, int(ex["sender"]))
            if ex.get("receiver") is not None:
                eb += encode_varint_field(2, int(ex["receiver"]))
            for c in ex.get("cards") or []:
                eb += encode_string_field(3, str(c))
            b += encode_bytes_field(6, bytes(eb))
        if phase.get("callAnnotations"):
            b += _encode_annotation_map(7, phase["callAnnotations"])
        return encode_bytes_field(1, bytes(b))
    elif ptype == "TRICK_PLAY":
        p = bytearray()
        if phase.get("phaseNumber") is not None:
            p += encode_varint_field(1, int(phase["phaseNumber"]))
        for trick in phase.get("tricks") or []:
            tb = b"".join(encode_string_field(1, str(c)) for c in trick)
            p += encode_bytes_field(3, tb)
        if phase.get("playAnnotations"):
            p += _encode_annotation_map(4, phase["playAnnotations"])
        return encode_bytes_field(2, bytes(p))
    return b""


def _decode_phase(data: bytes) -> dict[str, Any]:
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_LEN:
            res: dict[str, Any] = {"type": "EUCHRE_BIDDING", "calls": []}
            exchanges: list[dict[str, Any]] = []
            anns: dict[str, list[str]] = {}
            for sfn, swt, sval in iter_fields(val):  # type: ignore[arg-type]
                if sfn == 1 and swt == WIRE_VARINT:
                    res["phaseNumber"] = to_int32(sval)  # type: ignore[arg-type]
                elif sfn == 2 and swt == WIRE_LEN:
                    res["calls"].append(sval.decode("utf-8"))  # type: ignore[union-attr]
                elif sfn == 3 and swt == WIRE_VARINT:
                    res["isAlone"] = bool(sval)
                elif sfn == 4 and swt == WIRE_VARINT:
                    res["aloneDefender"] = to_int32(sval)  # type: ignore[arg-type]
                elif sfn == 5 and swt == WIRE_LEN:
                    res["discard"] = sval.decode("utf-8")  # type: ignore[union-attr]
                elif sfn == 6 and swt == WIRE_LEN:
                    ex: dict[str, Any] = {"cards": []}
                    for efn, ewt, eval_ in iter_fields(sval):  # type: ignore[arg-type]
                        if efn == 1 and ewt == WIRE_VARINT:
                            ex["sender"] = to_int32(eval_)  # type: ignore[arg-type]
                        elif efn == 2 and ewt == WIRE_VARINT:
                            ex["receiver"] = to_int32(eval_)  # type: ignore[arg-type]
                        elif efn == 3 and ewt == WIRE_LEN:
                            ex["cards"].append(eval_.decode("utf-8"))  # type: ignore[union-attr]
                    exchanges.append(ex)
                elif sfn == 7 and swt == WIRE_LEN:
                    k, texts = _decode_annotation_entry(sval)  # type: ignore[arg-type]
                    anns[k] = texts
            if exchanges:
                res["cardExchanges"] = exchanges
            if anns:
                res["callAnnotations"] = anns
            return res
        elif fn == 2 and wt == WIRE_LEN:
            res = {"type": "TRICK_PLAY", "tricks": []}
            anns = {}
            for sfn, swt, sval in iter_fields(val):  # type: ignore[arg-type]
                if sfn == 1 and swt == WIRE_VARINT:
                    res["phaseNumber"] = to_int32(sval)  # type: ignore[arg-type]
                elif sfn == 3 and swt == WIRE_LEN:
                    trick = [
                        eval_.decode("utf-8")  # type: ignore[union-attr]
                        for efn, ewt, eval_ in iter_fields(sval)  # type: ignore[arg-type]
                        if efn == 1 and ewt == WIRE_LEN
                    ]
                    res["tricks"].append(trick)
                elif sfn == 4 and swt == WIRE_LEN:
                    k, texts = _decode_annotation_entry(sval)  # type: ignore[arg-type]
                    anns[k] = texts
            if anns:
                res["playAnnotations"] = anns
            return res
    return {}


def _encode_deal_expanded(deal: dict[str, Any]) -> bytes:
    parts = bytearray()
    if deal.get("dealNumber") is not None:
        parts += encode_varint_field(1, int(deal["dealNumber"]))
    init = deal.get("initialState")
    if init is not None:
        ib = bytearray()
        if init.get("dealer") is not None:
            ib += encode_varint_field(1, int(init["dealer"]))
        if init.get("upCard") is not None:
            ib += encode_string_field(2, str(init["upCard"]))
        for hand in init.get("playerCards") or []:
            cb = b"".join(encode_string_field(1, str(c)) for c in hand)
            ib += encode_bytes_field(4, cb)
        parts += encode_bytes_field(2, bytes(ib))
    for phase in deal.get("phases") or []:
        parts += encode_bytes_field(3, _encode_phase(phase))
    for alt in deal.get("alternativeLines") or []:
        ab = bytearray()
        if alt.get("branchIndex") is not None:
            ab += encode_varint_field(1, int(alt["branchIndex"]))
        for ph in alt.get("phases") or []:
            ab += encode_bytes_field(2, _encode_phase(ph))
        parts += encode_bytes_field(4, bytes(ab))
    return bytes(parts)


def _decode_deal_expanded(data: bytes) -> dict[str, Any]:
    res: dict[str, Any] = {"phases": []}
    alt_lines: list[dict[str, Any]] = []
    for fn, wt, val in iter_fields(data):
        if fn == 1 and wt == WIRE_VARINT:
            res["dealNumber"] = to_int32(val)  # type: ignore[arg-type]
        elif fn == 2 and wt == WIRE_LEN:
            init: dict[str, Any] = {}
            player_cards: list[list[str]] = []
            for sfn, swt, sval in iter_fields(val):  # type: ignore[arg-type]
                if sfn == 1 and swt == WIRE_VARINT:
                    init["dealer"] = to_int32(sval)  # type: ignore[arg-type]
                elif sfn == 2 and swt == WIRE_LEN:
                    init["upCard"] = sval.decode("utf-8")  # type: ignore[union-attr]
                elif sfn == 4 and swt == WIRE_LEN:
                    cards = [
                        eval_.decode("utf-8")  # type: ignore[union-attr]
                        for efn, ewt, eval_ in iter_fields(sval)  # type: ignore[arg-type]
                        if efn == 1 and ewt == WIRE_LEN
                    ]
                    player_cards.append(cards)
            if player_cards:
                init["playerCards"] = player_cards
            res["initialState"] = init
        elif fn == 3 and wt == WIRE_LEN:
            res["phases"].append(_decode_phase(val))  # type: ignore[arg-type]
        elif fn == 4 and wt == WIRE_LEN:
            alt: dict[str, Any] = {"phases": []}
            for sfn, swt, sval in iter_fields(val):  # type: ignore[arg-type]
                if sfn == 1 and swt == WIRE_VARINT:
                    alt["branchIndex"] = to_int32(sval)  # type: ignore[arg-type]
                elif sfn == 2 and swt == WIRE_LEN:
                    alt["phases"].append(_decode_phase(sval))  # type: ignore[arg-type]
            alt_lines.append(alt)
    if alt_lines:
        res["alternativeLines"] = alt_lines
    return res


# ---------------------------------------------------------------------------
# Public EGN Converter API
# ---------------------------------------------------------------------------


def detect_binary_format_from_data(bin_data: bytes | bytearray) -> Optional[Literal["condensed", "expanded"]]:
    if len(bin_data) > MAX_BINARY_DATA_BYTES:
        raise ValueError(f"Binary data exceeds {MAX_BINARY_DATA_BYTES} bytes")
    if not bin_data:
        return None
    if bin_data[0] == MAGIC_BYTE_CONDENSED:
        return "condensed"
    if bin_data[0] == MAGIC_BYTE_EXPANDED:
        return "expanded"
    return None


def detect_binary_format(bin_file_path: str | Path) -> Optional[Literal["condensed", "expanded"]]:
    try:
        return detect_binary_format_from_data(Path(bin_file_path).read_bytes())
    except OSError:
        return None


def _normalize_phases(phases: list[dict[str, Any]]) -> None:
    for idx, ph in enumerate(phases):
        if ph.get("type") == "EUCHRE_BIDDING":
            ph["phaseNumber"] = 0
        elif ph.get("type") in ("TRICK_PLAY", "TRICK_PLAY_PHASE"):
            ph["phaseNumber"] = 1
        elif isinstance(ph.get("phaseNumber"), int) and ph["phaseNumber"] > 0 and len(phases) <= 2:
            ph["phaseNumber"] = idx


def binary_to_egn(bin_data: bytes | bytearray, *, condensed: Optional[bool] = None) -> dict[str, Any]:
    """Decode .egnb binary bytes into an unpacked EGN dict."""
    if len(bin_data) > MAX_BINARY_DATA_BYTES:
        raise ValueError(f"Binary data exceeds {MAX_BINARY_DATA_BYTES} bytes")
    if not bin_data:
        raise ValueError("Binary file is empty")

    if condensed is None:
        detected = detect_binary_format_from_data(bin_data)
        resolved_condensed = True if detected is None else (detected == "condensed")
    else:
        resolved_condensed = condensed

    payload = (
        bin_data[1:]
        if len(bin_data) > 1 and bin_data[0] in (MAGIC_BYTE_CONDENSED, MAGIC_BYTE_EXPANDED)
        else bin_data
    )

    egn: dict[str, Any] = {}
    deals: list[Any] = []
    for fn, wt, val in iter_fields(payload):
        if fn == 1 and wt == WIRE_LEN:
            egn["fileType"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 2 and wt == WIRE_LEN:
            egn["version"] = val.decode("utf-8")  # type: ignore[union-attr]
        elif fn == 3 and wt == WIRE_LEN:
            egn["metadata"] = _decode_metadata(val)  # type: ignore[arg-type]
        elif fn == 4 and wt == WIRE_LEN:
            if resolved_condensed:
                deal_str = val.decode("utf-8")  # type: ignore[union-attr]
                deals.append(unpack_deal(deal_str, len(deals)))
            else:
                deals.append(_decode_deal_expanded(val))  # type: ignore[arg-type]
    egn["deals"] = deals

    for deal in deals:
        if isinstance(deal, dict):
            if isinstance(deal.get("phases"), list):
                _normalize_phases(deal["phases"])
            for alt in deal.get("alternativeLines") or []:
                if isinstance(alt, dict) and isinstance(alt.get("phases"), list):
                    _normalize_phases(alt["phases"])

    return egn


def egn_to_binary(egn_file: dict[str, Any], *, condensed: bool = True) -> bytes:
    """Encode an EGN dict into .egnb Protobuf binary bytes with magic byte header."""
    parts = bytearray()
    if egn_file.get("fileType") is not None:
        parts += encode_string_field(1, str(egn_file["fileType"]))
    if egn_file.get("version") is not None:
        parts += encode_string_field(2, str(egn_file["version"]))
    if egn_file.get("metadata") is not None:
        parts += encode_bytes_field(3, _encode_metadata(egn_file["metadata"]))

    ruleset = (egn_file.get("metadata") or {}).get("ruleset") or {}
    num_players = int(ruleset.get("num_players", 4))
    min_rank = int(ruleset.get("min_rank", 9))

    for idx, deal in enumerate(egn_file.get("deals") or []):
        if condensed:
            deal_str = (
                pack_deal(deal, num_players=num_players, min_rank=min_rank)
                if isinstance(deal, dict)
                else str(deal)
            )
            parts += encode_string_field(4, deal_str)
        else:
            deal_obj = unpack_deal(deal, idx) if isinstance(deal, str) else deal
            parts += encode_bytes_field(4, _encode_deal_expanded(deal_obj))

    magic = bytes([MAGIC_BYTE_CONDENSED if condensed else MAGIC_BYTE_EXPANDED])
    out = magic + bytes(parts)
    if len(out) > MAX_BINARY_DATA_BYTES:
        raise ValueError(f"Encoded binary output exceeds {MAX_BINARY_DATA_BYTES} bytes")
    return out


def convert_bin_to_egn_json(bin_file_path: str | Path, *, condensed: Optional[bool] = None) -> str:
    return json.dumps(binary_to_egn(Path(bin_file_path).read_bytes(), condensed=condensed), indent=2)


def convert_egn_json_to_bin(egn_json_str: str, out_bin_file_path: str | Path, *, condensed: bool = True) -> None:
    data = egn_to_binary(json.loads(egn_json_str), condensed=condensed)
    Path(out_bin_file_path).write_bytes(data)


def unpack_egn_file(egn_file: dict[str, Any]) -> dict[str, Any]:
    """Return a copy of egn_file with all condensed Base64URL deals unpacked to Deal dicts."""
    cloned = copy.deepcopy(egn_file)
    if isinstance(cloned.get("deals"), list):
        cloned["deals"] = [
            unpack_deal(d, idx) if isinstance(d, str) else d
            for idx, d in enumerate(cloned["deals"])
        ]
    return cloned


def pack_egn_file(egn_file: dict[str, Any]) -> dict[str, Any]:
    """Return a copy of egn_file with all Deal dicts packed into Base64URL strings."""
    cloned = copy.deepcopy(egn_file)
    ruleset = (cloned.get("metadata") or {}).get("ruleset") or {}
    num_players = int(ruleset.get("num_players", 4))
    min_rank = int(ruleset.get("min_rank", 9))
    if isinstance(cloned.get("deals"), list):
        cloned["deals"] = [
            pack_deal(d, num_players=num_players, min_rank=min_rank) if isinstance(d, dict) else d
            for d in cloned["deals"]
        ]
    return cloned
