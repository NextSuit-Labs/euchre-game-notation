# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""Bitpacker for condensing and expanding EGN Deal objects (V0, V1, V2, V3)."""

from __future__ import annotations

from typing import Any, Literal, Mapping, Optional, Sequence

from .bitstream import (
    BitReader,
    base64url_to_binary_string,
    binary_string_to_base64url,
    decode_string,
    encode_boolean,
    encode_integer,
    encode_string,
)
from .card_encoding import (
    CODE_TO_MIN_RANK,
    MIN_RANK_TO_CODE,
    STANDARD_DECK,
    SUITS,
    build_deck,
    encode_card,
    encode_card_from_deck,
    encode_r1_call,
    encode_r2_call,
)


def _encode_annotations(annotations: Optional[Mapping[Any, Sequence[str]]]) -> str:
    if not annotations:
        return "0"
    numeric_keys: list[tuple[int, Any]] = []
    for k in annotations.keys():
        try:
            numeric_keys.append((int(k), k))
        except (ValueError, TypeError):
            continue
    numeric_keys.sort(key=lambda pair: pair[0])
    if not numeric_keys:
        return "0"
    parts = ["1", encode_integer(len(numeric_keys), 255)]
    for num_key, orig_key in numeric_keys:
        parts.append(encode_integer(num_key, 255))
        texts = annotations.get(orig_key) or []
        parts.append(encode_integer(len(texts), 255))
        for text in texts:
            parts.append(encode_string(text))
    return "".join(parts)


def _decode_annotations(reader: BitReader) -> Optional[dict[str, list[str]]]:
    if not reader.read_boolean():
        return None
    annotations: dict[str, list[str]] = {}
    num_items = reader.read_integer(255)
    for _ in range(num_items):
        key = reader.read_integer(255)
        num_texts = reader.read_integer(255)
        texts = [decode_string(reader) for _ in range(num_texts)]
        annotations[str(key)] = texts
    return annotations


def _encode_bidding_phase(
    bidding: dict[str, Any],
    up_card: str,
    start_action_index: int = 0,
    num_players: int = 4,
    version: int = 1,
    deck: Sequence[str] = STANDARD_DECK,
) -> str:
    parts: list[str] = []
    for call_index, call in enumerate(bidding.get("calls", [])):
        actual_index = start_action_index + call_index
        if actual_index < num_players:
            parts.append(encode_r1_call(call))
        else:
            remaining_suits = [s for s in SUITS if s != up_card[1].lower()]
            parts.append(encode_r2_call(call, remaining_suits))

    is_alone = bool(bidding.get("isAlone", False))
    parts.append(encode_boolean(is_alone))

    if version >= 2 and is_alone:
        alone_defender = bidding.get("aloneDefender")
        has_defend_alone = alone_defender is not None and alone_defender >= 0
        parts.append(encode_boolean(has_defend_alone))
        if has_defend_alone:
            parts.append(encode_integer(int(alone_defender), 7))

    if version >= 3:
        discard = bidding.get("discard")
        has_discard = discard is not None
        parts.append(encode_boolean(has_discard))
        if has_discard:
            parts.append(encode_card_from_deck(discard, deck))

    parts.append(_encode_annotations(bidding.get("callAnnotations")))
    return "".join(parts)


