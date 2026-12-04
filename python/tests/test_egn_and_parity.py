# Copyright 2026 Write Words - Make Magic, LLC
# Licensed under the Apache License, Version 2.0

"""Unit tests and bit-exact TypeScript <-> Python cross-language parity tests."""

from __future__ import annotations

import json
import subprocess
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
PYTHON_SRC = REPO_ROOT / "python" / "src"
if str(PYTHON_SRC) not in sys.path:
    sys.path.insert(0, str(PYTHON_SRC))

from euchre_game_notation import (  # noqa: E402
    STANDARD_DECK,
    add_final_score_to_egn,
    add_scores_to_emn,
    binary_to_egn,
    binary_to_emn,
    calculate_deal_score_change,
    calculate_emn_scores,
    calculate_final_score,
    combine_egn_to_emn,
    compile_deal_steps,
    determine_lead_seat,
    determine_maker,
    determine_trump,
    detect_binary_format_from_data,
    detect_emn_binary_format_from_data,
    egn_to_binary,
    emn_to_binary,
    extract_all_egns_from_emn,
    get_card_value,
    get_winner_index,
    hash_baseline_egn,
    hash_full_egn,
    infer_player_cards,
    is_game_complete,
    pack_deal,
    unpack_deal,
    unpack_egn_file,
    validate_deal_gameplay,
    validate_egn,
    validate_emn,
    validate_gameplay,
)

EXAMPLES_DIR = REPO_ROOT / "examples"


def _run_node_json(script: str, stdin_data: str = "") -> dict:
    proc = subprocess.run(
        ["node", "-e", script],
        cwd=str(REPO_ROOT),
        input=stdin_data,
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)


