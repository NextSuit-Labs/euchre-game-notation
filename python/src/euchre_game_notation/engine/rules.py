# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""Deterministic Euchre rules engine, hand inference, and step compiler."""

from __future__ import annotations

import json
import re
from typing import Any, Optional

from ..bitpacker import unpack_deal

_SUITED_BENNY_RE = re.compile(r"^B[shdc]$", re.IGNORECASE)


def is_pass(call: str) -> bool:
    return call in ("Pass", "p")


def is_order(call: str) -> bool:
    return call in ("Order", "o")


def is_benny(card: Optional[str]) -> bool:
    return bool(card and (card == "B" or _SUITED_BENNY_RE.match(card)))


def normalize_card_id(card: str) -> str:
    return "B" if is_benny(card) else card


def get_upcard_suit(up_card: Optional[str]) -> Optional[str]:
    if not up_card:
        return None
    if up_card == "B":
        return "s"
    if _SUITED_BENNY_RE.match(up_card):
        return up_card[1].lower()
    if len(up_card) >= 2:
        return up_card[1].lower()
    return None


def determine_trump(deal: dict[str, Any]) -> Optional[str]:
    phases = deal.get("phases") or []
    bidding = next((p for p in phases if p.get("type") == "EUCHRE_BIDDING"), None)
    if not bidding:
        return None
    up_card = (deal.get("initialState") or {}).get("upCard")
    upcard_suit = get_upcard_suit(up_card)
    calls = bidding.get("calls") or []
    call_index = next((i for i, c in enumerate(calls) if not is_pass(c)), -1)
    if call_index == -1:
        return None
    call = calls[call_index]
    if call_index < 4:
        return upcard_suit if is_order(call) else None
    normalized = call.lower()
    return normalized if normalized in ("s", "h", "c", "d", "n", "l") else None


def determine_maker(
    deal: dict[str, Any],
    ruleset: Optional[dict[str, Any]] = None,
) -> Optional[int]:
    phases = deal.get("phases") or []
    bidding = next((p for p in phases if p.get("type") == "EUCHRE_BIDDING"), None)
    if not bidding:
        return None
    dealer = (deal.get("initialState") or {}).get("dealer", 0)
    calls = bidding.get("calls") or []
    call_index = next((i for i, c in enumerate(calls) if not is_pass(c)), -1)
    if call_index == -1:
        return None
    offset = 0 if (ruleset or {}).get("dealer_bids_first") else 1
    return (dealer + call_index + offset) % 4


def determine_is_alone(deal: dict[str, Any]) -> bool:
    phases = deal.get("phases") or []
    bidding = next((p for p in phases if p.get("type") == "EUCHRE_BIDDING"), None)
    return bool(bidding.get("isAlone", False)) if bidding else False


def determine_lead_seat(
    deal: dict[str, Any],
    loner_lead: str = "LEFT_OF_DEALER",
    ruleset: Optional[dict[str, Any]] = None,
) -> int:
    phases = deal.get("phases") or []
    bidding = next((p for p in phases if p.get("type") == "EUCHRE_BIDDING"), None)
    if not bidding:
        return 0
    dealer = (deal.get("initialState") or {}).get("dealer", 0)
    maker = determine_maker(deal, ruleset)
    if bidding.get("isAlone") and maker is not None:
        if loner_lead == "LEFT_OF_LONER":
            return (maker + 1) % 4
        if maker == (dealer + 3) % 4:
            return (dealer + 2) % 4
    return (dealer + 1) % 4


def get_left_bower_suit(trump: str) -> Optional[str]:
    return {"d": "h", "h": "d", "s": "c", "c": "s"}.get(trump.lower())


def get_card_value(card: str, led_suit: str, trump: str) -> int:
    if not card:
        return -1
    t = trump.lower()
    led = led_suit.lower()
    if is_benny(card):
        return 0 if t == "l" else 101
    if len(card) < 2:
        return 0
    rank = card[0]
    suit = card[1].lower()
    if t == "n":
        if suit == led:
            vals = {"A": 14, "K": 13, "Q": 12, "J": 11, "T": 10, "9": 9, "8": 8, "7": 7}
            return 40 + vals.get(rank, 0)
        return 0
    if t == "l":
        if suit == led:
            vals = {"7": 14, "8": 13, "9": 12, "T": 11, "J": 10, "Q": 9, "K": 8, "A": 7}
            return 40 + vals.get(rank, 0)
        return 0
    if rank == "J" and suit == t:
        return 100
    if rank == "J" and suit == get_left_bower_suit(t):
        return 99
    if suit == t:
        vals = {"A": 14, "K": 13, "Q": 12, "T": 10, "9": 9, "8": 8, "7": 7}
        return 80 + vals.get(rank, 0)
    if suit == led:
        vals = {"A": 14, "K": 13, "Q": 12, "J": 11, "T": 10, "9": 9, "8": 8, "7": 7}
        return 40 + vals.get(rank, 0)
    return 0