def _decode_bidding_phase(
    reader: BitReader,
    up_card: str,
    start_action_index: int = 0,
    num_players: int = 4,
    version: int = 1,
    deck: Sequence[str] = STANDARD_DECK,
) -> dict[str, Any]:
    calls: list[str] = []
    ordered_up = False

    if start_action_index < num_players:
        for _ in range(start_action_index, num_players):
            bit = reader.read_bits(1)
            if bit == "0":
                calls.append("Pass")
            else:
                calls.append("Order")
                ordered_up = True
                break

    if not ordered_up:
        remaining_suits = [s for s in SUITS if s != up_card[1].lower()]
        round2_start = max(0, start_action_index - num_players)
        for _ in range(round2_start, num_players):
            val = reader.read_integer(3)
            if val == 0:
                calls.append("Pass")
            else:
                calls.append(remaining_suits[val - 1])
                ordered_up = True
                break

    is_alone = reader.read_boolean()

    alone_defender: Optional[int] = None
    if version >= 2 and is_alone:
        if reader.read_boolean():
            alone_defender = reader.read_integer(7)

    discard: Optional[str] = None
    if version >= 3:
        if reader.read_boolean():
            discard_idx = reader.read_integer(len(deck) - 1)
            discard = deck[discard_idx]

    call_annotations = _decode_annotations(reader)

    phase: dict[str, Any] = {
        "phaseNumber": 0,
        "type": "EUCHRE_BIDDING",
        "calls": calls,
        "isAlone": is_alone,
    }
    if alone_defender is not None:
        phase["aloneDefender"] = alone_defender
    if discard is not None:
        phase["discard"] = discard
    if call_annotations is not None:
        phase["callAnnotations"] = call_annotations
    return phase


def _encode_player_cards(
    player_cards: Optional[Sequence[Sequence[str]]],
    deck: Sequence[str],
    num_players: int,
) -> str:
    has_cards = isinstance(player_cards, list)
    parts = [encode_boolean(has_cards)]
    if not has_cards:
        return "".join(parts)

    assert player_cards is not None
    for seat in range(num_players):
        hand = player_cards[seat] if seat < len(player_cards) and isinstance(player_cards[seat], list) else []
        parts.append(encode_integer(len(hand), 15))
        for card in hand:
            parts.append(encode_card_from_deck(card, deck))
    return "".join(parts)


def _decode_player_cards(
    reader: BitReader,
    deck: Sequence[str],
    num_players: int,
) -> Optional[list[list[str]]]:
    if not reader.read_boolean():
        return None
    player_cards: list[list[str]] = []
    for _ in range(num_players):
        hand_len = reader.read_integer(15)
        if hand_len > len(deck) or hand_len > 5:
            raise ValueError(f"Invalid player hand length {hand_len} in bitpacked player cards.")
        hand = [deck[reader.read_integer(len(deck) - 1)] for _ in range(hand_len)]
        player_cards.append(hand)
    return player_cards


def _encode_play_phase(play: dict[str, Any], cards_remaining: list[str]) -> str:
    tricks = play.get("tricks", [])
    parts = [encode_integer(len(tricks), 7)]
    for trick in tricks:
        for card in trick:
            parts.append(encode_card(card, cards_remaining))
            if card in cards_remaining:
                cards_remaining.remove(card)
    parts.append(_encode_annotations(play.get("playAnnotations")))
    return "".join(parts)


def _compute_cards_per_trick(num_players: int, is_alone: bool, has_defend_alone: bool) -> int:
    if not is_alone:
        return num_players
    return num_players - 2 if has_defend_alone else num_players - 1


def _decode_play_phase(
    reader: BitReader,
    is_alone: bool,
    cards_remaining: list[str],
    num_players: int = 4,
    first_trick_cards: Optional[int] = None,
    has_defend_alone: bool = False,
) -> dict[str, Any]:
    num_tricks = reader.read_integer(7)
    tricks: list[list[str]] = []
    cards_per_trick = _compute_cards_per_trick(num_players, is_alone, has_defend_alone)

    for t in range(num_tricks):
        trick: list[str] = []
        limit = first_trick_cards if (t == 0 and first_trick_cards is not None) else cards_per_trick
        for _ in range(limit):
            max_val = len(cards_remaining) - 1
            if max_val < 0:
                break
            card_index = reader.read_integer(max_val)
            card = cards_remaining.pop(card_index)
            trick.append(card)
        tricks.append(trick)

    play_annotations = _decode_annotations(reader)

    phase: dict[str, Any] = {
        "phaseNumber": 1,
        "type": "TRICK_PLAY",
        "tricks": tricks,
    }
    if play_annotations is not None:
        phase["playAnnotations"] = play_annotations
    return phase


