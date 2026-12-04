# Euchre Game Notation (EGN) Specification

**Euchre Game Notation (.egn)** is an open-source, platform-agnostic file format specification designed to capture the complete chronological flow of a competitive Euchre game. 

Inspired by Chess PGN (Portable Game Notation), EGN provides a highly optimized, structured canvas to record the details of a Euchre game.

👉 **Curious where you can create, replay, or use `.egn` files today?** See **[What Can I Do With an EGN?](docs/what-can-i-do-with-an-egn.md)** for the full list of supported apps (NextSuit Replayer/Logger/Studio/Bot Arena, Euchre U, Trickster Cards, and open-source developer tools).

---

## 🃏 What is Euchre?

**Euchre** is a fast-paced, trick-taking card game traditionally played by four players in two partnerships using a standard 24-card deck (consisting of 9, 10, Jack, Queen, King, and Ace of each suit). The game revolves around calling a "trump" suit, in which the Jacks (known as Bowers) become the highest-ranking cards. Players bid to establish the trump suit and attempt to win at least three of the five tricks in each hand, earning points for their team.

For a comprehensive guide on gameplay, scoring, and card rankings, see the [Standard Euchre Rules](docs/base-rules.md).

---

## 🃏 What is the purpose of creating an open-source Euchre Game Notation standard?

Just as **PGN (Portable Game Notation)** revolutionized chess commentary, study, and software tools—and **Hand History** standards enabled advanced analytics and broadcast overlays for poker—**Euchre Game Notation (EGN)** was created to establish a universal, open standard for Euchre.

EGN provides a shared, machine-readable game format that enables seamless cross-communication across an entire ecosystem of tools:

- 🎮 **Web & Desktop Replayers**: Step through hands, study historical matches, and explore alternative "what-if" strategic lines.
- 📊 **Analyzers & Engine Solvers**: Evaluate bidding decisions, trick play efficiency, and EV (expected value) of various decisions.
- 🎬 **Video Overlay Renderers**: Automatically convert logged matches into broadcast-quality visual overlays for YouTube videos, live streams, and tournament broadcasts.
- 🏆 **Tournament & League Platforms**: Standardize match reporting, player standings, and hand archival across clubs, leagues, and online platforms.

By bridging digital apps, analysis tools, and video rendering pipelines under a unified standard, EGN aims to elevate Euchre content, commentary, and competitive play to the next level and bring the rich analytical depth enjoyed by games like Chess and Poker to the world of Euchre.

---

## Latest Release

- **Current npm package:** `1.7.0`
- **Schema family:** `1.7` (EGN) / `1.3` (EMN)
- **Highlights:** Added **EGN Schema v1.7** with 6 new alternate ruleset flags (`loner_requires_all_tricks`, `super_euchre`, `allow_low_no_trump`, `win_by_two`, `maker_must_take_one_more`, `dealer_bids_first`) and the `"l"` (Low No Trump) bidding call across JSON Schema, Protobuf, TypeScript & Python engines (including `isGameComplete` / `is_game_complete`), and the Baseline Replayer; added [What Can I Do With an EGN?](docs/what-can-i-do-with-an-egn.md).

See [changelog.md](changelog.md) for full release details.

---

## 💡 Core Philosophy: Deterministic Minimalism

Unlike ad-hoc database schemas or nested JSON models that duplicate real-time game states, EGN operates on a philosophy of **strict rule-engine deduction**. 

