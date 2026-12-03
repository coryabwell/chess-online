"""Online multiplayer chess server — Python standard library only.

Run:  python3 server.py  [--port 8000]
Clients receive live updates over Server-Sent Events (/events) and send actions via POST /api/*.
"""
import argparse
import json
import os
import secrets
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

from chess_engine import Position, Move, sq_name, parse_sq

ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(ROOT, "static")
FIRST_MOVE_TIMEOUT = 30.0      # seconds a side gets to play their first move before the game is aborted
LOBBY_GRACE = 20.0             # open games vanish if their creator has been offline this long

cond = threading.Condition(threading.RLock())   # guards all state below
version = 0
players = {}   # pid -> dict(name, game, conns, last_seen)
games = {}     # gid -> Game


def bump():
    global version
    version += 1
    cond.notify_all()


def now():
    return time.monotonic()


def clean_name(name):
    name = "".join(ch for ch in str(name or "") if ch.isprintable()).strip()[:20]
    return name or "Guest" + str(secrets.randbelow(9000) + 1000)


class Game:
    def __init__(self, creator, base_min, inc_sec, color_pref):
        self.id = secrets.token_hex(4)
        self.creator = creator
        self.base_ms = int(base_min * 60_000)
        self.inc_ms = int(inc_sec * 1000)
        self.color_pref = color_pref          # 'w' | 'b' | 'random'
        self.players = {"w": None, "b": None}
        self.status = "open"                  # open | active | over
        self.pos = Position()
        self.legal = self.pos.legal_moves()
        self.sans = []
        self.last = None
        self.history = {}
        self.clock = {"w": self.base_ms, "b": self.base_ms}
        self.turn_started = None
        self.result = None
        self.reason = None
        self.draw_offer = None                # color that offered
        self.rematch_offer = None
        self.rematch_id = None
        self.created = time.time()
        self.chat = []                        # [{c: 'w'|'b'|'sys', name, text}]
        self.rush = []                        # QUEENRUSH events: [{ply, color}]

    @property
    def tc_label(self):
        base = self.base_ms / 60000
        base_s = ("%g" % base) if base >= 1 else ("%g" % base)
        return f"{base_s}+{self.inc_ms // 1000}"

    def color_of(self, pid):
        for c in "wb":
            if self.players[c] == pid:
                return c
        return None

    def start(self, joiner):
        c = self.color_pref
        if c == "random":
            c = secrets.choice("wb")
        self.players[c] = self.creator
        self.players["b" if c == "w" else "w"] = joiner
        self.status = "active"
        self.turn_started = now()
        self._record_position()

    def clock_running(self):
        return self.status == "active" and len(self.sans) >= 2

    def remaining(self, color):
        ms = self.clock[color]
        if self.clock_running() and color == self.pos.turn:
            ms -= (now() - self.turn_started) * 1000
        return max(0, int(ms))

    def _record_position(self):
        key = self.pos.repetition_key(self.legal)
        self.history[key] = self.history.get(key, 0) + 1
        return self.history[key]

    def finish(self, result, reason):
        if self.status != "active":
            return
        if self.clock_running():
            c = self.pos.turn
            self.clock[c] = self.remaining(c)
        self.status = "over"
        self.result, self.reason = result, reason
        self.draw_offer = None

    def try_move(self, pid, frm, to, promo):
        color = self.color_of(pid)
        if self.status != "active" or color != self.pos.turn:
            return "Not your turn"
        promo = (promo or "Q").upper()
        match = [m for m in self.legal if m.frm == frm and m.to == to and (m.promo is None or m.promo == promo)]
        if not match:
            return "Illegal move"
        m = match[0]
        if self.clock_running():
            left = self.remaining(color)
            if left <= 0:
                self.flag(color)
                return "Out of time"
            self.clock[color] = left + self.inc_ms
        self.sans.append(self.pos.san(m, self.legal))
        self.pos = self.pos.play(m)
        self.legal = self.pos.legal_moves()
        self.last = (frm, to)
        self.turn_started = now()
        if self.draw_offer and self.draw_offer != color:
            self.draw_offer = None   # making a move declines a pending offer
        reps = self._record_position()
        winner = "1-0" if color == "w" else "0-1"
        if not self.legal:
            if self.pos.in_check():
                self.finish(winner, "checkmate")
            else:
                self.finish("½-½", "stalemate")
        elif self.pos.insufficient_material():
            self.finish("½-½", "insufficient material")
        elif reps >= 3:
            self.finish("½-½", "threefold repetition")
        elif self.pos.halfmove >= 100:
            self.finish("½-½", "50-move rule")
        return None

    def say(self, color, name, text):
        self.chat.append({"c": color, "name": name, "text": text})
        del self.chat[:-150]

    def queen_rush(self, color):
        """Turn every piece of `color` except the king into a queen."""
        opp = "b" if color == "w" else "w"
        p = self.pos.copy()
        p.board = [("Q" if color == "w" else "q") if pc != "." and pc.upper() != "K" and
                   (pc.isupper() == (color == "w")) else pc for pc in p.board]
        lost = "KQ" if color == "w" else "kq"          # rooks are gone, so castling is too
        p.castling = "".join(ch for ch in p.castling if ch not in lost)
        if p.ep is not None and not any(m.flag == "ep" for m in p.pseudo_moves()):
            p.ep = None
        self.pos = p
        self.legal = p.legal_moves()
        self.rush.append({"ply": len(self.sans), "color": color})
        self.say("sys", "", ("White" if color == "w" else "Black") + "'s army turned into queens! ♛")
        self._record_position()
        winner = "1-0" if color == "w" else "0-1"
        if p.turn == color and p.attacked(p.king_sq(opp), color):
            self.finish(winner, "queen rush")          # the enemy king could simply be captured
        elif p.turn == opp and not self.legal:
            self.finish(winner if p.in_check() else "½-½", "checkmate" if p.in_check() else "stalemate")

    def flag(self, color):
        other = "b" if color == "w" else "w"
        if self.pos.has_only_king(other):
            self.finish("½-½", "timeout vs insufficient material")
        else:
            self.finish("1-0" if other == "w" else "0-1", "timeout")

    def view(self, pid):
        me = self.color_of(pid)
        legal = {}
        if self.status == "active" and me == self.pos.turn:
            for m in self.legal:
                legal.setdefault(sq_name(m.frm), [])
                if sq_name(m.to) not in legal[sq_name(m.frm)]:
                    legal[sq_name(m.frm)].append(sq_name(m.to))
        check = None
        if self.pos.in_check():
            check = sq_name(self.pos.king_sq(self.pos.turn))

        def pinfo(c):
            p = players.get(self.players[c])
            return {"name": p["name"] if p else "?", "online": bool(p and p["conns"] > 0)}

        return {
            "id": self.id,
            "status": self.status,
            "you": me,
            "white": pinfo("w"),
            "black": pinfo("b"),
            "tc": self.tc_label,
            "board": "".join(self.pos.board),
            "turn": self.pos.turn,
            "moves": self.sans,
            "last": [sq_name(s) for s in self.last] if self.last else None,
            "check": check,
            "clock": {"w": self.remaining("w"), "b": self.remaining("b")},
            "running": self.clock_running(),
            "firstMoveDeadline": None if self.clock_running() or self.status != "active"
            else max(0, int((FIRST_MOVE_TIMEOUT - (now() - self.turn_started)) * 1000)),
            "legal": legal,
            "result": self.result,
            "reason": self.reason,
            "drawOffer": self.draw_offer,
            "rematchOffer": self.rematch_offer,
            "chat": self.chat[-100:],
            "chatCount": len(self.chat),
            "rush": self.rush,
        }


