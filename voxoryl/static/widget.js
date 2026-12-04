const orb = document.getElementById("orb");
const state = document.getElementById("state");
const heard = { textContent: "" }; // legacy stub — chat log owns history now
const reply = { textContent: "" };
const chatLog = document.getElementById("chatLog");
const clearChatBtn = document.getElementById("clearChatBtn");
const conversationEl = document.getElementById("conversation");
const conversationToggle = document.getElementById("conversationToggle");
const conversationMeta = document.getElementById("conversationMeta");
const micSelect = document.getElementById("micSelect");
const speakerSelect = document.getElementById("speakerSelect");
const deviceHint = document.getElementById("deviceHint");
const refreshDevicesBtn = document.getElementById("refreshDevicesBtn");
const inferLocal = document.getElementById("inferLocal");
const inferCloud = document.getElementById("inferCloud");
const inferHint = document.getElementById("inferHint");
const typed = document.getElementById("typed");
const listenBtn = document.getElementById("listenBtn");
const stopListenBtn = document.getElementById("stopListenBtn");
const langSelect = document.getElementById("langSelect");
const modeTalk = document.getElementById("modeTalk");
const modeCouncil = document.getElementById("modeCouncil");
const continuousTalk = document.getElementById("continuousTalk");
const accurateMic = document.getElementById("accurateMic");
const openDashboardBtn = document.getElementById("openDashboardBtn");
const modeHint = document.getElementById("modeHint");
const menuBtn = document.getElementById("menuBtn");
const overflowMenu = document.getElementById("overflowMenu");
const settingsBtn = document.getElementById("settingsBtn");
const settingsSheet = document.getElementById("settingsSheet");
const bootOverlay = document.getElementById("bootOverlay");
const bootPhase = document.getElementById("bootPhase");
const bootFill = document.getElementById("bootFill");
const bootError = document.getElementById("bootError");
const bootErrorText = document.getElementById("bootErrorText");
const bootRetry = document.getElementById("bootRetry");
const statusPill = document.getElementById("statusPill");
const statusPillLabel = document.getElementById("statusPillLabel");
const micBtn = document.getElementById("micBtn");
const voiceHintBtn = document.getElementById("voiceHintBtn");
const liveTranscript = document.getElementById("liveTranscript");
const keyboardBtn = document.getElementById("keyboardBtn");
const voicePill = document.getElementById("voicePill");
const typeForm = document.getElementById("typeForm");
const settingsModeTalk = document.getElementById("settingsModeTalk");
const settingsModeCouncil = document.getElementById("settingsModeCouncil");
const settingsOpenDash = document.getElementById("settingsOpenDash");
const settingsReloadUi = document.getElementById("settingsReloadUi");
const settingsClearChat = document.getElementById("settingsClearChat");

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let listening = false;
let phase = "idle"; // idle | listening | thinking | acting | speaking
let councilMode = false;
let wantContinuous = true;
let useAccurateAsr = false;
let asrAvailable = false;
let stopRequested = false;
let micMuted = false; // HARD mute while Voxoryl speaks (blocks feedback loop)
let ignoreUntil = 0;
let lastSpoken = "";
let currentAudio = null;
const VoxorylListen = window.VoxorylListen || {
  createTurn: () => ({ pendingText: "", pendingInterim: "" }),
  textOf: (t) => `${t.pendingText || ""} ${t.pendingInterim || ""}`.replace(/\s+/g, " ").trim(),
  preview: (t, finals, interim) => `${t.pendingText || ""} ${finals || ""} ${interim || ""}`.replace(/\s+/g, " ").trim(),
  noteResult: (t, finals, interim) => {
    if (String(finals || "").trim()) {
      t.pendingText = `${t.pendingText} ${String(finals).trim()}`.replace(/\s+/g, " ").trim();
      t.pendingInterim = "";
    }
    if (String(interim || "").trim()) t.pendingInterim = String(interim).trim();
    return `${t.pendingText} ${t.pendingInterim}`.replace(/\s+/g, " ").trim();
  },
  takeUtterance: (t) => {
    const text = `${t.pendingText || ""} ${t.pendingInterim || ""}`.replace(/\s+/g, " ").trim();
    t.pendingText = "";
    t.pendingInterim = "";
    return text;
  },
  resetTurn: (t) => {
    t.pendingText = "";
    t.pendingInterim = "";
  },
  prepareRestart: (t, keep) => {
    if (!keep) {
      t.pendingText = "";
      t.pendingInterim = "";
    }
    return `${t.pendingText || ""} ${t.pendingInterim || ""}`.replace(/\s+/g, " ").trim();
  },
};
const listenTurn = VoxorylListen.createTurn();
let silenceTimer = null;
let mediaRecorder = null;
let mediaStream = null;
let mediaChunks = [];
/** Rolling lead-in chunks so Accurate ASR keeps ~300–400ms before speech. */
let mediaPreRoll = [];
let listenRecoverTimer = null;
/** After first Start / successful mic open — keep ambient wake listening when Idle. */
let wakeArmed = false;
let hasStartedOnce = false;
let wakeOnlyMode = false; // ambient: only promote to full listen on "Hey Voxy"
/** Web Speech `network` errors → switch to local Parakeet/Whisper loop. */
let localListenMode = false;
let localListenTimer = null;
let networkMicFails = 0;
let preferredMicId = localStorage.getItem("voxoryl.micDeviceId") || "";
let preferredSpeakerId = localStorage.getItem("voxoryl.speakerDeviceId") || "";
let inferenceMode = "local";
let cloudConfigured = false;
let cloudReady = false;
/** Empty = same origin. Set when widget must talk to a healthy local server. */
let API_BASE = "";
/** True when launched via desktop product session — close frees the backend. */
let DESKTOP_SESSION = false;
let shutdownSent = false;
let bootRunning = false;

const POST_SPEAK_COOLDOWN_MS = 900; // wait after TTS before opening mic
const SILENCE_COMMIT_MS = 1450; // compound sentences
const SILENCE_FAST_MS = 700; // short action verbs — act faster
const POST_ACTION_COOLDOWN_MS = 200; // brief settle after silent actions
const MEDIA_PREROLL_MAX_CHUNKS = 2; // ~500ms at 250ms timeslice
const BOOT_TIMEOUT_MS = 90_000;
/** Primary wake: "Voxy …" / "Hey Voxy …" + ASR near-misses. */
const WAKE_NAME = String.raw`(?:voxy|voxi|voxie|voxee|voxyi|boxy|foxy|woxy|voxoryl|vox|voksy|voksi|proxy|folksy|foxie|oxy|roxy|rocky|wocksy|vocsy|voksy)`;
const WAKE_RE = new RegExp(
  String.raw`^(?:hey\s+${WAKE_NAME}|ok(?:ay)?\s+${WAKE_NAME}|${WAKE_NAME})\b[,:]?\s*`,
  "i"
);
const WAKE_ANYWHERE_RE = new RegExp(
  String.raw`\b(?:hey\s+${WAKE_NAME}|ok(?:ay)?\s+${WAKE_NAME}|${WAKE_NAME})\b`,
  "i"
);
/**
 * Parakeet often butcher "Hey Voxy" / "Voxy" into oxy/roxy/walks-you/etc.
 * Rewrite the leading wake before gate / agent.
 */
const WAKE_ASR_FIXES = [
  [/^(he|hey|hay|hi)\s+walks?\s+(you|ya|u|to|sue|zoo|he|she)\b[,:]?\s*/i, "hey voxy "],
  [/^(he|hey|hay)\s+walk\s+(you|ya|u|to|sue|he)\b[,:]?\s*/i, "hey voxy "],
  [/^(he|hey|hay)\s+walks?\s+(?:he\s+)?play(?:ed|s)?\b/i, "hey voxy play"],
  [/^(he|hey|hay|hi)[,.\s]+(?:oxy|roxy|rocky|vox|voksy|vocsy|foxie|boxy|foxy|woxy|proxy)\b[,:]?\s*/i, "hey voxy "],
  [/^(he|hey)[,.\s]+vox(?:y|ie|ee|i)?\b[,:]?\s*/i, "hey voxy "],
  [/^(a|the)\s+voxy\b[,:]?\s*/i, "hey voxy "],
  // Groq/Whisper often hears Voxy as Voxi
  [/\bvoxi\b/gi, "voxy"],
  [/^voxi\b[,:]?\s*/i, "voxy "],
  [/^(oxy|roxy|rocky|boxy|foxy|woxy|proxy|vocsy|voksy|voxi)\b[,:]?\s*/i, "voxy "],
  [/^hey[,.\s]+(boxy|foxy|woxy|proxy|folksy|vox|voksy|voksi|foxie|oxy|roxy)\b[,:]?\s*/i, "hey voxy "],
  [/^ok(?:ay)?[,.\s]+(boxy|foxy|woxy|proxy|folksy|vox|oxy|roxy)\b[,:]?\s*/i, "okay voxy "],
  [/^hewoxy\b[,:]?\s*/i, "hey voxy "],
  [/^heyvoxy\b[,:]?\s*/i, "hey voxy "],
  [/^hewalksyou\b[,:]?\s*/i, "hey voxy "],
  [/^(?:vox(?:y|ie)?\s+)?(?:ees|e\s*e\s*s|ye+s+|yeah|yep|ya)\b[,.]?\s*$/i, "yes"],
  [/^vox\s+ees\b[,:]?\s*/i, "hey voxy "],
];
const CMD_ASR_FIXES = [
  [/\bvoxi\b/gi, "voxy"],
  [/\bnew\s+(?:dev|tap|tag)\b/gi, "new tab"],
  [/\b(to\s+(?:the\s+|my\s+)?|the\s+|my\s+)card\b/gi, "$1cart"],
  [/\badd\s+(?:few\s+|some\s+|a\s+few\s+)?items?\s+to\s+the\s+card\b/gi, "add items to the cart"],
  [/\bplayed\s+(this|it|that|the\s+video)\b/i, "play $1"],
  [/\bpaused\s+(this|it|that|the\s+video)\b/i, "pause $1"],
];
/** After a wake, accept the next command without repeating "voxy" for a short window. */
const POST_WAKE_COMMAND_MS = 28_000;
let postWakeUntil = 0;
const LANG_TO_SR = {
  en: "en-GB",
  hi: "hi-IN",
  es: "es-ES",
  fr: "fr-FR",
  de: "de-DE",
};

function apiUrl(path) {
  return `${API_BASE}${path}`;
}

/** Push mic/wake breadcrumbs into thinking.log (server). Throttled. */
let _diagClientLast = 0;
function diagClient(stage, fields) {
  const now = Date.now();
  // Always log wake hits; throttle noisy mic_start / heard
  const wakeish = /wake/i.test(stage);
  if (!wakeish && now - _diagClientLast < 800) return;
  _diagClientLast = now;
  try {
    fetch(apiUrl("/api/diag/event"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stage: `client_${stage}`,
        detail: fields && fields.detail != null ? String(fields.detail) : "",
        phase,
        listening: !!listening,
        wakeOnlyMode: !!wakeOnlyMode,
        ...(fields || {}),
      }),
      keepalive: true,
    }).catch(() => {});
  } catch (_) {}
}

