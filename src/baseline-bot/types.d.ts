/*
 * MIT License
 *
 * Zero-dependency TypeScript declarations for Euchre Bot Arena Protocol v1.0
 * and the baseline-bot server template.
 */

import type * as http from 'http';

/** Canonical table seat: North, East, South, West (N/S vs E/W). */
export type Seat = 'N' | 'E' | 'S' | 'W';

/** Canonical lowercase suit code matching euchre-game-notation. */
export type Suit = 's' | 'h' | 'c' | 'd';

/** Canonical 2-character card code (rank 9/T/J/Q/K/A + lowercase suit). */
export type Card =
  | '9s' | '9h' | '9c' | '9d'
  | 'Ts' | 'Th' | 'Tc' | 'Td'
  | 'Js' | 'Jh' | 'Jc' | 'Jd'
  | 'Qs' | 'Qh' | 'Qc' | 'Qd'
  | 'Ks' | 'Kh' | 'Kc' | 'Kd'
  | 'As' | 'Ah' | 'Ac' | 'Ad';

export type DecisionType = 'BID_ROUND_1' | 'BID_ROUND_2' | 'DISCARD' | 'PLAY_CARD';

export interface GameRules {
  /** Target score to win the game (typically 10). 0 in fixed-hand games, which end after `fixedHands` hands. */
  targetScore: number;
  /** Hands per game in Fixed-Hand Duplicate and Progressive events. Absent in games to a score. */
  fixedHands?: number;
  /** If true, the dealer cannot pass in Round 2. */
  stickTheDealer: boolean;
  /** If true, ordering up your partner (the dealer) in Round 1 forces going alone. */
  canadianLoner: boolean;
  /**
   * Present on the wire for forward compatibility.
   * Note: Protocol v1.0 does not yet define a separate DEFEND_ALONE decision phase.
   */
  defendAlone: boolean;
}

export interface Scores {
  NS: number;
  EW: number;
}

export interface BidHistoryEntry {
  seat: Seat;
  round: 1 | 2;
  action: 'PASS' | 'ORDER_UP' | 'CALL_TRUMP';
  /** Present when action is 'CALL_TRUMP' (or occasionally 'ORDER_UP'). */
  suit?: Suit;
  /** Present when action is 'ORDER_UP' or 'CALL_TRUMP'. */
  alone?: boolean;
}

export interface TrickPlay {
  seat: Seat;
  card: Card;
}

export interface CompletedTrick {
  leader: Seat;
  winner: Seat;
  plays: TrickPlay[];
}

export interface CurrentTrick {
  leader: Seat;
  /** Effective suit of the first card led in this trick, or null if leading. */
  leadSuit: Suit | null;
  plays: TrickPlay[];
}

export interface PassAction {
  type: 'PASS';
}

export interface OrderUpAction {
  type: 'ORDER_UP';
  alone: boolean;
}

export interface CallTrumpAction {
  type: 'CALL_TRUMP';
  suit: Suit;
  alone: boolean;
}

export interface DiscardAction {
  type: 'DISCARD';
  card: Card;
}

export interface PlayCardAction {
  type: 'PLAY_CARD';
  card: Card;
}

/** Union of all legal action objects returned by decideFn / decideBatchFn. */
export type BotAction =
  | PassAction
  | OrderUpAction
  | CallTrumpAction
  | DiscardAction
  | PlayCardAction;

export interface LastHandSummary {
  handNumber: number;
  dealer: Seat;
  upcard: Card;
  ownDiscard: Card | null;
  trump: Suit | null;
  maker: Seat | null;
  goingAlone: boolean;
  sittingOutSeat: Seat | null;
  passedOut: boolean;
  bidHistory: BidHistoryEntry[];
  completedTricks: CompletedTrick[];
  tricksWon: Scores;
  pointsAwarded: Scores;
}

