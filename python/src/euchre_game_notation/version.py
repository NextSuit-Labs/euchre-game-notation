# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""Version constants for Euchre Game Notation (EGN) Python utilities."""

import re

SCHEMA_VERSION = "1.7"
PACKAGE_VERSION = "1.7.0"
VERSION = SCHEMA_VERSION

SUPPORTED_SCHEMA_VERSION_RE = re.compile(r"^1\.[234567](?:\.\d+)?$")


def is_supported_schema_version(version: str) -> bool:
    return bool(SUPPORTED_SCHEMA_VERSION_RE.match(version))
