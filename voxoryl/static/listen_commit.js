/**
 * Listen-turn buffer for the voice widget.
 *
 * WebView2 / browser speech often ends the recognizer before isFinal, then the
 * widget restarts it. A restart must not wipe words that have not been sent yet.
 * Interim text counts: some sessions never mark isFinal while the mic stays open.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.VoxorylListen = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function createTurn() {
    return { pendingText: "", pendingInterim: "" };
  }

  function textOf(turn) {
    return `${(turn && turn.pendingText) || ""} ${(turn && turn.pendingInterim) || ""}`
      .replace(/\s+/g, " ")
      .trim();
  }

  function preview(turn, finals, interim) {
    return `${textOf(turn)} ${finals || ""} ${interim || ""}`.replace(/\s+/g, " ").trim();
  }

  function noteResult(turn, finals, interim) {
    const fin = String(finals || "").trim();
    const mid = String(interim || "").trim();
    if (fin) {
      turn.pendingText = `${turn.pendingText} ${fin}`.replace(/\s+/g, " ").trim();
      turn.pendingInterim = "";
    }
    if (mid) turn.pendingInterim = mid;
    return textOf(turn);
  }

  function takeUtterance(turn) {
    const text = textOf(turn);
    turn.pendingText = "";
    turn.pendingInterim = "";
    return text;
  }

  function resetTurn(turn) {
    turn.pendingText = "";
    turn.pendingInterim = "";
  }

  /**
   * keepUtterance: recognizer restart while still Listening.
   * Fresh Start (user tapped the mic) passes false and clears the buffer.
   */
  function prepareRestart(turn, keepUtterance) {
    if (!keepUtterance) resetTurn(turn);
    return textOf(turn);
  }

  return { createTurn, textOf, preview, noteResult, takeUtterance, resetTurn, prepareRestart };
});
