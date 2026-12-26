#!/usr/bin/env node
/*
 * MIT License
 *
 * NextSuit Bot Arena — Zero-Dependency Client Tunnel Bridge (Protocol v1.0)
 *
 * Connects any local Euchre bot (Windows desktop app, Python/PyTorch GPU server,
 * Rust/C++/Go binary, or Node.js baseline-bot listening on http://127.0.0.1:PORT)
 * outbound over HTTPS/WSS to the Bot Arena server (`wss://arena.nextsuit.org/ws/bot`).
 *
 * Zero npm dependencies. Works on Node.js 18, 20, 22, 24+ across Windows, macOS, and Linux.
 *
 * Usage:
 *   ARENA_BOT_ID=bot_xxx \
 *   ARENA_HMAC_SECRET=ba_sec_xxx \
 *   ARENA_WS_URL=wss://arena.nextsuit.org/ws/bot \
 *   node nextsuit-bridge.cjs --target http://127.0.0.1:3001
 */

'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const zlib = require('zlib');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFLATE_TRAILER = Buffer.from([0x00, 0x00, 0xff, 0xff]);
const MAX_FRAME_BYTES = 4 * 1024 * 1024; // 4 MB safety limit
const MAX_LOCAL_RESPONSE_BYTES = 4 * 1024 * 1024; // 4 MB cap on local HTTP bot responses + gzip bomb guard
const DEFAULT_MAX_IN_FLIGHT = 32; // Cap concurrent local HTTP forwards to prevent client DoS
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 30_000;
const HANDSHAKE_TIMEOUT_MS = 15_000;
const ALLOWED_JSON_ENCODINGS = new Set(['json', 'compact-json']);
const NON_RETRYABLE_CLOSE_CODES = new Set([1008, 4001, 4002, 4003]);

function clampTimeoutMs(raw, fallback = 5000) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.max(Math.floor(n), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

/**
 * Lightweight zero-dependency `.env` loader (never overwrites existing process.env vars).
 */
function loadDotEnv(dir = process.cwd()) {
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
  } catch {
    // Ignore unreadable .env
  }
}

function signArenaPayload(secret, body, timestampSec = Math.floor(Date.now() / 1000)) {
  const ts = String(timestampSec);
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(`${ts}.`);
  hmac.update(Buffer.isBuffer(body) ? body : Buffer.from(body || '', 'utf8'));
  return {
    timestamp: ts,
    signature: `sha256=${hmac.digest('hex')}`,
  };
}

// ============================================================================
// Zero-Dependency RFC 6455 WebSocket Client (Node 18+ built-in http/https)
// ============================================================================

function encodeClientFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '', 'utf8');
  const len = payload.byteLength;
  const maskKey = crypto.randomBytes(4);

  let headerLen = 2 + 4;
  if (len >= 126 && len <= 65535) headerLen += 2;
  else if (len > 65535) headerLen += 8;

  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x80 | (opcode & 0x0f); // FIN=1

  let offset = 1;
  if (len < 126) {
    frame[offset++] = 0x80 | len; // MASK=1
  } else if (len <= 65535) {
    frame[offset++] = 0x80 | 126;
    frame.writeUInt16BE(len, offset);
    offset += 2;
  } else {
    frame[offset++] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), offset);
    offset += 8;
  }

  maskKey.copy(frame, offset);
  offset += 4;

  for (let i = 0; i < len; i++) {
    frame[offset + i] = payload[i] ^ maskKey[i & 3];
  }
  return frame;
}

class MinimalWebSocketClient extends EventEmitter {
  constructor(urlStr, headers = {}) {
    super();
    this.urlStr = urlStr;
    this.headers = headers;
    this.socket = null;
    this.closed = false;
    this.buffer = Buffer.alloc(0);
    this.fragOpcode = null;
    this.fragCompressed = false;
    this.fragChunks = [];
    this.fragTotalLen = 0;
    this.deflateEnabled = false;
    this.serverNoContextTakeover = false;
    this._inflater = null;
    this._inflateQueue = [];
    this._inflating = false;

    this._connect();
  }

  _destroyInflater() {
    this._inflateQueue = [];
    this._inflating = false;
    if (this._inflater) {
      try {
        this._inflater.removeAllListeners();
        this._inflater.destroy();
      } catch {}
      this._inflater = null;
    }
  }

  _enqueueMessage(payload, isBinary, compressed) {
    if (!compressed && !this._inflating && this._inflateQueue.length === 0) {
      this.emit('message', payload, isBinary);
      return;
    }
    this._inflateQueue.push({ payload, isBinary, compressed });
    if (!this._inflating) {
      this._drainInflateQueue();
    }
  }

