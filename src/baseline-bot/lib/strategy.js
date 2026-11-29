/*
 * MIT License
 *
 * Example rule-based heuristic Euchre bot strategy.
 * Replace `chooseAction(request)` with your own AI, MCTS, or neural network!
 */

'use strict';

const {
  LEFT_BOWER_SUIT,
  SEATS,
  SUITS,
  cardRank,
  cardSuit,
  computeLegalActions,
  effectiveSuit,
  isLeftBower,
  isRightBower,
  partnerSeat,
  seatToIndex,
  trickCardStrength,
} = require('./rules');

/**
 * Bounded LRU + TTL per-game read tracker keyed by opaque `request.gameId`.
 * Demonstrates how stateful bots can track partner & opponent bidding tendencies
 * and hand outcomes across hands of a single game without leaking memory across
 * 1,000+ game tournament runs.
 */
class GameReadTracker {
  constructor(options = {}) {
    this.maxGames = options.maxGames || 512;
    this.ttlMs = options.ttlMs || 10 * 60 * 1000;
    this.games = new Map();
  }

  observe(request) {
    const gid = request && request.gameId;
    if (!gid) return null;

    const now = Date.now();
    let state = this.games.get(gid);
    if (state) {
      // Refresh LRU position
      this.games.delete(gid);
      this.games.set(gid, state);
      state.lastSeenMs = now;
    } else {
      state = {
        gameId: gid,
        lastSeenMs: now,
        lastHandNumber: 0,
        lastScores: { NS: 0, EW: 0 },
        lastMaker: null,
        seats: Object.fromEntries(
          SEATS.map((s) => [s, { calls: 0, loners: 0, passes: 0, euchred: 0, marches: 0 }])
        ),
        seenBidKeys: new Set(),
        recordedLastHands: new Set(),
      };
      this.games.set(gid, state);
      this.evictIfNeeded(now);
    }

    // Protocol v1.1: record exact previous-hand summary once per handNumber
    if (request.lastHand && typeof request.lastHand === 'object') {
      this._recordLastHand(state, request.lastHand);
    }

    const hn = Number(request.handNumber) || 1;
    const scores = request.scores || { NS: 0, EW: 0 };

    // Detect hand transition -> fallback to v1.0 score-delta attribution if lastHand was not provided
    if (hn > state.lastHandNumber) {
      if (
        !request.lastHand &&
        state.lastHandNumber > 0 &&
        !state.recordedLastHands.has(state.lastHandNumber) &&
        state.lastMaker &&
        state.seats[state.lastMaker]
      ) {
        const makerIsNS = state.lastMaker === 'N' || state.lastMaker === 'S';
        const deltaNS = (scores.NS || 0) - (state.lastScores.NS || 0);
        const deltaEW = (scores.EW || 0) - (state.lastScores.EW || 0);
        const makerDelta = makerIsNS ? deltaNS : deltaEW;
        const oppDelta = makerIsNS ? deltaEW : deltaNS;
        if (oppDelta >= 2) {
          state.seats[state.lastMaker].euchred++;
        } else if (makerDelta >= 2) {
          state.seats[state.lastMaker].marches++;
        }
      }
      state.lastHandNumber = hn;
      state.lastScores = { NS: scores.NS || 0, EW: scores.EW || 0 };
      state.lastMaker = null;
      state.seenBidKeys.clear();
    }

    // Record public bidHistory actions once per (handNumber, bidIndex)
    if (Array.isArray(request.bidHistory)) {
      request.bidHistory.forEach((b, idx) => {
        const key = `${hn}:${idx}`;
        if (state.seenBidKeys.has(key)) return;
        state.seenBidKeys.add(key);
        const seatStats = state.seats[b.seat];
        if (!seatStats) return;
        if (b.action === 'PASS') {
          seatStats.passes++;
        } else if (b.action === 'ORDER_UP' || b.action === 'CALL_TRUMP') {
          seatStats.calls++;
          if (b.alone) seatStats.loners++;
          state.lastMaker = b.seat;
        }
      });
    }
    if (request.maker) {
      state.lastMaker = request.maker;
    }

    return state;
  }

