/*
 * MIT License
 *
 * Zero-dependency self-test for the Example Euchre Bot Server.
 * Run with: `node test/self-test.js` or `npm test`
 */

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const zlib = require('zlib');

const { createBotServer } = require('../server');
const { DECK_24, SUITS, cardToId, seatToIndex, suitToIndex } = require('../lib/rules');
const { defaultReadTracker } = require('../lib/strategy');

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
      assert.strictEqual(json.protocolVersion, '1.0');
      assert.strictEqual(json.capabilities.batch, true);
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
        { 'Content-Type': 'application/json', ...sign(TEST_SECRET, reqBuf) },
        reqBuf
      );
      assert.strictEqual(overRes.status, 429);
    } finally {
      await new Promise((resolve) => budgetServer.close(resolve));
    }

    console.log('[PASS] All self-tests passed (health, BASE_PATH, HMAC, gzip, tournament-start, binary EB/ER, compact-json, standard-json batch, truncated binary, budget enforcement, async decideFn/decideBatchFn, 500 error handling).');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

run().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