export interface GameEndEvent {
  protocolVersion: string;
  event: 'GAME_END';
  gameId: string;
  seat: Seat;
  finalScores: Scores;
  winner: 'NS' | 'EW' | 'TIE';
  forfeitedBy: Seat | null;
  handsPlayed: number;
  lastHand: LastHandSummary | null;
}

/**
 * Normalized decision request passed to `chooseAction` / `decideFn` / `decideBatchFn`
 * regardless of whether the Arena sent Standard JSON, Compact JSON, or Binary EB/ER.
 */
export interface DecisionRequest {
  protocolVersion: string;
  requestId: string;
  /** Present on Binary EB/ER batch requests. */
  reqIndex?: number;
  /** Opaque per-game identifier (safe key for in-game opponent/partner reads). */
  gameId: string;
  /** 1-based hand number within the game. */
  handNumber: number;
  decisionType: DecisionType;
  rules: GameRules;
  /** Seat currently making the decision ('N' | 'E' | 'S' | 'W'). */
  seat: Seat;
  /** Dealer seat for the current hand ('N' | 'E' | 'S' | 'W'). */
  dealer: Seat;
  scores: Scores;
  /**
   * Cards currently held by `seat`.
   * Contains 5 cards during bidding, 6 cards during DISCARD (including the picked-up upcard),
   * and 1..5 cards during PLAY_CARD.
   */
  hand: Card[];
  /** Card turned up for Round 1 bidding. */
  upcard: Card;
  /** Card this seat discarded earlier in the hand (only visible to the dealer), or null. */
  ownDiscard: Card | null;
  /** Active trump suit once determined, or null during bidding. */
  trump: Suit | null;
  /** Seat that called trump, or null during bidding. */
  maker: Seat | null;
  goingAlone: boolean;
  /** Seat sitting out during a loner hand, or null. */
  sittingOutSeat: Seat | null;
  bidHistory: BidHistoryEntry[];
  completedTricks: CompletedTrick[];
  currentTrick: CurrentTrick;
  /**
   * Optional list of legal actions. Omitted in Binary mode or when `omitLegalActions: true`
   * is negotiated; call `computeLegalActions(request)` from `./lib/rules` to enumerate them.
   */
  legalActions?: BotAction[];
  /** Per-decision time budget in milliseconds (e.g. 1000ms in Ranked Play). */
  timeBudgetMs: number;
  /** Protocol v1.1: completed public summary of the previous hand, or null on Hand 1 / v1.0. */
  lastHand?: LastHandSummary | null;
}

export interface BotIdentity {
  name?: string;
  version?: string;
  author?: string;
  language?: string;
}

export interface ActiveTournamentRun {
  runId: string;
  runName: string;
  format: string;
  division: string | null;
  rules: GameRules | null;
  totalGamesForBot: number;
  expectedMaxDecisions: number;
  decisionsServed: number;
  expiresAt: string | null;
}

export interface PrevDispatchTiming {
  /** Signed surplus in ms (`budgetMs - elapsedMs`). Negative if the previous reply ran over the advertised budget. */
  surplusMs: number;
  /** Advertised deadline in ms of the previous dispatch. */
  budgetMs: number;
  /** True if the previous dispatch timed out on the Arena server. */
  timedOut: boolean;
}

export interface DecideContext {
  /**
   * Whole-request hard deadline in milliseconds parsed from the `X-Arena-Timeout-Ms` header
   * (1,000 ms for `/v1/decide`; `min(8,000, 1,000 + batchSize * 25)` ms for `/v1/decide-batch`),
   * or `undefined` if the header was not sent.
   */
  arenaTimeoutMs?: number;
  /**
   * Active tournament run ID parsed from the `X-Arena-Run-Id` header (or latest
   * `/v1/tournament-start` session when the header is omitted).
   */
  runId?: string;
  /**
   * Server-observed timing feedback from the previous `/v1/decide` or `/v1/decide-batch`
   * dispatch in the current run (`X-Arena-Prev-*` headers), or `null` on the first dispatch.
   */
  prevTiming?: PrevDispatchTiming | null;
  /**
   * Matching tournament metadata from `POST /v1/tournament-start` (including `format`,
   * `division`, and `rules`), or `null` if no handshake was received for this `runId`.
   */
  run?: ActiveTournamentRun | null;
}

