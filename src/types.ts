/*
 * Copyright 2026 Write Words - Make Magic, LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Core TypeScript definitions for Euchre Game Notation (EGN).
 * Maps directly to the EGN schema v1.7 family.
 */

export type Card = string; // Pattern: ^([78N9TJQKAX][SsHhCcDdxtngh]|[LRB])$
export type UpCard = string; // Pattern: ^([78N9TJQKAX][SsHhCcDdxtngh]|[LRB]|B[shdc])$

export type Call = "Pass" | "Order" | "p" | "o" | "s" | "h" | "d" | "c" | "n" | "l" | "x";

export interface CompletionConditions {
  winning_score?: number;
  num_deals?: number;
}

export interface Ruleset extends CompletionConditions {
  std?: boolean;
  min_rank?: number;
  canadian?: boolean;
  loner_lead?: "LEFT_OF_DEALER" | "LEFT_OF_LONER";
  loner_march_score?: number;
  loner_euchred_score?: number;
  defend_alone?: boolean;
  farmers?: boolean;
  partners_best?: boolean;
  go_under?: boolean;
  joker?: boolean;
  num_players?: number;
  allow_no_trump?: boolean;
  fast_break?: boolean;
  four_trick_tokens?: boolean;
  loner_requires_all_tricks?: boolean;
  super_euchre?: boolean;
  allow_low_no_trump?: boolean;
  win_by_two?: boolean;
  maker_must_take_one_more?: boolean;
  dealer_bids_first?: boolean;
}

export interface Metadata {
  gameId?: string;
  title?: string;
  description?: string;
  teamNames?: [string, string];
  players: Player[];
  initialScore: [number, number];
  finalScore?: [number, number];
  date?: string;
  ruleset?: Ruleset;
}

export interface PlayerId {
  id: string;
  source: string;
}

export interface PlayerObject {
  name: string;
  playerIds?: PlayerId[];
}

export type Player = string | PlayerObject;

export interface InitialState {
  dealer: number;
  upCard: UpCard;
  playerCards?: Card[][];
}

export interface CardExchange {
  sender?: number;
  receiver?: number;
  cards: Card[];
}

export type Annotations = Record<number, string[]>;

export interface BiddingPhase {
  phaseNumber?: number;
  type: "EUCHRE_BIDDING";
  calls: Call[];
  isAlone?: boolean;
  aloneDefender?: number; // Seat index of player defending alone, or -1 if none. Only used when ruleset.defend_alone is true.
  discard?: Card;
  cardExchanges?: CardExchange[];
  callAnnotations?: Annotations;
}

export interface TrickPlayPhase {
  phaseNumber?: number;
  type: "TRICK_PLAY";
  tricks: Card[][];
  playAnnotations?: Annotations;
}

export type Phase = BiddingPhase | TrickPlayPhase;

export interface AlternativeLine {
  branchIndex: number;
  phases: Phase[];
}

export interface Deal {
  dealNumber: number;
  initialState: InitialState;
  phases: Phase[];
  alternativeLines?: AlternativeLine[];
}

export interface EgnFile {
  fileType: "Euchre Game Notation";
  version: string;
  metadata: Metadata;
  deals: (Deal | string)[];
}

/**
 * An EgnFile where all deals in the deals array are expanded Deal objects (no base64 strings).
 */
export interface UnpackedEgnFile extends Omit<EgnFile, "deals"> {
  deals: Deal[];
}

/**
 * @deprecated Use {@link EgnFile} instead.
 */
export type EGNFile = EgnFile;