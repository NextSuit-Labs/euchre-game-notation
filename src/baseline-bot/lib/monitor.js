/*
 * MIT License
 *
 * Example telemetry & game-snapshot monitor for NextSuit Bot Arena.
 *
 * This module is provided for EXAMPLE PURPOSES to show how a bot can:
 *   1. Consume the Arena's `X-Arena-Prev-Budget-Ms` and `X-Arena-Prev-Surplus-Ms`
 *      headers (forwarded as `context.prevTiming`) and compare `(budget - surplus)`
 *      against local `(sent - recv)` time every 5 seconds to measure external RTT/bridge latency.
 *   2. Consume Protocol v1.1 `/v1/game-end` callbacks by persisting every Nth completed
 *      game (default: every 10th game) to `data/` as a JSON snapshot combining the
 *      game-end payload with `GameReadTracker` state.
 *   3. Aggregate WebSocket bytes-per-decision over every N actions (default: 100)
 *      when running in Client Tunnel (`--tunnel`) mode.
 *
 * Safe to remove, disable (`quiet: true`, `PERSIST_EVERY_N_GAMES=0`), or replace with
 * your own telemetry, training-data pipeline, or adaptive MCTS/search time-budget controller.
 */

'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Creates an example monitor combining periodic 5s timing comparison logs and
 * every-Nth-game JSON snapshot persistence.
 *
 * @param {object} [options]
 * @param {boolean} [options.enabled=true] - Set false (e.g. `quiet: true`) to disable periodic timing logs.
 * @param {number} [options.intervalMs=5000] - Timing comparison reporting window in milliseconds.
 * @param {(message: string) => void} [options.logger=console.log] - Log sink function.
 * @param {string} [options.dataDir] - Directory for persisted game-end JSON snapshots (defaults to `../data`).
 * @param {number} [options.persistEveryNGames] - Persist every Nth completed game (defaults to `10`; `0` disables).
 * @param {number} [options.bytesLogEveryNDecisions=100] - Log aggregated WS bytes/decision every N decisions (`0` disables).
 * @param {(gameId: string) => object | null} [options.getGameState] - Optional tracker lookup for per-game reads.
 */