class TestBitpackerAndRules(unittest.TestCase):
    def test_standard_deck_length_and_order(self) -> None:
        self.assertEqual(len(STANDARD_DECK), 24)
        self.assertEqual(STANDARD_DECK[0], "9s")
        self.assertEqual(STANDARD_DECK[-1], "Ad")

    def test_v1_v3_pack_unpack_and_discard_annotation(self) -> None:
        deal = {
            "dealNumber": 0,
            "initialState": {"dealer": 3, "upCard": "Jd"},
            "phases": [
                {
                    "phaseNumber": 0,
                    "type": "EUCHRE_BIDDING",
                    "calls": ["Pass", "Pass", "Pass", "Order"],
                    "isAlone": False,
                    "discard": "9s",
                    "callAnnotations": {
                        "3": ["Good order"],
                        "16": ["Keep the off-ace instead of 9s"],
                    },
                },
                {
                    "phaseNumber": 1,
                    "type": "TRICK_PLAY",
                    "tricks": [
                        ["Ac", "Tc", "9c", "Kc"],
                        ["Ah", "Kh", "Th", "Qd"],
                        ["Jd", "9d", "Ad", "Kd"],
                        ["Jh", "Td", "Ks", "Ts"],
                        ["Qc", "Qs", "Js", "Jc"],
                    ],
                },
            ],
        }
        packed = pack_deal(deal)
        unpacked = unpack_deal(packed, 0)
        self.assertEqual(unpacked["initialState"], deal["initialState"])
        self.assertEqual(unpacked["phases"][0]["discard"], "9s")
        self.assertEqual(
            unpacked["phases"][0]["callAnnotations"]["16"],
            ["Keep the off-ace instead of 9s"],
        )
        self.assertEqual(unpacked["phases"][1]["tricks"], deal["phases"][1]["tricks"])

        # Discard annotation surfaces on order-up step
        steps = compile_deal_steps(unpacked)
        order_step = [s for s in steps if s["type"] == "BID"][-1]
        self.assertIn("[Discard] Keep the off-ace instead of 9s", order_step["annotation"])

        # Inferred starting hands restore dealer's 9s discard instead of Jd upcard
        hands = infer_player_cards(unpacked)
        self.assertIn("9s", hands[3])
        self.assertNotIn("Jd", hands[3])

    def test_gameplay_validation_detects_renege_and_duplicate(self) -> None:
        bad_deal = {
            "dealNumber": 0,
            "initialState": {
                "dealer": 0,
                "upCard": "9s",
                "playerCards": [
                    ["As", "Ks", "Qs", "Ts", "Ah"],
                    ["Js", "Jc", "9h", "Th", "Qh"],
                    ["Ac", "Kc", "Qc", "Tc", "9c"],
                    ["Ad", "Kd", "Qd", "Td", "9d"],
                ],
            },
            "phases": [
                {
                    "phaseNumber": 0,
                    "type": "EUCHRE_BIDDING",
                    "calls": ["Order"],
                    "isAlone": False,
                    "discard": "Ah",
                },
                {
                    "phaseNumber": 1,
                    "type": "TRICK_PLAY",
                    "tricks": [
                        ["Js", "Ac", "Ad", "As"],
                        ["Js", "Kc", "Kd", "Ks"],  # Duplicate Js!
                    ],
                },
            ],
        }
        res = validate_deal_gameplay(bad_deal, {}, 0, allow_partial_hands=True)
        codes = {v["code"] for v in res["violations"]}
        self.assertFalse(res["isValid"])
        self.assertIn("DUPLICATE_CARD_PLAYED", codes)

    def test_extended_alternate_rules_and_binary_roundtrip(self) -> None:
        # 1. Low No Trump ('l') ranking and validation
        self.assertGreater(get_card_value("9h", "h", "l"), get_card_value("Ah", "h", "l"))
        self.assertEqual(get_card_value("9s", "h", "l"), 0)
        self.assertEqual(get_winner_index(["Ah", "Kh", "9h", "9s"], "l"), 2)

        low_nt_deal = {
            "dealNumber": 0,
            "initialState": {"dealer": 0, "upCard": "9s"},
            "phases": [
                {"phaseNumber": 0, "type": "EUCHRE_BIDDING", "calls": ["p", "p", "p", "p", "l"], "isAlone": False},
                {
                    "phaseNumber": 1,
                    "type": "TRICK_PLAY",
                    "tricks": [
                        ["9h", "Ah", "Kh", "Qh"],
                        ["9d", "Ad", "Kd", "Qd"],
                        ["9c", "Ac", "Kc", "Qc"],
                        ["Th", "Jh", "Ts", "Js"],
                        ["Td", "Jd", "Tc", "Jc"],
                    ],
                },
            ],
        }
        self.assertEqual(determine_trump(low_nt_deal), "l")
        self.assertTrue(validate_deal_gameplay(low_nt_deal, {"ruleset": {"allow_low_no_trump": True}})["isValid"])
        self.assertFalse(validate_deal_gameplay(low_nt_deal, {"ruleset": {"allow_low_no_trump": False}})["isValid"])
        self.assertEqual(
            calculate_deal_score_change(low_nt_deal, {"ruleset": {"allow_low_no_trump": True}}),
            (0, 2),
        )

        # 2. loner_requires_all_tricks & maker_must_take_one_more
        loner_4_of_5 = {
            "dealNumber": 0,
            "initialState": {"dealer": 0, "upCard": "9s"},
            "phases": [
                {"phaseNumber": 0, "type": "EUCHRE_BIDDING", "calls": ["Order"], "isAlone": True},
                {
                    "phaseNumber": 1,
                    "type": "TRICK_PLAY",
                    "tricks": [
                        ["Js", "9s", "Ts"],
                        ["Jc", "Qc", "Kc"],
                        ["As", "Qd", "Kd"],
                        ["Ks", "Qh", "Kh"],
                        ["9h", "Ah", "Th"],
                    ],
                },
            ],
        }
        self.assertEqual(
            calculate_deal_score_change(loner_4_of_5, {"ruleset": {"loner_requires_all_tricks": True}}),
            (2, 0),
        )
        self.assertEqual(
            calculate_deal_score_change(loner_4_of_5, {"ruleset": {"maker_must_take_one_more": True}}),
            (0, 1),
        )

        # 3. super_euchre takes precedence on 5-trick defensive sweep
        def_sweep_loner = {
            "dealNumber": 0,
            "initialState": {"dealer": 0, "upCard": "9s"},
            "phases": [
                {"phaseNumber": 0, "type": "EUCHRE_BIDDING", "calls": ["Order"], "isAlone": True},
                {
                    "phaseNumber": 1,
                    "type": "TRICK_PLAY",
                    "tricks": [
                        ["9h", "Ah", "Kh"],
                        ["Js", "9s", "Ts"],
                        ["Jc", "Qc", "Kc"],
                        ["As", "Qd", "Kd"],
                        ["Ks", "Qh", "Ad"],
                    ],
                },
            ],
        }
        self.assertEqual(
            calculate_deal_score_change(
                def_sweep_loner,
                {"ruleset": {"super_euchre": True, "loner_march_score": 4, "loner_euchred_score": 2}},
            ),
            (4, 0),
        )

        # 4. dealer_bids_first shifts bidding only; Trick 1 still leads from seat 1
        dealer_first_deal = {
            "dealNumber": 0,
            "initialState": {"dealer": 0, "upCard": "9s"},
            "phases": [{"phaseNumber": 0, "type": "EUCHRE_BIDDING", "calls": ["Order"], "isAlone": False}],
        }
        self.assertEqual(determine_maker(dealer_first_deal, {"dealer_bids_first": True}), 0)
        self.assertEqual(determine_lead_seat(dealer_first_deal, "LEFT_OF_DEALER", {"dealer_bids_first": True}), 1)

        # 5. win_by_two
        self.assertFalse(is_game_complete([10, 9], 8, {"winning_score": 10, "win_by_two": True}))
        self.assertTrue(is_game_complete([11, 9], 9, {"winning_score": 10, "win_by_two": True}))
        self.assertTrue(is_game_complete([10, 9], 8, {"num_deals": 8, "win_by_two": True}))

        # 6. Binary .egnb expanded roundtrip of all 6 new boolean ruleset flags
        egn = {
            "fileType": "Euchre Game Notation",
            "version": "1.6",
            "metadata": {
                "players": ["N", "E", "S", "W"],
                "initialScore": [0, 0],
                "ruleset": {
                    "winning_score": 10,
                    "loner_requires_all_tricks": True,
                    "super_euchre": True,
                    "allow_low_no_trump": True,
                    "win_by_two": True,
                    "maker_must_take_one_more": True,
                    "dealer_bids_first": True,
                },
            },
            "deals": [low_nt_deal],
        }
        decoded = binary_to_egn(egn_to_binary(egn, condensed=False))
        rs = decoded["metadata"]["ruleset"]
        for key in (
            "loner_requires_all_tricks",
            "super_euchre",
            "allow_low_no_trump",
            "win_by_two",
            "maker_must_take_one_more",
            "dealer_bids_first",
        ):
            self.assertTrue(rs.get(key), f"Expected {key}=True after .egnb roundtrip")

    def test_benny_upcard_suit_and_valuation(self) -> None:
        # Valuation: suited trump (101), No Trump 'n' solo trump (101), Low No Trump 'l' worthless (0)
        self.assertEqual(get_card_value("B", "h", "h"), 101)
        self.assertEqual(get_winner_index(["Jh", "Jd", "Ah", "B"], "h"), 3)
        self.assertEqual(get_card_value("B", "h", "n"), 101)
        self.assertEqual(get_winner_index(["Ah", "Kh", "B", "Qh"], "n"), 2)
        self.assertEqual(get_card_value("B", "h", "l"), 0)
        self.assertEqual(get_winner_index(["B", "Ah", "9h", "Kh"], "l"), 2)

        # Upcard "Bh" normalizes to physical "B" in dealer hand & validation
        benny_deal = {
            "dealNumber": 0,
            "initialState": {
                "dealer": 0,
                "upCard": "Bh",
                "playerCards": [
                    ["9c", "Tc", "Qc", "Kc", "Ac"],
                    ["Jh", "Jd", "Ah", "Kh", "Qh"],
                    ["9s", "Ts", "Js", "Qs", "Ks"],
                    ["9d", "Td", "Qd", "Kd", "Ad"],
                ],
            },
            "phases": [
                {"phaseNumber": 0, "type": "EUCHRE_BIDDING", "calls": ["Order"], "isAlone": False, "discard": "9c"},
                {
                    "phaseNumber": 1,
                    "type": "TRICK_PLAY",
                    "tricks": [
                        ["Jh", "9s", "9d", "B"],
                        ["Tc", "Ah", "Ts", "Td"],
                        ["Jd", "Js", "Qd", "Qc"],
                        ["Kh", "Qs", "Kd", "Kc"],
                        ["Qh", "Ks", "Ad", "Ac"],
                    ],
                },
            ],
        }
        self.assertTrue(validate_egn({
            "fileType": "Euchre Game Notation",
            "version": "1.7",
            "metadata": {"players": ["N", "E", "S", "W"], "initialScore": [0, 0], "ruleset": {"joker": True}},
            "deals": [benny_deal],
        })["isValid"])
        self.assertEqual(determine_trump(benny_deal), "h")
        self.assertTrue(validate_deal_gameplay(benny_deal, {"ruleset": {"joker": True}})["isValid"])
        self.assertFalse(validate_deal_gameplay(benny_deal, {"ruleset": {"joker": False}})["isValid"])
        self.assertEqual(calculate_deal_score_change(benny_deal, {"ruleset": {"joker": True}}), (0, 1))

        # Upcard "B" always means Spades -> Round 2 calling "s" is illegal
        turned_down_spades = {
            "dealNumber": 0,
            "initialState": {"dealer": 0, "upCard": "B"},
            "phases": [{"phaseNumber": 0, "type": "EUCHRE_BIDDING", "calls": ["p", "p", "p", "p", "s"]}],
        }
        res_s = validate_deal_gameplay(turned_down_spades, {"ruleset": {"joker": True}}, allow_partial_hands=True)
        self.assertFalse(res_s["isValid"])
        self.assertIn("ILLEGAL_BID_SUIT", {v["code"] for v in res_s["violations"]})