function applyInferenceUI(inf) {
  if (!inf) return;
  inferenceMode = inf.mode === "cloud" || inf.inference_mode === "cloud" ? "cloud" : "local";
  cloudConfigured = !!(inf.cloud_configured || inf.cloud_ready);
  cloudReady = !!(inf.ready !== false && (inferenceMode === "local" || inf.cloud_ready || inf.cloud_configured));
  if (inferLocal) inferLocal.classList.toggle("active", inferenceMode === "local");
  if (inferCloud) inferCloud.classList.toggle("active", inferenceMode === "cloud");
  let hint =
    inf.cloud_hint ||
    inf.hint ||
    inf.inference_hint ||
    (inferenceMode === "local"
      ? "Uses Ollama on this machine. Personal data stays local."
      : "Cloud brain. Tools still run on this PC.");
  if (inferenceMode === "cloud" && !cloudConfigured) {
    hint =
      inf.cloud_hint ||
      inf.hint ||
      "Cloud needs a free API key. Add GROQ_API_KEY=… (or VOXORYL_CLOUD_API_KEY=…) to your .env in the Voxy folder, then restart Desktop Voxy.";
  }
  if (inferHint) {
    inferHint.textContent = hint;
    inferHint.classList.toggle("is-warn", inferenceMode === "cloud" && !cloudConfigured);
  }
}

function friendlyInferenceError(err, nextMode) {
  const raw = String(err?.message || err || "").trim();
  if (/failed to fetch|networkerror|load failed|aborterror|network request failed/i.test(raw)) {
    if (nextMode === "cloud" && !cloudConfigured) {
      return "Cloud needs a free API key. Add GROQ_API_KEY=… to .env (see .env.example), then restart Desktop Voxy.";
    }
    return "Can't reach the Voxy server. Use Menu → Reload widget, or restart Desktop Voxy.";
  }
  if (/^failed to fetch$/i.test(raw) || !raw) {
    return "Can't reach the Voxy server. Restart Desktop Voxy and try again.";
  }
  return raw.slice(0, 160);
}

async function refreshInference() {
  try {
    const res = await fetch(apiUrl("/api/inference"));
    if (!res.ok) {
      const s = await fetch(apiUrl("/api/status")).then((r) => r.json());
      applyInferenceUI({
        mode: s.inference_mode || "local",
        cloud_ready: s.cloud_ready || s.cloud_configured,
        cloud_configured: s.cloud_configured || s.cloud_ready,
        cloud_hint: s.inference_hint,
        hint: s.inference_hint,
      });
      return;
    }
    applyInferenceUI(await res.json());
  } catch (err) {
    if (inferHint && inferenceMode === "cloud") {
      inferHint.textContent = friendlyInferenceError(err, "cloud");
      inferHint.classList.add("is-warn");
    }
  }
}

async function setInferenceMode(mode) {
  const next = mode === "cloud" ? "cloud" : "local";
  applyInferenceUI({
    mode: next,
    cloud_ready: cloudConfigured,
    cloud_configured: cloudConfigured,
    cloud_hint:
      next === "cloud" && !cloudConfigured
        ? "Cloud needs a free API key. Add GROQ_API_KEY=… (or VOXORYL_CLOUD_API_KEY=…) to your .env in the Voxy folder, then restart Desktop Voxy."
        : "",
  });
  try {
    const res = await fetch(apiUrl("/api/inference"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: next }),
    });
    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      data = {};
    }
    if (!res.ok) {
      const detail = data.detail || data.hint || `Could not switch mode (${res.status})`;
      throw new Error(typeof detail === "string" ? detail : "Could not switch mode");
    }
    applyInferenceUI(data);
    if (next === "cloud" && !(data.cloud_ready || data.cloud_configured)) {
      setPhase("idle", "Cloud needs API key");
    } else {
      setPhase("idle", next === "cloud" ? "Cloud brain" : "Local brain");
    }
  } catch (err) {
    const friendly = friendlyInferenceError(err, next);
    if (inferHint) {
      inferHint.textContent = friendly;
      inferHint.classList.add("is-warn");
    }
    setPhase("idle", friendly.slice(0, 48));
  }
}

function isLocalDataDir(dir) {
  const s = String(dir || "");
  return /^[A-Za-z]:/.test(s) || s.includes("\\") || s.startsWith("D:") || s.includes("Voxoryl");
}

async function probeStatus(base) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 2500);
  try {
    const res = await fetch(`${base}/api/status`, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function resolveApiBase() {
  const candidates = [];
  // Prefer same origin only if it looks like a real local Voxoryl (not Cursor /workspace stub)
  candidates.push({ base: "", label: "same-origin" });
  for (const port of [3848, 3847, 3849]) {
    candidates.push({ base: `http://127.0.0.1:${port}`, label: String(port) });
  }

  let fallback = null;
  for (const c of candidates) {
    const s = await probeStatus(c.base || window.location.origin);
    if (!s || !s.ok) continue;
    const local = isLocalDataDir(s.data_dir);
    const good = s.ollama && local;
    if (good) {
      API_BASE = c.base;
      DESKTOP_SESSION = !!s.desktop_session || new URLSearchParams(location.search).has("desktop");
      return { base: API_BASE, status: s };
    }
    if (local && !fallback) fallback = { base: c.base, status: s };
  }
  if (fallback) {
    API_BASE = fallback.base;
    DESKTOP_SESSION =
      !!fallback.status.desktop_session || new URLSearchParams(location.search).has("desktop");
    return fallback;
  }
  API_BASE = "";
  DESKTOP_SESSION = new URLSearchParams(location.search).has("desktop");
  return { base: "", status: null };
}

function requestDesktopShutdown() {
  if (shutdownSent || !DESKTOP_SESSION) return;
  shutdownSent = true;
  const url = apiUrl("/api/shutdown");
  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon(url, "{}");
      return;
    }
  } catch (_) {}
  try {
    fetch(url, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: "{}" }).catch(
      () => {}
    );
  } catch (_) {}
}

window.addEventListener("pagehide", requestDesktopShutdown);
window.addEventListener("beforeunload", requestDesktopShutdown);

if (continuousTalk) {
  continuousTalk.addEventListener("change", () => {
    wantContinuous = continuousTalk.checked;
  });
  wantContinuous = continuousTalk.checked;
}
if (accurateMic) {
  accurateMic.addEventListener("change", () => {
    useAccurateAsr = accurateMic.checked && asrAvailable;
  });
}

function normalize(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Repair ASR mangling of the wake name, then normalize spaces. */
function sanitizeAppNames(text) {
  let t = String(text || "");
  // Parakeet multilingual ASR sometimes writes Russian "ютуб" for YouTube
  const fixes = [
    [/\bю\s*ту\s*[бbв]\b/gi, "youtube"],
    [/\bютьюб\w*/gi, "youtube"],
    [/\bютуб\w*/gi, "youtube"],
    [/\byou[\s\-]?tube\b/gi, "youtube"],
    [/\byoutub\b/gi, "youtube"],
    [/\butube\b/gi, "youtube"],
    [/\bхром\w*/gi, "chrome"],
    [/\bгугл\w*/gi, "google"],
    [/\bджимейл\w*/gi, "gmail"],
    [/\bспотиф(?:ай|а[йи])\w*/gi, "spotify"],
  ];
  for (const [re, rep] of fixes) t = t.replace(re, rep);
  return t;
}

function repairWakeTranscript(text) {
  let t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  t = sanitizeAppNames(t);
  for (const [re, rep] of WAKE_ASR_FIXES) {
    if (re.test(t)) {
      t = t.replace(re, rep).replace(/\s+/g, " ").trim();
      break;
    }
  }
  for (const [re, rep] of CMD_ASR_FIXES) {
    t = t.replace(re, rep);
  }
  return t.replace(/\s+/g, " ").trim();
}

function stripWakePrefix(text) {
  const t = repairWakeTranscript(text);
  return t
    .replace(WAKE_RE, "")
    .replace(/^[\s.,!?;:…\-–—]+/, "")
    .replace(/[\s.,!?;:…\-–—]+$/, "")
    .trim();
}

function hasWakePhrase(text) {
  const t = repairWakeTranscript(text);
  if (!t) return false;
  if (WAKE_RE.test(t) || WAKE_ANYWHERE_RE.test(t)) return true;
  // Fuzzy first-token match: voxy / oxy / roxy / boxy…
  const first = normalize(t).split(/\s+/)[0] || "";
  const aliases = [
    "voxy",
    "voxi",
    "voxie",
    "voxee",
    "vox",
    "voxoryl",
    "boxy",
    "foxy",
    "woxy",
    "oxy",
    "roxy",
    "proxy",
    "vocsy",
    "voksy",
  ];
  return aliases.includes(first);
}

function isWakeOnly(text) {
  const t = repairWakeTranscript(text);
  if (!t) return false;
  const rest = stripWakePrefix(t);
  // leftover punctuation alone still counts as wake-only
  if (rest && !/^[\s.,!?;:…\-–—]*$/.test(rest)) return false;
  const low = normalize(t).replace(/[^\w\s]/g, " ").replace(/\s+/g, " ").trim();
  return (
    low === "hey voxy" ||
    low === "hey voxoryl" ||
    low === "ok voxy" ||
    low === "okay voxy" ||
    low === "ok voxoryl" ||
    low === "okay voxoryl" ||
    low === "voxy" ||
    low === "voxoryl" ||
    low === "hey oxy" ||
    low === "hey roxy" ||
    hasWakePhrase(t)
  );
}

function onWakeDetected() {
  wakeArmed = true;
  hasStartedOnce = true;
  wakeOnlyMode = false;
  postWakeUntil = Date.now() + POST_WAKE_COMMAND_MS;
  micMuted = false;
  stopRequested = false;
  if (phase !== "listening") setPhase("listening", "Listening");
}

function inPostWakeWindow() {
  return Date.now() < postWakeUntil;
}

function isEcho(heardText) {
  const a = normalize(heardText);
  const b = normalize(lastSpoken);
  if (!a || !b) return false;
  if (a === b) return true;
  if (b.includes(a) && a.length >= 12) return true;
  if (a.includes(b) && b.length >= 12) return true;
  // token overlap
  const at = new Set(a.split(" "));
  const bt = b.split(" ");
  if (bt.length < 4) return false;
  let hit = 0;
  for (const t of bt) if (at.has(t)) hit++;
  return hit / bt.length >= 0.72;
}

function phaseDisplayLabel(next, label) {
  if (label) return label;
  if (next === "listening") return "Listening";
  if (next === "thinking" || next === "acting") return "Thinking";
  if (next === "speaking") return "Speaking";
  return "Idle";
}

function setLiveTranscript(text) {
  if (!liveTranscript) return;
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) {
    liveTranscript.textContent = "";
    liveTranscript.classList.remove("is-active", "is-tick");
    return;
  }
  // One visual line: older words fade off the left as speech continues
  const max = 52;
  const shown = t.length > max ? `…${t.slice(-(max - 1))}` : t;
  if (liveTranscript.textContent === shown) return;
  liveTranscript.textContent = shown;
  liveTranscript.classList.add("is-active");
  liveTranscript.classList.remove("is-tick");
  // retrigger tick animation
  void liveTranscript.offsetWidth;
  liveTranscript.classList.add("is-tick");
}

function syncStatusChrome(next, displayLabel) {
  const pillPhase = next === "acting" ? "thinking" : next;
  if (statusPill) statusPill.dataset.phase = pillPhase;
  if (statusPillLabel) statusPillLabel.textContent = displayLabel;
  if (voicePill) voicePill.dataset.phase = pillPhase;
  if (micBtn) {
    const active = next !== "idle";
    micBtn.classList.toggle("is-active", active);
    micBtn.setAttribute("aria-label", active ? "Stop" : "Start listening");
    micBtn.title = active ? "Stop" : "Start listening";
  }
  if (voiceHintBtn) {
    voiceHintBtn.textContent =
      next === "listening"
        ? "Listening…"
        : next === "thinking" || next === "acting"
          ? "Thinking…"
          : next === "speaking"
            ? "Speaking…"
            : "Speak naturally...";
  }
  if (next === "idle" || next === "speaking") {
    // Keep last heard briefly during speaking; clear when truly idle after a beat
    if (next === "idle") {
      setTimeout(() => {
        if (phase === "idle") setLiveTranscript("");
      }, 1800);
    }
  }
}

