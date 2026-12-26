/*
 * MIT License
 *
 * Zero-dependency self-test for the Example Euchre Bot Server.
 * Run with: `node test/self-test.js` or `npm test`
 */

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const { createBotServer, startServer } = require('../server');
const { startBridge } = require('../nextsuit-bridge.cjs');
const { DECK_24, SUITS, cardToId, seatToIndex, suitToIndex } = require('../lib/rules');
const { decodeCompactBatchRequest } = require('../lib/codec');
const { defaultReadTracker, chooseAction } = require('../lib/strategy');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeServerWsFrame(opcode, payloadBuf, rsv1 = false) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '', 'utf8');
  const len = payload.byteLength;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) headerLen += 2;
  else if (len > 65535) headerLen += 8;

  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x80 | (rsv1 ? 0x40 : 0x00) | (opcode & 0x0f);
  let offset = 1;
  if (len < 126) {
    frame[offset++] = len;
  } else if (len <= 65535) {
    frame[offset++] = 126;
    frame.writeUInt16BE(len, offset);
    offset += 2;
  } else {
    frame[offset++] = 127;
    frame.writeBigUInt64BE(BigInt(len), offset);
    offset += 8;
  }
  payload.copy(frame, offset);
  return frame;
}

function createMockArenaWsServer(expectedSecret, expectedBotId) {
  const sockets = new Set();
  const messageWaiters = [];
  let activeSocket = null;

  const wsServer = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });

  wsServer.on('upgrade', (req, socket) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname !== '/ws/bot') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const botId = String(req.headers['x-arena-bot-id'] || '');
    const ts = String(req.headers['x-arena-timestamp'] || '');
    const nonce = String(req.headers['x-arena-nonce'] || '');
    const sig = String(req.headers['x-arena-signature'] || '');

    const tsNum = Number(ts);
    const nowSec = Math.floor(Date.now() / 1000);
    const expectedHmac = crypto
      .createHmac('sha256', expectedSecret)
      .update(`${ts}.WS_CONNECT:${botId}:${nonce}`)
      .digest('hex');
    const expectedSig = `sha256=${expectedHmac}`;

    const a = Buffer.from(expectedSig, 'utf8');
    const b = Buffer.from(sig, 'utf8');
    const valid =
      botId === expectedBotId &&
      /^[0-9a-f]{32}$/i.test(nonce) &&
      Number.isFinite(tsNum) &&
      Math.abs(nowSec - tsNum) <= 60 &&
      a.length === b.length &&
      crypto.timingSafeEqual(a, b);

    if (!valid) {
      socket.write(
        'HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{"error":"Invalid WS signature"}'
      );
      socket.destroy();
      return;
    }

    const wsKey = String(req.headers['sec-websocket-key'] || '');
    const accept = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    sockets.add(socket);
    activeSocket = socket;
    let buf = Buffer.alloc(0);

    socket.on('data', (chunk) => {
      buf = buf.byteLength === 0 ? Buffer.from(chunk) : Buffer.concat([buf, chunk]);
      while (buf.byteLength >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.byteLength < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.byteLength < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        const total = offset + (masked ? 4 : 0) + len;
        if (buf.byteLength < total) return;

        let payload;
        if (masked) {
          const mask = buf.subarray(offset, offset + 4);
          offset += 4;
          payload = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i++) payload[i] = buf[offset + i] ^ mask[i & 3];
        } else {
          payload = Buffer.from(buf.subarray(offset, offset + len));
        }
        buf = buf.subarray(total);

        if (opcode === 0x8) {
          socket.end();
          return;
        }
        if (opcode === 0x9) {
          socket.write(encodeServerWsFrame(0xa, payload));
          continue;
        }
        if (opcode === 0x1 || opcode === 0x2) {
          const waiter = messageWaiters.shift();
          if (waiter) waiter({ payload, isBinary: opcode === 0x2 });
        }
      }
    });

    socket.on('close', () => {
      sockets.delete(socket);
      if (activeSocket === socket) activeSocket = null;
    });
  });

  return {
    server: wsServer,
    sendAndWait(opcode, payloadBuf) {
      return new Promise((resolve, reject) => {
        if (!activeSocket || activeSocket.destroyed) {
          return reject(new Error('No active tunnel WebSocket connection'));
        }
        messageWaiters.push(resolve);
        activeSocket.write(encodeServerWsFrame(opcode, payloadBuf));
      });
    },
    closeAll() {
      for (const s of sockets) {
        try { s.destroy(); } catch { }
      }
      return new Promise((resolve) => wsServer.close(resolve));
    },
  };
}

const TEST_SECRET = 'test-hmac-secret-12345';

function sign(secret, bodyBuf, ts = Math.floor(Date.now() / 1000)) {
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(`${ts}.`);
  hmac.update(bodyBuf);
  return {
    'X-Arena-Timestamp': String(ts),
    'X-Arena-Signature': `sha256=${hmac.digest('hex')}`,
  };
}

function request(port, method, path, headers, bodyBuf) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...headers,
          ...(bodyBuf ? { 'Content-Length': bodyBuf.byteLength } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let buf = Buffer.concat(chunks);
          if (String(res.headers['content-encoding'] || '').toLowerCase() === 'gzip') {
            buf = zlib.gunzipSync(buf);
          }
          resolve({ status: res.statusCode, headers: res.headers, body: buf });
        });
      }
    );
    req.on('error', reject);
    if (bodyBuf && bodyBuf.byteLength > 0) req.write(bodyBuf);
    req.end();
  });
}