  _drainInflateQueue() {
    if (this.closed || this._inflating) return;
    while (this._inflateQueue.length > 0 && !this.closed) {
      const next = this._inflateQueue.shift();
      if (!next.compressed) {
        this.emit('message', next.payload, next.isBinary);
        continue;
      }
      this._inflating = true;
      this._inflateMessage(next.payload, next.isBinary);
      return;
    }
  }

  _inflateMessage(payload, isBinary) {
    let inflater = this._inflater;
    if (!inflater || this.serverNoContextTakeover) {
      inflater = zlib.createInflateRaw({ windowBits: 15 });
      if (!this.serverNoContextTakeover) {
        this._inflater = inflater;
      }
    }

    const chunks = [];
    let totalLen = 0;
    let settled = false;

    const cleanup = () => {
      inflater.off('data', onData);
      inflater.off('error', onError);
      if (this.serverNoContextTakeover) {
        try {
          inflater.destroy();
        } catch {}
      }
    };

    const onData = (chunk) => {
      if (settled || this.closed) return;
      totalLen += chunk.byteLength;
      if (totalLen > MAX_FRAME_BYTES) {
        settled = true;
        cleanup();
        this._destroyInflater();
        this.close(1009, 'Message too large');
        return;
      }
      chunks.push(chunk);
    };

    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      this._destroyInflater();
      this.close(1007, 'Invalid compressed frame');
    };

    inflater.on('data', onData);
    inflater.on('error', onError);

