/*
 * MIT License
 *
 * Self-contained, zero-dependency Node.js Bot Server for the
 * Euchre Bot Arena (Protocol v1.1).
 *
 * Endpoints:
 *   GET  /                    - Human-readable status page (safe, no secrets)
 *   GET  /v1/health           - Protocol v1.1 health & capabilities declaration
 *   POST /v1/tournament-start - Optional HMAC-signed tournament budget handshake
 *   POST /v1/decide           - Single decision (Standard JSON, optional gzip)
 *   POST /v1/decide-batch     - Batch decisions (Binary EB/ER, Compact JSON, or Standard JSON + gzip)
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');

const { PROTOCOL_VERSION } = require('./lib/rules');
const {
  decodeBatchBinary,
  decodeCompactBatchRequest,
  encodeBatchResponseBinary,
  encodeCompactBatchResponse,
  isBinaryBatchRequest,
} = require('./lib/codec');
const { chooseAction, defaultReadTracker } = require('./lib/strategy');
const { createExampleMonitor } = require('./lib/monitor');
const { setSelfPaused, signArenaPayload } = require('./lib/arenaControl');

const MAX_REQUEST_BYTES = 2 * 1024 * 1024; // 2 MB wire cap
const MAX_DECOMPRESSED_BYTES = 4 * 1024 * 1024; // 4 MB gzip-bomb cap
const MAX_BATCH_SIZE = 256;

/**
 * Lightweight zero-dependency `.env` loader.
 * Never overwrites environment variables already injected by the host / Docker / shell.
 */
function loadDotEnv(dir = __dirname) {
  const envPath = path.join(dir, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch (_) {
    // Ignore unreadable .env files
  }
}

/**
 * Verifies Bot Arena HMAC-SHA256 headers (`X-Arena-Timestamp` & `X-Arena-Signature`)
 * over `${timestamp}.${rawWireBody}` using constant-time comparison.
 */
function verifyArenaSignature(secret, rawBody, timestampHeader, signatureHeader, maxSkewSec = 300) {
  if (!secret || !timestampHeader || !signatureHeader) return false;
  const tsNum = Number(timestampHeader);
  if (!Number.isFinite(tsNum)) return false;

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > maxSkewSec) return false;

  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(`${String(timestampHeader)}.`);
  hmac.update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody || '', 'utf8'));
  const expected = `sha256=${hmac.digest('hex')}`;

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signatureHeader), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readRawBody(req, maxBytes = MAX_REQUEST_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.byteLength;
      if (total > maxBytes) {
        aborted = true;
        const err = new Error(`Request body exceeded ${maxBytes} byte limit.`);
        err.statusCode = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks));
    });

    req.on('error', (err) => {
      if (!aborted) {
        aborted = true;
        reject(err);
      }
    });
  });
}

function decompressIfNeeded(rawBody, contentEncoding) {
  const enc = String(contentEncoding || '').trim().toLowerCase();
  if (!enc || enc === 'identity') return rawBody;
  if (enc === 'gzip') {
    return zlib.gunzipSync(rawBody, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  }
  if (enc === 'deflate') {
    return zlib.inflateSync(rawBody, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  }
  const err = new Error(`Unsupported Content-Encoding: ${enc}`);
  err.statusCode = 415;
  throw err;
}

function sendBuffer(req, res, statusCode, contentType, bodyBuf) {
  const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
  };

  let outBuf = bodyBuf;
  if (acceptEnc.includes('gzip') && bodyBuf.byteLength > 256) {
    outBuf = zlib.gzipSync(bodyBuf);
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
  }

  headers['Content-Length'] = outBuf.byteLength;
  res.writeHead(statusCode, headers);
  res.end(outBuf);
}

function sendJson(req, res, statusCode, payload) {
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  sendBuffer(req, res, statusCode, 'application/json; charset=utf-8', buf);
}

function normalizeRoutePath(rawUrl, basePath) {
  let pathname = '/';
  try {
    pathname = new URL(rawUrl || '/', 'http://localhost').pathname;
  } catch (_) {
    pathname = String(rawUrl || '/').split('?')[0];
  }

  // Strip configured BASE_PATH (e.g. "/euchre-bot" behind a reverse proxy)
  if (basePath) {
    const cleanBase = `/${String(basePath).replace(/^\/+|\/+$/g, '')}`;
    if (pathname === cleanBase) {
      pathname = '/';
    } else if (pathname.startsWith(`${cleanBase}/`)) {
      pathname = pathname.slice(cleanBase.length);
    }
  }

  // Normalize trailing slash (keep "/" intact)
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }

  // Resilient suffix matching for /v1/* even if mounted under a prefix without BASE_PATH
  for (const route of ['/v1/health', '/v1/decide', '/v1/decide-batch', '/v1/tournament-start', '/v1/game-end']) {
    if (pathname === route || pathname.endsWith(route)) {
      return route;
    }
  }

  return pathname;
}