function syncTransportButtons(next) {
  const active = next !== "idle";
  if (listenBtn) listenBtn.hidden = active;
  if (stopListenBtn) stopListenBtn.hidden = !active;
}

function looksLikeActionCommand(message) {
  const lower = String(message || "").toLowerCase();
  return (
    /\b(open|launch|play|click|navigate|go to|goto|mute|unmute|brightness|volume|new tab)\b/.test(lower) ||
    /\b(chrome|youtube|gmail|notepad|browser)\b/.test(lower)
  );
}

function setPhase(next, label) {
  phase = next;
  const uiPhase = next === "acting" ? "thinking" : next;
  const display = phaseDisplayLabel(next, label);
  // Ambient wake: keep orb in listening visually so "Say Hey Voxy" isn't a dead idle flash
  const orbPhase =
    next === "idle" && label && /hey voxy/i.test(String(label)) ? "listening" : uiPhase;
  orb.classList.remove("idle", "listening", "thinking", "acting", "speaking");
  orb.classList.add(orbPhase);
  if (state) {
    const orbCaption =
      orbPhase === "listening" && next === "idle" && label
        ? "Say Voxy…"
        : orbPhase === "listening"
          ? "Listening"
          : orbPhase === "thinking"
            ? "Thinking"
            : orbPhase === "speaking"
              ? "Speaking"
              : label && next === "idle" && label !== "Idle"
                ? label
                : "Idle";
    const phaseChanged = state.dataset.phase !== orbPhase;
    const captionChanged = state.textContent !== orbCaption;
    state.dataset.phase = orbPhase;
    // Only tick animation when something actually changed — prevents SAY HEY VOXY flicker
    // on every WebView2 recognition restart.
    if (captionChanged) state.textContent = orbCaption;
    if (phaseChanged || captionChanged) {
      state.classList.remove("is-status-tick");
      void state.offsetWidth;
      state.classList.add("is-status-tick");
    }
  }
  syncStatusChrome(next, display);
  const transport = document.querySelector(".transport");
  if (transport) {
    transport.classList.remove("is-idle", "is-listening", "is-thinking", "is-speaking");
    transport.classList.add(`is-${uiPhase}`);
  }
  syncTransportButtons(next);
  if (listenBtn && next === "idle") {
    listenBtn.textContent = wantContinuous ? "Start" : "Listen";
  }
  if (window.__voxorylOrb) {
    if (next === "idle") window.__voxorylOrb.setProgress(8);
    if (next === "listening") window.__voxorylOrb.setProgress(42);
    if (next === "thinking" || next === "acting") window.__voxorylOrb.setProgress(68);
    if (next === "speaking") window.__voxorylOrb.setProgress(88);
  }
}

function releaseMicMute() {
  micMuted = false;
}

function hardMuteMic() {
  micMuted = true;
  listening = false;
  try {
    if (recognition) {
      recognition.abort();
    }
  } catch (_) {
    try {
      recognition && recognition.stop();
    } catch (_) {}
  }
  // Stop capture/VAD during TTS/agent turns so ambient listen can re-arm cleanly after
  stopMediaCapture(false);
}

async function resumeListeningAfterTurn(opts) {
  const immediate = Boolean(opts && opts.immediate);
  if (stopRequested) {
    setPhase("idle", "Idle");
    return;
  }
  releaseMicMute();
  if (!immediate) {
    ignoreUntil = Math.max(ignoreUntil, Date.now() + POST_ACTION_COOLDOWN_MS);
  }
  wakeArmed = true;
  hasStartedOnce = true;
  // Always refresh command window after an action so the next utterance is heard
  postWakeUntil = Math.max(postWakeUntil, Date.now() + POST_WAKE_COMMAND_MS);
  if (!immediate) {
    await sleep(POST_ACTION_COOLDOWN_MS);
  }
  if (stopRequested) return;
  // After any turn, stay in full listen for the post-wake window (not silent wake-only)
  wakeOnlyMode = false;
  setPhase("listening", "Listening");
  startListen(true);
  // Fall back to ambient wake after the command window
  setTimeout(() => {
    if (stopRequested || micMuted) return;
    if (phase === "listening" && !inPostWakeWindow() && wantContinuous) {
      wakeOnlyMode = true;
      setPhase("idle", "Say Voxy…");
    }
  }, POST_WAKE_COMMAND_MS + 200);
}

function stopSpeechPlayback() {
  try {
    if (currentAudio) {
      const a = currentAudio;
      currentAudio = null;
      try {
        a.pause();
      } catch (_) {}
      try {
        if (typeof a._voxResolve === "function") a._voxResolve();
      } catch (_) {}
    }
  } catch (_) {}
  try {
    window.speechSynthesis && speechSynthesis.cancel();
  } catch (_) {}
}

let askGen = 0;

/** Orb barge-in: kill TTS / drop in-flight ask / unmute / open mic. */
function interruptAndListen() {
  speakGen += 1;
  askGen += 1;
  stopSpeechPlayback();
  ignoreUntil = 0;
  micMuted = false;
  stopRequested = false;
  wakeArmed = true;
  hasStartedOnce = true;
  wakeOnlyMode = false;
  postWakeUntil = Date.now() + POST_WAKE_COMMAND_MS;
  listening = false;
  localFlushBusy = false;
  try {
    if (recognition) recognition.abort();
  } catch (_) {}
  setPhase("listening", "Listening");
  diagClient("barge_in", { detail: "orb_click" });
  startListen(true);
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function bubbleHtml(role, content) {
  const who = role === "assistant" ? "Voxy" : "You";
  return `<span class="who">${who}</span><span class="bubble__text">${escapeHtml(content)}</span>`;
}

function setConversationMeta(count) {
  if (!conversationMeta) return;
  conversationMeta.textContent = count > 0 ? `${count} message${count === 1 ? "" : "s"}` : "";
}

function setConversationCollapsed(collapsed) {
  if (!conversationEl || !conversationToggle) return;
  conversationEl.classList.toggle("is-collapsed", collapsed);
  conversationToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  try {
    localStorage.setItem("voxoryl.conversationCollapsed", collapsed ? "1" : "0");
  } catch (_) {}
}

function renderChat(messages) {
  if (!chatLog) return;
  const msgs = (messages || []).filter((m) => m && m.content && m.role !== "system");
  if (!msgs.length) {
    chatLog.innerHTML = `<p class="chat-empty">Quiet for now — tap Start or type below.</p>`;
    setConversationMeta(0);
  } else {
    chatLog.innerHTML = msgs
      .map((m) => {
        const role = m.role === "assistant" ? "assistant" : "user";
        return `<div class="bubble ${role}">${bubbleHtml(role, m.content)}</div>`;
      })
      .join("");
    chatLog.scrollTop = chatLog.scrollHeight;
    setConversationMeta(msgs.length);
  }
  // API may still send data.summary — never render it in the Talk panel.
}

async function refreshChat() {
  try {
    const res = await fetch(apiUrl("/api/chat"));
    const data = await res.json();
    if (data.ok) renderChat(data.messages || data.preview || []);
  } catch (_) {}
}

function appendLocalBubble(role, content) {
  if (!chatLog) return null;
  const empty = chatLog.querySelector(".chat-empty");
  if (empty) empty.remove();
  const r = role === "assistant" ? "assistant" : "user";
  const div = document.createElement("div");
  div.className = `bubble ${r}`;
  div.innerHTML = bubbleHtml(r, content);
  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
  const n = chatLog.querySelectorAll(".bubble").length;
  setConversationMeta(n);
  return div;
}

function setBubbleText(div, content) {
  if (!div) return;
  const role = div.classList.contains("assistant") ? "assistant" : "user";
  div.innerHTML = bubbleHtml(role, content);
  if (chatLog) chatLog.scrollTop = chatLog.scrollHeight;
}

function micAudioConstraints() {
  const base = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  if (preferredMicId) return { ...base, deviceId: { exact: preferredMicId } };
  return base;
}

async function applySpeakerSink(audioEl) {
  if (!audioEl || !preferredSpeakerId) return;
  if (typeof audioEl.setSinkId !== "function") return;
  try {
    await audioEl.setSinkId(preferredSpeakerId);
  } catch (_) {}
}

function friendlyDeviceLabel(kind, device, index) {
  const raw = (device.label || "").trim();
  if (raw) return raw;
  const n = index + 1;
  return kind === "audioinput" ? `Microphone ${n}` : `Speaker ${n}`;
}

function fillDeviceSelect(select, devices, kind, preferred) {
  if (!select) return;
  const prev = preferred || select.value || "";
  select.innerHTML = "";
  const def = document.createElement("option");
  def.value = "";
  def.textContent = "System default";
  select.appendChild(def);
  devices
    .filter((d) => d.kind === kind && d.deviceId)
    .forEach((d, i) => {
      const opt = document.createElement("option");
      opt.value = d.deviceId;
      opt.textContent = friendlyDeviceLabel(kind, d, i);
      select.appendChild(opt);
    });
  const ids = new Set([...select.options].map((o) => o.value));
  select.value = ids.has(prev) ? prev : "";
}

async function ensureMicPermission() {
  if (!navigator.mediaDevices?.getUserMedia) return false;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    return true;
  } catch (_) {
    return false;
  }
}

async function refreshAudioDevices({ requestPermission = false } = {}) {
  if (!navigator.mediaDevices?.enumerateDevices) {
    if (deviceHint) {
      deviceHint.hidden = false;
      deviceHint.textContent = "This browser can't list audio devices.";
    }
    return;
  }
  let devices = await navigator.mediaDevices.enumerateDevices();
  const labelsMissing = devices.some((d) => (d.kind === "audioinput" || d.kind === "audiooutput") && !d.label);
  if ((requestPermission || labelsMissing) && labelsMissing) {
    await ensureMicPermission();
    devices = await navigator.mediaDevices.enumerateDevices();
  }
  fillDeviceSelect(micSelect, devices, "audioinput", preferredMicId);
  fillDeviceSelect(speakerSelect, devices, "audiooutput", preferredSpeakerId);
  const named = devices.some((d) => d.label);
  if (deviceHint) {
    deviceHint.hidden = named;
    deviceHint.textContent = named
      ? ""
      : "Allow mic access once to show device names.";
  }
}

function reloadWidgetUI() {
  try {
    sessionStorage.setItem("voxoryl.fastBoot", "1");
  } catch (_) {}
  const url = new URL(window.location.href);
  // Preserve desktop=1 and other params; bust Edge --app document cache.
  url.searchParams.set("_r", String(Date.now()));
  window.location.replace(url.toString());
}

let speakGen = 0;