export type DecideFn = (
  request: DecisionRequest,
  context?: DecideContext
) => BotAction | Promise<BotAction>;
export type DecideBatchFn = (
  requests: DecisionRequest[],
  context?: DecideContext
) => BotAction[] | Promise<BotAction[]>;
export type OnGameEndFn = (event: GameEndEvent, context?: DecideContext) => void | Promise<void>;

export interface BridgeHandle {
  ready: Promise<void>;
  getStats(): { requestsHandled: number; connected: boolean };
  stop(): void;
}

export interface BotServerInstance extends http.Server {
  /** Present when started with `tunnel: true` (after the local HTTP server binds). */
  bridge?: BridgeHandle;
  /** Resolves once the initial outbound WSS tunnel handshake succeeds. */
  bridgeReady?: Promise<void>;
}

export interface BotServerOptions {
  hmacSecret?: string;
  allowUnauthenticated?: boolean;
  enforceTournamentBudget?: boolean;
  basePath?: string;
  port?: number;
  host?: string;
  /** Enable outbound Client Tunnel mode via `nextsuit-bridge.cjs` (binds HTTP to 127.0.0.1). */
  tunnel?: boolean;
  /** Registered Bot Arena bot ID (required when `tunnel: true`). */
  botId?: string;
  /** Arena WebSocket tunnel URL (defaults to `wss://arena.nextsuit.org/ws/bot`). */
  wsUrl?: string;
  /** Suppress startup/bridge console logs. */
  quiet?: boolean;
  /** Interval in ms for logging inter-call turnaround gaps during matches (default `5000`). */
  gapLogIntervalMs?: number;
  /** Aggregate and log WS bytes per decision every N decisions in tunnel mode (default `100`; `0` disables). */
  bytesLogEveryNDecisions?: number;
  /** Optional custom log sink for periodic inter-call turnaround and WS bandwidth logs (defaults to `console.log`). */
  logger?: (message: string) => void;
  /** Protocol version to advertise in `/v1/health` (defaults to `'1.1'`). */
  protocolVersion?: '1.0' | '1.1';
  /** Advertise Protocol v1.1 `lastHandSummary` capability (default `true` when `protocolVersion === '1.1'`). */
  lastHandSummary?: boolean;
  /** Advertise Protocol v1.1 `gameEndCallback` capability (default `true` when `protocolVersion === '1.1'`). */
  gameEndCallback?: boolean;
  /** Optional handler invoked on `POST /v1/game-end` (defaults to `GameReadTracker.observeGameEnd`). */
  onGameEnd?: OnGameEndFn;
  /** Directory for persisted game-end JSON snapshots (defaults to `./data`). */
  dataDir?: string;
  /** Persist every Nth `/v1/game-end` callback to `dataDir` (defaults to `10`; `0` disables). */
  persistEveryNGames?: number;
  bot?: BotIdentity;
  /** Single-decision handler (sync or async). Defaults to `lib/strategy.js#chooseAction`. */
  decideFn?: DecideFn;
  /**
   * Optional batch-decision handler (sync or async) invoked by `POST /v1/decide-batch`.
   * Must return an array of `BotAction` with the same length and order as `requests`.
   * Ideal for batched GPU/ONNX/Python inference.
   */
  decideBatchFn?: DecideBatchFn;
}

export function createBotServer(options?: BotServerOptions): http.Server;
export function startServer(options?: BotServerOptions): BotServerInstance;
export function verifyArenaSignature(
  secret: string,
  rawBody: Buffer | string,
  timestampHeader: string | string[] | undefined,
  signatureHeader: string | string[] | undefined,
  maxSkewSec?: number
): boolean;
export function loadDotEnv(dir?: string): void;