/**
 * Creates a configured Bot Arena HTTP server instance.
 * Exported so you can import it in tests, wrap it with a custom strategy, or run standalone.
 *
 * @param {object} [options]
 * @param {string} [options.hmacSecret] - Shared HMAC secret from Bot Arena registration
 * @param {boolean} [options.allowUnauthenticated] - Dev-only toggle to skip HMAC checks
 * @param {boolean} [options.enforceTournamentBudget] - Enforce /v1/tournament-start decision budget
 * @param {string} [options.basePath] - Optional sub-path prefix (e.g. "/euchre-bot")
 * @param {object} [options.bot] - Bot identity metadata ({ name, version, author, language })
 * @param {function} [options.decideFn] - Pluggable decision function `(request, context) => BotAction | Promise<BotAction>`
 * @param {function} [options.decideBatchFn] - Optional batch decision function `(requests, context) => BotAction[] | Promise<BotAction[]>`
 */
function createBotServer(options = {}) {
  const hmacSecret = options.hmacSecret !== undefined
    ? options.hmacSecret
    : (process.env.ARENA_HMAC_SECRET || '');
  const allowUnauthenticated = options.allowUnauthenticated !== undefined
    ? Boolean(options.allowUnauthenticated)
    : String(process.env.ALLOW_UNAUTHENTICATED || '').toLowerCase() === 'true';
  const enforceTournamentBudget = options.enforceTournamentBudget !== undefined
    ? Boolean(options.enforceTournamentBudget)
    : String(process.env.ENFORCE_TOURNAMENT_BUDGET || '').toLowerCase() === 'true';
  const basePath = options.basePath !== undefined
    ? options.basePath
    : (process.env.BASE_PATH || '');
  const decideFn = typeof options.decideFn === 'function' ? options.decideFn : chooseAction;
  const decideBatchFn = typeof options.decideBatchFn === 'function' ? options.decideBatchFn : null;
  const onGameEnd = typeof options.onGameEnd === 'function'
    ? options.onGameEnd
    : (event) => defaultReadTracker.observeGameEnd(event);
  const protocolVersion = options.protocolVersion || PROTOCOL_VERSION;

  // Optional example monitor (see `lib/monitor.js`):
  //   - Logs a 5s timing comparison during matches (`sent - recv` vs `budget - surplus`).
  //   - Persists every 10th `/v1/game-end` callback to `data/` as a JSON snapshot.
  // Safe to remove or replace with your own telemetry / training pipeline.
  const monitor = createExampleMonitor({
    enabled: !options.quiet || typeof options.logger === 'function',
    intervalMs: options.gapLogIntervalMs,
    bytesLogEveryNDecisions: options.bytesLogEveryNDecisions,
    logger: options.logger,
    dataDir: options.dataDir,
    persistEveryNGames: options.persistEveryNGames,
    getGameState: (gameId) => defaultReadTracker.getGameState(gameId),
  });

  function resolveRunForRequest(req) {
    const rawRunId = req && req.headers ? req.headers['x-arena-run-id'] : undefined;
    const headerRunId = typeof rawRunId === 'string' && rawRunId.trim() ? rawRunId.trim() : undefined;
    if (headerRunId) {
      return { runId: headerRunId, run: activeRuns.get(headerRunId) || null };
    }
    const fallback = latestRunId ? activeRuns.get(latestRunId) || null : null;
    return { runId: fallback ? fallback.runId : undefined, run: fallback };
  }

  function parsePrevTimingHeaders(headers) {
    if (!headers) return null;
    const surplusRaw = headers['x-arena-prev-surplus-ms'];
    const budgetRaw = headers['x-arena-prev-budget-ms'];
    if (surplusRaw === undefined && budgetRaw === undefined) {
      return null;
    }
    const surplusMs = Number(surplusRaw);
    const budgetMs = Number(budgetRaw);
    if (!Number.isFinite(surplusMs) || !Number.isFinite(budgetMs)) {
      return null;
    }
    return {
      surplusMs,
      budgetMs,
      timedOut: String(headers['x-arena-prev-timed-out'] || '') === '1',
    };
  }

  function buildDecideContext(req) {
    const raw = Number(req.headers['x-arena-timeout-ms']);
    const { runId, run } = resolveRunForRequest(req);
    return {
      arenaTimeoutMs: Number.isFinite(raw) && raw > 0 ? raw : undefined,
      runId,
      prevTiming: parsePrevTimingHeaders(req.headers),
      run: run
        ? {
          runId: run.runId,
          runName: run.runName,
          format: run.format,
          division: run.division,
          rules: run.rules,
          totalGamesForBot: run.totalGamesForBot,
          expectedMaxDecisions: run.expectedMaxDecisions,
          decisionsServed: run.decisionsServed,
          expiresAt: run.expiresAt,
        }
        : null,
    };
  }

  async function runHandler(fn) {
    try {
      return await fn();
    } catch (err) {
      const wrapped = err instanceof Error ? err : new Error(String(err));
      if (!Number.isInteger(wrapped.statusCode)) {
        wrapped.statusCode = 500;
      }
      throw wrapped;
    }
  }

  async function invokeDecide(decisionReq, context) {
    return runHandler(() => decideFn(decisionReq, context));
  }

  async function invokeDecideBatch(requests, context) {
    if (decideBatchFn) {
      const actions = await runHandler(() => decideBatchFn(requests, context));
      if (!Array.isArray(actions) || actions.length !== requests.length) {
        const err = new Error(
          `decideBatchFn must return an array of length ${requests.length} (got ${Array.isArray(actions) ? actions.length : typeof actions}).`
        );
        err.statusCode = 500;
        throw err;
      }
      return actions;
    }

    const actions = new Array(requests.length);
    for (let i = 0; i < requests.length; i++) {
      actions[i] = await invokeDecide(requests[i], context);
    }
    return actions;
  }

  const botMeta = {
    name: (options.bot && options.bot.name) || process.env.BOT_NAME || 'Example Heuristic Bot',
    version: (options.bot && options.bot.version) || process.env.BOT_VERSION || '1.0.0',
    author: (options.bot && options.bot.author) || process.env.BOT_AUTHOR || 'NextSuit Community',
    language: (options.bot && options.bot.language) || 'JavaScript (Node.js)',
  };

  const capabilities = {
    batch: true,
    maxBatchSize: MAX_BATCH_SIZE,
    encodings: ['binary', 'compact-json', 'json'],
    compression: ['gzip', 'none'],
    omitLegalActions: true,
    ...(protocolVersion === '1.1'
      ? {
        lastHandSummary: options.lastHandSummary !== undefined ? Boolean(options.lastHandSummary) : true,
        gameEndCallback: options.gameEndCallback !== undefined ? Boolean(options.gameEndCallback) : true,
      }
      : {}),
  };

  // Tracks active tournament sessions from POST /v1/tournament-start keyed by runId
  // so concurrent runs (e.g., different divisions) maintain independent budgets & rules metadata.
  const MAX_TRACKED_RUNS = 32;
  const activeRuns = new Map();
  let latestRunId = null;
  let totalDecisionsServed = 0;

  function checkTournamentBudget(decisionCount, run) {
    if (!enforceTournamentBudget) return null;
    if (!run) {
      return { status: 403, error: 'No active tournament session. Send POST /v1/tournament-start first.' };
    }
    if (run.expiresAtMs && Date.now() > run.expiresAtMs) {
      return { status: 403, error: `Tournament session "${run.runId}" has expired.` };
    }
    if (run.expectedMaxDecisions > 0 && run.decisionsServed + decisionCount > run.expectedMaxDecisions) {
      return {
        status: 429,
        error: `Tournament decision budget exceeded (${run.decisionsServed}/${run.expectedMaxDecisions}).`,
      };
    }
    return null;
  }

  function recordDecisions(decisionCount, run) {
    totalDecisionsServed += decisionCount;
    if (run) {
      run.decisionsServed += decisionCount;
    }
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const route = normalizeRoutePath(req.url, basePath);

    try {
      // Root info endpoint (safe for browser checks)
      if (method === 'GET' && route === '/') {
        return sendJson(req, res, 200, {
          status: 'ok',
          service: 'Euchre Bot Arena Example Server',
          protocolVersion,
          bot: botMeta,
          authConfigured: Boolean(hmacSecret),
          enforceTournamentBudget,
          totalDecisionsServed,
          endpoints: [
            'GET /v1/health',
            'POST /v1/tournament-start',
            'POST /v1/decide',
            'POST /v1/decide-batch',
            'POST /v1/game-end',
          ],
        });
      }

      // Protocol v1.0 / v1.1 Health & Capability Negotiation
      if (method === 'GET' && route === '/v1/health') {
        return sendJson(req, res, 200, {
          status: 'ok',
          protocolVersion,
          bot: botMeta,
          capabilities,
        });
      }

      // All POST /v1/* endpoints require raw wire body + HMAC authentication
      if (
        method === 'POST' &&
        (route === '/v1/decide' ||
          route === '/v1/decide-batch' ||
          route === '/v1/tournament-start' ||
          route === '/v1/game-end')
      ) {
        const isDecideRoute = route === '/v1/decide' || route === '/v1/decide-batch';
        const requestRecvEpochMs = isDecideRoute ? Date.now() : 0;
        const requestRecvPerfMs = isDecideRoute ? performance.now() : 0;
        const rawBody = await readRawBody(req);

        if (!allowUnauthenticated) {
          if (!hmacSecret) {
            return sendJson(req, res, 401, {
              error: 'ARENA_HMAC_SECRET is not configured on this bot server.',
            });
          }
          const validSig = verifyArenaSignature(
            hmacSecret,
            rawBody,
            req.headers['x-arena-timestamp'],
            req.headers['x-arena-signature']
          );
          if (!validSig) {
            return sendJson(req, res, 401, {
              error: 'Invalid or expired X-Arena-Signature.',
            });
          }
        }

        const decodedBody = decompressIfNeeded(rawBody, req.headers['content-encoding']);

        if (isDecideRoute) {
          monitor.observeArrival(req.headers);
          monitor.trackResponse(res, requestRecvEpochMs, requestRecvPerfMs);
        }

        // 1. Optional pre-flight tournament budget & rules metadata handshake
        if (route === '/v1/tournament-start') {
          monitor.reset();
          const payload = JSON.parse(decodedBody.toString('utf8'));
          const expiresAtMs = payload.expiresAt ? Date.parse(payload.expiresAt) : 0;
          const runId = String(payload.runId || req.headers['x-arena-run-id'] || `run_${Date.now()}`);
          const runSession = {
            runId,
            runName: String(payload.runName || ''),
            format: String(payload.format || ''),
            division: typeof payload.division === 'string' && payload.division.trim() ? payload.division.trim() : null,
            rules: payload.rules && typeof payload.rules === 'object' ? { ...payload.rules } : null,
            totalGamesForBot: Number(payload.totalGamesForBot) || 0,
            expectedMaxDecisions: Number(payload.expectedMaxDecisions) || 0,
            expiresAt: payload.expiresAt || null,
            expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : 0,
            seedCommitment: String(payload.seedCommitment || ''),
            decisionsServed: 0,
            startedAt: new Date().toISOString(),
          };
          activeRuns.set(runId, runSession);
          latestRunId = runId;
          while (activeRuns.size > MAX_TRACKED_RUNS) {
            const oldestKey = activeRuns.keys().next().value;
            if (oldestKey === undefined) break;
            activeRuns.delete(oldestKey);
          }
          return sendJson(req, res, 200, {
            accepted: true,
            runId: runSession.runId,
            division: runSession.division,
            expectedMaxDecisions: runSession.expectedMaxDecisions,
            expiresAt: runSession.expiresAt,
          });
        }

        // 1b. Optional Protocol v1.1 game-end callback (delivers final hand summary)
        if (route === '/v1/game-end') {
          const context = buildDecideContext(req);
          const eventPayload = JSON.parse(decodedBody.toString('utf8'));
          await runHandler(() => onGameEnd(eventPayload, context));
          monitor.recordGameEnd(eventPayload, context);
          return sendJson(req, res, 200, { ok: true });
        }

        // 2. Single decision endpoint (Standard JSON)
        if (route === '/v1/decide') {
          const { run } = resolveRunForRequest(req);
          const budgetErr = checkTournamentBudget(1, run);
          if (budgetErr) {
            return sendJson(req, res, budgetErr.status, { error: budgetErr.error });
          }

          const context = buildDecideContext(req);
          const t0 = performance.now();
          const decisionReq = JSON.parse(decodedBody.toString('utf8'));
          const action = await invokeDecide(decisionReq, context);
          const thinkTimeMs = Number((performance.now() - t0).toFixed(3));
          recordDecisions(1, run);

          return sendJson(req, res, 200, {
            requestId: decisionReq.requestId,
            action,
            metadata: { thinkTimeMs },
          });
        }

        // 3. Batch decision endpoint (Binary EB/ER, Compact JSON, or Standard JSON)
        if (route === '/v1/decide-batch') {
          const { run } = resolveRunForRequest(req);
          const context = buildDecideContext(req);
          const encodingHeader = String(req.headers['x-arena-encoding'] || '').trim().toLowerCase();
          const contentType = String(req.headers['content-type'] || '').toLowerCase();

          // Tier 3: Ultra-Compact Binary ("EB" -> "ER")
          if (
            encodingHeader === 'binary' ||
            contentType.includes('application/octet-stream') ||
            isBinaryBatchRequest(decodedBody)
          ) {
            const { requests } = decodeBatchBinary(decodedBody);
            const budgetErr = checkTournamentBudget(requests.length, run);
            if (budgetErr) {
              return sendJson(req, res, budgetErr.status, { error: budgetErr.error });
            }

            const actions = await invokeDecideBatch(requests, context);
            const entries = requests.map((decisionReq, idx) => ({
              reqIndex: decisionReq.reqIndex,
              action: actions[idx],
            }));
            recordDecisions(requests.length, run);

            const responseBuf = encodeBatchResponseBinary(entries);
            return sendBuffer(req, res, 200, 'application/octet-stream', responseBuf);
          }

          const jsonPayload = JSON.parse(decodedBody.toString('utf8'));

          // Tier 2: Compact JSON
          if (encodingHeader === 'compact-json' || (Array.isArray(jsonPayload.d) && typeof jsonPayload.bid === 'string')) {
            const { batchId, requests } = decodeCompactBatchRequest(jsonPayload);
            const budgetErr = checkTournamentBudget(requests.length, run);
            if (budgetErr) {
              return sendJson(req, res, budgetErr.status, { error: budgetErr.error });
            }

            const actions = await invokeDecideBatch(requests, context);
            const responses = requests.map((decisionReq, idx) => ({
              requestId: decisionReq.requestId,
              action: actions[idx],
            }));
            recordDecisions(requests.length, run);

            return sendJson(req, res, 200, encodeCompactBatchResponse(batchId, responses));
          }

          // Tier 1: Standard JSON batch
          if (!Array.isArray(jsonPayload.decisions)) {
            return sendJson(req, res, 400, { error: 'Batch request missing "decisions" array.' });
          }

          const budgetErr = checkTournamentBudget(jsonPayload.decisions.length, run);
          if (budgetErr) {
            return sendJson(req, res, budgetErr.status, { error: budgetErr.error });
          }

          const rules = jsonPayload.rules;
          const fullReqs = jsonPayload.decisions.map((item) => ({
            protocolVersion: jsonPayload.protocolVersion || PROTOCOL_VERSION,
            rules,
            ...item,
          }));

          let responses;
          if (decideBatchFn) {
            const t0 = performance.now();
            const actions = await invokeDecideBatch(fullReqs, context);
            const avgThinkTimeMs = fullReqs.length > 0
              ? Number(((performance.now() - t0) / fullReqs.length).toFixed(3))
              : 0;
            responses = fullReqs.map((item, idx) => ({
              requestId: item.requestId,
              action: actions[idx],
              metadata: { thinkTimeMs: avgThinkTimeMs },
            }));
          } else {
            responses = [];
            for (const item of fullReqs) {
              const t0 = performance.now();
              const action = await invokeDecide(item, context);
              responses.push({
                requestId: item.requestId,
                action,
                metadata: { thinkTimeMs: Number((performance.now() - t0).toFixed(3)) },
              });
            }
          }
          recordDecisions(responses.length, run);

          return sendJson(req, res, 200, {
            batchId: jsonPayload.batchId || '',
            responses,
          });
        }
      }

      return sendJson(req, res, 404, { error: `Route not found: ${method} ${route}` });
    } catch (err) {
      const status = err && Number.isInteger(err.statusCode) ? err.statusCode : 400;
      return sendJson(req, res, status, {
        error: err && err.message ? err.message : 'Bad Request',
      });
    }
  });

  // Keep-Alive tuning so pooled tournament HTTP clients stay fast & healthy
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  server.monitor = monitor;

  server.on('close', () => {
    monitor.stop();
  });

  return server;
}

