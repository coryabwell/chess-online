/* Reusable interactive chessboard: click/drag moves, legal-move dots, sliding animations,
   promotion picker, arrows, and square badges. */
(function (root) {
  "use strict";
  const FILES = "abcdefgh";
  const PIECE_IMG = p => `/pieces/${p === p.toUpperCase() ? "w" : "b"}${p.toUpperCase()}.svg`;
  const idxOf = name => (parseInt(name[1], 10) - 1) * 8 + FILES.indexOf(name[0]);
  const ANIM_MS = 170;

  class BoardUI {
    constructor(host, opts = {}) {
      this.opts = opts;               // { onMove(from, to, promo, {dragged}) }
      this.state = { board: ".".repeat(64), orientation: "w", last: null, check: null, legal: {} };
      this.selected = null;
      this.drag = null;
      this.promo = null;
      this.arrows = [];
      this.badge = null;

      host.classList.add("board-wrap");
      host.innerHTML = `<div class="ranks"></div><div class="board"><svg class="arrows" viewBox="0 0 8 8"></svg></div><div></div><div class="files"></div><div class="promo" hidden></div>`;
      this.host = host;
      this.boardEl = host.querySelector(".board");
      this.svg = host.querySelector(".arrows");
      this.promoEl = host.querySelector(".promo");
      this.squares = [];
      for (let i = 0; i < 64; i++) {
        const el = document.createElement("div");
        el.className = "sq";
        const pc = document.createElement("div");
        pc.className = "piece";
        el.appendChild(pc);
        this.boardEl.insertBefore(el, this.svg);
        this.squares.push(el);
      }
      for (let i = 0; i < 8; i++) {
        host.querySelector(".ranks").appendChild(document.createElement("div"));
        host.querySelector(".files").appendChild(document.createElement("div"));
      }
      this.boardEl.addEventListener("pointerdown", e => this._down(e));
      window.addEventListener("pointermove", e => this._move(e));
      window.addEventListener("pointerup", e => this._up(e));
      this.boardEl.addEventListener("contextmenu", e => e.preventDefault());
      this.render();
    }

    /* ---------- public API ---------- */
    update(s, { animate = true } = {}) {
      const prevBoard = this.state.board;
      const prevOrient = this.state.orientation;
      Object.assign(this.state, s);
      if (typeof this.state.board !== "string") this.state.board = this.state.board.join("");
      if (this.selected && !(this.state.legal || {})[this.selected]) this.selected = null;
      if (s.board !== undefined && s.board !== prevBoard) { this.closePromo(); if (!this.drag) this.selected = null; }
      this.render();
      if (animate && prevBoard !== this.state.board && prevOrient === this.state.orientation) this._animate(prevBoard, this.state.board);
      if (prevBoard !== this.state.board && prevOrient === this.state.orientation) this._morph(prevBoard, this.state.board);
    }
    setArrows(arrows) { this.arrows = arrows || []; this._drawArrows(); }
    setBadge(badge) { this.badge = badge; this.render(); }   // {sq, text, color}
    deselect() { this.selected = null; this.render(); }

    /* ---------- geometry ---------- */
    flipped() { return this.state.orientation === "b"; }
    nameAt(i) {
      const r = Math.floor(i / 8), c = i % 8;
      return this.flipped() ? FILES[7 - c] + (r + 1) : FILES[c] + (8 - r);
    }
    displayIdx(name) {
      const f = FILES.indexOf(name[0]), r = parseInt(name[1], 10) - 1;
      return this.flipped() ? (r * 8 + (7 - f)) : ((7 - r) * 8 + f);
    }
    pieceAt(name) { const p = this.state.board[idxOf(name)]; return p === "." ? null : p; }
    squareFromPoint(x, y) {
      const r = this.boardEl.getBoundingClientRect();
      if (x < r.left || y < r.top || x >= r.right || y >= r.bottom) return null;
      const c = Math.floor((x - r.left) / (r.width / 8)), row = Math.floor((y - r.top) / (r.height / 8));
      return this.nameAt(row * 8 + c);
    }

    /* ---------- rendering ---------- */
    render() {
      const s = this.state, legal = s.legal || {};
      const targets = this.selected ? (legal[this.selected] || []) : [];
      for (let i = 0; i < 64; i++) {
        const name = this.nameAt(i), el = this.squares[i];
        el.dataset.sq = name;
        const light = (FILES.indexOf(name[0]) + parseInt(name[1], 10)) % 2 === 0;
        const p = this.pieceAt(name);
        const cls = ["sq", light ? "l" : "d"];
        if (name === this.selected || (s.last && s.last.includes(name))) cls.push("hl");
        if (s.check === name) cls.push("check");
        if (targets.includes(name)) cls.push(p ? "ring" : "dot");
        if (legal[name]) cls.push("mine");
        if (this.drag && this.drag.moved && this.drag.from === name) cls.push("dragging");
        if (this.drag && this.drag.moved && this.drag.over === name) cls.push("hover");
        el.className = cls.join(" ");
        const pc = el.firstChild, img = p ? `url("${PIECE_IMG(p)}")` : "";
        if (pc.dataset.img !== img) { pc.style.backgroundImage = img; pc.dataset.img = img; }
        let b = el.querySelector(".badge");
        if (this.badge && this.badge.sq === name) {
          if (!b) { b = document.createElement("div"); el.appendChild(b); }
          b.className = "badge pop";
          b.textContent = this.badge.text;
          b.style.background = this.badge.color;
        } else if (b) b.remove();
      }
      const ranks = this.host.querySelector(".ranks").children, files = this.host.querySelector(".files").children;
      for (let i = 0; i < 8; i++) {
        ranks[i].textContent = this.flipped() ? i + 1 : 8 - i;
        files[i].textContent = this.flipped() ? FILES[7 - i] : FILES[i];
      }
      this._drawArrows();
    }

    _drawArrows() {
      const pt = name => { const d = this.displayIdx(name); return [d % 8 + 0.5, Math.floor(d / 8) + 0.5]; };
      let html = `<defs>`;
      this.arrows.forEach((a, i) => {
        html += `<marker id="ah${i}_${this._uid || (this._uid = Math.random().toString(36).slice(2, 7))}" markerWidth="4" markerHeight="4" refX="2.05" refY="2" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L4,2 L0,4 z" fill="${a.color || "rgba(255,170,0,.85)"}"/></marker>`;
      });
      html += `</defs>`;
      this.arrows.forEach((a, i) => {
        const [x1, y1] = pt(a.from), [x2, y2] = pt(a.to);
        const len = Math.hypot(x2 - x1, y2 - y1), shorten = 0.38;
        const ex = x2 - (x2 - x1) / len * shorten, ey = y2 - (y2 - y1) / len * shorten;
        html += `<line class="arrow-line" x1="${x1}" y1="${y1}" x2="${ex}" y2="${ey}" stroke="${a.color || "rgba(255,170,0,.85)"}" stroke-width="0.18" stroke-linecap="round" marker-end="url(#ah${i}_${this._uid})"/>`;
      });
      this.svg.innerHTML = html;
    }

    // a piece that changed type on the same square (QUEENRUSH) gets a little flash + pop
    _morph(before, after) {
      for (let i = 0; i < 64; i++) {
        const a = before[i], b2 = after[i];
        if (a === "." || b2 === "." || a === b2 || (a === a.toUpperCase()) !== (b2 === b2.toUpperCase())) continue;
        const pc = this.squares[this.displayIdx(toName(i))].firstChild;
        pc.classList.remove("morph"); void pc.offsetWidth; pc.classList.add("morph");
        pc.style.animationDelay = (Math.random() * 180).toFixed(0) + "ms";
        setTimeout(() => pc.classList.remove("morph"), 900);
      }
    }

    // slide pieces from where they were to where they are now
    _animate(before, after) {
      const vacated = [], arrived = [];
      for (let i = 0; i < 64; i++) {
        if (before[i] === after[i]) continue;
        if (before[i] !== ".") vacated.push(i);
        if (after[i] !== ".") arrived.push(i);
      }
      const used = new Set();
      for (const to of arrived) {
        const p = after[to];
        // the piece that arrived came from a vacated square holding the same piece (or a pawn, for promotions)
        let best = null, bestD = 99;
        for (const from of vacated) {
          if (used.has(from)) continue;
          const bp = before[from];
          const ok = bp === p || (bp.toUpperCase() === "P" && (bp === "P") === (p === p.toUpperCase()) && (to >> 3 === 7 || to >> 3 === 0));
          if (!ok || after[from] === bp) continue;
          const d = Math.abs((from & 7) - (to & 7)) + Math.abs((from >> 3) - (to >> 3));
          if (d < bestD) { best = from; bestD = d; }
        }
        if (best == null || (this.skipAnim && this.skipAnim === toName(to))) continue;
        used.add(best);
        const fromD = this.displayIdx(toName(best)), toD = this.displayIdx(toName(to));
        const dx = (fromD % 8) - (toD % 8), dy = Math.floor(fromD / 8) - Math.floor(toD / 8);
        const sqEl = this.squares[toD], pc = sqEl.firstChild;
        pc.style.transition = "none";
        pc.style.transform = `translate(${dx * 100}%, ${dy * 100}%)`;
        sqEl.style.zIndex = 5;
        void pc.offsetWidth;
        pc.style.transition = `transform ${ANIM_MS}ms cubic-bezier(.25,.7,.35,1)`;
        pc.style.transform = "";
        setTimeout(() => { sqEl.style.zIndex = ""; pc.style.transition = ""; }, ANIM_MS + 20);
      }
      this.skipAnim = null;
    }

    /* ---------- interaction ---------- */
    _down(e) {
      if (e.button !== 0 || this.promo) return;
      const legal = this.state.legal || {};
      const sq = this.squareFromPoint(e.clientX, e.clientY);
      if (!sq) return;
      const targets = this.selected ? (legal[this.selected] || []) : [];
      if (this.selected && targets.includes(sq)) { this._try(this.selected, sq, false); return; }
      if (legal[sq]) {
        const wasSelected = this.selected === sq;
        this.selected = sq;
        const size = this.boardEl.getBoundingClientRect().width / 8;
        const ghost = document.createElement("div");
        ghost.className = "drag-ghost";
        Object.assign(ghost.style, { width: size + "px", height: size + "px", left: e.clientX + "px", top: e.clientY + "px",
          backgroundImage: `url("${PIECE_IMG(this.pieceAt(sq))}")`, display: "none" });
        document.body.appendChild(ghost);
        this.drag = { from: sq, ghost, wasSelected, moved: false, over: sq, x0: e.clientX, y0: e.clientY };
        e.preventDefault();
      } else this.selected = null;
      this.render();
    }
    _move(e) {
      const d = this.drag;
      if (!d) return;
      let changed = false;
      if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 4) { d.moved = true; d.ghost.style.display = ""; changed = true; }
      d.ghost.style.left = e.clientX + "px";
      d.ghost.style.top = e.clientY + "px";
      const over = this.squareFromPoint(e.clientX, e.clientY);
      if (over !== d.over) { d.over = over; changed = true; }
      if (changed) this.render();
    }
    _up(e) {
      const d = this.drag;
      if (!d) return;
      d.ghost.remove();
      this.drag = null;
      const to = this.squareFromPoint(e.clientX, e.clientY);
      const targets = (this.state.legal || {})[d.from] || [];
      if (to && targets.includes(to)) this._try(d.from, to, d.moved);
      else if (to === d.from && !d.moved && d.wasSelected) this.selected = null;
      this.render();
    }
    _try(from, to, dragged) {
      const p = this.pieceAt(from);
      if (p && p.toUpperCase() === "P" && (to[1] === "8" || to[1] === "1")) { this.openPromo(from, to, p === "P" ? "w" : "b", dragged); return; }
      this._commit(from, to, undefined, dragged);
    }
    _commit(from, to, promo, dragged) {
      this.selected = null;
      if (dragged) this.skipAnim = to;   // piece was dropped in place by hand; don't slide it again
      if (this.opts.onMove) this.opts.onMove(from, to, promo, { dragged });
      this.render();
    }

    openPromo(from, to, color, dragged) {
      const el = this.promoEl;
      this.promo = { from, to };
      el.innerHTML = "";
      const d = this.displayIdx(to), atBottom = Math.floor(d / 8) >= 4;
      el.classList.toggle("up", atBottom);
      for (const pc of "QNRB") {
        const b = document.createElement("button");
        b.style.backgroundImage = `url(/pieces/${color}${pc}.svg)`;
        b.onclick = () => { this.closePromo(); this._commit(from, to, pc, dragged); };
        el.appendChild(b);
      }
      const x = document.createElement("button");
      x.className = "x"; x.textContent = "×";
      x.onclick = () => { this.closePromo(); this.render(); };
      el.appendChild(x);
      const sq = this.squares[d], wrap = this.host.getBoundingClientRect(), r = sq.getBoundingClientRect();
      el.style.left = (r.left - wrap.left) + "px";
      el.style.top = atBottom ? "" : (r.top - wrap.top) + "px";
      el.style.bottom = atBottom ? (wrap.bottom - r.bottom) + "px" : "";
      el.hidden = false;
    }
    closePromo() { this.promo = null; this.promoEl.hidden = true; }
  }
  function toName(i) { return FILES[i % 8] + (Math.floor(i / 8) + 1); }

  root.BoardUI = BoardUI;
})(window);