    inflater.write(payload);
    inflater.write(DEFLATE_TRAILER);
    inflater.flush(zlib.constants.Z_SYNC_FLUSH, () => {
      if (settled || this.closed) return;
      settled = true;
      cleanup();
      const out = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalLen);
      this._inflating = false;
      this.emit('message', out, isBinary);
      this._drainInflateQueue();
    });
  }

  _connect() {
    const parsed = new URL(this.urlStr);
    const isSecure = parsed.protocol === 'wss:' || parsed.protocol === 'https:';
    const transport = isSecure ? https : http;
    const wsKey = crypto.randomBytes(16).toString('base64');
    const expectedAccept = crypto
      .createHash('sha1')
      .update(wsKey + WS_GUID)
      .digest('base64');

    const req = transport.request({
      protocol: isSecure ? 'https:' : 'http:',
      hostname: parsed.hostname,
      port: parsed.port || (isSecure ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
        'Sec-WebSocket-Extensions': 'permessage-deflate; client_no_context_takeover',
        ...this.headers,
      },
    });

    this._req = req;

    req.setTimeout(HANDSHAKE_TIMEOUT_MS, () => {
      req.destroy(new Error(`WebSocket upgrade handshake timed out after ${HANDSHAKE_TIMEOUT_MS}ms`));
    });

    req.on('response', (res) => {
      req.setTimeout(0);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const bodyText = Buffer.concat(chunks).toString('utf8');
        let detail = bodyText.trim();
        try {
          const parsedBody = JSON.parse(bodyText);
          if (parsedBody && parsedBody.error) detail = String(parsedBody.error);
        } catch {
          // keep raw body text
        }
        const err = new Error(
          `WebSocket upgrade rejected (HTTP ${res.statusCode})${detail ? `: ${detail}` : ''}`
        );
        err.statusCode = res.statusCode;
        this.closed = true;
        this.emit('error', err);
      });
    });

    req.on('upgrade', (res, socket, head) => {
      req.setTimeout(0);
      socket.setTimeout(0);
      const accept = String(res.headers['sec-websocket-accept'] || '');
      if (accept !== expectedAccept) {
        socket.destroy();
        this.closed = true;
        this.emit('error', new Error('Invalid Sec-WebSocket-Accept header from server.'));
        return;
      }

      this.socket = socket;
      socket.setNoDelay(true);

      const extHeader = String(res.headers['sec-websocket-extensions'] || '');
      const extParts = extHeader.split(',').map((s) => s.trim()).filter(Boolean);
      const deflateOffer = extParts.find((p) => p.split(';')[0].trim().toLowerCase() === 'permessage-deflate');
      if (deflateOffer) {
        this.deflateEnabled = true;
        const params = deflateOffer
          .split(';')
          .slice(1)
          .map((p) => p.trim().toLowerCase());
        this.serverNoContextTakeover = params.some((p) => p === 'server_no_context_takeover');
      }

      socket.on('data', (chunk) => this._onData(chunk));
      socket.on('close', () => {
        this._destroyInflater();
        if (!this.closed) {
          this.closed = true;
          this.emit('close', 1006, 'Connection dropped');
        }
      });
      socket.on('error', (err) => {
        this._destroyInflater();
        if (!this.closed) {
          this.emit('error', err);
        }
      });

      this.emit('open');

      if (head && head.byteLength > 0) {
        this._onData(head);
      }
    });

    req.on('error', (err) => {
      if (!this.closed) {
        this.closed = true;
        this.emit('error', err);
      }
    });

    req.end();
  }

  _onData(chunk) {
    if (this.closed) return;
    this.buffer = this.buffer.byteLength === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.byteLength >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv1 = (b0 & 0x40) !== 0;
      const rsv23 = (b0 & 0x30) !== 0;
      const opcode = b0 & 0x0f;
      if (rsv23 || (rsv1 && (!this.deflateEnabled || opcode === 0x0 || opcode >= 0x8))) {
        this.close(1002, 'Protocol error');
        return;
      }
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.byteLength < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.byteLength < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_FRAME_BYTES)) {
          this.close(1009, 'Frame too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        this.close(1009, 'Frame too large');
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalFrameLen = offset + maskLen + payloadLen;
      if (this.buffer.byteLength < totalFrameLen) return;

      let payload;
      if (masked) {
        const maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = this.buffer[offset + i] ^ maskKey[i & 3];
        }
      } else {
        payload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen));
      }

      this.buffer = this.buffer.subarray(totalFrameLen);

      // Control frames (may arrive interleaved between fragmented data frames)
      if (opcode === 0x9) {
        // Ping -> reply immediately with Pong carrying identical payload
        this._writeRaw(encodeClientFrame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) {
        // Pong
        continue;
      }
      if (opcode === 0x8) {
        // Close frame
        let code = 1005;
        let reason = '';
        if (payload.byteLength >= 2) {
          code = payload.readUInt16BE(0);
          reason = payload.subarray(2).toString('utf8');
        }
        if (!this.closed) {
          this.closed = true;
          try {
            const closePayload = Buffer.alloc(2);
            closePayload.writeUInt16BE(code >= 1000 && code < 5000 ? code : 1000, 0);
            this._writeRaw(encodeClientFrame(0x8, closePayload));
            this.socket.end();
          } catch {}
          this.emit('close', code, reason);
        }
        return;
      }

      // Data frames (Text 0x1, Binary 0x2, Continuation 0x0)
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          this._enqueueMessage(payload, opcode === 0x2, rsv1);
        } else {
          this.fragOpcode = opcode;
          this.fragCompressed = rsv1;
          this.fragChunks = [payload];
          this.fragTotalLen = payload.byteLength;
        }
      } else if (opcode === 0x0 && this.fragOpcode !== null) {
        this.fragTotalLen += payload.byteLength;
        if (this.fragTotalLen > MAX_FRAME_BYTES) {
          this.close(1009, 'Message too large');
          return;
        }
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks, this.fragTotalLen);
          const isBin = this.fragOpcode === 0x2;
          const comp = this.fragCompressed;
          this.fragOpcode = null;
          this.fragCompressed = false;
          this.fragChunks = [];
          this.fragTotalLen = 0;
          this._enqueueMessage(full, isBin, comp);
        }
      }
    }
  }

  _writeRaw(buf) {
    if (this.socket && !this.socket.destroyed) {
      this.socket.write(buf);
    }
  }

  sendText(text) {
    if (this.closed || !this.socket || this.socket.destroyed) return;
    this._writeRaw(encodeClientFrame(0x1, Buffer.from(text, 'utf8')));
  }

  sendBinary(buf) {
    if (this.closed || !this.socket || this.socket.destroyed) return;
    this._writeRaw(encodeClientFrame(0x2, buf));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    this._destroyInflater();
    if (this.socket && !this.socket.destroyed) {
      try {
        const reasonBuf = Buffer.from(String(reason || ''), 'utf8');
        const payload = Buffer.allocUnsafe(2 + reasonBuf.byteLength);
        payload.writeUInt16BE(code, 0);
        reasonBuf.copy(payload, 2);
        this.socket.write(encodeClientFrame(0x8, payload));
        this.socket.end();
      } catch {
        try {
          this.socket.destroy();
        } catch {}
      }
    } else if (this._req) {
      try {
        this._req.destroy();
      } catch {}
    }
    this.emit('close', code, reason);
  }
}

// ============================================================================
// Local HTTP Forwarder (bridges WSS tunnel frames to any http://127.0.0.1:PORT bot)
// ============================================================================