function buildSampleBinaryBatch() {
  // Minimal valid 2-decision "EB" binary batch:
  // Decision 0: BID_ROUND_2, Stick the Dealer (seat === dealer === 'N', upcard '9s' -> cannot pass, cannot call 's')
  // Decision 1: PLAY_CARD, Left Bower ('Jc' when trump='s', leadSuit='s' -> MUST follow with 'Jc')
  const parts = [];
  const hdr = Buffer.alloc(8);
  hdr[0] = 0x45; // 'E'
  hdr[1] = 0x42; // 'B'
  hdr[2] = 0x01; // wire version 1
  hdr[3] = 0x01; // stickTheDealer = true
  hdr[4] = 10;   // targetScore = 10
  hdr[5] = 0;    // fixedHands = 0
  hdr.writeUInt16BE(2, 6); // count = 2
  parts.push(hdr);

  // Decision 0: BID_ROUND_2
  const d0 = Buffer.from([
    0x00, 0x00, // reqIndex = 0
    0x12, 0x34, 0x56, 0x78, // gameId = g_12345678
    0x02,       // handNumber = 2
    0xff,       // ownDiscard = none
    (1 << 6) | (0 << 4) | (0 << 2) | (0 << 1) | 0, // dt=1(BID_R2), seat=N(0), dealer=N(0), ga=0, hasTrump=0
    4, 3,       // scores NS=4, EW=3
    cardToId('9s'), // upcard = 9s
    (0 << 6) | (4 << 3) | 4, // trump=0, maker=none(4), sittingOut=none(4)
    0x03, 0xe8, // timeBudgetMs = 1000
    5, cardToId('Jh'), cardToId('Jd'), cardToId('Ah'), cardToId('Kh'), cardToId('9c'), // hand (5 cards)
    0,          // bidHistory len
    0,          // completedTricks len
    (1 << 6) | (4 << 3) | 0, // currentTrick: leader=E, leadSuit=none(4), plays=0
  ]);
  parts.push(d0);

  // Decision 1: PLAY_CARD (Left Bower Jc must follow trump lead 's')
  const d1 = Buffer.from([
    0x00, 0x01, // reqIndex = 1
    0x12, 0x34, 0x56, 0x78, // gameId = g_12345678
    0x03,       // handNumber = 3
    0xff,       // ownDiscard = none
    (3 << 6) | (seatToIndex('S') << 4) | (seatToIndex('N') << 2) | (0 << 1) | 1, // dt=3, seat=S, dealer=N, ga=0, hasTrump=1
    5, 5,       // scores
    cardToId('9s'),
    (suitToIndex('s') << 6) | (seatToIndex('E') << 3) | 4, // trump=s(0), maker=E(1), sittingOut=none(4)
    0x03, 0xe8, // timeBudgetMs = 1000
    3, cardToId('Jc'), cardToId('Ah'), cardToId('Ad'), // Jc is Left Bower of spades!
    0,          // bidHistory len
    0,          // completedTricks len
    (seatToIndex('E') << 6) | (suitToIndex('s') << 3) | 1, // leader=E, leadSuit=s, 1 play
    (seatToIndex('E') << 6) | cardToId('As'),
  ]);
  parts.push(d1);

  return Buffer.concat(parts);
}

