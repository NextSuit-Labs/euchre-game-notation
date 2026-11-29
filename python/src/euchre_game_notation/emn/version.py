# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""EMN schema version constants."""

import re

EMN_SCHEMA_VERSION = "1.3"
SUPPORTED_EMN_SCHEMA_VERSION_RE = re.compile(r"^1\.[123](?:\.\d+)?$")


def is_supported_emn_schema_version(version: str) -> bool:
    return bool(SUPPORTED_EMN_SCHEMA_VERSION_RE.match(version))