class TestExamplesAndCrossLanguageParity(unittest.TestCase):
    def test_all_example_egnb_files_decode_and_roundtrip(self) -> None:
        egnb_files = sorted(EXAMPLES_DIR.glob("*.egnb"))
        self.assertGreater(len(egnb_files), 0)
        for path in egnb_files:
            raw = path.read_bytes()
            fmt = detect_binary_format_from_data(raw)
            self.assertIn(fmt, ("condensed", "expanded"), f"Unrecognized format: {path.name}")
            decoded = binary_to_egn(raw)
            self.assertTrue(validate_egn(decoded)["isValid"], f"Invalid decoded EGN: {path.name}")

            # Re-encode in both condensed and expanded and compare baseline hashes
            re_cond = binary_to_egn(egn_to_binary(decoded, condensed=True))
            re_exp = binary_to_egn(egn_to_binary(decoded, condensed=False))
            self.assertEqual(hash_baseline_egn(decoded), hash_baseline_egn(re_cond))
            self.assertEqual(hash_baseline_egn(decoded), hash_baseline_egn(re_exp))
            self.assertEqual(calculate_final_score(decoded), calculate_final_score(re_cond))

    def test_emn_duplicate_parameters_roundtrip_and_scoring(self) -> None:
        egn1 = json.loads((EXAMPLES_DIR / "VWEC Finals.egn").read_text(encoding="utf-8"))
        emn = combine_egn_to_emn(
            [egn1],
            format="DUPLICATE",
            target=len(egn1["deals"]),
            parameters={"unit": "PARTNERSHIP", "scoring": "MATCHPOINTS"},
            title="Python EMN Test",
        )
        self.assertEqual(emn["version"], "1.3")
        self.assertTrue(validate_emn(emn)["isValid"])

        emnb = emn_to_binary(emn)
        self.assertTrue(detect_emn_binary_format_from_data(emnb))
        decoded = binary_to_emn(emnb, unpack_games=True)
        self.assertEqual(
            decoded["metadata"]["matchFormat"]["parameters"],
            {"unit": "PARTNERSHIP", "scoring": "MATCHPOINTS"},
        )
        extracted = extract_all_egns_from_emn(decoded)
        self.assertEqual(len(extracted), 1)
        self.assertEqual(calculate_final_score(extracted[0]), calculate_final_score(egn1))

        scored_emn = add_scores_to_emn(decoded)
        self.assertEqual(scored_emn["metadata"]["result"]["status"], "COMPLETED")

    def test_bit_exact_parity_with_typescript_dist(self) -> None:
        dist_entry = REPO_ROOT / "dist" / "src" / "index.js"
        if not dist_entry.exists():
            self.skipTest("dist/src/index.js not built; run `npm run build` to enable TS parity test.")

        target_egns = [
            EXAMPLES_DIR / "VWEC Finals.egn",
            EXAMPLES_DIR / "VWEC Finals Annotated.egn",
            EXAMPLES_DIR / "Epic Comeback.egn",
            EXAMPLES_DIR / "Custom Scenario.egn",
        ]

        ts_script = """
        const fs = require('fs');
        const egn = require('./dist/src/index.js');
        const files = JSON.parse(fs.readFileSync(0, 'utf8'));
        const out = {};
        for (const f of files) {
          const obj = JSON.parse(fs.readFileSync(f, 'utf8'));
          const unpacked = egn.unpackEgnFile(obj);
          const numPlayers = obj.metadata?.ruleset?.num_players ?? 4;
          const minRank = obj.metadata?.ruleset?.min_rank ?? 9;
          out[f] = {
            finalScore: egn.calculateFinalScore(unpacked),
            baselineHash: egn.hashBaselineEgn(unpacked),
            fullHash: egn.hashFullEgn(unpacked),
            packedDeal0: egn.packDeal(unpacked.deals[0], { numPlayers, minRank }),
            inferredDeal0: egn.inferPlayerCards(unpacked.deals[0], unpacked.metadata?.ruleset),
            gameplayValid: egn.validateGameplay(unpacked).isValid,
          };
        }
        process.stdout.write(JSON.stringify(out));
        """
        ts_results = _run_node_json(ts_script, json.dumps([str(p) for p in target_egns]))

        for p in target_egns:
            py_obj = unpack_egn_file(json.loads(p.read_text(encoding="utf-8")))
            rs = (py_obj.get("metadata") or {}).get("ruleset") or {}
            ts_res = ts_results[str(p)]

            self.assertEqual(list(calculate_final_score(py_obj)), ts_res["finalScore"], p.name)
            self.assertEqual(hash_baseline_egn(py_obj), ts_res["baselineHash"], p.name)
            self.assertEqual(hash_full_egn(py_obj), ts_res["fullHash"], p.name)
            self.assertEqual(
                pack_deal(
                    py_obj["deals"][0],
                    num_players=rs.get("num_players", 4),
                    min_rank=rs.get("min_rank", 9),
                ),
                ts_res["packedDeal0"],
                p.name,
            )
            self.assertEqual(
                infer_player_cards(py_obj["deals"][0], rs),
                ts_res["inferredDeal0"],
                p.name,
            )
            self.assertEqual(validate_gameplay(py_obj)["isValid"], ts_res["gameplayValid"], p.name)

        # Cross-language binary interop: Python encodes .egnb & .emnb -> TypeScript decodes them!
        sample_egn = json.loads((EXAMPLES_DIR / "VWEC Finals Annotated.egn").read_text(encoding="utf-8"))
        py_egnb_cond = egn_to_binary(sample_egn, condensed=True)
        py_egnb_exp = egn_to_binary(sample_egn, condensed=False)
        sample_emn = combine_egn_to_emn(
            [sample_egn],
            format="DUPLICATE",
            target=len(sample_egn["deals"]),
            parameters={"unit": "TEAM", "scoring": "BOARD_A_MATCH"},
        )
        py_emnb = emn_to_binary(sample_emn)

        interop_script = """
        const fs = require('fs');
        const egn = require('./dist/src/index.js');
        const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
        const decCond = egn.convertBinDataToEgnFile(Buffer.from(payload.egnbCond, 'base64'));
        const decExp = egn.convertBinDataToEgnFile(Buffer.from(payload.egnbExp, 'base64'));
        const decEmn = egn.binaryToEmn(Buffer.from(payload.emnb, 'base64'), { unpackGames: true });
        process.stdout.write(JSON.stringify({
          condHash: egn.hashBaselineEgn(decCond),
          expHash: egn.hashBaselineEgn(decExp),
          emnParams: decEmn.metadata.matchFormat.parameters,
          emnScores: egn.calculateEmnScores(decEmn).scores,
        }));
        """
        import base64

        interop_res = _run_node_json(
            interop_script,
            json.dumps(
                {
                    "egnbCond": base64.b64encode(py_egnb_cond).decode("ascii"),
                    "egnbExp": base64.b64encode(py_egnb_exp).decode("ascii"),
                    "emnb": base64.b64encode(py_emnb).decode("ascii"),
                }
            ),
        )
        expected_hash = hash_baseline_egn(unpack_egn_file(sample_egn))
        self.assertEqual(interop_res["condHash"], expected_hash)
        self.assertEqual(interop_res["expHash"], expected_hash)
        self.assertEqual(
            interop_res["emnParams"],
            {"unit": "TEAM", "scoring": "BOARD_A_MATCH"},
        )
        self.assertEqual(interop_res["emnScores"], calculate_emn_scores(sample_emn)["scores"])


if __name__ == "__main__":
    unittest.main()
