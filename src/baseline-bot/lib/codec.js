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
const WIRE_VERSION_V1 = 0x01;
const WIRE_VERSION_V2 = 0x02;

function decodeCompactBidHistory(bh) {
  return (bh || []).map((b) => {
    const entry = {
      seat: indexToSeat(b[0]),
      round: b[1],
      action: CODE_TO_BID_ACTION[b[2]],
    };
    if (b[3] >= 0) entry.suit = indexToSuit(b[3]);
    if (b[2] !== 0) entry.alone = b[4] === 1;
    return entry;
  });
}

function decodeCompactCompletedTricks(ct) {
  return (ct || []).map((t) => ({
    leader: indexToSeat(t[0]),
    winner: indexToSeat(t[1]),
    plays: t[2].map((p) => ({ seat: indexToSeat(p[0]), card: idToCard(p[1]) })),
  }));
}

function decodeCompactLastHand(lh) {
  if (!Array.isArray(lh) || lh.length < 15) return null;
  return {
    handNumber: lh[0],
    dealer: indexToSeat(lh[1]),
    upcard: idToCard(lh[2]),
    ownDiscard: lh[3] >= 0 ? idToCard(lh[3]) : null,
    trump: lh[4] >= 0 ? indexToSuit(lh[4]) : null,
    maker: lh[5] >= 0 ? indexToSeat(lh[5]) : null,
    goingAlone: lh[6] === 1,
    sittingOutSeat: lh[7] >= 0 ? indexToSeat(lh[7]) : null,
    passedOut: lh[8] === 1,
    tricksWon: { NS: lh[9], EW: lh[10] },
    pointsAwarded: { NS: lh[11], EW: lh[12] },
    bidHistory: decodeCompactBidHistory(lh[13]),
    completedTricks: decodeCompactCompletedTricks(lh[14]),
  };
}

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
    ...(payload.fh > 0 ? { fixedHands: payload.fh } : {}),
    stickTheDealer: payload.r[1] === 1,
    canadianLoner: payload.r[2] === 1,
    defendAlone: payload.r[3] === 1,
  };

  const requests = payload.d.map((item) => ({
    protocolVersion: payload.v || PROTOCOL_VERSION,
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
    bidHistory: decodeCompactBidHistory(item.bh),
    completedTricks: decodeCompactCompletedTricks(item.ct),
    currentTrick: {
      leader: indexToSeat(item.tr[0]),
      leadSuit: item.tr[1] >= 0 ? indexToSuit(item.tr[1]) : null,
      plays: (item.tr[2] || []).map((p) => ({ seat: indexToSeat(p[0]), card: idToCard(p[1]) })),
    },
    legalActions: Array.isArray(item.la) ? item.la.map(decodeCompactAction) : undefined,
    timeBudgetMs: item.tb,
    lastHand: Array.isArray(item.lh) ? decodeCompactLastHand(item.lh) : null,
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

function decodeBidHistoryBinary(data, offsetRef, ensureBytes) {
  ensureBytes(1);
  const bidLen = data[offsetRef.offset++];
  ensureBytes(bidLen);
  const bidHistory = [];
  for (let b = 0; b < bidLen; b++) {
    const byte = data[offsetRef.offset++];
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
  return bidHistory;
}

function decodeCompletedTricksBinary(data, offsetRef, ensureBytes) {
  ensureBytes(1);
  const trickLen = data[offsetRef.offset++];
  const completedTricks = [];
  for (let t = 0; t < trickLen; t++) {
    ensureBytes(1);
    const th = data[offsetRef.offset++];
    const leader = indexToSeat((th >> 6) & 0x03);
    const winner = indexToSeat((th >> 4) & 0x03);
    const playCount = th & 0x0f;
    ensureBytes(playCount);
    const plays = [];
    for (let p = 0; p < playCount; p++) {
      const pb = data[offsetRef.offset++];
      plays.push({ seat: indexToSeat((pb >> 6) & 0x03), card: idToCard(pb & 0x3f) });
    }
    completedTricks.push({ leader, winner, plays });
  }
  return completedTricks;
}

function decodeBatchBinary(data) {
  if (!data || data.byteLength < 8 || data[0] !== MAGIC_REQ_0 || data[1] !== MAGIC_REQ_1) {
    throw new Error('Invalid binary batch request header.');
  }
  const wireVersion = data[2];
  if (wireVersion !== WIRE_VERSION_V1 && wireVersion !== WIRE_VERSION_V2) {
    throw new Error(`Unsupported binary wire version: ${wireVersion}`);
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const offsetRef = { offset: 3 };

  const ruleFlags = data[offsetRef.offset++];
  const targetScore = data[offsetRef.offset++];
  const fixedHandsByte = data[offsetRef.offset++];
  const count = view.getUint16(offsetRef.offset, false);
  offsetRef.offset += 2;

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
    if (offsetRef.offset + n > data.byteLength) {
      throw new Error('Truncated binary batch request.');
    }
  };

  for (let i = 0; i < count; i++) {
    ensureBytes(16); // Fixed per-decision header (15 bytes) + handLen (1 byte)
    const reqIndex = view.getUint16(offsetRef.offset, false);
    offsetRef.offset += 2;

    const gameIdUint32 = view.getUint32(offsetRef.offset, false);
    offsetRef.offset += 4;
    const handNumber = data[offsetRef.offset++];

    const ownDiscardByte = data[offsetRef.offset++];
    const meta1 = data[offsetRef.offset++];
    const dtCode = (meta1 >> 6) & 0x03;
    const seatIdx = (meta1 >> 4) & 0x03;
    const dealerIdx = (meta1 >> 2) & 0x03;
    const goingAlone = ((meta1 >> 1) & 0x01) === 1;
    const hasTrump = (meta1 & 0x01) === 1;

    const scoreNS = data[offsetRef.offset++];
    const scoreEW = data[offsetRef.offset++];
    const upcard = idToCard(data[offsetRef.offset++]);

    const meta2 = data[offsetRef.offset++];
    const trumpIdx = (meta2 >> 6) & 0x03;
    const makerIdx = (meta2 >> 3) & 0x07;
    const sittingIdx = meta2 & 0x07;

    const timeBudgetMs = view.getUint16(offsetRef.offset, false);
    offsetRef.offset += 2;

    const handLen = data[offsetRef.offset++];
    ensureBytes(handLen);
    const hand = [];
    for (let h = 0; h < handLen; h++) {
      hand.push(idToCard(data[offsetRef.offset++]));
    }

    const bidHistory = decodeBidHistoryBinary(data, offsetRef, ensureBytes);
    const completedTricks = decodeCompletedTricksBinary(data, offsetRef, ensureBytes);

    ensureBytes(1);
    const curHdr = data[offsetRef.offset++];
    const curLeader = indexToSeat((curHdr >> 6) & 0x03);
    const curLeadSuitCode = (curHdr >> 3) & 0x07;
    const curPlayCount = curHdr & 0x07;
    ensureBytes(curPlayCount);
    const curPlays = [];
    for (let p = 0; p < curPlayCount; p++) {
      const pb = data[offsetRef.offset++];
      curPlays.push({ seat: indexToSeat((pb >> 6) & 0x03), card: idToCard(pb & 0x3f) });
    }

    // Protocol v1.1 (EB v2): optional lastHand block
    let lastHand = null;
    if (wireVersion >= WIRE_VERSION_V2) {
      ensureBytes(1);
      const hasLastHand = data[offsetRef.offset++];
      if (hasLastHand === 0x01) {
        ensureBytes(7);
        const lhHandNumber = data[offsetRef.offset++];
        const lhMeta1 = data[offsetRef.offset++];
        const lhDealerIdx = (lhMeta1 >> 6) & 0x03;
        const lhGoingAlone = ((lhMeta1 >> 5) & 0x01) === 1;
        const lhHasTrump = ((lhMeta1 >> 4) & 0x01) === 1;
        const lhPassedOut = ((lhMeta1 >> 3) & 0x01) === 1;
        const lhUpcard = idToCard(data[offsetRef.offset++]);
        const lhOwnDiscardByte = data[offsetRef.offset++];
        const lhMeta2 = data[offsetRef.offset++];
        const lhTrumpIdx = (lhMeta2 >> 6) & 0x03;
        const lhMakerIdx = (lhMeta2 >> 3) & 0x07;
        const lhSittingIdx = lhMeta2 & 0x07;
        const lhTricksWon = data[offsetRef.offset++];
        const lhPointsAwarded = data[offsetRef.offset++];

        const lhBidHistory = decodeBidHistoryBinary(data, offsetRef, ensureBytes);
        const lhCompletedTricks = decodeCompletedTricksBinary(data, offsetRef, ensureBytes);

        lastHand = {
          handNumber: lhHandNumber > 0 ? lhHandNumber : 1,
          dealer: indexToSeat(lhDealerIdx),
          upcard: lhUpcard,
          ownDiscard: lhOwnDiscardByte < 24 ? idToCard(lhOwnDiscardByte) : null,
          trump: lhHasTrump ? indexToSuit(lhTrumpIdx) : null,
          maker: lhMakerIdx < 4 ? indexToSeat(lhMakerIdx) : null,
          goingAlone: lhGoingAlone,
          sittingOutSeat: lhSittingIdx < 4 ? indexToSeat(lhSittingIdx) : null,
          passedOut: lhPassedOut,
          tricksWon: { NS: (lhTricksWon >> 4) & 0x0f, EW: lhTricksWon & 0x0f },
          pointsAwarded: { NS: (lhPointsAwarded >> 4) & 0x0f, EW: lhPointsAwarded & 0x0f },
          bidHistory: lhBidHistory,
          completedTricks: lhCompletedTricks,
        };
      }
    }

    requests.push({
      protocolVersion: wireVersion >= WIRE_VERSION_V2 ? '1.1' : '1.0',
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
      lastHand,
    });
  }

  return { rules, requests, wireVersion };
}

function encodeBatchResponseBinary(entries) {
  const buf = Buffer.alloc(6 + entries.length * 4);
  buf[0] = MAGIC_RES_0;
  buf[1] = MAGIC_RES_1;
  buf[2] = WIRE_VERSION_V1;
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
