"use strict";

/* ---------------- identity ---------------- */
function randId() {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, b => b.toString(16).padStart(2, "0")).join("");
}
// sessionStorage: each browser tab is its own player (handy for testing), survives reloads.
let PID = sessionStorage.getItem("pid");
if (!PID) { PID = randId(); sessionStorage.setItem("pid", PID); }

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------------- saved games (for Review) ---------------- */
const Saved = {
  key: "chessSavedGames",
  all() { try { return JSON.parse(localStorage.getItem(this.key)) || []; } catch (_) { return []; } },
  add(rec) {
    const list = this.all().filter(g => g.id !== rec.id);
    list.unshift(rec);
    try { localStorage.setItem(this.key, JSON.stringify(list.slice(0, 30))); } catch (_) {}
  },
};

/* ---------------- result popup (shared by online + solo) ---------------- */
function showResultModal(container, { title, reason, score, icon, buttons }) {
  container.querySelector(".result-modal")?.remove();
  const m = document.createElement("div");
  m.className = "result-modal";
  m.innerHTML = `<div class="result-box">
      ${icon ? `<img class="result-icon" src="${icon}" alt="">` : ""}
      <div class="result-title">${esc(title)}</div>
      <div class="result-reason">${esc(reason || "")}</div>
      <div class="result-score">${esc(score || "")}</div>
      <div class="result-actions"></div>
      <button class="close-x" aria-label="Close">×</button></div>`;
  const acts = m.querySelector(".result-actions");
  for (const b of buttons) {
    const el = document.createElement("button");
    el.className = "btn" + (b.primary ? " btn-primary" : "");
    el.textContent = b.label;
    el.onclick = () => { if (b.close !== false) closeModal(m); b.onClick(el); };
    if (b.id) el.id = b.id;
    acts.appendChild(el);
  }
  m.querySelector(".close-x").onclick = () => closeModal(m);
  container.appendChild(m);
  return m;
}
function closeModal(m) {
  m.classList.add("leaving");
  setTimeout(() => m.remove(), 220);
}

const REASONS = {
  checkmate: "by checkmate", stalemate: "by stalemate", "insufficient material": "by insufficient material",
  "threefold repetition": "by threefold repetition", "50-move rule": "by the 50-move rule",
  timeout: "on time", "timeout vs insufficient material": "timeout vs insufficient material",
  resignation: "by resignation", agreement: "by agreement", "queen rush": "by Queen Rush ♛", "aborted (no first move)": "no first move was played",
};

/* ---------------- tabs ---------------- */
const App = {
  tab: "play",
  showTab(t) {
    this.tab = t;
    document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
    const inGame = !!state.data?.game;
    const views = { lobby: t === "play" && !inGame, game: t === "play" && inGame, solo: t === "solo", review: t === "review" };
    for (const [id, show] of Object.entries(views)) {
      const el = $(id);
      if (show && el.hidden) { el.hidden = false; el.classList.remove("enter"); void el.offsetWidth; el.classList.add("enter"); }
      else if (!show) el.hidden = true;
    }
    if (t === "play" && state.data) { if (inGame) renderGame(state.data); else renderLobby(); }
    if (t === "solo") window.Solo?.shown();
    if (t === "review") window.Review?.shown();
  },
  openReview(rec) { Saved.add(rec); this.showTab("review"); window.Review.load(rec); },
};
document.querySelectorAll("#tabs button").forEach(b => (b.onclick = () => App.showTab(b.dataset.tab)));

/* ---------------- network ---------------- */
async function api(action, body = {}) {
  try {
    const r = await fetch("/api/" + action, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pid: PID, ...body }),
    });
    const j = await r.json();
    if (!j.ok) showError(j.error);
    return j;
  } catch (e) {
    showError("Connection problem — try again");
    return { ok: false };
  }
}
function showError(msg) {
  if (!state.data?.game) {
    $("lobby-error").textContent = msg || "";
    clearTimeout(showError.t);
    showError.t = setTimeout(() => ($("lobby-error").textContent = ""), 4000);
  } else flashNotice(msg);
}

