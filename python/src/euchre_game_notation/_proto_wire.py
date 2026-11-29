# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""Zero-dependency Protobuf3 wire-format primitives for EGN (.egnb) and EMN (.emnb)."""

from __future__ import annotations

import struct
from typing import Iterator

WIRE_VARINT = 0
WIRE_64BIT = 1
WIRE_LEN = 2
WIRE_32BIT = 5


def encode_varint(value: int) -> bytes:
    """Encode an integer as Protobuf base-128 varint (64-bit two's complement if negative)."""
    if value < 0:
        value &= (1 << 64) - 1
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            break
    return bytes(out)


def decode_varint(buf: bytes | memoryview, pos: int) -> tuple[int, int]:
    result = 0
    shift = 0
    n = len(buf)
    while pos < n:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, pos
        shift += 7
        if shift > 70:
            raise ValueError("Malformed protobuf varint")
    raise ValueError("Truncated protobuf varint")


def to_int32(u: int) -> int:
    u &= 0xFFFFFFFF
    return u - 0x100000000 if u & 0x80000000 else u


def encode_tag(field_number: int, wire_type: int) -> bytes:
    return encode_varint((field_number << 3) | wire_type)


def encode_varint_field(field_number: int, value: int) -> bytes:
    return encode_tag(field_number, WIRE_VARINT) + encode_varint(value)


def encode_bool_field(field_number: int, value: bool) -> bytes:
    return encode_tag(field_number, WIRE_VARINT) + (b"\x01" if value else b"\x00")


def encode_double_field(field_number: int, value: float) -> bytes:
    return encode_tag(field_number, WIRE_64BIT) + struct.pack("<d", float(value))


def encode_bytes_field(field_number: int, data: bytes) -> bytes:
    return encode_tag(field_number, WIRE_LEN) + encode_varint(len(data)) + data


def encode_string_field(field_number: int, text: str) -> bytes:
    return encode_bytes_field(field_number, text.encode("utf-8"))


def encode_packed_int32_field(field_number: int, values: list[int]) -> bytes:
    if not values:
        return b""
    packed = b"".join(encode_varint(v) for v in values)
    return encode_bytes_field(field_number, packed)


def iter_fields(buf: bytes | memoryview) -> Iterator[tuple[int, int, int | bytes]]:
    """Yield (field_number, wire_type, value) for every field in a protobuf message."""
    pos = 0
    n = len(buf)
    while pos < n:
        tag, pos = decode_varint(buf, pos)
        field_number = tag >> 3
        wire_type = tag & 0x07
        if wire_type == WIRE_VARINT:
            val, pos = decode_varint(buf, pos)
            yield field_number, wire_type, val
        elif wire_type == WIRE_64BIT:
            if pos + 8 > n:
                raise ValueError("Truncated protobuf 64-bit field")
            val_bytes = bytes(buf[pos : pos + 8])
            pos += 8
            yield field_number, wire_type, val_bytes
        elif wire_type == WIRE_LEN:
            length, pos = decode_varint(buf, pos)
            if pos + length > n:
                raise ValueError("Truncated protobuf length-delimited field")
            val_bytes = bytes(buf[pos : pos + length])
            pos += length
            yield field_number, wire_type, val_bytes
        elif wire_type == WIRE_32BIT:
            if pos + 4 > n:
                raise ValueError("Truncated protobuf 32-bit field")
            val_bytes = bytes(buf[pos : pos + 4])
            pos += 4
            yield field_number, wire_type, val_bytes
        else:
            raise ValueError(f"Unsupported protobuf wire type: {wire_type}")


def decode_packed_int32(data: bytes) -> list[int]:
    out: list[int] = []
    pos = 0
    n = len(data)
    while pos < n:
        v, pos = decode_varint(data, pos)
        out.append(to_int32(v))
    return out


def decode_double(data: bytes) -> float:
    return struct.unpack("<d", data)[0]
