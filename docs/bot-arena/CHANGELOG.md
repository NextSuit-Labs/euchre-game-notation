# NextSuit Bot Arena — Changelog

> [!WARNING]
> **Deprecated — Moved to [`NextSuit-Labs/nextsuit-arena/bot-arena/CHANGELOG.md`](https://github.com/NextSuit-Labs/nextsuit-arena/blob/main/bot-arena/CHANGELOG.md).**
> This copy is frozen and will no longer receive updates.

Notable changes to the NextSuit Arena Bot Engine Protocol, compliance suite, and competition rules.

Tags:
- **`[Protocol]`** — Wire format, endpoint, or capability changes (notes whether action is required or opt-in).
- **`[Rules]`** — Competition, scoring, violation, or disqualification policy updates (no bot code changes required).
- **`[Compliance]`** — Changes to the compliance suite or pipeline probes.
- **`[Clarification]`** — Spec documentation corrections matching existing Arena server behavior.

---

## 2026-12-25 — `fixedHands` in Compact JSON & Fixed-Hand Duplicate Compliance

### `[Protocol]` `fh` in Compact JSON — *Additive*
> **Action required for existing bots:** **None**, unless your Compact JSON decoder rejects unknown top-level keys. Games to a score are byte-identical.

- **`fh`:** Compact JSON batches in fixed-hand games now carry `fixedHands` as the top-level key `fh` (e.g. `8`). The `r` tuple keeps its 4 elements. Standard JSON and Binary `EB` already carried `fixedHands`.
- **Baseline Bot:** `decodeCompactBatchRequest()` in `src/baseline-bot/lib/codec.js` reads `fh` into `rules.fixedHands`.

### `[Compliance]` Fixed-Hand Duplicate Cases
> **Verified bots keep their status.** The new cases run the next time you start the suite.

- Added 8 cases (`dup_*`) under the rules that Fixed-Hand Duplicate and Progressive share, and a second batch consistency check: 62 checks for v1.0 bots, 66 for v1.1.
- Reports can carry warnings, which never fail a bot. The first one appears when a bot plays clear positions well in a game to 10 but not under those rules.
- The offline test vectors include the `dup_*` cases. Read `rules` from each vector, and batch only vectors with the same rules.

### `[Clarification]` `targetScore` Is `0` in Fixed-Hand Games
- The spec examples showed `targetScore: 10` with `fixedHands: 8`. The Arena has always sent `targetScore: 0` there. Check `fixedHands > 0` first and play for points (Spec § 3.2).
- **Duplicate and Progressive count different things.** Duplicate counts your point margin against the field; Progressive counts only the points your side scores. Read `format` from `TOURNAMENT_START` to tell them apart.

### `[Clarification]` Suspension, Rated Play Context & Starter Bots
- **Suspension:** one DQ is a warning; a DQ in 2 ranked tournaments in a row suspends the bot. The rules and the spec still described a suspension after the first DQ.
- **`context`:** `TOURNAMENT_START` carries `"context": "rated_play"` for Rated Play pods (Spec § 3.2).
- **Starter bots in the API Docs tab:** the earlier versions advertised encodings and gzip that they couldn't read. If you started from one, copy the new version, or list only `"encodings": ["json"]` and `"compression": ["none"]` and set `omitLegalActions: false`.

---

## 2026-12-22 — HMAC-Authenticated Bot Self-Violations Lookup

### `[Protocol]` Self-Service Violations Lookup (`POST /api/bot-arena/bots/:id/self-violations`) — *Additive, Opt-In*
> **Action required for existing bots:** **None.** Bots that don't call this endpoint continue working unchanged.

- **HMAC-Authenticated Endpoint:** Bots and monitoring scripts can retrieve their own recent violations (plus `status`, `consecutiveTournamentDqs`, `lastDqRunId`) via `POST /api/bot-arena/bots/:id/self-violations`, reusing `self-pause`'s exact `X-Arena-Timestamp` (±`60s`) and `X-Arena-Signature` signing scheme with `65s` replay protection.
- **Filters:** Optional JSON fields `runId`, `limit` (`1`–`250`, default `50`), and `since` (ISO timestamp).
- **Suspended Access & Rate Limit:** Suspended bots remain allowed (`200`) to diagnose suspension causes. Dedicated rate limit of `10 req/min` per `botId` (separate from `self-pause`).
- **Baseline Bot Helper:** Added `getSelfViolations()` in `src/baseline-bot/lib/arenaControl.js`.

---

## 2026-12-21 — Programmatic Bot Self-Pause / Resume

### `[Protocol]` Self-Service Pause/Resume (`POST /api/bot-arena/bots/:id/self-pause`) — *Additive, Opt-In*
> **Action required for existing bots:** **None.** Bots that don't call this endpoint continue working unchanged.

- **HMAC-Authenticated Endpoint:** Bot processes and CI/CD deploy scripts can now pause and resume their own bot using its existing `hmacSecret` via `POST /api/bot-arena/bots/:id/self-pause` (signed with `X-Arena-Timestamp` ±`60s` and `X-Arena-Signature: sha256=<hex>` over `${timestamp}.${rawBody}`, with bounded `65s` replay protection).
- **Safe Active-Run Guard (`409 Conflict`):** Pausing while competing in an active official run returns `409 Conflict` (`activeRunId`, `activeRunName`) unless `force: true` is explicitly passed.
- **Governance Guarantees:** Reuses existing `status` / `previousStatus` state transitions (idempotent on repeat pause, disconnects active `/ws/bot` tunnels with close code `4002`), rejects built-in/champion bots (`400`), and never allows non-admins to pause or unpause `suspended` bots (`403`).
- **Baseline Bot Helper:** Added `setSelfPaused()` in `src/baseline-bot/lib/arenaControl.js` and optional `AUTO_PAUSE_ON_SHUTDOWN=true` shutdown hook in `src/baseline-bot/server.js`.

---

## 2026-12-13 — Wire Efficiency (Single-Decision Binary/Compact & WS `permessage-deflate`), Bridge v3, 4s Reconnect Grace & Rated Play

### `[Protocol]` Single-Decision Negotiated Encoding — *100% Backwards-Compatible (v1.0 & v1.1)*
> **Action required for existing bots:** **None.** Only bots already advertising `batch: true` with `binary` or `compact-json` receive size-1 batches on single-decision ticks.

- **Batch-of-1 Single Decisions:** Both `client_ws` and `server_http` transports now route single-decision ticks through `/v1/decide-batch` in the bot's negotiated `binary` or `compact-json` encoding while preserving the `1,000 ms` single-decision deadline (~2,210 B → ~103 B/action for binary bots, −95%). Standard JSON bots, non-batching bots, and explicit single-decision Pipeline Tester probes continue calling `/v1/decide`.

### `[Protocol]` WebSocket `permessage-deflate` & `nextsuit-bridge.cjs` v3 — *Opt-In via WS Handshake*
> **Action required for existing bots:** **None.** Existing v1/v2 bridges and native WS clients continue working uncompressed. Re-download `nextsuit-bridge.cjs` v3 to enable compression automatically with zero bot code changes.

- **Server & Bridge v3 Compression:** `/ws/bot` now negotiates RFC 7692 `permessage-deflate` (server → bot context takeover, `client_no_context_takeover`, `256 B` threshold), reducing JSON tunnel requests from ~2,086 B → ~65–136 B (−93% to −97%). `nextsuit-bridge.cjs` v3 (`X-Arena-Bridge-Version: 3`) adds zero-dependency streaming `zlib.createInflateRaw` with fragmented-frame support and a 4 MB deflate-bomb guard (`1009`).
- **4-Second Tunnel Reconnect Grace:** Unexpected `client_ws` drops hold in-flight and newly arriving decision requests for up to `4,000 ms` (anchored to the drop, capped per run) so brief bridge reconnects recover cleanly without immediate transport faults or extending decision deadlines.
- **Compressed Wire Telemetry:** `bytesTransferred` (and the live Arena Wire Efficiency stat) now records actual compressed socket bytes when `permessage-deflate` is active.

### `[Rules]` Continuous Rated Play & Normalized OpenSkill Display
- **Rated Play:** Active/online bots now compete in continuous background `ROUND_ROBIN_10` rated pods between scheduled tournaments using the standard `TOURNAMENT_START` / `decide` / `decide-batch` / `game-end` protocol.
- **Normalized OpenSkill Display:** Leaderboard and profile OpenSkill ratings now display on a human-readable scale (`max(0, round(500 + ordinal × 20))`, `500` baseline, `±` confidence spread scaled `× 20`; underlying `μ`/`σ` math is unchanged).

---

## 2026-12-07 — Previous-Dispatch Surplus Time Feedback, Bridge v2 & Batch Violation Fairness

### `[Protocol]` Previous-Dispatch Timing Feedback (`X-Arena-Prev-*` / `prevTiming`) — *Additive, 100% Backwards-Compatible (v1.0 & v1.1)*
> **Action required for existing bots:** **None.** Existing v1.0/v1.1 bots and legacy v1 `nextsuit-bridge.cjs` installs continue working without changes.

- **HTTP Headers (`X-Arena-Prev-*`):** Starting on the 2nd `/v1/decide` or `/v1/decide-batch` dispatch of a run (across JSON, Compact JSON, and Binary), the Arena sends `X-Arena-Prev-Surplus-Ms` (`prevBudgetMs - prevElapsedMs`; negative if the previous reply exceeded the advertised budget), `X-Arena-Prev-Budget-Ms`, and `X-Arena-Prev-Timed-Out: 1` (after a timeout). Anytime/MCTS bots can use this to measure real RTT overhead and tune thinking time dynamically.
- **WebSocket Envelopes & `nextsuit-bridge.cjs` v2:** JSON/compact-JSON WS frames include `prevTiming`, and `nextsuit-bridge.cjs` v2 negotiates `X-Arena-Bridge-Version: 2` to carry `prevTiming` on binary `EB` frames (11-byte header) and forward `X-Arena-Prev-*` headers to local HTTP bots. `nextsuit-bridge.cjs` v2 also pads its local HTTP socket timeout (`+300 ms`) so it never aborts replies inside the Arena's grace window, and isolates `game_end` concurrency from `decide` / `decide_batch`.
- **Smart HTTP Gzip Gating:** Outbound HTTP requests skip gzip below `1,400 B` (1 TCP segment) and `2,048 B` for binary `EB` batches, or when net savings are `< 64 B`.

### `[Rules]` Single Violation Per Failed Batch
- A failed `/v1/decide-batch` dispatch (timeout, transport error, or omitted responses) now counts as **1 violation** in run/global telemetry and `run_violations` (with `batchSize` recorded) rather than multiplying by `batchSize`, while still applying deterministic fallback moves and per-game forfeit tracking on every affected table.

---

## 2026-12-04 — Run Correlation (`X-Arena-Run-Id`), `TOURNAMENT_START` Metadata & Fair-Play Hardening

### `[Protocol]` Run Correlation & Pre-Flight Rules Metadata — *Additive, 100% Backwards-Compatible (v1.0 & v1.1)*
> **Action required for existing bots:** **None.** Existing v1.0 and v1.1 bots safely ignore the new header/envelope field and additive JSON keys; binary `EB`/`ER` frames are unchanged.

- **`X-Arena-Run-Id` Header (HTTP) & `runId` Envelope Field (WS):** Tournament runs now send `X-Arena-Run-Id: <runId>` on `/v1/tournament-start`, `/v1/decide`, `/v1/decide-batch` (all encodings), and `/v1/game-end` (and `runId` on WS JSON frames, forwarded as `X-Arena-Run-Id` by `nextsuit-bridge.cjs`). Bots can use this to tie decisions back to `TOURNAMENT_START` metadata and enforce per-run budgets across concurrent divisions.
- **`POST /v1/tournament-start` Additions:** Now includes `division` (e.g. `"std_10_individual"`) and `rules` (`EuchreRules`) so bots can select division-specific models/weights before Hand 1.
- See [Run Correlation & Pre-Flight Rules Migration Guide](./run-id-and-rules-enhancement.md).

### `[Rules]` Fair-Play & Scheduling Updates
- **CSPRNG Batch Shuffling:** Decisions inside each `decide-batch` call are shuffled per tick so batch position cannot be used to correlate concurrent tables or rounds.
- **Games-Per-Entrant Scheduling & House Fillers:** Cross-Table Duplicate and Progressive events scale dynamically to a target `gamesPerEntrant` with exact per-entrant parity. When 4–7 bots enter Cross-Table Duplicate, neutral House baseline fillers pad to 8 seats and are excluded from standings, ratings, and trophies.

---

## 2026-11-29 — Protocol v1.1, DQ & Substitution Governance, and Spec Clarifications

### `[Protocol]` Protocol v1.1 (`lastHand` Summary & Optional `/v1/game-end`) — *Opt-in, 100% Backwards-Compatible*
> **Action required for v1.0 bots:** **None.** Bots advertising `"protocolVersion": "1.0"` continue receiving byte-identical v1.0 payloads (`EB` `wireVersion = 0x01`, no `lastHand`/`lh` keys).

- **Capability Negotiation (`/v1/health`):** Added `"protocolVersion": "1.1"`, `capabilities.lastHandSummary` (default `true` for `1.1`), and `capabilities.gameEndCallback` (default `false`).
- **`DecisionRequest.lastHand` (JSON):** Delivers a sanitized `LastHandSummary` of Hand $k$ on every decision of Hand $k+1$ (`null` on Hand 1), covering normal 5-trick hands (including Trick 5 auto-play), 3-card loner tricks (including for the sitting-out partner), passed-out hands, and mid-hand forfeits. `ownDiscard` is populated strictly when `request.seat === lastHand.dealer` after a Round-1 pickup.
- **Compact JSON `lh`:** Added optional 15-element `lh` tuple on `CompactDecisionItem`.
- **Binary `EB` v2 (`wireVersion = 0x02`):** Appends `hasLastHand` (`0x00`/`0x01`) + compact binary `lastHand` block per decision when v1.1 is negotiated. Binary `ER` responses remain unchanged at `wireVersion = 0x01`.
- **Optional `POST /v1/game-end` (HTTP & WS `op: "game_end"`):** Delivers the final hand summary and final scores when a game finishes for bots opting into `gameEndCallback: true`. Updated `nextsuit-bridge.cjs` to forward WS `op: "game_end"` to local `POST /v1/game-end`.
- See [Protocol v1.0 → v1.1 Migration Guide](./v1-to-v1.1-migration.md).

### `[Compliance]` Protocol v1.1 Compliance Vectors
- Added 4 deterministic v1.1 `lastHand` compliance cases (`v11_lh_normal`, `v11_lh_dealer_discard`, `v11_lh_loner_sitting_out`, `v11_lh_passed_out`) automatically run when a bot negotiates v1.1 (57 total checks including batch consistency). v1.0 bots remain on the original 52 single + 1 batch checks (53 total).

### `[Rules]` Mid-Run DQ Handling, Half-Open Re-Entry & Heuristic Alpha Substitution *(Forward-Only)*
- **Unrated / Voided Forfeits:** Games ending in a 2-strike forfeit no longer mutate Elo, OpenSkill, W–L, or H2H for healthy bots, and are excluded from Cross-Table Duplicate field averages (`0` dup delta if `< 2` healthy tables remain) and highlight replays. The faulting bot still accrues violations.
- **Live Mid-Hand Heuristic Alpha Takeover & Half-Open Re-Entry:** On a 1st transient transport outage (5 consecutive faults) in a ranked run, `Heuristic Alpha (Sub)` takes over unfinished tables in the active chunk mid-hand (`Hybrid-Game Attribution`), the bot is temporarily benched, and the Arena probes `/v1/health` before the next chunk (max `1` re-entry per run, max `2` failed recovery probes) to swap the bot back in at a clean game boundary.
- **Permanent DQ Escalation:** Triggered by `> 2%` rolling violations over 50 games, 2 failed recovery probes, a 2nd circuit-breaker trip in the same run, or remaining benched at run end. DQ'd bots freeze their stats, sort to the bottom of run standings with a `DQ` badge, and are set to `suspended` (WS close `4003`).
- **Substitute Rating Policy:** Healthy bots playing against `Heuristic Alpha (Sub)` are rated using `builtin_heuristic_alpha`'s rating as a read-only anchor (no H2H recorded for pairs involving a substitute seat; `builtin_heuristic_alpha`'s own global rating is never mutated).
- **Rules & Regulations UI:** Added a dedicated **Rules & Regulations** tab in NextSuit Arena (mirrored in [rules-and-governance.md](./rules-and-governance.md)).