const state = {
  data: null, recvAt: 0,
  tc: { base: 10, inc: 0 }, color: "random",
  resultShownFor: null, resignArmed: false, enteredGame: null,
  sounded: { id: null, n: 0 },   // how many moves of which game already made a sound
};

function connect() {
  const es = new EventSource("/events?pid=" + PID);
  es.onopen = () => {
    $("conn-lost").hidden = true;
    const saved = localStorage.getItem("chessName");
    if (saved && state.data?.name !== saved) api("name", { name: saved });
  };
  es.onmessage = ev => {
    const prev = state.data;
    state.data = JSON.parse(ev.data);
    state.recvAt = performance.now();
    const g = state.data.game, pg = prev?.game;
    if (g && pg && g.id === pg.id) {
      const justEnded = g.status === "over" && pg.status === "active";
      if (state.sounded.id === g.id && g.moves.length > state.sounded.n) {
        // a move we haven't played a sound for yet (i.e. the opponent's)
        const moverIsWhite = g.moves.length % 2 === 1;
        Sound.forMove(g.moves.at(-1), { second: (moverIsWhite ? "w" : "b") !== g.you,
                                        ending: justEnded ? g.reason : null });
      } else if (justEnded) Sound.gameOver(g.reason);
      state.sounded = { id: g.id, n: g.moves.length };
    }
    render(prev);
  };
  es.onerror = () => { $("conn-lost").hidden = false; };
}

/* ---------------- lobby ---------------- */
const TCS = {
  bullet: [[1, 0], [1, 1], [2, 1]],
  blitz: [[3, 0], [3, 2], [4, 2], [5, 0], [5, 3], [5, 5]],
  rapid: [[10, 0], [10, 5], [15, 1], [15, 10], [20, 0], [25, 10]],
  classical: [[30, 0], [30, 20], [60, 0]],
};
function fmtTc(base, inc) {
  const b = base < 1 ? `${Math.round(base * 60)} sec` : `${base} min`;
  return inc ? `${base < 1 ? Math.round(base * 60) + "s" : base} | ${inc}` : b;
}
function parseTc(label) { const [b, i] = label.split("+"); return fmtTc(parseFloat(b), parseInt(i)); }

function buildLobby() {
  for (const [cat, list] of Object.entries(TCS)) {
    const grid = document.querySelector(`.tc-grid[data-cat="${cat}"]`);
    for (const [b, i] of list) {
      const btn = document.createElement("button");
      btn.className = "tc-btn";
      btn.textContent = fmtTc(b, i);
      btn.dataset.base = b; btn.dataset.inc = i;
      btn.onclick = () => pickTc(b, i);
      grid.appendChild(btn);
    }
  }
  pickTc(10, 0);
  $("custom-pick").onclick = () => {
    const b = parseFloat($("custom-base").value), i = parseInt($("custom-inc").value || "0");
    if (!(b >= 0.5 && b <= 180) || !(i >= 0 && i <= 60)) return showError("Minutes 0.5–180, increment 0–60");
    pickTc(b, i);
  };
  document.querySelectorAll("#color-seg button").forEach(b => {
    b.onclick = () => {
      state.color = b.dataset.color;
      document.querySelectorAll("#color-seg button").forEach(x => x.classList.toggle("on", x === b));
    };
  });
  $("create-btn").onclick = () => {
    const mine = state.data?.lobby.open.find(g => g.mine);
    if (mine) api("cancel");
    else api("create", { base: state.tc.base, inc: state.tc.inc, color: state.color });
  };
  $("name-input").value = localStorage.getItem("chessName") || "";
  $("name-form").onsubmit = async e => {
    e.preventDefault();
    const name = $("name-input").value.trim();
    if (!name) return showError("Please enter a name");
    const r = await api("name", { name });
    if (r.ok) {
      localStorage.setItem("chessName", name);
      $("name-saved").hidden = false;
      setTimeout(() => ($("name-saved").hidden = true), 1500);
    }
  };
}
function pickTc(base, inc) {
  state.tc = { base, inc };
  document.querySelectorAll(".tc-btn").forEach(b =>
    b.classList.toggle("on", +b.dataset.base === base && +b.dataset.inc === inc));
  const el = $("create-tc");
  if (el) el.textContent = fmtTc(base, inc);
}
function colorIcon(c) {
  if (c === "random") return `<span title="Random">?</span>`;
  return `<img src="/pieces/${c}K.svg" alt="${c === "w" ? "White" : "Black"}" title="Host plays ${c === "w" ? "White" : "Black"}">`;
}

