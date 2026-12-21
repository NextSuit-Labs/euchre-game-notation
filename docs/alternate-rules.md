# Alternate Euchre Rules in EGN

Euchre is a game famous for its local "house rules" and regional variations. To account for this, the Euchre Game Notation (EGN) metadata includes a `ruleset` object. 

By defining these toggles, parsing engines can accurately reconstruct the game state and correctly validate behaviors that would otherwise be illegal in standard play.

Here are the alternate rules supported in EGN v1.7:

## `std` (boolean)
**Default:** `true`
When `true`, it enforces **"Stick the Dealer"** (if all players pass during both bidding rounds, the dealer is forced to call a trump suit, preventing a throw-in). 

## `min_rank` (integer)
**Default:** `9`
Defines the lowest card rank in the deck. While standard Euchre uses a 24-card deck (9s and up), some variations use a 32-card deck extending down to 7s (`min_rank: 7`).

## 🏁 Completion Conditions

A ruleset must define how a game is completed. This is controlled by two interrelated parameters, at least one of which must be active (non-zero):

### `winning_score` (integer)
* **Default:** `10`
* **Description:** Indicates the target score to win the game. If a team ends a hand with this many points or more, they win the game. A value of `0` disables the winning score limit.

### `num_deals` (integer)
* **Default:** `0` (or omitted)
* **Description:** Defines a fixed number of deals (hands) to play in a game. A value of `0` (or omitting the field) disables the deal limit.

### Interaction of limits
* **Mutually Exclusive Limits**: A ruleset enforces either a target score (`winning_score`) **OR** a fixed deal count (`num_deals`), but not both simultaneously.
* **Target Score Game**: Standard Euchre uses `winning_score` (default `10`).
* **Fixed Deal Game**: For fixed-hand games (e.g., progressive Euchre), omit `winning_score` (or set `winning_score` to `0`) and set `num_deals` to your deal limit (e.g., `8`).
* **At Least One Limit Required**: A ruleset cannot set both `winning_score` and `num_deals` to `0` nor have both be non-zero. A game must have a one and only one defined completion condition. If both are omitted, the winning condition will be a default `winning_score` of 10.

## `canadian` (boolean)
**Default:** `false`
Enables the **"Canadian Loner"** rule. Under this rule, if the dealer's partner orders up the `upCard` during the first round of bidding, the partner is forced to play the hand alone (`isAlone: true`).

## `loner_lead` (string)
**Default:** `"LEFT_OF_DEALER"`
Determines who leads the first trick when a player calls a loner (`isAlone: true`).
* `"LEFT_OF_DEALER"`: The lead remains unchanged; the player to the left of the dealer leads.
* `"LEFT_OF_LONER"`: The lead shifts to the player immediately to the left of the player going alone.

## `loner_march_score` (integer)
**Default:** `4`
The number of points awarded to the loner's team when they win all 5 tricks (a "march"). Standard rules award 4, but it can be changed to 5 or 3.

## `loner_euchred_score` (integer)
**Default:** `2`
The number of points awarded to the defending team when a loner is euchred (fails to win at least 3 tricks). Standard rules award 2, but some groups apply a higher penalty.

## `defend_alone` (boolean)
**Default:** `false`
When an opponent calls a loner, allows a single defender to "go alone" against them, dropping their partner from the hand. If the defender succeeds (wins 3 or more tricks), they get 4 points. Only the individual defender plays; their partner sits out.

When active, the defending player's seat index is recorded in the `EUCHRE_BIDDING` phase via the `aloneDefender` field. A value of `-1` (or the field being absent) means no one chose to defend alone. This field is only meaningful when `isAlone: true` and the ruleset has `defend_alone: true`.

## `farmers` (boolean)
**Default:** `false`
Allows a **"Farmer's Hand"**. If a player receives three or more 9s and 10s (the "farm" cards), or "Ace no face" in some rulesets, they can declare it. Depending on the specific house rules, this might force a misdeal or allow them to exchange cards.

## `partners_best` (boolean)
**Default:** `false`
Also known as **"Call for Best"**. When a player calls a loner, this rule allows their partner to pass them their best card face down. The loner then discards one card to bring their hand back to 5 before play begins. This action is recorded in the `EUCHRE_BIDDING` phase using the `cardExchanges` array if known.

