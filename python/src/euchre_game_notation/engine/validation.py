# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""Gameplay legality validation (reneges, duplicate cards, sit-out plays, illegal bids)."""

from __future__ import annotations

from typing import Any, Optional

from ..bitpacker import unpack_deal
from .rules import (
    determine_lead_seat,
    determine_maker,
    determine_trump,
    get_left_bower_suit,
    get_upcard_suit,
    get_winner_index,
    is_benny,
    is_pass,
    normalize_card_id,
)


def get_effective_suit(card: str, trump: Optional[str]) -> str:
    if not card:
        return ""
    if is_benny(card):
        if not trump:
            return ""
        t = trump.lower()
        if t in ("s", "h", "c", "d"):
            return t
        if t == "n":
            return "b"
        return ""
    if len(card) < 2:
        return ""
    rank = card[0]
    printed = card[1].lower()
    if trump:
        t = trump.lower()
        if rank == "J" and printed == get_left_bower_suit(t):
            return t
    return printed


def get_sit_out_seats(
    deal: dict[str, Any],
    ruleset: Optional[dict[str, Any]] = None,
    num_players: int = 4,
) -> set[int]:
    sit_outs: set[int] = set()
    phases = deal.get("phases") or []
    bidding = next((p for p in phases if p.get("type") == "EUCHRE_BIDDING"), None)
    if not bidding:
        return sit_outs
    maker = determine_maker(deal, ruleset)
    if bidding.get("isAlone") and maker is not None:
        sit_outs.add((maker + num_players // 2) % num_players)
    if (
        ruleset
        and ruleset.get("defend_alone")
        and isinstance(bidding.get("aloneDefender"), int)
        and bidding["aloneDefender"] >= 0
    ):
        sit_outs.add((bidding["aloneDefender"] + num_players // 2) % num_players)
    return sit_outs


def get_active_player_seat(
    lead_seat: int,
    card_index: int,
    sit_out_seats: set[int],
    num_players: int = 4,
) -> int:
    player = lead_seat
    count = 0
    while count < card_index:
        player = (player + 1) % num_players
        if player not in sit_out_seats:
            count += 1
    return player


def validate_deal_gameplay(
    deal: dict[str, Any] | str,
    metadata: Optional[dict[str, Any]] = None,
    deal_index: int = 0,
    *,
    check_hand_inventory: bool = True,
    allow_partial_hands: bool = False,
) -> dict[str, Any]:
    violations: list[dict[str, Any]] = []
    meta = metadata or {}
    ruleset = meta.get("ruleset")
    num_players = (ruleset or {}).get("num_players", 4)
    unpacked = unpack_deal(deal, deal_index) if isinstance(deal, str) else deal

    init = unpacked.get("initialState") or {}
    up_card = init.get("upCard")
    physical_up_card = normalize_card_id(up_card) if up_card else None
    upcard_suit = get_upcard_suit(up_card)

    dealt_seen: dict[str, str] = {}
    if up_card and physical_up_card:
        if is_benny(up_card) and not (ruleset and ruleset.get("joker")):
            violations.append(
                {
                    "code": "ILLEGAL_JOKER_CARD",
                    "dealIndex": deal_index,
                    "card": up_card,
                    "message": f"Upcard '{up_card}' is a Benny (Joker), but ruleset.joker is not enabled.",
                }
            )
        dealt_seen[physical_up_card] = "upcard"
    raw_pc = init.get("playerCards")
    if isinstance(raw_pc, list):
        for seat_idx, hand in enumerate(raw_pc):
            if isinstance(hand, list):
                for card in hand:
                    if is_benny(card) and not (ruleset and ruleset.get("joker")):
                        violations.append(
                            {
                                "code": "ILLEGAL_JOKER_CARD",
                                "dealIndex": deal_index,
                                "seatIndex": seat_idx,
                                "card": card,
                                "message": f"Seat {seat_idx} was dealt Benny (Joker) '{card}', but ruleset.joker is not enabled.",
                            }
                        )
                    norm_card = normalize_card_id(card)
                    if norm_card in dealt_seen:
                        violations.append(
                            {
                                "code": "DUPLICATE_CARD_DEALT",
                                "dealIndex": deal_index,
                                "seatIndex": seat_idx,
                                "card": card,
                                "message": f"Card {card} was dealt to seat {seat_idx}, but was already present in {dealt_seen[norm_card]}.",
                            }
                        )
                    else:
                        dealt_seen[norm_card] = f"seat {seat_idx} starting hand"

    phases = unpacked.get("phases") or []
    bidding = next((p for p in phases if p.get("type") == "EUCHRE_BIDDING"), None)
    trump = determine_trump(unpacked)
    maker = determine_maker(unpacked, ruleset)
    sit_out_seats = get_sit_out_seats(unpacked, ruleset, num_players)

    if bidding:
        calls = bidding.get("calls") or []
        if len(calls) > num_players * 2:
            violations.append(
                {
                    "code": "INVALID_BID_COUNT",
                    "dealIndex": deal_index,
                    "expected": f"<= {num_players * 2}",
                    "actual": len(calls),
                    "message": f"Too many bidding calls in deal {deal_index}: found {len(calls)}.",
                }
            )
        first_non_pass = next((i for i, c in enumerate(calls) if not is_pass(c)), -1)
        if first_non_pass != -1:
            bid_call = calls[first_non_pass]
            norm_bid = bid_call.lower() if isinstance(bid_call, str) else ""
            if first_non_pass < num_players and norm_bid in ("n", "l"):
                violations.append(
                    {
                        "code": "ILLEGAL_BID_SUIT",
                        "dealIndex": deal_index,
                        "expected": "Order/Pass in round 1",
                        "actual": bid_call,
                        "message": f"Player called '{bid_call}' in round 1, which is only allowed in round 2.",
                    }
                )
            if norm_bid == "n" and not (ruleset and ruleset.get("allow_no_trump")):
                violations.append(
                    {
                        "code": "ILLEGAL_BID_SUIT",
                        "dealIndex": deal_index,
                        "expected": "Trump suit (allow_no_trump is false)",
                        "actual": bid_call,
                        "message": "Player called No Trump ('n'), but ruleset.allow_no_trump is not enabled.",
                    }
                )
            if norm_bid == "l" and not (ruleset and ruleset.get("allow_low_no_trump")):
                violations.append(
                    {
                        "code": "ILLEGAL_BID_SUIT",
                        "dealIndex": deal_index,
                        "expected": "Trump suit (allow_low_no_trump is false)",
                        "actual": bid_call,
                        "message": "Player called Low No Trump ('l'), but ruleset.allow_low_no_trump is not enabled.",
                    }
                )
            if first_non_pass >= num_players and upcard_suit and norm_bid == upcard_suit:
                violations.append(
                    {
                        "code": "ILLEGAL_BID_SUIT",
                        "dealIndex": deal_index,
                        "expected": f"Suit other than '{upcard_suit}'",
                        "actual": bid_call,
                        "message": f"Player called turned-down suit '{bid_call}' in round 2.",
                    }
                )
        alone_def = bidding.get("aloneDefender")
        if isinstance(alone_def, int) and alone_def >= 0:
            if not (ruleset and ruleset.get("defend_alone")):
                violations.append(
                    {
                        "code": "ILLEGAL_ALONE_DEFENDER",
                        "dealIndex": deal_index,
                        "seatIndex": alone_def,
                        "message": f"Seat {alone_def} declared aloneDefender, but defend_alone is not enabled.",
                    }
                )
            elif maker is not None and alone_def % 2 == maker % 2:
                violations.append(
                    {
                        "code": "ILLEGAL_ALONE_DEFENDER",
                        "dealIndex": deal_index,
                        "seatIndex": alone_def,
                        "message": f"Seat {alone_def} cannot defend alone on maker's team.",
                    }
                )

        dealer = init.get("dealer", 0)
        if 0 <= first_non_pass < num_players and bidding.get("discard") and isinstance(raw_pc, list):
            if dealer < len(raw_pc) and isinstance(raw_pc[dealer], list) and len(raw_pc[dealer]) == 5:
                valid_opts = set(raw_pc[dealer]) | ({physical_up_card} if physical_up_card else set())
                if bidding["discard"] not in valid_opts:
                    violations.append(
                        {
                            "code": "INVALID_DISCARD",
                            "dealIndex": deal_index,
                            "seatIndex": dealer,
                            "card": bidding["discard"],
                            "message": f"Dealer discarded {bidding['discard']}, not in hand or upcard.",
                        }
                    )

    play = next((p for p in phases if p.get("type") == "TRICK_PLAY"), None)
    if play:
        tricks = play.get("tricks") or []
        if not allow_partial_hands and len(tricks) != 5:
            violations.append(
                {
                    "code": "INVALID_TRICK_COUNT",
                    "dealIndex": deal_index,
                    "expected": 5,
                    "actual": len(tricks),
                    "message": f"Deal {deal_index} has {len(tricks)} tricks, expected 5.",
                }
            )
        expected_cpt = num_players - len(sit_out_seats)
        played_in_deal: dict[str, tuple[int, int]] = {}

        hands_known = (
            isinstance(raw_pc, list)
            and len(raw_pc) == num_players
            and all(isinstance(h, list) and len(h) == 5 for h in raw_pc)
        )
        player_hands = [list(h) for h in raw_pc] if hands_known else [[] for _ in range(num_players)]
        if hands_known:
            dealer = init.get("dealer", 0)
            calls = (bidding or {}).get("calls") or []
            call_idx = next((i for i, c in enumerate(calls) if not is_pass(c)), -1)
            if 0 <= call_idx < num_players and physical_up_card:
                player_hands[dealer].append(physical_up_card)
                disc = (bidding or {}).get("discard")
                if disc and disc in player_hands[dealer]:
                    player_hands[dealer].remove(disc)

        lead_seat = determine_lead_seat(
            unpacked, (ruleset or {}).get("loner_lead", "LEFT_OF_DEALER"), ruleset
        )

        for trick_idx, trick_cards in enumerate(tricks):
            if len(trick_cards) != expected_cpt:
                violations.append(
                    {
                        "code": "INVALID_CARDS_PER_TRICK",
                        "dealIndex": deal_index,
                        "trickIndex": trick_idx,
                        "expected": expected_cpt,
                        "actual": len(trick_cards),
                        "message": f"Trick {trick_idx + 1} has {len(trick_cards)} cards, expected {expected_cpt}.",
                    }
                )
            led_eff: Optional[str] = None
            for card_idx, card in enumerate(trick_cards):
                seat = get_active_player_seat(lead_seat, card_idx, sit_out_seats, num_players)
                if seat in sit_out_seats:
                    violations.append(
                        {
                            "code": "SIT_OUT_PLAYED",
                            "dealIndex": deal_index,
                            "trickIndex": trick_idx,
                            "cardIndex": card_idx,
                            "seatIndex": seat,
                            "card": card,
                            "message": f"Seat {seat} played {card} while sitting out.",
                        }
                    )
                if is_benny(card) and not (ruleset and ruleset.get("joker")):
                    violations.append(
                        {
                            "code": "ILLEGAL_JOKER_CARD",
                            "dealIndex": deal_index,
                            "trickIndex": trick_idx,
                            "cardIndex": card_idx,
                            "seatIndex": seat,
                            "card": card,
                            "message": f"Seat {seat} played Benny (Joker) '{card}' in trick {trick_idx + 1}, but ruleset.joker is not enabled.",
                        }
                    )
                if card in played_in_deal:
                    prev_t, _ = played_in_deal[card]
                    violations.append(
                        {
                            "code": "DUPLICATE_CARD_PLAYED",
                            "dealIndex": deal_index,
                            "trickIndex": trick_idx,
                            "cardIndex": card_idx,
                            "seatIndex": seat,
                            "card": card,
                            "message": f"Card {card} already played in trick {prev_t + 1}.",
                        }
                    )
                else:
                    played_in_deal[card] = (trick_idx, card_idx)

                eff_suit = get_effective_suit(card, trump)
                if card_idx == 0:
                    led_eff = eff_suit
                elif led_eff and eff_suit != led_eff and hands_known and check_hand_inventory:
                    if any(get_effective_suit(c, trump) == led_eff for c in player_hands[seat]):
                        violations.append(
                            {
                                "code": "RENEGE",
                                "dealIndex": deal_index,
                                "trickIndex": trick_idx,
                                "cardIndex": card_idx,
                                "seatIndex": seat,
                                "card": card,
                                "expected": f"Card of suit '{led_eff}'",
                                "actual": card,
                                "message": f"Seat {seat} reneged in trick {trick_idx + 1}.",
                            }
                        )

                if hands_known and check_hand_inventory:
                    if card not in player_hands[seat]:
                        violations.append(
                            {
                                "code": "CARD_NOT_IN_HAND",
                                "dealIndex": deal_index,
                                "trickIndex": trick_idx,
                                "cardIndex": card_idx,
                                "seatIndex": seat,
                                "card": card,
                                "message": f"Seat {seat} played {card} not in hand.",
                            }
                        )
                    else:
                        player_hands[seat].remove(card)

            if len(trick_cards) == expected_cpt and trump:
                winner_idx = get_winner_index(trick_cards, trump)
                lead_seat = get_active_player_seat(lead_seat, winner_idx, sit_out_seats, num_players)
            else:
                lead_seat = get_active_player_seat(lead_seat, 1, sit_out_seats, num_players)

    return {"isValid": len(violations) == 0, "violations": violations}


def validate_gameplay(
    egn: dict[str, Any],
    *,
    check_hand_inventory: bool = True,
    allow_partial_hands: bool = False,
) -> dict[str, Any]:
    all_violations: list[dict[str, Any]] = []
    meta = egn.get("metadata") or {}
    for idx, deal in enumerate(egn.get("deals") or []):
        res = validate_deal_gameplay(
            deal,
            meta,
            idx,
            check_hand_inventory=check_hand_inventory,
            allow_partial_hands=allow_partial_hands,
        )
        all_violations.extend(res["violations"])
    return {"isValid": len(all_violations) == 0, "violations": all_violations}