const seenRows = new Set();
function renderLobby() {
  const { lobby } = state.data;
  const mine = lobby.open.find(g => g.mine);
  const cb = $("create-btn");
  if (mine) {
    cb.innerHTML = `<span class="spinner"></span>Waiting for opponent… (cancel)`;
    cb.classList.remove("btn-primary");
  } else {
    cb.innerHTML = `Create game · <span id="create-tc">${fmtTc(state.tc.base, state.tc.inc)}</span>`;
    cb.classList.add("btn-primary");
  }
  const og = $("open-games");
  og.innerHTML = lobby.open.length ? "" : `<div class="empty">No open games yet — create one!</div>`;
  for (const g of lobby.open) {
    const row = document.createElement("div");
    row.className = "row" + (g.mine ? " mine" : "") + (seenRows.has(g.id) ? "" : " slide-in");
    seenRows.add(g.id);
    row.innerHTML = `<div class="host">${esc(g.host)}${g.mine ? " (you)" : ""}</div>
      <div class="tc">${parseTc(g.tc)}</div><div class="col">${colorIcon(g.color)}</div>`;
    const btn = document.createElement("button");
    if (g.mine) { btn.className = "btn"; btn.textContent = "Cancel"; btn.onclick = () => api("cancel"); }
    else { btn.className = "btn btn-primary"; btn.textContent = "Join"; btn.onclick = () => api("join", { id: g.id }); }
    row.appendChild(btn);
    og.appendChild(row);
  }
  const lg = $("live-games");
  lg.innerHTML = lobby.live.length ? "" : `<div class="empty">No games in progress.</div>`;
  for (const g of lobby.live) {
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = `<div class="host">${esc(g.white)} <span style="color:var(--muted)">vs</span> ${esc(g.black)}</div>
      <div class="tc">${parseTc(g.tc)}</div><div class="col">move ${Math.floor(g.moves / 2) + 1}</div><div></div>`;
    lg.appendChild(row);
  }
}

/* ---------------- online game ---------------- */
const onlineBoard = new BoardUI($("online-board"), { onMove: (from, to, promo) => sendMove(from, to, promo) });
const FILES = "abcdefgh";
const boardIndex = name => (parseInt(name[1]) - 1) * 8 + FILES.indexOf(name[0]);

function sendMove(from, to, promo) {
  const g = state.data.game;
  // optimistic update so the move feels instant
  const b = g.board.split("");
  const fi = boardIndex(from), ti = boardIndex(to), p = b[fi];
  const capture = b[ti] !== "." || (p.toUpperCase() === "P" && from[0] !== to[0]);
  if (p.toUpperCase() === "P" && from[0] !== to[0] && b[ti] === ".") b[boardIndex(to[0] + from[1])] = ".";
  const castle = p.toUpperCase() === "K" && Math.abs(fi - ti) === 2;
  if (castle) { const [rf, rt] = ti > fi ? [fi + 3, fi + 1] : [fi - 4, fi - 1]; b[rt] = b[rf]; b[rf] = "."; }
  b[ti] = promo ? (g.you === "w" ? promo : promo.toLowerCase()) : p;
  b[fi] = ".";
  g.board = b.join("");
  g.last = [from, to];
  g.legal = {};
  g.check = null;
  onlineBoard.update({ board: g.board, last: g.last, legal: {}, check: null });
  // sound for our own move right away (the server's echo of it stays silent)
  const after = new Chess.Position();
  after.board = b; after.turn = g.you === "w" ? "b" : "w"; after.castling = ""; after.ep = null;
  const check = after.inCheck(), noMoves = after.legalMoves().length === 0;
  if (noMoves) Sound.gameOver(check ? "checkmate" : "stalemate");
  else Sound.play(check ? "check" : castle ? "castle" : capture ? "capture" : "move");
  state.sounded = { id: g.id, n: g.moves.length + 1 };
  g._optimistic = true;
  api("move", { from, to, promo });
}