async function speakText(text) {
  const cleaned = String(text || "").trim();
  if (!cleaned) {
    reply.textContent = "";
    return;
  }
  const myGen = ++speakGen;
  reply.textContent = cleaned;
  lastSpoken = cleaned;
  setPhase("speaking", "Speaking");
  hardMuteMic();
  stopSpeechPlayback();
  ignoreUntil = Date.now() + 60_000; // until we clear after speak / barge-in
  let playedNeural = false;
  let neuralFail = "";
  try {
    const res = await fetch(apiUrl("/api/speak"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: cleaned }),
    });
    if (myGen !== speakGen) return; // orb barge-in while fetching TTS
    if (res.ok) {
      const blob = await res.blob();
      if (blob.size > 200) {
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        currentAudio = audio;
        await applySpeakerSink(audio);
        await new Promise((resolve, reject) => {
          audio.onended = () => {
            URL.revokeObjectURL(url);
            resolve();
          };
          audio.onerror = () => {
            URL.revokeObjectURL(url);
            resolve();
          };
          // stopSpeechPlayback can resolve early on barge-in
          audio._voxResolve = () => {
            try {
              URL.revokeObjectURL(url);
            } catch (_) {}
            resolve();
          };
          audio.play().catch(() => resolve());
        });
        if (myGen !== speakGen) return;
        playedNeural = true;
        const voiceName = res.headers.get("X-Voxoryl-Voice") || "Edge neural";
        if (voicePill) voicePill.title = voiceName;
      } else {
        neuralFail = "Neural voice returned empty audio.";
      }
    } else {
      try {
        const err = await res.json();
        neuralFail = String(err.detail || err.error || "Neural voice unavailable.");
      } catch (_) {
        neuralFail = "Neural voice unavailable.";
      }
    }
  } catch (_) {
    neuralFail = "Couldn't reach neural voice.";
  }
  if (myGen !== speakGen) return;
  if (!playedNeural && window.speechSynthesis) {
    state.textContent = "Windows voice — neural unavailable";
    if (voicePill) voicePill.title = neuralFail || "Windows system voice";
    const warnKey = "voxoryl.neuralWarned";
    let spoken = cleaned;
    try {
      if (!sessionStorage.getItem(warnKey)) {
        sessionStorage.setItem(warnKey, "1");
        spoken = `Neural voice didn't connect, so this is the plain Windows voice. ${cleaned}`;
      }
    } catch (_) {}
    await browserSpeak(spoken);
  }
  if (myGen !== speakGen) return;
  ignoreUntil = Date.now() + POST_SPEAK_COOLDOWN_MS;
  await sleep(POST_SPEAK_COOLDOWN_MS);
  if (myGen !== speakGen) return;
  micMuted = false;
}

function browserSpeak(text) {
  const utter = new SpeechSynthesisUtterance(text);
  const voices = speechSynthesis.getVoices();
  const lang = (langSelect && langSelect.value) || "en";
  const natural = (v) => /neural|natural|online/i.test(v.name || "");
  const preferred =
    (lang === "hi" &&
      (voices.find((v) => /hi-IN/i.test(v.lang) && natural(v)) ||
        voices.find((v) => /hi-IN/i.test(v.lang) && /male|madhur|hemant/i.test(v.name)) ||
        voices.find((v) => /hi/i.test(v.lang)))) ||
    voices.find((v) => /en-US/i.test(v.lang) && natural(v) && /Andrew|Brian|Guy|Christopher/i.test(v.name)) ||
    voices.find((v) => natural(v) && /en/i.test(v.lang || "")) ||
    voices.find((v) => /en-IN/i.test(v.lang) && /Prabhat|Ravi/i.test(v.name)) ||
    voices.find((v) => /en-GB/i.test(v.lang) && /Ryan|George|Thomas/i.test(v.name)) ||
    voices.find((v) => (LANG_TO_SR[lang] || "en-US").slice(0, 2) === (v.lang || "").slice(0, 2));
  if (preferred) utter.voice = preferred;
  utter.lang = lang === "hi" ? "hi-IN" : preferred?.lang || "en-US";
  utter.rate = 0.92;
  utter.pitch = 0.95;
  return new Promise((resolve) => {
    utter.onend = resolve;
    utter.onerror = resolve;
    speechSynthesis.speak(utter);
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function clearSilenceTimer() {
  if (silenceTimer) {
    clearTimeout(silenceTimer);
    silenceTimer = null;
  }
}

function isFastActionUtterance(text) {
  const t = String(text || "").toLowerCase();
  if (!t) return false;
  // Short PC verbs — commit sooner so Voxy acts instead of waiting.
  return /\b(open|launch|start|khol|mute|unmute|volume|louder|quieter|brightness|dim|brighter|stop|cancel|pause|youtube|browser|chrome|notepad|calculator|spotify)\b/.test(
    t
  );
}

function scheduleCommit() {
  clearSilenceTimer();
  const preview =
    (typeof VoxorylListen !== "undefined" && VoxorylListen.textOf
      ? VoxorylListen.textOf(listenTurn)
      : "") || "";
  const ms = isFastActionUtterance(preview) ? SILENCE_FAST_MS : SILENCE_COMMIT_MS;
  silenceTimer = setTimeout(() => commitUtterance(), ms);
}

async function commitUtterance() {
  clearSilenceTimer();
  if (micMuted || stopRequested) return;
  if (Date.now() < ignoreUntil) return;
  if (phase === "speaking" || phase === "thinking" || phase === "acting") return;

  let text = repairWakeTranscript(VoxorylListen.takeUtterance(listenTurn));
  if (!text) return;
  setLiveTranscript(text);
  if (isEcho(text)) {
    heard.textContent = "(ignored speaker echo)";
    return;
  }

  // Wake-only: enter Listening, don't call the agent / don't greet
  if (isWakeOnly(text)) {
    onWakeDetected();
    heard.textContent = text;
    if (conversationMeta) conversationMeta.textContent = "Wake: Voxy — Listening";
    setPhase("listening", "Listening");
    if (!listening) startListen(true);
    return;
  }

  // Wake + command, or command inside the post-wake window
  if (hasWakePhrase(text) || inPostWakeWindow()) {
    onWakeDetected();
  }

  // Fire realtime L0-R early (stop/mute/volume) — zero LLM, no wait on ask.
  try {
    const rt = await fetch(apiUrl("/api/realtime/final"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, confidence: 1 }),
    }).then((r) => r.json());
    if (rt && rt.ok && (rt.mode === "l0r" || rt.handled)) {
      const cmd = String(rt.cmd || rt.l0r || "").toUpperCase();
      // Wake-only / listen → stay in mic; action cmds → done, ready for next.
      if (cmd === "WAKE" || cmd === "LISTEN") {
        setPhase("listening", "Listening");
        return;
      }
      if (
        [
          "STOP",
          "CANCEL",
          "QUIET",
          "SLEEP",
          "VOL_MUTE",
          "VOL_UP",
          "VOL_DOWN",
          "BRIGHT_UP",
          "BRIGHT_DOWN",
          "PAUSE",
          "RESUME",
          "MEDIA_PAUSE",
          "MEDIA_PLAY",
        ].includes(cmd)
      ) {
        // Media already ran via L0-R — do NOT askVoxoryl again (double toggle + Chrome flicker)
        postWakeUntil = Date.now() + POST_WAKE_COMMAND_MS;
        setPhase("idle", cmd === "STOP" || cmd === "CANCEL" ? "Stopped" : "Done");
        if (wantContinuous && !stopRequested) {
          await resumeListeningAfterTurn({ immediate: true });
        }
        return;
      }
    }
  } catch (_) {
    /* fall through to full ask */
  }

  // Skip slow accurate ASR for obvious PC actions — browser transcript is enough.
  const skipAccurate = isFastActionUtterance(text);
  if (useAccurateAsr && !skipAccurate && (mediaChunks.length || mediaPreRoll.length)) {
    setPhase("thinking", "Transcribing…");
    hardMuteMic();
    try {
      const all = [...mediaPreRoll, ...mediaChunks];
      mediaChunks = [];
      mediaPreRoll = [];
      const blob = new Blob(all, { type: "audio/webm" });
      const fd = new FormData();
      fd.append("file", blob, "utterance.webm");
      const lang = (langSelect && langSelect.value) || "en";
      const res = await fetch(apiUrl(`/api/transcribe?language=${encodeURIComponent(lang)}`), {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (data.ok && data.text) {
        // Prefer accurate ASR but never drop a longer browser transcript that kept lead-in words
        const acc = String(data.text).trim();
        if (acc && (acc.length >= text.length * 0.7 || !text)) text = acc;
      }
    } catch (_) {
      /* keep browser transcript */
    }
  } else {
    mediaChunks = [];
    mediaPreRoll = [];
  }

  // Debug: show raw heard text (full agent input — no wake/filler strip client-side)
  if (conversationMeta) {
    conversationMeta.textContent = `Heard: ${text.slice(0, 80)}${text.length > 80 ? "…" : ""}`;
  }

  await askVoxoryl(text);
}

async function askVoxoryl(message) {
  if (!message.trim()) return;
  if (isEcho(message)) {
    heard.textContent = "(ignored echo)";
    return;
  }
  const myAsk = ++askGen;
  const resumeAfter = wantContinuous && !stopRequested && !councilMode;
  hardMuteMic();
  clearSilenceTimer();
  VoxorylListen.resetTurn(listenTurn);

  heard.textContent = message;
  appendLocalBubble("user", message);
  const acting = looksLikeActionCommand(message);
  setPhase(acting ? "acting" : "thinking", acting ? "Working…" : councilMode ? "Thinking (council)" : "Thinking");
  try {
    let data;
    // Prefer SSE streaming for snappy cloud / greeting replies
    if (!councilMode) {
      data = await askVoxorylStream(message);
    }
    if (myAsk !== askGen) return; // orb barge-in mid-turn
    if (!data) {
      let res;
      try {
        res = await fetch(apiUrl("/api/ask"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message,
            execute: true,
            force_council: councilMode,
          }),
        });
      } catch (netErr) {
        await resolveApiBase();
        res = await fetch(apiUrl("/api/ask"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message,
            execute: true,
            force_council: councilMode,
          }),
        });
      }
      if (myAsk !== askGen) return;
      data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Request failed");
    }
    if (myAsk !== askGen) return;
    const line = (data.speak ?? data.council?.synthesis?.decision ?? "").trim();
    const silentAction = Boolean(data.action_only) || (!line && data.ok !== false && data.mode === "pipeline");
    if (!silentAction) {
      const spoken = line || "Done.";
      if (!data._bubbleShown) appendLocalBubble("assistant", spoken);
      state.textContent = "Speaking";
      await speakText(spoken);
    } else {
      // Pure action success — leave Working immediately, no spoken essay
      setPhase("idle", "Idle");
    }
    if (myAsk !== askGen) return;
    refreshChat();
    if ((resumeAfter || (silentAction && wantContinuous)) && !stopRequested) {
      await resumeListeningAfterTurn(silentAction ? { immediate: true } : undefined);
    } else {
      releaseMicMute();
      setPhase("idle", silentAction ? "Done" : "Idle");
    }
  } catch (err) {
    if (myAsk !== askGen) return;
    setPhase("idle", "Error");
    const msg = String(err && err.message ? err.message : err);
    const friendly =
      /failed to fetch|networkerror|load failed/i.test(msg)
        ? "Can't reach the Voxy server. Start it with scripts\\start-windows.ps1 (use port 3848 if 3847 is busy)."
        : msg;
    appendLocalBubble("assistant", `I hit a snag: ${friendly}`);
    await speakText(`I hit a snag: ${friendly}`);
    refreshChat();
    if (resumeAfter && !stopRequested) await resumeListeningAfterTurn();
    else releaseMicMute();
  }
}

async function askVoxorylStream(message) {
  const res = await fetch(apiUrl("/api/ask/stream"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ message, execute: true, force_council: false }),
  });
  if (!res.ok || !res.body) return null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let streamed = "";
  let finalPayload = null;
  let bubble = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() || "";
    for (const block of chunks) {
      const line = block.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      let evt;
      try {
        evt = JSON.parse(line.slice(5).trim());
      } catch (_) {
        continue;
      }
      if (evt.type === "token" && evt.text) {
        streamed += evt.text;
        if (!bubble) {
          bubble = appendLocalBubble("assistant", streamed);
        } else {
          setBubbleText(bubble, streamed);
        }
        if (conversationMeta) conversationMeta.textContent = "Streaming…";
      } else if (evt.type === "done") {
        finalPayload = evt;
      } else if (evt.type === "error") {
        throw new Error(evt.speak || "Stream failed");
      }
    }
  }
  if (finalPayload && bubble && finalPayload.speak) {
    setBubbleText(bubble, finalPayload.speak);
    finalPayload._bubbleShown = true;
  } else if (finalPayload && streamed && !finalPayload.speak) {
    // Keep streamed text only when it isn't an action-only empty speak
    if (!(finalPayload.action_only && finalPayload.ok !== false)) {
      finalPayload.speak = streamed;
      if (bubble) finalPayload._bubbleShown = true;
    }
  }
  return finalPayload;
}