def get_winner_index(trick_cards: list[str], trump: str) -> int:
    if not trick_cards:
        return 0
    t = trump.lower()
    if is_benny(trick_cards[0]):
        if t == "l":
            first_non_benny = next((c for c in trick_cards if not is_benny(c) and len(c) >= 2), None)
            led_suit = first_non_benny[1].lower() if first_non_benny else ""
        else:
            led_suit = t
    else:
        led_suit = trick_cards[0][1].lower() if len(trick_cards[0]) >= 2 else ""
    best_val = -1
    best_idx = 0
    for idx, card in enumerate(trick_cards):
        val = get_card_value(card, led_suit, trump)
        if val > best_val:
            best_val = val
            best_idx = idx
    return best_idx


def get_player_index_in_trick(lead_seat: int, card_index: int, sit_out_seat: Optional[int]) -> int:
    player = lead_seat
    count = 0
    while count < card_index:
        player = (player + 1) % 4
        if player != sit_out_seat:
            count += 1
    return player


def _parse_deal_input(deal: dict[str, Any] | str) -> dict[str, Any]:
    if not isinstance(deal, str):
        return deal
    trimmed = deal.strip()
    if trimmed.startswith("{"):
        return json.loads(trimmed)
    return unpack_deal(trimmed, 0)


def infer_player_cards(
    deal: dict[str, Any] | str,
    ruleset: Optional[dict[str, Any]] = None,
) -> list[list[str]]:
    """Return initial 4-seat starting hands (either from complete playerCards or inferred from play)."""
    parsed = _parse_deal_input(deal)
    init = parsed.get("initialState") or {}
    raw_pc = init.get("playerCards")

    if (
        isinstance(raw_pc, list)
        and len(raw_pc) == 4
        and all(isinstance(h, list) and len(h) == 5 for h in raw_pc)
    ):
        return [list(h) for h in raw_pc]

    dealer = init.get("dealer", 0)
    phases = parsed.get("phases") or []
    bidding = next((p for p in phases if p.get("type") == "EUCHRE_BIDDING"), None)

    sit_out_seat: Optional[int] = None
    if bidding:
        caller_seat = determine_maker(parsed, ruleset)
        if caller_seat is not None and bidding.get("isAlone"):
            sit_out_seat = (caller_seat + 2) % 4

    hands: list[list[str]] = [[], [], [], []]

    def preserve_sit_out_hands() -> None:
        if (
            sit_out_seat is not None
            and isinstance(raw_pc, list)
            and sit_out_seat < len(raw_pc)
            and isinstance(raw_pc[sit_out_seat], list)
            and len(raw_pc[sit_out_seat]) > 0
        ):
            hands[sit_out_seat] = list(raw_pc[sit_out_seat])
        if (
            bidding
            and ruleset
            and ruleset.get("defend_alone")
            and bidding.get("aloneDefender") is not None
        ):
            def_partner = (bidding["aloneDefender"] + 2) % 4
            if (
                isinstance(raw_pc, list)
                and def_partner < len(raw_pc)
                and isinstance(raw_pc[def_partner], list)
                and len(raw_pc[def_partner]) > 0
            ):
                hands[def_partner] = list(raw_pc[def_partner])

    play = next((p for p in phases if p.get("type") == "TRICK_PLAY"), None)
    if not play or not isinstance(play.get("tricks"), list):
        preserve_sit_out_hands()
        return hands

    trump = determine_trump(parsed)
    loner_lead = (ruleset or {}).get("loner_lead", "LEFT_OF_DEALER")
    lead_seat = determine_lead_seat(parsed, loner_lead, ruleset)
    num_expected = 3 if sit_out_seat is not None else 4

    for trick_cards in play["tricks"]:
        for card_idx, card in enumerate(trick_cards):
            player_idx = get_player_index_in_trick(lead_seat, card_idx, sit_out_seat)
            hands[player_idx].append(card)
        if len(trick_cards) == num_expected and trump:
            winner_idx = get_winner_index(trick_cards, trump)
            lead_seat = get_player_index_in_trick(lead_seat, winner_idx, sit_out_seat)
        else:
            lead_seat = get_player_index_in_trick(lead_seat, 1, sit_out_seat)

    order_call_idx = (
        next((i for i, c in enumerate(bidding.get("calls") or []) if not is_pass(c)), -1)
        if bidding
        else -1
    )
    is_ordered_up = 0 <= order_call_idx < 4
    discard = bidding.get("discard") if bidding else None
    up_card = init.get("upCard")
    physical_up_card = normalize_card_id(up_card) if up_card else None

    if is_ordered_up and physical_up_card and discard:
        if physical_up_card in hands[dealer]:
            hands[dealer].remove(physical_up_card)
            hands[dealer].append(discard)
        elif discard not in hands[dealer]:
            hands[dealer].append(discard)

    preserve_sit_out_hands()
    return hands


