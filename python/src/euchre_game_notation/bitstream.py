# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""Bitstream utilities for reading and writing binary bit sequences."""

from __future__ import annotations

import base64
import math


def encode_integer(value: int, max_value: int) -> str:
    bit_len = max(1, max_value.bit_length())
    return format(value, f"0{bit_len}b")


def encode_boolean(value: bool) -> str:
    return "1" if value else "0"


def binary_string_to_base64url(binary_str: str) -> str:
    if not binary_str:
        return ""
    padded_len = math.ceil(len(binary_str) / 8) * 8
    padded = binary_str.ljust(padded_len, "0")
    data = bytes(int(padded[i : i + 8], 2) for i in range(0, padded_len, 8))
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def base64url_to_binary_string(base64_url: str) -> str:
    if not base64_url:
        return ""
    b64 = base64_url.replace("-", "+").replace("_", "/")
    pad = len(b64) % 4
    if pad:
        b64 += "=" * (4 - pad)
    raw = base64.b64decode(b64)
    return "".join(f"{b:08b}" for b in raw)


class BitReader:
    def __init__(self, binary_str: str) -> None:
        self._binary_str = binary_str
        self._pos = 0

    def read_bits(self, num_bits: int) -> str:
        if self._pos + num_bits > len(self._binary_str):
            raise ValueError("Not enough bits to read")
        bits = self._binary_str[self._pos : self._pos + num_bits]
        self._pos += num_bits
        return bits

    def remaining_bits(self) -> int:
        return len(self._binary_str) - self._pos

    def read_integer(self, max_value: int) -> int:
        bit_len = max(1, max_value.bit_length())
        bits = self.read_bits(bit_len)
        val = int(bits, 2)
        if val > max_value:
            raise ValueError(
                f"Read integer value {val} exceeds maximum allowed value {max_value}."
            )
        return val

    def read_boolean(self) -> bool:
        return self.read_bits(1) == "1"

    def has_more_bits(self) -> bool:
        return self._pos < len(self._binary_str)

    def peek_remaining(self) -> str:
        return self._binary_str[self._pos :]


def encode_string(text: str) -> str:
    raw = text.encode("utf-8")
    return encode_integer(len(raw), 65535) + "".join(f"{b:08b}" for b in raw)


def decode_string(reader: BitReader) -> str:
    length = reader.read_integer(65535)
    raw = bytes(int(reader.read_bits(8), 2) for _ in range(length))
    return raw.decode("utf-8")
