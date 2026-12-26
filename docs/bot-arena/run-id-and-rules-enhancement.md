# Run Correlation (`X-Arena-Run-Id`) & Pre-Flight Rules Enhancement Guide

> [!WARNING]
> **Deprecated — Moved to [`NextSuit-Labs/nextsuit-arena/bot-arena/docs/run-id-and-rules-enhancement.md`](https://github.com/NextSuit-Labs/nextsuit-arena/blob/main/bot-arena/docs/run-id-and-rules-enhancement.md).**
> This copy is frozen and will no longer receive updates.

This guide explains how to upgrade an existing NextSuit Arena bot from a single-run / stateless setup to one that:

1. **Inspects `rules`, `division`, and `format` at `POST /v1/tournament-start`** (pre-selecting models/weights or cleanly declining unsupported rules before Hand 1), and
2. **Correlates every `/v1/decide`, `/v1/decide-batch`, and `/v1/game-end` request back to its tournament session** using `X-Arena-Run-Id` (HTTP) or `msg.runId` (WebSocket).

- **100% Backwards-Compatible (v1.0 & v1.1):** This upgrade is strictly additive. Existing bots that ignore `X-Arena-Run-Id` or return `404` on `/v1/tournament-start` continue working unchanged.
- **Applies to both HTTP (`server_http`) and Client Tunnel (`client_ws`) bots.** Binary `EB` / `ER` wire frames are unchanged.

For exact schemas and headers, see [nextsuit-arena-bot-protocol-spec.md](../../schemas/bot-arena/nextsuit-arena-bot-protocol-spec.md).

---

## Why Enhance?

| Capability | Typical Existing Bot | After Enhancing to `runId` + Pre-Flight Rules |
|---|---|---|
| **Unsupported rulesets** | Accepts tournament blindly, then makes illegal moves or forfeits mid-run | Checks `payload.rules` at `/v1/tournament-start` and returns `403` / `503` cleanly before Hand 1 |
| **Model / weight selection** | Single hardcoded policy for all divisions | Selects division/rule-specific weights (`std_10_individual`, `fixedHands`, `canadianLoner`, `defendAlone`) once at start |
| **Concurrent runs / divisions** | Single global `currentRun` overwritten when two events overlap | Bounded `Map<runId, RunSession>` keyed by `X-Arena-Run-Id` keeps budgets, rules, and telemetry isolated |
| **Fixed-hand games** | Reads `targetScore: 0` as a finished game | Checks `fixedHands` first (`fh` in Compact JSON) and plays for point margin (Duplicate) or points scored (Progressive), using `run.format` |
| **Game-end logging & auditing** | Logs isolated `gameId`s without tournament context | Tags `/v1/game-end` snapshots with `runId`, `division`, `format`, and `seedCommitment` |

---

## Step 1: Handle `POST /v1/tournament-start` (Validate Rules & Store by `runId`)

Before a tournament begins, the Arena sends an HMAC-signed `POST /v1/tournament-start` with header `X-Arena-Run-Id: <runId>` (and WS JSON `op: "tournament_start"` with `"runId"`):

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
  "expiresAt": "2026-12-04T20:15:00.000Z",
  "seedCommitment": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
}
```

### 1a. Check Rules & Budget Before Accepting

Instead of blindly returning `200 { "accepted": true }`, inspect `payload.rules` (and optionally `payload.expectedMaxDecisions` / `payload.division`). If your bot does not support a rule active in the run, decline with HTTP `403` (or `503` if overloaded):

```js
function validateSupportedRules(rules) {
  if (!rules || typeof rules !== 'object') return null; // Allow if omitted
  if (rules.defendAlone) return 'defendAlone is not supported by this bot';
  if (rules.canadianLoner) return 'canadianLoner is not supported by this bot';
  if (rules.stickTheDealer === false) return 'non-stick-the-dealer is not supported';
  return null;
}
```

> **Tip on `targetScore` vs. `fixedHands`:** When `rules.fixedHands > 0`, the game ends after `fixedHands` deals rather than at `targetScore` and `targetScore` is `0`. Always check `fixedHands > 0` first when choosing end-game scoring heuristics: a win-probability model can read a target of `0` as a finished game and play at random.

### 1b. Replace Single Global State with a Bounded `Map<runId, RunSession>`

**Before (single global — breaks under concurrent runs):**
```js
let activeTournament = null;