def _get_cards_remaining_at_action_index(
    deal: dict[str, Any],
    branch_index: int,
    deck: Sequence[str] = STANDARD_DECK,
) -> list[str]:
    cards_remaining = list(deck)
    action_count = 0

    for phase in deal.get("phases", []):
        if phase.get("type") == "EUCHRE_BIDDING":
            num_calls = len(phase.get("calls", []))
            if action_count + num_calls <= branch_index:
                action_count += num_calls
            else:
                action_count = branch_index
                break
        elif phase.get("type") == "TRICK_PLAY":
            for trick in phase.get("tricks", []):
                for card in trick:
                    if action_count < branch_index:
                        if card in cards_remaining:
                            cards_remaining.remove(card)
                        action_count += 1
                    else:
                        break
                if action_count >= branch_index:
                    break
        if action_count >= branch_index:
            break

    return cards_remaining


def pack_deal(
    deal: dict[str, Any],
    *,
    version: Optional[Literal[1, 2, 3]] = None,
    num_players: int = 4,
    min_rank: int = 9,
    as_binary: bool = False,
) -> str:
    """Bitpack an EGN Deal dictionary into a Base64URL string (or raw binary string)."""
    if version is None:
        dealer = deal.get("initialState", {}).get("dealer", 0)
        phases = deal.get("phases") or []
        alt_lines = deal.get("alternativeLines") or []
        has_defend_alone = any(
            p.get("type") == "EUCHRE_BIDDING"
            and p.get("aloneDefender") is not None
            and p.get("aloneDefender") != -1
            for p in phases
        )
        has_discard = any(
            p.get("type") == "EUCHRE_BIDDING" and bool(p.get("discard"))
            for p in phases
        ) or any(
            p.get("type") == "EUCHRE_BIDDING" and bool(p.get("discard"))
            for line in alt_lines
            for p in (line.get("phases") or [])
        )
        raw_pc = deal.get("initialState", {}).get("playerCards")
        has_player_cards = isinstance(raw_pc, list) and any(
            isinstance(cards, list) and len(cards) > 0 for cards in raw_pc
        )

        if has_discard or has_player_cards:
            version = 3
        elif num_players != 4 or min_rank != 9 or has_defend_alone or dealer >= 4:
            version = 2
        else:
            version = 1

    if version == 3:
        binary_str = _pack_deal_v3(deal, num_players, min_rank)
    elif version == 2:
        binary_str = _pack_deal_v2(deal, num_players, min_rank)
    else:
        binary_str = _pack_deal_v1(deal)

    return binary_str if as_binary else binary_string_to_base64url(binary_str)


def _pack_alt_lines(
    deal: dict[str, Any],
    up_card: str,
    deck: Sequence[str],
    num_players: int,
    version: int,
) -> str:
    alt_lines = deal.get("alternativeLines") or []
    if not alt_lines:
        return "0"
    parts = ["1", encode_integer(len(alt_lines), 255)]
    for alt_line in alt_lines:
        branch_idx = alt_line["branchIndex"]
        parts.append(encode_integer(branch_idx, 65535))
        alt_cards_remaining = _get_cards_remaining_at_action_index(deal, branch_idx, deck)
        alt_phases = alt_line.get("phases") or []
        parts.append(encode_integer(len(alt_phases), 15))
        for phase in alt_phases:
            if phase.get("type") == "EUCHRE_BIDDING":
                parts.append("0")
                parts.append(
                    _encode_bidding_phase(phase, up_card, branch_idx, num_players, version, deck)
                )
            elif phase.get("type") == "TRICK_PLAY":
                parts.append("1")
                parts.append(_encode_play_phase(phase, alt_cards_remaining))
    return "".join(parts)


def _pack_deal_v1(deal: dict[str, Any]) -> str:
    up_card = deal["initialState"]["upCard"]
    cards_remaining = list(STANDARD_DECK)
    parts = [
        "0001",
        encode_integer(deal["initialState"]["dealer"], 3),
        encode_card(up_card, cards_remaining),
        encode_integer(len(deal.get("phases", [])), 7),
    ]
    for phase in deal.get("phases", []):
        if phase.get("type") == "EUCHRE_BIDDING":
            parts.append("0")
            parts.append(_encode_bidding_phase(phase, up_card, 0, 4, 1, STANDARD_DECK))
        elif phase.get("type") == "TRICK_PLAY":
            parts.append("1")
            parts.append(_encode_play_phase(phase, cards_remaining))
    parts.append(_pack_alt_lines(deal, up_card, STANDARD_DECK, 4, 1))
    parts.append("1010")
    return "".join(parts)


