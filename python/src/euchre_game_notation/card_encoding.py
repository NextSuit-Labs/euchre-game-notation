# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""Card deck constants and encoding utilities matching euchre-game-notation."""

from __future__ import annotations

from typing import Sequence

from .bitstream import encode_integer

SUITS: list[str] = ["s", "h", "c", "d"]

ALL_RANKS: list[str] = [
    "2", "3", "4", "5", "6", "7",
    "8", "9", "T", "J", "Q", "K", "A",
]

ALL_RANKS_WITH_CAVALIER: list[str] = [
    "2", "3", "4", "5", "6", "7",
    "8", "9", "T", "J", "C", "Q", "K", "A",
]

TRIUMPHS: list[str] = [str(i) for i in range(22)]

MIN_RANK_TO_CODE: dict[int, int] = {9: 0, 8: 1, 7: 2, 6: 3, 2: 4}
CODE_TO_MIN_RANK: list[int] = [9, 8, 7, 6, 2]


def build_deck(
    min_rank: int = 9,
    include_cavalier: bool = False,
    include_triumphs: bool = False,
) -> list[str]:
    rank_str = str(min_rank)
    rank_array = ALL_RANKS_WITH_CAVALIER if include_cavalier else ALL_RANKS
    start_idx = rank_array.index(rank_str) if rank_str in rank_array else rank_array.index("9")
    ranks = rank_array[start_idx:]
    cards = [f"{rank}{suit}" for rank in ranks for suit in SUITS]
    if include_triumphs:
        cards.extend(TRIUMPHS)
    return cards


STANDARD_DECK: list[str] = build_deck(9)
FULL_52_CARD_DECK: list[str] = build_deck(2)
FULL_78_CARD_DECK: list[str] = build_deck(2, True, True)


def encode_card(card: str, cards_remaining: Sequence[str]) -> str:
    try:
        index = cards_remaining.index(card)
    except ValueError as exc:
        raise ValueError(f"Card {card} not found in remaining cards.") from exc
    return encode_integer(index, len(cards_remaining) - 1)


def encode_card_from_deck(card: str, deck: Sequence[str]) -> str:
    try:
        index = deck.index(card)
    except ValueError as exc:
        raise ValueError(f"Card {card} not found in deck.") from exc
    return encode_integer(index, len(deck) - 1)


def encode_r1_call(call: str) -> str:
    return "0" if call in ("Pass", "p") else "1"


def encode_r2_call(call: str, possible_suits: Sequence[str]) -> str:
    if call in ("Pass", "p"):
        return "00"
    ch = call[0].lower()
    index = possible_suits.index(ch) + 1
    return encode_integer(index, 3)
