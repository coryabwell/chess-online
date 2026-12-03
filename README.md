# Chess Online

Real-time multiplayer chess. Pure Python standard library, no installs needed.

## Run

```bash
cd ~/chess-online
python3 server.py            # http://localhost:8000
python3 server.py --port 9000
```

The server prints a LAN address. Anyone on the same Wi-Fi can open it and play.
To play over the internet, expose the port with a tunnel (e.g. `cloudflared tunnel --url http://localhost:8000`)
or deploy `server.py` to any host that runs Python (it respects the `PORT` env var).

Tip: each browser tab is its own player, so you can test by opening two tabs.

## Features
- Lobby: choose a username, create a game (bullet → classical presets or custom time + increment, pick White/Black/random), join open games, see games in progress
- Click or drag to move; selected piece is highlighted and legal moves show grey dots (rings on captures)
- All rules enforced server-side: castling, en passant, promotion (with picker), check, pins
- Game endings: checkmate, stalemate, threefold repetition, 50-move rule, insufficient material, timeout (draw if opponent has only a king), resignation, draw by agreement (offer/accept/decline)
- Clocks are server-authoritative with increment; start after both sides' first move, game aborts if a first move isn't played within 30s
- Rematch (colours swap), move list in SAN, check highlight
- Sliding piece animations, animated game-start / result popups, synthesized wooden move/capture/check/castle sounds
- **Solo** tab: play both sides on one board (undo, flip, optional auto-flip); the game is kept across reloads
- **Review** tab: Stockfish 19 (WebAssembly, runs in the browser) analyses every move of a finished game
  - classifies moves (brilliant / best / excellent / good / inaccuracy / mistake / blunder), accuracy %, eval bar + graph
  - explains why: hanging pieces, forks, pins/skewers, allowed or missed mates, missed material wins
  - play your own moves on the review board to explore lines (they get graded too); **Best move** button shows the engine's move + line
  - finished online and solo games are saved automatically; you can also paste a PGN

Stockfish 19 lite (stockfish.js by Nathan Rugg, GPLv3) lives in `static/engine/`.
Piece artwork: "cburnett" set by Colin M.L. Burnett (CC BY-SA 3.0), recoloured.