def _pack_deal_v2(deal: dict[str, Any], num_players: int, min_rank: int) -> str:
    min_rank_code = MIN_RANK_TO_CODE.get(min_rank, 0)
    deck = build_deck(min_rank)
    up_card = deal["initialState"]["upCard"]
    cards_remaining = list(deck)
    parts = [
        "0010",
        encode_integer(deal["initialState"]["dealer"], 7),
        encode_integer(num_players - 1, 7),
        encode_integer(min_rank_code, 3),
        encode_card(up_card, cards_remaining),
        encode_integer(len(deal.get("phases", [])), 7),
    ]
    for phase in deal.get("phases", []):
        if phase.get("type") == "EUCHRE_BIDDING":
            parts.append("0")
            parts.append(_encode_bidding_phase(phase, up_card, 0, num_players, 2, deck))
        elif phase.get("type") == "TRICK_PLAY":
            parts.append("1")
            parts.append(_encode_play_phase(phase, cards_remaining))
    parts.append(_pack_alt_lines(deal, up_card, deck, num_players, 2))
    parts.append("1010")
    return "".join(parts)


def _pack_deal_v3(deal: dict[str, Any], num_players: int, min_rank: int) -> str:
    min_rank_code = MIN_RANK_TO_CODE.get(min_rank, 0)
    deck = build_deck(min_rank)
    up_card = deal["initialState"]["upCard"]
    cards_remaining = list(deck)
    parts = [
        "0011",
        encode_integer(deal["initialState"]["dealer"], 7),
        encode_integer(num_players - 1, 7),
        encode_integer(min_rank_code, 3),
        encode_card(up_card, cards_remaining),
        _encode_player_cards(deal["initialState"].get("playerCards"), deck, num_players),
        encode_integer(len(deal.get("phases", [])), 7),
    ]
    for phase in deal.get("phases", []):
        if phase.get("type") == "EUCHRE_BIDDING":
            parts.append("0")
            parts.append(_encode_bidding_phase(phase, up_card, 0, num_players, 3, deck))
        elif phase.get("type") == "TRICK_PLAY":
            parts.append("1")
            parts.append(_encode_play_phase(phase, cards_remaining))
    parts.append(_pack_alt_lines(deal, up_card, deck, num_players, 3))
    parts.append("1010")
    return "".join(parts)


def unpack_deal(
    data: str,
    deal_number: int = 0,
    *,
    is_binary: bool = False,
) -> dict[str, Any]:
    """Decode a Base64URL (or raw binary) bitpacked deal string into an EGN Deal dict."""
    binary_str = data if is_binary else base64url_to_binary_string(data)
    header_bits = binary_str[:4]

    if len(binary_str) >= 4 and header_bits == "0011":
        try:
            return _unpack_deal_v2_or_v3(BitReader(binary_str), deal_number, version=3)
        except Exception:
            return _unpack_deal_v0(binary_str, deal_number)

    if len(binary_str) >= 4 and header_bits == "0010":
        try:
            return _unpack_deal_v2_or_v3(BitReader(binary_str), deal_number, version=2)
        except Exception:
            return _unpack_deal_v0(binary_str, deal_number)

    if len(binary_str) >= 4 and header_bits == "0001":
        try:
            return _unpack_deal_v1(BitReader(binary_str), deal_number)
        except Exception:
            return _unpack_deal_v0(binary_str, deal_number)

    return _unpack_deal_v0(binary_str, deal_number)