calculate_player_cards = infer_player_cards


def compile_deal_steps(
    deal: dict[str, Any],
    metadata: Optional[dict[str, Any]] = None,
) -> list[dict[str, Any]]:
    """Compile a Deal into chronological state steps with trick winners and scoreChange."""
    meta = metadata or {}
    raw_players = meta.get("players") or ["Player 0", "Player 1", "Player 2", "Player 3"]
    players = [p if isinstance(p, str) else p.get("name", "") for p in raw_players]
    ruleset = meta.get("ruleset")

    init = deal.get("initialState") or {}
    dealer = init.get("dealer", 0)
    up_card = init.get("upCard")
    phases = deal.get("phases") or []
    bidding = next((p for p in phases if p.get("type") == "EUCHRE_BIDDING"), None)

    sit_out_seat: Optional[int] = None
    calling_team = 0
    is_alone = False
    order_call_idx = -1

    if bidding:
        is_alone = bool(bidding.get("isAlone", False))
        calls = bidding.get("calls") or []
        order_call_idx = next((i for i, c in enumerate(calls) if not is_pass(c)), -1)
        caller_seat = determine_maker(deal, ruleset)
        if caller_seat is not None:
            if is_alone:
                sit_out_seat = (caller_seat + 2) % 4
            calling_team = caller_seat % 2

    initial_hands = infer_player_cards(deal, ruleset)
    is_ordered_up = 0 <= order_call_idx < 4
    physical_up_card = normalize_card_id(up_card) if up_card else None
    discard = bidding.get("discard") if bidding else None
    has_discard = bool(is_ordered_up and physical_up_card and discard)

    compiled: list[dict[str, Any]] = [
        {
            "type": "INITIAL",
            "description": "Initial Deal",
            "annotation": "Cards dealt. Upcard is turned up.",
            "hands": initial_hands,
            "playedCards": [None, None, None, None],
            "bidCall": None,
            "sitOutSeat": sit_out_seat,
            "callingTeam": calling_team,
            "callingTeamTricks": 0,
            "defendingTeamTricks": 0,
        }
    ]

    if not phases:
        for s in compiled:
            s["scoreChange"] = [0, 0]
        return compiled

    if bidding:
        caller = dealer if (ruleset or {}).get("dealer_bids_first") else (dealer + 1) % 4
        call_anns = bidding.get("callAnnotations") or {}
        for idx, call in enumerate(bidding.get("calls") or []):
            annot = call_anns.get(idx) if idx in call_anns else call_anns.get(str(idx))
            current_hands = [list(h) for h in compiled[-1]["hands"]]
            if has_discard and idx == order_call_idx and physical_up_card and discard:
                if discard in current_hands[dealer]:
                    current_hands[dealer].remove(discard)
                if physical_up_card not in current_hands[dealer]:
                    current_hands[dealer].append(physical_up_card)

            step_ann = (
                "\n".join(annot)
                if isinstance(annot, list)
                else (annot or f"Player {caller} called: {call}")
            )
            if has_discard and idx == order_call_idx and call_anns:
                d_ann = call_anns.get(16) if 16 in call_anns else call_anns.get("16")
                if d_ann:
                    d_text = "\n".join(d_ann) if isinstance(d_ann, list) else str(d_ann)
                    step_ann = (
                        f"{step_ann}\n[Discard] {d_text}"
                        if annot
                        else f"Player {caller} called: {call}\n[Discard] {d_text}"
                    )

            compiled.append(
                {
                    "type": "BID",
                    "description": f"Bidding: {players[caller]}",
                    "annotation": step_ann,
                    "hands": current_hands,
                    "playedCards": [None, None, None, None],
                    "bidCall": {"seat": caller, "call": call},
                    "callIndex": idx,
                    "sitOutSeat": sit_out_seat,
                    "callingTeam": calling_team,
                    "callingTeamTricks": 0,
                    "defendingTeamTricks": 0,
                }
            )
            caller = (caller + 1) % 4

    calling_tricks = 0
    defending_tricks = 0
    play = next((p for p in phases if p.get("type") == "TRICK_PLAY"), None)
    if play:
        active_hands = [list(h) for h in compiled[-1]["hands"]]
        if has_discard and physical_up_card and discard and discard in active_hands[dealer]:
            active_hands[dealer].remove(discard)
            if physical_up_card not in active_hands[dealer]:
                active_hands[dealer].append(physical_up_card)

        trump = determine_trump(deal)
        lead_seat = determine_lead_seat(deal, (ruleset or {}).get("loner_lead", "LEFT_OF_DEALER"), ruleset)
        play_anns = play.get("playAnnotations") or {}

        for trick_idx, trick_cards in enumerate(play.get("tricks") or []):
            cur_played: list[Optional[str]] = [None, None, None, None]
            for card_idx, card in enumerate(trick_cards):
                player_idx = get_player_index_in_trick(lead_seat, card_idx, sit_out_seat)
                abs_idx = trick_idx * 4 + card_idx
                active_hands[player_idx] = [c for c in active_hands[player_idx] if c != card]
                cur_played[player_idx] = card
                annot = play_anns.get(abs_idx) if abs_idx in play_anns else play_anns.get(str(abs_idx))
                compiled.append(
                    {
                        "type": "PLAY",
                        "description": f"Trick {trick_idx + 1}, Card {card_idx + 1}",
                        "annotation": (
                            "\n".join(annot)
                            if isinstance(annot, list)
                            else (annot or f"Player {player_idx + 1} played {card}")
                        ),
                        "hands": [list(h) for h in active_hands],
                        "playedCards": list(cur_played),
                        "bidCall": None,
                        "sitOutSeat": sit_out_seat,
                        "callingTeam": calling_team,
                        "callingTeamTricks": calling_tricks,
                        "defendingTeamTricks": defending_tricks,
                    }
                )

            if len(trick_cards) == (3 if sit_out_seat is not None else 4) and trump:
                winner_idx = get_winner_index(trick_cards, trump)
                lead_seat = get_player_index_in_trick(lead_seat, winner_idx, sit_out_seat)
                if lead_seat % 2 == calling_team:
                    calling_tricks += 1
                else:
                    defending_tricks += 1
                if compiled and compiled[-1]["type"] == "PLAY":
                    compiled[-1]["callingTeamTricks"] = calling_tricks
                    compiled[-1]["defendingTeamTricks"] = defending_tricks
                    compiled[-1]["trickWinnerSeat"] = lead_seat
            else:
                lead_seat = get_player_index_in_trick(lead_seat, 1, sit_out_seat)

    team0_change = 0
    team1_change = 0
    total_tricks = calling_tricks + defending_tricks
    if total_tricks > 0:
        rs = ruleset or {}
        hand_tricks = max(5, total_tricks)
        majority = (hand_tricks // 2) + 1
        if is_alone and rs.get("loner_requires_all_tricks"):
            required_maker_tricks = hand_tricks
        elif rs.get("maker_must_take_one_more"):
            required_maker_tricks = majority + 1
        else:
            required_maker_tricks = majority
        required_defender_tricks = hand_tricks - required_maker_tricks + 1
        loner_march = rs.get("loner_march_score", 4)

        if calling_tricks >= required_maker_tricks:
            pts = (loner_march if is_alone else 2) if calling_tricks == hand_tricks else 1
            if calling_team == 0:
                team0_change = pts
            else:
                team1_change = pts
        elif defending_tricks >= required_defender_tricks:
            base_euchre = (
                rs.get("loner_euchred_score")
                if is_alone and rs.get("loner_euchred_score")
                else 2
            )
            pts = (
                loner_march
                if rs.get("super_euchre") and defending_tricks == hand_tricks
                else base_euchre
            )
            if calling_team == 0:
                team1_change = pts
            else:
                team0_change = pts

    for step in compiled:
        step["scoreChange"] = [team0_change, team1_change]

    return compiled


def is_game_complete(
    score: list[int] | tuple[int, int],
    deals_played: int,
    ruleset: Optional[dict[str, Any]] = None,
) -> bool:
    """Return True when the game has met its completion condition (honoring win_by_two)."""
    rs = ruleset or {}
    num_deals = rs.get("num_deals")
    if num_deals and num_deals > 0:
        return deals_played >= num_deals

    target = rs.get("winning_score", 10)
    if target <= 0:
        return False

    if max(score[0], score[1]) < target:
        return False

    if rs.get("win_by_two"):
        return abs(score[0] - score[1]) >= 2

    return True