  _recordLastHand(state, lh) {
    const lhNum = Number(lh.handNumber);
    if (!Number.isFinite(lhNum) || lhNum <= 0 || state.recordedLastHands.has(lhNum)) {
      return;
    }
    state.recordedLastHands.add(lhNum);

    if (Array.isArray(lh.bidHistory)) {
      lh.bidHistory.forEach((b, idx) => {
        const key = `${lhNum}:${idx}`;
        if (state.seenBidKeys.has(key)) return;
        state.seenBidKeys.add(key);
        const seatStats = state.seats[b.seat];
        if (!seatStats) return;
        if (b.action === 'PASS') {
          seatStats.passes++;
        } else if (b.action === 'ORDER_UP' || b.action === 'CALL_TRUMP') {
          seatStats.calls++;
          if (b.alone) seatStats.loners++;
        }
      });
    }

    if (!lh.passedOut && lh.maker && state.seats[lh.maker] && lh.pointsAwarded) {
      const makerIsNS = lh.maker === 'N' || lh.maker === 'S';
      const makerPts = makerIsNS ? (lh.pointsAwarded.NS || 0) : (lh.pointsAwarded.EW || 0);
      const oppPts = makerIsNS ? (lh.pointsAwarded.EW || 0) : (lh.pointsAwarded.NS || 0);
      if (oppPts >= 2) {
        state.seats[lh.maker].euchred++;
      } else if (makerPts >= 2) {
        state.seats[lh.maker].marches++;
      }
    }
  }

  observeGameEnd(event) {
    if (!event || !event.gameId) return null;
    const now = Date.now();
    let state = this.games.get(event.gameId);
    if (!state) {
      state = {
        gameId: event.gameId,
        lastSeenMs: now,
        lastHandNumber: Number(event.handsPlayed) || 0,
        lastScores: event.finalScores || { NS: 0, EW: 0 },
        lastMaker: null,
        seats: Object.fromEntries(
          SEATS.map((s) => [s, { calls: 0, loners: 0, passes: 0, euchred: 0, marches: 0 }])
        ),
        seenBidKeys: new Set(),
        recordedLastHands: new Set(),
      };
      this.games.set(event.gameId, state);
      this.evictIfNeeded(now);
    } else {
      state.lastSeenMs = now;
    }
    if (event.lastHand && typeof event.lastHand === 'object') {
      this._recordLastHand(state, event.lastHand);
    }
    state.finished = true;
    state.finalScores = event.finalScores || state.lastScores;
    state.winner = event.winner || null;
    return state;
  }

  getGameState(gameId) {
    return this.games.get(gameId) || null;
  }

  evictIfNeeded(now = Date.now()) {
    for (const [k, v] of this.games.entries()) {
      if (now - v.lastSeenMs > this.ttlMs || this.games.size > this.maxGames) {
        this.games.delete(k);
      } else {
        break;
      }
    }
  }
}

const defaultReadTracker = new GameReadTracker();

/**
 * Main decision entry point. Always returns a guaranteed-legal BotAction.
 * TODO: Update this with your own logic
 *
 * @param {object} request - Normalized DecisionRequest
 * @returns {object} BotAction
 */
function chooseAction(request) {
  // Update per-game reads (keyed by opaque request.gameId & request.handNumber).
  // Customize your own bidding/play thresholds using `gameReads.seats[seat]`.
  defaultReadTracker.observe(request);

  const legal = Array.isArray(request.legalActions) && request.legalActions.length > 0
    ? request.legalActions
    : computeLegalActions(request);

  switch (request.decisionType) {
    case 'BID_ROUND_1':
      return decideBidRound1(request, legal);
    case 'BID_ROUND_2':
      return decideBidRound2(request, legal);
    case 'DISCARD':
      return decideDiscard(request);
    case 'PLAY_CARD':
      return decidePlayCard(request, legal);
    default:
      throw new Error(`Unsupported decisionType: ${request.decisionType}`);
  }
}

function getNumberOfSuit(hand, suit) {
  return hand.filter((c) => effectiveSuit(c, suit) === suit).length;
}

function evaluateSuitStrength(hand, trump) {
  let score = 0;
  let trumpCount = 0;
  let hasRight = false;
  let hasLeft = false;
  const offSuits = new Set();

  for (const card of hand) {
    if (isRightBower(card, trump)) {
      score += 4.6;
      trumpCount++;
      hasRight = true;
    } else if (isLeftBower(card, trump)) {
      score += 3.6;
      trumpCount++;
      hasLeft = true;
    } else if (effectiveSuit(card, trump) === trump) {
      trumpCount++;
      const r = cardRank(card);
      if (r === 'A') score += 2.7;
      else if (r === 'K') score += 2.1;
      else if (r === 'Q') score += 1.6;
      else if (r === 'T') score += 1.25;
      else score += 1.05;
    } else {
      offSuits.add(effectiveSuit(card, trump));
      const r = cardRank(card);
      if (r === 'A') score += 1.45;
      else if (r === 'K') score += 0.35;
    }
  }

  // Reward off-suit voids when holding at least 2 trumps
  const voidCount = 3 - offSuits.size;
  if (trumpCount >= 2) {
    score += voidCount * 0.65;
  }

  return { score, trumpCount, hasRight, hasLeft };
}