def _unpack_alt_lines(
    reader: BitReader,
    deal: dict[str, Any],
    up_card: str,
    deck: Sequence[str],
    num_players: int,
    is_alone: bool,
    has_defend_alone: bool,
    version: int,
) -> Optional[list[dict[str, Any]]]:
    if not reader.read_boolean():
        return None
    num_alt_lines = reader.read_integer(255)
    alt_lines: list[dict[str, Any]] = []

    main_bidding = next((ph for ph in deal["phases"] if ph.get("type") == "EUCHRE_BIDDING"), None)
    bidding_decisions_count = len(main_bidding.get("calls", [])) if main_bidding else 0

    for _ in range(num_alt_lines):
        branch_index = reader.read_integer(65535)
        alt_cards_remaining = _get_cards_remaining_at_action_index(deal, branch_index, deck)
        num_alt_phases = reader.read_integer(15)
        phases: list[dict[str, Any]] = []
        alt_is_alone = is_alone
        alt_has_defend_alone = has_defend_alone

        for p in range(num_alt_phases):
            phase_type = reader.read_bits(1)
            if phase_type == "0":
                bidding_phase = _decode_bidding_phase(
                    reader, up_card, branch_index, num_players, version, deck
                )
                bidding_phase["phaseNumber"] = 0
                alt_is_alone = bool(bidding_phase.get("isAlone", False))
                alt_has_defend_alone = (
                    bidding_phase.get("aloneDefender") is not None
                    and bidding_phase["aloneDefender"] >= 0
                )
                phases.append(bidding_phase)
            else:
                first_trick_cards: Optional[int] = None
                if p == 0:
                    branch_play_idx = branch_index - bidding_decisions_count
                    if branch_play_idx > 0:
                        cards_per_trick = _compute_cards_per_trick(
                            num_players, alt_is_alone, alt_has_defend_alone
                        )
                        cards_already_played = branch_play_idx % cards_per_trick
                        if cards_already_played > 0:
                            first_trick_cards = cards_per_trick - cards_already_played
                play_phase = _decode_play_phase(
                    reader,
                    alt_is_alone,
                    alt_cards_remaining,
                    num_players,
                    first_trick_cards,
                    alt_has_defend_alone if version >= 2 else False,
                )
                play_phase["phaseNumber"] = 1
                phases.append(play_phase)

        alt_lines.append({"branchIndex": branch_index, "phases": phases})

    return alt_lines


def _unpack_deal_v2_or_v3(reader: BitReader, deal_number: int, version: int) -> dict[str, Any]:
    reader.read_bits(4)  # Consume V2/V3 header
    dealer = reader.read_integer(7)
    num_players = reader.read_integer(7) + 1
    min_rank_code = reader.read_integer(3)
    min_rank = CODE_TO_MIN_RANK[min_rank_code] if min_rank_code < len(CODE_TO_MIN_RANK) else 9
    deck = build_deck(min_rank)

    cards_remaining = list(deck)
    up_card = cards_remaining[reader.read_integer(len(cards_remaining) - 1)]

    initial_state: dict[str, Any] = {"dealer": dealer, "upCard": up_card}
    if version >= 3:
        player_cards = _decode_player_cards(reader, deck, num_players)
        if player_cards is not None:
            initial_state["playerCards"] = player_cards

    deal: dict[str, Any] = {
        "dealNumber": deal_number,
        "initialState": initial_state,
        "phases": [],
    }

    num_phases = reader.read_integer(7)
    is_alone = False
    has_defend_alone = False
    for p in range(num_phases):
        phase_type = reader.read_bits(1)
        if phase_type == "0":
            bidding_phase = _decode_bidding_phase(reader, up_card, 0, num_players, version, deck)
            bidding_phase["phaseNumber"] = p
            is_alone = bool(bidding_phase.get("isAlone", False))
            has_defend_alone = (
                bidding_phase.get("aloneDefender") is not None
                and bidding_phase["aloneDefender"] >= 0
            )
            deal["phases"].append(bidding_phase)
        else:
            play_phase = _decode_play_phase(
                reader, is_alone, cards_remaining, num_players, None, has_defend_alone
            )
            play_phase["phaseNumber"] = p
            deal["phases"].append(play_phase)

    alt_lines = _unpack_alt_lines(
        reader, deal, up_card, deck, num_players, is_alone, has_defend_alone, version
    )
    if alt_lines is not None:
        deal["alternativeLines"] = alt_lines

    if reader.read_bits(4) != "1010":
        raise ValueError("Invalid end marker. Bitpack data may be corrupted.")
    return deal


