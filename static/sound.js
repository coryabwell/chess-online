/* Sound effects: short audio clips in /sounds, played through Web Audio for low latency. */
(function (root) {
  "use strict";
  const NAMES = ["start", "move", "move2", "castle", "castle2", "capture", "capture2", "check", "check2",
                 "end", "stalemate", "checkmate"];
  let ctx = null;
  const buffers = {};
  let lastEndAt = 0;

  function ensure() {
    if (ctx) { if (ctx.state === "suspended") ctx.resume(); return true; }
    try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) { return false; }
    for (const n of NAMES) {
      fetch(`/sounds/${n}.wav`).then(r => r.arrayBuffer())
        .then(b => ctx.decodeAudioData(b)).then(buf => { buffers[n] = buf; }).catch(() => {});
    }
    return true;
  }

  function play(name) {
    if (!ensure() || !buffers[name]) return;
    if (name === "checkmate" || name === "stalemate" || name === "end") lastEndAt = performance.now();
    const src = ctx.createBufferSource();
    src.buffer = buffers[name];
    src.connect(ctx.destination);
    src.start();
  }

  /* One sound per move. `second` picks the alternate variant (opponent / Black).
     A move that ends the game plays only the game-over sound. */
  function forMove(san, { second = false, ending = null } = {}) {
    if (ending) return gameOver(ending);
    const v = second ? "2" : "";
    if (!san) return play("move" + v);
    if (san.includes("+")) return play("check" + v);
    if (san.startsWith("O-O")) return play("castle" + v);
    if (san.includes("x")) return play("capture" + v);
    return play("move" + v);
  }

  // game finished (by any means); skipped if a game-over sound just played
  function gameOver(reason) {
    if (performance.now() - lastEndAt < 1500) return;
    play(reason === "checkmate" ? "checkmate" : reason === "stalemate" ? "stalemate" : "end");
  }

  // browsers need a user gesture before audio; load + unlock on the first interaction
  ["pointerdown", "keydown"].forEach(ev => window.addEventListener(ev, () => ensure(), { once: true, capture: true }));
  root.Sound = { play, forMove, gameOver };
})(window);