function pickRecorderMime() {
  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  for (const t of types) {
    try {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(t)) return t;
    } catch (_) {}
  }
  return "";
}

function bindRecorderHandlers(rec) {
  rec.ondataavailable = (e) => {
    if (!e.data || !e.data.size) return;
    if (localListenMode) {
      mediaChunks.push(e.data);
      return;
    }
    if (!VoxorylListen.textOf(listenTurn)) {
      mediaPreRoll.push(e.data);
      while (mediaPreRoll.length > MEDIA_PREROLL_MAX_CHUNKS) mediaPreRoll.shift();
    } else {
      mediaChunks.push(e.data);
    }
  };
  rec.onerror = () => {
    if (wantContinuous && !stopRequested && (phase === "listening" || phase === "idle")) {
      scheduleListenRecover("recorder error");
    }
  };
}

function startRecorderOnStream() {
  if (!mediaStream) return;
  mediaChunks = [];
  const mime = pickRecorderMime();
  mediaRecorder = mime ? new MediaRecorder(mediaStream, { mimeType: mime }) : new MediaRecorder(mediaStream);
  bindRecorderHandlers(mediaRecorder);
  // Local ASR: NO timeslice — one complete webm on stop (timeslices were decode-failing constantly)
  if (localListenMode) mediaRecorder.start();
  else mediaRecorder.start(250);
}

async function startMediaCapture() {
  stopMediaCapture(false);
  if (!navigator.mediaDevices?.getUserMedia) return;
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: micAudioConstraints(),
    });
    startRecorderOnStream();
  } catch (_) {
    if (preferredMicId) {
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        startRecorderOnStream();
        return;
      } catch (_) {}
    }
    mediaStream = null;
    mediaRecorder = null;
  }
}

/** Stop MediaRecorder to finalize a valid container, then restart for the next utterance. */
function finalizeLocalRecording() {
  return new Promise((resolve) => {
    const rec = mediaRecorder;
    if (!rec || rec.state === "inactive") {
      const blob = new Blob(mediaChunks, { type: pickRecorderMime() || "audio/webm" });
      mediaChunks = [];
      resolve(blob);
      return;
    }
    const chunks = [];
    const prevHandler = rec.ondataavailable;
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) chunks.push(e.data);
    };
    const finish = () => {
      try {
        rec.ondataavailable = prevHandler;
      } catch (_) {}
      const blob = new Blob([...mediaChunks, ...chunks], {
        type: rec.mimeType || pickRecorderMime() || "audio/webm",
      });
      mediaChunks = [];
      // Restart immediately so we don't miss the next wake
      try {
        if (mediaStream && localListenMode && !stopRequested && !micMuted) {
          startRecorderOnStream();
        }
      } catch (_) {}
      resolve(blob);
    };
    rec.addEventListener("stop", finish, { once: true });
    try {
      rec.requestData();
    } catch (_) {}
    try {
      rec.stop();
    } catch (_) {
      finish();
    }
  });
}

function stopMediaCapture(clearChunks = true) {
  try {
    if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
  } catch (_) {}
  mediaRecorder = null;
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  if (clearChunks) {
    mediaChunks = [];
    mediaPreRoll = [];
  }
  stopLocalVad();
}

let localVadCtx = null;
let localVadAnalyser = null;
let localVadRaf = 0;
let localSpeechActive = false;
let localSpeechStartedAt = 0;
let localLastLoudAt = 0;
let localFlushBusy = false;

function stopLocalVad() {
  if (localListenTimer) {
    clearInterval(localListenTimer);
    localListenTimer = null;
  }
  if (localVadRaf) {
    cancelAnimationFrame(localVadRaf);
    localVadRaf = 0;
  }
  try {
    if (localVadCtx) localVadCtx.close();
  } catch (_) {}
  localVadCtx = null;
  localVadAnalyser = null;
  localSpeechActive = false;
  localSpeechStartedAt = 0;
  localLastLoudAt = 0;
}

function localRms() {
  if (!localVadAnalyser) return 0;
  const buf = new Uint8Array(localVadAnalyser.fftSize);
  localVadAnalyser.getByteTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / buf.length);
}

function startLocalVad() {
  stopLocalVad();
  if (!mediaStream) return;
  try {
    localVadCtx = new (window.AudioContext || window.webkitAudioContext)();
    const src = localVadCtx.createMediaStreamSource(mediaStream);
    localVadAnalyser = localVadCtx.createAnalyser();
    localVadAnalyser.fftSize = 2048;
    src.connect(localVadAnalyser);
    if (localVadCtx.state === "suspended") localVadCtx.resume().catch(() => {});
  } catch (_) {
    localVadAnalyser = null;
  }
  // Higher than before — ambient noise was triggering endless failed flushes
  const SPEECH_RMS = 0.022;
  const tick = () => {
    localVadRaf = 0;
    if (stopRequested || micMuted || !listening || !localListenMode) return;
    if (localFlushBusy || phase === "thinking" || phase === "acting" || phase === "speaking") {
      localVadRaf = requestAnimationFrame(tick);
      return;
    }
    const rms = localRms();
    const loud = rms > SPEECH_RMS;
    const now = Date.now();
    if (loud) {
      localLastLoudAt = now;
      if (!localSpeechActive) {
        localSpeechActive = true;
        localSpeechStartedAt = now;
        setLiveTranscript("…");
      }
    } else if (localSpeechActive && now - localLastLoudAt >= 700) {
      const spokeMs = now - localSpeechStartedAt;
      localSpeechActive = false;
      if (spokeMs >= 450) flushLocalUtterance("vad");
    }
    if (localSpeechActive && now - localSpeechStartedAt > 6000) {
      localSpeechActive = false;
      flushLocalUtterance("max_len");
    }
    localVadRaf = requestAnimationFrame(tick);
  };
  localVadRaf = requestAnimationFrame(tick);
}

/** Reject gibberish ASR so post-wake junk doesn't burn 80s on the LLM. */
function looksLikeUserIntent(text) {
  const t = repairWakeTranscript(String(text || "")).trim();
  if (!t || t.length < 2) return false;
  if (hasWakePhrase(t) || isWakeOnly(t)) return true;
  const low = t.toLowerCase();
  if (
    /\b(open|launch|close|play|pause|stop|resume|click|type|scroll|search|go|goto|mute|volume|bright|maximize|minimize|switch|tab|youtube|chrome|gmail|spotify|notepad|whatsapp|next|previous|fullscreen|skip|refresh|reload|back|forward|copy|paste|undo|yes|yeah|yep|ok|okay|sure|no|cancel|wait|hold|listen|sleep|wake|hey|voxy|voxoryl|kholo?|band|chalu)\b/i.test(
      low
    )
  ) {
    return true;
  }
  // Short post-wake replies like "this one" / "the second"
  if (inPostWakeWindow() && /\b(this|that|first|second|third|it|again|here|there|one|two|three)\b/i.test(low)) {
    return true;
  }
  return false;
}

async function flushLocalUtterance(reason) {
  if (localFlushBusy || stopRequested || micMuted) return;
  localFlushBusy = true;
  mediaPreRoll = [];
  try {
    const blob = await finalizeLocalRecording();
    if (!blob || blob.size < 1800) {
      diagClient("client_heard", {
        detail: "(too_short)",
        source: "local_asr",
        reason: reason || "",
        bytes: blob ? blob.size : 0,
      });
      return;
    }
    setLiveTranscript("Hearing…");
    const fd = new FormData();
    const ext = (blob.type || "").includes("mp4") ? "m4a" : "webm";
    fd.append("file", blob, `listen.${ext}`);
    const lang = (langSelect && langSelect.value) || "en";
    const res = await fetch(apiUrl(`/api/transcribe?language=${encodeURIComponent(lang)}`), {
      method: "POST",
      body: fd,
    });
    const data = await res.json();
    const rawText = String((data && data.text) || "").trim();
    if (!rawText) {
      diagClient("client_heard", {
        detail: "(empty)",
        source: "local_asr",
        reason: reason || "",
        error: data && data.error,
      });
      setLiveTranscript("");
      return;
    }
    const text = repairWakeTranscript(rawText);
    diagClient("client_heard", {
      detail: text.slice(0, 160),
      source: "local_asr",
      reason: reason || "",
      backend: data.backend || "",
      raw: rawText !== text ? rawText.slice(0, 120) : "",
    });
    setLiveTranscript(text);
    if (isEcho(text)) return;
    const wakeHit = hasWakePhrase(text);
    if (wakeHit) {
      diagClient("wake_hit", { detail: text.slice(0, 120), source: "local_asr" });
      onWakeDetected();
    }
    // Ambient: need "voxy …" OR a short post-wake command window
    if (wakeOnlyMode && !wakeHit && !inPostWakeWindow()) return;
    // Junk ASR ("Photo reague") must not steal the mic for an 80s LLM turn
    if (!looksLikeUserIntent(text)) {
      diagClient("client_heard_ignored", { detail: text.slice(0, 120), reason: "not_intent" });
      setLiveTranscript("");
      return;
    }
    if (wakeHit || inPostWakeWindow()) postWakeUntil = Date.now() + POST_WAKE_COMMAND_MS;
    VoxorylListen.resetTurn(listenTurn);
    VoxorylListen.noteResult(listenTurn, text, "");
    if (voiceHintBtn) {
      voiceHintBtn.textContent = text.length > 72 ? `${text.slice(0, 72)}…` : text;
    }
    if (heard) heard.textContent = text;
    await commitUtterance();
  } catch (e) {
    diagClient("mic_error", { detail: "local_asr_fail", error: String(e && e.message || e) });
  } finally {
    localFlushBusy = false;
  }
}

async function startLocalListen(fromResume = false) {
  if (listening || micMuted) return;
  if (Date.now() < ignoreUntil) {
    setTimeout(() => {
      if (!stopRequested && !micMuted) startLocalListen(fromResume);
    }, Math.max(0, ignoreUntil - Date.now()) + 40);
    return;
  }
  stopRequested = false;
  localListenMode = true;
  listening = true;
  hasStartedOnce = true;
  wakeArmed = true;
  if (wakeOnlyMode) {
    if (phase !== "idle" || (statusPillLabel && !/say voxy/i.test(statusPillLabel.textContent || ""))) {
      setPhase("idle", "Say Voxy…");
    }
  } else if (phase !== "listening") {
    setPhase("listening", "Listening");
  }
  await startMediaCapture();
  if (!mediaStream || !mediaRecorder) {
    listening = false;
    setPhase("idle", "Mic permission needed");
    diagClient("mic_error", { detail: "local_asr_no_stream" });
    return;
  }
  startLocalVad();
  diagClient("mic_start", { wakeOnlyMode, mode: "local_asr", fromResume: !!fromResume });
}

function preferLocalListen() {
  // Local Parakeet/Whisper is the primary mic — Web Speech network errors are useless in WebView2
  return localListenMode || asrAvailable;
}

function scheduleListenRecover(reason) {
  if (listenRecoverTimer) return;
  listenRecoverTimer = setTimeout(() => {
    listenRecoverTimer = null;
    if (stopRequested || micMuted) return;
    if (wantContinuous && (phase === "listening" || phase === "idle")) {
      listening = false;
      if (preferLocalListen() || /network/i.test(String(reason || ""))) {
        localListenMode = true;
        startLocalListen(true);
        return;
      }
      startListen(true, true);
    } else if (phase === "listening") {
      setPhase("idle", reason ? `Mic: ${reason}` : "Mic stopped");
    }
  }, 400);
}

