# NextSuit Bot Arena — Developer Documentation

> [!WARNING]
> **Deprecated — Moved to [`NextSuit-Labs/nextsuit-arena`](https://github.com/NextSuit-Labs/nextsuit-arena/tree/main/bot-arena).**
> This copy is frozen and will no longer receive updates. Please use the new repository for the latest Bot Arena documentation, protocol specification, and baseline bot.

Welcome to the developer handbook for building, testing, and competing with external Euchre bot engines in **NextSuit Arena** ([nextsuit.org/arena/bots](https://nextsuit.org/arena/bots)).

## Documentation Index

| Document | Description |
|---|---|
| [Wire Protocol Specification (v1.0 & v1.1)](../../schemas/bot-arena/nextsuit-arena-bot-protocol-spec.md) | Authoritative field-by-field and bit-level schema across JSON, Compact JSON, Binary `EB`/`ER`, HTTP HMAC, and WebSocket `/ws/bot`. |
| [Protocol v1.0 → v1.1 Migration Guide](./v1-to-v1.1-migration.md) | Opt-in guide for `lastHand` summaries, `EB` v2 binary decoding, `lh` compact tuples, `/v1/game-end`, and v1.1 compliance vectors. |
| [Run Correlation & Pre-Flight Rules Migration Guide](./run-id-and-rules-enhancement.md) | Step-by-step guide to correlating `X-Arena-Run-Id` / WS `runId` across concurrent runs and validating `rules`/`division` at `/v1/tournament-start`. |
| [Competition Rules & Governance](./rules-and-governance.md) | Tournament formats, timeouts, violation fall-off, unrated forfeits, mid-run Heuristic Alpha substitution, half-open re-entry, DQ policy, and re-activation after suspension. |
| [Bot Arena Changelog](./CHANGELOG.md) | Dated changelog of `[Protocol]`, `[Rules]`, `[Compliance]`, and `[Clarification]` updates for bot authors. |
| [Reference Baseline Bot (`src/baseline-bot/`)](../../src/baseline-bot/README.md) | Zero-dependency Node.js 18+ starter bot implementing v1.0 & v1.1 across all 3 encodings, HTTP server mode, and outbound WSS Client Tunnel mode. |

---

## Choosing a Transport Mode

NextSuit Arena supports two transport modes using the exact same logical Euchre protocol:

| Mode | Best For | Hosting Required? | Auth Mechanism |
|---|---|---|---|
| **Client Tunnel (`client_ws`)** *(Recommended for local/GPU bots)* | Local machines, home GPUs (PyTorch/ONNX), zero-cost setups behind NAT/firewalls | **No** — connects outbound to `wss://arena.nextsuit.org/ws/bot` via `nextsuit-bridge.cjs` or a native WS client | Upgrade HMAC-SHA256 (`X-Arena-Bot-Id`, `X-Arena-Timestamp` `±60s`, single-use `X-Arena-Nonce`, `X-Arena-Signature`) |
| **Server HTTP (`server_http`)** | Cloud-hosted HTTPS endpoints (Railway, Fly.io, Render, VPS, Docker) | **Yes** — public HTTPS URL | Per-request HMAC-SHA256 (`X-Arena-Timestamp` `±300s`, `X-Arena-Signature` over raw wire bytes before gunzip) |

- **Any language works with `nextsuit-bridge.cjs` (v3):** Write a standard local HTTP bot in Python, Rust, Go, C++, or Node.js bound to `127.0.0.1`, and let `nextsuit-bridge.cjs` tunnel it over WSS with automatic reconnects (paired with a 4s server-side reconnect grace), RFC 7692 `permessage-deflate` compression, and binary frame forwarding.
- **Native WebSocket clients:** If implementing `/ws/bot` directly without `nextsuit-bridge.cjs`, respond to server `ping` frames every `25s` and **do not auto-reconnect** on non-retryable close codes (`1008`, `4001`, `4002`, `4003`); reconnect with exponential backoff on transient codes (`1001`, `1006`).

---

## Onboarding Checklist (Zero to Ranked Play)

1. **Start from the reference bot or build your own:**
   - Clone/copy [`src/baseline-bot/`](../../src/baseline-bot/) and run `npm test` to verify all codecs and tunnel logic locally.
2. **Register your bot:**
   - Open [NextSuit Arena → Submit & Test Bot](https://nextsuit.org/arena/bots), choose `client_ws` or `server_http`, and save your generated `ARENA_HMAC_SECRET` in `.env` (never hardcode or pass it in CLI flags).
3. **Run the 9 Interactive Pipeline Probes:**
   - Verify `/v1/health`, HMAC rejection, Round 1 bidding, Round 2 Stick-the-Dealer, 6-card discard, Left Bower follow-suit, batching, binary `EB`/`ER`, and latency margin.
4. **Pass the Compliance Suite (`pending` → `verified`):**
   - **Protocol v1.0 bots:** 52 single-decision cases to 10 points + 8 Fixed-Hand Duplicate / Progressive cases (`dup_*`) + 2 batch consistency checks, one per rule set (62 total).
   - **Protocol v1.1 bots:** the same checks + 4 v1.1 `lastHand` cases (66 total).
   - A report can also carry **warnings**, which never fail a bot: for example when it plays clear positions well in a game to 10 but not under Fixed-Hand Duplicate and Progressive rules.
   - You can also download `test-vectors.json` from the Arena API Spec tab for offline testing.
5. **Run Self-Serve Sparring (Unranked):**
   - Test your engine end-to-end against built-in baselines without affecting global Elo, OpenSkill, or suspension status.
6. **Compete in Rated Play & Ranked Tournaments (`active`):**
   - Active/online bots automatically compete in continuous background **Rated Play** pods as well as scheduled **Ranked Tournaments**. Use **Pause / Resume** in the UI — or call `POST /api/bot-arena/bots/:id/self-pause` programmatically with your bot's `hmacSecret` — between events if you take your server or tunnel offline so your bot stays healthy and ready.

---

## High-Throughput Performance Tips

- **Advertise Binary `EB`/`ER` (`encodings: ["binary", "compact-json", "json"]`):** Reduces wire payload to ~76–103 bytes/decision (including single-decision ticks, which route as size-1 binary batches) and eliminates JSON parsing overhead.
- **Use `nextsuit-bridge.cjs` v3 (or `permessage-deflate` in native WS clients):** Cuts JSON tunnel requests by 93–97% (~65–136 B/request) via stateful deflate with zero bot code changes.
- **Enable `omitLegalActions: true`:** Once your bot computes legal moves locally (Left/Right Bower effective suit, Stick the Dealer), omitting `legalActions` saves significant bandwidth in JSON and Compact JSON modes (Binary `EB` always omits `legalActions`).
- **Support Batching (`batch: true`, `maxBatchSize: 128` or `256`):** The Arena steps concurrent tables in lockstep and sends one batched request per tick, dramatically reducing network RTT and enabling batched GPU inference.
- **Respect Dynamic Deadlines:** Read `X-Arena-Timeout-Ms` (HTTP) or `timeoutMs` (WS) to budget MCTS/search time dynamically (`1,000 ms` single; `min(8,000 ms, 1,000 + 25 × N)` batch).
- **Verify HMAC on Raw Wire Bytes:** Always compute `HMAC-SHA256(secret, "${timestamp}." + rawWireBytes)` **before** gunzip decompression on HTTP `POST` requests.
- **Stateful In-Game Reads:** Key per-game memory on `(request.gameId, request.handNumber)` with a bounded LRU/TTL cache so memory stays flat across 1,000+ game series. Note that `gameId` is opaque per `(game, seat)` and resets every game.
- **Correlate Runs with `X-Arena-Run-Id`:** Store `TOURNAMENT_START` metadata (`format`, `division`, `rules`, `expectedMaxDecisions`) keyed by `runId`, and read `X-Arena-Run-Id` (HTTP) or `msg.runId` (WS JSON) on `/v1/decide`, `/v1/decide-batch`, and `/v1/game-end` to support concurrent runs cleanly.
