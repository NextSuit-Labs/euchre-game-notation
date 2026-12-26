# NextSuit Arena — Bot Engine Protocol Specification (v1.0 & v1.1 Additions)

> [!WARNING]
> **Deprecated — Moved to [`NextSuit-Labs/nextsuit-arena/bot-arena/spec/protocol-v1.md`](https://github.com/NextSuit-Labs/nextsuit-arena/blob/main/bot-arena/spec/protocol-v1.md).**
> This copy is frozen and will no longer receive updates.

> **Status:**
> - **Protocol `1.0`:** Live in production across HTTP (`server_http`) and WebSocket (`client_ws`).
> - **Protocol `1.1`:** Backwards-compatible extension adding `lastHand` summaries and optional `/v1/game-end` callbacks.

---

## 1. Transport Modes & Authentication

NextSuit Arena supports two transport modes using the exact same logical protocol:

### 1.1 Server HTTP (`connectionMode: "server_http"`)
The Arena sends HTTPS requests to your bot's public base URL (`GET /v1/health`, `POST /v1/tournament-start`, `POST /v1/decide`, `POST /v1/decide-batch`, and in v1.1 optionally `POST /v1/game-end`).

Every `POST` request is signed with your bot's `ARENA_HMAC_SECRET`:
- **`X-Arena-Timestamp`**: Unix epoch timestamp in seconds (reject if skew `> 300s`).
- **`X-Arena-Signature`**: `sha256=<hex>` computed as:
  ```
  HMAC-SHA256(key = ARENA_HMAC_SECRET, message = `${timestamp}.${rawRequestBodyBytes}`)
  ```
  *(Note: compute over the exact raw wire bytes **before** gunzip decompression!)*
- **`X-Arena-Timeout-Ms`**: Hard deadline in milliseconds for `/v1/decide`, `/v1/decide-batch`, and `/v1/game-end`.
- **`X-Arena-Run-Id`** *(optional)*: Active tournament run ID (`run_...`), sent on `/v1/tournament-start`, `/v1/decide`, `/v1/decide-batch` (across JSON, Compact JSON, and Binary), and `/v1/game-end` during tournament runs so bots can correlate decisions back to `TOURNAMENT_START` (including across concurrent runs/divisions). Omitted on standalone compliance probes.
- **`X-Arena-Prev-Surplus-Ms` / `X-Arena-Prev-Budget-Ms` / `X-Arena-Prev-Timed-Out`** *(optional)*: Sent starting on the 2nd `/v1/decide` or `/v1/decide-batch` dispatch of a run (across all encodings) to report server-observed timing from the previous dispatch. `X-Arena-Prev-Surplus-Ms = prevBudgetMs - prevElapsedMs` (signed integer; negative when the previous reply exceeded the advertised budget, and `X-Arena-Prev-Timed-Out: 1` is included if the previous dispatch timed out). Bots can use this to measure real RTT overhead and dynamically tune their search budget.

### 1.2 WebSocket (`connectionMode: "client_ws"`)
Your bot connects outbound to `wss://arena.nextsuit.org/ws/bot` (natively or via `nextsuit-bridge.cjs`).

**Upgrade Handshake Headers:**
- `X-Arena-Bot-Id`: `<botId>`
- `X-Arena-Timestamp`: Unix epoch seconds (`±60s` skew window)
- `X-Arena-Nonce`: Random string (`8..128` chars, single-use replay-protected for 65s)
- `X-Arena-Signature`: `sha256=<hex>` over `` `${timestamp}.WS_CONNECT:${botId}:${nonce}` ``

**Multiplexed Frames over `/ws/bot`:**
- **JSON Text Frame (Arena → Bot):**
  ```json
  {
    "corrId": 42,
    "op": "health | tournament_start | decide | decide_batch | game_end (v1.1)",
    "encoding": "json | compact-json",
    "timeoutMs": 1000,
    "runId": "run_abc123",
    "payload": { ... }
  }
  ```
  *(Optional `runId` and `prevTiming: { surplusMs, budgetMs, timedOut }` are included on `decide` / `decide_batch` JSON envelopes during tournament runs and forwarded by `nextsuit-bridge.cjs` as `X-Arena-Run-Id` and `X-Arena-Prev-*` headers.)*
- **JSON Text Frame (Bot → Arena):**
  ```json
  {
    "corrId": 42,
    "statusCode": 200,
    "ok": true,
    "payload": { ... }
  }
  ```
  *(Optional `ok?: boolean` and `error?: string` fields are accepted; if `ok === false` and `payload` is omitted, the Arena reads `{ error }` as the error payload.)*
- **Binary Frame (Arena → Bot, `decide_batch` with `binary` encoding):**
  - **v1 (default / legacy bridges):** `[0..3] corrId (uint32 BE)` | `[4..5] timeoutMs (uint16 BE)` | `[6..] EB Binary Batch Request`
  - **v2 / v3 (opt-in via `X-Arena-Bridge-Version: 2` or `3` on WS upgrade, used by `nextsuit-bridge.cjs` v2+):** `[0..3] corrId (uint32 BE)` | `[4..5] timeoutMs (uint16 BE)` | `[6] flags (bit0=hasPrevTiming, bit1=prevTimedOut)` | `[7..8] prevSurplusMs (int16 BE)` | `[9..10] prevBudgetMs (uint16 BE)` | `[11..] EB Binary Batch Request`
- **Binary Frame (Bot → Arena):**
  `[0..3] corrId (uint32 BE)` | `[4..5] statusCode (uint16 BE, e.g. 200)` | `[6..] ER Binary Batch Response` *(or UTF-8 error text when `statusCode !== 200`)*
- **Compression (`permessage-deflate`, RFC 7692):** `/ws/bot` supports optional `permessage-deflate` negotiation (`serverNoContextTakeover: false`, `clientNoContextTakeover: true`, `threshold: 256 B`). `nextsuit-bridge.cjs` **v3** negotiates it automatically with a 4 MB inflate-bomb cap (`1009`), cutting JSON tunnel payloads by 93–97% with zero bot code changes. Legacy v1/v2 bridges and native WS clients that do not send `Sec-WebSocket-Extensions` continue receiving uncompressed frames.
- **Reconnect Grace (`4,000 ms`):** On an unexpected tunnel drop during a run, in-flight and newly arriving decision requests wait up to `4,000 ms` (anchored to the drop, capped per run) for the bridge to reconnect before counting as a transport fault. An in-flight decision keeps its original deadline and is never granted extra think time.
- **Heartbeat:** Arena sends WebSocket `ping` every `25s`; clients must respond with `pong`.
- **WebSocket Close Codes:**
  - **Non-retryable (do not auto-reconnect):** `1008` (too many unsolicited frames), `4001` (replaced by newer connection for same bot), `4002` (disconnected by server / HMAC secret rotated / bot deleted), `4003` (bot auto-suspended).
  - **Transient (reconnect with backoff):** `1001` (server shutting down / deploy restart), `1006` (abnormal network drop), `1009` (frame or inflated message exceeded max size).

---

## 2. Canonical Enums & Card ID Table

| Enum | Index `0` | Index `1` | Index `2` | Index `3` | Index `4` | None / Sentinel |
|---|---|---|---|---|---|---|
| **Seat (`SeatIndex`)** | `N` | `E` | `S` | `W` | — | `-1` (Compact) / `4` (Binary 3-bit) |
| **Suit (`SuitIndex`)** | `s` (`♠`) | `h` (`♥`) | `c` (`♣`) | `d` (`♦`) | — | `-1` (Compact) / `4` (Binary 3-bit) |
| **DecisionType (`dt`)** | `BID_ROUND_1` | `BID_ROUND_2` | `DISCARD` | `PLAY_CARD` | — | — |
| **BidHistoryAction** | `PASS` | `ORDER_UP` | `CALL_TRUMP` | — | — | — |
| **BotAction (`actionType`)** | `PASS` | `ORDER_UP` | `CALL_TRUMP` | `DISCARD` | `PLAY_CARD` | — |

**Card ID Mapping (`0..23`, matching `euchre-game-notation` `STANDARD_DECK`):**

| ID | Card | ID | Card | ID | Card | ID | Card |
|---:|:---|---:|:---|---:|:---|---:|:---|
| `0` | `9s` | `6` | `Tc` | `12` | `Qs` | `18` | `Kc` |
| `1` | `9h` | `7` | `Td` | `13` | `Qh` | `19` | `Kd` |
| `2` | `9c` | `8` | `Js` | `14` | `Qc` | `20` | `As` |
| `3` | `9d` | `9` | `Jh` | `15` | `Qd` | `21` | `Ah` |
| `4` | `Ts` | `10` | `Jc` | `16` | `Ks` | `22` | `Ac` |
| `5` | `Th` | `11` | `Jd` | `17` | `Kh` | `23` | `Ad` |

*(Formula: `cardId = rankIndex * 4 + suitIndex`, where `ranks = [9, T, J, Q, K, A]` and `suits = [s, h, c, d]`. Sentinel for absent/hidden card: `-1` in Compact JSON, `0xff` in Binary `EB`.)*

---

## 3. Protocol v1.0 — Full Schema Reference

### 3.1 `GET /v1/health` (Liveness & Capability Negotiation)
**Response (`200 OK`, `application/json`):**
```json
{
  "status": "ok",
  "protocolVersion": "1.0",
  "bot": {
    "name": "BowerNet",
    "version": "1.4.2",
    "author": "Alice",
    "language": "Python"
  },
  "capabilities": {
    "batch": true,
    "maxBatchSize": 128,
    "encodings": ["binary", "compact-json", "json"],
    "compression": ["gzip", "none"],
    "omitLegalActions": true
  }
}
```
- Arena selects the highest-priority mutually supported encoding (`binary` > `compact-json` > `json`) and compression (`gzip` > `none` for HTTP requests `> 1,400 B` JSON or `> 2,048 B` binary `EB` when net savings are `>= 64 B`; over WebSocket `/ws/bot`, optional RFC 7692 `permessage-deflate` compresses frames `>= 256 B` when negotiated).
- When `batch: true` and `binary` or `compact-json` are negotiated, live single-decision ticks are also dispatched as size-1 batches on `/v1/decide-batch` (preserving the `1,000 ms` single-decision timeout budget).

### 3.2 `POST /v1/tournament-start` (Optional Pre-Flight Handshake)
Sent before a tournament starts. Bots that do not implement it may return `404` (Arena proceeds normally). Return `200` (`{ "accepted": true }`) to accept, or `403` / `503` to decline. Subsequent `/v1/decide`, `/v1/decide-batch`, and `/v1/game-end` calls carry the matching `X-Arena-Run-Id` HTTP header (and `runId` on WS JSON frames).

```json
{
  "protocolVersion": "1.0",
  "event": "TOURNAMENT_START",
  "runId": "run_abc123",
  "runName": "Fixed-Hand Cross-Table Duplicate (8 Hands · 24 Games/Entrant)",
  "format": "FIXED_HAND_DUPLICATE_PODS",
  "division": "std_10_individual",
  "rules": {
    "targetScore": 0,
    "fixedHands": 8,
    "stickTheDealer": true,
    "canadianLoner": false,
    "defendAlone": false
  },
  "totalGamesForBot": 24,
  "expectedMaxDecisions": 1536,
  "expiresAt": "2026-11-29T20:15:00.000Z",
  "seedCommitment": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
}
```

- `context` *(optional)*: `"rated_play"` when the run is a Rated Play pod. Absent in scheduled tournaments.

#### Two kinds of games: `targetScore` and `fixedHands`
| Game | `targetScore` | `fixedHands` | How it ends |
|---|---|---|---|
| Play to a score | The score, e.g. `10` | Absent (`0` in Binary) | First side to reach `targetScore` wins |
| Fixed-Hand Duplicate and Progressive | `0` | Hands per game, e.g. `8` | After `fixedHands` hands; `scores` can pass 10 |

Check `fixedHands > 0` first. In those games nobody wins by reaching a score, so play for points. What counts depends on the format:

| `format` | What the standings count |
|---|---|
| `FIXED_HAND_DUPLICATE_PODS` | Your side's points minus the opponents', compared with the other tables that play the same cards |
| `PROGRESSIVE` | The points your side scores. What opponents score is only a tie-breaker |

Decision requests don't name the format. Take it from `TOURNAMENT_START` and match later requests by `runId` / `X-Arena-Run-Id`.

A bot that computes its chance to reach 10 may read a target of `0` as a finished game and play at random.

### 3.3 `POST /v1/decide` (Single Decision — Standard JSON)
> *Note:* Used for JSON-only bots, non-batching bots (`batch: false`), and explicit single-decision Pipeline Tester / Compliance Suite probes. During live runs, bots that advertise `batch: true` with `binary` or `compact-json` receive single-decision ticks as size-1 batches via `POST /v1/decide-batch` (retaining the `1,000 ms` single-decision deadline).

**Request (`DecisionRequest`):**
```json
{
  "protocolVersion": "1.0",
  "requestId": "req_1a_9f2b1c",
  "gameId": "g_9f3a1c2e",
  "handNumber": 3,
  "decisionType": "PLAY_CARD",
  "rules": {
    "targetScore": 0,
    "fixedHands": 8,
    "stickTheDealer": true,
    "canadianLoner": false,
    "defendAlone": false
  },
  "seat": "S",
  "dealer": "W",
  "scores": { "NS": 3, "EW": 2 },
  "hand": ["Jh", "Ah", "Ks", "9c"],
  "upcard": "Qh",
  "ownDiscard": null,
  "trump": "h",
  "maker": "N",
  "goingAlone": false,
  "sittingOutSeat": null,
  "bidHistory": [
    { "seat": "N", "round": 1, "action": "ORDER_UP", "alone": false }
  ],
  "completedTricks": [
    {
      "leader": "N",
      "winner": "N",
      "plays": [
        { "seat": "N", "card": "Jd" },
        { "seat": "E", "card": "9h" },
        { "seat": "S", "card": "Th" },
        { "seat": "W", "card": "Qh" }
      ]
    }
  ],
  "currentTrick": {
    "leader": "N",
    "leadSuit": "s",
    "plays": [
      { "seat": "N", "card": "As" },
      { "seat": "E", "card": "9s" }
    ]
  },
  "legalActions": [
    { "type": "PLAY_CARD", "card": "Ks" }
  ],
  "timeBudgetMs": 1000
}
```

**Field Reference (`DecisionRequest`):**
| Field | Type | Notes |
|---|---|---|
| `protocolVersion` | `"1.0"` | Protocol version string |
| `requestId` | `string` | Unique opaque ID; echoed in `DecisionResponse.requestId` |
| `gameId` | `string` | Opaque per-`(game, seat)` ID (`g_<8-hex>`); constant across all hands of one game for in-game reads, distinct across all 4 seats |
| `handNumber` | `number` | 1-based deal counter within this game (`1..255`) |
| `decisionType` | `DecisionType` | `"BID_ROUND_1"` \| `"BID_ROUND_2"` \| `"DISCARD"` \| `"PLAY_CARD"` |
| `rules` | `EuchreRules` | `{ targetScore, fixedHands?, stickTheDealer, canadianLoner, defendAlone }`. In fixed-hand games `targetScore` is `0` (see § 3.2) |
| `seat` / `dealer` | `Seat` | `"N"` \| `"E"` \| `"S"` \| `"W"` |
| `scores` | `{ NS, EW }` | Current game score (`0..255`) |
| `hand` | `CardCode[]` | Seat's current cards (`5` in bidding, `6` in discard, `1..5` in trick play) |
| `upcard` | `CardCode` | Face-up kitty card for this deal |
| `ownDiscard` | `CardCode \| null` | **Strictly populated ONLY when `seat === dealer` after an R1 pickup**; always `null` for all other seats |
| `trump` | `Suit \| null` | `"s"` \| `"h"` \| `"c"` \| `"d"` \| `null` (during bidding) |
| `maker` | `Seat \| null` | Seat that called trump, or `null` during bidding |
| `goingAlone` | `boolean` | `true` if maker is going alone |
| `sittingOutSeat` | `Seat \| null` | Maker's partner seat when `goingAlone === true`, else `null` |
| `bidHistory` | `BidHistoryEntry[]` | Ordered bids so far: `{ seat, round: 1\|2, action, suit?, alone? }` |
| `completedTricks` | `CompletedTrick[]` | Completed tricks in current hand: `{ leader, winner, plays: [{ seat, card }] }` |
| `currentTrick` | `CurrentTrick` | In-progress trick: `{ leader, leadSuit: Suit \| null, plays: [{ seat, card }] }` |
| `legalActions` | `BotAction[]?` | Full legal move list (omitted when `capabilities.omitLegalActions: true`) |
| `timeBudgetMs` | `number` | Milliseconds allocated for this decision |

**Response (`DecisionResponse`, `200 OK`):**
```json
{
  "requestId": "req_1a_9f2b1c",
  "action": { "type": "PLAY_CARD", "card": "Ks" },
  "metadata": { "thinkTimeMs": 4.2, "confidence": 0.91 }
}
```

**Valid `BotAction` Shapes:**
- `{ "type": "PASS" }`
- `{ "type": "ORDER_UP", "alone": boolean }`
- `{ "type": "CALL_TRUMP", "suit": "s"|"h"|"c"|"d", "alone": boolean }`
- `{ "type": "DISCARD", "card": "9c" }`
- `{ "type": "PLAY_CARD", "card": "Ks" }`

*(Note: **Trick 5**—the final card in every active hand—is auto-played by the Arena without querying bots; **Tricks 1–4** are always queried, even for single-card forced follows, to avoid timing side-channels.)*

### 3.4 `POST /v1/decide-batch` — Tier 1 (Standard JSON)
Header: `X-Arena-Encoding: json` (optional `Content-Encoding: gzip`, `X-Arena-Run-Id`).
- **Request:** `{ protocolVersion: "1.0", batchId: string, rules: EuchreRules, decisions: Array<Omit<DecisionRequest, 'protocolVersion' | 'rules'>> }`
- **Response:** `{ batchId: string, responses: DecisionResponse[] }`
- *(Note: Batch request order is CSPRNG-shuffled per tick to prevent table/round index correlation; responses are always matched by `requestId` or binary `reqIndex`, never array position.)*

### 3.5 `POST /v1/decide-batch` — Tier 2 (Compact JSON)
Header: `X-Arena-Encoding: compact-json` (optional `Content-Encoding: gzip`).

**Request (`CompactBatchRequest`):**
```json
{
  "v": "1.0",
  "bid": "batch_77",
  "r": [0, 1, 0, 0],
  "fh": 8,
  "d": [
    {
      "id": "req_1a_9f2b1c",
      "gid": "g_9f3a1c2e",
      "hn": 3,
      "dt": 3,
      "s": 2,
      "d": 3,
      "sc": [3, 2],
      "h": [9, 21, 16, 2],
      "u": 13,
      "od": -1,
      "t": 1,
      "mk": 0,
      "ga": 0,
      "so": -1,
      "bh": [[0, 1, 1, -1, 0]],
      "ct": [[0, 0, [[0, 11], [1, 1], [2, 5], [3, 13]]]],
      "tr": [0, 0, [[0, 20], [1, 0]]],
      "la": [[4, 16]],
      "tb": 1000
    }
  ]
}
```
- `r`: `[targetScore, stickTheDealer(0|1), canadianLoner(0|1), defendAlone(0|1)]` *(strictly a 4-element tuple)*
- `fh` *(optional)*: `fixedHands`, the hands per game. Sent only in fixed-hand games, where `r[0]` is `0`; absent in games to a score
- `bh` entry: `[seatIdx, round(1|2), bidActionCode, suitIdx|-1, alone(0|1)]`
- `ct` entry: `[leaderIdx, winnerIdx, [[seatIdx, cardId], ...]]`
- `tr`: `[leaderIdx, leadSuitIdx|-1, [[seatIdx, cardId], ...]]`
- `CompactAction`: `[0]` (`PASS`) | `[1, alone]` (`ORDER_UP`) | `[2, suitIdx, alone]` (`CALL_TRUMP`) | `[3, cardId]` (`DISCARD`) | `[4, cardId]` (`PLAY_CARD`)

**Response (`CompactBatchResponse`):**
```json
{
  "bid": "batch_77",
  "res": [
    ["req_1a_9f2b1c", [4, 16]]
  ]
}
```

### 3.6 `POST /v1/decide-batch` — Tier 3 (Binary `EB` / `ER` Wire Format, v1.0)
Headers: `Content-Type: application/octet-stream`, `X-Arena-Encoding: binary` (over HTTP, `gzip` is used on `EB` requests `> 2,048 B` when negotiated via `compression: ["gzip"]` and optional on `ER` responses with `Content-Encoding: gzip`; over WebSocket `/ws/bot`, `permessage-deflate` applies only to frames `>= 256 B` when negotiated, so small binary frames stay uncompressed; multi-byte integers are **Big-Endian**; `legalActions` are always omitted).

#### Request Frame: `EB` (`WIRE_VERSION = 0x01`)
**Header (8 bytes):**
| Byte Offset | Size | Field | Layout / Notes |
|---:|---:|---|---|
| `0..1` | 2 B | Magic | `0x45 0x42` (`"EB"`) |
| `2` | 1 B | `wireVersion` | `0x01` (Protocol v1.0) |
| `3` | 1 B | `ruleFlags` | `bit0=stickTheDealer`, `bit1=canadianLoner`, `bit2=defendAlone`, `bits3..7=0` |
| `4` | 1 B | `targetScore` | `uint8` (`0` in fixed-hand games) |
| `5` | 1 B | `fixedHands` | `uint8` (`0` = play to `targetScore`) |
| `6..7` | 2 B | `count` | `uint16 BE` number of decision records |

**Per-Decision Record (~33–70 bytes):**
| Offset | Size | Field | Bit Layout (MSB → LSB) |
|---:|---:|---|---|
| `0..1` | 2 B | `reqIndex` | `uint16 BE` (`0..count-1`, echoed in `ER`) |
| `2..5` | 4 B | `gameId` | `uint32 BE` (opaque per-`(game, seat)` ID, formats as `g_<8-hex>`) |
| `6` | 1 B | `handNumber` | `uint8` (`1..255`) |
| `7` | 1 B | `ownDiscard` | `uint8` (`0..23`, or `0xff` = none/hidden) |
| `8` | 1 B | `meta1` | `decisionType:2 \| seat:2 \| dealer:2 \| goingAlone:1 \| hasTrump:1` |
| `9` | 1 B | `scoreNS` | `uint8` |
| `10` | 1 B | `scoreEW` | `uint8` |
| `11` | 1 B | `upcard` | `uint8` (`0..23`) |
| `12` | 1 B | `meta2` | `trump:2 \| maker:3 (4=none) \| sittingOut:3 (4=none)` |
| `13..14` | 2 B | `timeBudgetMs` | `uint16 BE` |
| `15` | `1+H` | `hand` | `handLen (uint8, 0..6)` + `handLen × cardId (uint8)` |
| `...` | `1+B` | `bidHistory` | `bidLen (uint8, 0..8)` + `bidLen × (seat:2 \| roundIdx:1 [0=R1,1=R2] \| bidAct:2 \| suitOr0:2 \| alone:1)` |
| `...` | `1+...` | `completedTricks` | `trickLen (uint8, 0..5)` + per trick: `(leader:2 \| winner:2 \| playCount:4)` + `playCount × (seat:2 \| cardId:6)` |
| `...` | `1+P` | `currentTrick` | `(leader:2 \| leadSuit:3 [4=none] \| playCount:3)` + `playCount × (seat:2 \| cardId:6)` |

#### Response Frame: `ER` (`WIRE_VERSION = 0x01`, `6 + 4 × count` bytes)
| Offset | Size | Field | Bit Layout (MSB → LSB) |
|---:|---:|---|---|
| `0..1` | 2 B | Magic | `0x45 0x52` (`"ER"`) |
| `2` | 1 B | `wireVersion` | `0x01` |
| `3` | 1 B | `reserved` | `0x00` |
| `4..5` | 2 B | `count` | `uint16 BE` (max `1024`) |
| per entry `0..1` | 2 B | `reqIndex` | `uint16 BE` matching `EB` |
| per entry `2` | 1 B | `actionMeta` | `actionType:3 \| alone:1 \| suit:2 \| pad:2` |
| per entry `3` | 1 B | `cardId` | `uint8` (`0..23` for `DISCARD`/`PLAY_CARD`, `0` otherwise) |

### 3.7 Timeouts, Violations & Violation Decay
- `singleDecisionTimeoutMs = 1000`, `batchTimeoutMs = min(8000, 1000 + 25 * N)` (`batchBaseTimeoutMs = 1000`, `batchPerDecisionMs = 25`, `batchMaxTimeoutMs = 8000`). HTTP `POST` requests pass the computed deadline in the `X-Arena-Timeout-Ms` header; WebSocket frames pass it in `timeoutMs` (JSON envelope field or binary bytes `[4..5]` `uint16 BE`).
- Violations (`TIMEOUT`, `ILLEGAL_ACTION`, `SCHEMA_ERROR`, `HTTP_ERROR`, `MISSING_BATCH_RESPONSE`) trigger deterministic legal fallback on strike 1, forfeit on strike 2 in a game (`maxViolationsPerGameBeforeForfeit = 2`), and in ranked runs a temporary bench at `5` consecutive transport faults, then disqualification (DQ) at a 2nd bench, 2 failed recovery probes, or a `> 2%` rolling violation rate over 50 games. A DQ in 2 ranked tournaments in a row suspends the bot. A failed `/v1/decide-batch` counts as **1 violation** (not `batchSize` violations) in run/global telemetry while still applying fallback and per-game forfeit tracking on each affected table.
- See [Competition Rules & Governance § 4](../../docs/bot-arena/rules-and-governance.md) for benching, re-entry, and DQ.
- **Violation Fall-Off:** `1` active violation decays per `100` consecutive clean ranked hands (`lifetimeViolations` preserved).

---

### 3.8 `POST /api/bot-arena/bots/:id/self-pause` (Programmatic Self-Pause / Resume)

Allows a bot process or deployment script to pause and resume its own bot using its existing `hmacSecret` (no browser JWT or admin key required). Works for both `server_http` and `client_ws` tunnel bots.

#### Authentication Headers
| Header | Required | Value |
|---|:---:|---|
| `Content-Type` | Yes | `application/json` |
| `X-Arena-Timestamp` | Yes | Unix epoch seconds (must be within `±60s` of Arena server time) |
| `X-Arena-Signature` | Yes | `sha256=<hex>` HMAC-SHA256 using the bot's `hmacSecret` over `${timestamp}.${rawBody}` |

Requests are checked against a bounded replay cache (`65s` TTL); duplicate `(botId, timestamp, signature)` tuples are rejected with `401`. Rotating the bot's `hmacSecret` immediately invalidates prior credentials.

#### Request Body
```json
{
  "paused": true,
  "reason": "Scheduled maintenance",
  "force": false
}
```
- `paused` (`boolean`, **required**): `true` pauses the bot (saves `previousStatus`, disconnects any active `/ws/bot` tunnel with close code `4002`); `false` restores `previousStatus` (never restoring `paused` or `suspended`).
- `reason` (`string`, optional): Sanitized and truncated to `120` chars; included in the WebSocket disconnect reason when pausing a `client_ws` bot.
- `force` (`boolean`, optional, default `false`): When `false`, pausing while competing in an active official run returns `409 Conflict`. Pass `true` to force an immediate pause.

#### Responses
| Status | Meaning |
|---:|---|
| `200 OK` | `{ "success": true, "bot": { ... } }` (public bot fields only; `endpointUrl` and `hmacSecret` are omitted). Idempotent when already paused. |
| `400 Bad Request` | Missing/non-boolean `paused`, or target is a built-in/champion bot. |
| `401 Unauthorized` | Missing, invalid, expired (`> 60s` skew), or replayed HMAC signature. |
| `403 Forbidden` | Bot has no `hmacSecret`, or bot is currently `suspended` (admin suspensions cannot be lifted or modified by self-pause). |
| `404 Not Found` | Bot ID does not exist. |
| `409 Conflict` | Bot is competing in an active official run and `force` is not `true` (`activeRunId`, `activeRunName` included). |

### 3.9 `POST /api/bot-arena/bots/:id/self-violations` (Programmatic Self-Violations Lookup)

Bots and monitoring scripts can retrieve a bot's own recent violations (timeouts, late replies, HTTP/WS errors, illegal moves, circuit-breaker benches, recovery re-entries, DQs) plus its DQ streak metadata using the **exact same HMAC-SHA256 signing scheme** as § 3.8 (`X-Arena-Timestamp` ±`60s`, `X-Arena-Signature: sha256=<hex>` over `${timestamp}.${rawBody}`, `65s` bounded replay protection).

#### Request Body (JSON, all fields optional)
```json
{
  "runId": "run_abc123",
  "limit": 50,
  "since": "2026-12-22T00:00:00.000Z"
}
```
- `runId` (`string`, optional): Filter results to a single run ID (max 100 chars).
- `limit` (`integer`, optional, default `50`): Number of most-recent violations to return (`1`–`250`).
- `since` (`string`, optional): ISO timestamp; returns only rows with `createdAt >= since`.

#### Responses
| Status | Meaning |
|---:|---|
| `200 OK` | `{ "success": true, "botId": "...", "status": "active", "consecutiveTournamentDqs": 0, "lastDqRunId": null, "count": 0, "violations": [ ... ] }`. **Suspended bots are intentionally allowed** (`200`) so owners can diagnose why a bot was suspended. |
| `400 Bad Request` | Invalid `runId`, `limit`, or `since`, or target is a built-in/champion bot. |
| `401 Unauthorized` | Missing, invalid, expired (`> 60s` skew), or replayed HMAC signature. |
| `403 Forbidden` | Bot has no `hmacSecret`. |
| `404 Not Found` | Bot ID does not exist. |
| `429 Too Many Requests` | Rate-limited (`10` requests per minute per `botId`, layered on top of the global `180/min` per-IP baseline). |

---

## 4. Protocol v1.1 Additions (Backwards-Compatible Opt-In)

Protocol `1.1` is **strictly additive and opt-in**:
- Bots returning `protocolVersion: "1.0"` continue receiving exact v1.0 frames (`EB` `wireVersion = 0x01`, no `lastHand` / `lh` fields).
- Bots returning `protocolVersion: "1.1"` (or `capabilities.lastHandSummary: true`) opt into `lastHand` delivery.

### 4.1 `/v1/health` Additions
```json
{
  "status": "ok",
  "protocolVersion": "1.1",
  "bot": { ... },
  "capabilities": {
    "batch": true,
    "maxBatchSize": 128,
    "encodings": ["binary", "compact-json", "json"],
    "compression": ["gzip", "none"],
    "omitLegalActions": true,
    "lastHandSummary": true,
    "gameEndCallback": true
  }
}
```
- `lastHandSummary` *(boolean, default `true` when `protocolVersion === "1.1"`)*: enables `lastHand` (`lh` / `EB` v2) on `DecisionRequest`.
- `gameEndCallback` *(boolean, default `false`)*: opts into `POST /v1/game-end` (or WS `op: "game_end"`) to receive the **final hand** when a game concludes.

### 4.2 `DecisionRequest.lastHand` (JSON Addition)
Added as `lastHand: LastHandSummary | null` on every `DecisionRequest` (`null` on Hand 1; populated on **all decisions of Hand $k+1$** with Hand $k$'s completed public summary):

```json
"lastHand": {
  "handNumber": 4,
  "dealer": "W",
  "upcard": "Qh",
  "ownDiscard": null,
  "trump": "h",
  "maker": "N",
  "goingAlone": true,
  "sittingOutSeat": "S",
  "passedOut": false,
  "bidHistory": [
    { "seat": "N", "round": 1, "action": "ORDER_UP", "alone": true }
  ],
  "completedTricks": [
    {
      "leader": "N",
      "winner": "N",
      "plays": [
        { "seat": "N", "card": "Jh" },
        { "seat": "E", "card": "9h" },
        { "seat": "W", "card": "Th" }
      ]
    }
  ],
  "tricksWon": { "NS": 5, "EW": 0 },
  "pointsAwarded": { "NS": 4, "EW": 0 }
}
```

**Sanitization & Scenario Rules:**
1. **`ownDiscard`:** Populated **only** when `request.seat === lastHand.dealer` after an R1 pickup where the dealer actually discarded; always `null` for all other seats (and `null` if dealer's partner ordered up alone so no pickup occurred).
2. **Sitting-Out Loner Partner:** Receives the full `lastHand` (all 5 three-card `completedTricks`) on Hand $k+1$; their own 5 unplayed cards are **never** included anywhere in `lastHand` for any seat.
3. **Passed-Out Hand (`stickTheDealer: false`):** `passedOut: true`, `trump: null`, `maker: null`, `completedTricks: []`, `tricksWon: { NS: 0, EW: 0 }`, `pointsAwarded: { NS: 0, EW: 0 }`.
4. **Mid-Hand Forfeit:** `completedTricks` contains only tricks completed prior to forfeit (zero unplayed cards).

### 4.3 Compact JSON Addition (`lh`)
On `CompactDecisionItem`, omit `lh` when `lastHand === null`; otherwise include a 15-element tuple reusing v1.0 `bh` and `ct` formats:
```json
"lh": [
  4,
  3,
  13,
  -1,
  1,
  0,
  1,
  2,
  0,
  5,
  0,
  4,
  0,
  [[0, 1, 1, -1, 1]],
  [[0, 0, [[0, 9], [1, 1], [3, 5]]]]
]
```
Tuple indices:
`[0] handNumber`, `[1] dealerIdx`, `[2] upcardId`, `[3] ownDiscardId (-1=none)`, `[4] trumpIdx (-1=none)`, `[5] makerIdx (-1=none)`, `[6] goingAlone (0|1)`, `[7] sittingOutIdx (-1=none)`, `[8] passedOut (0|1)`, `[9] tricksWonNS`, `[10] tricksWonEW`, `[11] pointsAwardedNS`, `[12] pointsAwardedEW`, `[13] bidHistory`, `[14] completedTricks`.

### 4.4 Binary `EB` v2 Addition (`WIRE_VERSION = 0x02`)
- Header byte `[2]` becomes `0x02` (all other 7 header bytes and all existing v1.0 per-decision fields stay byte-for-byte identical!).
- `ER` binary responses remain **`WIRE_VERSION = 0x01`** (unchanged!).
- Immediately after `currentTrick` plays in each decision record, append:

| Offset (from end of `currentTrick`) | Size | Field | Bit Layout (MSB → LSB) |
|---:|---:|---|---|
| `0` | 1 B | `hasLastHand` | `0x00` = null (record ends here) \| `0x01` = `lastHand` block follows |
| `1` *(if `0x01`)* | 1 B | `lhHandNumber` | `uint8` (`1..255`) |
| `2` | 1 B | `lhMeta1` | `dealer:2 \| goingAlone:1 \| hasTrump:1 \| passedOut:1 \| reserved:3` |
| `3` | 1 B | `lhUpcard` | `uint8` (`0..23`) |
| `4` | 1 B | `lhOwnDiscard` | `uint8` (`0..23`, or `0xff` = none/hidden) |
| `5` | 1 B | `lhMeta2` | `trump:2 \| maker:3 (4=none) \| sittingOut:3 (4=none)` |
| `6` | 1 B | `lhTricksWon` | `tricksWonNS:4 \| tricksWonEW:4` |
| `7` | 1 B | `lhPointsAwarded` | `pointsAwardedNS:4 \| pointsAwardedEW:4` |
| `8` | `1+B` | `lhBidHistory` | Identical to v1.0 `bidHistory` encoding (`bidLen` + `B` bytes) |
| `...` | `1+...` | `lhCompletedTricks` | Identical to v1.0 `completedTricks` encoding (`trickLen` + per-trick header & plays) |

*(Overhead: `+1 byte` on Hand 1; `+35..42 bytes` on Hand `>= 2`.)*

### 4.5 Optional `POST /v1/game-end` Callback (Final Hand Delivery)
Sent once when a game finishes **only** to bots that advertise `capabilities.gameEndCallback: true` (non-fatal if `404` or timeout; signed with standard HMAC over HTTP, or sent as JSON frame `op: "game_end"` over `/ws/bot`):

```json
{
  "protocolVersion": "1.1",
  "event": "GAME_END",
  "gameId": "g_9f3a1c2e",
  "seat": "S",
  "finalScores": { "NS": 10, "EW": 6 },
  "winner": "NS",
  "forfeitedBy": null,
  "handsPlayed": 9,
  "lastHand": { ... }
}
```
Field types: `winner: "NS" | "EW" | "TIE"`, `forfeitedBy: Seat | null`, `handsPlayed: number`, `lastHand: LastHandSummary | null` *(may be `null` on a Hand 1 forfeit before any hand completes)*.

Response: `200 OK` `{ "ok": true }`.

---

## 5. Summary Diff: v1.0 vs v1.1

| Area | Protocol v1.0 | Protocol v1.1 |
|---|---|---|
| `/v1/health` | `protocolVersion: "1.0"` | `protocolVersion: "1.1"`, `capabilities.lastHandSummary`, `capabilities.gameEndCallback` |
| JSON `DecisionRequest` | No previous hand field | Adds `lastHand: LastHandSummary \| null` |
| Compact JSON `CompactDecisionItem` | No `lh` key | Adds optional `lh` 15-tuple |
| Binary `EB` Request | `WIRE_VERSION = 0x01` | `WIRE_VERSION = 0x02` (+`hasLastHand` byte & compact `lastHand` block) |
| Binary `ER` Response | `WIRE_VERSION = 0x01` | Unchanged (`0x01`) |
| Final Hand of Game | Not delivered | Optional `POST /v1/game-end` (HTTP & WS `op: "game_end"`) carrying `lastHand` |
| Backwards Compatibility | Baseline | 100% opt-in; v1.0 bots receive byte-identical v1.0 traffic |
