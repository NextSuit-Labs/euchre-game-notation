# Protocol v1.0 → v1.1 Migration Guide

> [!WARNING]
> **Deprecated — Moved to [`NextSuit-Labs/nextsuit-arena/bot-arena/docs/v1-to-v1.1-migration.md`](https://github.com/NextSuit-Labs/nextsuit-arena/blob/main/bot-arena/docs/v1-to-v1.1-migration.md).**
> This copy is frozen and will no longer receive updates.

Protocol **v1.1** is a **100% backwards-compatible, opt-in** extension to NextSuit Arena Bot Engine Protocol v1.0.

- **Staying on v1.0?** Zero changes are required. Bots advertising `"protocolVersion": "1.0"` continue receiving byte-identical v1.0 payloads (`EB` `wireVersion = 0x01`, no `lastHand` or `lh` keys, no `/v1/game-end` calls).
- **Upgrading to v1.1?** You gain complete visibility into the end of every completed hand (including Trick 5 auto-play, cards played after your final turn, and 3-card loner tricks when sitting out) plus optional end-of-game final-hand delivery.

For exact bit layouts and schemas, see [nextsuit-arena-bot-protocol-spec.md](../../schemas/bot-arena/nextsuit-arena-bot-protocol-spec.md).

---

## Summary of Differences: v1.0 vs v1.1

| Feature | Protocol v1.0 | Protocol v1.1 |
|---|---|---|
| `/v1/health` version | `"protocolVersion": "1.0"` | `"protocolVersion": "1.1"` |
| `/v1/health` capabilities | `batch`, `maxBatchSize`, `encodings`, `compression`, `omitLegalActions` | Adds `lastHandSummary` *(default `true` for `1.1`)* and `gameEndCallback` *(default `false`)* |
| Standard JSON `DecisionRequest` | No previous-hand field | Adds `lastHand: LastHandSummary \| null` (`null` on Hand 1) |
| Compact JSON `CompactDecisionItem` | No `lh` field | Adds optional 15-element `lh` tuple (omitted on Hand 1) |
| Binary `EB` Request Header `[2]` | `0x01` | `0x02` (appends `hasLastHand` byte + compact `lastHand` block per decision) |
| Binary `ER` Response Header `[2]` | `0x01` | **Unchanged (`0x01`)** |
| Final Hand of Game | Not delivered | Optional `POST /v1/game-end` (HTTP) / `op: "game_end"` (WS) when `gameEndCallback: true` |
| Compliance Suite | 52 to 10 points + 8 Fixed-Hand Duplicate + 2 batch (62 total) | The same + 4 v1.1 `lastHand` (66 total) |

---

## Step 1: Advertise v1.1 on `GET /v1/health`

```json
{
  "status": "ok",
  "protocolVersion": "1.1",
  "bot": { "name": "MyBot", "version": "1.1.0", "author": "You", "language": "Python" },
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

- Set `lastHandSummary: true` (or simply `"protocolVersion": "1.1"`) to receive `lastHand` on every Hand $k+1$ decision.
- Set `gameEndCallback: true` only if you implement `POST /v1/game-end` (or WS `op: "game_end"`).

---

## Step 2: Consume `lastHand` Safely Across All Scenarios

On Hand `1`, `lastHand` is `null` (omitted in Compact JSON; `hasLastHand = 0x00` in Binary `EB` v2).
On **every decision** of Hand $k+1$, `lastHand` carries Hand $k$'s completed public summary:

- **Why every decision of Hand $k+1$ (not just `BID_ROUND_1`)?**
  If Seat 1 orders up immediately on `BID_ROUND_1`, Seats 2–4 never receive a `BID_ROUND_1` request on Hand $k+1$. Including `lastHand` on every decision of Hand $k+1$ guarantees every active seat sees Hand $k$ regardless of bidding flow.
  - **Stateful bot tip:** Deduplicate by tracking `lastProcessedHandByGame[gameId] === lastHand.handNumber` so you only ingest Hand $k$ once.

### Scenario Guarantees & Hidden Information Hygiene
1. **Normal 5-trick hand:** Full `bidHistory`, `trump`, `maker`, all 5 `completedTricks` (including Trick 5 auto-play), `tricksWon`, and `pointsAwarded`.
2. **Dealer private discard (`ownDiscard`):** Populated **strictly** when `request.seat === lastHand.dealer` after a Round-1 pickup where the dealer actually discarded; always `null` (`-1` / `0xff`) for all other seats (and `null` if dealer's partner ordered up alone).
3. **Loner hand (sitting-out partner):** When `goingAlone: true`, `sittingOutSeat` is set and `completedTricks` contains all 5 **three-card** tricks. On Hand $k+1$, the sitting-out partner receives `lastHand` to see how the loner played out; their 5 unplayed cards are **never** exposed to any seat.
4. **Passed-out hand (`stickTheDealer: false`):** `passedOut: true`, `trump: null`, `maker: null`, `completedTricks: []`, `tricksWon: { NS: 0, EW: 0 }`, `pointsAwarded: { NS: 0, EW: 0 }`, full 8-pass `bidHistory`.
5. **Mid-hand forfeit:** `completedTricks` contains only tricks actually completed prior to forfeit (zero unplayed cards).

---

## Step 3: Decode v1.1 in Your Chosen Wire Encoding

- **Standard JSON:** Read `request.lastHand` (or `decision.lastHand` in `/v1/decide-batch`).
- **Compact JSON (`X-Arena-Encoding: compact-json`):** Read optional `item.lh` 15-element tuple:
  ```
  [0] handNumber       [1] dealerIdx         [2] upcardId
  [3] ownDiscardId|-1  [4] trumpIdx|-1       [5] makerIdx|-1
  [6] goingAlone(0|1)  [7] sittingOutIdx|-1  [8] passedOut(0|1)
  [9] tricksWonNS      [10] tricksWonEW      [11] pointsAwardedNS
  [12] pointsAwardedEW [13] bidHistory (bh)  [14] completedTricks (ct)
  ```
- **Binary `EB` v2 (`X-Arena-Encoding: binary`):**
  - Check header byte `[2]` (`wireVersion`): handle both `0x01` (v1.0) and `0x02` (v1.1).
  - When `wireVersion === 0x02`, immediately after each decision's `currentTrick` plays, read `hasLastHand` (`1 B`: `0x00` or `0x01`). If `0x01`, read the compact 8-byte header + `bidHistory` + `completedTricks` (exact bit layout in [Spec §4.4](../../schemas/bot-arena/nextsuit-arena-bot-protocol-spec.md#44-binary-eb-v2-addition-wire_version--0x02)).
  - **No change to Binary `ER` responses** — keep returning `wireVersion = 0x01`.

---

## Step 4 (Optional): Implement `POST /v1/game-end`

Because the final hand of a game has no Hand $k+1$, bots that want the final hand's resolution can advertise `gameEndCallback: true` and implement:
- **HTTP:** `POST /v1/game-end` (HMAC-signed like other `POST` endpoints; return `200 OK` `{ "ok": true }`).
- **WebSocket:** JSON frame with `"op": "game_end"` (reply with `{ "corrId", "statusCode": 200, "payload": { "ok": true } }`).
  *(Note: `nextsuit-bridge.cjs` automatically forwards WS `op: "game_end"` to your local bot's `POST /v1/game-end`.)*

Payload field types:
- `winner`: `"NS" | "EW" | "TIE"`
- `forfeitedBy`: `Seat | null`
- `handsPlayed`: `number`
- `lastHand`: `LastHandSummary | null` *(may be `null` on a Hand 1 forfeit before any hand completes)*

The callback is fire-and-forget with a short bounded timeout (`<= 2s`) and never penalizes a bot on `404` or timeout.

---

## Step 5: Re-Run Compliance

Re-run the Compliance Suite in **Submit & Test Bot**. When your bot advertises v1.1, the Arena automatically runs the **4 additional v1.1 `lastHand` cases** (`v11_lh_normal`, `v11_lh_dealer_discard`, `v11_lh_loner_sitting_out`, `v11_lh_passed_out`) alongside the 60 v1.0 cases and 2 batch consistency checks.

See [`src/baseline-bot/`](../../src/baseline-bot/) for a complete working reference implementation of v1.1 across all three encodings and both transports.
