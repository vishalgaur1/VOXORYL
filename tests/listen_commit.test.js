const assert = require("assert");
const listen = require("../voxoryl/static/listen_commit.js");

// WebView2 often restarts speech recognition before isFinal.
// The old widget wiped the buffer on that restart, so "open browser" never left Listening.
const dropped = listen.createTurn();
listen.noteResult(dropped, "", "open browser");
listen.prepareRestart(dropped, false);
assert.strictEqual(listen.textOf(dropped), "");

const kept = listen.createTurn();
listen.noteResult(kept, "", "open browser open youtube");
const still = listen.prepareRestart(kept, true);
assert.strictEqual(still, "open browser open youtube");
assert.strictEqual(listen.takeUtterance(kept), "open browser open youtube");
assert.strictEqual(listen.takeUtterance(kept), "");

// Interim-only command is what the mic field was stuck showing as "Listening…".
const interim = listen.createTurn();
listen.noteResult(interim, "", "hey voxy");
listen.noteResult(interim, "", "open youtube");
assert.strictEqual(listen.textOf(interim), "open youtube");

const mixed = listen.createTurn();
listen.noteResult(mixed, "open browser", "open youtube");
assert.strictEqual(listen.textOf(mixed), "open browser open youtube");

console.log("listen_commit ok");
