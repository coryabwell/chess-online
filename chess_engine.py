"""Complete chess rules engine (no dependencies).

Squares are 0..63, index = rank * 8 + file, where rank 0 is White's back rank (rank 1)
and file 0 is the a-file. Pieces are single characters: uppercase = White, lowercase = Black,
'.' = empty.
"""

FILES = "abcdefgh"
START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

KNIGHT_STEPS = [(1, 2), (2, 1), (2, -1), (1, -2), (-1, -2), (-2, -1), (-2, 1), (-1, 2)]
KING_STEPS = [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]
ROOK_DIRS = [(1, 0), (-1, 0), (0, 1), (0, -1)]
BISHOP_DIRS = [(1, 1), (1, -1), (-1, 1), (-1, -1)]


def sq_name(sq):
    return FILES[sq % 8] + str(sq // 8 + 1)


def parse_sq(name):
    return (int(name[1]) - 1) * 8 + FILES.index(name[0])


def color_of(p):
    return "w" if p.isupper() else "b"


class Move:
    __slots__ = ("frm", "to", "promo", "flag")

    def __init__(self, frm, to, promo=None, flag=None):
        self.frm, self.to, self.promo, self.flag = frm, to, promo, flag  # flag: ep|castle|double

    def uci(self):
        return sq_name(self.frm) + sq_name(self.to) + (self.promo.lower() if self.promo else "")


class Position:
    def __init__(self, fen=START_FEN):
        parts = fen.split()
        self.board = ["."] * 64
        for r_idx, row in enumerate(parts[0].split("/")):
            rank, f = 7 - r_idx, 0
            for ch in row:
                if ch.isdigit():
                    f += int(ch)
                else:
                    self.board[rank * 8 + f] = ch
                    f += 1
        self.turn = parts[1]
        self.castling = "" if parts[2] == "-" else parts[2]
        self.ep = None if parts[3] == "-" else parse_sq(parts[3])
        self.halfmove = int(parts[4]) if len(parts) > 4 else 0
        self.fullmove = int(parts[5]) if len(parts) > 5 else 1

    def copy(self):
        p = Position.__new__(Position)
        p.board = self.board[:]
        p.turn, p.castling, p.ep = self.turn, self.castling, self.ep
        p.halfmove, p.fullmove = self.halfmove, self.fullmove
        return p

    # ---------- attack detection ----------
    def attacked(self, sq, by):
        """Is square `sq` attacked by color `by`?"""
        b = self.board
        f, r = sq % 8, sq // 8
        # pawns
        pr = r - 1 if by == "w" else r + 1
        pawn = "P" if by == "w" else "p"
        if 0 <= pr < 8:
            for df in (-1, 1):
                if 0 <= f + df < 8 and b[pr * 8 + f + df] == pawn:
                    return True
        knight, king = ("N", "K") if by == "w" else ("n", "k")
        for df, dr in KNIGHT_STEPS:
            nf, nr = f + df, r + dr
            if 0 <= nf < 8 and 0 <= nr < 8 and b[nr * 8 + nf] == knight:
                return True
        for df, dr in KING_STEPS:
            nf, nr = f + df, r + dr
            if 0 <= nf < 8 and 0 <= nr < 8 and b[nr * 8 + nf] == king:
                return True
        rq = ("R", "Q") if by == "w" else ("r", "q")
        bq = ("B", "Q") if by == "w" else ("b", "q")
        for dirs, attackers in ((ROOK_DIRS, rq), (BISHOP_DIRS, bq)):
            for df, dr in dirs:
                nf, nr = f + df, r + dr
                while 0 <= nf < 8 and 0 <= nr < 8:
                    p = b[nr * 8 + nf]
                    if p != ".":
                        if p in attackers:
                            return True
                        break
                    nf += df
                    nr += dr
        return False

    def king_sq(self, color):
        return self.board.index("K" if color == "w" else "k")

    def in_check(self, color=None):
        color = color or self.turn
        return self.attacked(self.king_sq(color), "b" if color == "w" else "w")

    # ---------- move generation ----------
    def pseudo_moves(self):
        b, me = self.board, self.turn
        them = "b" if me == "w" else "w"
        out = []
        for sq in range(64):
            p = b[sq]
            if p == "." or color_of(p) != me:
                continue
            f, r = sq % 8, sq // 8
            kind = p.upper()
            if kind == "P":
                d = 1 if me == "w" else -1
                start_r, last_r = (1, 7) if me == "w" else (6, 0)
                nr = r + d
                if 0 <= nr < 8:
                    one = nr * 8 + f
                    if b[one] == ".":
                        self._add_pawn(out, sq, one, nr == last_r)
                        two = (r + 2 * d) * 8 + f
                        if r == start_r and b[two] == ".":
                            out.append(Move(sq, two, flag="double"))
                    for df in (-1, 1):
                        nf = f + df
                        if 0 <= nf < 8:
                            t = nr * 8 + nf
                            if b[t] != "." and color_of(b[t]) == them and b[t] not in "Kk":
                                self._add_pawn(out, sq, t, nr == last_r)
                            elif t == self.ep:
                                out.append(Move(sq, t, flag="ep"))
            elif kind in "NK":
                for df, dr in KNIGHT_STEPS if kind == "N" else KING_STEPS:
                    nf, nr = f + df, r + dr
                    if 0 <= nf < 8 and 0 <= nr < 8:
                        t = nr * 8 + nf
                        if b[t] == "." or (color_of(b[t]) == them and b[t] not in "Kk"):
                            out.append(Move(sq, t))
                if kind == "K":
                    self._castles(out, sq, me, them)
            else:
                dirs = ROOK_DIRS if kind == "R" else BISHOP_DIRS if kind == "B" else ROOK_DIRS + BISHOP_DIRS
                for df, dr in dirs:
                    nf, nr = f + df, r + dr
                    while 0 <= nf < 8 and 0 <= nr < 8:
                        t = nr * 8 + nf
                        if b[t] == ".":
                            out.append(Move(sq, t))
                        else:
                            if color_of(b[t]) == them and b[t] not in "Kk":
                                out.append(Move(sq, t))
                            break
                        nf += df
                        nr += dr
        return out

    @staticmethod
    def _add_pawn(out, frm, to, promotes):
        if promotes:
            for pr in "QRBN":
                out.append(Move(frm, to, promo=pr))
        else:
            out.append(Move(frm, to))

    def _castles(self, out, sq, me, them):
        b = self.board
        home = 4 if me == "w" else 60
        if sq != home:
            return
        ks, qs = ("K", "Q") if me == "w" else ("k", "q")
        rook = "R" if me == "w" else "r"
        if ks in self.castling and b[home + 3] == rook and b[home + 1] == "." and b[home + 2] == ".":
            if not any(self.attacked(s, them) for s in (home, home + 1, home + 2)):
                out.append(Move(home, home + 2, flag="castle"))
        if qs in self.castling and b[home - 4] == rook and all(b[home - i] == "." for i in (1, 2, 3)):
            if not any(self.attacked(s, them) for s in (home, home - 1, home - 2)):
                out.append(Move(home, home - 2, flag="castle"))

    def legal_moves(self):
        res = []
        for m in self.pseudo_moves():
            nxt = self.play(m)
            if not nxt.in_check(self.turn):
                res.append(m)
        return res

    # ---------- making moves ----------
    def play(self, m):
        """Return a new Position with move m applied (assumes pseudo-legal)."""
        p = self.copy()
        b = p.board
        piece = b[m.frm]
        captured = b[m.to]
        me = self.turn
        b[m.to] = piece
        b[m.frm] = "."
        if m.flag == "ep":
            cap_sq = m.to - 8 if me == "w" else m.to + 8
            captured = b[cap_sq]
            b[cap_sq] = "."
        if m.promo:
            b[m.to] = m.promo if me == "w" else m.promo.lower()
        if m.flag == "castle":
            if m.to > m.frm:  # king side
                b[m.frm + 1], b[m.frm + 3] = b[m.frm + 3], "."
            else:
                b[m.frm - 1], b[m.frm - 4] = b[m.frm - 4], "."
        # castling rights
        rights = p.castling
        if piece == "K":
            rights = rights.replace("K", "").replace("Q", "")
        elif piece == "k":
            rights = rights.replace("k", "").replace("q", "")
        for corner, right in ((0, "Q"), (7, "K"), (56, "q"), (63, "k")):
            if m.frm == corner or m.to == corner:
                rights = rights.replace(right, "")
        p.castling = rights
        p.ep = (m.frm + m.to) // 2 if m.flag == "double" else None
        p.halfmove = 0 if piece.upper() == "P" or captured != "." else self.halfmove + 1
        if me == "b":
            p.fullmove += 1
        p.turn = "b" if me == "w" else "w"
        return p

    # ---------- notation & status ----------
    def san(self, m, legal=None):
        legal = legal if legal is not None else self.legal_moves()
        piece = self.board[m.frm].upper()
        if m.flag == "castle":
            s = "O-O" if m.to > m.frm else "O-O-O"
        else:
            capture = self.board[m.to] != "." or m.flag == "ep"
            if piece == "P":
                s = (FILES[m.frm % 8] + "x" if capture else "") + sq_name(m.to)
                if m.promo:
                    s += "=" + m.promo
            else:
                rivals = [o for o in legal if o.to == m.to and o.frm != m.frm
                          and self.board[o.frm].upper() == piece]
                dis = ""
                if rivals:
                    if all(o.frm % 8 != m.frm % 8 for o in rivals):
                        dis = FILES[m.frm % 8]
                    elif all(o.frm // 8 != m.frm // 8 for o in rivals):
                        dis = str(m.frm // 8 + 1)
                    else:
                        dis = sq_name(m.frm)
                s = piece + dis + ("x" if capture else "") + sq_name(m.to)
        nxt = self.play(m)
        if nxt.in_check():
            s += "#" if not nxt.legal_moves() else "+"
        return s

    def repetition_key(self, legal=None):
        """Key for threefold repetition: placement, side to move, castling rights and
        en-passant square (only when an en-passant capture is actually legal)."""
        legal = legal if legal is not None else self.legal_moves()
        ep = self.ep if any(m.flag == "ep" for m in legal) else None
        return ("".join(self.board), self.turn, self.castling, ep)

    def insufficient_material(self):
        """Neither side can possibly checkmate: K v K, K+minor v K, or only same-colored bishops."""
        others = [(sq, p) for sq, p in enumerate(self.board) if p not in ".Kk"]
        if not others:
            return True
        if len(others) == 1 and others[0][1].upper() in "NB":
            return True
        if all(p.upper() == "B" for _, p in others):
            shades = {(sq % 8 + sq // 8) % 2 for sq, _ in others}
            return len(shades) == 1
        return False

    def has_only_king(self, color):
        return all(p in ".Kk" or color_of(p) != color for p in self.board)


def perft(pos, depth):
    if depth == 0:
        return 1
    return sum(perft(pos.play(m), depth - 1) for m in pos.legal_moves())