function renderGame(prev) {
  const g = state.data.game;
  const me = g.you, opp = me === "w" ? "b" : "w";
  const info = c => (c === "w" ? g.white : g.black);
  const pg = prev?.game;
  if (state.enteredGame !== g.id) {
    state.enteredGame = g.id;
    const el = $("game");
    el.classList.remove("enter"); void el.offsetWidth; el.classList.add("enter");
    Sound.play("start");
    state.sounded = { id: g.id, n: g.moves.length };
    document.querySelector("#game .result-modal")?.remove();
  }
  for (const [bar, c] of [["bar-top", opp], ["bar-bottom", me]]) {
    const el = $(bar);
    el.querySelector(".nm").textContent = info(c).name + (c === me ? " (you)" : "");
    el.querySelector(".status-dot").classList.toggle("on", info(c).online);
    el.dataset.color = c;
  }
  // own optimistic move echoed back: board already shows it, no need to re-slide
  const sameAsShown = onlineBoard.state.board === g.board;
  onlineBoard.update({ board: g.board, orientation: me, last: g.last, check: g.check, legal: g.legal },
                     { animate: !sameAsShown && !(pg && pg.id !== g.id) });

  $("game-tc").textContent = parseTc(g.tc);
  const st = $("game-status");
  if (g.status === "active") st.textContent = g.turn === me ? "Your turn" : "Opponent's turn";
  else st.textContent = g.result === "—" ? "Aborted" : g.result;

  renderMoveList($("moves"), g.moves);
  renderChat(g);

  const active = g.status === "active";
  $("actions-active").hidden = !active;
  $("actions-over").hidden = active;
  const notice = $("notice");
  notice.hidden = true;
  const oppName = esc(info(opp).name);
  if (active) {
    $("draw-btn").disabled = g.drawOffer === me || g.moves.length < 2;
    $("draw-btn").textContent = g.drawOffer === me ? "Draw offered…" : "½ Offer draw";
    $("resign-btn").textContent = state.resignArmed ? "Confirm resign?" : "⚑ Resign";
    $("resign-btn").classList.toggle("btn-danger", state.resignArmed);
    if (g.drawOffer === opp) {
      notice.innerHTML = `<b>${oppName}</b> offers a draw.<div class="btns">
        <button class="btn btn-primary" data-a="accept">Accept</button><button class="btn" data-a="decline">Decline</button></div>`;
      notice.hidden = false;
      notice.querySelectorAll("button").forEach(b => (b.onclick = () => api("draw", { kind: b.dataset.a })));
    } else if (g.firstMoveDeadline != null) {
      const who = g.turn === me ? "You have" : `${oppName} has`;
      notice.innerHTML = `${who} <b class="fmd">${Math.ceil(g.firstMoveDeadline / 1000)}</b>s to play the first move.`;
      notice.hidden = false;
    }
  } else {
    const oppHere = info(opp).online;
    const label = g.rematchOffer === me ? "Rematch offered…" : g.rematchOffer === opp ? "Accept rematch" : "Rematch";
    for (const b of [$("rematch-btn2"), document.getElementById("rematch-btn")]) {
      if (!b) continue;
      b.disabled = g.rematchOffer === me || !oppHere;
      b.textContent = label;
    }
    if (g.rematchOffer === opp) {
      notice.innerHTML = `<b>${oppName}</b> wants a rematch.<div class="btns">
        <button class="btn btn-primary" data-a="accept">Accept</button><button class="btn" data-a="decline">Decline</button></div>`;
      notice.hidden = false;
      notice.querySelectorAll("button").forEach(b => (b.onclick = () => api("rematch", { kind: b.dataset.a })));
    }
    if (state.resultShownFor !== g.id) {
      state.resultShownFor = g.id;
      saveOnlineGame(g);
      const won = (g.result === "1-0" && me === "w") || (g.result === "0-1" && me === "b");
      const draw = g.result === "½-½", aborted = g.result === "—";
      const winnerName = g.result === "1-0" ? g.white.name : g.black.name;
      const winColor = g.result === "1-0" ? "w" : "b";
      const buttons = [];
      if (!aborted && g.moves.length) buttons.push({ label: "★ Game review", primary: true, onClick: () => openOnlineReview() });
      buttons.push({ label, id: "rematch-btn", close: false, onClick: () => rematch() });
      buttons.push({ label: "Back to lobby", onClick: () => api("leave") });
      // let the final move slide into place before the popup comes in
      setTimeout(() => {
        const m = showResultModal(document.querySelector("#game .board-col"), {
          title: aborted ? "Game aborted" : draw ? "Draw" : won ? "You won!" : "You lost",
          reason: aborted ? REASONS[g.reason] : draw ? (REASONS[g.reason] || g.reason) : `${winnerName} won ${REASONS[g.reason] || g.reason}`,
          score: aborted ? "" : g.result,
          icon: aborted ? null : draw ? "/pieces/wN.svg" : `/pieces/${winColor}K.svg`,
          buttons,
        });
        m.classList.toggle("win", won);
        const rb = m.querySelector("#rematch-btn");
        if (rb) rb.disabled = g.rematchOffer === me || !oppHere;
      }, 350);
    }
  }
  tickClocks();
}