function pickWeakestDiscard(cards, trump) {
  const suitCounts = { s: 0, h: 0, c: 0, d: 0 };
  for (const c of cards) {
    suitCounts[effectiveSuit(c, trump)]++;
  }

  let worstCard = cards[0];
  let worstValue = Infinity;
  for (const card of cards) {
    const eff = effectiveSuit(card, trump);
    let val;
    if (eff === trump) {
      val = 100 + trickCardStrength(card, trump, trump);
    } else {
      const r = cardRank(card);
      const rankVal = r === 'A' ? 30 : r === 'K' ? 12 : r === 'Q' ? 8 : r === 'J' ? 6 : r === 'T' ? 4 : 2;
      // Prefer creating a void by dropping a non-Ace singleton
      const voidBonus = suitCounts[eff] === 1 && r !== 'A' ? -4 : 0;
      val = rankVal + voidBonus;
    }
    if (val < worstValue) {
      worstValue = val;
      worstCard = card;
    }
  }
  return worstCard;
}

function lowestValueCard(cards, trump, leadSuit) {
  return [...cards].sort((a, b) => {
    const aTrump = effectiveSuit(a, trump) === trump ? 1 : 0;
    const bTrump = effectiveSuit(b, trump) === trump ? 1 : 0;
    if (aTrump !== bTrump) return aTrump - bTrump;
    return trickCardStrength(a, trump, leadSuit) - trickCardStrength(b, trump, leadSuit);
  })[0];
}

function decideBidRound1(request, legal) {
  const upSuit = cardSuit(request.upcard);
  const isDealer = request.seat === request.dealer;
  const isSeat3 = (seatToIndex(request.seat) + 1) % 4 === (seatToIndex(request.dealer) % 4);
  const isSeat1 = (seatToIndex(request.seat) + 3) % 4 === (seatToIndex(request.dealer) % 4);
  const isPartnerOfDealer = request.seat === partnerSeat(request.dealer);

  let effectiveHand = request.hand;
  if (isDealer) {
    const sixCards = [...request.hand, request.upcard];
    const drop = pickWeakestDiscard(sixCards, upSuit);
    const dropIdx = sixCards.indexOf(drop);
    effectiveHand = sixCards.filter((_, i) => i !== dropIdx);
  }

  const evalRes = evaluateSuitStrength(effectiveHand, upSuit);
  const evalNext = evaluateSuitStrength(effectiveHand, LEFT_BOWER_SUIT[upSuit]);
  if (isSeat1 && evalNext.score > evalRes.score) {
    return { type: 'PASS' };
  }
  let adjusted = evalRes.score;

  const upIsBower = isRightBower(request.upcard, upSuit);
  if (!isDealer) {
    if (isPartnerOfDealer) {
      adjusted += upIsBower ? 2.2 : 1.1;
    } else {
      adjusted -= upIsBower ? 2.2 : 0.9;
    }
  }

  const lonerAllowed = legal.some((a) => a.type === 'ORDER_UP' && a.alone);
  const nonLonerAllowed = legal.some((a) => a.type === 'ORDER_UP' && !a.alone);

  if (
    lonerAllowed &&
    evalRes.trumpCount >= 3 &&
    evalRes.hasRight &&
    adjusted >= (isDealer ? 11.2 : isSeat3 ? 13 : 11.8)
  ) {
    return { type: 'ORDER_UP', alone: true };
  }

  const threshold = isDealer ? 6.8 : isPartnerOfDealer ? 7.2 : isSeat3 ? 10 : 7.8;
  if (adjusted >= threshold) {
    if (nonLonerAllowed) return { type: 'ORDER_UP', alone: false };
    if (lonerAllowed && adjusted >= 9.5) return { type: 'ORDER_UP', alone: true };
  }

  return { type: 'PASS' };
}