function startListen(fromResume = false, keepUtterance = false) {
  if (preferLocalListen() || (!SpeechRecognition && asrAvailable)) {
    startLocalListen(fromResume);
    return;
  }
  if (!SpeechRecognition) {
    if (asrAvailable) {
      localListenMode = true;
      startLocalListen(fromResume);
      return;
    }
    setPhase("idle", "Speech unsupported — type below");
    return;
  }
  if (micMuted) {
    // Never show Listening while muted — retry after mute clears
    setTimeout(() => {
      if (!stopRequested && !micMuted) startListen(fromResume, keepUtterance);
    }, 120);
    return;
  }
  if (Date.now() < ignoreUntil) {
    const wait = Math.max(0, ignoreUntil - Date.now());
    setTimeout(() => {
      if (!stopRequested && !micMuted) startListen(fromResume, keepUtterance);
    }, wait + 50);
    return;
  }
  if (listening) return;
  stopRequested = false;
  stopSpeechPlayback();
  // Recognizer restart (WebView2 fires onend mid-command) must not drop the utterance.
  const kept = VoxorylListen.prepareRestart(listenTurn, keepUtterance);
  if (!keepUtterance) clearSilenceTimer();
  else if (kept) scheduleCommit();

  if (!recognition) {
    recognition = new SpeechRecognition();
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.maxAlternatives = 3;
    recognition.onresult = (event) => {
      if (micMuted || phase === "speaking" || phase === "thinking" || phase === "acting") return;
      if (Date.now() < ignoreUntil) return;

      let interim = "";
      let finals = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const alt = event.results[i][0];
        const t = alt.transcript;
        if (event.results[i].isFinal) finals += t;
        else interim += t;
      }
      // Keep unstable partials visible — don't trim leading words from display/agent buffer
      const display = VoxorylListen.preview(listenTurn, finals, interim);
      heard.textContent = display;
      if (display && display.trim()) {
        diagClient("heard", { detail: display.slice(0, 120) });
      }

      // Partial/final wake → Listening (unmute + capture following command)
      const wakeHit =
        hasWakePhrase(display) || hasWakePhrase(finals) || hasWakePhrase(interim);
      if (wakeHit) {
        diagClient("wake_hit", { detail: display.slice(0, 120) });
        onWakeDetected();
      }

      // Ambient wake-only mode: ignore non-wake speech until Hey Voxy
      if (wakeOnlyMode && !wakeHit && !hasWakePhrase(display)) {
        return;
      }

      if (finals.trim()) {
        const chunk = finals.trim();
        if (isEcho(chunk) || isEcho(VoxorylListen.preview(listenTurn, chunk, ""))) {
          heard.textContent = "(ignored speaker echo)";
          return;
        }
      }
      // Finals AND interims — WebView2 often never sets isFinal while the mic stays open
      VoxorylListen.noteResult(listenTurn, finals, interim);
      const heardNow = VoxorylListen.textOf(listenTurn);
      if (heardNow) setLiveTranscript(heardNow);
      if (voiceHintBtn && phase === "listening") {
        if (heardNow) voiceHintBtn.textContent = heardNow.length > 72 ? `${heardNow.slice(0, 72)}…` : heardNow;
      }
      if ((finals && finals.trim()) || (interim && interim.trim())) {
        scheduleCommit();
      }
    };
    recognition.onerror = (ev) => {
      const err = (ev && ev.error) || "";
      if (micMuted || stopRequested) return;
      if (err === "aborted") return;
      diagClient("mic_error", { detail: err || "unknown", error: err });
      if (err === "no-speech") {
        // Wake arm uses phase idle + label — still restart continuous recognizer
        if (wantContinuous && (phase === "listening" || wakeOnlyMode)) {
          try {
            recognition.start();
          } catch (_) {}
        }
        return;
      }
      if (err === "not-allowed") {
        listening = false;
        setPhase("idle", "Mic permission blocked");
        return;
      }
      if (err === "network") {
        networkMicFails += 1;
        listening = false;
        try {
          recognition && recognition.abort();
        } catch (_) {}
        // Browser Web Speech is dead in WebView2 offline / blocked — go local ASR
        if (asrAvailable || networkMicFails >= 1) {
          localListenMode = true;
          setPhase("idle", "Say Voxy…");
          startLocalListen(true);
          return;
        }
      }
      listening = false;
      if (wantContinuous) {
        scheduleListenRecover(err || "recognition error");
      } else {
        setPhase("idle", "Couldn't catch that — try again");
      }
    };
    recognition.onend = () => {
      if (stopRequested || micMuted) {
        listening = false;
        return;
      }
      if (wantContinuous && phase === "listening") {
        try {
          listening = true;
          recognition.start();
        } catch (_) {
          listening = false;
          scheduleListenRecover("recognition ended");
        }
      } else if (wakeArmed && !wakeOnlyMode && phase === "listening") {
        // Dropped out of full listen — fall back to ambient wake
        listening = false;
        setTimeout(() => armWakeListen(), 350);
      } else if (wakeOnlyMode && (wakeArmed || hasStartedOnce)) {
        try {
          listening = true;
          recognition.start();
        } catch (_) {
          listening = false;
          scheduleListenRecover("wake arm ended");
        }
      } else {
        listening = false;
        if (phase === "listening") setPhase("idle", "Idle");
        if (wakeArmed || hasStartedOnce) setTimeout(() => armWakeListen(), 400);
      }
    };
  }

  const lang = (langSelect && langSelect.value) || "en";
  recognition.lang = LANG_TO_SR[lang] || "en-IN"; // en-IN often better for Indian English accents
  if (lang === "en") recognition.lang = "en-IN";
  listening = true;
  hasStartedOnce = true;
  wakeArmed = true;
  // Only update chrome when needed — repeated setPhase on restart was flickering the caption.
  if (wakeOnlyMode) {
    if (phase !== "idle" || (statusPillLabel && !/say voxy/i.test(statusPillLabel.textContent || ""))) {
      setPhase("idle", "Say Voxy…");
    }
  } else if (phase !== "listening") {
    setPhase("listening", "Listening");
  }
  if (useAccurateAsr) startMediaCapture();
  try {
    recognition.start();
    diagClient("mic_start", { wakeOnlyMode, lang: recognition.lang });
  } catch (_) {
    // already started
    listening = true;
    if (!wakeOnlyMode && phase !== "listening") setPhase("listening", "Listening");
  }
}

function armWakeListen() {
  /** Ambient listen for wake phrase when Idle but mic permission / prior Start exists. */
  if (stopRequested || micMuted) return;
  if (!SpeechRecognition && !asrAvailable && !localListenMode) return;
  if (listening || phase === "listening" || phase === "speaking" || phase === "thinking" || phase === "acting") {
    return;
  }
  if (!(wakeArmed || hasStartedOnce || wantContinuous)) return;
  wakeOnlyMode = true;
  stopRequested = false;
  startListen(true);
}

function stopListen() {
  stopRequested = true;
  wantContinuous = continuousTalk ? continuousTalk.checked : false;
  listening = false;
  micMuted = false;
  wakeOnlyMode = false;
  // Hard Stop disarms wake; user must Start again (or continuous will re-arm after resume)
  wakeArmed = false;
  clearSilenceTimer();
  if (listenRecoverTimer) {
    clearTimeout(listenRecoverTimer);
    listenRecoverTimer = null;
  }
  VoxorylListen.resetTurn(listenTurn);
  try {
    recognition && recognition.abort();
  } catch (_) {
    try {
      recognition && recognition.stop();
    } catch (_) {}
  }
  stopMediaCapture(true);
  stopSpeechPlayback();
  setPhase("idle", "Idle");
}

function setCouncilMode(on) {
  councilMode = !!on;
  if (modeTalk) modeTalk.classList.toggle("active", !councilMode);
  if (modeCouncil) modeCouncil.classList.toggle("active", councilMode);
  if (settingsModeTalk) settingsModeTalk.classList.toggle("active", !councilMode);
  if (settingsModeCouncil) settingsModeCouncil.classList.toggle("active", councilMode);
  if (modeHint) {
    modeHint.textContent = councilMode
      ? "Council weighs harder calls before answering."
      : "Say Voxy… then your command, or tap the mic.";
  }
  if (phase === "idle") {
    setPhase("idle", "Idle");
  }
}

function toggleTypeEntry(forceOpen) {
  if (!typeForm || !keyboardBtn) return;
  const open = forceOpen != null ? !!forceOpen : typeForm.hidden;
  typeForm.hidden = !open;
  keyboardBtn.setAttribute("aria-expanded", open ? "true" : "false");
  if (open && typed) {
    typed.focus();
  }
}

function toggleListenFromChrome() {
  // While talking / thinking / acting — orb click = barge-in, NOT full disarm
  if (phase === "speaking" || phase === "thinking" || phase === "acting") {
    interruptAndListen();
    return;
  }
  if (listening || phase === "listening") {
    stopListen();
    // Continuous mode: re-arm ambient wake so a stop click isn't a brick
    if (wantContinuous) {
      wakeArmed = true;
      stopRequested = false;
      hasStartedOnce = true;
      setTimeout(() => {
        if (!stopRequested && !micMuted) armWakeListen();
      }, 280);
    }
    return;
  }
  stopRequested = false;
  wakeOnlyMode = false;
  if (continuousTalk) wantContinuous = continuousTalk.checked;
  startListen();
}

function closeMenu() {
  if (!overflowMenu || !menuBtn) return;
  overflowMenu.hidden = true;
  menuBtn.setAttribute("aria-expanded", "false");
}

function openMenu() {
  if (!overflowMenu || !menuBtn) return;
  overflowMenu.hidden = false;
  menuBtn.setAttribute("aria-expanded", "true");
}

function openSettings() {
  closeMenu();
  if (settingsSheet) settingsSheet.hidden = false;
  refreshAudioDevices({ requestPermission: false });
  refreshInference();
  if (typeof refreshReelsList === "function") refreshReelsList();
  loadConfigEnvFields();
}

function closeSettings() {
  if (settingsSheet) settingsSheet.hidden = true;
}

function setBootPhase(label, pct) {
  if (bootPhase) bootPhase.textContent = label;
  if (bootFill) bootFill.style.width = `${Math.max(4, Math.min(100, pct))}%`;
}

function showBootError(message) {
  if (bootError) bootError.hidden = false;
  if (bootErrorText) bootErrorText.textContent = message;
  if (bootOverlay) bootOverlay.setAttribute("aria-busy", "false");
  setBootPhase("Couldn't finish startup", 100);
}

function hideBootError() {
  if (bootError) bootError.hidden = true;
}

function finishBoot() {
  document.body.classList.remove("is-booting");
  document.body.classList.add("is-ready");
  if (bootOverlay) {
    bootOverlay.classList.remove("is-booting");
    bootOverlay.classList.add("is-done");
    bootOverlay.setAttribute("aria-busy", "false");
  }
  const shell = document.getElementById("appShell");
  if (shell) shell.removeAttribute("aria-hidden");
  setPhase("idle", "Idle");
  // Prefer ambient wake after boot when continuous is on (mic permission may prompt on first hear)
  if (wantContinuous && (SpeechRecognition || asrAvailable || localListenMode)) {
    wakeArmed = true;
    setTimeout(() => armWakeListen(), 600);
  }
  // Keep mic alive when orb goes to background / loses focus
  if (!window.__voxVisibilityHooked) {
    window.__voxVisibilityHooked = true;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      try {
        if (localVadCtx && localVadCtx.state === "suspended") localVadCtx.resume();
      } catch (_) {}
      if (stopRequested || micMuted) return;
      if (wantContinuous && hasStartedOnce && !listening && (phase === "idle" || phase === "listening")) {
        armWakeListen();
      }
    });
    window.addEventListener("focus", () => {
      try {
        if (localVadCtx && localVadCtx.state === "suspended") localVadCtx.resume();
      } catch (_) {}
    });
  }
}