function renderMoveList(el, moves, { current = moves.length - 1, onClick, marks } = {}) {
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
  let html = "";
  for (let i = 0; i < moves.length; i += 2) {
    const cell = j => {
      if (j >= moves.length) return `<span class="m"></span>`;
      const mk = marks?.[j];
      return `<span class="m${j === current ? " cur" : ""}${onClick ? " click" : ""}" data-i="${j}">${mk ? `<i class="mk" style="background:${mk.color}">${mk.sym}</i>` : ""}${esc(moves[j])}</span>`;
    };
    html += `<div class="mrow"><span class="n">${i / 2 + 1}.</span>${cell(i)}${cell(i + 1)}</div>`;
  }
  el.innerHTML = html;
  if (onClick) el.querySelectorAll(".m.click").forEach(s => (s.onclick = () => onClick(+s.dataset.i)));
  if (onClick) el.querySelector(".cur")?.scrollIntoView({ block: "nearest" });
  else if (atBottom) el.scrollTop = el.scrollHeight;
}

let chatShown = { id: null, n: 0 };
function renderChat(g) {
  if (chatShown.id === g.id && chatShown.n === g.chatCount) return;
  const fresh = chatShown.id === g.id ? g.chatCount - chatShown.n : 0;
  chatShown = { id: g.id, n: g.chatCount };
  const log = $("chat-log");
  if (!g.chat.length) { log.innerHTML = `<div class="chat-empty">Say hi to your opponent 👋</div>`; return; }
  log.innerHTML = g.chat.map((m, i) => {
    const isNew = i >= g.chat.length - fresh ? " new" : "";
    if (m.c === "sys") return `<div class="chat-sys${isNew}">${esc(m.text)}</div>`;
    return `<div class="chat-msg${m.c === g.you ? " me" : ""}${isNew}"><span class="who">${esc(m.name)}</span>${esc(m.text)}</div>`;
  }).join("");
  log.scrollTop = log.scrollHeight;
  if (fresh && g.chat.at(-1).c === "sys" && g.status === "active") Sound.play("start");
}
$("chat-form").onsubmit = async e => {
  e.preventDefault();
  const input = $("chat-input"), text = input.value.trim();
  if (!text) return;
  input.value = "";
  const r = await api("chat", { text });
  if (!r.ok && r.error) input.value = text.toUpperCase() === "QUEENRUSH" ? "" : text;   // keep the message if it failed
};