def _unpack_deal_v1(reader: BitReader, deal_number: int) -> dict[str, Any]:
    reader.read_bits(4)  # Consume V1 header
    dealer = reader.read_integer(3)
    cards_remaining = list(STANDARD_DECK)
    up_card = cards_remaining[reader.read_integer(len(cards_remaining) - 1)]

    deal: dict[str, Any] = {
        "dealNumber": deal_number,
        "initialState": {"dealer": dealer, "upCard": up_card},
        "phases": [],
    }

    num_phases = reader.read_integer(7)
    is_alone = False
    for p in range(num_phases):
        phase_type = reader.read_bits(1)
        if phase_type == "0":
            bidding_phase = _decode_bidding_phase(reader, up_card, 0, 4, 1, STANDARD_DECK)
            bidding_phase["phaseNumber"] = p
            is_alone = bool(bidding_phase.get("isAlone", False))
            deal["phases"].append(bidding_phase)
        else:
            play_phase = _decode_play_phase(reader, is_alone, cards_remaining, 4)
            play_phase["phaseNumber"] = p
            deal["phases"].append(play_phase)

    alt_lines = _unpack_alt_lines(
        reader, deal, up_card, STANDARD_DECK, 4, is_alone, False, 1
    )
    if alt_lines is not None:
        deal["alternativeLines"] = alt_lines

    if reader.read_bits(4) != "1010":
        raise ValueError("Invalid end marker. Bitpack data may be corrupted.")
    return deal


def _unpack_deal_v0(binary_str: str, deal_number: int) -> dict[str, Any]:
    reader = BitReader(binary_str)
    dealer = reader.read_integer(3)
    cards_remaining = list(STANDARD_DECK)
    up_card = cards_remaining[reader.read_integer(len(cards_remaining) - 1)]

    deal: dict[str, Any] = {
        "dealNumber": deal_number,
        "initialState": {"dealer": dealer, "upCard": up_card},
        "phases": [],
    }

    if not reader.has_more_bits() or (
        reader.remaining_bits() < 8 and "1" not in reader.peek_remaining()
    ):
        return deal

    calls: list[str] = []
    ordered_up = False
    for _ in range(4):
        if reader.read_bits(1) == "0":
            calls.append("Pass")
        else:
            calls.append("Order")
            ordered_up = True
            break

    if not ordered_up:
        remaining_suits = [s for s in SUITS if s != up_card[1].lower()]
        for _ in range(4):
            val = reader.read_integer(3)
            if val == 0:
                calls.append("Pass")
            else:
                calls.append(remaining_suits[val - 1])
                ordered_up = True
                break

    is_alone = reader.read_boolean()
    deal["phases"].append(
        {"phaseNumber": 0, "type": "EUCHRE_BIDDING", "calls": calls, "isAlone": is_alone}
    )

    if not reader.has_more_bits() or (
        reader.remaining_bits() < 8 and "1" not in reader.peek_remaining()
    ):
        return deal

    tricks: list[list[str]] = []
    current_trick: list[str] = []
    cards_per_trick = 3 if is_alone else 4

    while reader.has_more_bits():
        max_val = len(cards_remaining) - 1
        if max_val < 0:
            break
        bit_len = max(1, max_val.bit_length())
        if reader.remaining_bits() < bit_len:
            break
        if (
            len(current_trick) == 0
            and reader.remaining_bits() < 8
            and "1" not in reader.peek_remaining()
        ):
            break
        card_index = reader.read_integer(max_val)
        card = cards_remaining.pop(card_index)
        current_trick.append(card)
        if len(current_trick) == cards_per_trick:
            tricks.append(current_trick)
            current_trick = []

    if current_trick:
        tricks.append(current_trick)

    deal["phases"].append({"phaseNumber": 1, "type": "TRICK_PLAY", "tricks": tricks})
    return deal