// POST /v1/tournament-start
activeTournament = { ...payload, decisionsServed: 0 };
```

**After (keyed by `runId` with bounded eviction):**
```js
const MAX_TRACKED_RUNS = 64;
const activeRuns = new Map(); // runId -> RunSession
let latestRunId = null;

// POST /v1/tournament-start
const runId = String(payload.runId || req.headers['x-arena-run-id'] || `run_${Date.now()}`);
const ruleErr = validateSupportedRules(payload.rules);
if (ruleErr) {
  return sendJson(req, res, 403, { accepted: false, runId, error: ruleErr });
}

const runSession = {
  runId,
  runName: String(payload.runName || ''),
  format: String(payload.format || ''),
  division: typeof payload.division === 'string' && payload.division.trim() ? payload.division.trim() : null,
  rules: payload.rules && typeof payload.rules === 'object' ? { ...payload.rules } : null,
  totalGamesForBot: Number(payload.totalGamesForBot) || 0,
  expectedMaxDecisions: Number(payload.expectedMaxDecisions) || 0,
  expiresAtMs: payload.expiresAt ? Date.parse(payload.expiresAt) : 0,
  seedCommitment: String(payload.seedCommitment || ''),
  decisionsServed: 0,
};

activeRuns.set(runId, runSession);
latestRunId = runId;
while (activeRuns.size > MAX_TRACKED_RUNS) {
  const oldest = activeRuns.keys().next().value;
  activeRuns.delete(oldest);
}

return sendJson(req, res, 200, {
  accepted: true,
  runId: runSession.runId,
  division: runSession.division,
});
```

---

## Step 2: Correlate `/v1/decide`, `/v1/decide-batch`, and `/v1/game-end` via `runId`

During a tournament run, the Arena attaches the matching run ID to every subsequent request:

- **HTTP (`server_http`) and `nextsuit-bridge.cjs`:** Header `X-Arena-Run-Id: <runId>` on `/v1/tournament-start`, `/v1/decide`, `/v1/decide-batch` (JSON, Compact JSON, and Binary `EB`), and `/v1/game-end`.
- **Native WebSocket (`client_ws` without bridge):** Top-level `"runId"` field on JSON envelope frames (`tournament_start`, `decide`, `decide_batch`, `game_end`). *(Note: raw binary `decide_batch` WS frames do not carry a header envelope; keep `latestRunId` as a fallback or use the per-batch `EB` header's `ruleFlags`/`targetScore`/`fixedHands`.)*
- **Standalone Compliance Probes & Local Tests:** `X-Arena-Run-Id` is **omitted**. Never reject a decision request solely because `X-Arena-Run-Id` is absent!

### Helper to Resolve the Active Run

```js
function resolveRunForRequest(req) {
  const raw = req.headers['x-arena-run-id'];
  const headerRunId = typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
  if (headerRunId) {
    return { runId: headerRunId, run: activeRuns.get(headerRunId) || null };
  }
  const fallback = latestRunId ? activeRuns.get(latestRunId) || null : null;
  return { runId: fallback ? fallback.runId : undefined, run: fallback };
}
```

### Python Equivalent (FastAPI / Starlette)

```python
from collections import OrderedDict
from fastapi import FastAPI, Header, Request
from fastapi.responses import JSONResponse

app = FastAPI()
MAX_TRACKED_RUNS = 64
active_runs: OrderedDict[str, dict] = OrderedDict()

@app.post("/v1/tournament-start")
async def tournament_start(request: Request, x_arena_run_id: str | None = Header(default=None)):
    payload = await request.json()
    run_id = str(payload.get("runId") or x_arena_run_id or "")
    rules = payload.get("rules") or {}

    if rules.get("defendAlone") or rules.get("canadianLoner"):
        return JSONResponse(
            status_code=403,
            content={"accepted": False, "runId": run_id, "error": "Unsupported ruleset"},
        )

    active_runs[run_id] = {
        "runId": run_id,
        "format": payload.get("format", ""),
        "division": payload.get("division"),
        "rules": rules,
        "expectedMaxDecisions": int(payload.get("expectedMaxDecisions") or 0),
        "expiresAt": payload.get("expiresAt"),
        "decisionsServed": 0,
    }
    active_runs.move_to_end(run_id)
    while len(active_runs) > MAX_TRACKED_RUNS:
        active_runs.popitem(last=False)

    return {"accepted": True, "runId": run_id, "division": payload.get("division")}

