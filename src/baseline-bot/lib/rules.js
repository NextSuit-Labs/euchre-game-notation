/*
 * MIT License
 *
 * Self-contained Euchre rules, canonical 24-card deck (matching euchre-game-notation),
 * bower/trump helpers, and legal action enumeration for Bot Arena Protocol v1.0.
 */

'use strict';

const PROTOCOL_VERSION = '1.1';

/** Canonical seat order (indices 0..3) */
const SEATS = Object.freeze(['N', 'E', 'S', 'W']);
const SEAT_TO_INDEX = Object.freeze({ N: 0, E: 1, S: 2, W: 3 });

/** Canonical suit order (indices 0..3) matching euchre-game-notation SUITS */
const SUITS = Object.freeze(['s', 'h', 'c', 'd']);
const SUIT_TO_INDEX = Object.freeze({ s: 0, h: 1, c: 2, d: 3 });

/** Same-color partner suit for Left Bower determination */
const LEFT_BOWER_SUIT = Object.freeze({
  s: 'c',
  c: 's',
  h: 'd',
  d: 'h',
});

/**
 * Canonical 24-card deck order (indices 0..23), identical to euchre-game-notation STANDARD_DECK:
 * 9s, 9h, 9c, 9d, Ts, Th, Tc, Td, Js, Jh, Jc, Jd, Qs, Qh, Qc, Qd, Ks, Kh, Kc, Kd, As, Ah, Ac, Ad
 */
const DECK_24 = Object.freeze([
  '9s', '9h', '9c', '9d',
  'Ts', 'Th', 'Tc', 'Td',
  'Js', 'Jh', 'Jc', 'Jd',
  'Qs', 'Qh', 'Qc', 'Qd',
  'Ks', 'Kh', 'Kc', 'Kd',
  'As', 'Ah', 'Ac', 'Ad',
]);

const CARD_TO_ID = new Map();
DECK_24.forEach((card, idx) => {
  CARD_TO_ID.set(card, idx);
  CARD_TO_ID.set(card.toUpperCase(), idx);
  CARD_TO_ID.set(card.toLowerCase(), idx);
});

const NON_TRUMP_RANK_VALUE = Object.freeze({
  '9': 49,
  T: 50,
  J: 51,
  Q: 52,
  K: 53,
  A: 54,
});

const TRUMP_RANK_VALUE = Object.freeze({
  '9': 89,
  T: 90,
  Q: 92,
  K: 93,
  A: 94,
});

function seatToIndex(seat) {
  const idx = SEAT_TO_INDEX[seat];
  if (idx === undefined) throw new Error(`Invalid seat: ${seat}`);
  return idx;
}

function indexToSeat(index) {
  return SEATS[((index % 4) + 4) % 4];
}

function partnerSeat(seat) {
  return indexToSeat(seatToIndex(seat) + 2);
}

function suitToIndex(suit) {
  const idx = SUIT_TO_INDEX[suit];
  if (idx === undefined) throw new Error(`Invalid suit: ${suit}`);
  return idx;
}

function indexToSuit(index) {
  const suit = SUITS[index];
  if (!suit) throw new Error(`Invalid suit index: ${index}`);
  return suit;
}

function cardToId(card) {
  const id = CARD_TO_ID.get(card);
  if (id === undefined) throw new Error(`Invalid card code: "${card}"`);
  return id;
}

function idToCard(id) {
  if (!Number.isInteger(id) || id < 0 || id >= DECK_24.length) {
    throw new Error(`Invalid card id: ${id}`);
  }
  return DECK_24[id];
}

function cardRank(card) {
  return card[0];
}

function cardSuit(card) {
  return card[1];
}

function isRightBower(card, trump) {
  return card[0] === 'J' && card[1] === trump;
}

function isLeftBower(card, trump) {
  return card[0] === 'J' && card[1] === LEFT_BOWER_SUIT[trump];
}

/**
 * Effective suit of a card given trump (Left Bower counts as trump suit).
 */
function effectiveSuit(card, trump) {
  if (trump && isLeftBower(card, trump)) return trump;
  return card[1];
}

/**
 * Numeric trick strength of a card given trump and leadSuit.
 * Matches euchre-game-notation getCardValue:
 *   Right Bower = 100, Left Bower = 99, Trump A..9 = 94..89, Led suit A..9 = 54..49, Off-suit = 0.
 */
function trickCardStrength(card, trump, leadSuit) {
  if (isRightBower(card, trump)) return 100;
  if (isLeftBower(card, trump)) return 99;
  const eff = effectiveSuit(card, trump);
  if (eff === trump) return TRUMP_RANK_VALUE[card[0]] || 89;
  if (eff === leadSuit) return NON_TRUMP_RANK_VALUE[card[0]] || 49;
  return 0;
}

/**
 * Enumerates all legal actions in canonical deterministic order for any decision phase.
 * Used automatically when the Arena omits `legalActions` (e.g. binary mode or `omitLegalActions: true`).
 */
function computeLegalActions(request) {
  const { decisionType, rules, seat, dealer, hand, upcard, trump, currentTrick } = request;
  const effRules = rules || { targetScore: 10, stickTheDealer: true, canadianLoner: false, defendAlone: false };

  if (decisionType === 'BID_ROUND_1') {
    const actions = [{ type: 'PASS' }];
    const isPartnerOrderingDealer = Boolean(effRules.canadianLoner) && seat === partnerSeat(dealer);
    if (isPartnerOrderingDealer) {
      actions.push({ type: 'ORDER_UP', alone: true });
    } else {
      actions.push({ type: 'ORDER_UP', alone: false });
      actions.push({ type: 'ORDER_UP', alone: true });
    }
    return actions;
  }

  if (decisionType === 'BID_ROUND_2') {
    const actions = [];
    const mustCall = Boolean(effRules.stickTheDealer) && seat === dealer;
    if (!mustCall) {
      actions.push({ type: 'PASS' });
    }
    const turnedDownSuit = cardSuit(upcard);
    for (const suit of SUITS) {
      if (suit === turnedDownSuit) continue;
      actions.push({ type: 'CALL_TRUMP', suit, alone: false });
      actions.push({ type: 'CALL_TRUMP', suit, alone: true });
    }
    return actions;
  }

  if (decisionType === 'DISCARD') {
    return hand.map((card) => ({ type: 'DISCARD', card }));
  }

  // PLAY_CARD
  if (!trump) {
    throw new Error('Cannot compute legal PLAY_CARD actions without trump suit.');
  }

  const leadSuit = currentTrick && currentTrick.leadSuit ? currentTrick.leadSuit : null;
  if (!leadSuit) {
    return hand.map((card) => ({ type: 'PLAY_CARD', card }));
  }

  const followCards = hand.filter((card) => effectiveSuit(card, trump) === leadSuit);
  const playable = followCards.length > 0 ? followCards : hand;
  return playable.map((card) => ({ type: 'PLAY_CARD', card }));
}

module.exports = {
  PROTOCOL_VERSION,
  SEATS,
  SUITS,
  DECK_24,
  LEFT_BOWER_SUIT,
  seatToIndex,
  indexToSeat,
  partnerSeat,
  suitToIndex,
  indexToSuit,
  cardToId,
  idToCard,
  cardRank,
  cardSuit,
  isRightBower,
  isLeftBower,
  effectiveSuit,
  trickCardStrength,
  computeLegalActions,
};