function saveOnlineGame(g) {
  if (g.result === "—" || !g.moves.length) return;
  Saved.add({ id: "online-" + g.id, white: g.white.name, black: g.black.name, result: g.result, reason: g.reason,
              moves: g.moves, rush: g.rush, date: Date.now(), you: g.you, tc: g.tc });
}
function openOnlineReview() {
  const g = state.data.game;
  App.openReview({ id: "online-" + g.id, white: g.white.name, black: g.black.name, result: g.result, reason: g.reason,
                   moves: g.moves, rush: g.rush, date: Date.now(), you: g.you, tc: g.tc });
}
function rematch() {
  const g = state.data.game;
  api("rematch", { kind: g.rematchOffer && g.rematchOffer !== g.you ? "accept" : "offer" });
}

let flashT;
function flashNotice(msg) {
  if (!msg) return;
  const n = $("notice");
  n.textContent = msg;
  n.hidden = false;
  clearTimeout(flashT);
  flashT = setTimeout(() => state.data?.game && renderGame(state.data), 2500);
}

function fmtClock(ms) {
  ms = Math.max(0, ms);
  if (ms < 20000) return `0:${String(Math.floor(ms / 1000)).padStart(2, "0")}.${Math.floor((ms % 1000) / 100)}`;
  const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? `${h}:${String(m).padStart(2, "0")}` : m) + ":" + String(sec).padStart(2, "0");
}
function tickClocks() {
  const g = state.data?.game;
  if (!g) return;
  const elapsed = performance.now() - state.recvAt;
  for (const id of ["bar-top", "bar-bottom"]) {
    const bar = $(id), c = bar.dataset.color;
    let ms = g.clock[c];
    const ticking = g.status === "active" && g.turn === c && !g._optimistic;
    if (ticking && g.running) ms -= elapsed;
    const el = bar.querySelector(".clock");
    el.textContent = fmtClock(ms);
    el.classList.toggle("active", ticking);
    el.classList.toggle("low", ms < 20000);
  }
  const fmd = document.querySelector("#notice .fmd");
  if (fmd && g.firstMoveDeadline != null) fmd.textContent = Math.max(0, Math.ceil((g.firstMoveDeadline - elapsed) / 1000));
}
setInterval(tickClocks, 100);

/* ---------------- top-level render ---------------- */
function render(prev) {
  const d = state.data;
  $("online-count").textContent = d.lobby.online;
  $("me-name").textContent = d.name || "";
  if (!$("name-input").value && document.activeElement !== $("name-input")) $("name-input").placeholder = d.name || "Choose a username";
  const inGame = !!d.game, wasInGame = !!prev?.game;
  $("live-pip").hidden = !(inGame && d.game.status === "active");
  // a game just started (someone joined us / we joined): jump to the Play tab
  if (inGame && (!wasInGame || prev.game.id !== d.game.id) && d.game.status === "active") App.showTab("play");
  else if (inGame !== wasInGame && App.tab === "play") App.showTab("play");
  if (App.tab === "play") {
    if (inGame) renderGame(prev); else renderLobby();
  } else if (!inGame) renderLobby();
}

function wireGameButtons() {
  $("resign-btn").onclick = () => {
    if (!state.resignArmed) {
      state.resignArmed = true;
      renderGame(state.data);
      setTimeout(() => { state.resignArmed = false; state.data?.game && renderGame(state.data); }, 3000);
    } else { state.resignArmed = false; api("resign"); }
  };
  $("draw-btn").onclick = () => api("draw", { kind: "offer" });
  $("rematch-btn2").onclick = rematch;
  $("lobby-btn2").onclick = () => api("leave");
  $("review-btn2").onclick = openOnlineReview;
}

buildLobby();
wireGameButtons();
App.showTab("play");
connect();