function startServer(options = {}) {
  loadDotEnv();
  const tunnel = options.tunnel !== undefined
    ? Boolean(options.tunnel)
    : (process.argv.includes('--tunnel') || String(process.env.ARENA_TUNNEL || '').toLowerCase() === 'true');
  const quiet = Boolean(options.quiet);

  let botId = '';
  let hmacSecret = '';
  let wsUrl = '';
  if (tunnel) {
    botId = String(options.botId !== undefined ? options.botId : (process.env.ARENA_BOT_ID || '')).trim();
    hmacSecret = String(options.hmacSecret !== undefined ? options.hmacSecret : (process.env.ARENA_HMAC_SECRET || '')).trim();
    wsUrl = String(options.wsUrl || process.env.ARENA_WS_URL || 'wss://arena.nextsuit.org/ws/bot').trim();
    if (!botId || !hmacSecret) {
      throw new Error(
        'Tunnel mode requires ARENA_BOT_ID and ARENA_HMAC_SECRET (store them in a local .env file or environment variables).'
      );
    }
  }

  let port;
  let host;
  if (tunnel) {
    host = options.host || '127.0.0.1';
    if (options.port !== undefined) {
      port = Number(options.port);
    } else if (process.env.PORT !== undefined && String(process.env.PORT).trim() !== '') {
      port = Number(process.env.PORT);
    } else {
      port = 0; // Ephemeral local port to avoid conflicts
    }
  } else {
    port = Number(options.port || process.env.PORT) || 3001;
    host = options.host || process.env.HOST || '0.0.0.0';
  }

  const server = createBotServer(options);

  let resolveBridgeReady = null;
  let rejectBridgeReady = null;
  if (tunnel) {
    server.bridgeReady = new Promise((resolve, reject) => {
      resolveBridgeReady = resolve;
      rejectBridgeReady = reject;
    });
  }

  const onListening = () => {
    const addr = server.address();
    const bindDesc = typeof addr === 'string' ? addr : `${addr.address}:${addr.port}`;
    const hasSecret = Boolean(options.hmacSecret !== undefined ? options.hmacSecret : process.env.ARENA_HMAC_SECRET);
    if (!quiet) {
      console.log(`[Euchre Bot Server] Listening on ${bindDesc} (Protocol v${PROTOCOL_VERSION})`);
      if (!hasSecret && String(process.env.ALLOW_UNAUTHENTICATED || '').toLowerCase() !== 'true') {
        console.warn('[Euchre Bot Server] WARNING: ARENA_HMAC_SECRET is not set. POST /v1/* requests will return HTTP 401 until configured.');
      }
    }

    if (tunnel) {
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      const { startBridge } = require('./nextsuit-bridge.cjs');
      const bridge = startBridge({
        wsUrl,
        botId,
        hmacSecret,
        targetUrl: `http://127.0.0.1:${actualPort}`,
        quiet,
        onWsDecisionBytes: (decisionCount, inBytes, outBytes) =>
          server.monitor.recordWsBandwidth(decisionCount, inBytes, outBytes),
      });
      server.bridge = bridge;
      bridge.ready.then(
        () => resolveBridgeReady && resolveBridgeReady(),
        (err) => rejectBridgeReady && rejectBridgeReady(err)
      );
    }
  };

  server.listen(port, host, onListening);

  return server;
}