def resolve_run(x_arena_run_id: str | None) -> dict | None:
    if x_arena_run_id:
        return active_runs.get(x_arena_run_id.strip())
    return None  # Standalone compliance probe or no handshake
```

### Per-Run Budget & Expiry Enforcement

If you enforce `expectedMaxDecisions` or `expiresAt` (anti-scraping / budget protection), check and increment `run.decisionsServed` **on the resolved `run` object** rather than a global counter:

```js
function checkTournamentBudget(decisionCount, run) {
  if (!enforceTournamentBudget || !run) return null;
  if (run.expiresAtMs && Date.now() > run.expiresAtMs) {
    return { status: 403, error: `Tournament session "${run.runId}" has expired.` };
  }
  if (run.expectedMaxDecisions > 0 && run.decisionsServed + decisionCount > run.expectedMaxDecisions) {
    return { status: 403, error: `Decision budget (${run.expectedMaxDecisions}) exceeded for "${run.runId}".` };
  }
  return null;
}
```

---

## Step 3: Merge Effective Rules Safely in Your Decision Logic

When executing a decision, combine per-request `decision.rules` with `run.rules`:

1. **Legal move generation:** Always trust the rules on the decision itself (`decision.rules` in Standard JSON, `EB` header bytes `3..5` in Binary) as the source of truth for legality, falling back to `run?.rules` only if a field is absent.
2. **Compact JSON `fixedHands`:** Compact JSON's `r` tuple is strictly `[targetScore, stickTheDealer, canadianLoner, defendAlone]`. In fixed-hand games `fixedHands` arrives beside it as the top-level key `fh`. If your decoder doesn't read `fh` yet, `run?.rules?.fixedHands` has the same value:
   ```js
   const effectiveRules = {
     ...(context.run?.rules || {}),
     ...(decision.rules || {}),
     fixedHands: decision.rules?.fixedHands ?? context.run?.rules?.fixedHands ?? 0,
   };
   ```
3. **Division / format strategy selection:** Use `context.run?.division` (e.g., `"std_10_individual"`) and `context.run?.format` (e.g., `"FIXED_HAND_DUPLICATE_PODS"`, `"PROGRESSIVE"`, `"ROUND_ROBIN_10"`) to pick the appropriate policy or risk profile (for instance, point differential in fixed-hand duplicate, points scored in progressive, and win probability in 10-point games).

---

## Step 4: Correlate `/v1/game-end` Callbacks & Logs

If your bot implements Protocol v1.1 `POST /v1/game-end` (or WS `op: "game_end"`), read `X-Arena-Run-Id` (or `msg.runId`) on game-end as well so archived game snapshots, win/loss telemetry, and replay exports stay grouped by tournament run:

```js
const { runId, run } = resolveRunForRequest(req);
// Attach { runId, division: run?.division, format: run?.format, rules: run?.rules }
// alongside eventPayload when logging or persisting snapshots.
```

---

## Step 5: Verify Locally Before Deploying

Test these 5 cases locally before running your next ranked event:

1. **Standard handshake:** `POST /v1/tournament-start` with `runId: "run_a"` and supported `rules` returns `200 { "accepted": true }`.
2. **Unsupported rule rejection:** `POST /v1/tournament-start` with an unsupported rule (e.g., `defendAlone: true`) returns `403 { "accepted": false, "error": "..." }`.
3. **Concurrent run isolation:** Send two `TOURNAMENT_START` handshakes (`run_std_a` with `canadianLoner: false` and `run_can_b` with `canadianLoner: true`), then interleave `/v1/decide` / `/v1/decide-batch` requests with `X-Arena-Run-Id: run_std_a` and `X-Arena-Run-Id: run_can_b`. Verify each request sees its own `run.division`, `run.rules`, and independent `decisionsServed` budget.
4. **Compliance probe resilience:** Send `/v1/decide` and `/v1/decide-batch` **without** `X-Arena-Run-Id` and without a prior `TOURNAMENT_START`; verify your bot still returns `200 OK` with a legal action.
5. **Bridge forwarding (if using `client_ws`):** Verify `nextsuit-bridge.cjs` is updated to the latest version so WS `msg.runId` is forwarded as `X-Arena-Run-Id` to your local HTTP bot.

For a complete, tested reference implementation (including concurrent-run correlation tests), see [`src/baseline-bot/server.js`](../../src/baseline-bot/server.js) and [`src/baseline-bot/test/self-test.js`](../../src/baseline-bot/test/self-test.js) (run `npm --prefix src/baseline-bot test`).
