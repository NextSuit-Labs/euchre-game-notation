/*
 * MIT License
 *
 * Zero-dependency helper for programmatic bot self-pause/resume against
 * NextSuit Bot Arena (`POST /api/bot-arena/bots/:id/self-pause`).
 */

'use strict';

const crypto = require('crypto');
const http = require('http');
const https = require('https');

const DEFAULT_ARENA_API_URL = 'https://arena.nextsuit.org';

/**
 * Signs a raw request body using Bot Arena's HMAC-SHA256 format:
 *   sha256=HMAC_SHA256(secret, `${timestamp}.${rawBody}`)
 */
function signArenaPayload(secret, rawBody, timestampSec = Math.floor(Date.now() / 1000)) {
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(`${String(timestampSec)}.`);
  hmac.update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody || '', 'utf8'));
  return {
    timestamp: String(timestampSec),
    signature: `sha256=${hmac.digest('hex')}`,
  };
}

/**
 * Programmatically pauses or resumes this bot in NextSuit Arena.
 *
 * @param {object} options
 * @param {string} [options.apiBaseUrl] - Arena API base URL (default: process.env.ARENA_API_URL || https://arena.nextsuit.org)
 * @param {string} options.botId - Registered bot ID (e.g. process.env.ARENA_BOT_ID)
 * @param {string} options.hmacSecret - Bot HMAC secret (e.g. process.env.ARENA_HMAC_SECRET)
 * @param {boolean} options.paused - true to pause, false to resume
 * @param {string} [options.reason] - Optional human-readable reason (max 120 chars)
 * @param {boolean} [options.force] - Override 409 Conflict during an active official run
 * @param {number} [options.timeoutMs] - HTTP timeout in ms (default: 5000)
 * @returns {Promise<{ ok: boolean, statusCode: number, body: any }>}
 */
function setSelfPaused(options) {
  const {
    apiBaseUrl = process.env.ARENA_API_URL || DEFAULT_ARENA_API_URL,
    botId,
    hmacSecret,
    paused,
    reason,
    force = false,
    timeoutMs = 5000,
  } = options || {};

  if (!botId || !hmacSecret) {
    return Promise.reject(new Error('setSelfPaused requires both botId and hmacSecret.'));
  }
  if (typeof paused !== 'boolean') {
    return Promise.reject(new Error('setSelfPaused requires a boolean "paused" option.'));
  }

  const base = String(apiBaseUrl).replace(/\/+$/, '');
  const url = new URL(`${base}/api/bot-arena/bots/${encodeURIComponent(botId)}/self-pause`);
  const payload = {
    paused,
    ...(typeof reason === 'string' && reason.trim() ? { reason: reason.trim().slice(0, 120) } : {}),
    ...(force ? { force: true } : {}),
  };
  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const { timestamp, signature } = signArenaPayload(hmacSecret, rawBody);

  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(rawBody.byteLength),
          'X-Arena-Timestamp': timestamp,
          'X-Arena-Signature': signature,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body = text;
          try {
            body = text ? JSON.parse(text) : {};
          } catch (_) {
            // Keep raw text on non-JSON responses
          }
          const statusCode = res.statusCode || 0;
          resolve({ ok: statusCode >= 200 && statusCode < 300, statusCode, body });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`self-pause request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.write(rawBody);
    req.end();
  });
}

/**
 * Retrieves recent violations (and DQ streak metadata) for this bot from NextSuit Arena.
 *
 * @param {object} options
 * @param {string} [options.apiBaseUrl] - Arena API base URL (default: process.env.ARENA_API_URL || https://arena.nextsuit.org)
 * @param {string} options.botId - Registered bot ID (e.g. process.env.ARENA_BOT_ID)
 * @param {string} options.hmacSecret - Bot HMAC secret (e.g. process.env.ARENA_HMAC_SECRET)
 * @param {string} [options.runId] - Optional run ID filter
 * @param {number} [options.limit] - Optional limit (1-250, default 50)
 * @param {string} [options.since] - Optional ISO timestamp filter
 * @param {number} [options.timeoutMs] - HTTP timeout in ms (default: 5000)
 * @returns {Promise<{ ok: boolean, statusCode: number, body: any }>}
 */
function getSelfViolations(options) {
  const {
    apiBaseUrl = process.env.ARENA_API_URL || DEFAULT_ARENA_API_URL,
    botId,
    hmacSecret,
    runId,
    limit,
    since,
    timeoutMs = 5000,
  } = options || {};

  if (!botId || !hmacSecret) {
    return Promise.reject(new Error('getSelfViolations requires both botId and hmacSecret.'));
  }

  const base = String(apiBaseUrl).replace(/\/+$/, '');
  const url = new URL(`${base}/api/bot-arena/bots/${encodeURIComponent(botId)}/self-violations`);
  const payload = {
    ...(typeof runId === 'string' && runId.trim() ? { runId: runId.trim() } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(typeof since === 'string' && since.trim() ? { since: since.trim() } : {}),
  };
  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const { timestamp, signature } = signArenaPayload(hmacSecret, rawBody);

  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(rawBody.byteLength),
          'X-Arena-Timestamp': timestamp,
          'X-Arena-Signature': signature,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body = text;
          try {
            body = text ? JSON.parse(text) : {};
          } catch (_) {
            // Keep raw text on non-JSON responses
          }
          const statusCode = res.statusCode || 0;
          resolve({ ok: statusCode >= 200 && statusCode < 300, statusCode, body });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`self-violations request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.write(rawBody);
    req.end();
  });
}

module.exports = {
  DEFAULT_ARENA_API_URL,
  signArenaPayload,
  setSelfPaused,
  getSelfViolations,
};
