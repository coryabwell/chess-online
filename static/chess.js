/* Chess rules in the browser (port of chess_engine.py) + tactical helpers for game review.
   Squares 0..63: index = rank*8 + file, rank 0 = rank "1", file 0 = "a". Uppercase = White. */
(function (root) {
  "use strict";
  const FILES = "abcdefgh";
  const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
  const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const ROOK_D = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const BISHOP_D = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  const VALUE = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 100 };
  const NAME = { P: "pawn", N: "knight", B: "bishop", R: "rook", Q: "queen", K: "king" };

  const sqName = s => FILES[s % 8] + (Math.floor(s / 8) + 1);
  const parseSq = n => (parseInt(n[1], 10) - 1) * 8 + FILES.indexOf(n[0]);
  const colorOf = p => (p === p.toUpperCase() ? "w" : "b");
  const other = c => (c === "w" ? "b" : "w");
  const onBoard = (f, r) => f >= 0 && f < 8 && r >= 0 && r < 8;

  class Position {
    constructor(fen = START_FEN) {
      const parts = fen.trim().split(/\s+/);
      this.board = new Array(64).fill(".");
      parts[0].split("/").forEach((row, i) => {
        let f = 0;
        const rank = 7 - i;
        for (const ch of row) {
          if (/\d/.test(ch)) f += +ch;
          else this.board[rank * 8 + f++] = ch;
        }
      });
      this.turn = parts[1] || "w";
      this.castling = !parts[2] || parts[2] === "-" ? "" : parts[2];
      this.ep = !parts[3] || parts[3] === "-" ? null : parseSq(parts[3]);
      this.halfmove = parts[4] ? +parts[4] : 0;
      this.fullmove = parts[5] ? +parts[5] : 1;
    }
    copy() {
      const p = Object.create(Position.prototype);
      p.board = this.board.slice();
      p.turn = this.turn; p.castling = this.castling; p.ep = this.ep;
      p.halfmove = this.halfmove; p.fullmove = this.fullmove;
      return p;
    }
    fen() {
      const rows = [];
      for (let r = 7; r >= 0; r--) {
        let row = "", empty = 0;
        for (let f = 0; f < 8; f++) {
          const p = this.board[r * 8 + f];
          if (p === ".") empty++;
          else { if (empty) row += empty; empty = 0; row += p; }
        }
        if (empty) row += empty;
        rows.push(row);
      }
      return `${rows.join("/")} ${this.turn} ${this.castling || "-"} ${this.ep == null ? "-" : sqName(this.ep)} ${this.halfmove} ${this.fullmove}`;
    }

    /* ---------- attacks ---------- */
    // squares from which pieces of color `by` attack `sq`
    attackers(sq, by) {
      const b = this.board, f = sq % 8, r = Math.floor(sq / 8), out = [];
      const pr = by === "w" ? r - 1 : r + 1, pawn = by === "w" ? "P" : "p";
      for (const df of [-1, 1]) if (onBoard(f + df, pr) && b[pr * 8 + f + df] === pawn) out.push(pr * 8 + f + df);
      const [kn, kg] = by === "w" ? ["N", "K"] : ["n", "k"];
      for (const [df, dr] of KNIGHT) if (onBoard(f + df, r + dr) && b[(r + dr) * 8 + f + df] === kn) out.push((r + dr) * 8 + f + df);
      for (const [df, dr] of KING) if (onBoard(f + df, r + dr) && b[(r + dr) * 8 + f + df] === kg) out.push((r + dr) * 8 + f + df);
      const rq = by === "w" ? "RQ" : "rq", bq = by === "w" ? "BQ" : "bq";
      for (const [dirs, set] of [[ROOK_D, rq], [BISHOP_D, bq]]) {
        for (const [df, dr] of dirs) {
          let nf = f + df, nr = r + dr;
          while (onBoard(nf, nr)) {
            const p = b[nr * 8 + nf];
            if (p !== ".") { if (set.includes(p)) out.push(nr * 8 + nf); break; }
            nf += df; nr += dr;
          }
        }
      }
      return out;
    }
    attacked(sq, by) { return this.attackers(sq, by).length > 0; }
    // squares attacked by the piece standing on `sq`
    attacksFrom(sq) {
      const b = this.board, p = b[sq], f = sq % 8, r = Math.floor(sq / 8), out = [];
      if (p === ".") return out;
      const k = p.toUpperCase();
      if (k === "P") {
        const d = p === "P" ? 1 : -1;
        for (const df of [-1, 1]) if (onBoard(f + df, r + d)) out.push((r + d) * 8 + f + df);
      } else if (k === "N" || k === "K") {
        for (const [df, dr] of k === "N" ? KNIGHT : KING) if (onBoard(f + df, r + dr)) out.push((r + dr) * 8 + f + df);
      } else {
        const dirs = k === "R" ? ROOK_D : k === "B" ? BISHOP_D : ROOK_D.concat(BISHOP_D);
        for (const [df, dr] of dirs) {
          let nf = f + df, nr = r + dr;
          while (onBoard(nf, nr)) { out.push(nr * 8 + nf); if (b[nr * 8 + nf] !== ".") break; nf += df; nr += dr; }
        }
      }
      return out;
    }
    kingSq(c) { return this.board.indexOf(c === "w" ? "K" : "k"); }
    inCheck(c = this.turn) { return this.attacked(this.kingSq(c), other(c)); }

    /* ---------- move generation ---------- */
    pseudoMoves() {
      const b = this.board, me = this.turn, them = other(me), out = [];
      const addPawn = (frm, to, promotes) => {
        if (promotes) for (const pr of "QRBN") out.push({ from: frm, to, promo: pr });
        else out.push({ from: frm, to });
      };
      for (let sq = 0; sq < 64; sq++) {
        const p = b[sq];
        if (p === "." || colorOf(p) !== me) continue;
        const f = sq % 8, r = Math.floor(sq / 8), kind = p.toUpperCase();
        if (kind === "P") {
          const d = me === "w" ? 1 : -1, startR = me === "w" ? 1 : 6, lastR = me === "w" ? 7 : 0, nr = r + d;
          if (nr < 0 || nr > 7) continue;
          const one = nr * 8 + f;
          if (b[one] === ".") {
            addPawn(sq, one, nr === lastR);
            const two = (r + 2 * d) * 8 + f;
            if (r === startR && b[two] === ".") out.push({ from: sq, to: two, flag: "double" });
          }
          for (const df of [-1, 1]) {
            const nf = f + df;
            if (nf < 0 || nf > 7) continue;
            const t = nr * 8 + nf;
            if (b[t] !== "." && colorOf(b[t]) === them && !"Kk".includes(b[t])) addPawn(sq, t, nr === lastR);
            else if (t === this.ep) out.push({ from: sq, to: t, flag: "ep" });
          }
        } else if (kind === "N" || kind === "K") {
          for (const [df, dr] of kind === "N" ? KNIGHT : KING) {
            const nf = f + df, nr = r + dr;
            if (!onBoard(nf, nr)) continue;
            const t = nr * 8 + nf;
            if (b[t] === "." || (colorOf(b[t]) === them && !"Kk".includes(b[t]))) out.push({ from: sq, to: t });
          }
          if (kind === "K") this._castles(out, sq, me, them);
        } else {
          const dirs = kind === "R" ? ROOK_D : kind === "B" ? BISHOP_D : ROOK_D.concat(BISHOP_D);
          for (const [df, dr] of dirs) {
            let nf = f + df, nr = r + dr;
            while (onBoard(nf, nr)) {
              const t = nr * 8 + nf;
              if (b[t] === ".") out.push({ from: sq, to: t });
              else { if (colorOf(b[t]) === them && !"Kk".includes(b[t])) out.push({ from: sq, to: t }); break; }
              nf += df; nr += dr;
            }
          }
        }
      }
      return out;
    }
    _castles(out, sq, me, them) {
      const b = this.board, home = me === "w" ? 4 : 60;
      if (sq !== home) return;
      const [ks, qs, rook] = me === "w" ? ["K", "Q", "R"] : ["k", "q", "r"];
      if (this.castling.includes(ks) && b[home + 3] === rook && b[home + 1] === "." && b[home + 2] === "." &&
          ![home, home + 1, home + 2].some(s => this.attacked(s, them)))
        out.push({ from: home, to: home + 2, flag: "castle" });
      if (this.castling.includes(qs) && b[home - 4] === rook && [1, 2, 3].every(i => b[home - i] === ".") &&
          ![home, home - 1, home - 2].some(s => this.attacked(s, them)))
        out.push({ from: home, to: home - 2, flag: "castle" });
    }
    legalMoves() {
      if (this._legal) return this._legal;
      return (this._legal = this.pseudoMoves().filter(m => !this.play(m).inCheck(this.turn)));
    }
    play(m) {
      const p = this.copy(), b = p.board, piece = b[m.from], me = this.turn;
      let captured = b[m.to];
      b[m.to] = piece; b[m.from] = ".";
      if (m.flag === "ep") {
        const cs = me === "w" ? m.to - 8 : m.to + 8;
        captured = b[cs]; b[cs] = ".";
      }
      if (m.promo) b[m.to] = me === "w" ? m.promo : m.promo.toLowerCase();
      if (m.flag === "castle") {
        if (m.to > m.from) { b[m.from + 1] = b[m.from + 3]; b[m.from + 3] = "."; }
        else { b[m.from - 1] = b[m.from - 4]; b[m.from - 4] = "."; }
      }
      let rights = p.castling;
      if (piece === "K") rights = rights.replace(/[KQ]/g, "");
      if (piece === "k") rights = rights.replace(/[kq]/g, "");
      for (const [corner, right] of [[0, "Q"], [7, "K"], [56, "q"], [63, "k"]])
        if (m.from === corner || m.to === corner) rights = rights.replace(right, "");
      p.castling = rights;
      p.ep = m.flag === "double" ? (m.from + m.to) / 2 : null;
      p.halfmove = piece.toUpperCase() === "P" || captured !== "." ? 0 : this.halfmove + 1;
      if (me === "b") p.fullmove++;
      p.turn = other(me);
      return p;
    }

    /* ---------- notation ---------- */
    san(m) {
      const legal = this.legalMoves(), piece = this.board[m.from].toUpperCase();
      let s;
      if (m.flag === "castle") s = m.to > m.from ? "O-O" : "O-O-O";
      else {
        const capture = this.board[m.to] !== "." || m.flag === "ep";
        if (piece === "P") {
          s = (capture ? FILES[m.from % 8] + "x" : "") + sqName(m.to) + (m.promo ? "=" + m.promo : "");
        } else {
          const rivals = legal.filter(o => o.to === m.to && o.from !== m.from && this.board[o.from].toUpperCase() === piece);
          let dis = "";
          if (rivals.length) {
            if (rivals.every(o => o.from % 8 !== m.from % 8)) dis = FILES[m.from % 8];
            else if (rivals.every(o => Math.floor(o.from / 8) !== Math.floor(m.from / 8))) dis = String(Math.floor(m.from / 8) + 1);
            else dis = sqName(m.from);
          }
          s = piece + dis + (capture ? "x" : "") + sqName(m.to);
        }
      }
      const nxt = this.play(m);
      if (nxt.inCheck()) s += nxt.legalMoves().length ? "+" : "#";
      return s;
    }
    findMove(from, to, promo) {
      if (typeof from === "string") from = parseSq(from);
      if (typeof to === "string") to = parseSq(to);
      const ms = this.legalMoves().filter(m => m.from === from && m.to === to);
      if (!ms.length) return null;
      return ms.find(m => !m.promo || m.promo === (promo || "Q").toUpperCase()) || null;
    }
    moveFromUci(u) { return u ? this.findMove(u.slice(0, 2), u.slice(2, 4), u[4]) : null; }
    moveFromSan(san) {
      const clean = s => s.replace(/[+#?!]/g, "").replace(/0/g, "O").replace(/=?([QRBN])$/i, "=$1");
      const want = clean(san);
      return this.legalMoves().find(m => clean(this.san(m)) === want) || null;
    }
    legalMap() {
      const out = {};
      for (const m of this.legalMoves()) {
        const f = sqName(m.from), t = sqName(m.to);
        (out[f] = out[f] || []).includes(t) || out[f].push(t);
      }
      return out;
    }

    /* ---------- status ---------- */
    repetitionKey() {
      const ep = this.legalMoves().some(m => m.flag === "ep") ? this.ep : null;
      return this.board.join("") + this.turn + this.castling + ep;
    }
    insufficientMaterial() {
      const others = [];
      this.board.forEach((p, sq) => { if (p !== "." && p !== "K" && p !== "k") others.push([sq, p]); });
      if (!others.length) return true;
      if (others.length === 1 && "NB".includes(others[0][1].toUpperCase())) return true;
      if (others.every(([, p]) => p.toUpperCase() === "B"))
        return new Set(others.map(([sq]) => (sq % 8 + Math.floor(sq / 8)) % 2)).size === 1;
      return false;
    }
    material(c) {
      let s = 0;
      for (const p of this.board) if (p !== "." && colorOf(p) === c && p.toUpperCase() !== "K") s += VALUE[p.toUpperCase()];
      return s;
    }
  }

  /* ---------- game record helper (used by Solo + Review) ---------- */
  class Game {
    constructor(fen = START_FEN) {
      this.startFen = fen;
      this.positions = [new Position(fen)];
      this.moves = [];     // {from,to,promo,flag,san,uci}
      this.reps = new Map([[this.positions[0].repetitionKey(), 1]]);
    }
    get pos() { return this.positions[this.positions.length - 1]; }
    play(m) {
      const pos = this.pos;
      const rec = Object.assign({}, m, { san: pos.san(m), uci: sqName(m.from) + sqName(m.to) + (m.promo ? m.promo.toLowerCase() : "") });
      const nxt = pos.play(m);
      this.positions.push(nxt);
      this.moves.push(rec);
      const k = nxt.repetitionKey();
      this.reps.set(k, (this.reps.get(k) || 0) + 1);
      return rec;
    }
    // QUEENRUSH: every piece of `color` except the king becomes a queen (replayed in Review)
    applyQueenRush(color) {
      const p = this.pos.copy(), q = color === "w" ? "Q" : "q";
      p.board = p.board.map(pc => (pc !== "." && pc.toUpperCase() !== "K" && colorOf(pc) === color ? q : pc));
      p.castling = p.castling.replace(color === "w" ? /[KQ]/g : /[kq]/g, "");
      if (p.ep != null && !p.pseudoMoves().some(m => m.flag === "ep")) p.ep = null;
      this.positions[this.positions.length - 1] = p;
      (this.rushPlies = this.rushPlies || new Set()).add(this.moves.length);
    }
    undo() {
      if (!this.moves.length) return;
      const k = this.pos.repetitionKey();
      this.reps.set(k, this.reps.get(k) - 1);
      this.positions.pop();
      this.moves.pop();
    }
    status() {
      const p = this.pos;
      if (!p.legalMoves().length)
        return p.inCheck() ? { over: true, result: p.turn === "w" ? "0-1" : "1-0", reason: "checkmate" }
                           : { over: true, result: "½-½", reason: "stalemate" };
      if (p.insufficientMaterial()) return { over: true, result: "½-½", reason: "insufficient material" };
      if ((this.reps.get(p.repetitionKey()) || 0) >= 3) return { over: true, result: "½-½", reason: "threefold repetition" };
      if (p.halfmove >= 100) return { over: true, result: "½-½", reason: "50-move rule" };
      return { over: false };
    }
  }

  /* ---------- tactical motif detection (for review feedback) ---------- */
  const pieceDesc = (pos, sq) => `${NAME[pos.board[sq].toUpperCase()]} on ${sqName(sq)}`;

  // Can `color` win the piece on sq? (undefended, or attacked by something cheaper)
  function isHanging(pos, sq) {
    const p = pos.board[sq];
    if (p === "." || p.toUpperCase() === "K") return false;
    const c = colorOf(p), att = pos.attackers(sq, other(c));
    if (!att.length) return false;
    const defenders = pos.attackers(sq, c);
    const cheapest = Math.min(...att.map(s => VALUE[pos.board[s].toUpperCase()]));
    return !defenders.length || cheapest < VALUE[p.toUpperCase()];
  }

  // After move m in pos, does the moved piece attack two or more valuable targets?
  function detectFork(pos, m) {
    const after = pos.play(m), sq = m.to, piece = after.board[sq];
    const me = colorOf(piece), myVal = VALUE[piece.toUpperCase()];
    // a "fork" by a piece that can simply be taken (and isn't giving check) is not a real fork
    const hitters = after.attackers(sq, other(me));
    if (hitters.length && !after.inCheck()) {
      const defended = after.attackers(sq, me).length > 0;
      const cheapest = Math.min(...hitters.map(s => VALUE[after.board[s].toUpperCase()]));
      if (!defended || cheapest < myVal) return null;
    }
    const targets = after.attacksFrom(sq).filter(t => {
      const q = after.board[t];
      if (q === "." || colorOf(q) === me) return false;
      const k = q.toUpperCase();
      if (k === "K") return true;
      return VALUE[k] > myVal || (VALUE[k] >= 3 && !after.attackers(t, other(me)).length);
    });
    if (targets.length >= 2) return { square: sq, piece: piece.toUpperCase(), targets };
    return null;
  }

  // After move m, does the moved slider pin/skewer something?
  function detectPin(pos, m) {
    const after = pos.play(m), sq = m.to, piece = after.board[sq], k = piece.toUpperCase();
    if (!"RBQ".includes(k)) return null;
    const me = colorOf(piece), f0 = sq % 8, r0 = Math.floor(sq / 8);
    const dirs = k === "R" ? ROOK_D : k === "B" ? BISHOP_D : ROOK_D.concat(BISHOP_D);
    for (const [df, dr] of dirs) {
      let f = f0 + df, r = r0 + dr, first = null;
      while (onBoard(f, r)) {
        const s = r * 8 + f, q = after.board[s];
        if (q !== ".") {
          if (colorOf(q) === me) break;
          if (first == null) first = s;
          else {
            const v1 = VALUE[after.board[first].toUpperCase()], v2 = VALUE[q.toUpperCase()];
            if (v2 > v1 && v2 >= 5) return { type: "pin", front: first, back: s, toKing: q.toUpperCase() === "K" };
            if (v1 > v2 && v1 >= 5 && after.board[first].toUpperCase() !== "P") return { type: "skewer", front: first, back: s };
            break;
          }
        }
        f += df; r += dr;
      }
    }
    return null;
  }

  // Material swing for `color` while playing a UCI line from pos
  function lineMaterialSwing(pos, ucis, color, maxPlies = 6) {
    const bal = p => p.material(color) - p.material(other(color));
    const start = bal(pos);
    let p = pos;
    for (const u of ucis.slice(0, maxPlies)) {
      const m = p.moveFromUci(u);
      if (!m) break;
      p = p.play(m);
    }
    return bal(p) - start;
  }

  function sanLine(pos, ucis, max = 6) {
    const out = [];
    let p = pos;
    for (const u of ucis.slice(0, max)) {
      const m = p.moveFromUci(u);
      if (!m) break;
      const num = p.turn === "w" ? `${p.fullmove}. ` : out.length === 0 ? `${p.fullmove}… ` : "";
      out.push(num + p.san(m));
      p = p.play(m);
    }
    return out.join(" ");
  }

  const api = { Position, Game, START_FEN, FILES, VALUE, NAME, sqName, parseSq, colorOf, other,
    isHanging, detectFork, detectPin, lineMaterialSwing, sanLine, pieceDesc };
  root.Chess = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