function createExampleMonitor(options = {}) {
  const enabled = options.enabled !== false;
  const rawInterval = options.intervalMs !== undefined ? Number(options.intervalMs) : 5000;
  const intervalMs = Number.isFinite(rawInterval) && rawInterval > 0 ? Math.floor(rawInterval) : 5000;
  const logFn = typeof options.logger === 'function' ? options.logger : console.log;
  const rawBytesLogN =
    options.bytesLogEveryNDecisions !== undefined ? Number(options.bytesLogEveryNDecisions) : 100;
  const bytesLogEveryNDecisions =
    Number.isFinite(rawBytesLogN) && rawBytesLogN >= 0 ? Math.floor(rawBytesLogN) : 100;

  const dataDir = options.dataDir !== undefined
    ? options.dataDir
    : (process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
  const rawPersistN = options.persistEveryNGames !== undefined
    ? Number(options.persistEveryNGames)
    : (process.env.PERSIST_EVERY_N_GAMES !== undefined ? Number(process.env.PERSIST_EVERY_N_GAMES) : 10);
  const persistEveryNGames = Number.isFinite(rawPersistN) && rawPersistN >= 0 ? Math.floor(rawPersistN) : 10;
  const getGameState = typeof options.getGameState === 'function' ? options.getGameState : null;

  let gamesCompleted = 0;
  let wsWindowDecisions = 0;
  let wsWindowInBytes = 0;
  let wsWindowOutBytes = 0;
  let wsWindowFrames = 0;
  let wsTotalDecisions = 0;
  let lastLocalCall = null;
  let timingSamples = 0;
  let botSumMs = 0;
  let arenaSumMs = 0;
  let diffSumMs = 0;
  let diffMinMs = Infinity;
  let diffMaxMs = -Infinity;
  let latestTimingSample = null;
  let lastTimingRunId = null;

  function observeArrival(headers) {
    if (!lastLocalCall || !headers) return;
    const budgetRaw = headers['x-arena-prev-budget-ms'];
    const surplusRaw = headers['x-arena-prev-surplus-ms'];
    if (budgetRaw === undefined || surplusRaw === undefined) return;
    const prevBudgetMs = Number(budgetRaw);
    const prevSurplusMs = Number(surplusRaw);
    if (!Number.isFinite(prevBudgetMs) || !Number.isFinite(prevSurplusMs)) return;

    const arenaUsedMs = prevBudgetMs - prevSurplusMs;
    const botMs = lastLocalCall.localElapsedMs;
    const diffMs = arenaUsedMs - botMs;

    timingSamples += 1;
    botSumMs += botMs;
    arenaSumMs += arenaUsedMs;
    diffSumMs += diffMs;
    if (diffMs < diffMinMs) diffMinMs = diffMs;
    if (diffMs > diffMaxMs) diffMaxMs = diffMs;
    latestTimingSample = {
      recvIso: lastLocalCall.recvIso,
      sentIso: lastLocalCall.sentIso,
      botMs,
      arenaUsedMs,
      diffMs,
    };
    const runIdHeader = headers['x-arena-run-id'];
    if (typeof runIdHeader === 'string' && runIdHeader.trim()) {
      lastTimingRunId = runIdHeader.trim();
    }
  }

  function trackResponse(res, recvEpochMs, recvPerfMs) {
    res.once('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const sentEpochMs = Date.now();
        const sentPerfMs = performance.now();
        lastLocalCall = {
          recvIso: new Date(recvEpochMs).toISOString(),
          sentIso: new Date(sentEpochMs).toISOString(),
          localElapsedMs: Math.max(0, sentPerfMs - recvPerfMs),
        };
      }
    });
  }

  function recordGameEnd(event, context) {
    gamesCompleted += 1;
    if (!dataDir || persistEveryNGames <= 0 || gamesCompleted % persistEveryNGames !== 0) {
      return null;
    }
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const safeGameId = String((event && event.gameId) || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
      const fileName = `game-${String(gamesCompleted).padStart(5, '0')}-${safeGameId}.json`;
      const filePath = path.join(dataDir, fileName);
      const tracked = getGameState && event && event.gameId ? getGameState(event.gameId) : null;
      const snapshot = {
        recordedAt: new Date().toISOString(),
        gameNumber: gamesCompleted,
        runId: (context && context.runId) || null,
        runFormat: (context && context.run && context.run.format) || null,
        runDivision: (context && context.run && context.run.division) || null,
        gameId: event && event.gameId ? event.gameId : null,
        seat: event && event.seat ? event.seat : null,
        finalScores: event && event.finalScores ? event.finalScores : null,
        winner: event && event.winner ? event.winner : null,
        forfeitedBy: event && event.forfeitedBy !== undefined ? event.forfeitedBy : null,
        handsPlayed: event && event.handsPlayed !== undefined ? event.handsPlayed : null,
        lastHand: event && event.lastHand !== undefined ? event.lastHand : null,
        reads: tracked ? { seats: tracked.seats } : null,
      };
      fs.writeFileSync(filePath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
      return filePath;
    } catch (err) {
      console.warn(
        `[Euchre Bot Server] Failed to persist game #${gamesCompleted} snapshot:`,
        err && err.message ? err.message : err
      );
      return null;
    }
  }

  function recordWsBandwidth(decisionCount, inBytes, outBytes) {
    if (!enabled || bytesLogEveryNDecisions <= 0 || decisionCount <= 0) return;
    wsWindowDecisions += decisionCount;
    wsWindowInBytes += inBytes;
    wsWindowOutBytes += outBytes;
    wsWindowFrames += 1;
    wsTotalDecisions += decisionCount;

    if (wsWindowDecisions >= bytesLogEveryNDecisions) {
      const totalBytes = wsWindowInBytes + wsWindowOutBytes;
      const inPerDec = wsWindowInBytes / wsWindowDecisions;
      const outPerDec = wsWindowOutBytes / wsWindowDecisions;
      const totalPerDec = totalBytes / wsWindowDecisions;
      logFn(
        `[Euchre Bot Server] WS bandwidth (last ${wsWindowDecisions} decisions across ${wsWindowFrames} frames, total=${wsTotalDecisions}): ` +
          `${totalPerDec.toFixed(1)} B/decision (in=${inPerDec.toFixed(1)} B/dec, out=${outPerDec.toFixed(1)} B/dec | ${totalBytes} B total)`
      );
      wsWindowDecisions = 0;
      wsWindowInBytes = 0;
      wsWindowOutBytes = 0;
      wsWindowFrames = 0;
    }
  }

  function reset() {
    lastLocalCall = null;
  }

  const timer = enabled
    ? setInterval(() => {
        if (timingSamples === 0 || !latestTimingSample) return;
        const botAvgMs = botSumMs / timingSamples;
        const arenaAvgMs = arenaSumMs / timingSamples;
        const diffAvgMs = diffSumMs / timingSamples;
        const fmtSigned = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}ms`;
        const runTag = lastTimingRunId ? ` run=${lastTimingRunId}` : '';
        const windowLabel =
          intervalMs >= 1000 && intervalMs % 1000 === 0
            ? `${intervalMs / 1000}s`
            : `${intervalMs}ms`;
        logFn(
          `[Euchre Bot Server] Timing compare (last ${windowLabel}${runTag}, n=${timingSamples}): ` +
            `recv=${latestTimingSample.recvIso} sent=${latestTimingSample.sentIso} ` +
            `bot=${latestTimingSample.botMs.toFixed(1)}ms (avg=${botAvgMs.toFixed(1)}ms) ` +
            `vs arena(budget-surplus)=${latestTimingSample.arenaUsedMs.toFixed(1)}ms (avg=${arenaAvgMs.toFixed(1)}ms) ` +
            `| diff=${fmtSigned(latestTimingSample.diffMs)} (avg=${fmtSigned(diffAvgMs)} min=${fmtSigned(diffMinMs)} max=${fmtSigned(diffMaxMs)})`
        );
        timingSamples = 0;
        botSumMs = 0;
        arenaSumMs = 0;
        diffSumMs = 0;
        diffMinMs = Infinity;
        diffMaxMs = -Infinity;
        latestTimingSample = null;
      }, intervalMs)
    : null;

  if (timer && typeof timer.unref === 'function') {
    timer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
  }

  return {
    observeArrival,
    trackResponse,
    recordGameEnd,
    recordWsBandwidth,
    reset,
    stop,
  };
}

module.exports = {
  createExampleMonitor,
};