async function probeAsr() {
  try {
    const s = await fetch(apiUrl("/api/transcribe/status")).then((r) => r.json());
    asrAvailable = !!s.ok;
    if (accurateMic) {
      accurateMic.disabled = !asrAvailable;
      accurateMic.title = asrAvailable
        ? `Accurate mic: ${s.backend || s.engine || "asr"} (${s.model || "default"})${s.cloud ? " · cloud" : ""}`
        : s.hint || "Set GROQ_API_KEY for fast Whisper, or install onnx-asr / faster-whisper";
      if (asrAvailable) {
        accurateMic.checked = true;
        useAccurateAsr = true;
        // Server ASR (Groq/Parakeet) over flaky Web Speech in WebView2
        localListenMode = true;
      }
    }
  } catch (_) {
    if (accurateMic) accurateMic.disabled = true;
  }
}

async function runBoot() {
  if (bootRunning) return;
  bootRunning = true;
  hideBootError();
  if (bootOverlay) {
    bootOverlay.classList.add("is-booting");
    bootOverlay.classList.remove("is-done");
    bootOverlay.setAttribute("aria-busy", "true");
  }
  document.body.classList.add("is-booting");
  document.body.classList.remove("is-ready");

  let fastBoot = false;
  try {
    fastBoot = sessionStorage.getItem("voxoryl.fastBoot") === "1";
    if (fastBoot) sessionStorage.removeItem("voxoryl.fastBoot");
  } catch (_) {}

  const deadline = Date.now() + (fastBoot ? 12_000 : BOOT_TIMEOUT_MS);
  let lastStatus = null;
  let sawApi = false;

  try {
    setBootPhase(fastBoot ? "Refreshing UI…" : "Starting core…", fastBoot ? 35 : 10);

    while (Date.now() < deadline) {
      const resolved = await resolveApiBase();
      lastStatus = resolved.status;

      if (!lastStatus || !lastStatus.ok) {
        setBootPhase(fastBoot ? "Reconnecting…" : "Starting core…", 18);
        await sleep(fastBoot ? 200 : 450);
        continue;
      }

      sawApi = true;
      DESKTOP_SESSION =
        !!lastStatus.desktop_session || new URLSearchParams(location.search).has("desktop");

      if (lastStatus.inference || lastStatus.inference_mode) {
        applyInferenceUI({
          mode: lastStatus.inference_mode || lastStatus.inference?.mode,
          cloud_ready: lastStatus.cloud_ready ?? lastStatus.inference?.cloud_ready,
          cloud_configured: lastStatus.cloud_configured ?? lastStatus.inference?.cloud_ready,
          cloud_hint: lastStatus.inference_hint || lastStatus.inference?.cloud_hint,
          hint: lastStatus.inference_hint,
        });
      }

      // After a UI refresh, skip waiting on Ollama / model pull — API is enough.
      if (fastBoot) {
        setBootPhase("Ready", 100);
        await refreshChat();
        await probeAsr();
        finishBoot();
        bootRunning = false;
        return;
      }

      const cloudReady =
        !!(lastStatus.cloud_ready || lastStatus.inference?.cloud_ready) &&
        String(lastStatus.inference_mode || lastStatus.inference?.mode || "") === "cloud";

      // Cloud brain does not need Ollama online to finish boot.
      if (!lastStatus.ollama && !cloudReady) {
        setBootPhase("Waking Ollama…", 42);
        await sleep(500);
        continue;
      }

      if (lastStatus.ollama && lastStatus.model_installed === false && !cloudReady) {
        setBootPhase("Loading model…", 68);
        await sleep(550);
        continue;
      }

      setBootPhase(cloudReady && !lastStatus.ollama ? "Cloud ready…" : "Almost ready…", 86);
      applyInferenceUI(lastStatus.inference || lastStatus);
      await refreshInference();
      await refreshChat();
      await probeAsr();
      setBootPhase("Ready", 100);
      await sleep(420);
      finishBoot();
      bootRunning = false;
      return;
    }

    if (!sawApi) {
      showBootError(
        "Couldn't reach the Voxy server. Leave this window open and click Retry, or launch again from the Desktop Voxy icon."
      );
    } else if (fastBoot && sawApi) {
      await refreshChat();
      await probeAsr();
      finishBoot();
      bootRunning = false;
      return;
    } else if (
      lastStatus &&
      !lastStatus.ollama &&
      !(lastStatus.cloud_ready || lastStatus.inference?.cloud_ready)
    ) {
      showBootError(
        "Server is up, but Ollama isn't responding. Start Ollama, then click Retry."
      );
    } else if (lastStatus && lastStatus.model_installed === false) {
      // Soft-ready: allow use; model may still be pulling in background
      setBootPhase("Ready (model still loading)", 100);
      await refreshChat();
      await probeAsr();
      await sleep(500);
      finishBoot();
      setPhase("idle", "Idle · model still loading");
      bootRunning = false;
      return;
    } else {
      showBootError("Startup timed out. Click Retry, or check data\\logs\\server.log.");
    }
  } catch (_) {
    showBootError("Something went wrong while starting. Click Retry.");
  }
  bootRunning = false;
}

orb.addEventListener("click", () => {
  toggleListenFromChrome();
});

if (listenBtn) {
  listenBtn.addEventListener("click", () => {
  stopRequested = false;
  wakeOnlyMode = false;
  if (continuousTalk) wantContinuous = continuousTalk.checked;
  startListen();
  });
}
if (stopListenBtn) stopListenBtn.addEventListener("click", () => stopListen());

if (micBtn) micBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleListenFromChrome();
});
if (voiceHintBtn) voiceHintBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleListenFromChrome();
});
if (keyboardBtn) {
  keyboardBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleTypeEntry();
  });
}

if (modeTalk) modeTalk.addEventListener("click", () => setCouncilMode(false));
if (modeCouncil) modeCouncil.addEventListener("click", () => setCouncilMode(true));
if (settingsModeTalk) settingsModeTalk.addEventListener("click", () => setCouncilMode(false));
if (settingsModeCouncil) settingsModeCouncil.addEventListener("click", () => setCouncilMode(true));

if (typeForm) {
  typeForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const value = typed.value.trim();
    typed.value = "";
    toggleTypeEntry(false);
    askVoxoryl(value);
  });
}

document.querySelectorAll(".quick-action[data-q], .quick button[data-q]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.id === "humBtn") return;
    const q = btn.getAttribute("data-q");
    if (q) askVoxoryl(q);
  });
});

const askQuickBtn = document.getElementById("askQuickBtn");
if (askQuickBtn) {
  askQuickBtn.addEventListener("click", () => {
    toggleTypeEntry(true);
  });
}

// ---- Reels inbox (share WITH Voxy) ----
const reelsQuickBtn = document.getElementById("reelsQuickBtn");
const reelsUrl = document.getElementById("reelsUrl");
const reelsCaption = document.getElementById("reelsCaption");
const reelsSubmitUrl = document.getElementById("reelsSubmitUrl");
const reelsFile = document.getElementById("reelsFile");
const reelsDrop = document.getElementById("reelsDrop");
const reelsList = document.getElementById("reelsList");
const reelsStatus = document.getElementById("reelsStatus");
const reelsBlock = document.getElementById("reelsBlock");
const reelsCollectionUrls = document.getElementById("reelsCollectionUrls");
const reelsCollectionName = document.getElementById("reelsCollectionName");
const reelsImportCollection = document.getElementById("reelsImportCollection");
const reelsZipFile = document.getElementById("reelsZipFile");
const reelsGraphImport = document.getElementById("reelsGraphImport");

function setReelsStatus(msg, { error = false } = {}) {
  if (!reelsStatus) return;
  if (!msg) {
    reelsStatus.hidden = true;
    reelsStatus.textContent = "";
    return;
  }
  reelsStatus.hidden = false;
  reelsStatus.textContent = msg;
  reelsStatus.style.color = error ? "#b42318" : "";
}

function reelStatusBadge(item) {
  const st = String(item.status || item.kb_status || "ready").toLowerCase();
  const label =
    st === "promoted"
      ? "promoted"
      : st === "quarantined" || st === "quarantine"
        ? "quarantined"
        : st === "rejected"
          ? "rejected"
          : st;
  const cls =
    label === "promoted"
      ? "reels-badge reels-badge--promoted"
      : label === "quarantined"
        ? "reels-badge reels-badge--quarantined"
        : label === "rejected"
          ? "reels-badge reels-badge--rejected"
          : "reels-badge reels-badge--ready";
  return `<span class="${cls}">${label}</span>`;
}

async function refreshReelsList() {
  if (!reelsList) return;
  try {
    const res = await fetch(apiUrl("/api/reels?limit=12"));
    const data = await res.json();
    const items = data.items || [];
    reelsList.innerHTML = "";
    if (!items.length) {
      reelsList.innerHTML =
        "<li><span>No reels yet — paste a link, import a collection, or drop a video.</span></li>";
      return;
    }
    for (const item of items) {
      const li = document.createElement("li");
      const title = item.title || "Reel";
      const gateBit =
        item.gate && item.gate.rationale
          ? ` · ${String(item.gate.rationale).slice(0, 80)}`
          : "";
      const summary =
        item.summary || item.caption || item.transcript || "Saved";
      li.innerHTML = `<strong></strong><span></span>`;
      const strong = li.querySelector("strong");
      strong.textContent = title + " ";
      strong.insertAdjacentHTML("beforeend", reelStatusBadge(item));
      li.querySelector("span").textContent =
        String(summary).slice(0, 140) + gateBit;
      reelsList.appendChild(li);
    }
  } catch (err) {
    setReelsStatus("Could not load reels list", { error: true });
  }
}

async function submitReelUrl() {
  const url = ((reelsUrl && reelsUrl.value) || "").trim();
  const caption = ((reelsCaption && reelsCaption.value) || "").trim();
  if (!url) {
    setReelsStatus("Paste an Instagram Reel URL first", { error: true });
    return;
  }
  setReelsStatus("Saving reel…");
  try {
    const res = await fetch(apiUrl("/api/reels"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, caption }),
    });
    const data = await res.json();
    if (!data.ok) {
      setReelsStatus(data.hint || data.error || "Save failed", { error: true });
      return;
    }
    if (reelsUrl) reelsUrl.value = "";
    setReelsStatus(data.speak || data.hint || "Saved.");
    await refreshReelsList();
  } catch (err) {
    setReelsStatus("Network error saving reel", { error: true });
  }
}

async function uploadReelFile(file) {
  if (!file) return;
  setReelsStatus(`Uploading ${file.name}…`);
  const fd = new FormData();
  fd.append("file", file, file.name);
  const caption = ((reelsCaption && reelsCaption.value) || "").trim();
  const url = ((reelsUrl && reelsUrl.value) || "").trim();
  if (caption) fd.append("caption", caption);
  if (url) fd.append("url", url);
  try {
    const res = await fetch(apiUrl("/api/reels"), { method: "POST", body: fd });
    const data = await res.json();
    if (!data.ok) {
      setReelsStatus(data.hint || data.error || "Upload failed", {
        error: true,
      });
      return;
    }
    if (reelsFile) reelsFile.value = "";
    setReelsStatus(data.speak || "Uploaded.");
    await refreshReelsList();
  } catch (err) {
    setReelsStatus("Network error uploading reel", { error: true });
  }
}