function createLocalHttpForwarder(targetBaseUrl, hmacSecret) {
  const normalizedBase = String(targetBaseUrl || '').trim().replace(/\/+$/, '');
  const parsedBase = new URL(normalizedBase);
  const isHttps = parsedBase.protocol === 'https:';
  const transport = isHttps ? https : http;
  const agent = isHttps
    ? new https.Agent({ keepAlive: true, maxSockets: 32 })
    : new http.Agent({ keepAlive: true, maxSockets: 32 });

  function requestLocal({ method, routePath, headers, body, timeoutMs }) {
    const basePath = parsedBase.pathname.replace(/\/+$/, '');
    const fullPath = `${basePath}${routePath}`;
    const finalHeaders = { ...headers };

    if (body && body.byteLength > 0) {
      finalHeaders['Content-Length'] = String(body.byteLength);
    }

    if (hmacSecret) {
      const sig = signArenaPayload(hmacSecret, body || '');
      finalHeaders['X-Arena-Timestamp'] = sig.timestamp;
      finalHeaders['X-Arena-Signature'] = sig.signature;
    }

    return new Promise((resolve, reject) => {
      const req = transport.request(
        {
          protocol: parsedBase.protocol,
          hostname: parsedBase.hostname,
          port: parsedBase.port || (isHttps ? 443 : 80),
          path: fullPath,
          method,
          headers: finalHeaders,
          agent,
        },
        (res) => {
          const chunks = [];
          let totalBytes = 0;
          let exceeded = false;
          res.on('data', (c) => {
            if (exceeded) return;
            totalBytes += c.byteLength;
            if (totalBytes > MAX_LOCAL_RESPONSE_BYTES) {
              exceeded = true;
              req.destroy();
              reject(new Error(`Local bot response exceeded ${MAX_LOCAL_RESPONSE_BYTES} byte safety limit.`));
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => {
            if (exceeded) return;
            let buf = Buffer.concat(chunks);
            const enc = String(res.headers['content-encoding'] || '').toLowerCase();
            try {
              if (enc === 'gzip') buf = zlib.gunzipSync(buf, { maxOutputLength: MAX_LOCAL_RESPONSE_BYTES });
              else if (enc === 'deflate') buf = zlib.inflateSync(buf, { maxOutputLength: MAX_LOCAL_RESPONSE_BYTES });
            } catch (e) {
              return reject(new Error(`Failed to decompress local bot response: ${e.message}`));
            }
            resolve({
              statusCode: res.statusCode || 500,
              headers: res.headers,
              body: buf,
            });
          });
        }
      );

      if (timeoutMs > 0) {
        req.setTimeout(timeoutMs, () => {
          req.destroy(new Error(`Local bot ${method} ${routePath} timed out after ${timeoutMs}ms`));
        });
      }

      req.on('error', reject);
      if (body && body.byteLength > 0) {
        req.write(body);
      }
      req.end();
    });
  }

  const LOCAL_DECIDE_GRACE_MS = 300;

  function buildPrevTimingHeaders(prevTiming) {
    if (!prevTiming || typeof prevTiming !== 'object') return {};
    const out = {};
    if (typeof prevTiming.surplusMs === 'number' && Number.isFinite(prevTiming.surplusMs)) {
      out['X-Arena-Prev-Surplus-Ms'] = String(Math.round(prevTiming.surplusMs));
    }
    if (typeof prevTiming.budgetMs === 'number' && Number.isFinite(prevTiming.budgetMs)) {
      out['X-Arena-Prev-Budget-Ms'] = String(Math.round(prevTiming.budgetMs));
    }
    if (prevTiming.timedOut === true) {
      out['X-Arena-Prev-Timed-Out'] = '1';
    }
    return out;
  }

  return {
    async handleJson(msg) {
      const { op, encoding, payload } = msg;
      const timeoutMs = clampTimeoutMs(msg.timeoutMs, 5000);
      const prevTimingHeaders = buildPrevTimingHeaders(msg.prevTiming);
      const runIdHeader =
        typeof msg.runId === 'string' && msg.runId.trim()
          ? { 'X-Arena-Run-Id': msg.runId.trim() }
          : {};
      if (op === 'health') {
        const res = await requestLocal({
          method: 'GET',
          routePath: '/v1/health',
          headers: { Accept: 'application/json' },
          timeoutMs,
        });
        return {
          statusCode: res.statusCode,
          payload: safeParseJson(res.body),
        };
      }

      if (op === 'tournament_start') {
        const body = Buffer.from(JSON.stringify(payload || {}), 'utf8');
        const res = await requestLocal({
          method: 'POST',
          routePath: '/v1/tournament-start',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...runIdHeader },
          body,
          timeoutMs,
        });
        return {
          statusCode: res.statusCode,
          payload: safeParseJson(res.body),
        };
      }

      if (op === 'game_end') {
        const body = Buffer.from(JSON.stringify(payload || {}), 'utf8');
        const res = await requestLocal({
          method: 'POST',
          routePath: '/v1/game-end',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...runIdHeader },
          body,
          timeoutMs,
        });
        return {
          statusCode: res.statusCode,
          payload: safeParseJson(res.body),
        };
      }

      if (op === 'decide') {
        const body = Buffer.from(JSON.stringify(payload || {}), 'utf8');
        const res = await requestLocal({
          method: 'POST',
          routePath: '/v1/decide',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Arena-Timeout-Ms': String(timeoutMs),
            ...runIdHeader,
            ...prevTimingHeaders,
          },
          body,
          timeoutMs: timeoutMs + LOCAL_DECIDE_GRACE_MS,
        });
        return {
          statusCode: res.statusCode,
          payload: safeParseJson(res.body),
        };
      }

      if (op === 'decide_batch') {
        const body = Buffer.from(JSON.stringify(payload || {}), 'utf8');
        const headers = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Arena-Timeout-Ms': String(timeoutMs),
          ...runIdHeader,
          ...prevTimingHeaders,
        };
        if (typeof encoding === 'string' && ALLOWED_JSON_ENCODINGS.has(encoding)) {
          headers['X-Arena-Encoding'] = encoding;
        }
        const res = await requestLocal({
          method: 'POST',
          routePath: '/v1/decide-batch',
          headers,
          body,
          timeoutMs: timeoutMs + LOCAL_DECIDE_GRACE_MS,
        });
        return {
          statusCode: res.statusCode,
          payload: safeParseJson(res.body),
        };
      }

      return { statusCode: 400, payload: { error: `Unsupported op: ${String(op)}` } };
    },

    async handleBinaryBatch(ebBytes, rawTimeoutMs, prevTiming) {
      const timeoutMs = clampTimeoutMs(rawTimeoutMs, 8000);
      const prevTimingHeaders = buildPrevTimingHeaders(prevTiming);
      const res = await requestLocal({
        method: 'POST',
        routePath: '/v1/decide-batch',
        headers: {
          'Content-Type': 'application/octet-stream',
          Accept: 'application/octet-stream',
          'X-Arena-Encoding': 'binary',
          'X-Arena-Timeout-Ms': String(timeoutMs),
          ...prevTimingHeaders,
        },
        body: ebBytes,
        timeoutMs: timeoutMs + LOCAL_DECIDE_GRACE_MS,
      });
      return {
        statusCode: res.statusCode,
        body: res.body,
      };
    },

    destroy() {
      agent.destroy();
    },
  };
}