An `.egn` file purposefully strips out easily calculated metrics—such as trick winners, scoring mutations, or whose turn it is to lead. A compliant parsing engine hydrates this data into a full game state by applying the deterministic rules of Euchre to four foundational variables:
1. **The initial environment** (Who the dealer is and what card is turned up).
2. **The bidding calls** (Sequential decisions mapped clockwise from the dealer's left).
3. **The chronological play stream** (An array-of-arrays mapping card drops exactly as they hit the table).
4. **Annotations** (Optional infrastructure to log mid-hand annotations for commentary or events like renegs or misdeals).

---

## 🛠️ File Structure Example (EGN v1.7)

Under the hood, an `.egn` file utilizes human-readable, web-native JSON structural primitives:

```json
{
  "fileType": "Euchre Game Notation",
  "version": "1.6",
  "metadata": {
    "gameId": "egn_m_20260528_01",
    "title": "WEC Finals",
    "description": "Championship bracket game recorded live from local venue stream.",
    "date": "2026-05-17T19:00:00Z",
    "teamNames": ["Midwest Aces", "Great Lakes Loners"],
    "players": ["Player0", "Player1", "Player2", "Player3"],
    "initialScore": [0, 0],
    "ruleset": {
      "std": true,
      "canadian": false,
      "loner_lead": "LEFT_OF_DEALER"
    } 
  },
  "deals": [
    {
      "dealNumber": 0,
      "initialState": {
        "dealer": 3,
        "upCard": "Jd"
      },
      "phases": [
        {
          "type": "EUCHRE_BIDDING",
          "calls": ["Pass", "Pass", "Pass", "Order"],
          "isAlone": false,
          "discard": "9s",
          "callAnnotations": {
            "3": ["[?]Should go alone here although it wouldn't have worked this time."]
          }
        },
        {
          "type": "TRICK_PLAY",
          "tricks": [
            ["Ac", "Tc", "9c", "Kc"],
            ["Ah", "Kh", "Th", "Qd"],
            ["Jd", "9d", "Ad", "Kd"],
            ["Jh", "Td", "Ks", "Ts"],
            ["Qc", "Qs", "Js", "Jc"]
          ]
        }
      ]
    },
    {
      "dealNumber": 1,
      "initialState": {
        "dealer": 0,
        "upCard": "Ah"
      },
      "phases": [
        {
          "type": "EUCHRE_BIDDING",
          "calls": ["Pass", "Pass", "Order"],
          "isAlone": true,
          "discard": "Kd"
        },
        {
          "type": "TRICK_PLAY",
          "tricks": [
            ["9d", "Ad", "Ah"],
            ["Qc", "Ac", "9h"],
            ["Jh", "Jc", "Th"],
            ["Jd", "Qs", "Qh"],
            ["As", "Js", "Ts"]
          ],
          "playAnnotations": {
            "0": ["[!!]Brillian lead of next here on the S3 loner. Only way to stop it!"]
          }
        }
      ]
    },
    {
      "dealNumber": 2,
      "initialState": {
        "dealer": 1,
        "upCard": "9s"
      },
      "phases": [
        {
          "type": "EUCHRE_BIDDING",
          "calls": [
            "Pass", "Pass", "Pass", "Pass", "c"
          ],
          "isAlone": false,
          "callAnnotations": {
            "4": ["[!!]Amazing next call here for the march!"]
          }
        },
        {
          "type": "TRICK_PLAY",
          "tricks": [
            ["Ac","Tc","9c","Kc"],
            ["9h","Jh","Ah","Th"],
            ["Ad","Ts","Qs","Td"],
            ["Jh","Qh","Qc","Qd"],
            ["Ks","Kd","9d","Kh"]
          ]
        }
      ],
      "alternativeLines": [
        {
          "branchIndex": 4,
          "phases": [
            {
              "type": "EUCHRE_BIDDING",
              "calls": ["Pass", "d"],
              "isAlone": false
            },
            {
              "type": "TRICK_PLAY",
              "tricks": [
                ["Ac", "Tc", "9c", "Kc"],
                ["Qc", "Qd", "Ad", "Ts"],
                ["Ah", "Th", "9h", "Td"],
                ["Jd", "9d", "Qh", "Qs"],
                ["Td", "Jh", "Kh", "Ks"]
              ]
            }
          ]
        }
      ]
    }
  ]
}
```

---

## 🃏 Card Representation

In EGN, cards are primarily represented by a two-character string indicating their rank (Capital letter) and suit (Lowercase letter) (e.g., `"9c"`, `"Ts"`, `"Jd"`, `"Qh"`, `"Kc"`, `"As"`). However, the specification also allows for the following alternative and special representations:

* **`N`**: Can be used as an alternative notation for the 9 rank (e.g., `"Nc"` for the 9 of Clubs).
* **`R` and `L`**: Can be used to explicitly denote the Right and Left Bowers. It is important to note that the Left Bower (`"L"`) always represents the Jack of the same color as the called trump suit.
* **`Xx`**: Used to denote an unknown rank or suit (e.g., `"Xc"` for an unknown Club, `"Jx"` for an unknown Jack, or `"Xx"` for a completely unknown card). This is especially useful for incomplete game logs or hidden cards.
* **`tngh`**: Used to denote generic trump (`"t"`), next (`"n"`), green suit 1 (`"g"`) and green suit 2 (`"h"`) for when the actual suit doesn't matter to your scenario
* **`B` (Joker/Benny)**: In rulesets that include a Joker (the "Best Bower" or "Benny"), `"B"` represents the Joker.

---

## 📝 Notation Details

When implementing or parsing EGN, keep the following details in mind:

1. **Unknown/Hidden Information (`discard`)**: Depending on how the game data was recorded (e.g., manually transcribed from a live stream vs. exported from a fully observable digital game engine), the dealer's `discard` might not be known. This properties are optional in the specification and can be omitted if the data is unavailable.

2. **Trick Order and Lead Determination**: The `tricks` array records cards strictly in the chronological order they were dropped on the table. It does not explicitly state which player led each trick. Instead, the lead for the very first trick can be defaulted to the active player to the left of the dealer (except on loners when loner_lead is set to LEFT_OF_LONER). For all subsequent tricks, the lead is implicitly determined by calculating the winner of the prior trick using standard Euchre rules. This aligns with EGN's philosophy of deterministic minimalism.

3. **Annotations**: Optional commentary infrastructure for bidding or trick play. Annotations are defined under `callAnnotations` (for bidding phases) and `playAnnotations` (for trick play phases) as a map from a decision/trick index to an array of strings (e.g., `{"3": ["Order Up on Jacks", "Maker went alone"]}`).
   * **Bidding Call Indexing**: Keys `0` through `7` (or `0` to `2N-1` in variants) correspond to the 0-based index in the `calls` array.
   * **Discard Action (`"16"`)**: The dealer's discard decision when ordered up in Round 1 is annotated using the special reserved key **`"16"`** in `callAnnotations` (e.g., `{"16": ["[!]Pitched off-suit 9s, keeping the Ace-King protected"]}`). Key `16` is chosen because call indices in any standard or variant EGN deal will never exceed 15 (`calls.maxItems: 16`), ensuring zero collision across all player counts.
   * **Trick Play Indexing**: Keys `0` through `19` correspond to the 0-based play index across all tricks.
   
   Annotation strings may optionally begin with a **label tag** to classify the quality of a decision:

   | Label  | Meaning                                    |
   |--------|--------------------------------------------|
   | `[??]` | Blunder — a severely bad decision          |
   | `[?]`  | Mistake — a clear error                    |
   | `[?!]` | Dubious — questionable, probably wrong     |
   | `[!?]` | Interesting — creative, but debatable      |
   | `[!]`  | Great play — a solid, correct decision     |
   | `[!!]` | Brilliant play — an excellent decision     |

   For example: `"[??]Throwing trump here lost the hand."` or `"[!!]Perfect lone call."`. See [docs/annotations.md](docs/annotations.md) for full details.

4. **Alternative Lines (Branching)**: Analysis networks or theoretical branching plays can be specified via the optional `alternativeLines` array on any deal. Each alternative line contains a `branchIndex` (a 0-based decision index representing the point of deviation from the main game flow) and a `phases` list containing alternative Bidding or TrickPlay phases representing the sequence of alternate actions. For replayer implementation details, see [docs/replayer-logic.md](docs/replayer-logic.md).

5. **Flexible Metadata Fields**:
   * **Player Count**: The `players` array supports any number of player names (instead of being strictly restricted to a size of 4) to accommodate different gameplay variants or incomplete logs.
   * **Player Objects with External ID Tracking**: Players can be specified as simple strings or as rich player objects containing name and external ID mappings. This enables tracking the same player across multiple platforms and systems:
     ```json
     {
       "players": [
         "Simple Player Name",
         {
           "name": "Player Name",
           "playerIds": [
             { "id": "player-123", "source": "euchre-site" },
             { "id": "tournament-2026-P5", "source": "tournament-registry" }
           ]
         }
       ]
     }
     ```
     This format supports any number of external ID systems, allowing for unified player identification across Euchre websites, tournament registrations, chat community IDs, or custom platform identifiers. See [docs/player-tracking.md](docs/player-tracking.md) for implementation details.
    * **Team Names & Partnerships (`teamNames`)**: An optional 2-element tuple of strings (`[Team 0/2 Name, Team 1/3 Name]`) defining custom team names for the North/South and East/West partnerships:
      ```json
      {
        "teamNames": ["Midwest Aces", "Great Lakes Loners"],
        "players": ["Alice", "Bob", "Cheryl", "David"]
      }
      ```
    * **Flexible Date Formats**: The `date` property supports date-only strings (e.g., `2026-08-11`), ISO-8601 date-time strings with a timezone offset (e.g., `2026-05-17T19:00:00Z` or `+05:30`), or local timezone-less formats (e.g., `2026-05-30T03:51` or `2026-06-02 19:02`).

6. **Variant Rulesets**: For extensive documentation on alternate rules and regional variations supported in EGN, see [docs/alternate-rules.md](docs/alternate-rules.md).
 
7. **Bidding Calls & Shorthand Notation**:
   * **Full vs. Shorthand Notation**: Bidding calls in the `calls` array support both standard full words and shorthand single-character tokens:
     * **Pass**: `"Pass"` or shorthand `"p"`.
     * **Order Up (Round 1)**: `"Order"` or shorthand `"o"`. (Note: In Round 1 order-up calls, only `"Order"` and `"o"` are allowed).
     * **Round 2 Suit Calls**: `"s"` (Spades), `"h"` (Hearts), `"c"` (Clubs), `"d"` (Diamonds), or special variant calls `"n"` (No Trump) and `"x"` (Stick the dealer / pass round 2 where permitted).
   * **Parity and Compatibility**: Shorthand `"p"` and `"o"` are strictly non-breaking and fully interoperable. Bitpacker encoding (`.egnb`) packs shorthand calls into the exact same bit representation as full words, baseline conversions normalize `"p"` and `"o"` to preserve canonical SHA-256 baseline hashes, and the visual baseline replayer formats shorthand calls as full words.

---

## 💾 Binary Serialization (Condensed vs. Expanded)

EGN supports two binary serialization modes for storage optimization. Binary files use the **`.egnb`** (EGN Binary) extension and include a **magic byte** header that enables automatic format detection without external metadata. For complete technical specifications including all version details, see the [Condensed Binary Format Specification](docs/binary-format.md).

### 🔍 File Extensions

| Extension | Format | Description |
|---|---|---|
| `.egnb` | **Condensed** (default) | Base64URL bitpacked deals — most compact |
| `.expanded.egnb` | **Expanded** | Full Protobuf-serialized EGN structure |

### 🔍 Automatic Format Detection

All `.egnb` files begin with a single-byte **magic byte** that identifies the format:

* **`0x00`** — Expanded format (Protobuf)
* **`0x01`** — Condensed format (Base64URL bitpacked deals)

When converting binary files to JSON, the CLI automatically detects the format from this header:

```bash
# Format auto-detected from magic byte
egn-convert game.egnb game.json
# Output: "Format auto-detected: condensed" (or "expanded")
```

This allows seamless round-trip conversion without requiring the user to specify the format. Legacy binary files without a magic byte will default to condensed format.

### ⚡ Condensed Mode (Default)

In condensed mode, the `deals` list is replaced by an array of Base64URL-encoded bitpacked strings. The format is highly optimized:

* **Bitpacked Serialization**: The default format utilizes a bitstream header, dealer index, up-card, bidding calls, and played cards, and can preserve game state details like the `discard` card and `playerCards` (initial hands).
* **Support for Variant Rulesets**: Supports variable player counts (1-8 players), alternate deck sizes (24, 28, 32, or 36 cards), and the `aloneDefender` feature.
* **Backward Compatibility**: Fully compatible with older legacy and standard bitpacked stream versions. The parser automatically detects and decodes these formats.

For detailed bit-level specifications of all format versions, version detection logic, and encoding examples, see [docs/binary-format.md](docs/binary-format.md).

### 🔍 Expanded Mode

In expanded mode, the entire EGN JSON structure (including metadata, annotations, and alternative lines) is serialized directly into binary using Protobuf for maximum compatibility and ease of integration with other systems.

---

## ⏱️ Partial Games

This format can be used to denote partial games by indicating the initial score in the metadata section and only including the actions up to the point you want to highlight in the game.

---

## 🔐 Baseline EGNs

A **baseline EGN** is a deterministic, analysis-free version of a game record. It contains only the essential game flow information by stripping all optional metadata:
- Removes `callAnnotations` (bidding comments)
- Removes `playAnnotations` (trick play comments)
- Removes `alternativeLines` (branching analysis)
- Excludes obsolete `phaseNumber` (ensuring deterministic parity whether phase numbers are explicit or omitted)
- Preserves all game-critical data (bidding, play, ruleset, player info)

Baseline EGNs are useful for:
- **Deduplication**: Identify duplicate game records across systems by comparing baseline hashes
- **Fair Comparison**: Compare game records without being influenced by subjective annotations
- **Validation**: Create canonical hashes of game records for verification and auditing
- **Archival**: Store lightweight versions for long-term record keeping

Each baseline EGN has a deterministic SHA-256 hash that remains identical regardless of the source format (condensed or expanded binary) or whether phase numbers are explicitly present or omitted. Clean games without annotations hash to the exact same SHA-256 value for both baseline and full game hashes. Use the `egn-baseline` CLI tool to generate baseline versions and hashes. For more details, see [docs/determinism-of-egn.md](docs/determinism-of-egn.md).

---

## 🚀 Applications & Ecosystem

EGN is developed under the **NextSuit Labs** brand (copyrighted by **Write Words - Make Magic LLC**). The following companion applications leverage the EGN standard to analyze, render, and record Euchre games:

* **[Replayer](https://nextsuitlabs.com/replayer.html)**: Interactive desktop-grade replay and analysis board. Load `.egn` files, scrub through bidding and card drops, toggle player perspectives, edit annotations, and study alternate theoretical branching lines.
* **[Logger](https://nextsuitlabs.com/logger.html)**: Real-time speed logger allowing tournament watchers or game coordinators to record live games and immediately compile valid EGN logs.
* **[Renderer](https://nextsuitlabs.com/renderer.html)**: High-fidelity transparent overlay rendering studio and canvas editor for OBS live-stream overlays and broadcast video production.

---

## 🛠️ Command-Line Tools

The package includes several command-line utilities for working with EGN files:

### Installation

Install the package globally using npm:

```bash
npm install -g euchre-game-notation
```

Or run tools directly using `npx`:

```bash
npx egn-convert --help
```

### `egn-convert` — Format Conversion
Converts between human-readable JSON (`.egn`) files and optimized binary representations.

```bash
# JSON to condensed binary (default, most compact)
egn-convert game.egn game.egnb

# JSON to expanded binary (Protobuf)
egn-convert game.egn game.expanded.egnb --expanded

# Binary back to JSON
egn-convert game.egnb game.egn
```

### `egn-bitpack-deal` — Deal Bitpacking
Compresses specific deals from an EGN file into Base64URL-encoded bitstream strings for analysis or storage.

```bash
# Bitpack all deals
egn-bitpack-deal game.egn

# Bitpack specific deals (comma-separated indices)
egn-bitpack-deal game.egn --deals 0,2,5
```

### `egn-baseline` — Baseline Generation & Hashing
Extracts "baseline" EGN files by removing all analysis-only properties (`callAnnotations`, `playAnnotations`, `alternativeLines`) and generates deterministic SHA256 hashes. Useful for deduplication, validation, and comparing game records without analysis metadata.

```bash
# Extract baseline and hash a game
egn-baseline game.egn

# Hash only (without output file)
egn-baseline game.egn --hash
```

For details on baseline EGNs and their use cases, see [docs/determinism-of-egn.md](docs/determinism-of-egn.md).

### `egn-upgrade` — Version Migration
Upgrades older EGN files to the current v1.6 format by automatically renaming snake_case properties to camelCase, removing redundant fields, and updating the version string.

```bash
# Upgrade in-place
egn-upgrade old-game.egn

# Upgrade to new file
egn-upgrade old-game.egn new-game.egn
```

### `emn-match-combine` — Match Series Combination
Combines multiple sub-EGN files into a unified Euchre Match Notation (`.emn`) file with automatic player deduplication, master ID assignment (`p-01`, `p-02`), seat mapping, and format-aware result calculations.

```bash
# Combine games into a Best of 3 match
emn-match-combine game1.egn game2.egn game3.egn -o match.emn --format BEST_OF_N --target 3 --title "League Finals"

# Combine progressive rounds into a single match file
emn-match-combine round1.egn round2.egn round3.egn -o progressive.emn --format PROGRESSIVE --target 3 --title "Weekly Progressive"
```

### `emn-match-extract` — Match Series Extraction
Extracts one or all sub-EGN files from a unified Euchre Match Notation (`.emn`) file, automatically restoring seat-mapped player names from the master registry.

```bash
# Extract all games from a match to the directory "extracted_games"
emn-match-extract match.emn -o ./extracted_games

# Extract only Game 1 (index 0) to "game1.egn"
emn-match-extract match.emn -g 0 -o game1.egn
```

---

## 💻 Programmatic API Usage

Install the package locally in your project:

```bash
npm install euchre-game-notation
```

### 1. Schema Validation

Ensure an EGN JSON object conforms strictly to the specification:

```typescript
import { validateEgn, isEgnFile, EgnFile } from "euchre-game-notation";

const parsedData = JSON.parse(egnJsonString);

// Option A: Detailed validation result
const result = validateEgn(parsedData);
if (result.isValid) {
  console.log("Valid EGN file!");
} else {
  console.error("Schema validation errors:", result.errors);
}

// Option B: TypeScript Type Guard
if (isEgnFile(parsedData)) {
  const egn: EgnFile = parsedData; // Typecasted automatically
  console.log(`Loaded game: ${egn.metadata.title}`);
}
```

### 2. Serialization & Format Conversion

Convert between JSON strings and binary representations programmatically:

```typescript
import { convertEgnJsonToBin, convertBinToEgnJson } from "euchre-game-notation";

// Convert EGN JSON string to a condensed binary file
convertEgnJsonToBin(egnJsonString, "path/to/output.egnb", true);

// Convert a condensed binary file back to a pretty-printed EGN JSON string
const decodedJsonString = convertBinToEgnJson("path/to/output.egnb", true);
```

For browser and other in-memory runtimes, use the data-oriented exports that avoid filesystem access while preserving the same conversion logic:

```typescript
import {
  convertBinDataToEgnFile,
  convertEgnFileToBinData,
  detectBinaryFormatFromData,
  type EgnFile,
} from "euchre-game-notation";

const egnFile: EgnFile = JSON.parse(egnJsonString);

// Encode an EgnFile object into .egnb bytes.
const binaryData = convertEgnFileToBinData(egnFile, true);

// Inspect the magic byte when needed.
const format = detectBinaryFormatFromData(binaryData);

// Decode .egnb bytes back into an EgnFile object.
const decodedEgnFile = convertBinDataToEgnFile(binaryData);
```

Available conversion exports:

- `convertEgnJsonToBin` / `convertBinToEgnJson`: file-based helpers for Node.js and CLI-style workflows.
- `convertEgnJsonToBinData` / `convertBinDataToEgnJson`: JSON-string helpers that work entirely in memory.
- `convertEgnFileToBinData` / `convertBinDataToEgnFile`: browser-friendly object and byte-array helpers.
- `detectBinaryFormat` / `detectBinaryFormatFromData`: magic-byte detection for files or in-memory bytes.

All converter entry points now enforce the EGN schema at the conversion boundary:

- Binary decode validates the reconstructed `EgnFile` before returning it.
- Binary encode validates the input `EgnFile` before serializing it.
- Annotation maps reject non-numeric keys such as `__proto__`, `constructor`, and `prototype`.
- Binary inputs and outputs are capped at 8 MiB to reduce denial-of-service risk from oversized payloads.

If you need to handle untrusted binary uploads in a browser or service, these helpers now fail fast on malformed, non-conformant, or oversized inputs instead of returning partially trusted data.

### 3. Euchre Match Notation (EMN) Combining & Extraction

> **Scope:** EMN only supports standard **4-player, 2-team** Euchre formats. Each game in a match maps exactly 4 seats (`[North, East, South, West]`) — North+South form Team 0 and East+West form Team 1. Progressive Euchre (rotating partnerships) is supported via the `num_deals` ruleset, but the 4-seat structure is always required.

For programmatic EMN match creation or extraction (both in Node.js and browser/web-app environments):


```typescript
import { emn, type EgnFile } from "euchre-game-notation";

// 1. Combine multiple upgraded EGN files into a single EMN match file structure
const emnFile = emn.combineEgnToEmn(egnFilesArray, {
  format: "BEST_OF_N",
  target: 3,
  title: "Championship Series"
});

// 2. Extract a single EGN game (0-based) from an EMN file (replaces master player IDs with names)
const singleGameEgn: EgnFile = emn.extractEgnFromEmn(emnFile, 0);

// 3. Extract all EGN games from an EMN file
const allGamesEgns: EgnFile[] = emn.extractAllEgnsFromEmn(emnFile);

// 4. Calculate match standings, player points, and team scores across all games
const standings = emn.calculateEmnScores(emnFile);
console.log("Match winners:", standings.winner);
console.log("Player scores:", standings.scores);

// 5. Calculate standings and inject metadata.result into the EMN file
const updatedEmn = emn.addScoresToEmn(emnFile);

// 6. Convert EMN match file to Protobuf binary (.emnb) and back
const emnBinaryBytes: Uint8Array = emn.convertEmnFileToBinData(emnFile);
const decodedEmnFile: emn.EmnFile = emn.convertBinDataToEmnFile(emnBinaryBytes);
```

### 4. Rules, Scoring & Gameplay Validation Engine (Web & Node)

Simulate game flows, determine trick winners, calculate score changes, verify gameplay legality (reneges, duplicates, sit-out plays), and compute final match outcomes:

```typescript
import { 
  calculateFinalScore, 
  addFinalScoreToEgn, 
  calculateDealScoreChange, 
  compileDealSteps,
  determineTrump,
  determineMaker,
  determineLeadSeat,
  validateGameplay,
  validateDealGameplay
} from "euchre-game-notation";

// 1. Calculate the cumulative final score across all deals:
const finalScore = calculateFinalScore(egnFile); // e.g. [10, 9]

// 2. Inject or update metadata.finalScore:
const updatedEgn = addFinalScoreToEgn(egnFile);

// 3. Validate gameplay rules (reneges, duplicate cards, sit-out plays, trick sizes):
const validation = validateGameplay(egnFile);
if (!validation.isValid) {
  console.error("Gameplay rule violations:", validation.violations);
}

// 4. Calculate score delta for a single deal:
const [team0Delta, team1Delta] = calculateDealScoreChange(deal, egnFile.metadata);

// 5. Compile chronological step-by-step table card states:
const steps = compileDealSteps(deal, egnFile.metadata);

// 6. Calculate initial starting player cards for all 4 seats (returns complete 4x5 hands directly, or infers from bidding/discard/tricks):
const initialPlayerCards = inferPlayerCards(deal, egnFile.metadata?.ruleset);
```

#### CLI Utility: `egn-engine`

The package includes a built-in CLI tool to play through deals, verify gameplay legality, and add or verify `finalScore`:

```bash
# Display calculated game score
npx egn-engine game.egn

# Update the file in-place with the finalScore
npx egn-engine game.egn --in-place

# Check if existing finalScore matches simulated play result
npx egn-engine game.egn --check

# Validate gameplay rules (reneges, duplicate cards, trick counts)
npx egn-engine game.egn --validate-gameplay
```

#### CLI Utility: `egn-deal-cards`

Calculate or infer initial `playerCards` for each player for a specific deal or full EGN game:

```bash
# Calculate player cards for deal 1
npx egn-deal-cards game.egn --deal 1

# Extract cards for Seat 2 only (compact JSON)
npx egn-deal-cards game.egn --deal 1 --seat 2 --compact

# Display human-readable seats overview
npx egn-deal-cards game.egn --deal 1 --summary
```

### 5. Interactive Browser Tools (Zero Build Required)

The repository provides two fully client-side, zero-dependency browser applications:

1. **EGN & EMN Developer Workbench** ([`src/workbench/`](src/workbench/)):
   * **Real-time Verifiers**: Schema validation (Ajv) and full Euchre gameplay rules engine verification (detecting reneges, cards not in hand, sit-out violations, illegal bids, and duplicate cards).
   * **Full Converters**: Protobuf Binary (`.egnb`, `.emnb`) encode/decode with download and size comparison metrics, deal bitpacking and unpacking, baseline stripping and canonical SHA-256 hashing, and legacy v1.0/v1.1 file upgrader.
   * **Cross-Format Suite**: Match Combiner (`combineEgnToEmn`) to merge multiple sub-EGNs into an EMN series with auto-standings calculation, and Match Extractor (`extractEgnFromEmn`, `extractAllEgnsFromEmn`) with master player name resolution.
   * **Quick Launch**: Double-click [`src/workbench/index.html`](src/workbench/index.html) or run `npx serve src/workbench`.

2. **EGN Baseline Replayer** ([`src/baseline-replayer/`](src/baseline-replayer/)):
   * Lightweight 4-player visual table and step-by-step game replayer.
   * Supports dealer discard & upcard pickup, bidding badges, trick center cards, and mid-hand annotations.
   * Direct bridge from the Workbench via the **"▶ Replay Game"** button.
   * Quick Launch: Double-click [`src/baseline-replayer/index.html`](src/baseline-replayer/index.html).

### 6. Euchre Bot Arena & Baseline Bot Server

The **[Euchre Bot Arena](https://nextsuit.org/bots)** is an open, high-throughput Euchre AI arena pitting external bot engines against each other across thousands of duplicate rotating-partner games — with native binary `.egnb` / `.emnb` logging and instant Replayer inspection.

To help bot developers get started quickly, this repository includes a standalone, MIT-licensed starter bot server in [`src/baseline-bot/`](src/baseline-bot/):
* **Zero Runtime Dependencies**: Pure Node.js 18+ (`http`, `crypto`, `zlib`, `fs`, `path`) with no `npm install` or build step required.
* **Two Run Modes (HTTP Server or Outbound Client Tunnel)**: Run as a standard HTTPS/HTTP server (`npm start`) or connect outbound over WSS from any local/GPU machine with zero hosting costs via `npm run start:tunnel` (powered by [`src/baseline-bot/nextsuit-bridge.cjs`](src/baseline-bot/nextsuit-bridge.cjs), which can also tunnel external Python/Rust/Go/C++ local bots via `npm run bridge`).
* **Full Protocol v1.0 & v1.1 Support**: Handles Standard JSON, Compact JSON (including `lh` last-hand summaries), and Binary `EB` v1/v2 → `ER` v1 batch encodings, gzip compression, HMAC-SHA256 authentication (`ARENA_HMAC_SECRET`), `X-Arena-Timeout-Ms` deadline forwarding, `/v1/tournament-start`, and `/v1/game-end`.
* **Pluggable AI Brain**: Replace `chooseAction(request)` in [`src/baseline-bot/lib/strategy.js`](src/baseline-bot/lib/strategy.js) or pass an async `decideFn` / `decideBatchFn` to `createBotServer`, backed by full TypeScript definitions in [`src/baseline-bot/types.d.ts`](src/baseline-bot/types.d.ts).
* **Built-In Self-Test**: Run `npm --prefix src/baseline-bot test` to verify all endpoints, encodings, auth, rules, and WSS Client Tunnel roundtrips locally.

See [`src/baseline-bot/README.md`](src/baseline-bot/README.md) for the full schema reference, deployment guide, and protocol notes.

### 7. Python Utilities (`python/`)

For ML/RL bot developers, data scientists, and Python tooling, this repository includes a zero-dependency Python (`>= 3.10`) package in [`python/`](python/):

```bash
pip install "git+https://github.com/NextSuit-Labs/euchre-game-notation.git#subdirectory=python"
```

* **Zero Runtime Dependencies**: Pure Python stdlib—no `protoc` or C extensions required.
* **Bit-Exact Parity with TypeScript**: Supports V0/V1/V2/V3 deal bitpacking (`pack_deal`, `unpack_deal`), `.egnb` / `.emnb` Protobuf binary conversion, rules engine & hand inference (`infer_player_cards`, `compile_deal_steps`, `calculate_final_score`), gameplay validation, canonical SHA-256 hashing, and the full EMN v1.3 suite.

See [`python/README.md`](python/README.md) for usage examples and test instructions.

### 🔒 Security & Safe Rendering Guidelines

The EGN schema guarantees type correctness, structural validity, and field length limits (such as a maximum of 128 characters for a game title). However, the schema **does not restrict or sanitize HTML/XML characters** (such as `<` and `>`) in free-text fields (including `title`, `description`, player names, and commentary annotations). Avoiding these character restrictions at the schema level is intentional; it allows users to write natural mathematical comparisons (e.g., `score < 10`) and structural arrows (e.g., `->`) in game commentary and names.

Consequently, client applications (replayers, loggers, overlay renderers, and web portals) are responsible for performing **context-aware output encoding**:

* **Vanilla Javascript:** Use safe DOM properties like `element.textContent` rather than `element.innerHTML` when displaying titles, player names, or descriptions.
* **Modern Frameworks (React, Vue, etc.):** Standard text interpolation (e.g., `{player.name}` in React) automatically escapes text content and should be preferred.
* **Markdown Commentary:** If rendering descriptions or annotations as markdown, parse the markdown and sanitize the resulting HTML using a robust library (such as `DOMPurify`) before placing it in the DOM.
* **Attributes and Links:** Properly escape attributes if injecting user content (e.g., `<span data-name="...">`), and validate URL schemes for any links or sources to prevent `javascript:` injection.
