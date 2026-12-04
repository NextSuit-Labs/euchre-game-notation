# Euchre Game Notation — Python Utilities (`euchre-game-notation`)

Zero-dependency Python (`>= 3.10`) implementation of the **Euchre Game Notation (EGN v1.7)** and **Euchre Match Notation (EMN v1.3)** utilities—designed for ML/RL bot developers, tournament analyzers, and data pipelines.

## Features
- **Zero runtime dependencies** (pure Python stdlib — works on Python 3.10–3.14 without `protoc` or C extensions).
- **Bitpacker (V0 / V1 / V2 / V3)**: `pack_deal` & `unpack_deal` producing bit-exact Base64URL strings matching TypeScript.
- **Protobuf Binary Converters**: Read & write `.egnb` (condensed `0x01` and expanded `0x00`) and `.emnb` (`0x02`) natively.
- **Rules Engine & Hand Inference**: `infer_player_cards`, `compile_deal_steps`, `calculate_final_score`, `validate_gameplay`.
- **Canonical Hashing**: `hash_full_egn`, `hash_baseline_egn`, `convert_to_baseline_egn` matching TypeScript SHA-256 digests bit-for-bit.
- **EMN Match Suite**: `combine_egn_to_emn`, `extract_egn_from_emn`, `calculate_emn_scores`, `add_scores_to_emn`, `emn_to_binary`, `binary_to_emn`.

## Installation

From this repository (inside a virtual environment):
```bash
pip install ./python
```

Or directly from GitHub:
```bash
pip install "git+https://github.com/NextSuit-Labs/euchre-game-notation.git#subdirectory=python"
```

## Quick Example

```python
from pathlib import Path
from euchre_game_notation import (
    binary_to_egn,
    calculate_final_score,
    compile_deal_steps,
    hash_baseline_egn,
    infer_player_cards,
    validate_gameplay,
)

egn = binary_to_egn(Path("examples/VWEC Finals.egnb").read_bytes())
print("Final score:", calculate_final_score(egn))
print("Baseline hash:", hash_baseline_egn(egn))
print("Gameplay valid:", validate_gameplay(egn)["isValid"])

# Infer starting 4x5 hands and chronological state steps for ML training:
deal0 = egn["deals"][0]
hands = infer_player_cards(deal0, egn.get("metadata", {}).get("ruleset"))
steps = compile_deal_steps(deal0, egn.get("metadata"))
```

## Running Tests

```bash
PYTHONPATH=python/src python -m unittest discover -s python/tests -v
```