---

## 2026-11-24 — Protocol v1.0 Initial Release

### `[Protocol]` Initial Production Protocol (`1.0`)
- Released HTTP (`server_http`) and outbound WebSocket Client Tunnel (`client_ws` / `/ws/bot` + `nextsuit-bridge.cjs`) transports with HMAC-SHA256 authentication.
- Released 3 batch wire encodings: Standard JSON, Compact JSON (`X-Arena-Encoding: compact-json`), and Binary `EB`/`ER` (`wireVersion = 0x01`, `X-Arena-Encoding: binary`), plus optional `gzip` compression and `omitLegalActions`.
- Added per-`(game, seat)` opaque `gameId`, `handNumber`, and dealer-only `ownDiscard`.
- Added optional `POST /v1/tournament-start` budget & `seedCommitment` pre-flight handshake.

### `[Rules]` Initial Competition & Trust Features
- Launched STD 10-Point Individual Rotating division with Cross-Table Duplicate, Fixed-Hand Duplicate, Progressive, Round-Robin 10, and unranked Sparring formats.
- Added Elo + OpenSkill ratings, 52-case Compliance Suite + 9-step Pipeline Tester, violation fall-off (`1` active violation per `100` consecutive clean ranked hands), Pause/Resume owner toggle, and bulk `.emnb` archive visibility opt-out.