function safeParseJson(buf) {
  if (!buf || buf.byteLength === 0) return {};
  const text = buf.toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    return { error: text.slice(0, 300) };
  }
}

// ============================================================================
// Bridge Controller (auto-reconnect + clean shutdown + programmatic API)
// ============================================================================

/**
 * Starts a persistent Client Tunnel bridge connecting a local HTTP bot to Bot Arena `/ws/bot`.
 *
 * @param {object} options
 * @param {string} options.wsUrl - Arena WSS URL (e.g. "wss://arena.nextsuit.org/ws/bot")
 * @param {string} options.botId - Registered bot ID (e.g. "bot_abc123")
 * @param {string} options.hmacSecret - Bot's ARENA_HMAC_SECRET
 * @param {string} options.targetUrl - Local HTTP bot base URL (e.g. "http://127.0.0.1:3001")
 * @param {boolean} [options.quiet] - Suppress console logs
 * @param {function} [options.onConnected] - Callback invoked whenever WS tunnel opens
 * @param {function} [options.onDisconnected] - Callback invoked whenever WS tunnel closes
 */
function startBridge(options) {
  const wsUrl = String(options.wsUrl || '').trim();
  const botId = String(options.botId || '').trim();
  const hmacSecret = String(options.hmacSecret || '').trim();
  const targetUrl = String(options.targetUrl || '').trim();
  const quiet = Boolean(options.quiet);

  if (!wsUrl) throw new Error('Missing ARENA_WS_URL (--ws)');
  if (!botId) throw new Error('Missing ARENA_BOT_ID (--bot-id)');
  if (!hmacSecret) throw new Error('Missing ARENA_HMAC_SECRET (--secret)');
  if (!targetUrl) throw new Error('Missing BOT_TARGET_URL (--target)');

  const log = (...args) => {
    if (!quiet) console.log('[NextSuit Bridge]', ...args);
  };
  const warn = (...args) => {
    if (!quiet) console.warn('[NextSuit Bridge]', ...args);
  };
  const rawBytesLogN =
    options.bytesLogEveryNDecisions !== undefined ? Number(options.bytesLogEveryNDecisions) : 100;
  const bytesLogEveryNDecisions =
    Number.isFinite(rawBytesLogN) && rawBytesLogN >= 0 ? Math.floor(rawBytesLogN) : 100;
  const metricsLogFn =
    typeof options.logger === 'function' ? options.logger : (!quiet ? (line) => console.log(line) : null);

  let wsWindowDecisions = 0;
  let wsWindowInBytes = 0;
  let wsWindowOutBytes = 0;
  let wsWindowFrames = 0;
  let wsTotalDecisions = 0;

  const onWsDecisionBytes =
    typeof options.onWsDecisionBytes === 'function' ? options.onWsDecisionBytes : null;

  function recordWsDecisionBytes(decisionCount, inBytes, outBytes) {
    if (decisionCount <= 0) return;
    if (onWsDecisionBytes) {
      onWsDecisionBytes(decisionCount, inBytes, outBytes);
      return;
    }
    if (bytesLogEveryNDecisions <= 0 || !metricsLogFn) return;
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
      metricsLogFn(
        `[NextSuit Bridge] WS bandwidth (last ${wsWindowDecisions} decisions across ${wsWindowFrames} frames, total=${wsTotalDecisions}): ` +
          `${totalPerDec.toFixed(1)} B/decision (in=${inPerDec.toFixed(1)} B/dec, out=${outPerDec.toFixed(1)} B/dec | ${totalBytes} B total)`
      );
      wsWindowDecisions = 0;
      wsWindowInBytes = 0;
      wsWindowOutBytes = 0;
      wsWindowFrames = 0;
    }
  }

  const allowInsecureWs =
    options.allowInsecureWs !== undefined
      ? Boolean(options.allowInsecureWs)
      : String(process.env.ALLOW_INSECURE_WS || '').toLowerCase() === 'true';
  const maxInFlight = Math.max(1, Number(options.maxInFlight) || DEFAULT_MAX_IN_FLIGHT);

  let parsedWs;
  try {
    parsedWs = new URL(wsUrl);
  } catch {
    throw new Error(`Invalid ARENA_WS_URL: "${wsUrl}"`);
  }
  const isSecureProtocol = parsedWs.protocol === 'wss:' || parsedWs.protocol === 'https:';
  const isInsecureProtocol = parsedWs.protocol === 'ws:' || parsedWs.protocol === 'http:';
  if (!isSecureProtocol && !isInsecureProtocol) {
    throw new Error(`Unsupported ARENA_WS_URL protocol "${parsedWs.protocol}". Use wss://.`);
  }
  const isLocalHost =
    parsedWs.hostname === 'localhost' ||
    parsedWs.hostname === '127.0.0.1' ||
    parsedWs.hostname === '::1' ||
    parsedWs.hostname === '[::1]';
  if (isInsecureProtocol && !isLocalHost) {
    if (!allowInsecureWs) {
      throw new Error(
        `Refusing unencrypted ${parsedWs.protocol}// connection to remote host "${parsedWs.hostname}". Use wss:// (or set ALLOW_INSECURE_WS=true to override).`
      );
    }
    warn(
      `WARNING: Connecting over unencrypted ${parsedWs.protocol}// to remote host "${parsedWs.hostname}" (ALLOW_INSECURE_WS=true).`
    );
  }

  const forwarder = createLocalHttpForwarder(targetUrl, hmacSecret);
  let ws = null;
  let stopped = false;
  let reconnectTimer = null;
  let backoffMs = 1000;
  let requestsHandled = 0;
  let inFlight = 0;
  let gameEndInFlight = 0;
  const maxGameEndInFlight = 32;

  let initialOpenResolve = null;
  let initialOpenReject = null;
  const ready = new Promise((resolve, reject) => {
    initialOpenResolve = resolve;
    initialOpenReject = reject;
  });

  function scheduleReconnect(reason) {
    if (stopped) return;
    const delay = backoffMs;
    backoffMs = Math.min(15_000, backoffMs * 2);
    warn(`${reason} — reconnecting in ${(delay / 1000).toFixed(1)}s...`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectOnce();
    }, delay);
  }

  function connectOnce() {
    if (stopped) return;
    const nonce = crypto.randomBytes(16).toString('hex');
    const sig = signArenaPayload(hmacSecret, `WS_CONNECT:${botId}:${nonce}`);
    const client = new MinimalWebSocketClient(wsUrl, {
      'X-Arena-Bot-Id': botId,
      'X-Arena-Timestamp': sig.timestamp,
      'X-Arena-Nonce': nonce,
      'X-Arena-Signature': sig.signature,
      'X-Arena-Bridge-Version': '3',
    });
    ws = client;

    client.on('open', () => {
      backoffMs = 1000;
      log(
        `Connected to ${wsUrl} as ${botId} -> forwarding to ${targetUrl}` +
          ` (deflate: ${client.deflateEnabled ? 'on' : 'off'})`
      );
      if (initialOpenResolve) {
        const r = initialOpenResolve;
        initialOpenResolve = null;
        initialOpenReject = null;
        r();
      }
      if (typeof options.onConnected === 'function') {
        options.onConnected();
      }
    });

    client.on('message', async (data, isBinary) => {
      if (isBinary) {
        if (data.byteLength < 6) return;
        const corrId = data.readUInt32BE(0);
        const timeoutMs = data.readUInt16BE(4);
        // Auto-detect v2 11-byte header (EB magic 'EB' at offset 11) vs legacy v1 6-byte header
        let prevTiming = null;
        let ebBytes;
        const isV2 =
          data.byteLength >= 13 &&
          data[11] === 0x45 &&
          data[12] === 0x42 &&
          !(data[6] === 0x45 && data[7] === 0x42);
        if (isV2) {
          const flags = data.readUInt8(6);
          if ((flags & 0x01) !== 0) {
            prevTiming = {
              surplusMs: data.readInt16BE(7),
              budgetMs: data.readUInt16BE(9),
              timedOut: (flags & 0x02) !== 0,
            };
          }
          ebBytes = data.subarray(11);
        } else {
          ebBytes = data.subarray(6);
        }
        if (inFlight >= maxInFlight) {
          const errBuf = Buffer.from('Bridge concurrency limit exceeded', 'utf8');
          const reply = Buffer.allocUnsafe(6 + errBuf.byteLength);
          reply.writeUInt32BE(corrId, 0);
          reply.writeUInt16BE(503, 4);
          errBuf.copy(reply, 6);
          client.sendBinary(reply);
          return;
        }
        inFlight++;
        try {
          const res = await forwarder.handleBinaryBatch(ebBytes, timeoutMs, prevTiming);
          requestsHandled++;
          const reply = Buffer.allocUnsafe(6 + res.body.byteLength);
          reply.writeUInt32BE(corrId, 0);
          reply.writeUInt16BE(res.statusCode, 4);
          res.body.copy(reply, 6);
          client.sendBinary(reply);
          if (
            res.statusCode >= 200 &&
            res.statusCode < 300 &&
            ebBytes.byteLength >= 8 &&
            ebBytes[0] === 0x45 &&
            ebBytes[1] === 0x42
          ) {
            const batchDecisionCount = ebBytes.readUInt16BE(6);
            recordWsDecisionBytes(batchDecisionCount, data.byteLength, reply.byteLength);
          }
        } catch (err) {
          const errBuf = Buffer.from(err && err.message ? err.message : 'Local bot error', 'utf8');
          const reply = Buffer.allocUnsafe(6 + errBuf.byteLength);
          reply.writeUInt32BE(corrId, 0);
          reply.writeUInt16BE(502, 4);
          errBuf.copy(reply, 6);
          client.sendBinary(reply);
        } finally {
          inFlight--;
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (!msg || typeof msg.corrId !== 'number') return;

      const isGameEnd = msg.op === 'game_end';
      if (isGameEnd) {
        if (gameEndInFlight >= maxGameEndInFlight) {
          client.sendText(
            JSON.stringify({
              corrId: msg.corrId,
              ok: false,
              statusCode: 503,
              error: 'Bridge game_end concurrency limit exceeded',
            })
          );
          return;
        }
        gameEndInFlight++;
      } else {
        if (inFlight >= maxInFlight) {
          client.sendText(
            JSON.stringify({
              corrId: msg.corrId,
              ok: false,
              statusCode: 503,
              error: 'Bridge concurrency limit exceeded',
            })
          );
          return;
        }
        inFlight++;
      }

      try {
        const res = await forwarder.handleJson(msg);
        requestsHandled++;
        const replyText = JSON.stringify({
          corrId: msg.corrId,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          statusCode: res.statusCode,
          payload: res.payload,
        });
        client.sendText(replyText);
        if (res.statusCode >= 200 && res.statusCode < 300) {
          let decisionCount = 0;
          if (msg.op === 'decide') {
            decisionCount = 1;
          } else if (msg.op === 'decide_batch' && msg.payload && typeof msg.payload === 'object') {
            if (Array.isArray(msg.payload.d)) decisionCount = msg.payload.d.length;
            else if (Array.isArray(msg.payload.decisions)) decisionCount = msg.payload.decisions.length;
          }
          if (decisionCount > 0) {
            recordWsDecisionBytes(decisionCount, data.byteLength, Buffer.byteLength(replyText, 'utf8'));
          }
        }
      } catch (err) {
        client.sendText(
          JSON.stringify({
            corrId: msg.corrId,
            ok: false,
            statusCode: 502,
            error: err && err.message ? err.message : 'Local bot unreachable',
          })
        );
      } finally {
        if (isGameEnd) {
          gameEndInFlight--;
        } else {
          inFlight--;
        }
      }
    });

    client.on('error', (err) => {
      const code = err && err.statusCode;
      if (code === 401 || code === 403) {
        warn(`Authentication/policy failure (${err.message}). Stopping bridge.`);
        stopped = true;
        if (initialOpenReject) {
          const rej = initialOpenReject;
          initialOpenResolve = null;
          initialOpenReject = null;
          rej(err);
        }
        return;
      }
      if (!stopped && client.closed) {
        scheduleReconnect(err.message || 'WebSocket error');
      }
    });

    client.on('close', (code, reason) => {
      if (typeof options.onDisconnected === 'function') {
        options.onDisconnected(code, reason);
      }
      if (stopped) return;
      if (NON_RETRYABLE_CLOSE_CODES.has(code)) {
        warn(`Disconnected permanently (code ${code}: ${reason || 'policy'}). Stopping bridge.`);
        stopped = true;
        return;
      }
      scheduleReconnect(`Disconnected (code ${code}${reason ? `: ${reason}` : ''})`);
    });
  }

  connectOnce();

  return {
    ready,
    getStats() {
      return { requestsHandled, connected: Boolean(ws && !ws.closed) };
    },
    stop() {
      stopped = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (ws) {
        ws.close(1000, 'Bridge stopped');
      }
      forwarder.destroy();
    },
  };
}

// ============================================================================
// CLI Entrypoint
// ============================================================================

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--quiet' || arg === '-q') out.quiet = true;
    else if (arg === '--ws' && argv[i + 1]) out.wsUrl = argv[++i];
    else if (arg === '--bot-id' && argv[i + 1]) out.botId = argv[++i];
    else if (arg === '--secret' && argv[i + 1]) out.hmacSecret = argv[++i];
    else if (arg === '--target' && argv[i + 1]) out.targetUrl = argv[++i];
  }
  return out;
}

