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

import { describe, it, expect } from "@jest/globals";
import {
  determineTrump,
  determineMaker,
  determineIsAlone,
  determineLeadSeat,
  getCardValue,
  getWinnerIndex,
  compileDealSteps,
  calculateDealScoreChange,
  calculateFinalScore,
  validateDealGameplay,
  getSitOutSeats,
  getActivePlayerSeat,
  getEffectiveSuit,
  isGameComplete,
  getUpcardSuit,
  inferPlayerCards,
} from "../src/engine";
import { Deal, EgnFile, Metadata, Ruleset } from "../src/types";

describe("EGN Engine: Alternative Rulesets & Edge Cases", () => {
  describe("1. Loner Lead Variations (loner_lead)", () => {
    // Dealer = 0
    // Seat 1 calls loner (partner = Seat 3 sits out)
    const dealSeat1Loner: Deal = {
      dealNumber: 0,
      initialState: { dealer: 0, upCard: "9s" },
      phases: [
        { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Order"], isAlone: true },
        {
          phaseNumber: 1,
          type: "TRICK_PLAY",
          tricks: [
            ["As", "Ks", "Qs"],
            ["Ah", "Kh", "Qh"],
            ["Ad", "Kd", "Qd"],
            ["Ac", "Kc", "Qc"],
            ["Js", "Jh", "Ts"],
          ],
        },
      ],
    };

    // Dealer = 0
    // Seat 3 calls loner (partner = Seat 1 sits out)
    const dealSeat3Loner: Deal = {
      dealNumber: 0,
      initialState: { dealer: 0, upCard: "9s" },
      phases: [
        { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Pass", "Pass", "Order"], isAlone: true },
        {
          phaseNumber: 1,
          type: "TRICK_PLAY",
          tricks: [
            ["As", "Ks", "Qs"],
            ["Ah", "Kh", "Qh"],
            ["Ad", "Kd", "Qd"],
            ["Ac", "Kc", "Qc"],
            ["Js", "Jh", "Ts"],
          ],
        },
      ],
    };

    it("LEFT_OF_DEALER: starts left of dealer unless partner is sitting out", () => {
      // Seat 1 loner -> left of dealer is Seat 1 (the loner caller himself leads!)
      expect(determineLeadSeat(dealSeat1Loner, "LEFT_OF_DEALER")).toBe(1);

      // Seat 3 loner -> left of dealer is Seat 1, but Seat 1 is sitting out!
      // Lead shifts clockwise to dealer's partner (Seat 2)
      expect(determineLeadSeat(dealSeat3Loner, "LEFT_OF_DEALER")).toBe(2);
    });

    it("LEFT_OF_LONER: starts strictly left of the lone caller", () => {
      // Seat 1 loner -> left of loner is Seat 2
      expect(determineLeadSeat(dealSeat1Loner, "LEFT_OF_LONER")).toBe(2);

      // Seat 3 loner -> left of loner is Seat 0 (the dealer)
      expect(determineLeadSeat(dealSeat3Loner, "LEFT_OF_LONER")).toBe(0);
    });

    it("compiles step-by-step table states with correct lead and sit-outs for both rulesets", () => {
      const metaLeftOfDealer: Metadata = {
        players: ["N", "E", "S", "W"],
        initialScore: [0, 0],
        ruleset: { loner_lead: "LEFT_OF_DEALER" },
      };

      const stepsDealer = compileDealSteps(dealSeat3Loner, metaLeftOfDealer);
      const playStepsDealer = stepsDealer.filter((s) => s.type === "PLAY");
      expect(playStepsDealer.length).toBe(15); // 5 tricks * 3 cards
      expect(playStepsDealer[0].sitOutSeat).toBe(1); // Seat 1 sits out

      const metaLeftOfLoner: Metadata = {
        players: ["N", "E", "S", "W"],
        initialScore: [0, 0],
        ruleset: { loner_lead: "LEFT_OF_LONER" },
      };

      const stepsLoner = compileDealSteps(dealSeat3Loner, metaLeftOfLoner);
      const playStepsLoner = stepsLoner.filter((s) => s.type === "PLAY");
      expect(playStepsLoner[0].sitOutSeat).toBe(1);
    });
  });

  describe("2. Custom Scoring Payouts (loner_march_score & loner_euchred_score)", () => {
    // Deal where Seat 1 (Team 1) goes alone on Spades and sweeps all 5 tricks
    const lonerSweepDeal: Deal = {
      dealNumber: 0,
      initialState: { dealer: 0, upCard: "9s" },
      phases: [
        { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Order"], isAlone: true },
        {
          phaseNumber: 1,
          type: "TRICK_PLAY",
          tricks: [
            ["Js", "9s", "Ts"], // Seat 1 leads Right Bower -> wins
            ["Jh", "Qc", "Kc"], // Left Bower -> wins
            ["As", "Qd", "Kd"], // Ace of trump -> wins
            ["Ks", "Qh", "Kh"], // King of trump -> wins
            ["Qs", "Td", "Ad"], // Queen of trump -> wins (Sweep 5/5)
          ],
        },
      ],
    };

    // Deal where Seat 1 (Team 1) goes alone on Spades, but defenders win 3 tricks (Euchred)
    const lonerEuchredDeal: Deal = {
      dealNumber: 0,
      initialState: { dealer: 0, upCard: "9s" },
      phases: [
        { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Order"], isAlone: true },
        {
          phaseNumber: 1,
          type: "TRICK_PLAY",
          tricks: [
            ["Js", "9s", "Ts"], // Seat 1 wins (Maker = 1)
            ["Jh", "Qc", "Kc"], // Seat 1 wins (Maker = 2)
            ["9h", "Ah", "Kh"], // Seat 1 leads 9h, Seat 2 plays Ah (wins -> Team 0)
            ["Ad", "Kd", "Qd"], // Seat 2 leads Ad (wins -> Team 0)
            ["Ac", "Tc", "Qc"], // Seat 2 leads Ac (wins -> Team 0, 3 tricks -> Euchred!)
          ],
        },
      ],
    };

    it("awards standard 2 points for Loner March by default (2 for non-loner, 4 for loner)", () => {
      const [t0, t1] = calculateDealScoreChange(lonerSweepDeal, { players: ["N", "E", "S", "W"], initialScore: [0, 0] });
      expect(t0).toBe(0);
      expect(t1).toBe(4);
    });

    it("awards custom points for Loner March when loner_march_score is configured", () => {
      const meta5Pts: Metadata = {
        players: ["N", "E", "S", "W"],
        initialScore: [0, 0],
        ruleset: { loner_march_score: 5 },
      };
      const [t0A, t1A] = calculateDealScoreChange(lonerSweepDeal, meta5Pts);
      expect(t1A).toBe(5);

      const meta3Pts: Metadata = {
        players: ["N", "E", "S", "W"],
        initialScore: [0, 0],
        ruleset: { loner_march_score: 3 },
      };
      const [t0B, t1B] = calculateDealScoreChange(lonerSweepDeal, meta3Pts);
      expect(t1B).toBe(3);
    });

    it("awards standard 2 points when defenders euchre a loner by default", () => {
      const [t0, t1] = calculateDealScoreChange(lonerEuchredDeal, { players: ["N", "E", "S", "W"], initialScore: [0, 0] });
      expect(t0).toBe(2); // Defenders (Team 0) receive 2 points
      expect(t1).toBe(0);
    });

    it("awards custom points when defenders euchre a loner with loner_euchred_score", () => {
      const metaCustomEuchre: Metadata = {
        players: ["N", "E", "S", "W"],
        initialScore: [0, 0],
        ruleset: { loner_euchred_score: 4 },
      };
      const [t0, t1] = calculateDealScoreChange(lonerEuchredDeal, metaCustomEuchre);
      expect(t0).toBe(4); // Defenders get 4 points for euchring a loner
      expect(t1).toBe(0);
    });

    it("calculates cumulative game score with custom rulesets across multiple hands", () => {
      const egnFile: EgnFile = {
        fileType: "Euchre Game Notation",
        version: "1.6",
        metadata: {
          players: ["North", "East", "South", "West"],
          initialScore: [0, 0],
          ruleset: {
            loner_march_score: 5,
            loner_euchred_score: 3,
          },
        },
        deals: [lonerSweepDeal, lonerEuchredDeal],
      };

      const finalScore = calculateFinalScore(egnFile);
      // Deal 0: Team 1 sweeps loner -> +5 points (Score: [0, 5])
      // Deal 1: Team 0 euchres loner -> +3 points (Score: [3, 5])
      expect(finalScore).toEqual([3, 5]);
    });
  });

  describe("3. Defend Alone (defend_alone) & 1v1 Showdown Mechanics", () => {
    const defendAloneRuleset: Ruleset = {
      std: true,
      defend_alone: true,
    };

    it("validates 1v1 showdown when maker is Seat 1 and defender is Seat 0 (opposing teams)", () => {
      const valid1v1Deal: Deal = {
        dealNumber: 0,
        initialState: {
          dealer: 0,
          upCard: "9s",
          playerCards: [
            ["9h", "Th", "Ah", "Kh", "Qh"], // Seat 0 (Dealer & Defender alone)
            ["Js", "Jh", "As", "Ks", "Qs"], // Seat 1 (Maker alone)
            ["9c", "Tc", "Jc", "Qc", "Kc"], // Seat 2 (Defender partner -> sits out)
            ["9d", "Td", "Jd", "Qd", "Kd"], // Seat 3 (Maker partner -> sits out)
          ],
        },
        phases: [
          {
            phaseNumber: 0,
            type: "EUCHRE_BIDDING",
            calls: ["Order"],
            isAlone: true,
            aloneDefender: 0, // Seat 0 (Team 0) defends alone against Seat 1 (Team 1)
            discard: "9h",
          },
          {
            phaseNumber: 1,
            type: "TRICK_PLAY",
            tricks: [
              ["Js", "9s"],
              ["Jh", "Th"],
              ["As", "Kh"],
              ["Ks", "Qh"],
              ["Qs", "Ah"],
            ],
          },
        ],
      };

      const sitOuts = getSitOutSeats(valid1v1Deal, defendAloneRuleset, 4);
      expect(sitOuts.has(3)).toBe(true); // Maker's partner (Seat 3) sits out
      expect(sitOuts.has(2)).toBe(true); // Defender's partner (Seat 2) sits out
      expect(sitOuts.size).toBe(2);

      // Active player advances skipping both sit-out seats:
      // Lead Seat 1 -> next active is Seat 0 (skipping 2 and 3)
      expect(getActivePlayerSeat(1, 0, sitOuts, 4)).toBe(1);
      expect(getActivePlayerSeat(1, 1, sitOuts, 4)).toBe(0);

      // Validates gameplay legality with 2 cards per trick
      const validation = validateDealGameplay(valid1v1Deal, { ruleset: defendAloneRuleset });
      expect(validation.isValid).toBe(true);
      expect(validation.violations.length).toBe(0);
    });

    it("rejects illegal alone defender from the maker's own team", () => {
      const illegalAloneDefenderDeal: Deal = {
        dealNumber: 0,
        initialState: { dealer: 0, upCard: "9s" },
        phases: [
          {
            phaseNumber: 0,
            type: "EUCHRE_BIDDING",
            calls: ["Order"],
            isAlone: true,
            aloneDefender: 3, // Seat 3 is maker's partner (Team 1), cannot defend alone against partner!
          },
          {
            phaseNumber: 1,
            type: "TRICK_PLAY",
            tricks: [["Js", "9h"], ["Jh", "Th"], ["As", "Kh"], ["Ks", "Qh"], ["Qs", "Ah"]],
          },
        ],
      };

      const validation = validateDealGameplay(illegalAloneDefenderDeal, { ruleset: defendAloneRuleset });
      expect(validation.isValid).toBe(false);
      expect(validation.violations.some((v) => v.code === "ILLEGAL_ALONE_DEFENDER")).toBe(true);
    });

    it("rejects defend alone when ruleset does not enable defend_alone", () => {
      const dealWithDisabledDefendAlone: Deal = {
        dealNumber: 0,
        initialState: { dealer: 0, upCard: "9s" },
        phases: [
          {
            phaseNumber: 0,
            type: "EUCHRE_BIDDING",
            calls: ["Order"],
            isAlone: true,
            aloneDefender: 0,
          },
          {
            phaseNumber: 1,
            type: "TRICK_PLAY",
            tricks: [["Js", "9h", "Ts"], ["Jh", "Th", "Qc"], ["As", "Kh", "Kd"], ["Ks", "Qh", "Qd"], ["Qs", "Ah", "Ad"]],
          },
        ],
      };

      const validation = validateDealGameplay(dealWithDisabledDefendAlone, { ruleset: { defend_alone: false } });
      expect(validation.isValid).toBe(false);
      expect(validation.violations.some((v) => v.code === "ILLEGAL_ALONE_DEFENDER")).toBe(true);
    });
  });

  describe("4. Canadian Loner Rules (canadian)", () => {
    it("handles Canadian loner where dealer partner orders up", () => {
      // Dealer is Seat 0. Dealer's partner is Seat 2.
      // Seat 2 calls "Order" -> under Canadian rules, Seat 2 must go alone (partner Seat 0 sits out)
      const canadianDeal: Deal = {
        dealNumber: 0,
        initialState: { dealer: 0, upCard: "9s" },
        phases: [
          { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Pass", "Order"], isAlone: true },
          {
            phaseNumber: 1,
            type: "TRICK_PLAY",
            tricks: [
              ["As", "Ks", "Qs"], // 3 cards per trick
              ["Ah", "Kh", "Qh"],
              ["Ad", "Kd", "Qd"],
              ["Ac", "Kc", "Qc"],
              ["Js", "Jh", "Ts"],
            ],
          },
        ],
      };

      const meta: Metadata = {
        players: ["N", "E", "S", "W"],
        initialScore: [0, 0],
        ruleset: { canadian: true },
      };

      const sitOuts = getSitOutSeats(canadianDeal, meta.ruleset);
      expect(sitOuts.has(0)).toBe(true); // Dealer (Seat 0) sits out because Seat 2 went alone

      const validation = validateDealGameplay(canadianDeal, meta);
      expect(validation.isValid).toBe(true);
    });
  });

  describe("5. Variable Player Counts (num_players)", () => {
    it("handles 6-player Euchre sit-out calculation (partner is across at maker + 3)", () => {
      // 6-player game: Seat 0, 2, 4 (Team 0) vs Seat 1, 3, 5 (Team 1)
      // Seat 1 calls loner -> Partner is (1 + 3) % 6 = Seat 4
      const deal6P: Deal = {
        dealNumber: 0,
        initialState: { dealer: 0, upCard: "9s" },
        phases: [{ phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Order"], isAlone: true }],
      };

      const sitOuts = getSitOutSeats(deal6P, { num_players: 6 }, 6);
      expect(sitOuts.has(4)).toBe(true); // Partner at seat 4 sits out
      expect(sitOuts.size).toBe(1);

      // Active player progression with 6 players skipping Seat 4:
      // Starting lead 1:
      expect(getActivePlayerSeat(1, 0, sitOuts, 6)).toBe(1);
      expect(getActivePlayerSeat(1, 1, sitOuts, 6)).toBe(2);
      expect(getActivePlayerSeat(1, 2, sitOuts, 6)).toBe(3);
      expect(getActivePlayerSeat(1, 3, sitOuts, 6)).toBe(5); // Skips 4!
      expect(getActivePlayerSeat(1, 4, sitOuts, 6)).toBe(0);
    });
  });

  describe("6. Bidding Suit Constraints in Round 2", () => {
    it("rejects calling the turned-down upcard suit in Round 2", () => {
      const dealIllegalRound2: Deal = {
        dealNumber: 0,
        initialState: { dealer: 0, upCard: "9s" }, // Upcard is Spades ('s')
        phases: [
          {
            phaseNumber: 0,
            type: "EUCHRE_BIDDING",
            // All 4 pass in Round 1 -> upcard turned down.
            // Seat 1 calls "s" in Round 2 -> ILLEGAL because Spades was turned down!
            calls: ["Pass", "Pass", "Pass", "Pass", "s"],
          },
          {
            phaseNumber: 1,
            type: "TRICK_PLAY",
            tricks: [
              ["As", "Ks", "Qs", "Js"],
              ["Ah", "Kh", "Qh", "Jh"],
              ["Ad", "Kd", "Qd", "Jd"],
              ["Ac", "Kc", "Qc", "Jc"],
              ["Ts", "Th", "Td", "Tc"],
            ],
          },
        ],
      };

      const validation = validateDealGameplay(dealIllegalRound2);
      expect(validation.isValid).toBe(false);
      expect(validation.violations.some((v) => v.code === "ILLEGAL_BID_SUIT")).toBe(true);
    });

    it("accepts legal alternative suits in Round 2", () => {
      const dealLegalRound2: Deal = {
        dealNumber: 0,
        initialState: { dealer: 0, upCard: "9s" }, // Upcard is Spades
        phases: [
          {
            phaseNumber: 0,
            type: "EUCHRE_BIDDING",
            calls: ["Pass", "Pass", "Pass", "Pass", "h"], // Hearts is legal!
          },
          {
            phaseNumber: 1,
            type: "TRICK_PLAY",
            tricks: [
              ["Ah", "Kh", "Qh", "Jh"],
              ["As", "Ks", "Qs", "Js"],
              ["Ad", "Kd", "Qd", "Jd"],
              ["Ac", "Kc", "Qc", "Jc"],
              ["Ts", "Th", "Td", "Tc"],
            ],
          },
        ],
      };

      const validation = validateDealGameplay(dealLegalRound2);
      expect(validation.isValid).toBe(true);
      expect(determineTrump(dealLegalRound2)).toBe("h");
    });
  });

  describe("7. Bower Card Valuation & Trick Winner Edge Cases", () => {
    it("ranks Right Bower (100) > Left Bower (99) > Ace of Trump (94) > King of Trump (93)", () => {
      const trump = "h"; // Hearts is trump -> Right Bower = Jh, Left Bower = Jd
      const ledSuit = "h";

      expect(getCardValue("Jh", ledSuit, trump)).toBe(100); // Right Bower
      expect(getCardValue("Jd", ledSuit, trump)).toBe(99);  // Left Bower
      expect(getCardValue("Ah", ledSuit, trump)).toBe(94);  // Ace of Trump
      expect(getCardValue("Kh", ledSuit, trump)).toBe(93);  // King of Trump
      expect(getCardValue("Qh", ledSuit, trump)).toBe(92);  // Queen of Trump
      expect(getCardValue("Th", ledSuit, trump)).toBe(90);  // Ten of Trump
      expect(getCardValue("9h", ledSuit, trump)).toBe(89);  // Nine of Trump
    });

    it("Left Bower beats non-trump Aces even when offsuit is led", () => {
      const trump = "s"; // Spades is trump -> Left Bower is Jc
      // Trick: Seat 1 leads Ah (offsuit), Seat 2 plays Kh, Seat 3 trumps with Jc (Left Bower), Seat 0 plays 9h
      const trick = ["Ah", "Kh", "Jc", "9h"];
      const winnerIdx = getWinnerIndex(trick, trump);
      expect(winnerIdx).toBe(2); // Seat 3's Jc wins
    });

    it("Offsuit Jack is strictly an ordinary card of led suit or discard", () => {
      const trump = "s"; // Spades is trump -> Jh is regular Jack of Hearts
      // Trick: Seat 1 leads Th, Seat 2 plays Jh (Jack of Hearts = 51), Seat 3 plays Qh (52), Seat 0 plays Kh (53)
      const trick = ["Th", "Jh", "Qh", "Kh"];
      const winnerIdx = getWinnerIndex(trick, trump);
      expect(winnerIdx).toBe(3); // Kh beats Jh and Qh
    });
  });

  describe("8. Extended Alternate Rules (loner_requires_all_tricks, super_euchre, allow_low_no_trump, win_by_two, maker_must_take_one_more, dealer_bids_first)", () => {
    // Helper: Dealer=0, Seat 1 (Team 1) orders up 9s (Spades trump).
    // Tricks: Seat 1 takes 4 tricks, Team 0 takes 1 trick.
    const loner4Of5Deal: Deal = {
      dealNumber: 0,
      initialState: { dealer: 0, upCard: "9s" },
      phases: [
        { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Order"], isAlone: true },
        {
          phaseNumber: 1,
          type: "TRICK_PLAY",
          tricks: [
            ["Js", "9s", "Ts"], // Seat 1 wins (1)
            ["Jc", "Qc", "Kc"], // Seat 1 wins (2)
            ["As", "Qd", "Kd"], // Seat 1 wins (3)
            ["Ks", "Qh", "Kh"], // Seat 1 wins (4)
            ["9h", "Ah", "Th"], // Seat 2 wins with Ah (defenders = 1)
          ],
        },
      ],
    };

    // Helper: Dealer=0, Seat 1 (Team 1) orders up 9s, defenders sweep all 5 tricks.
    const defendersSweepDeal = (isAlone: boolean): Deal => ({
      dealNumber: 0,
      initialState: { dealer: 0, upCard: "9s" },
      phases: [
        { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Order"], isAlone },
        {
          phaseNumber: 1,
          type: "TRICK_PLAY",
          tricks: isAlone
            ? [
                ["9h", "Ah", "Kh"], // Seat 2 (Team 0) wins
                ["Js", "9s", "Ts"], // Seat 2 leads Js -> Team 0 wins
                ["Jc", "Qc", "Kc"], // Seat 2 leads Jc -> Team 0 wins
                ["As", "Qd", "Kd"], // Seat 2 leads As -> Team 0 wins
                ["Ks", "Qh", "Ad"], // Seat 2 leads Ks -> Team 0 wins (5/5 defenders)
              ]
            : [
                ["9h", "Ah", "Kh", "Qh"], // Seat 2 (Team 0) wins
                ["Js", "9s", "Ts", "Qs"], // Seat 2 leads Js -> Team 0 wins
                ["Jc", "Qc", "Kc", "Ac"], // Seat 2 leads Jc -> Team 0 wins
                ["As", "Qd", "Kd", "Ad"], // Seat 2 leads As -> Team 0 wins
                ["Ks", "9d", "Td", "Jd"], // Seat 2 leads Ks -> Team 0 wins (5/5 defenders)
              ],
        },
      ],
    });

    // Helper: Non-loner where Team 1 (makers) takes exactly 3 tricks, Team 0 takes 2 tricks.
    const makers3Of5Deal: Deal = {
      dealNumber: 0,
      initialState: { dealer: 0, upCard: "9s" },
      phases: [
        { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Order"], isAlone: false },
        {
          phaseNumber: 1,
          type: "TRICK_PLAY",
          tricks: [
            ["Js", "9s", "Ts", "Qs"], // Seat 1 wins (Maker 1)
            ["Jc", "Qc", "Kc", "Ac"], // Seat 1 wins (Maker 2)
            ["As", "Qd", "Kd", "Ad"], // Seat 1 wins (Maker 3)
            ["9h", "Ah", "Kh", "Qh"], // Seat 2 wins (Def 1)
            ["Td", "Jd", "9d", "Th"], // Seat 3? Wait: Seat 2 leads Td, Seat 3 plays Jd -> wait, let Seat 2 win with Ah/Ks:
          ],
        },
      ],
    };
    // Fix trick 5 so Team 0 wins cleanly (Seat 2 leads Ks (trump) -> Team 0 wins trick 5 -> 3-2)
    (makers3Of5Deal.phases[1] as any).tricks[4] = ["Ks", "9d", "Td", "Jd"];

    it("loner_requires_all_tricks: 4/5 loner is euchred, 5/5 loner scores loner_march_score", () => {
      // Standard rules: 4/5 loner scores 1 point for makers
      expect(calculateDealScoreChange(loner4Of5Deal, { ruleset: { loner_requires_all_tricks: false } })).toEqual([0, 1]);

      // loner_requires_all_tricks: losing 1 trick is a euchre!
      expect(calculateDealScoreChange(loner4Of5Deal, { ruleset: { loner_requires_all_tricks: true } })).toEqual([2, 0]);
      expect(
        calculateDealScoreChange(loner4Of5Deal, {
          ruleset: { loner_requires_all_tricks: true, loner_euchred_score: 3 },
        })
      ).toEqual([3, 0]);
    });

    it("super_euchre: 5-trick defensive sweep awards loner_march_score and takes precedence on loners", () => {
      const nonLonerSweep = defendersSweepDeal(false);
      const lonerSweep = defendersSweepDeal(true);

      // Standard: 2 pts
      expect(calculateDealScoreChange(nonLonerSweep, { ruleset: { super_euchre: false } })).toEqual([2, 0]);

      // super_euchre: default loner_march_score (4)
      expect(calculateDealScoreChange(nonLonerSweep, { ruleset: { super_euchre: true } })).toEqual([4, 0]);

      // super_euchre with custom loner_march_score: 5
      expect(
        calculateDealScoreChange(nonLonerSweep, { ruleset: { super_euchre: true, loner_march_score: 5 } })
      ).toEqual([5, 0]);

      // super_euchre takes precedence over loner_euchred_score on a 5-trick sweep against a loner
      expect(
        calculateDealScoreChange(lonerSweep, {
          ruleset: { super_euchre: true, loner_march_score: 4, loner_euchred_score: 2 },
        })
      ).toEqual([4, 0]);
    });

    it("maker_must_take_one_more: 3/5 is a euchre, 4/5 scores 1 point", () => {
      // Standard: 3/5 scores 1 point for makers (Team 1)
      expect(calculateDealScoreChange(makers3Of5Deal, { ruleset: { maker_must_take_one_more: false } })).toEqual([0, 1]);

      // maker_must_take_one_more: 3/5 is a euchre (+2 to defenders Team 0)
      expect(calculateDealScoreChange(makers3Of5Deal, { ruleset: { maker_must_take_one_more: true } })).toEqual([2, 0]);

      // 4/5 with maker_must_take_one_more still scores 1 point for makers (when loner_requires_all_tricks is false)
      expect(calculateDealScoreChange(loner4Of5Deal, { ruleset: { maker_must_take_one_more: true } })).toEqual([0, 1]);
    });

    it("allow_low_no_trump: 'l' bid inverts rank order (9 > T > J > Q > K > A) with no bowers and validates opt-in", () => {
      expect(getCardValue("9h", "h", "l")).toBeGreaterThan(getCardValue("Th", "h", "l"));
      expect(getCardValue("Th", "h", "l")).toBeGreaterThan(getCardValue("Jh", "h", "l"));
      expect(getCardValue("Jh", "h", "l")).toBeGreaterThan(getCardValue("Qh", "h", "l"));
      expect(getCardValue("Qh", "h", "l")).toBeGreaterThan(getCardValue("Kh", "h", "l"));
      expect(getCardValue("Kh", "h", "l")).toBeGreaterThan(getCardValue("Ah", "h", "l"));
      // Off-suit cards score 0 (even Jacks or 9s)
      expect(getCardValue("9s", "h", "l")).toBe(0);
      expect(getCardValue("Jd", "h", "l")).toBe(0);
      expect(getWinnerIndex(["Ah", "Kh", "9h", "9s"], "l")).toBe(2); // 9h wins over Ah, Kh, and off-suit 9s

      const lowNoTrumpDeal: Deal = {
        dealNumber: 0,
        initialState: { dealer: 0, upCard: "9s" },
        phases: [
          { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["p", "p", "p", "p", "l"], isAlone: false },
          {
            phaseNumber: 1,
            type: "TRICK_PLAY",
            tricks: [
              ["9h", "Ah", "Kh", "Qh"], // Seat 1 wins with 9h (Maker 1)
              ["9d", "Ad", "Kd", "Qd"], // Seat 1 wins with 9d (Maker 2)
              ["9c", "Ac", "Kc", "Qc"], // Seat 1 wins with 9c (Maker 3)
              ["Th", "Jh", "Ts", "Js"], // Seat 1 wins with Th (Maker 4)
              ["Td", "Jd", "Tc", "Jc"], // Seat 1 wins with Td (Maker 5 -> march!)
            ],
          },
        ],
      };

      expect(determineTrump(lowNoTrumpDeal)).toBe("l");
      expect(validateDealGameplay(lowNoTrumpDeal, { ruleset: { allow_low_no_trump: true } }).isValid).toBe(true);
      expect(validateDealGameplay(lowNoTrumpDeal, { ruleset: { allow_low_no_trump: false } }).isValid).toBe(false);
      expect(calculateDealScoreChange(lowNoTrumpDeal, { ruleset: { allow_low_no_trump: true } })).toEqual([0, 2]);
    });

    it("dealer_bids_first: dealer is call index 0 while Trick 1 still leads from seat 1", () => {
      // Dealer = 0, calls = ["Order"] -> under dealer_bids_first, maker is Seat 0 (Team 0)!
      // Trick 1 still leads from Seat 1 (left of dealer).
      const dealerBidsFirstDeal: Deal = {
        dealNumber: 0,
        initialState: { dealer: 0, upCard: "9s" },
        phases: [
          { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Order"], isAlone: false },
          {
            phaseNumber: 1,
            type: "TRICK_PLAY",
            tricks: [
              ["9h", "Kh", "Ah", "Js"], // Lead Seat 1: Seat 0 (index 3) trumps with Js -> Team 0 wins!
              ["Jc", "Qc", "Kc", "Ac"], // Seat 0 leads Jc -> Team 0 wins (2)
              ["As", "Qd", "Kd", "Ad"], // Seat 0 leads As -> Team 0 wins (3)
              ["Ks", "9d", "Td", "Jd"], // Seat 0 leads Ks -> Team 0 wins (4)
              ["Qs", "Th", "Qh", "Tc"], // Seat 0 leads Qs -> Team 0 wins (5 -> march +2 to Team 0)
            ],
          },
        ],
      };

      const rs: Ruleset = { dealer_bids_first: true };
      expect(determineMaker(dealerBidsFirstDeal, rs)).toBe(0);
      expect(determineLeadSeat(dealerBidsFirstDeal, "LEFT_OF_DEALER", rs)).toBe(1);

      const steps = compileDealSteps(dealerBidsFirstDeal, { ruleset: rs });
      const bidStep = steps.find((s) => s.type === "BID");
      expect(bidStep?.bidCall?.seat).toBe(0);
      expect(calculateDealScoreChange(dealerBidsFirstDeal, { ruleset: rs })).toEqual([2, 0]);
    });

    it("win_by_two: requires leading by 2+ for winning_score games and is ignored for num_deals games", () => {
      // Winning score 10, win_by_two: true
      expect(isGameComplete([10, 9], 8, { winning_score: 10, win_by_two: true })).toBe(false);
      expect(isGameComplete([10, 10], 9, { winning_score: 10, win_by_two: true })).toBe(false);
      expect(isGameComplete([11, 9], 9, { winning_score: 10, win_by_two: true })).toBe(true);
      expect(isGameComplete([9, 11], 9, { winning_score: 10, win_by_two: true })).toBe(true);

      // Standard (win_by_two: false)
      expect(isGameComplete([10, 9], 8, { winning_score: 10, win_by_two: false })).toBe(true);

      // Fixed num_deals game: win_by_two is ignored
      expect(isGameComplete([10, 9], 8, { num_deals: 8, win_by_two: true })).toBe(true);
      expect(isGameComplete([10, 9], 7, { num_deals: 8, win_by_two: true })).toBe(false);
    });
  });

  describe("9. Benny (Joker) Upcard Suit Notation ('B', 'Bs', 'Bh', 'Bd', 'Bc') & Valuation", () => {
    it("resolves 'B' upcard to Spades and 'Bs'/'Bh'/'Bd'/'Bc' to their named suit", () => {
      expect(getUpcardSuit("B")).toBe("s");
      expect(getUpcardSuit("Bs")).toBe("s");
      expect(getUpcardSuit("Bh")).toBe("h");
      expect(getUpcardSuit("Bd")).toBe("d");
      expect(getUpcardSuit("Bc")).toBe("c");
    });

    it("ranks 'B' as highest trump (101) in suited trump & No Trump ('n'), and worthless (0) in Low No Trump ('l')", () => {
      // Suited trump: B (101) > Right Bower (100) > Left Bower (99)
      expect(getCardValue("B", "h", "h")).toBe(101);
      expect(getWinnerIndex(["Jh", "Jd", "Ah", "B"], "h")).toBe(3);
      expect(getWinnerIndex(["B", "Jh", "Jd", "Ah"], "h")).toBe(0);

      // No Trump ('n'): B is a solo trump card (101)
      expect(getCardValue("B", "h", "n")).toBe(101);
      expect(getWinnerIndex(["Ah", "Kh", "B", "Qh"], "n")).toBe(2);
      expect(getWinnerIndex(["B", "Ah", "Kh", "Qh"], "n")).toBe(0);

      // Low No Trump ('l'): B is completely worthless (0)
      expect(getCardValue("B", "h", "l")).toBe(0);
      expect(getWinnerIndex(["Ah", "B", "Kh", "Qh"], "l")).toBe(3); // Qh is lowest rank among A/K/Q in Low No Trump
      expect(getWinnerIndex(["B", "Ah", "9h", "Kh"], "l")).toBe(2); // 9h wins when worthless B is led
    });

    it("normalizes 'Bh' upcard to physical 'B' in dealer hand, discard, inference, and gameplay validation", () => {
      const bennyHeartsDeal: Deal = {
        dealNumber: 0,
        initialState: {
          dealer: 0,
          upCard: "Bh", // Dealer named Hearts before looking at hand
          playerCards: [
            ["9c", "Tc", "Qc", "Kc", "Ac"], // Seat 0 (Dealer) discards 9c and picks up physical "B"
            ["Jh", "Jd", "Ah", "Kh", "Qh"], // Seat 1
            ["9s", "Ts", "Js", "Qs", "Ks"], // Seat 2
            ["9d", "Td", "Qd", "Kd", "Ad"], // Seat 3
          ],
        },
        phases: [
          { phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["Order"], isAlone: false, discard: "9c" },
          {
            phaseNumber: 1,
            type: "TRICK_PLAY",
            tricks: [
              ["Jh", "9s", "9d", "B"],  // Seat 0 wins with physical "B" over Right Bower Jh!
              ["Tc", "Ah", "Ts", "Td"], // Seat 1 trumps with Ah -> wins
              ["Jd", "Js", "Qd", "Qc"], // Seat 1 leads Left Bower Jd -> wins
              ["Kh", "Qs", "Kd", "Kc"], // Seat 1 leads Kh -> wins
              ["Qh", "Ks", "Ad", "Ac"], // Seat 1 leads Qh -> wins (Makers 4/5 -> +1)
            ],
          },
        ],
      };

      expect(determineTrump(bennyHeartsDeal)).toBe("h");
      expect(getEffectiveSuit("B", "h")).toBe("h");
      expect(calculateDealScoreChange(bennyHeartsDeal, { ruleset: { joker: true } })).toEqual([0, 1]);

      // Gameplay validation passes with joker: true (no CARD_NOT_IN_HAND for "B"!)
      const validRes = validateDealGameplay(bennyHeartsDeal, { ruleset: { joker: true } });
      expect(validRes.isValid).toBe(true);

      // Gameplay validation fails with ILLEGAL_JOKER_CARD when joker: false
      const invalidRes = validateDealGameplay(bennyHeartsDeal, { ruleset: { joker: false } });
      expect(invalidRes.isValid).toBe(false);
      expect(invalidRes.violations.some((v) => v.code === "ILLEGAL_JOKER_CARD")).toBe(true);

      // Hand inference without playerCards restores dealer's original hand (replaces "B" with discard "9c")
      const strippedDeal: Deal = JSON.parse(JSON.stringify(bennyHeartsDeal));
      delete strippedDeal.initialState.playerCards;
      const inferred = inferPlayerCards(strippedDeal, { joker: true });
      expect(inferred[0]).toContain("9c");
      expect(inferred[0]).not.toContain("B");
      expect(inferred[0]).not.toContain("Bh");
      expect(inferred[0].length).toBe(5);
    });

    it("enforces Round 2 turned-down suit for 'B' (Spades) and 'Bh' (Hearts)", () => {
      const turnedDownSpades: Deal = {
        dealNumber: 0,
        initialState: { dealer: 0, upCard: "B" }, // B = Spades
        phases: [{ phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["p", "p", "p", "p", "s"] }],
      };
      const resS = validateDealGameplay(turnedDownSpades, { ruleset: { joker: true } }, 0, { allowPartialHands: true });
      expect(resS.isValid).toBe(false);
      expect(resS.violations.some((v) => v.code === "ILLEGAL_BID_SUIT")).toBe(true);

      const turnedDownHearts: Deal = {
        dealNumber: 0,
        initialState: { dealer: 0, upCard: "Bh" }, // Bh = Hearts
        phases: [{ phaseNumber: 0, type: "EUCHRE_BIDDING", calls: ["p", "p", "p", "p", "h"] }],
      };
      const resH = validateDealGameplay(turnedDownHearts, { ruleset: { joker: true } }, 0, { allowPartialHands: true });
      expect(resH.isValid).toBe(false);
      expect(resH.violations.some((v) => v.code === "ILLEGAL_BID_SUIT")).toBe(true);
    });
  });
});
