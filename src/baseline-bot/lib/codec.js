/*
 * MIT License
 *
 * Bot Arena Protocol v1.0 wire codecs:
 *   - Tier 1: Standard JSON
 *   - Tier 2: Compact JSON (short keys + integer card IDs 0..23)
 *   - Tier 3: Ultra-Compact Binary ("EB" request / "ER" response)
 */

'use strict';

const {
  PROTOCOL_VERSION,
  cardToId,
  idToCard,
  indexToSeat,
  indexToSuit,
  suitToIndex,
} = require('./rules');

const CODE_TO_DECISION_TYPE = ['BID_ROUND_1', 'BID_ROUND_2', 'DISCARD', 'PLAY_CARD'];
const CODE_TO_BID_ACTION = ['PASS', 'ORDER_UP', 'CALL_TRUMP'];

const MAGIC_REQ_0 = 0x45; // 'E'
const MAGIC_REQ_1 = 0x42; // 'B'
const MAGIC_RES_0 = 0x45; // 'E'
const MAGIC_RES_1 = 0x52; // 'R'
const WIRE_VERSION = 0x01;

// ---------------------------------------------------------------------------
// Tier 2: Compact JSON Codec
// ---------------------------------------------------------------------------

function encodeCompactAction(action) {
  switch (action.type) {
    case 'PASS':
      return [0];
    case 'ORDER_UP':
      return [1, action.alone ? 1 : 0];
    case 'CALL_TRUMP':
      return [2, suitToIndex(action.suit), action.alone ? 1 : 0];
    case 'DISCARD':
      return [3, cardToId(action.card)];
    case 'PLAY_CARD':
      return [4, cardToId(action.card)];
    default:
      throw new Error(`Unknown action type: ${action && action.type}`);
  }
}

function decodeCompactAction(compact) {
  switch (compact[0]) {
    case 0:
      return { type: 'PASS' };
    case 1:
      return { type: 'ORDER_UP', alone: compact[1] === 1 };
    case 2:
      return { type: 'CALL_TRUMP', suit: indexToSuit(compact[1]), alone: compact[2] === 1 };
    case 3:
      return { type: 'DISCARD', card: idToCard(compact[1]) };
    case 4:
      return { type: 'PLAY_CARD', card: idToCard(compact[1]) };
    default:
      throw new Error(`Unknown compact action code: ${compact[0]}`);
  }
}

function decodeCompactBatchRequest(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.d) || !Array.isArray(payload.r)) {
    throw new Error('Invalid compact batch request payload.');
  }

  const rules = {
    targetScore: payload.r[0],
    stickTheDealer: payload.r[1] === 1,
    canadianLoner: payload.r[2] === 1,
    defendAlone: payload.r[3] === 1,
  };

  const requests = payload.d.map((item) => ({
    protocolVersion: PROTOCOL_VERSION,
    requestId: item.id,
    gameId: typeof item.gid === 'string' && item.gid.length > 0 ? item.gid : 'g_00000000',
    handNumber: typeof item.hn === 'number' && Number.isFinite(item.hn) ? item.hn : 1,
    decisionType: CODE_TO_DECISION_TYPE[item.dt],
    rules,
    seat: indexToSeat(item.s),
    dealer: indexToSeat(item.d),
    scores: { NS: item.sc[0], EW: item.sc[1] },
    hand: item.h.map(idToCard),
    upcard: idToCard(item.u),
    ownDiscard: item.od >= 0 ? idToCard(item.od) : null,
    trump: item.t >= 0 ? indexToSuit(item.t) : null,
    maker: item.mk >= 0 ? indexToSeat(item.mk) : null,
    goingAlone: item.ga === 1,
    sittingOutSeat: item.so >= 0 ? indexToSeat(item.so) : null,
    bidHistory: (item.bh || []).map((b) => {
      const entry = {
        seat: indexToSeat(b[0]),
        round: b[1],
        action: CODE_TO_BID_ACTION[b[2]],
      };
      if (b[3] >= 0) entry.suit = indexToSuit(b[3]);
      if (b[2] !== 0) entry.alone = b[4] === 1;
      return entry;
    }),
    completedTricks: (item.ct || []).map((ct) => ({
      leader: indexToSeat(ct[0]),
      winner: indexToSeat(ct[1]),
      plays: ct[2].map((p) => ({ seat: indexToSeat(p[0]), card: idToCard(p[1]) })),
    })),
    currentTrick: {
      leader: indexToSeat(item.tr[0]),
      leadSuit: item.tr[1] >= 0 ? indexToSuit(item.tr[1]) : null,
      plays: (item.tr[2] || []).map((p) => ({ seat: indexToSeat(p[0]), card: idToCard(p[1]) })),
    },
    legalActions: Array.isArray(item.la) ? item.la.map(decodeCompactAction) : undefined,
    timeBudgetMs: item.tb,
  }));

  return { batchId: payload.bid, rules, requests };
}