function printUsage() {
  console.log(`NextSuit Bot Arena — Local Client Tunnel Bridge (Zero Dependencies)

Usage:
  node nextsuit-bridge.cjs --ws <wss://...> --bot-id <bot_id> --secret <hmac_secret> --target <http://127.0.0.1:3001>

Environment variables (or .env in current directory):
  ARENA_WS_URL       WebSocket tunnel endpoint (default: wss://arena.nextsuit.org/ws/bot)
  ARENA_BOT_ID       Registered Client Tunnel bot ID
  ARENA_HMAC_SECRET  Bot HMAC secret issued at registration
  BOT_TARGET_URL     Local bot HTTP URL (default: http://127.0.0.1:3001)
`);
}

if (require.main === module) {
  loadDotEnv();
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    process.exit(0);
  }

  const wsUrl = args.wsUrl || process.env.ARENA_WS_URL || 'wss://arena.nextsuit.org/ws/bot';
  const botId = args.botId || process.env.ARENA_BOT_ID || '';
  const hmacSecret = args.hmacSecret || process.env.ARENA_HMAC_SECRET || '';
  const targetUrl = args.targetUrl || process.env.BOT_TARGET_URL || 'http://127.0.0.1:3001';

  if (!args.quiet) {
    console.warn(
      '[NextSuit Bridge] DEPRECATED: src/baseline-bot in euchre-game-notation is frozen. Please use https://github.com/NextSuit-Labs/nextsuit-arena (bot-arena/baseline-bot) for updates.'
    );
  }

  if (args.hmacSecret && !args.quiet) {
    console.warn(
      '[NextSuit Bridge] WARNING: Passing --secret via CLI flags exposes it in process listings & shell history. Prefer storing ARENA_HMAC_SECRET in a local .env file instead.'
    );
  }

  if (!botId || !hmacSecret) {
    console.error('[NextSuit Bridge] ERROR: ARENA_BOT_ID and ARENA_HMAC_SECRET are required.\n');
    printUsage();
    process.exit(1);
  }

  const bridge = startBridge({
    wsUrl,
    botId,
    hmacSecret,
    targetUrl,
    quiet: Boolean(args.quiet),
  });

  bridge.ready.catch((err) => {
    console.error('[NextSuit Bridge] Failed to connect:', err.message);
    process.exit(1);
  });

  const shutdown = () => {
    bridge.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  MinimalWebSocketClient,
  createLocalHttpForwarder,
  startBridge,
  signArenaPayload,
  loadDotEnv,
};
