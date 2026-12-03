/* Solo mode: play both sides on one board. */
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const KEY = "chessSoloGame";
  let game = new Chess.Game();
  let orientation = "w";
  let endShown = false;
  let soloId = "solo-" + Date.now();

  const board = new BoardUI($("solo-board"), { onMove });

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      if (saved?.moves) {
        for (const san of saved.moves) { const m = game.pos.moveFromSan(san); if (m) game.play(m); else break; }
        orientation = saved.orientation || "w";
        soloId = saved.id || soloId;
        endShown = game.status().over;
      }
    } catch (_) {}
    $("solo-autoflip").checked = localStorage.getItem("chessSoloAutoflip") === "1";
  }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify({ id: soloId, moves: game.moves.map(m => m.san), orientation })); } catch (_) {}
  }

  function onMove(from, to, promo) {
    const m = game.pos.findMove(from, to, promo);
    if (!m) return;
    const rec = game.play(m), st = game.status();
    Sound.forMove(rec.san, { second: game.pos.turn === "w", ending: st.over ? st.reason : null });
    if ($("solo-autoflip").checked && !game.status().over) {
      render();                                     // slide the piece first…
      setTimeout(() => { orientation = game.pos.turn; render(false); }, 260);   // …then turn the board
    } else render();
    persist();
  }

  function render(animate = true) {
    const pos = game.pos, st = game.status();
    const last = game.moves.length ? [Chess.sqName(game.moves.at(-1).from), Chess.sqName(game.moves.at(-1).to)] : null;
    board.update({
      board: pos.board.join(""), orientation, last,
      check: pos.inCheck() ? Chess.sqName(pos.kingSq(pos.turn)) : null,
      legal: st.over ? {} : pos.legalMap(),
    }, { animate });
    const top = orientation === "w" ? "b" : "w", bot = orientation;
    $("solo-top-ico").src = `/pieces/${top}K.svg`; $("solo-top-name").textContent = top === "w" ? "White" : "Black";
    $("solo-bot-ico").src = `/pieces/${bot}K.svg`; $("solo-bot-name").textContent = bot === "w" ? "White" : "Black";
    $("solo-top-tag").textContent = !st.over && pos.turn === top ? "to move" : "";
    $("solo-bot-tag").textContent = !st.over && pos.turn === bot ? "to move" : "";
    $("solo-top-tag").classList.toggle("on", !st.over && pos.turn === top);
    $("solo-bot-tag").classList.toggle("on", !st.over && pos.turn === bot);
    $("solo-status").textContent = st.over ? st.result : (pos.turn === "w" ? "White" : "Black") + " to move" + (pos.inCheck() ? " · check" : "");
    renderMoveList($("solo-moves"), game.moves.map(m => m.san));
    $("solo-undo").disabled = !game.moves.length;
    $("solo-review").disabled = !game.moves.length;

    if (st.over && !endShown) {
      endShown = true;
      saveSolo(st);
      const winColor = st.result === "1-0" ? "w" : "b";
      setTimeout(() => showResultModal(document.querySelector("#solo .board-col"), {
        title: st.result === "½-½" ? "Draw" : (winColor === "w" ? "White" : "Black") + " wins!",
        reason: REASONS[st.reason] || st.reason,
        score: st.result,
        icon: st.result === "½-½" ? "/pieces/wN.svg" : `/pieces/${winColor}K.svg`,
        buttons: [
          { label: "★ Game review", primary: true, onClick: review },
          { label: "New game", onClick: newGame },
        ],
      }).classList.add("win"), 350);
    }
  }

  function record(st = game.status()) {
    return { id: soloId, white: "White (solo)", black: "Black (solo)", result: st.over ? st.result : "*",
             reason: st.reason || "", moves: game.moves.map(m => m.san), date: Date.now(), you: "w", tc: "solo" };
  }
  function saveSolo(st) { Saved.add(record(st)); }
  function review() { App.openReview(record()); }
  function newGame() {
    if (game.moves.length && !game.status().over) Saved.add(record());
    game = new Chess.Game();
    soloId = "solo-" + Date.now();
    endShown = false;
    orientation = "w";
    document.querySelector("#solo .result-modal")?.remove();
    Sound.play("start");
    persist();
    render(false);
  }

  $("solo-undo").onclick = () => {
    game.undo();
    endShown = game.status().over;
    document.querySelector("#solo .result-modal")?.remove();
    if ($("solo-autoflip").checked) orientation = game.pos.turn;
    persist();
    render();
  };
  $("solo-flip").onclick = () => { orientation = orientation === "w" ? "b" : "w"; persist(); render(false); };
  $("solo-new").onclick = newGame;
  $("solo-review").onclick = review;
  $("solo-autoflip").onchange = e => {
    localStorage.setItem("chessSoloAutoflip", e.target.checked ? "1" : "0");
    if (e.target.checked) { orientation = game.pos.turn; render(false); }
  };

  load();
  window.Solo = { shown: () => render(false) };
})();