async function run() {
  const server = createBotServer({
    hmacSecret: TEST_SECRET,
    basePath: '/euchre-bot',
    bot: { name: 'SelfTest Bot', version: '1.0.0', author: 'Test' },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // 1. GET /v1/health (both root and BASE_PATH sub-path)
    for (const p of ['/v1/health', '/euchre-bot/v1/health']) {
      const res = await request(port, 'GET', p, { Accept: 'application/json' });
      assert.strictEqual(res.status, 200);
      const json = JSON.parse(res.body.toString('utf8'));
      assert.strictEqual(json.status, 'ok');
      assert.strictEqual(json.protocolVersion, '1.1');
      assert.strictEqual(json.capabilities.batch, true);
      assert.strictEqual(json.capabilities.lastHandSummary, true);
      assert.strictEqual(json.capabilities.gameEndCallback, true);
      assert.ok(json.capabilities.encodings.includes('binary'));
      assert.ok(json.capabilities.encodings.includes('compact-json'));
    }

    // 2. HMAC rejection on bad signature
    const sampleReq = {
      protocolVersion: '1.0',
      requestId: 'req-1',
      gameId: 'g_aabbccdd',
      handNumber: 1,
      decisionType: 'BID_ROUND_1',
      rules: { targetScore: 10, stickTheDealer: true, canadianLoner: false, defendAlone: false },
      seat: 'E',
      dealer: 'N',
      scores: { NS: 0, EW: 0 },
      hand: ['Js', 'Jc', 'As', 'Ks', 'Ah'],
      upcard: '9s',
      ownDiscard: null,
      trump: null,
      maker: null,
      goingAlone: false,
      sittingOutSeat: null,
      bidHistory: [],
      completedTricks: [],
      currentTrick: { leader: 'E', leadSuit: null, plays: [] },
      timeBudgetMs: 1000,
    };
    const reqBuf = Buffer.from(JSON.stringify(sampleReq), 'utf8');
    const badRes = await request(
      port,
      'POST',
      '/euchre-bot/v1/decide',
      { 'Content-Type': 'application/json', ...sign('wrong-secret', reqBuf) },
      reqBuf
    );
    assert.strictEqual(badRes.status, 401);

    // 3. Valid POST /v1/decide with gzip request & response
    const gzReq = zlib.gzipSync(reqBuf);
    const okRes = await request(
      port,
      'POST',
      '/euchre-bot/v1/decide',
      {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        'Accept-Encoding': 'gzip',
        ...sign(TEST_SECRET, gzReq),
      },
      gzReq
    );
    assert.strictEqual(okRes.status, 200);
    const dec = JSON.parse(okRes.body.toString('utf8'));
    assert.strictEqual(dec.requestId, 'req-1');
    assert.strictEqual(dec.action.type, 'ORDER_UP');

    // 4. POST /v1/tournament-start handshake
    const startBuf = Buffer.from(JSON.stringify({
      protocolVersion: '1.0',
      event: 'TOURNAMENT_START',
      runId: 'run_self_test',
      runName: 'Self-Test Cup',
      format: 'INDIVIDUAL_DUPLICATE_PODS',
      totalGamesForBot: 12,
      expectedMaxDecisions: 3000,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      seedCommitment: 'a'.repeat(64),
    }), 'utf8');
    const startRes = await request(
      port,
      'POST',
      '/euchre-bot/v1/tournament-start',
      { 'Content-Type': 'application/json', ...sign(TEST_SECRET, startBuf) },
      startBuf
    );
    assert.strictEqual(startRes.status, 200);
    assert.strictEqual(JSON.parse(startRes.body.toString('utf8')).accepted, true);

    // 5. POST /v1/decide-batch (Binary EB -> ER)
    const binReq = buildSampleBinaryBatch();
    const binRes = await request(
      port,
      'POST',
      '/euchre-bot/v1/decide-batch',
      {
        'Content-Type': 'application/octet-stream',
        Accept: 'application/octet-stream',
        'X-Arena-Encoding': 'binary',
        ...sign(TEST_SECRET, binReq),
      },
      binReq
    );
    assert.strictEqual(binRes.status, 200);
    assert.strictEqual(binRes.body[0], 0x45); // 'E'
    assert.strictEqual(binRes.body[1], 0x52); // 'R'
    assert.strictEqual(binRes.body.readUInt16BE(4), 2);

    // Verify Decision 0 (Stick the Dealer): MUST be CALL_TRUMP (typeCode=2) and suit !== 's'(0)
    const b0 = binRes.body[8];
    const type0 = (b0 >> 5) & 0x07;
    const suit0 = SUITS[(b0 >> 2) & 0x03];
    assert.strictEqual(type0, 2, 'Stick the Dealer must CALL_TRUMP');
    assert.notStrictEqual(suit0, 's', 'Cannot call turned-down suit');

    // Verify Decision 1 (Left Bower): MUST play Jc
    const b1Type = (binRes.body[12] >> 5) & 0x07;
    const b1Card = DECK_24[binRes.body[13]];
    assert.strictEqual(b1Type, 4, 'Must PLAY_CARD');
    assert.strictEqual(b1Card, 'Jc', 'Left Bower Jc must follow spades trump lead');

    // Verify GameReadTracker tracked binary gameId g_12345678 across hands 2 -> 3
    const tracked = defaultReadTracker.getGameState('g_12345678');
    assert.ok(tracked, 'Expected GameReadTracker to record state for g_12345678');
    assert.strictEqual(tracked.lastHandNumber, 3);

    // 6. POST /v1/decide-batch (Compact JSON)
    const compactReq = {
      v: '1.0',
      bid: 'batch-compact-1',
      r: [10, 1, 0, 0],
      d: [{
        id: 'c-1',
        gid: 'g_cafebabe',
        hn: 4,
        dt: 2, // DISCARD
        s: 0,
        d: 0,
        sc: [0, 0],
        h: ['Js', 'As', 'Ks', 'Ah', '9c', '9d'].map(cardToId),
        u: cardToId('9s'),
        od: -1,
        t: 0,
        mk: 0,
        ga: 0,
        so: -1,
        bh: [],
        ct: [],
        tr: [1, -1, []],
        tb: 1000,
      }],
    };
    const compactBuf = Buffer.from(JSON.stringify(compactReq), 'utf8');
    const compactRes = await request(
      port,
      'POST',
      '/euchre-bot/v1/decide-batch',
      {
        'Content-Type': 'application/json',
        'X-Arena-Encoding': 'compact-json',
        ...sign(TEST_SECRET, compactBuf),
      },
      compactBuf
    );
    assert.strictEqual(compactRes.status, 200);
    const compactJson = JSON.parse(compactRes.body.toString('utf8'));
    assert.strictEqual(compactJson.bid, 'batch-compact-1');
    assert.strictEqual(compactJson.res[0][0], 'c-1');
    assert.strictEqual(compactJson.res[0][1][0], 3); // DISCARD

    // Fixed-hand games carry `fh` beside a target of 0; games to a score don't
    assert.strictEqual('fixedHands' in decodeCompactBatchRequest(compactReq).rules, false);
    const fixedHandRules = decodeCompactBatchRequest({ ...compactReq, r: [0, 1, 0, 0], fh: 8 }).rules;
    assert.strictEqual(fixedHandRules.targetScore, 0);
    assert.strictEqual(fixedHandRules.fixedHands, 8);

    // 7. Async decideFn, async decideBatchFn, X-Arena-Timeout-Ms forwarding, and HTTP 500 on internal handler errors
    let batchCalls = 0;
    let seenSingleTimeoutMs;
    let seenBatchTimeoutMs;
    const asyncServer = createBotServer({
      hmacSecret: TEST_SECRET,
      decideFn: async (decisionReq, context) => {
        seenSingleTimeoutMs = context && context.arenaTimeoutMs;
        if (decisionReq.requestId === 'trigger-crash') {
          throw new Error('Simulated internal bot crash');
        }
        return { type: 'PASS' };
      },
      decideBatchFn: async (reqs, context) => {
        batchCalls++;
        seenBatchTimeoutMs = context && context.arenaTimeoutMs;
        return reqs.map(() => ({ type: 'PASS' }));
      },
    });
    await new Promise((resolve) => asyncServer.listen(0, '127.0.0.1', resolve));
    const asyncPort = asyncServer.address().port;
    try {
      // Async single decision + X-Arena-Timeout-Ms forwarding
      const asyncSingleRes = await request(
        asyncPort,
        'POST',
        '/v1/decide',
        { 'Content-Type': 'application/json', 'X-Arena-Timeout-Ms': '1000', ...sign(TEST_SECRET, reqBuf) },
        reqBuf
      );
      assert.strictEqual(asyncSingleRes.status, 200);
      assert.strictEqual(seenSingleTimeoutMs, 1000);
      assert.deepStrictEqual(JSON.parse(asyncSingleRes.body.toString('utf8')).action, { type: 'PASS' });

      // Internal error inside decideFn -> HTTP 500 (not 400)
      const crashBuf = Buffer.from(JSON.stringify({ ...sampleReq, requestId: 'trigger-crash' }), 'utf8');
      const crashRes = await request(
        asyncPort,
        'POST',
        '/v1/decide',
        { 'Content-Type': 'application/json', ...sign(TEST_SECRET, crashBuf) },
        crashBuf
      );
      assert.strictEqual(crashRes.status, 500);
      assert.ok(JSON.parse(crashRes.body.toString('utf8')).error.includes('Simulated internal bot crash'));

      // Async decideBatchFn invoked once for entire binary batch + X-Arena-Timeout-Ms forwarding
      const asyncBatchRes = await request(
        asyncPort,
        'POST',
        '/v1/decide-batch',
        {
          'Content-Type': 'application/octet-stream',
          Accept: 'application/octet-stream',
          'X-Arena-Encoding': 'binary',
          'X-Arena-Timeout-Ms': '1300',
          ...sign(TEST_SECRET, binReq),
        },
        binReq
      );
      assert.strictEqual(asyncBatchRes.status, 200);
      assert.strictEqual(batchCalls, 1);
      assert.strictEqual(seenBatchTimeoutMs, 1300);
      assert.strictEqual(asyncBatchRes.body.readUInt16BE(4), 2);
    } finally {
      await new Promise((resolve) => asyncServer.close(resolve));
    }

    // 8. Standard JSON POST /v1/decide-batch + truncated binary rejection
    const stdBatchPayload = {
      protocolVersion: '1.0',
      batchId: 'batch-std-1',
      rules: sampleReq.rules,
      decisions: [
        { ...sampleReq, requestId: 'std-1' },
        { ...sampleReq, requestId: 'std-2' },
      ],
    };
    const stdBatchBuf = Buffer.from(JSON.stringify(stdBatchPayload), 'utf8');
    const stdBatchRes = await request(
      port,
      'POST',
      '/euchre-bot/v1/decide-batch',
      { 'Content-Type': 'application/json', ...sign(TEST_SECRET, stdBatchBuf) },
      stdBatchBuf
    );
    assert.strictEqual(stdBatchRes.status, 200);
    const stdBatchJson = JSON.parse(stdBatchRes.body.toString('utf8'));
    assert.strictEqual(stdBatchJson.batchId, 'batch-std-1');
    assert.strictEqual(stdBatchJson.responses.length, 2);
    assert.strictEqual(stdBatchJson.responses[0].requestId, 'std-1');
    assert.strictEqual(stdBatchJson.responses[1].requestId, 'std-2');

    // Truncated binary EB frame -> clean 400 truncation error
    const truncatedBin = binReq.subarray(0, 14);
    const truncRes = await request(
      port,
      'POST',
      '/euchre-bot/v1/decide-batch',
      {
        'Content-Type': 'application/octet-stream',
        'X-Arena-Encoding': 'binary',
        ...sign(TEST_SECRET, truncatedBin),
      },
      truncatedBin
    );
    assert.strictEqual(truncRes.status, 400);
    assert.ok(JSON.parse(truncRes.body.toString('utf8')).error.includes('Truncated binary'));

    // 9. Tournament budget enforcement (403 before handshake, 200 within cap, 429 when exceeded)
    const budgetServer = createBotServer({
      hmacSecret: TEST_SECRET,
      enforceTournamentBudget: true,
    });
    await new Promise((resolve) => budgetServer.listen(0, '127.0.0.1', resolve));
    const budgetPort = budgetServer.address().port;
    try {
      // Before /v1/tournament-start -> 403
      const preStartRes = await request(
        budgetPort,
        'POST',
        '/v1/decide',
        { 'Content-Type': 'application/json', ...sign(TEST_SECRET, reqBuf) },
        reqBuf
      );
      assert.strictEqual(preStartRes.status, 403);

      // Handshake with expectedMaxDecisions = 1
      const tightStartBuf = Buffer.from(JSON.stringify({
        protocolVersion: '1.0',
        event: 'TOURNAMENT_START',
        runId: 'run_budget_test',
        runName: 'Budget Cap Test',
        format: 'INDIVIDUAL_DUPLICATE_PODS',
        totalGamesForBot: 1,
        expectedMaxDecisions: 1,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        seedCommitment: 'b'.repeat(64),
      }), 'utf8');
      const tightStartRes = await request(
        budgetPort,
        'POST',
        '/v1/tournament-start',
        { 'Content-Type': 'application/json', ...sign(TEST_SECRET, tightStartBuf) },
        tightStartBuf
      );
      assert.strictEqual(tightStartRes.status, 200);

      // 1st decision -> 200
      const withinRes = await request(
        budgetPort,
        'POST',
        '/v1/decide',
        { 'Content-Type': 'application/json', ...sign(TEST_SECRET, reqBuf) },
        reqBuf
      );
      assert.strictEqual(withinRes.status, 200);

      // 2nd decision exceeds cap -> 429
      const overRes = await request(
        budgetPort,
        'POST',
        '/v1/decide',
        { 'Content-Type': 'application/json', 'X-Arena-Run-Id': 'run_budget_test', ...sign(TEST_SECRET, reqBuf) },
        reqBuf
      );
      assert.strictEqual(overRes.status, 429);

      // 9b. Concurrent 2nd run correlated via X-Arena-Run-Id has its own budget, division, and rules
      const seenContexts = [];
      const corrServer = createBotServer({
        hmacSecret: TEST_SECRET,
        enforceTournamentBudget: true,
        decideFn: (decReq, ctx) => {
          seenContexts.push(ctx);
          return chooseAction(decReq);
        },
      });
      await new Promise((resolve) => corrServer.listen(0, '127.0.0.1', resolve));
      const corrPort = corrServer.address().port;
      try {
        const runABuf = Buffer.from(JSON.stringify({
          protocolVersion: '1.0',
          event: 'TOURNAMENT_START',
          runId: 'run_std_a',
          runName: 'Standard Dup',
          format: 'FIXED_HAND_DUPLICATE_PODS',
          division: 'std_10_individual',
          rules: { targetScore: 10, fixedHands: 8, stickTheDealer: true, canadianLoner: false, defendAlone: false },
          totalGamesForBot: 2,
          expectedMaxDecisions: 1,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          seedCommitment: 'c'.repeat(64),
        }), 'utf8');
        const runBBuf = Buffer.from(JSON.stringify({
          protocolVersion: '1.0',
          event: 'TOURNAMENT_START',
          runId: 'run_can_b',
          runName: 'Canadian Progressive',
          format: 'PROGRESSIVE',
          division: 'canadian_10_individual',
          rules: { targetScore: 10, fixedHands: 8, stickTheDealer: true, canadianLoner: true, defendAlone: false },
          totalGamesForBot: 2,
          expectedMaxDecisions: 2,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          seedCommitment: 'd'.repeat(64),
        }), 'utf8');
        assert.strictEqual(
          (await request(corrPort, 'POST', '/v1/tournament-start', { 'Content-Type': 'application/json', 'X-Arena-Run-Id': 'run_std_a', ...sign(TEST_SECRET, runABuf) }, runABuf)).status,
          200
        );
        assert.strictEqual(
          (await request(corrPort, 'POST', '/v1/tournament-start', { 'Content-Type': 'application/json', 'X-Arena-Run-Id': 'run_can_b', ...sign(TEST_SECRET, runBBuf) }, runBBuf)).status,
          200
        );

        // Decide on run_std_a -> receives std_10_individual context even though run_can_b started later
        const resA = await request(
          corrPort,
          'POST',
          '/v1/decide',
          { 'Content-Type': 'application/json', 'X-Arena-Run-Id': 'run_std_a', ...sign(TEST_SECRET, reqBuf) },
          reqBuf
        );
        assert.strictEqual(resA.status, 200);
        assert.strictEqual(seenContexts[0].runId, 'run_std_a');
        assert.strictEqual(seenContexts[0].run.division, 'std_10_individual');
        assert.strictEqual(seenContexts[0].run.format, 'FIXED_HAND_DUPLICATE_PODS');

        // 2nd call on run_std_a hits run_std_a's budget (429), while run_can_b still succeeds (200)
        const resAOver = await request(
          corrPort,
          'POST',
          '/v1/decide',
          { 'Content-Type': 'application/json', 'X-Arena-Run-Id': 'run_std_a', ...sign(TEST_SECRET, reqBuf) },
          reqBuf
        );
        assert.strictEqual(resAOver.status, 429);

        const resB = await request(
          corrPort,
          'POST',
          '/v1/decide',
          { 'Content-Type': 'application/json', 'X-Arena-Run-Id': 'run_can_b', ...sign(TEST_SECRET, reqBuf) },
          reqBuf
        );
        assert.strictEqual(resB.status, 200);
        assert.strictEqual(seenContexts[1].runId, 'run_can_b');
        assert.strictEqual(seenContexts[1].run.division, 'canadian_10_individual');
        assert.strictEqual(seenContexts[1].run.rules.canadianLoner, true);
      } finally {
        await new Promise((resolve) => corrServer.close(resolve));
      }
    } finally {
      await new Promise((resolve) => budgetServer.close(resolve));
    }

    // 10. End-to-end Client Tunnel mode (nextsuit-bridge.cjs + startServer({ tunnel: true }))
    const mockWs = createMockArenaWsServer(TEST_SECRET, 'bot_selftest');
    await new Promise((resolve) => mockWs.server.listen(0, '127.0.0.1', resolve));
    const wsPort = mockWs.server.address().port;
    const wsUrl = `ws://127.0.0.1:${wsPort}/ws/bot`;

    try {
      // 10a. Unencrypted ws:// to a non-loopback host must be refused by default
      assert.throws(
        () =>
          startBridge({
            wsUrl: 'ws://arena.nextsuit.org/ws/bot',
            botId: 'bot_selftest',
            hmacSecret: TEST_SECRET,
            targetUrl: `http://127.0.0.1:${port}`,
            quiet: true,
          }),
        /Refusing unencrypted ws:\/\//
      );

      // 10b. Bad HMAC signature must be rejected with HTTP 401
      const badBridge = startBridge({
        wsUrl,
        botId: 'bot_selftest',
        hmacSecret: 'wrong-secret',
        targetUrl: `http://127.0.0.1:${port}`,
        quiet: true,
      });
      let rejectedErr = null;
      try {
        await badBridge.ready;
      } catch (err) {
        rejectedErr = err;
      } finally {
        badBridge.stop();
      }
      assert.ok(rejectedErr, 'Expected bad WS signature to reject');
      assert.strictEqual(rejectedErr.statusCode, 401);

      // 10b. Start baseline-bot in single-command tunnel mode
      let lastTunnelTimeoutMs;
      let lastTunnelPrevTiming;
      const tunnelMonitorLogs = [];
      const tunnelServer = startServer({
        tunnel: true,
        botId: 'bot_selftest',
        hmacSecret: TEST_SECRET,
        wsUrl,
        quiet: true,
        bytesLogEveryNDecisions: 3,
        logger: (line) => tunnelMonitorLogs.push(line),
        decideFn: (decisionReq, context) => {
          lastTunnelTimeoutMs = context && context.arenaTimeoutMs;
          lastTunnelPrevTiming = context && context.prevTiming;
          return chooseAction(decisionReq);
        },
      });
      try {
        await tunnelServer.bridgeReady;

        // Health over WSS JSON frame
        const healthFrame = await mockWs.sendAndWait(
          0x1,
          JSON.stringify({ corrId: 1, op: 'health', timeoutMs: 5000 })
        );
        assert.strictEqual(healthFrame.isBinary, false);
        const healthReply = JSON.parse(healthFrame.payload.toString('utf8'));
        assert.strictEqual(healthReply.corrId, 1);
        assert.strictEqual(healthReply.ok, true);
        assert.strictEqual(healthReply.statusCode, 200);
        assert.strictEqual(healthReply.payload.status, 'ok');

        // Decide over WSS JSON frame (verifies action + X-Arena-Timeout-Ms + prevTiming forwarding)
        const decideFrame = await mockWs.sendAndWait(
          0x1,
          JSON.stringify({
            corrId: 2,
            op: 'decide',
            timeoutMs: 1000,
            prevTiming: { surplusMs: 880, budgetMs: 1000, timedOut: false },
            payload: sampleReq,
          })
        );
        assert.strictEqual(decideFrame.isBinary, false);
        const decideReply = JSON.parse(decideFrame.payload.toString('utf8'));
        assert.strictEqual(decideReply.corrId, 2);
        assert.strictEqual(decideReply.ok, true);
        assert.strictEqual(decideReply.statusCode, 200);
        assert.strictEqual(decideReply.payload.action.type, 'ORDER_UP');
        assert.strictEqual(lastTunnelTimeoutMs, 1000);
        assert.deepStrictEqual(lastTunnelPrevTiming, { surplusMs: 880, budgetMs: 1000, timedOut: false });

        // Binary EB -> ER batch over WSS Binary frame (legacy v1 6-byte header)
        const wsBinReq = Buffer.allocUnsafe(6 + binReq.byteLength);
        wsBinReq.writeUInt32BE(3, 0);    // corrId = 3
        wsBinReq.writeUInt16BE(1300, 4); // timeoutMs = 1300
        binReq.copy(wsBinReq, 6);

        const binFrame = await mockWs.sendAndWait(0x2, wsBinReq);
        assert.strictEqual(binFrame.isBinary, true);
        assert.strictEqual(binFrame.payload.readUInt32BE(0), 3);
        assert.strictEqual(binFrame.payload.readUInt16BE(4), 200);
        const erPayload = binFrame.payload.subarray(6);
        assert.strictEqual(erPayload[0], 0x45); // 'E'
        assert.strictEqual(erPayload[1], 0x52); // 'R'
        assert.strictEqual(erPayload.readUInt16BE(4), 2);
        assert.strictEqual(lastTunnelTimeoutMs, 1300);
        assert.strictEqual(lastTunnelPrevTiming, null);

        // Binary EB -> ER batch over WSS Binary frame (v2 11-byte header with negative surplus + timedOut)
        const wsBinV2Req = Buffer.allocUnsafe(11 + binReq.byteLength);
        wsBinV2Req.writeUInt32BE(5, 0);    // corrId = 5
        wsBinV2Req.writeUInt16BE(1500, 4); // timeoutMs = 1500
        wsBinV2Req.writeUInt8(0x03, 6);    // flags: bit0=hasPrevTiming, bit1=prevTimedOut
        wsBinV2Req.writeInt16BE(-25, 7);   // prevSurplusMs = -25
        wsBinV2Req.writeUInt16BE(1025, 9); // prevBudgetMs = 1025
        binReq.copy(wsBinV2Req, 11);

        const binV2Frame = await mockWs.sendAndWait(0x2, wsBinV2Req);
        assert.strictEqual(binV2Frame.isBinary, true);
        assert.strictEqual(binV2Frame.payload.readUInt32BE(0), 5);
        assert.strictEqual(binV2Frame.payload.readUInt16BE(4), 200);
        assert.strictEqual(lastTunnelTimeoutMs, 1500);
        assert.deepStrictEqual(lastTunnelPrevTiming, { surplusMs: -25, budgetMs: 1025, timedOut: true });
        assert.ok(
          tunnelMonitorLogs.some(
            (l) => l.includes('[Euchre Bot Server] WS bandwidth (last 3 decisions across 2 frames') && l.includes('B/decision')
          ),
          `Expected monitor.js WS bandwidth log in tunnel mode, got: ${JSON.stringify(tunnelMonitorLogs)}`
        );

        // Protocol v1.1: game_end over WSS JSON frame
        const gameEndEvent = {
          protocolVersion: '1.1',
          event: 'GAME_END',
          gameId: 'g_9f3a1c2e',
          seat: 'S',
          finalScores: { NS: 10, EW: 6 },
          winner: 'NS',
          forfeitedBy: null,
          handsPlayed: 9,
          lastHand: {
            handNumber: 9,
            dealer: 'W',
            upcard: 'Jh',
            ownDiscard: null,
            trump: 'h',
            maker: 'N',
            goingAlone: true,
            sittingOutSeat: 'S',
            passedOut: false,
            bidHistory: [{ seat: 'N', round: 1, action: 'ORDER_UP', alone: true }],
            completedTricks: [
              {
                leader: 'N',
                winner: 'N',
                plays: [
                  { seat: 'N', card: 'Jh' },
                  { seat: 'E', card: '9h' },
                  { seat: 'W', card: 'Th' },
                ],
              },
            ],
            tricksWon: { NS: 5, EW: 0 },
            pointsAwarded: { NS: 4, EW: 0 },
          },
        };
        const gameEndFrame = await mockWs.sendAndWait(
          0x1,
          JSON.stringify({ corrId: 4, op: 'game_end', timeoutMs: 2000, payload: gameEndEvent })
        );
        const gameEndReply = JSON.parse(gameEndFrame.payload.toString('utf8'));
        assert.strictEqual(gameEndReply.corrId, 4);
        assert.strictEqual(gameEndReply.ok, true);
        assert.strictEqual(gameEndReply.statusCode, 200);
        assert.strictEqual(gameEndReply.payload.ok, true);
        const trackedGameEnd = defaultReadTracker.getGameState('g_9f3a1c2e');
        assert.ok(trackedGameEnd && trackedGameEnd.finished === true);
        assert.strictEqual(trackedGameEnd.seats.N.marches, 1);

        // 10c. Verify WS bytes-per-decision logger aggregates across N decisions (default 100)
        const wsBandwidthLogs = [];
        const bwBridge = startBridge({
          wsUrl,
          botId: 'bot_selftest',
          hmacSecret: TEST_SECRET,
          targetUrl: `http://127.0.0.1:${port}`,
          quiet: true,
          bytesLogEveryNDecisions: 3,
          logger: (line) => wsBandwidthLogs.push(line),
        });
        try {
          await bwBridge.ready;
          // 1 JSON decide (1 decision) + 1 binary batch (2 decisions) = 3 decisions -> triggers 1 aggregated log
          const bwDecide = await mockWs.sendAndWait(
            0x1,
            JSON.stringify({ corrId: 20, op: 'decide', timeoutMs: 1000, payload: sampleReq })
          );
          assert.strictEqual(JSON.parse(bwDecide.payload.toString('utf8')).statusCode, 200);
          assert.strictEqual(wsBandwidthLogs.length, 0, 'Should not log before reaching N decisions');

          const bwBin = Buffer.allocUnsafe(6 + binReq.byteLength);
          bwBin.writeUInt32BE(21, 0);
          bwBin.writeUInt16BE(1300, 4);
          binReq.copy(bwBin, 6);
          const bwBinReply = await mockWs.sendAndWait(0x2, bwBin);
          assert.strictEqual(bwBinReply.payload.readUInt16BE(4), 200);
          assert.strictEqual(wsBandwidthLogs.length, 1, 'Expected 1 aggregated WS bandwidth log at N=3 decisions');
          assert.ok(
            wsBandwidthLogs[0].includes('WS bandwidth (last 3 decisions across 2 frames') &&
              wsBandwidthLogs[0].includes('B/decision'),
            `Unexpected WS bandwidth log format: ${wsBandwidthLogs[0]}`
          );
        } finally {
          bwBridge.stop();
        }
      } finally {
        if (tunnelServer.bridge) tunnelServer.bridge.stop();
        await new Promise((resolve) => tunnelServer.close(resolve));
      }
    } finally {
      await mockWs.closeAll();
    }

    // 11. Protocol v1.1: Binary EB v2 (wireVersion=0x02) + Compact JSON `lh` + HTTP POST /v1/game-end + every-10th-game persistence
    const seenV11LastHands = [];
    let seenHttpGameEnd = null;
    const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baseline-bot-data-'));
    const v11Server = createBotServer({
      hmacSecret: TEST_SECRET,
      dataDir: tempDataDir,
      persistEveryNGames: 10,
      decideFn: (decisionReq) => {
        seenV11LastHands.push(decisionReq.lastHand);
        return chooseAction(decisionReq);
      },
      onGameEnd: async (ev) => {
        seenHttpGameEnd = ev;
      },
    });
    await new Promise((resolve) => v11Server.listen(0, '127.0.0.1', resolve));
    const v11Port = v11Server.address().port;
    try {
      // 11a. Binary EB v2 with 2 decisions: first hasLastHand=0x00, second hasLastHand=0x01
      const v2Hdr = Buffer.from([0x45, 0x42, 0x02, 0x01, 10, 0, 0x00, 0x02]);
      const v2D0 = Buffer.from([
        0x00, 0x00,
        0xaa, 0xbb, 0xcc, 0xdd,
        0x01,
        0xff,
        (0 << 6) | (1 << 4) | (0 << 2) | (0 << 1) | 0,
        0, 0,
        cardToId('9s'),
        (0 << 6) | (4 << 3) | 4,
        0x03, 0xe8,
        5, cardToId('Js'), cardToId('Jc'), cardToId('As'), cardToId('Ks'), cardToId('Ah'),
        0, 0,
        (1 << 6) | (4 << 3) | 0,
        0x00, // hasLastHand = 0x00 (Hand 1)
      ]);
      const v2D1 = Buffer.from([
        0x00, 0x01,
        0xaa, 0xbb, 0xcc, 0xdd,
        0x02,
        0xff,
        (0 << 6) | (2 << 4) | (1 << 2) | (0 << 1) | 0,
        4, 0,
        cardToId('9c'),
        (0 << 6) | (4 << 3) | 4,
        0x03, 0xe8,
        5, cardToId('Js'), cardToId('Jc'), cardToId('As'), cardToId('Ks'), cardToId('Ah'),
        0, 0,
        (2 << 6) | (4 << 3) | 0,
        0x01, // hasLastHand = 0x01 (Hand 1 summary)
        0x01, // lhHandNumber = 1
        (3 << 6) | (1 << 5) | (1 << 4) | (0 << 3), // dealer=W(3), goingAlone=1, hasTrump=1, passedOut=0
        cardToId('Jh'), // lhUpcard = Jh
        0xff,           // lhOwnDiscard = none
        (suitToIndex('h') << 6) | (seatToIndex('N') << 3) | seatToIndex('S'), // trump=h, maker=N, sittingOut=S
        (5 << 4) | 0,   // tricksWon: NS=5, EW=0
        (4 << 4) | 0,   // pointsAwarded: NS=4, EW=0
        1, (0 << 6) | (0 << 5) | (1 << 3) | (0 << 1) | 1, // 1 bid: N R1 ORDER_UP alone=1
        1, (0 << 6) | (0 << 4) | 3, // 1 trick: leader=N, winner=N, 3 plays
        (0 << 6) | cardToId('Jh'),
        (1 << 6) | cardToId('9h'),
        (3 << 6) | cardToId('Th'),
      ]);
      const v2BinReq = Buffer.concat([v2Hdr, v2D0, v2D1]);
      const v2BinRes = await request(
        v11Port,
        'POST',
        '/v1/decide-batch',
        {
          'Content-Type': 'application/octet-stream',
          Accept: 'application/octet-stream',
          'X-Arena-Encoding': 'binary',
          ...sign(TEST_SECRET, v2BinReq),
        },
        v2BinReq
      );
      assert.strictEqual(v2BinRes.status, 200);
      assert.strictEqual(v2BinRes.body[2], 0x01, 'ER response must remain WIRE_VERSION 0x01');
      assert.strictEqual(seenV11LastHands[0], null);
      assert.strictEqual(seenV11LastHands[1].handNumber, 1);
      assert.strictEqual(seenV11LastHands[1].dealer, 'W');
      assert.strictEqual(seenV11LastHands[1].upcard, 'Jh');
      assert.strictEqual(seenV11LastHands[1].trump, 'h');
      assert.strictEqual(seenV11LastHands[1].maker, 'N');
      assert.strictEqual(seenV11LastHands[1].goingAlone, true);
      assert.strictEqual(seenV11LastHands[1].sittingOutSeat, 'S');
      assert.deepStrictEqual(seenV11LastHands[1].tricksWon, { NS: 5, EW: 0 });
      assert.deepStrictEqual(seenV11LastHands[1].pointsAwarded, { NS: 4, EW: 0 });
      assert.strictEqual(seenV11LastHands[1].completedTricks[0].plays.length, 3);

      // 11b. Compact JSON with 15-element `lh` tuple
      const v11CompactBuf = Buffer.from(JSON.stringify({
        v: '1.1',
        bid: 'batch-v11-compact',
        r: [10, 1, 0, 0],
        d: [{
          id: 'c-v11',
          gid: 'g_11223344',
          hn: 5,
          dt: 0,
          s: 1,
          d: 0,
          sc: [4, 2],
          h: ['Js', 'Jc', 'As', 'Ks', 'Ah'].map(cardToId),
          u: cardToId('9s'),
          od: -1,
          t: -1,
          mk: -1,
          ga: 0,
          so: -1,
          bh: [],
          ct: [],
          tr: [1, -1, []],
          tb: 1000,
          lh: [4, 3, cardToId('Jh'), -1, 1, 0, 1, 2, 0, 5, 0, 4, 0, [[0, 1, 1, -1, 1]], [[0, 0, [[0, cardToId('Jh')], [1, cardToId('9h')], [3, cardToId('Th')]]]]],
        }],
      }), 'utf8');
      const v11CompactRes = await request(
        v11Port,
        'POST',
        '/v1/decide-batch',
        { 'Content-Type': 'application/json', 'X-Arena-Encoding': 'compact-json', ...sign(TEST_SECRET, v11CompactBuf) },
        v11CompactBuf
      );
      assert.strictEqual(v11CompactRes.status, 200);
      const compactLh = seenV11LastHands[2];
      assert.strictEqual(compactLh.handNumber, 4);
      assert.strictEqual(compactLh.maker, 'N');
      assert.deepStrictEqual(compactLh.pointsAwarded, { NS: 4, EW: 0 });

      // 11c. HTTP POST /v1/game-end
      const httpGeBuf = Buffer.from(JSON.stringify({
        protocolVersion: '1.1',
        event: 'GAME_END',
        gameId: 'g_11223344',
        seat: 'E',
        finalScores: { NS: 10, EW: 4 },
        winner: 'NS',
        forfeitedBy: null,
        handsPlayed: 5,
        lastHand: null,
      }), 'utf8');
      const httpGeRes = await request(
        v11Port,
        'POST',
        '/v1/game-end',
        { 'Content-Type': 'application/json', ...sign(TEST_SECRET, httpGeBuf) },
        httpGeBuf
      );
      assert.strictEqual(httpGeRes.status, 200);
      assert.strictEqual(JSON.parse(httpGeRes.body.toString('utf8')).ok, true);
      assert.strictEqual(seenHttpGameEnd.gameId, 'g_11223344');

      // 11d. Verify persistence writes on every 10th /v1/game-end (games 1..9 -> 0 files, game 10 -> 1 file)
      assert.strictEqual(fs.readdirSync(tempDataDir).length, 0);
      for (let g = 2; g <= 9; g++) {
        const buf = Buffer.from(JSON.stringify({
          protocolVersion: '1.1',
          event: 'GAME_END',
          gameId: `g_0000000${g}`,
          seat: 'E',
          finalScores: { NS: 10, EW: g },
          winner: 'NS',
          forfeitedBy: null,
          handsPlayed: 5,
          lastHand: null,
        }), 'utf8');
        const r = await request(v11Port, 'POST', '/v1/game-end', { 'Content-Type': 'application/json', ...sign(TEST_SECRET, buf) }, buf);
        assert.strictEqual(r.status, 200);
      }
      assert.strictEqual(fs.readdirSync(tempDataDir).length, 0, 'Should not persist before 10th game');

      const tenthBuf = Buffer.from(JSON.stringify({
        protocolVersion: '1.1',
        event: 'GAME_END',
        gameId: 'g_00000010',
        seat: 'S',
        finalScores: { NS: 10, EW: 8 },
        winner: 'NS',
        forfeitedBy: null,
        handsPlayed: 7,
        lastHand: null,
      }), 'utf8');
      const tenthRes = await request(v11Port, 'POST', '/v1/game-end', { 'Content-Type': 'application/json', ...sign(TEST_SECRET, tenthBuf) }, tenthBuf);
      assert.strictEqual(tenthRes.status, 200);
      const persistedFiles = fs.readdirSync(tempDataDir);
      assert.strictEqual(persistedFiles.length, 1, 'Expected 1 snapshot file on 10th game');
      const saved = JSON.parse(fs.readFileSync(path.join(tempDataDir, persistedFiles[0]), 'utf8'));
      assert.strictEqual(saved.gameNumber, 10);
      assert.strictEqual(saved.gameId, 'g_00000010');
      assert.deepStrictEqual(saved.finalScores, { NS: 10, EW: 8 });
    } finally {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
      await new Promise((resolve) => v11Server.close(resolve));
    }

    // 12. Periodic timing comparison logger compares (sent - recv) vs (X-Arena-Prev-Budget-Ms - X-Arena-Prev-Surplus-Ms)
    const gapLogs = [];
    const gapServer = createBotServer({
      hmacSecret: TEST_SECRET,
      gapLogIntervalMs: 80,
      logger: (line) => gapLogs.push(line),
    });
    await new Promise((resolve) => gapServer.listen(0, '127.0.0.1', resolve));
    const gapPort = gapServer.address().port;
    try {
      const decBody = Buffer.from(JSON.stringify({ ...sampleReq, requestId: 'gap-1' }), 'utf8');
      const r1 = await request(
        gapPort,
        'POST',
        '/v1/decide',
        { 'Content-Type': 'application/json', 'X-Arena-Run-Id': 'run_gap_test', ...sign(TEST_SECRET, decBody) },
        decBody
      );
      assert.strictEqual(r1.status, 200);
      const r2 = await request(
        gapPort,
        'POST',
        '/v1/decide',
        {
          'Content-Type': 'application/json',
          'X-Arena-Run-Id': 'run_gap_test',
          'X-Arena-Prev-Budget-Ms': '1000',
          'X-Arena-Prev-Surplus-Ms': '960',
          ...sign(TEST_SECRET, decBody),
        },
        decBody
      );
      assert.strictEqual(r2.status, 200);
      await new Promise((resolve) => setTimeout(resolve, 120));
      assert.ok(gapLogs.length >= 1, `Expected at least 1 timing compare log, got ${gapLogs.length}`);
      assert.ok(
        gapLogs[0].includes('Timing compare') &&
          gapLogs[0].includes('run=run_gap_test') &&
          gapLogs[0].includes('recv=') &&
          gapLogs[0].includes('sent=') &&
          gapLogs[0].includes('arena(budget-surplus)=40.0ms') &&
          gapLogs[0].includes('diff='),
        `Unexpected timing compare log format: ${gapLogs[0]}`
      );
    } finally {
      await new Promise((resolve) => gapServer.close(resolve));
    }

    // 13. Bridge v3 RFC 7692 permessage-deflate negotiation & consecutive context-takeover compressed frames
    {
      let seenBridgeVer = null;
      let seenExtHeader = null;
      let activeSock = null;
      const deflateWaiters = [];
      const deflater = zlib.createDeflateRaw({ windowBits: 15 });

      const deflateWsServer = http.createServer((_req, res) => {
        res.writeHead(404);
        res.end();
      });
      deflateWsServer.on('upgrade', (req, socket) => {
        seenBridgeVer = String(req.headers['x-arena-bridge-version'] || '');
        seenExtHeader = String(req.headers['sec-websocket-extensions'] || '');
        const wsKey = String(req.headers['sec-websocket-key'] || '');
        const accept = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');
        socket.write(
          `HTTP/1.1 101 Switching Protocols\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Accept: ${accept}\r\n` +
            `Sec-WebSocket-Extensions: permessage-deflate; client_no_context_takeover\r\n\r\n`
        );
        activeSock = socket;
        let rxBuf = Buffer.alloc(0);
        socket.on('data', (chunk) => {
          rxBuf = rxBuf.byteLength === 0 ? Buffer.from(chunk) : Buffer.concat([rxBuf, chunk]);
          while (rxBuf.byteLength >= 2) {
            const opcode = rxBuf[0] & 0x0f;
            const masked = (rxBuf[1] & 0x80) !== 0;
            let len = rxBuf[1] & 0x7f;
            let off = 2;
            if (len === 126) {
              if (rxBuf.byteLength < 4) return;
              len = rxBuf.readUInt16BE(2);
              off = 4;
            } else if (len === 127) {
              if (rxBuf.byteLength < 10) return;
              len = Number(rxBuf.readBigUInt64BE(2));
              off = 10;
            }
            const tot = off + (masked ? 4 : 0) + len;
            if (rxBuf.byteLength < tot) return;
            let pl;
            if (masked) {
              const mk = rxBuf.subarray(off, off + 4);
              off += 4;
              pl = Buffer.allocUnsafe(len);
              for (let i = 0; i < len; i++) pl[i] = rxBuf[off + i] ^ mk[i & 3];
            } else {
              pl = Buffer.from(rxBuf.subarray(off, off + len));
            }
            rxBuf = rxBuf.subarray(tot);
            if (opcode === 0x1 || opcode === 0x2) {
              const w = deflateWaiters.shift();
              if (w) w({ payload: pl, isBinary: opcode === 0x2 });
            }
          }
        });
      });

      const compressFrame = (rawBuf) =>
        new Promise((resolve) => {
          const outChunks = [];
          const onData = (c) => outChunks.push(c);
          deflater.on('data', onData);
          deflater.write(rawBuf);
          deflater.flush(zlib.constants.Z_SYNC_FLUSH, () => {
            deflater.off('data', onData);
            let combined = Buffer.concat(outChunks);
            // Strip RFC 7692 0x00 0x00 0xff 0xff tail
            if (
              combined.byteLength >= 4 &&
              combined[combined.byteLength - 4] === 0x00 &&
              combined[combined.byteLength - 3] === 0x00 &&
              combined[combined.byteLength - 2] === 0xff &&
              combined[combined.byteLength - 1] === 0xff
            ) {
              combined = combined.subarray(0, combined.byteLength - 4);
            }
            resolve(combined);
          });
        });

      await new Promise((resolve) => deflateWsServer.listen(0, '127.0.0.1', resolve));
      const dPort = deflateWsServer.address().port;
      const dBridge = startBridge({
        wsUrl: `ws://127.0.0.1:${dPort}/ws/bot`,
        botId: 'bot_deflate_test',
        hmacSecret: TEST_SECRET,
        targetUrl: `http://127.0.0.1:${port}`,
        quiet: true,
      });

      try {
        await dBridge.ready;
        assert.strictEqual(seenBridgeVer, '3', `Expected X-Arena-Bridge-Version: 3, got ${seenBridgeVer}`);
        assert.ok(
          seenExtHeader && seenExtHeader.includes('permessage-deflate'),
          `Expected permessage-deflate offer, got ${seenExtHeader}`
        );

        const compressedSizes = [];
        for (let i = 1; i <= 3; i++) {
          const frameJson = JSON.stringify({
            corrId: 900 + i,
            op: 'decide',
            encoding: 'json',
            timeoutMs: 1000,
            payload: { ...sampleReq, requestId: `deflate-req-${i}` },
          });
          const compressed = await compressFrame(Buffer.from(frameJson, 'utf8'));
          compressedSizes.push(compressed.byteLength);
          const replyPromise = new Promise((resolve) => deflateWaiters.push(resolve));
          activeSock.write(encodeServerWsFrame(0x1, compressed, true));
          const reply = await replyPromise;
          assert.strictEqual(reply.isBinary, false);
          const parsed = JSON.parse(reply.payload.toString('utf8'));
          assert.strictEqual(parsed.corrId, 900 + i);
          assert.strictEqual(parsed.statusCode, 200);
          assert.strictEqual(parsed.payload.requestId, `deflate-req-${i}`);
        }
        // Context takeover: 3rd identical-structure frame should compress much smaller than 1st
        assert.ok(
          compressedSizes[2] < compressedSizes[0],
          `Expected stateful deflate savings: frame1=${compressedSizes[0]}B, frame3=${compressedSizes[2]}B`
        );
      } finally {
        dBridge.stop();
        deflater.destroy();
        if (activeSock && !activeSock.destroyed) activeSock.destroy();
        await new Promise((resolve) => deflateWsServer.close(resolve));
      }
    }

    console.log('[PASS] All self-tests passed (health v1.1, BASE_PATH, HMAC, gzip, tournament-start, binary EB v1/v2 -> ER v1, compact-json + lh, standard-json batch, truncated binary, budget enforcement, async decideFn/decideBatchFn, 500 error handling, HTTP & WSS game-end, WSS Client Tunnel, bridge v3 permessage-deflate, timing compare log).');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

run().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
