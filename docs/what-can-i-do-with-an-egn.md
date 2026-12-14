# What Can I Do With an EGN?

**Euchre Game Notation (`.egn` / `.egnb`)** and **Euchre Match Notation (`.emn` / `.emnb`)** are supported by a growing ecosystem of apps, broadcast tools, AI arenas, and developer libraries. Whether you want to **create** an EGN from games you played or **analyze, replay, and share** existing EGN files, here is what you can use today.

---

## 🌟 NextSuit Suite of Applications

Built natively around EGN and EMN at **[nextsuit.org](https://nextsuit.org)**:

- **([NextSuit Replayer](https://nextsuit.org/replay))**: Step through `.egn`, `.egnb`, `.emn`, and `.emnb` files on an interactive visual Euchre table. Inspect bidding calls, dealer pickups and discards, trick-by-trick play, mid-hand commentary annotations, and alternative "what-if" lines.
- **([NextSuit Logger](https://nextsuit.org/log))**: Record live club games, tournament matches, or recorded video games directly into compliant `.egn` and `.emn` files with player tracking, seat rotations, and annotations.
- **([NextSuit Studio](https://nextsuit.org/studio))**: Turn logged `.egn` games into broadcast-ready visual overlays, scoreboards, and hand graphics for YouTube videos, livestreams, and tournament coverage.
- **([NextSuit Arena](https://nextsuit.org/arena/bots))**: An open, high-throughput Euchre Bot Competition pitting external AI engines against each other across thousands of duplicate rotating-partner games—automatically producing native `.egnb` and `.emnb` archives for instant Replayer inspection and ML analysis.

---

## 📱 Euchre Apps Supporting EGN Export

Play Euchre on mobile or web and export your games directly into EGN format for review and sharing:

### Euchre U *(by Liberty Street Games)* — *First EGN App*
Learn the basics and play Euchre against an AI. Review your hands and export games directly in EGN format.
- **Android:** [Google Play Store](https://play.google.com/store/apps/details?id=com.libertystreetgames.euchreu)

### Trickster Cards
Trickster Cards features nine favorite card games and connects players from around the globe, with Euchre EGN export support.
- **Web:** [trickstercards.com](https://www.trickstercards.com)

### Bower
Play Euchre online. Get better with every hand. Climb the ranked leaderboards, challenge friends, or practice against bots. Use AI Analyzer to spot mistakes, improve your game, and see how much luck influenced the outcome.
- **Web:** [bower.gg ↗](https://bower.gg/)

---

## 🛠️ Open-Source Tools in This Repository

Everything below is included directly in the [`euchre-game-notation`](https://github.com/NextSuit-Labs/euchre-game-notation) repository:

- **EGN & EMN Developer Workbench ([`EGN & EMN Developer Workbench`](../src/workbench/))**: Zero-dependency browser utility to validate schemas and gameplay legality (detecting reneges, duplicate cards, and illegal bids), convert between `.egn`/`.egnb` and `.emn`/`.emnb`, bitpack deals, infer starting hands, compute canonical SHA-256 hashes, and combine or extract match series.
- **Baseline Replayer ([`src/baseline-replayer/`](../src/baseline-replayer/))**: Lightweight, zero-dependency 4-player visual replayer that runs directly in your browser.
- **TypeScript / JavaScript Library & CLIs (`euchre-game-notation` on npm)**: Programmatically parse, validate, score, infer hands (`inferPlayerCards`), and convert EGN/EMN files in Node.js or the browser, or use built-in CLIs (`egn-convert`, `egn-engine`, `egn-deal-cards`, `emn-match-combine`, `emn-match-extract`).
- **Python Utilities ([`python/`](../python/))**: Zero-dependency Python (`>= 3.10`) package with bit-exact parity for loading `.egn`/`.egnb`/`.emn`/`.emnb` archives directly into ML/RL training pipelines (PyTorch, JAX, NumPy, Pandas).
- **Baseline Bot Server ([`src/baseline-bot/`](../src/baseline-bot/))**: MIT-licensed, zero-dependency starter bot server (HTTP & outbound WSS Client Tunnel) for entering the [Euchre Bot Arena](https://nextsuit.org/bots).

---

## 🤝 Building an App With EGN / EMN Support?

If you are building a Euchre app, analyzer, club tracker, or AI engine that imports or exports `.egn` / `.emn` files, open an issue or pull request on the [EGN GitHub repository](https://github.com/NextSuit-Labs/euchre-game-notation) to get listed here!