## `go_under` (boolean)
**Default:** `false`
Also known as **"Bottoms"**. If a player holds a remarkably poor hand (e.g., three 9s and 10s, or no face cards), they may swap three cards with the kitty cards. This action is recorded in the `EUCHRE_BIDDING` phase using the `cardExchanges` array if known:
* **Observed swap (player → kitty only):** Set `sender` to the player's seat and omit `receiver` (e.g., `{ "sender": 1, "cards": ["9s", "9c", "Ts"] }`).
* **Known kitty pickup (kitty → player):** Set `receiver` to the player's seat and omit `sender` (e.g., `{ "receiver": 1, "cards": ["As", "Kd", "Jh"] }`).
* **Player-to-player swap (e.g., `partners_best`):** Set both `sender` and `receiver`. At least one of `sender` or `receiver` is required on every `cardExchanges` entry.

## `joker` (boolean)
**Default:** `false`
Introduces the Joker (or "Benny") to the deck as the highest-ranking trump card, beating even the Right Bower. In EGN, the Benny is represented as `"B"` in hands, discards, exchanges, and trick play.

When the Benny is turned up as `initialState.upCard`, EGN supports both common house rules:
* **`"Bs"`, `"Bh"`, `"Bd"`, or `"Bc"`**: Indicates the dealer named that suit (`s`, `h`, `d`, or `c`) prior to looking at their hand.
* **`"B"`**: Indicates the rule where a turned-up Benny is always Spades (`"s"`).

In both cases, if the Benny is picked up and later played or discarded, it is recorded simply as `"B"`. Under No Trump (`"n"`), the Benny acts as a solo trump card; under Low No Trump (`"l"`), it is a worthless card.

## `num_players` (integer)
**Default:** `4`
The number of active players in the game. Standard Euchre is played with 4 players (two teams of two). Some variants support 2-player, 3-player (cutthroat), or 5–6-player formats with adjusted deck sizes and scoring. When set to a value other than 4, parsers should adjust lead determination, team assignment, and scoring accordingly.

## `allow_no_trump` (boolean)
**Default:** `false`
Allows players to bid **"No Trump"** during the second round of bidding. In EGN, this is recorded as a `"n"` call in the `calls` array. When No Trump is active, tricks are won strictly by the highest card of the lead suit.

## `fast_break` (boolean)
**Default:** `false`
If the defending team (the team that did not call trump) gets the first two tricks and then loses the last three, the score for that hand is 0 for both teams. The deal proceeds to the next player as normal.

## `four_trick_tokens` (boolean)
**Default:** `false`
If the calling team on a non-loner gets exactly 4 tricks, they get a token (in addition to the normal 1 point for 3-4 tricks). If, at any point in the game, they get to 4 tokens, they turn all their tokens in for 1 extra point. This extra point can end the game if it takes them to the winning score.

## `loner_requires_all_tricks` (boolean)
**Default:** `false`
When a player goes alone (`isAlone: true`), they must take all 5 tricks to earn the loner march score (`loner_march_score`). If they lose even a single trick (taking 4 or fewer), it counts as a euchre and the defending team is awarded `loner_euchred_score`.

## `super_euchre` (boolean)
**Default:** `false`
If the defending team takes all 5 tricks against the makers, they are awarded the same number of points as a loner march (`loner_march_score`, default `4`) instead of the standard euchre score.

## `allow_low_no_trump` (boolean)
**Default:** `false`
Allows players to bid **"Low No Trump"** during the second round of bidding, recorded as `"l"` in the `calls` array. Plays like No Trump (no trump suit or bowers; tricks are won by the lead suit), except card ranks are inverted so that `9`s (or `min_rank`) are high instead of Aces (`9 > T > J > Q > K > A`).

## `win_by_two` (boolean)
**Default:** `false`
The game does not end until a team has reached at least `winning_score` **and** leads the opposing team by 2 or more points. Ignored for non-winning-score games (such as fixed `num_deals` games).

## `maker_must_take_one_more` (boolean)
**Default:** `false`
The making team must take at least 4 of the 5 tricks to earn 1 point (taking all 5 still scores a march). Taking 3 or fewer tricks results in a euchre for the defending team.

## `dealer_bids_first` (boolean)
**Default:** `false`
The dealer begins the bidding (index `0` in the `calls` array) rather than seat 1 (the player to the left of the dealer), with bidding proceeding clockwise from the dealer.

---

## Binary Format Compatibility
All ruleset flags are preserved in **Expanded Binary** (`.expanded.egnb`, `0x00`). Games using `joker` (`"B"` / `"B[shdc]"`), `allow_no_trump` (`"n"`), `allow_low_no_trump` (`"l"`), or `cardExchanges` (`partners_best`, `go_under`, `farmers`) should use **Expanded Binary** rather than Condensed Bitpacked (`.egnb`, `0x01`). See [Binary Format Ruleset Compatibility](binary-format.md#-8-binary-format-ruleset-compatibility) for the full matrix.