async function importReelsCollection({ useGraph = false, zipFile = null } = {}) {
  const urlsText = ((reelsCollectionUrls && reelsCollectionUrls.value) || "").trim();
  const name = ((reelsCollectionName && reelsCollectionName.value) || "").trim();
  if (!useGraph && !zipFile && !urlsText) {
    setReelsStatus("Paste a URL list or choose a ZIP first", { error: true });
    return;
  }
  setReelsStatus(
    useGraph
      ? "Importing Graph account media…"
      : zipFile
        ? `Importing ZIP ${zipFile.name}…`
        : "Importing collection…"
  );
  try {
    let res;
    if (zipFile) {
      const fd = new FormData();
      fd.append("file", zipFile, zipFile.name);
      if (name) fd.append("name", name);
      if (urlsText) fd.append("urls_text", urlsText);
      if (useGraph) fd.append("use_graph", "true");
      res = await fetch(apiUrl("/api/reels/collections"), {
        method: "POST",
        body: fd,
      });
    } else {
      res = await fetch(apiUrl("/api/reels/collections"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          urls_text: urlsText,
          use_graph: !!useGraph,
        }),
      });
    }
    const data = await res.json();
    if (!data.ok) {
      setReelsStatus(
        data.hint || data.error || data.speak || "Import failed",
        { error: true }
      );
      return;
    }
    if (reelsCollectionUrls) reelsCollectionUrls.value = "";
    if (reelsZipFile) reelsZipFile.value = "";
    setReelsStatus(data.speak || "Collection imported.");
    await refreshReelsList();
  } catch (err) {
    setReelsStatus("Network error importing collection", { error: true });
  }
}

function openReelsPanel() {
  openSettings();
  if (reelsBlock) {
    requestAnimationFrame(() => {
      reelsBlock.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }
  refreshReelsList();
}

if (reelsQuickBtn) {
  reelsQuickBtn.addEventListener("click", () => openReelsPanel());
}
if (reelsSubmitUrl) {
  reelsSubmitUrl.addEventListener("click", () => submitReelUrl());
}
if (reelsUrl) {
  reelsUrl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitReelUrl();
    }
  });
}
if (reelsFile) {
  reelsFile.addEventListener("change", () => {
    const f = reelsFile.files && reelsFile.files[0];
    if (f) uploadReelFile(f);
  });
}
if (reelsImportCollection) {
  reelsImportCollection.addEventListener("click", () =>
    importReelsCollection()
  );
}
if (reelsZipFile) {
  reelsZipFile.addEventListener("change", () => {
    const f = reelsZipFile.files && reelsZipFile.files[0];
    if (f) importReelsCollection({ zipFile: f });
  });
}
if (reelsGraphImport) {
  reelsGraphImport.addEventListener("click", () =>
    importReelsCollection({ useGraph: true })
  );
}
if (reelsDrop) {
  ["dragenter", "dragover"].forEach((evt) => {
    reelsDrop.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      reelsDrop.classList.add("is-drag");
    });
  });
  ["dragleave", "drop"].forEach((evt) => {
    reelsDrop.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      reelsDrop.classList.remove("is-drag");
    });
  });
  reelsDrop.addEventListener("drop", (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    if ((f.name || "").toLowerCase().endsWith(".zip")) {
      importReelsCollection({ zipFile: f });
    } else {
      uploadReelFile(f);
    }
  });
  reelsDrop.addEventListener("click", () => {
    if (reelsFile) reelsFile.click();
  });
  reelsDrop.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (reelsFile) reelsFile.click();
    }
  });
}

// ---- Hum → MIDI (optional; button may be absent on main surface) ----
const humBtn = document.getElementById("humBtn");
let humRecorder = null;
let humChunks = [];

async function recordHum(seconds = 6) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setPhase("idle", "Mic unavailable for hum");
    return;
  }
  stopListen();
  setPhase("listening", `Hum now (${seconds}s)`);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: micAudioConstraints(),
  });
  humChunks = [];
  humRecorder = new MediaRecorder(stream);
  humRecorder.ondataavailable = (e) => {
    if (e.data.size) humChunks.push(e.data);
  };
  const done = new Promise((resolve) => {
    humRecorder.onstop = () => resolve();
  });
  humRecorder.start();
  await sleep(seconds * 1000);
  humRecorder.stop();
  stream.getTracks().forEach((t) => t.stop());
  await done;
  const blob = new Blob(humChunks, { type: "audio/webm" });
  const fd = new FormData();
  fd.append("file", blob, "hum.webm");
  setPhase("thinking", "Turning hum into MIDI…");
  try {
    const res = await fetch(apiUrl("/api/melody/upload?place=false"), { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || data.error || "Hum failed");
    await speakText(data.speak || "MIDI ready.");
  } catch (err) {
    await speakText(`Hum failed: ${err.message}`);
  }
  setPhase("idle", "Idle");
}

if (humBtn) humBtn.addEventListener("click", () => recordHum(6));

setCouncilMode(false);
setPhase("idle", "Idle");

if (menuBtn && overflowMenu) {
  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (overflowMenu.hidden) openMenu();
    else closeMenu();
  });
  document.addEventListener("click", (e) => {
    if (!overflowMenu.hidden && !overflowMenu.contains(e.target) && e.target !== menuBtn) {
      closeMenu();
    }
  });
}

if (settingsBtn) {
  settingsBtn.addEventListener("click", () => openSettings());
}
if (settingsSheet) {
  settingsSheet.querySelectorAll("[data-close-sheet]").forEach((el) => {
    el.addEventListener("click", () => closeSettings());
  });
}

const configEnvFields = document.getElementById("configEnvFields");
const configEnvStatus = document.getElementById("configEnvStatus");
const configEnvHint = document.getElementById("configEnvHint");
const configEnvSave = document.getElementById("configEnvSave");
const configEnvReload = document.getElementById("configEnvReload");
let configEnvLoaded = false;

function setConfigEnvStatus(msg, show = true) {
  if (!configEnvStatus) return;
  configEnvStatus.textContent = msg || "";
  configEnvStatus.hidden = !show || !msg;
}

async function loadConfigEnvFields() {
  if (!configEnvFields) return;
  try {
    const res = await fetch(apiUrl("/api/config/env"));
    const data = await res.json();
    if (!data || !data.ok) {
      setConfigEnvStatus("Could not load config fields.");
      return;
    }
    if (configEnvHint && data.path) {
      configEnvHint.textContent =
        "Saved to " + data.path + " — leave blank to skip. Never stored in the git folder.";
    }
    const fields = data.fields || [];
    configEnvFields.innerHTML = "";
    let lastGroup = "";
    for (const field of fields) {
      const group = field.group || "Other";
      if (group !== lastGroup) {
        lastGroup = group;
        const g = document.createElement("p");
        g.className = "config-env-group";
        g.textContent = group;
        configEnvFields.appendChild(g);
      }
      const row = document.createElement("div");
      row.className = "config-env-row";
      const lab = document.createElement("label");
      lab.htmlFor = "cfg_" + field.key;
      lab.textContent = field.label || field.key;
      const input = document.createElement("input");
      input.type = field.secret ? "password" : "text";
      input.id = "cfg_" + field.key;
      input.dataset.key = field.key;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = field.placeholder || "";
      input.value = field.value || "";
      row.appendChild(lab);
      row.appendChild(input);
      if (field.hint) {
        const hint = document.createElement("p");
        hint.className = "config-env-hint";
        hint.textContent = field.hint;
        row.appendChild(hint);
      }
      configEnvFields.appendChild(row);
    }
    configEnvLoaded = true;
    setConfigEnvStatus("", false);
  } catch (_) {
    setConfigEnvStatus("Could not reach /api/config/env.");
  }
}

async function saveConfigEnvFields() {
  if (!configEnvFields) return;
  const updates = {};
  configEnvFields.querySelectorAll("input[data-key]").forEach((el) => {
    updates[el.dataset.key] = el.value || "";
  });
  try {
    const res = await fetch(apiUrl("/api/config/env"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates, only_nonempty: false }),
    });
    const data = await res.json();
    if (data && data.ok) {
      setConfigEnvStatus("Saved. Restart or reload if you changed active keys.");
      await loadConfigEnvFields();
    } else {
      setConfigEnvStatus("Save failed.");
    }
  } catch (_) {
    setConfigEnvStatus("Save failed — check the local server.");
  }
}

if (configEnvSave) configEnvSave.addEventListener("click", () => saveConfigEnvFields());
if (configEnvReload) configEnvReload.addEventListener("click", () => loadConfigEnvFields());

const pinHint = document.getElementById("pinHint");
if (pinHint) {
  pinHint.addEventListener("click", () => {
    closeMenu();
    setPhase("idle", "Launcher can pin this window on top");
  });
}

if (langSelect) {
  langSelect.addEventListener("change", async () => {
    const code = langSelect.value;
    try {
      await fetch(apiUrl("/api/i18n"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set", message: `speak ${code}`, code }),
      });
    } catch (_) {}
  });
}

async function clearConversation() {
  try {
    await fetch(apiUrl("/api/chat/clear"), { method: "POST" });
  } catch (_) {}
  renderChat([], "");
  setPhase("idle", "Fresh chat");
}

if (clearChatBtn) {
  clearChatBtn.addEventListener("click", () => clearConversation());
}
if (settingsClearChat) {
  settingsClearChat.addEventListener("click", () => {
    clearConversation();
    closeSettings();
  });
}

if (conversationToggle) {
  conversationToggle.addEventListener("click", () => {
    const collapsed = !conversationEl?.classList.contains("is-collapsed");
    setConversationCollapsed(collapsed);
  });
  try {
    if (localStorage.getItem("voxoryl.conversationCollapsed") === "1") {
      setConversationCollapsed(true);
    }
  } catch (_) {}
}

if (micSelect) {
  micSelect.addEventListener("change", () => {
    preferredMicId = micSelect.value || "";
    try {
      localStorage.setItem("voxoryl.micDeviceId", preferredMicId);
    } catch (_) {}
    setPhase("idle", preferredMicId ? "Mic updated" : "Default mic");
  });
}
if (speakerSelect) {
  speakerSelect.addEventListener("change", () => {
    preferredSpeakerId = speakerSelect.value || "";
    try {
      localStorage.setItem("voxoryl.speakerDeviceId", preferredSpeakerId);
    } catch (_) {}
    setPhase("idle", preferredSpeakerId ? "Speaker updated" : "Default speaker");
  });
}
if (refreshDevicesBtn) {
  refreshDevicesBtn.addEventListener("click", () => {
    refreshAudioDevices({ requestPermission: true });
  });
}
if (navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener("devicechange", () => {
    refreshAudioDevices({ requestPermission: false });
  });
}

if (inferLocal) {
  inferLocal.addEventListener("click", () => setInferenceMode("local"));
}
if (inferCloud) {
  inferCloud.addEventListener("click", () => setInferenceMode("cloud"));
}

const reloadUiBtn = document.getElementById("reloadUiBtn");
if (reloadUiBtn) {
  reloadUiBtn.addEventListener("click", () => {
    closeMenu();
    reloadWidgetUI();
  });
}
if (settingsReloadUi) {
  settingsReloadUi.addEventListener("click", () => {
    closeSettings();
    reloadWidgetUI();
  });
}

async function openWebDashboard() {
  const path = "/";
  try {
    const res = await fetch(apiUrl("/api/open-url"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    if (res.ok) return;
  } catch (_) {}
  const origin = API_BASE || window.location.origin;
  window.open(`${origin}/`, "_blank", "noopener,noreferrer");
}

if (openDashboardBtn) {
  openDashboardBtn.addEventListener("click", (e) => {
    e.preventDefault();
    closeMenu();
    openWebDashboard();
  });
}
if (settingsOpenDash) {
  settingsOpenDash.addEventListener("click", (e) => {
    e.preventDefault();
    closeSettings();
    openWebDashboard();
  });
}

if (bootRetry) {
  bootRetry.addEventListener("click", () => {
    runBoot();
  });
}

// Boot overlay polls until API / Ollama / model are ready, then fades into idle UI
runBoot();