function decideBidRound2(request, legal) {
  const turnedDownSuit = cardSuit(request.upcard);
  let bestSuit = null;
  let bestEval = { score: -Infinity, trumpCount: 0, hasRight: false, hasLeft: false };
  const isSeat1 = (seatToIndex(request.seat) + 3) % 4 === (seatToIndex(request.dealer) % 4);

  for (const suit of SUITS) {
    if (suit === turnedDownSuit) continue;
    const ev = evaluateSuitStrength(request.hand, suit);
    if (ev.score > bestEval.score) {
      bestEval = ev;
      bestSuit = suit;
    }
  }

  const canPass = legal.some((a) => a.type === 'PASS');
  const chosenSuit = bestSuit || SUITS.find((s) => s !== turnedDownSuit);

  if (bestEval.trumpCount >= 3 && bestEval.hasRight && bestEval.score >= 11.4) {
    return { type: 'CALL_TRUMP', suit: chosenSuit, alone: true };
  }

  if (isSeat1) {
    const nextSuit = LEFT_BOWER_SUIT[turnedDownSuit];
    if (bestSuit === nextSuit) {
      return { type: 'CALL_TRUMP', suit: nextSuit, alone: false };
    }

    if (getNumberOfSuit(request.hand, nextSuit) > 1) {
      return { type: 'CALL_TRUMP', suit: nextSuit, alone: false };
    }
  }

  if (!canPass || bestEval.score >= 6.9) {
    return { type: 'CALL_TRUMP', suit: chosenSuit, alone: false };
  }

  return { type: 'PASS' };
}

function decideDiscard(request) {
  const trump = request.trump || cardSuit(request.upcard);
  return { type: 'DISCARD', card: pickWeakestDiscard(request.hand, trump) };
}

function decidePlayCard(request, legal) {
  const trump = request.trump;
  const playableCards = legal
    .filter((a) => a.type === 'PLAY_CARD')
    .map((a) => a.card);

  if (playableCards.length === 1) {
    return { type: 'PLAY_CARD', card: playableCards[0] };
  }

  const plays = (request.currentTrick && request.currentTrick.plays) || [];
  const myPartner = partnerSeat(request.seat);
  const isMakerTeam = request.maker === request.seat || request.maker === myPartner;

  // Leading a trick
  if (plays.length === 0) {
    if (isMakerTeam) {
      const right = playableCards.find((c) => isRightBower(c, trump));
      if (right) return { type: 'PLAY_CARD', card: right };

      if (playableCards.length === 5 && getNumberOfSuit(playableCards, trump) > 0) {
        const sortedTrump = [...playableCards].sort(
          (a, b) => trickCardStrength(b, trump, trump) - trickCardStrength(a, trump, trump)
        );
        return { type: 'PLAY_CARD', card: sortedTrump[0] };
      }
    }

    const offAce = playableCards.find(
      (c) => effectiveSuit(c, trump) !== trump && cardRank(c) === 'A'
    );
    if (offAce) return { type: 'PLAY_CARD', card: offAce };

    const nonTrumps = playableCards.filter((c) => effectiveSuit(c, trump) !== trump);
    if (nonTrumps.length > 0) {
      nonTrumps.sort(
        (a, b) =>
          trickCardStrength(b, trump, effectiveSuit(b, trump)) -
          trickCardStrength(a, trump, effectiveSuit(a, trump))
      );
      return { type: 'PLAY_CARD', card: nonTrumps[0] };
    }

    const sortedTrump = [...playableCards].sort(
      (a, b) => trickCardStrength(b, trump, trump) - trickCardStrength(a, trump, trump)
    );
    return { type: 'PLAY_CARD', card: sortedTrump[0] };
  }

  // Following on a trick
  const leadSuit = request.currentTrick.leadSuit;
  let currentBestStrength = -1;
  let currentWinnerSeat = plays[0].seat;
  for (const p of plays) {
    const s = trickCardStrength(p.card, trump, leadSuit);
    if (s > currentBestStrength) {
      currentBestStrength = s;
      currentWinnerSeat = p.seat;
    }
  }

  const partnerIsWinning = currentWinnerSeat === myPartner;
  const isLastToPlay = plays.length === (request.goingAlone ? 2 : 3);

  // Duck if partner already has the trick locked up
  if (partnerIsWinning && (isLastToPlay || currentBestStrength >= 94)) {
    return { type: 'PLAY_CARD', card: lowestValueCard(playableCards, trump, leadSuit) };
  }

  // Otherwise win with the cheapest winning card
  const winners = playableCards
    .filter((c) => trickCardStrength(c, trump, leadSuit) > currentBestStrength)
    .sort((a, b) => trickCardStrength(a, trump, leadSuit) - trickCardStrength(b, trump, leadSuit));

  if (winners.length > 0) {
    return { type: 'PLAY_CARD', card: winners[0] };
  }

  // Cannot win: slough lowest-value card
  return { type: 'PLAY_CARD', card: lowestValueCard(playableCards, trump, leadSuit) };
}

module.exports = {
  chooseAction,
  evaluateSuitStrength,
  GameReadTracker,
  defaultReadTracker,
};