function encodeCompactBatchResponse(batchId, responses) {
  return {
    bid: batchId,
    res: responses.map((r) => [r.requestId, encodeCompactAction(r.action)]),
  };
}

// ---------------------------------------------------------------------------
// Tier 3: Ultra-Compact Binary Codec ("EB" Request / "ER" Response)
// ---------------------------------------------------------------------------

function isBinaryBatchRequest(buf) {
  return Buffer.isBuffer(buf) && buf.byteLength >= 8 && buf[0] === MAGIC_REQ_0 && buf[1] === MAGIC_REQ_1;
}

function decodeBatchBinary(data) {
  if (!data || data.byteLength < 8 || data[0] !== MAGIC_REQ_0 || data[1] !== MAGIC_REQ_1) {
    throw new Error('Invalid binary batch request header.');
  }
  if (data[2] !== WIRE_VERSION) {
    throw new Error(`Unsupported binary wire version: ${data[2]}`);
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 3;

  const ruleFlags = data[offset++];
  const targetScore = data[offset++];
  const fixedHandsByte = data[offset++];
  const count = view.getUint16(offset, false);
  offset += 2;

  if (count > 1024) {
    throw new Error(`Binary batch request count (${count}) exceeds safety limit (1024).`);
  }

  const rules = {
    targetScore,
    ...(fixedHandsByte > 0 ? { fixedHands: fixedHandsByte } : {}),
    stickTheDealer: (ruleFlags & 1) !== 0,
    canadianLoner: (ruleFlags & 2) !== 0,
    defendAlone: (ruleFlags & 4) !== 0,
  };

  const requests = [];
  const ensureBytes = (n) => {
    if (offset + n > data.byteLength) {
      throw new Error('Truncated binary batch request.');
    }
  };

  for (let i = 0; i < count; i++) {
    ensureBytes(16); // Fixed per-decision header (15 bytes) + handLen (1 byte)
    const reqIndex = view.getUint16(offset, false);
    offset += 2;

    const gameIdUint32 = view.getUint32(offset, false);
    offset += 4;
    const handNumber = data[offset++];

    const ownDiscardByte = data[offset++];
    const meta1 = data[offset++];
    const dtCode = (meta1 >> 6) & 0x03;
    const seatIdx = (meta1 >> 4) & 0x03;
    const dealerIdx = (meta1 >> 2) & 0x03;
    const goingAlone = ((meta1 >> 1) & 0x01) === 1;
    const hasTrump = (meta1 & 0x01) === 1;

    const scoreNS = data[offset++];
    const scoreEW = data[offset++];
    const upcard = idToCard(data[offset++]);

    const meta2 = data[offset++];
    const trumpIdx = (meta2 >> 6) & 0x03;
    const makerIdx = (meta2 >> 3) & 0x07;
    const sittingIdx = meta2 & 0x07;

    const timeBudgetMs = view.getUint16(offset, false);
    offset += 2;

    const handLen = data[offset++];
    ensureBytes(handLen + 1); // hand cards + bidLen
    const hand = [];
    for (let h = 0; h < handLen; h++) {
      hand.push(idToCard(data[offset++]));
    }

    const bidLen = data[offset++];
    ensureBytes(bidLen + 1); // bidHistory bytes + trickLen
    const bidHistory = [];
    for (let b = 0; b < bidLen; b++) {
      const byte = data[offset++];
      const bSeat = indexToSeat((byte >> 6) & 0x03);
      const bRound = ((byte >> 5) & 0x01) === 1 ? 2 : 1;
      const bActCode = (byte >> 3) & 0x03;
      const bSuitIdx = (byte >> 1) & 0x03;
      const bAlone = (byte & 0x01) === 1;
      const action = CODE_TO_BID_ACTION[bActCode];
      const entry = { seat: bSeat, round: bRound, action };
      if (action === 'CALL_TRUMP') {
        entry.suit = indexToSuit(bSuitIdx);
        entry.alone = bAlone;
      } else if (action === 'ORDER_UP') {
        entry.alone = bAlone;
      }
      bidHistory.push(entry);
    }

    const trickLen = data[offset++];
    const completedTricks = [];
    for (let t = 0; t < trickLen; t++) {
      ensureBytes(1);
      const th = data[offset++];
      const leader = indexToSeat((th >> 6) & 0x03);
      const winner = indexToSeat((th >> 4) & 0x03);
      const playCount = th & 0x0f;
      ensureBytes(playCount);
      const plays = [];
      for (let p = 0; p < playCount; p++) {
        const pb = data[offset++];
        plays.push({ seat: indexToSeat((pb >> 6) & 0x03), card: idToCard(pb & 0x3f) });
      }
      completedTricks.push({ leader, winner, plays });
    }

    ensureBytes(1);
    const curHdr = data[offset++];
    const curLeader = indexToSeat((curHdr >> 6) & 0x03);
    const curLeadSuitCode = (curHdr >> 3) & 0x07;
    const curPlayCount = curHdr & 0x07;
    ensureBytes(curPlayCount);
    const curPlays = [];
    for (let p = 0; p < curPlayCount; p++) {
      const pb = data[offset++];
      curPlays.push({ seat: indexToSeat((pb >> 6) & 0x03), card: idToCard(pb & 0x3f) });
    }

    requests.push({
      protocolVersion: PROTOCOL_VERSION,
      requestId: String(reqIndex),
      reqIndex,
      gameId: `g_${(gameIdUint32 >>> 0).toString(16).padStart(8, '0')}`,
      handNumber: handNumber > 0 ? handNumber : 1,
      decisionType: CODE_TO_DECISION_TYPE[dtCode],
      rules,
      seat: indexToSeat(seatIdx),
      dealer: indexToSeat(dealerIdx),
      scores: { NS: scoreNS, EW: scoreEW },
      hand,
      upcard,
      ownDiscard: ownDiscardByte < 24 ? idToCard(ownDiscardByte) : null,
      trump: hasTrump ? indexToSuit(trumpIdx) : null,
      maker: makerIdx < 4 ? indexToSeat(makerIdx) : null,
      goingAlone,
      sittingOutSeat: sittingIdx < 4 ? indexToSeat(sittingIdx) : null,
      bidHistory,
      completedTricks,
      currentTrick: {
        leader: curLeader,
        leadSuit: curLeadSuitCode < 4 ? indexToSuit(curLeadSuitCode) : null,
        plays: curPlays,
      },
      timeBudgetMs,
    });
  }

  return { rules, requests };
}

function encodeBatchResponseBinary(entries) {
  const buf = Buffer.alloc(6 + entries.length * 4);
  buf[0] = MAGIC_RES_0;
  buf[1] = MAGIC_RES_1;
  buf[2] = WIRE_VERSION;
  buf[3] = 0;
  buf.writeUInt16BE(entries.length, 4);

  let offset = 6;
  for (const { reqIndex, action } of entries) {
    buf.writeUInt16BE(reqIndex, offset);
    offset += 2;
    switch (action.type) {
      case 'PASS':
        buf[offset++] = 0 << 5;
        buf[offset++] = 0;
        break;
      case 'ORDER_UP':
        buf[offset++] = (1 << 5) | (action.alone ? 1 << 4 : 0);
        buf[offset++] = 0;
        break;
      case 'CALL_TRUMP':
        buf[offset++] = (2 << 5) | (action.alone ? 1 << 4 : 0) | (suitToIndex(action.suit) << 2);
        buf[offset++] = 0;
        break;
      case 'DISCARD':
        buf[offset++] = 3 << 5;
        buf[offset++] = cardToId(action.card);
        break;
      case 'PLAY_CARD':
        buf[offset++] = 4 << 5;
        buf[offset++] = cardToId(action.card);
        break;
      default:
        throw new Error(`Unknown action type for binary response: ${action && action.type}`);
    }
  }
  return buf;
}

module.exports = {
  encodeCompactAction,
  decodeCompactAction,
  decodeCompactBatchRequest,
  encodeCompactBatchResponse,
  isBinaryBatchRequest,
  decodeBatchBinary,
  encodeBatchResponseBinary,
};