if (require.main === module) {
  console.warn(
    '[Euchre Bot Server] DEPRECATED: src/baseline-bot in euchre-game-notation is frozen. Please use https://github.com/NextSuit-Labs/nextsuit-arena (bot-arena/baseline-bot) for updates.'
  );
  let server;
  try {
    server = startServer();
  } catch (err) {
    console.error(`[Euchre Bot Server] ERROR: ${err && err.message ? err.message : err}`);
    process.exit(1);
  }

  if (server.bridgeReady) {
    server.bridgeReady.catch((err) => {
      console.error(`[Euchre Bot Server] Tunnel connection failed: ${err && err.message ? err.message : err}`);
      if (server.bridge) server.bridge.stop();
      server.close(() => process.exit(1));
    });
  }

  const shutdown = async () => {
    const autoPause = String(process.env.AUTO_PAUSE_ON_SHUTDOWN || '').toLowerCase() === 'true';
    const botId = process.env.ARENA_BOT_ID;
    const hmacSecret = process.env.ARENA_HMAC_SECRET;
    if (autoPause && botId && hmacSecret) {
      try {
        const res = await setSelfPaused({
          botId,
          hmacSecret,
          paused: true,
          reason: 'Process shutting down',
          timeoutMs: 3000,
        });
        console.log(`[Euchre Bot Server] Self-pause on shutdown: HTTP ${res.statusCode}`);
      } catch (err) {
        console.warn(`[Euchre Bot Server] Self-pause on shutdown failed: ${err && err.message ? err.message : err}`);
      }
    }
    if (server.bridge) server.bridge.stop();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createBotServer,
  startServer,
  verifyArenaSignature,
  signArenaPayload,
  setSelfPaused,
  loadDotEnv,
};
