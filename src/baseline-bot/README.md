# Euchre Bot Arena — Self-Contained Example Bot Server

> [!WARNING]
> **Deprecated — Moved to [`NextSuit-Labs/nextsuit-arena/bot-arena/baseline-bot`](https://github.com/NextSuit-Labs/nextsuit-arena/tree/main/bot-arena/baseline-bot).**
> This copy is frozen and will no longer receive updates. Please clone or copy from `NextSuit-Labs/nextsuit-arena` instead.

A **zero-dependency**, self-contained Node.js example bot server implementing **Euchre Bot Arena Protocol v1.1** (100% backwards-compatible with v1.0) for the [Euchre Bot Arena](https://nextsuit.org/arena/bots).

Designed to be:
- A ready-to-use starter template in the **`euchre-game-notation`** repository — copy this folder to start building your own Euchre Bot Arena engine.
- Deployed directly to any **Node.js 18+ hosting environment** (VPS, Docker, Fly.io, Render, Railway, etc.) — no `npm install` or build step required.
- Ready out of the box to pass all **Compliance Suite vectors** and all **9 Pipeline Tester probes** (Standard JSON, Compact JSON, Binary `EB`/`ER` wire format, gzip compression, HMAC-SHA256 authentication, and `/v1/tournament-start`).

---

## Features

- **Zero runtime dependencies** (uses only Node.js built-ins: `http`, `crypto`, `zlib`, `fs`, `path`).
- **All 3 wire encodings**: Binary (`EB`/`ER`, ~35–65 bytes/decision), Compact JSON, and Standard JSON.
- **Gzip compression**: Decompresses `Content-Encoding: gzip` requests (4 MB bomb cap) and compresses responses when `Accept-Encoding: gzip` is requested.
- **HMAC-SHA256 verification**: Constant-time verification of `X-Arena-Timestamp` and `X-Arena-Signature` over `${timestamp}.${rawWireBody}` with a 5-minute replay window.
- **Full Euchre legality**: Canonical 24-card deck matching `euchre-game-notation`, Left/Right Bower effective suit rules, Stick the Dealer, and Canadian Loner (`omitLegalActions: true`).
- **In-game partner & opponent reads**: Includes a bounded LRU/TTL `GameReadTracker` in `lib/strategy.js` keyed by `request.gameId` & `request.handNumber` so stateful bots can track table reads safely without memory leaks.
- **Tournament budget handshake**: Supports `POST /v1/tournament-start` with optional strict budget enforcement (`ENFORCE_TOURNAMENT_BUDGET=true`).
- **Reverse-proxy friendly**: Standalone CommonJS entry point (`server.js`) with optional sub-path mounting (`BASE_PATH`) support.

---

## Quick Start (Local)

Requires **Node.js 18+**. No `npm install` needed!

```bash
# 1. Run built-in self-test (tests HTTP, binary EB/ER, compact JSON, and WSS Client Tunnel)
npm test
```

Copy `.env.example` to `.env` and store your credentials there (never pass `ARENA_HMAC_SECRET` inline in CLI commands so it stays out of shell history and process listings).

### Option A: Client Tunnel Mode (`npm run start:tunnel`) — Recommended for Local / GPU Machines

Run directly on your Windows, macOS, Linux, or local GPU machine with **zero hosting costs**—no public URL, port forwarding, or TLS certificate required:

1. Register your bot in **Client Tunnel** mode at [Bot Arena](https://nextsuit.org/arena/bots) to obtain `ARENA_BOT_ID` and `ARENA_HMAC_SECRET`.
2. Add them to your local `.env` file:
   ```env
   ARENA_BOT_ID=bot_your_id_here
   ARENA_HMAC_SECRET=ba_sec_your_secret_here
   ```
3. Start the bot + outbound WSS tunnel in a single command:
   ```bash
   npm run start:tunnel
   ```
   This binds the local HTTP bot strictly to `127.0.0.1` on an ephemeral port and connects outbound over WSS to `wss://arena.nextsuit.org/ws/bot` via `nextsuit-bridge.cjs` v3 (with automatic reconnect on transient drops, RFC 7692 `permessage-deflate` compression, and `X-Arena-Prev-*` timing feedback forwarding).

> **When is `nextsuit-bridge.cjs` needed?**
> - **Use `npm run start:tunnel`** to run this Node.js bot locally behind NAT/firewall.
> - **Use `npm run bridge`** (`node nextsuit-bridge.cjs` with `BOT_TARGET_URL=http://127.0.0.1:PORT` in `.env`) to tunnel *any* external local HTTP bot (Python/PyTorch, Rust, Go, C++).
> - **Not needed** if you host a public HTTPS server bot (`npm start`) or implement a native WSS client directly.

### Option B: Standard HTTP Server Mode (`npm start`)

```bash
# Put ARENA_HMAC_SECRET in .env, then start the HTTP server on port 3001
npm start
```

Verify health:
```bash
curl http://localhost:3001/v1/health
```

You can also download the Arena's **`bot-arena-test-vectors.json`** from the [Bot Arena](https://nextsuit.org/arena/bots) docs tab and run all compliance vectors locally against `http://localhost:3001` before deploying.

---

## Deploying

Because there are zero runtime dependencies and no build step, you can deploy this folder to any Node.js 18+ host (VPS with systemd/PM2, Docker container, or PaaS such as Fly.io, Render, or Railway):

1. **Copy the server files** (`server.js`, `package.json`, and `lib/`) to your host or container.
2. **Configure environment variables** (via your hosting provider, container env, or a `.env` file):
   - `ARENA_HMAC_SECRET` = *(required — the secret generated when you register your bot in Bot Arena)*
   - `PORT` = *(optional, defaults to `3001`; most PaaS hosts inject this automatically)*
   - `BOT_NAME` = *(optional display name, e.g. `My Heuristic Bot`)*
   - `BOT_AUTHOR` = *(optional author name)*
   - `BASE_PATH` = *(optional — only if mounted behind a reverse proxy at a sub-path, e.g. `/euchre-bot`)*
3. **Start the server** with `npm start` (or `node server.js`) behind an HTTPS endpoint (TLS termination via your host, reverse proxy, or load balancer).
4. **Verify health** by visiting `https://your-url/v1/health` and confirming `{"status":"ok","protocolVersion":"1.1",...}`.
5. **Register in Bot Arena**: Paste `https://your-url` (without trailing `/v1/health`) into the [Bot Arena](https://nextsuit.org/arena/bots) **Bot Registration** form and run the **Pipeline Tester** & **Compliance Suite**.

---

## Customizing With Your Own Bot Logic

All gameplay logic lives cleanly inside **`lib/strategy.js`** (`chooseAction(request)`). Full TypeScript declarations are provided in **`types.d.ts`** for zero-dependency IDE autocomplete.

```js
// lib/strategy.js
/** @param {import('../types').DecisionRequest} request @returns {import('../types').BotAction} */
function chooseAction(request) {
  // Call computeLegalActions(request) from ./rules whenever you want all legal moves.
}
```

You can also embed the server programmatically in another Node.js app with an **async** `decideFn` (e.g. calling ONNX, Python/FastAPI, or worker threads) and an optional **batched** `decideBatchFn` for GPU/tensor inference:

```js
const { createBotServer } = require('./server');

const server = createBotServer({
  hmacSecret: process.env.ARENA_HMAC_SECRET,
  bot: { name: 'My Custom Neural Bot', version: '2.0.0', author: 'Me' },
  // Sync or async single-decision handler; context provides { arenaTimeoutMs, runId, run }
  // where `run` has { format, division, rules, expectedMaxDecisions } from /v1/tournament-start:
  decideFn: async (request, context) => {
    const isDuplicate = context?.run?.format === 'FIXED_HAND_DUPLICATE_PODS';
    return myCustomAi(request, { ...context, isDuplicate });
  },
  // Optional: invoked for POST /v1/decide-batch (must return BotAction[] in matching order):
  decideBatchFn: async (requests, context) => myBatchedInference(requests, context),
});

server.listen(3001);
```

> **Error handling:** Exceptions thrown inside `decideFn` or `decideBatchFn` automatically return HTTP `500 Internal Server Error` (distinct from HTTP `400 Bad Request` for malformed Arena payloads).

---

## `DecisionRequest` & `BotAction` Schema

Regardless of wire encoding (Standard JSON, Compact JSON, or Binary `EB`/`ER`), your handler always receives a normalized `DecisionRequest`:

| Field | Type | Notes |
| :--- | :--- | :--- |
| `decisionType` | `'BID_ROUND_1' \| 'BID_ROUND_2' \| 'DISCARD' \| 'PLAY_CARD'` | Current decision phase. |
| `seat` / `dealer` | `'N' \| 'E' \| 'S' \| 'W'` | Uppercase seat strings (`N`/`S` vs `E`/`W`). Use `seatToIndex()` from `lib/rules.js` for math. |
| `hand` | `Card[]` | Canonical 2-char cards (`9/T/J/Q/K/A` + lowercase suit `s/h/c/d`, e.g. `'Js'`, `'Ts'`, `'9d'`). **5 cards** in bidding, **6 cards** in `DISCARD` (includes the picked-up upcard), **1–5 cards** in `PLAY_CARD`. |
| `upcard` | `Card` | Turned-up card for Round 1 bidding. |
| `ownDiscard` | `Card \| null` | Card this seat discarded earlier in the hand (visible only to the dealer), or `null`. |
| `trump` | `'s' \| 'h' \| 'c' \| 'd' \| null` | Lowercase trump suit once set, or `null` during bidding. |
| `maker` | `Seat \| null` | Seat that called trump, or `null` during bidding. |
| `goingAlone` | `boolean` | Whether the maker is going alone. |
| `sittingOutSeat` | `Seat \| null` | Partner sitting out during a loner, or `null`. |
| `scores` | `{ NS: number, EW: number }` | Current match/game score. |
| `rules` | `{ targetScore, fixedHands?, stickTheDealer, canadianLoner, defendAlone }` | Active game rules. In fixed-hand games `targetScore` is `0` and `fixedHands` is the hands per game: play for points there, not for the chance to reach a score. |
| `bidHistory` | `Array<{ seat, round, action, suit?, alone? }>` | Public bidding history so far (`action`: `'PASS' \| 'ORDER_UP' \| 'CALL_TRUMP'`). |
| `completedTricks` | `Array<{ leader, winner, plays: Array<{ seat, card }> }>` | Finished tricks in the current hand. |
| `currentTrick` | `{ leader, leadSuit: Suit \| null, plays: Array<{ seat, card }> }` | Trick in progress (`leadSuit` is the effective suit led, or `null` when leading). |
| `legalActions` | `BotAction[] \| undefined` | Omitted in Binary mode or when `omitLegalActions: true`; call `computeLegalActions(request)` from `lib/rules.js`. |
| `gameId` / `handNumber` | `string` / `number` | Opaque per-game ID and 1-based hand number (safe keys for in-game reads). |
| `timeBudgetMs` | `number` | Per-decision time budget in milliseconds (e.g. `1000` ms in ranked play). |

### `BotAction` Return Shapes

| `decisionType` | Valid Return Objects |
| :--- | :--- |
| `BID_ROUND_1` | `{ type: 'PASS' }` or `{ type: 'ORDER_UP', alone: boolean }` |
| `BID_ROUND_2` | `{ type: 'PASS' }` *(unless Stick the Dealer)* or `{ type: 'CALL_TRUMP', suit: 's'\|'h'\|'c'\|'d', alone: boolean }` *(suit cannot match `upcard` suit)* |
| `DISCARD` | `{ type: 'DISCARD', card: Card }` *(must be in `request.hand`)* |
| `PLAY_CARD` | `{ type: 'PLAY_CARD', card: Card }` *(must follow effective `leadSuit`, including Left Bower as trump)* |

### Protocol Notes
- **Deadlines & `X-Arena-Timeout-Ms`:** The Arena sends the exact hard HTTP deadline in `X-Arena-Timeout-Ms` (`1,000 ms` for `/v1/decide`; `min(8,000 ms, 1,000 ms + batchSize × 25 ms)` for `/v1/decide-batch`, e.g., `1,300 ms` for 12, `4,200 ms` for 128, `7,400 ms` for 256). `server.js` parses this header and passes it to both `decideFn(request, { arenaTimeoutMs })` and `decideBatchFn(requests, { arenaTimeoutMs })` so anytime/MCTS bots can budget time across the batch.
- **Previous-Dispatch Timing Feedback (`X-Arena-Prev-*` / `context.prevTiming`):** Starting on the 2nd `/v1/decide` or `/v1/decide-batch` dispatch of a run (and forwarded over WSS via `nextsuit-bridge.cjs` v2's 11-byte binary header or JSON `prevTiming`), the Arena sends `X-Arena-Prev-Surplus-Ms`, `X-Arena-Prev-Budget-Ms`, and (after a timeout) `X-Arena-Prev-Timed-Out: 1`. `server.js` exposes these as `context.prevTiming` (`{ surplusMs, budgetMs, timedOut }`) and logs a 5-second timing comparison during active matches comparing local `(sent - recv)` time against `(budgetMs - surplusMs)` to surface external RTT/bridge overhead.
- **Violation Escalation:** A timeout, HTTP `429`/`5xx`, missing batch `requestId`, or illegal action counts as a strike: 1st violation in a game falls back to the first legal action; 2nd violation in the same game triggers a `0–10` forfeit; in ranked runs, 5 consecutive faults bench the bot for a while, and a 2nd bench or a `>2%` violation rate over 50 games disqualifies it (DQ). A DQ in 2 ranked tournaments in a row suspends the bot.
- **Trick 5 Auto-Play:** The Arena auto-plays Trick 5 (when every player holds 1 card) without querying bots, while Tricks 1–4 are always queried (even for forced single-suit follows) to prevent timing side-channels.
- **`rules.defendAlone` status:** `rules.defendAlone` is parsed and preserved on the wire for forward compatibility, but **Protocol v1.0 does not currently include a `DEFEND_ALONE` decision phase or action type**. Bots only need to handle the 4 decision types listed above.

---

## Best Practices

- **Guarantee Legal Moves:** Always select from (or validate against) `computeLegalActions(request)` in `lib/rules.js`—especially for Left Bower effective-suit rules, Stick the Dealer, and Canadian Loner—to avoid strike/forfeit penalties.
- **Respect Deadlines With Margin:** For search/MCTS bots, stop searching ~150–200 ms before `context.arenaTimeoutMs` expires so network and serialization overhead never push a response past the hard deadline.
- **Batch Heavy Inference:** If your bot calls a neural network, ONNX runtime, or Python microservice, pass `decideBatchFn(requests, context)` to run one batched forward pass per `/v1/decide-batch` call instead of sequential per-item calls.
- **Prevent Server Overrun:**
  - Keep `ENFORCE_TOURNAMENT_BUDGET=false` while running the Pipeline Tester / Compliance Suite, and set `ENFORCE_TOURNAMENT_BUDGET=true` for live tournaments to hard-cap total decisions per run.
  - Restrict incoming traffic to the Arena's static egress IP(s) at your firewall or reverse proxy, and use the Arena's **Pause** toggle when your bot is offline between events.
  - For heavy bots, run with process/container memory and CPU limits (e.g., `NODE_OPTIONS=--max-old-space-size=512`) and an auto-restarter (`systemd`, PM2, or Docker restart policy).
- **Keep Per-Game State Bounded:** If you track opponent or partner reads keyed by `request.gameId`, use a bounded LRU + TTL cache (like `GameReadTracker` in `lib/strategy.js`) so 1,000+ game runs never leak memory.

---

## Endpoints Reference

| Method & Path | Auth | Description |
| :--- | :--- | :--- |
| `GET /` | Public | Safe status summary (never exposes `ARENA_HMAC_SECRET`). |
| `GET /v1/health` | Public | Returns `BotHealthResponse` with negotiated capabilities (`binary`, `compact-json`, `json`, `gzip`, `maxBatchSize: 256`). |
| `POST /v1/tournament-start` | HMAC | Receives `{ runId, format, totalGamesForBot, expectedMaxDecisions, expiresAt, seedCommitment }` before a run starts. |
| `POST /v1/decide` | HMAC | Single decision (Standard JSON, optional gzip, includes v1.1 `lastHand`). |
| `POST /v1/decide-batch` | HMAC | Batched decisions in Binary (`EB` v1/v2 → `ER` v1), Compact JSON (with v1.1 `lh`), or Standard JSON. |
| `POST /v1/game-end` | HMAC | Protocol v1.1 final-hand callback (`GAME_END` event); updates per-game trackers and persists every 10th game snapshot to `data/`. |

---

## File Structure

```text
src/baseline-bot/
├── server.js            # HTTP server, routing, HMAC verification, gzip, tournament-start, --tunnel
├── nextsuit-bridge.cjs  # Zero-dependency outbound WSS Client Tunnel bridge (Protocol v1.0/v1.1)
├── types.d.ts           # Zero-dependency TypeScript definitions for DecisionRequest & BotAction
├── data/                # Persisted JSON snapshots for every 10th /v1/game-end callback (git-ignored)
├── lib/
│   ├── rules.js         # Canonical 24-card deck (EGN order), bower rules, computeLegalActions()
│   ├── codec.js         # Binary EB/ER + Compact JSON codecs
│   ├── strategy.js      # Pluggable heuristic bot brain (replace with your AI!)
│   └── monitor.js       # Example 5s RTT/timing logger, 100-decision WS bandwidth logger & every-10th-game snapshotter (optional)
├── test/
│   └── self-test.js     # Zero-dependency verification suite (HTTP + WSS Client Tunnel)
├── .env.example         # Environment variable reference
├── LICENSE              # MIT License
├── package.json         # Zero dependencies, CommonJS
└── README.md
```

## License

MIT