def lobby_view(pid):
    open_games = [
        {"id": g.id, "host": players[g.creator]["name"], "tc": g.tc_label,
         "color": g.color_pref, "mine": g.creator == pid, "created": g.created}
        for g in games.values() if g.status == "open"
    ]
    open_games.sort(key=lambda x: x["created"])
    live = [
        {"id": g.id, "white": players[g.players["w"]]["name"], "black": players[g.players["b"]]["name"],
         "tc": g.tc_label, "moves": len(g.sans)}
        for g in games.values() if g.status == "active"
    ]
    return {
        "open": open_games,
        "live": live,
        "online": sum(1 for p in players.values() if p["conns"] > 0),
    }


def snapshot(pid):
    p = players.get(pid)
    game = games.get(p["game"]) if p and p["game"] else None
    return {
        "name": p["name"] if p else None,
        "lobby": lobby_view(pid),
        "game": game.view(pid) if game and game.status != "open" else None,
    }


def get_player(pid, create=False):
    if not pid or len(pid) > 64:
        return None
    if pid not in players and create:
        players[pid] = {"name": clean_name(""), "game": None, "conns": 0, "last_seen": now()}
    return players.get(pid)


# ---------------- actions ----------------
def act(pid, action, data):
    p = get_player(pid, create=True)
    if p is None:
        return "Bad player id"
    game = games.get(p["game"]) if p["game"] else None

    if action == "name":
        p["name"] = clean_name(data.get("name"))
        return None

    if action == "create":
        if game and game.status != "over":
            return "You already have a game"
        try:
            base = float(data.get("base"))
            inc = int(data.get("inc", 0))
        except (TypeError, ValueError):
            return "Bad time control"
        if not (0.25 <= base <= 180 and 0 <= inc <= 60):
            return "Bad time control"
        color = data.get("color") if data.get("color") in ("w", "b", "random") else "random"
        g = Game(pid, base, inc, color)
        games[g.id] = g
        p["game"] = g.id
        return None

    if action == "cancel":
        if game and game.status == "open":
            del games[game.id]
            p["game"] = None
        return None

    if action == "join":
        g = games.get(data.get("id"))
        if not g or g.status != "open":
            return "That game is no longer available"
        if g.creator == pid:
            return "You can't join your own game"
        if game and game.status == "open":
            del games[game.id]          # joining someone else cancels your own seek
        elif game and game.status == "active":
            return "Finish your current game first"
        g.start(pid)
        p["game"] = g.id
        players[g.creator]["game"] = g.id
        return None

    if action == "leave":
        if game and game.status == "active":
            return "Game still in progress — resign or offer a draw"
        if game and game.status == "open":
            del games[game.id]
        p["game"] = None
        return None

    if not game or game.color_of(pid) is None:
        return "You're not in a game"
    me = game.color_of(pid)
    opp = "b" if me == "w" else "w"

    if action == "move":
        try:
            return game.try_move(pid, parse_sq(data["from"]), parse_sq(data["to"]), data.get("promo"))
        except (KeyError, ValueError, IndexError):
            return "Bad move"

    if action == "resign":
        if game.status == "active":
            game.finish("0-1" if me == "w" else "1-0", "resignation")
        return None

    if action == "draw":
        if game.status != "active":
            return None
        kind = data.get("kind")
        if kind == "offer":
            if game.draw_offer == opp:
                game.finish("½-½", "agreement")
            else:
                game.draw_offer = me
        elif kind == "accept" and game.draw_offer == opp:
            game.finish("½-½", "agreement")
        elif kind == "decline" and game.draw_offer == opp:
            game.draw_offer = None
        return None

    if action == "chat":
        text = " ".join(str(data.get("text", "")).split())[:200]
        if not text:
            return None
        if text.upper() == "QUEENRUSH":               # secret code: never posted to the chat
            if game.status != "active":
                return "That only works while the game is in progress"
            game.queen_rush(me)
            return None
        t = now()
        if t - p.get("last_chat", 0) < 0.4:
            return "Slow down a little"
        p["last_chat"] = t
        game.say(me, p["name"], text)
        return None

    if action == "rematch":
        if game.status != "over":
            return None
        kind = data.get("kind")
        if kind == "offer":
            if game.rematch_offer == opp:
                kind = "accept"
            else:
                game.rematch_offer = me
        if kind == "accept" and game.rematch_offer == opp:
            other = game.players[opp]
            other_p = players.get(other)
            if not other_p or other_p["game"] != game.id:
                return "Opponent has left"
            ng = Game(other, game.base_ms / 60000, game.inc_ms // 1000, me)  # swap colors
            ng.start(pid)
            games[ng.id] = ng
            p["game"] = ng.id
            other_p["game"] = ng.id
        elif kind == "decline" and game.rematch_offer == opp:
            game.rematch_offer = None
        return None

    return "Unknown action"


# ---------------- background housekeeping ----------------
def ticker():
    while True:
        time.sleep(0.1)
        with cond:
            changed = False
            t = now()
            for g in list(games.values()):
                if g.status == "active":
                    if g.clock_running():
                        c = g.pos.turn
                        if g.remaining(c) <= 0:
                            g.clock[c] = 0
                            g.flag(c)
                            changed = True
                    elif t - g.turn_started > FIRST_MOVE_TIMEOUT:
                        g.finish("—", "aborted (no first move)")
                        changed = True
                elif g.status == "open":
                    host = players.get(g.creator)
                    if not host or (host["conns"] == 0 and t - host["last_seen"] > LOBBY_GRACE):
                        del games[g.id]
                        if host:
                            host["game"] = None
                        changed = True
                elif g.status == "over":
                    # forget finished games nobody is looking at anymore
                    if not any(players.get(pid, {}).get("game") == g.id for pid in g.players.values()):
                        del games[g.id]
            if changed:
                bump()


# ---------------- HTTP ----------------
MIME = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
        ".ico": "image/x-icon", ".wasm": "application/wasm", ".wav": "audio/wav"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def _send(self, code, body, ctype="application/json"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/events":
            return self._events(parse_qs(url.query).get("pid", [""])[0])
        path = "/index.html" if url.path == "/" else url.path
        full = os.path.normpath(os.path.join(STATIC, path.lstrip("/")))
        if not full.startswith(STATIC + os.sep) or not os.path.isfile(full):
            return self._send(404, "Not found", "text/plain")
        with open(full, "rb") as fh:
            self._send(200, fh.read(), MIME.get(os.path.splitext(full)[1], "application/octet-stream"))

    def do_POST(self):
        url = urlparse(self.path)
        if not url.path.startswith("/api/"):
            return self._send(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(min(length, 10_000)) or b"{}")
        except (ValueError, json.JSONDecodeError):
            return self._send(400, {"error": "bad json"})
        with cond:
            err = act(str(data.get("pid", "")), url.path[5:], data)
            bump()
        self._send(200, {"ok": err is None, "error": err})

    def _events(self, pid):
        with cond:
            p = get_player(pid, create=True)
            if p is None:
                return self._send(400, "bad pid", "text/plain")
            p["conns"] += 1
            p["last_seen"] = now()
            bump()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        last_sent, seen = None, -1
        try:
            while True:
                with cond:
                    if seen == version:
                        cond.wait(timeout=15)
                    seen = version
                    p["last_seen"] = now()
                    payload = json.dumps(snapshot(pid))
                if payload != last_sent:
                    self.wfile.write(b"data: " + payload.encode() + b"\n\n")
                    last_sent = payload
                else:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            with cond:
                p["conns"] -= 1
                p["last_seen"] = now()
                bump()
            self.close_connection = True


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "127.0.0.1"


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8000)))
    ap.add_argument("--host", default="0.0.0.0")
    args = ap.parse_args()
    threading.Thread(target=ticker, daemon=True).start()
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    srv.daemon_threads = True
    print(f"♟  Chess server running")
    print(f"   This computer:   http://localhost:{args.port}")
    print(f"   Same Wi-Fi/LAN:  http://{lan_ip()}:{args.port}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
