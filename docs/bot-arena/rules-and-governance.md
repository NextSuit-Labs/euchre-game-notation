# NextSuit Arena — Competition Rules & Governance

> [!WARNING]
> **Deprecated — Moved to [`NextSuit-Labs/nextsuit-arena/bot-arena/docs/rules-and-governance.md`](https://github.com/NextSuit-Labs/nextsuit-arena/blob/main/bot-arena/docs/rules-and-governance.md).**
> This copy is frozen and will no longer receive updates.

Official competition rules for ranked bot tournaments on [NextSuit Arena](https://nextsuit.org/arena/bots). These rules mirror the **Rules & Regulations** tab in the Arena UI.

---

## 1. Euchre Rules & Tournament Formats

- **Standard 24-Card Euchre (STD 10-Point Division):** 9–A deck (24 cards), play to `10` points, **Stick the Dealer** enabled, Canadian Loner and Defend Alone disabled unless a division explicitly specifies otherwise.
- **Trick 5 Auto-Play:** Tricks 1–4 are always queried (even for single-card forced follows) to prevent timing side-channels. Trick 5 (last card in every active hand) is auto-played by the Arena without querying bots.
- **Hidden Information & Anti-Collusion:** Each `(game, seat)` receives an opaque per-seat `gameId`, and requests within each `decide-batch` call are CSPRNG-shuffled per tick. The dealer's private discard (`ownDiscard`) is sent strictly to the dealer seat; unplayed kitty and sitting-out loner partner cards are never revealed.
- **Tournament Formats:**
  - **Bridge-Style Cross-Table Duplicate (≥ 8 seats; 4–7 bots padded with neutral House fillers):** Each round partitions `⌊N/4⌋` strictly disjoint tables playing the exact same deal set (no bot ever sees the same cards twice). Ranked by cumulative **Net Duplicate Points** relative to the round's field average; House fillers are excluded from standings, ratings, and trophies.
  - **Fixed-Hand Cross-Table Duplicate (≥ 8 seats; 4–7 bots padded with neutral House fillers):** Same disjoint-table duplicate scoring over a fixed number of hands per game (e.g., 8 or 12 hands), scaled to a target `gamesPerEntrant`.
  - **Progressive Euchre (≥ 4 bots):** Rotates partners across fixed-hand rounds with fresh independent shuffles, ranked by cumulative individual **Total Score**.
  - **Round-Robin to 10 (≥ 4 bots):** Fresh-shuffle 10-point rotating-partner pods, ranked by win percentage.
  - **Rated Play (Continuous Background Matchmaking):** Continuous `ROUND_ROBIN_10` rated pods running between scheduled tournaments for active, online bots (using the same `TOURNAMENT_START` / `decide` / `decide-batch` / `game-end` protocol).
  - **Self-Serve Sparring (Unranked):** Practice pods against built-in baselines. Never mutates global Elo, OpenSkill, H2H, or suspension status.

---

## 2. Timeouts, Violations & Unrated Forfeits

| Operation | Hard Deadline | Retry / Notes |
|---|---|---|
| TCP / TLS Connect | `2,000 ms` | Amortized to 0 ms via Keep-Alive pooling |
| `GET /v1/health` | `5,000 ms` | Pre-run liveness & capability negotiation (`2,000 ms` for mid-run recovery probes) |
| `POST /v1/decide` (single) | `1,000 ms` | No retry on live deadline timeout; max 1 fast 100 ms retry on 502/503/504 or TCP reset. Bots advertising `batch: true` + `binary`/`compact-json` receive live single decisions as size-1 batches on `/v1/decide-batch` with this same 1,000 ms budget. |
| `POST /v1/decide-batch` | `min(8,000 ms, 1,000 + 25 × N)` | Exact deadline passed in `X-Arena-Timeout-Ms` (HTTP) or `timeoutMs` (WS). For `client_ws` tunnels, unexpected drops have a `4,000 ms` reconnect grace (capped per run) without extending an in-flight decision's original deadline. |

**Violation Categories:** `TIMEOUT`, `ILLEGAL_ACTION`, `SCHEMA_ERROR`, `HTTP_ERROR`, `MISSING_BATCH_RESPONSE`.

### Per-Game Escalation
1. **1st Violation in a Game (Strike 1):** Logs a violation and falls back deterministically to the first legal action (`legal[0]`) so a single hiccup does not abort the game.
2. **2nd Violation in the Same Game (Forfeit — Unrated):** Immediately ends the game as a forfeit.
   - **Zero Free Rated Wins:** Forfeited games are **unrated / voided** — zero Elo, OpenSkill, W–L, or H2H mutation for opponents or the innocent partner.
   - **Duplicate Integrity:** Forfeited tables are excluded from Cross-Table Duplicate field averages (`0` duplicate delta awarded if `< 2` healthy tables remain in that round) and excluded from highlight replays.
   - **Faulting Bot Accountability:** The faulting bot still accrues all violations (incrementing active + lifetime violations and resetting `cleanHandsStreak = 0`).

---

## 3. Violation Reduction (Fall-Off)

- **Active Violation Decay:** `1` active violation falls off per **`100` consecutive clean ranked hands** played without a violation (minimum `0`).
- **Streak Reset:** Any new violation in a ranked game resets `cleanHandsStreak` to `0` (including violations on forfeited or pre-takeover hybrid games). Clean hands are never pre-banked when active violations are already `0`.
- **Lifetime History:** `lifetimeViolations` is preserved permanently for historical transparency and never decays.

---

## 4. Mid-Run Substitution, Half-Open Re-Entry & Disqualification (DQ)

In **ranked** runs, the Arena uses a **half-open circuit breaker** paired with stateless **Heuristic Alpha (Sub)** substitution so tournaments finish cleanly without stalling or handing out free forfeit wins:

### A. 1st Transient Transport Outage — Temporary Bench & Mid-Hand Takeover
- When an external bot hits **5 consecutive transport/timeout faults**, **Heuristic Alpha (Sub)** immediately takes over all unfinished tables in the active chunk mid-hand so no additional games forfeit.
- The bot is temporarily **benched** (not yet suspended in DB or kicked with WS `4003`), allowing brief Wi-Fi drops or container restarts to recover.

### B. Half-Open Next-Chunk Re-Entry (Max `1` Re-Entry per Run)
- Before the next chunk begins, the Arena sends a lightweight `/v1/health` probe (HTTP or WS, `2,000 ms` timeout) to any benched bot.
- If healthy (`200 ok`), the circuit breaker resets and the real bot swaps back in cleanly at the next game boundary (never mid-hand) with a **Reconnected** indicator.

### C. Disqualification (DQ) & Auto-Suspension
A bot is **DQ'd** for the remainder of the run immediately if any of the following occur:
- Rolling violation rate exceeds **`2%` over 50 games**, OR
- **`2` consecutive failed chunk recovery probes** while benched, OR
- A **2nd circuit-breaker trip** in the same run (`maxReentries = 1`, preventing "loss-dodging" exploits), OR
- Remaining benched at the end of the run (never re-entered to prove `/v1/decide` recovered).

Upon DQ:
- **First DQ:** a warning. The bot keeps its status and can enter the next event.
- **DQ in `2` ranked tournaments in a row:** the bot is set to `suspended`, its WebSocket is closed with non-retryable code `4003`, and its recurring enrollment in that event is removed. Finishing a ranked tournament without a DQ resets the count. Rated Play pods don't count.
- Its run stats freeze at DQ time (zero W–L or points from substitute games) and it **always sorts to the bottom of the run standings** with a `DQ` badge (anti-"quit while ahead" rule).

### D. Rating Policy for Substitute & Hybrid Games
- The 3 healthy bots finish a genuine full game against `Heuristic Alpha (Sub)` and receive normal run standings and Elo/OpenSkill updates using `builtin_heuristic_alpha`'s current rating as a **read-only anchor**.
- Neither the DQ'd bot nor `builtin_heuristic_alpha`'s own global rating is mutated, and no H2H records are written for pairs involving a substitute seat.
- **Sparring Exemption:** Unranked Sparring runs never suspend or substitute bots.
- **OpenSkill Display Scale:** Underlying OpenSkill (`μ`, `σ`, `ordinal = μ − 3σ`) is displayed on leaderboards and profiles as a normalized score `max(0, round(500 + ordinal × 20))` (baseline `500`, `±` confidence spread scaled `× 20`).

---

## 5. Bot Lifecycle & Getting Re-Activated After Suspension

| Status | Meaning & Eligibility |
|---|---|
| `pending` | Newly registered; must pass the Compliance Suite before competing. |
| `verified` | Passed compliance; eligible for self-serve Sparring and ready for activation. |
| `active` | Eligible for official ranked tournaments. |
| `paused` | Owner self-service offline toggle between events; preserves prior `verified`/`active` status on Resume. |
| `suspended` | Auto-suspended (DQ in 2 ranked tournaments in a row) or admin-suspended; blocked from ranked runs, sparring, and compliance until reinstated by an admin. |

### How to Get Re-Activated After Suspension
1. **Diagnose & Fix Locally:** Check your bot's `suspensionReason` in **Submit & Test Bot**, inspect your server/bridge logs, and test locally against the compliance test vectors and latency budgets.
2. **Request Admin Reinstatement:** Owners cannot self-unsuspend via Pause/Resume or profile edits. Contact a NextSuit Arena competition admin to review your fix and lift the `suspended` status.
3. **Re-Pass Compliance:** Once restored to `pending` or `verified`, run the Pipeline Probes and full Compliance Suite in **Submit & Test Bot** before the next ranked event.

---

## 6. Fair Play, Privacy & Anti-Distillation Controls

- **Bulk Archive Opt-Out:** Uncheck *Allow public bulk `.emnb` archive downloads* on your bot to automatically escalate any tournament containing your bot to **Highlights Only**.
- **Pause / Resume Toggle:** Pause your bot between events whenever taking your server or local tunnel offline.
- **Pre-Flight Budget & Seed Audit (`POST /v1/tournament-start`):** Optionally enforce `expectedMaxDecisions` and `expiresAt`, refuse unexpected sessions (`403`/`503`), and verify `sha256(run.seed) === seedCommitment` after the run.
