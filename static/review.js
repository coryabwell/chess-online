/* Game review: Stockfish analysis, move classification, plain-English feedback, variations, best move. */
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const { Position, Game, sqName, VALUE, NAME, isHanging, detectFork, detectPin, lineMaterialSwing, sanLine, colorOf } = Chess;
  const ENGINE_URL = "/engine/stockfish-19-lite-single.js";
  const GAME_DEPTH = 13;      // depth for the full-game pass
  const LIVE_DEPTH = 16;      // depth for positions you explore yourself
  const BEST_DEPTH = 18;      // depth for the Best move button

  /* ================= Stockfish (Web Worker, UCI) ================= */
  class Engine {
    constructor() {
      this.queue = []; this.cur = null; this.ok = false;
      try { this.w = new Worker(ENGINE_URL); } catch (e) { this.failed = true; return; }
      this.w.onmessage = e => this._line(String(e.data));
      this.w.onerror = () => { this.failed = true; };
      this.w.postMessage("uci");
    }
    _line(l) {
      if (l === "uciok") { this.w.postMessage("setoption name Hash value 32"); this.w.postMessage("isready"); return; }
      if (l === "readyok") { if (!this.ok) { this.ok = true; this._next(); } return; }
      const j = this.cur;
      if (!j) return;
      if (l.startsWith("info") && l.includes(" pv ") && !/ multipv [2-9]/.test(l)) {
        const depth = +(l.match(/ depth (\d+)/) || [])[1];
        const sc = l.match(/ score (cp|mate) (-?\d+)/);
        const pv = l.split(" pv ")[1].trim().split(/\s+/);
        if (sc && !/ (lowerbound|upperbound)/.test(l)) {
          j.info = { depth, pv, best: pv[0], raw: { [sc[1]]: +sc[2] } };
          j.onInfo?.(j.info);
        }
      } else if (l.startsWith("bestmove")) {
        this.cur = null;
        const best = l.split(/\s+/)[1];
        if (j.cancelled) j.resolve(null);
        else j.resolve(j.info ? { ...j.info, best: best && best !== "(none)" ? best : j.info.best } : null);
        this._next();
      }
    }
    analyse(fen, { depth = 14, movetime = 0, onInfo } = {}) {
      if (this.failed) return Promise.resolve(null);
      return new Promise(resolve => { this.queue.push({ fen, depth, movetime, onInfo, resolve }); this._next(); });
    }
    _next() {
      if (this.cur || !this.ok || !this.queue.length) return;
      const j = (this.cur = this.queue.shift());
      this.w.postMessage("position fen " + j.fen);
      this.w.postMessage(`go depth ${j.depth}${j.movetime ? " movetime " + j.movetime : ""}`);
    }
    cancelAll() {
      for (const j of this.queue) j.resolve(null);
      this.queue = [];
      if (this.cur) { this.cur.cancelled = true; this.w.postMessage("stop"); }
    }
    newGame() { this.cancelAll(); if (this.w) this.w.postMessage("ucinewgame"); }
  }
  let bg = null, live = null;    // background (whole game) + interactive engines
  const engines = () => { if (!bg) { bg = new Engine(); live = new Engine(); } };

  /* ================= evaluation helpers ================= */
  const fenKey = pos => pos.fen().split(" ").slice(0, 4).join(" ");
  const cache = new Map();   // fenKey -> {score, best, pv, depth}

  function terminalEval(pos) {
    const them = pos.turn === "w" ? "b" : "w";
    if (pos.kingSq(them) >= 0 && pos.inCheck(them)) return { score: { mate: 0, winner: pos.turn }, best: null, pv: [], depth: 99 };
    if (pos.legalMoves().length === 0)
      return pos.inCheck() ? { score: { mate: 0, winner: pos.turn === "w" ? "b" : "w" }, best: null, pv: [], depth: 99 }
                           : { score: { cp: 0 }, best: null, pv: [], depth: 99, draw: true };
    if (pos.insufficientMaterial()) return { score: { cp: 0 }, best: null, pv: [], depth: 99, draw: true };
    return null;
  }
  // engine result (side-to-move POV) -> White POV
  function toWhite(pos, info) {
    const s = info.raw, sign = pos.turn === "w" ? 1 : -1;
    const score = s.mate !== undefined ? { mate: s.mate * sign } : { cp: s.cp * sign };
    if (s.mate === 0) score.winner = pos.turn === "w" ? "b" : "w";
    return { score, best: info.best, pv: info.pv, depth: info.depth };
  }
  async function analysePos(pos, engine, depth, opts = {}) {
    const t = terminalEval(pos);
    if (t) return t;
    const k = fenKey(pos), c = cache.get(k);
    if (c && c.depth >= depth) return c;
    const onInfo = opts.onInfo ? info => opts.onInfo(toWhite(pos, info)) : undefined;
    const r = await engine.analyse(pos.fen(), { depth, movetime: opts.movetime, onInfo });
    if (!r) return null;
    const res = toWhite(pos, r);
    const prev = cache.get(k);
    if (!prev || prev.depth <= res.depth) cache.set(k, res);
    return cache.get(k);
  }
  function wpWhite(s) {
    if (s.mate !== undefined) return s.mate > 0 ? 100 : s.mate < 0 ? 0 : (s.winner === "w" ? 100 : 0);
    return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * s.cp)) - 1);
  }
  const wpFor = (s, c) => (c === "w" ? wpWhite(s) : 100 - wpWhite(s));
  const mateFor = (s, c) => (s.mate === undefined || s.mate === 0 ? null : (c === "w" ? s.mate : -s.mate));
  function fmtEval(s) {
    if (!s) return "…";
    if (s.mate !== undefined) {
      if (s.mate === 0) return s.winner === "w" ? "1-0" : "0-1";
      return (s.mate > 0 ? "M" : "-M") + Math.abs(s.mate);
    }
    const v = s.cp / 100;
    return (v > 0 ? "+" : "") + v.toFixed(Math.abs(v) >= 10 ? 0 : 1);
  }
  const accuracyOf = loss => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));

  /* ================= classification + explanations ================= */
  const CLS = {
    brilliant: { sym: "!!", color: "#26c2a3", label: "brilliant", art: "" },
    best: { sym: "★", color: "#81b64c", label: "the best move", art: "" },
    excellent: { sym: "!", color: "#96bc4b", label: "excellent", art: "" },
    good: { sym: "✓", color: "#95b776", label: "good", art: "" },
    forced: { sym: "□", color: "#97a3a0", label: "forced", art: "" },
    inaccuracy: { sym: "?!", color: "#f7c631", label: "an inaccuracy", art: "" },
    mistake: { sym: "?", color: "#ffa459", label: "a mistake", art: "" },
    blunder: { sym: "??", color: "#fa412d", label: "a blunder", art: "" },
  };
  CLS.rush = { sym: "♛", color: "#a46bd1", label: "followed by QUEEN RUSH" };
  const BAD = new Set(["inaccuracy", "mistake", "blunder"]);
  const RUSH_RESULT = (g, i) => {
    const mover = g.positions[i].turn;
    return { cls: "rush", loss: 0, san: g.moves[i].san, mover, bestUci: null, bestSan: null,
             reasons: ["After this move someone typed QUEENRUSH and an army turned into queens ♛ — so this move isn't graded."] };
  };

  function whose(color) {
    if (!rec) return color === "w" ? "White's" : "Black's";
    const solo = rec.tc === "solo";
    return solo ? (color === "w" ? "White's" : "Black's") : color === rec.you ? "your" : "your opponent's";
  }
  const pdesc = (pos, sq) => `${NAME[pos.board[sq].toUpperCase()]} on ${sqName(sq)}`;
  const list = arr => arr.length <= 1 ? arr.join("") : arr.slice(0, -1).join(", ") + " and " + arr.at(-1);
  const b = s => `<b>${s}</b>`;

  function explain(pos, m, A, B) {
    const mover = pos.turn, opp = mover === "w" ? "b" : "w";
    const after = pos.play(m);
    const san = pos.san(m), uci = sqName(m.from) + sqName(m.to) + (m.promo ? m.promo.toLowerCase() : "");
    const wpB = wpFor(A.score, mover), wpA = wpFor(B.score, mover);
    const loss = Math.max(0, wpB - wpA);
    let cls;
    if (pos.legalMoves().length === 1) cls = "forced";
    else if (A.best === uci) cls = "best";
    else if (loss < 2) cls = "excellent";
    else if (loss < 5) cls = "good";
    else if (loss < 10) cls = "inaccuracy";
    else if (loss < 20) cls = "mistake";
    else cls = "blunder";
    const myMateBefore = mateFor(A.score, mover), oppMateAfter = mateFor(B.score, opp);
    if (myMateBefore && myMateBefore > 0 && !(mateFor(B.score, mover) > 0) && !BAD.has(cls) && wpA < 90) cls = "mistake";

    // brilliant: a sound piece sacrifice (moved piece left en prise, engine still happy)
    const moved = after.board[m.to];
    const captured = pos.board[m.to] !== "." ? VALUE[pos.board[m.to].toUpperCase()] : 0;
    if ((cls === "best" || cls === "excellent") && moved !== "." && VALUE[moved.toUpperCase()] >= 3 &&
        moved.toUpperCase() !== "K" && isHanging(after, m.to) && captured < VALUE[moved.toUpperCase()] &&
        wpA >= 45 && !after.inCheck() && lineMaterialSwing(pos, [uci, ...(B.pv || [])], mover, 2) <= -2) cls = "brilliant";

    const reasons = [];
    const mine = whose(mover), theirs = whose(opp);
    const bestM = A.best ? pos.moveFromUci(A.best) : null;
    const bestSan = bestM ? pos.san(bestM) : null;

    if (after.legalMoves().length === 0 && after.inCheck()) reasons.push("Checkmate! 🎉");
    else if (!BAD.has(cls)) {
      const fork = detectFork(pos, m);
      if (fork) {
        const p2 = after;
        reasons.push(`Nice fork — the ${NAME[fork.piece]} attacks ${theirs} ${list(fork.targets.map(t => pdesc(p2, t)))}.`);
      } else if (captured && (isHanging(pos, m.to) || captured > VALUE[pos.board[m.from].toUpperCase()]))
        reasons.push(`Good capture — that ${NAME[pos.board[m.to].toUpperCase()]} was there for the taking.`);
      const pin = detectPin(pos, m);
      if (!fork && pin) reasons.push(pin.type === "pin"
        ? `It pins ${theirs} ${pdesc(after, pin.front)} to the ${NAME[after.board[pin.back].toUpperCase()]}.`
        : `It skewers ${theirs} ${pdesc(after, pin.front)} and ${pdesc(after, pin.back)}.`);
      if (cls === "brilliant") reasons.push(`A great sacrifice — the ${NAME[moved.toUpperCase()]} can be taken, but it pays off.`);
      if (myMateBefore > 0 && mateFor(B.score, mover) > 0) reasons.push(`Keeps the forced mate (mate in ${mateFor(B.score, mover)}).`);
      if (cls === "good" && bestSan) reasons.push(`${b(bestSan)} was slightly stronger.`);
    } else {
      // ---- what goes wrong after this move ----
      const reply = B.best ? after.moveFromUci(B.best) : null;
      const net = lineMaterialSwing(pos, [uci, ...(B.pv || [])], mover, 7);
      if (myMateBefore > 0) reasons.push(`You had a forced mate in ${myMateBefore}: ${b(sanLine(pos, A.pv, myMateBefore * 2 - 1))}.`);
      if (oppMateAfter > 0) {
        reasons.push(`This allows checkmate in ${oppMateAfter}: ${b(sanLine(after, B.pv, oppMateAfter * 2 - 1))}.`);
      } else if (reply) {
        const rSan = after.san(reply), after2 = after.play(reply);
        const fork = detectFork(after, reply);
        const capSq = reply.flag === "ep" ? null : (after.board[reply.to] !== "." ? reply.to : null);
        const pin = detectPin(after, reply);
        if (fork && net <= -1) {
          reasons.push(`It allows a ${NAME[fork.piece]} fork: ${b(rSan)} attacks ${mine} ${list(fork.targets.map(t => pdesc(after2, t)))}.`);
        } else if (capSq != null && net <= -1) {
          const free = !after.attackers(capSq, mover).length;
          if (capSq === m.to) reasons.push(`The ${pdesc(after, capSq)} is ${free ? "unprotected" : "not defended well enough"} there — ${b(rSan)} wins it.`);
          else if (isHanging(after, capSq)) reasons.push(`This leaves ${mine} ${pdesc(after, capSq)} hanging — ${b(rSan)} wins it${free ? " for free" : ""}.`);
          else reasons.push(`${b(rSan)} wins material: ${b(sanLine(after, B.pv, 6))}.`);
          const capVal = VALUE[after.board[capSq].toUpperCase()];
          if (-net >= capVal + 2 || (wpA < 20 && capVal <= 1))
            reasons.push(`And that's only the start — the attack continues: ${b(sanLine(after, B.pv, 6))}.`);
        } else if (pin && net <= -1) {
          reasons.push(pin.type === "pin"
            ? `It allows ${b(rSan)}, pinning ${mine} ${pdesc(after2, pin.front)} to the ${NAME[after2.board[pin.back].toUpperCase()]}${pin.toKing ? " — it can't move" : ""}.`
            : `It allows ${b(rSan)}, skewering ${mine} ${pdesc(after2, pin.front)} and ${pdesc(after2, pin.back)}.`);
        } else if (net <= -2) {
          reasons.push(`This loses material (about ${-net} point${net === -1 ? "" : "s"}) after ${b(sanLine(after, B.pv, 6))}.`);
        } else if (after2.inCheck() && oppMateAfter == null && wpA < 30) {
          reasons.push(`It hands ${opp === "w" ? "White" : "Black"} the initiative: ${b(rSan)} comes with check.`);
        }
      }
      // ---- what was missed ----
      if (bestM && !(myMateBefore > 0)) {
        const fork = detectFork(pos, bestM);
        const gain = lineMaterialSwing(pos, A.pv || [], mover, 6);
        const pin = detectPin(pos, bestM);
        if (fork && gain >= 1) reasons.push(`You missed a fork: ${b(bestSan)} attacks ${theirs} ${list(fork.targets.map(t => pdesc(pos.play(bestM), t)))}.`);
        else if (gain >= 2 && pos.board[bestM.to] !== ".") reasons.push(`You missed ${b(bestSan)}, which wins the ${pdesc(pos, bestM.to)}.`);
        else if (gain >= 2) reasons.push(`You missed a way to win material: ${b(sanLine(pos, A.pv, 5))}.`);
        else if (pin && gain >= 1) reasons.push(`You missed ${b(bestSan)}, which ${pin.type === "pin" ? "pins" : "skewers"} the ${pdesc(pos.play(bestM), pin.front)}.`);
      }
      if (!reasons.length) {
        if (wpB > 70 && wpA < 60) reasons.push(`This throws away most of the advantage (${fmtEval(A.score)} → ${fmtEval(B.score)}).`);
        else if (wpB >= 40 && wpA < 35) reasons.push(`This turns a balanced position into a difficult one (${fmtEval(A.score)} → ${fmtEval(B.score)}).`);
        else reasons.push(`The position gets worse (${fmtEval(A.score)} → ${fmtEval(B.score)}).`);
      }
      if (bestSan) reasons.push(`Best was ${b(bestSan)} (${fmtEval(A.score)}).`);
    }
    return { cls, loss, san, reasons, bestSan, bestUci: A.best, mover };
  }

  /* ================= state ================= */
  let rec = null, game = null, analysis = [], results = [];
  let ply = 0, orientation = "w", showBest = false;
  let variation = null;   // { base, game: Game, idx }
  let runId = 0;

  const board = new BoardUI($("review-board"), { onMove: onBoardMove });

  function currentPos() { return variation ? variation.game.positions[variation.idx] : game.positions[ply]; }
  function lastMoveInfo() {
    if (variation && variation.idx > 0) {
      return { move: variation.game.moves[variation.idx - 1], before: variation.game.positions[variation.idx - 1] };
    }
    if (variation && variation.idx === 0) return ply ? { move: game.moves[variation.base - 1], before: game.positions[variation.base - 1], main: variation.base - 1 } : null;
    return ply ? { move: game.moves[ply - 1], before: game.positions[ply - 1], main: ply - 1 } : null;
  }

  /* ================= loading ================= */
  function load(r) {
    rec = r;
    runId++;
    engines();
    bg.newGame(); live.cancelAll();
    game = new Game();
    const rushAt = ply => (r.rush || []).filter(q => q.ply === ply).forEach(q => game.applyQueenRush(q.color));
    for (const san of r.moves) {
      rushAt(game.moves.length);
      const m = game.pos.moveFromSan(san);
      if (!m) break;
      game.play(m);
    }
    rushAt(game.moves.length);
    analysis = new Array(game.positions.length).fill(null);
    results = new Array(game.moves.length).fill(null);
    variation = null; showBest = false;
    orientation = r.you === "b" ? "b" : "w";
    ply = 0;
    $("review-pick").hidden = true;
    $("review-main").hidden = false;
    $("rv-title").textContent = `${r.white} vs ${r.black}`;
    if (bg.failed) { $("rv-progress-txt").textContent = "Couldn't start Stockfish."; }
    render(false);
    runBackground(runId);
  }

  async function runBackground(id) {
    const n = game.positions.length;
    let done = 0;
    const setProg = () => {
      $("rv-progress").hidden = done >= n;
      $("rv-progress-fill").style.width = (done / n * 100) + "%";
      $("rv-progress-txt").textContent = `Stockfish is analysing… ${Math.round(done / n * 100)}%`;
    };
    setProg();
    for (let i = 0; i < n; i++) {
      if (id !== runId) return;
      const r = await analysePos(game.positions[i], bg, GAME_DEPTH);
      if (id !== runId) return;
      if (!r) { if (bg.failed) break; i--; continue; }   // got cancelled by a reload; retry
      analysis[i] = r;
      if (i > 0 && game.rushPlies?.has(i)) results[i - 1] = RUSH_RESULT(game, i - 1);
      else if (i > 0 && analysis[i - 1]) results[i - 1] = explain(game.positions[i - 1], game.moves[i - 1], analysis[i - 1], r);
      done++;
      setProg();
      if (i === ply || i === ply - 1 || i === n - 1 || i % 4 === 0) render(false, true);
    }
    render(false, true);
  }

  /* ================= interaction ================= */
  function onBoardMove(from, to, promo) {
    const pos = currentPos();
    const m = pos.findMove(from, to, promo);
    if (!m) return;
    const san = pos.san(m);
    moveSound(pos, m, san);
    // following the game's own move just steps forward
    if (!variation && ply < game.moves.length && game.moves[ply].uci === sqName(m.from) + sqName(m.to) + (m.promo ? m.promo.toLowerCase() : "")) {
      ply++; render(true); return;
    }
    if (variation && variation.idx < variation.game.moves.length) {
      const nx = variation.game.moves[variation.idx];
      if (nx.from === m.from && nx.to === m.to && nx.promo === m.promo) { variation.idx++; render(true); return; }
      while (variation.game.moves.length > variation.idx) variation.game.undo();
    }
    if (!variation) variation = { base: ply, game: new Game(game.positions[ply].fen()), idx: 0 };
    variation.game.play(m);
    variation.idx++;
    render(true);
  }

  function moveSound(before, m, san) {
    const after = before.play(m), over = after.legalMoves().length === 0;
    Sound.forMove(san, { second: before.turn === "b", ending: over ? (after.inCheck() ? "checkmate" : "stalemate") : null });
  }

  function go(to) {
    if (variation) {
      if (to === "prev") { if (variation.idx > 0) variation.idx--; else { ply = variation.base; variation = null; } }
      else if (to === "next") { if (variation.idx < variation.game.moves.length) variation.idx++; }
      else { const base = variation.base; variation = null; ply = to === "first" ? 0 : to === "last" ? game.moves.length : base; }
    } else {
      if (to === "prev") ply = Math.max(0, ply - 1);
      else if (to === "next") ply = Math.min(game.moves.length, ply + 1);
      else if (to === "first") ply = 0;
      else if (to === "last") ply = game.moves.length;
      else ply = to;
    }
    const lm = lastMoveInfo();
    if (to === "next" && lm) moveSound(lm.before, lm.move, lm.move.san);
    render(to === "next" || to === "prev");
  }

  /* ================= rendering ================= */
  let liveToken = 0;
  function render(animate = true, fromBackground = false) {
    if (!game) return;
    const pos = currentPos();
    const lm = lastMoveInfo();
    board.update({
      board: pos.board.join(""), orientation,
      last: lm ? [sqName(lm.move.from), sqName(lm.move.to)] : null,
      check: pos.inCheck() ? sqName(pos.kingSq(pos.turn)) : null,
      legal: terminalEval(pos) ? {} : pos.legalMap(),
    }, { animate });

    // names + accuracy
    const top = orientation === "w" ? "b" : "w", bot = orientation;
    const nm = c => (c === "w" ? rec.white : rec.black);
    $("rv-top-ico").src = `/pieces/${top}K.svg`; $("rv-top-name").textContent = nm(top);
    $("rv-bot-ico").src = `/pieces/${bot}K.svg`; $("rv-bot-name").textContent = nm(bot);
    const acc = accuracies();
    $("rv-top-acc").textContent = acc[top] != null ? acc[top].toFixed(1) + "%" : "";
    $("rv-bot-acc").textContent = acc[bot] != null ? acc[bot].toFixed(1) + "%" : "";

    // move list
    renderMoveList($("rv-moves"), game.moves.map(m => m.san), {
      current: variation ? variation.base - 1 : ply - 1,
      onClick: i => { variation = null; ply = i + 1; render(false); },
      marks: results.map(r => r && { sym: CLS[r.cls].sym, color: CLS[r.cls].color }),
    });
    renderVariation();
    renderSummary(acc);
    renderGraph();

    // the evaluation, feedback and arrows for this position
    const key = fenKey(pos);
    const known = terminalEval(pos) || cache.get(key);
    paintEval(known?.score);
    paintFeedback(lm, known);
    if (!fromBackground) {
      const token = ++liveToken;
      const needDepth = showBest ? BEST_DEPTH : (variation ? LIVE_DEPTH : GAME_DEPTH);
      if (!known || known.depth < needDepth) {
        live.cancelAll();
        const beforeKey = lm ? fenKey(lm.before) : null;
        const needBefore = lm && !cache.get(beforeKey) && !terminalEval(lm.before);
        (async () => {
          if (needBefore) await analysePos(lm.before, live, LIVE_DEPTH);
          if (token !== liveToken) return;
          const r = await analysePos(pos, live, needDepth, {
            movetime: showBest ? 4000 : 2500,
            onInfo: s => { if (token === liveToken && s.depth >= 8) { paintEval(s.score); if (showBest) paintArrows(s); } },
          });
          if (token !== liveToken || !r) return;
          paintEval(r.score);
          paintFeedback(lastMoveInfo(), r);
          paintArrows(r);
        })();
      }
    }
    paintArrows(known);
  }

  function paintArrows(info) {
    const arrows = [];
    if (showBest && info && info.best) arrows.push({ from: info.best.slice(0, 2), to: info.best.slice(2, 4), color: "rgba(129,182,76,.9)" });
    board.setArrows(arrows);
    const btn = $("rv-best");
    btn.textContent = showBest ? "Hide best move" : "💡 Best move";
    btn.classList.toggle("btn-primary", !showBest);
  }

  function paintEval(score) {
    const wp = score ? wpWhite(score) : 50;
    const fill = $("eval-fill"), bar = $("eval-bar");
    bar.classList.toggle("flipped", orientation === "b");
    fill.style.height = wp + "%";
    const t = $("eval-txt");
    t.textContent = score ? fmtEval(score) : "…";
    t.classList.toggle("dark", wp >= 50);
  }

  function resultFor(lm, posInfo) {
    if (!lm) return null;
    if (lm.main != null && results[lm.main]) return results[lm.main];
    const A = terminalEval(lm.before) || cache.get(fenKey(lm.before));
    const B = posInfo || cache.get(fenKey(currentPos()));
    if (!A || !B) return null;
    return explain(lm.before, lm.before.findMove(lm.move.from, lm.move.to, lm.move.promo), A, B);
  }

  function paintFeedback(lm, posInfo) {
    const el = $("rv-feedback");
    const pos = currentPos();
    let html = "";
    if (!lm) {
      html = `<div class="fb-head"><span class="fb-ico" style="background:#5d5b57">♟</span><span>Starting position</span></div>
              <div class="fb-body">Use ▶ or the → key to step through the game, or play any move on the board to explore.</div>`;
    } else {
      const r = resultFor(lm, posInfo);
      if (!r) {
        html = `<div class="fb-head"><span class="fb-ico pulse" style="background:#5d5b57">…</span><span>${esc(lm.move.san)}</span></div>
                <div class="fb-body muted">Analysing this move…</div>`;
      } else {
        const c = CLS[r.cls];
        html = `<div class="fb-head"><span class="fb-ico" style="background:${c.color}">${c.sym}</span>
                <span><b>${esc(r.san)}</b> is ${c.label}</span><span class="fb-eval">${fmtEval(posInfo?.score)}</span></div>
                <div class="fb-body">${r.reasons.map(x => `<p>${x}</p>`).join("")}</div>`;
        if (BAD.has(r.cls) && r.bestUci) html += `<button class="linkbtn" id="fb-try">↩ Try ${esc(r.bestSan)} instead</button>`;
        board.setBadge({ sq: sqName(lm.move.to), text: c.sym, color: c.color });
      }
    }
    if (!lm || !resultFor(lm, posInfo)) board.setBadge(null);
    if (showBest) {
      const info = terminalEval(pos) || cache.get(fenKey(pos));
      if (terminalEval(pos)) html += `<div class="fb-best">Game over in this position.</div>`;
      else if (info && info.best) {
        const bm = pos.moveFromUci(info.best);
        html += `<div class="fb-best">💡 Best move: <b>${bm ? esc(pos.san(bm)) : info.best}</b> <span class="muted">(${fmtEval(info.score)}, depth ${info.depth})</span>
                 <div class="muted line">${sanLine(pos, info.pv, 8)}</div></div>`;
      } else html += `<div class="fb-best muted">💡 Finding the best move…</div>`;
    }
    el.innerHTML = html;
    const tryBtn = $("fb-try");
    if (tryBtn) tryBtn.onclick = () => {
      // go back to the position before the mistake and show the better move
      if (variation && variation.idx > 0) variation.idx--;
      else if (variation) { ply = variation.base - 1; variation = null; }
      else ply = Math.max(0, ply - 1);
      showBest = true;
      render(false);
    };
  }

  function renderVariation() {
    const el = $("rv-var");
    if (!variation) { el.hidden = true; return; }
    el.hidden = false;
    const start = game.positions[variation.base];
    let html = `<div class="var-head"><span>Your line</span><button class="linkbtn" id="var-exit">✕ Back to game</button></div><div class="var-moves">`;
    let p = start;
    variation.game.moves.forEach((m, i) => {
      const num = p.turn === "w" ? `${p.fullmove}.` : i === 0 ? `${p.fullmove}…` : "";
      html += `${num ? `<span class="n">${num}</span>` : ""}<span class="vm${i === variation.idx - 1 ? " cur" : ""}" data-i="${i + 1}">${esc(m.san)}</span> `;
      p = variation.game.positions[i + 1];
    });
    el.innerHTML = html + "</div>";
    $("var-exit").onclick = () => { ply = variation.base; variation = null; render(false); };
    el.querySelectorAll(".vm").forEach(s => (s.onclick = () => { variation.idx = +s.dataset.i; render(false); }));
  }

  function accuracies() {
    const acc = { w: [], b: [] };
    results.forEach(r => { if (r && r.cls !== "forced" && r.cls !== "rush") acc[r.mover].push(accuracyOf(r.loss)); });
    const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    const done = results.every(Boolean);
    return { w: done ? avg(acc.w) : null, b: done ? avg(acc.b) : null };
  }

  function renderSummary(acc) {
    const el = $("rv-summary");
    if (!results.length || !results.every(Boolean)) { el.innerHTML = ""; return; }
    const kinds = ["brilliant", "best", "excellent", "good", "inaccuracy", "mistake", "blunder"];
    const cnt = { w: {}, b: {} };
    results.forEach(r => (cnt[r.mover][r.cls] = (cnt[r.mover][r.cls] || 0) + 1));
    let html = `<table><tr><th></th><th>${esc(rec.white)}</th><th>${esc(rec.black)}</th></tr>
      <tr class="accrow"><td>Accuracy</td><td>${acc.w?.toFixed(1) ?? "–"}</td><td>${acc.b?.toFixed(1) ?? "–"}</td></tr>`;
    for (const k of kinds) {
      if (!cnt.w[k] && !cnt.b[k] && k === "brilliant") continue;
      html += `<tr><td><i class="mk" style="background:${CLS[k].color}">${CLS[k].sym}</i>${k[0].toUpperCase() + k.slice(1)}</td><td>${cnt.w[k] || 0}</td><td>${cnt.b[k] || 0}</td></tr>`;
    }
    el.innerHTML = html + "</table>";
  }

  function renderGraph() {
    const svg = $("rv-graph"), n = game.positions.length;
    if (n < 2) { svg.innerHTML = ""; return; }
    const W = 300, H = 70, x = i => (i / (n - 1)) * W;
    let pts = [], marks = "";
    for (let i = 0; i < n; i++) {
      const a = analysis[i];
      if (!a) break;
      pts.push(`${x(i).toFixed(1)},${(H - Math.max(2, Math.min(98, wpWhite(a.score))) / 100 * H).toFixed(1)}`);
    }
    results.forEach((r, i) => {
      if (r && (r.cls === "blunder" || r.cls === "mistake") && analysis[i + 1])
        marks += `<circle cx="${x(i + 1)}" cy="${H - wpWhite(analysis[i + 1].score) / 100 * H}" r="2.6" fill="${CLS[r.cls].color}" />`;
    });
    const curX = x(variation ? variation.base : ply);
    svg.innerHTML = `<rect width="${W}" height="${H}" fill="#403d39"/>` +
      (pts.length > 1 ? `<polygon points="0,${H} ${pts.join(" ")} ${pts.at(-1).split(",")[0]},${H}" fill="#f0f0f0"/>` : "") +
      `<line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#888" stroke-width=".5" stroke-dasharray="3 3"/>` +
      marks + `<line x1="${curX}" x2="${curX}" y1="0" y2="${H}" stroke="#81b64c" stroke-width="1.5"/>`;
    svg.onclick = e => {
      const r = svg.getBoundingClientRect();
      variation = null;
      ply = Math.round((e.clientX - r.left) / r.width * (n - 1));
      render(false);
    };
  }

  /* ================= game picker ================= */
  function showPicker() {
    $("review-main").hidden = true;
    $("review-pick").hidden = false;
    const el = $("saved-games"), all = Saved.all();
    el.innerHTML = all.length ? "" : `<div class="empty">No finished games yet. Play one online or in Solo mode!</div>`;
    for (const g of all) {
      const row = document.createElement("div");
      row.className = "row";
      const when = new Date(g.date).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
      row.innerHTML = `<div class="host">${esc(g.white)} <span class="muted">vs</span> ${esc(g.black)}</div>
        <div class="tc">${esc(g.result)}</div><div class="col">${Math.ceil(g.moves.length / 2)} moves · ${when}</div>`;
      const btn = document.createElement("button");
      btn.className = "btn btn-primary"; btn.textContent = "Review";
      btn.onclick = () => load(g);
      row.appendChild(btn);
      el.appendChild(row);
    }
  }

  function parsePgn(text) {
    const tag = (n) => (text.match(new RegExp(`\\[${n}\\s+"([^"]*)"\\]`)) || [])[1];
    let body = text.replace(/\[[^\]]*\]/g, " ").replace(/\{[^}]*\}/g, " ").replace(/;[^\n]*/g, " ");
    while (/\([^()]*\)/.test(body)) body = body.replace(/\([^()]*\)/g, " ");
    body = body.replace(/\$\d+/g, " ").replace(/\d+\.(\.\.)?/g, " ").replace(/(1-0|0-1|1\/2-1\/2|\*)\s*$/, " ");
    const tokens = body.split(/\s+/).filter(Boolean);
    const g = new Game(), moves = [];
    for (const t of tokens) {
      const m = g.pos.moveFromSan(t);
      if (!m) throw new Error(`Couldn't read move ${moves.length + 1}: “${t}”`);
      moves.push(g.play(m).san);
    }
    if (!moves.length) throw new Error("No moves found");
    const st = g.status();
    return { id: "pgn-" + Date.now(), white: tag("White") || "White", black: tag("Black") || "Black",
             result: tag("Result") || (st.over ? st.result : "*"), reason: st.reason || "", moves, date: Date.now(), you: "w", tc: "pgn" };
  }

  $("pgn-load").onclick = () => {
    try { const r = parsePgn($("pgn-input").value); $("pgn-error").textContent = ""; App.openReview(r); }
    catch (e) { $("pgn-error").textContent = e.message; }
  };
  $("rv-other").onclick = showPicker;
  $("rv-first").onclick = () => go("first");
  $("rv-prev").onclick = () => go("prev");
  $("rv-next").onclick = () => go("next");
  $("rv-last").onclick = () => go("last");
  $("rv-flip").onclick = () => { orientation = orientation === "w" ? "b" : "w"; render(false); };
  $("rv-best").onclick = () => { showBest = !showBest; render(false); };
  window.addEventListener("keydown", e => {
    if (App.tab !== "review" || !game || $("review-main").hidden || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
    const k = { ArrowLeft: "prev", ArrowRight: "next", Home: "first", End: "last" }[e.key];
    if (k) { e.preventDefault(); go(k); }
  });

  window.Review = {
    load,
    shown() { if (!game) showPicker(); else render(false); },
  };
})();
