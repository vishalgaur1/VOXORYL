"""L0-R realtime deterministic commands — bypass AgentLoop entirely."""

from __future__ import annotations

import re
from typing import Any

# Partial ASR may truncate; match early prefixes too.
# Wake brand: Voxy / Voxoryl only.
_L0_PREFIX = r"(?:(?:hey\s+)?(?:voxy|voxi|voxie|voxoryl)[,:]?\s+|ok(?:ay)?\s+(?:voxy|voxi|voxoryl)[,:]?\s+)?"

L0R_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("STOP", re.compile(rf"^\s*{_L0_PREFIX}(stop|halt|enough)\b", re.I)),
    ("CANCEL", re.compile(rf"^\s*{_L0_PREFIX}(cancel|abort|never\s*mind|nevermind)\b", re.I)),
    # Agent-task pause (not YouTube) — keep distinct from media pause
    ("PAUSE", re.compile(rf"^\s*{_L0_PREFIX}(wait|hold\s*on|pause\s+(?:the\s+)?(?:task|agent|work))\b", re.I)),
    ("RESUME", re.compile(rf"^\s*{_L0_PREFIX}(continue|go\s*on|resume\s+(?:the\s+)?(?:task|agent|work))\b", re.I)),
    # YouTube / media transport — Space toggle after focusing browser
    (
        "MEDIA_PAUSE",
        re.compile(
            rf"^\s*{_L0_PREFIX}(pause(?:\s+(?:the\s+)?(?:video|youtube|it|this))?|stop\s+playing)\b",
            re.I,
        ),
    ),
    (
        "MEDIA_PLAY",
        re.compile(
            rf"^\s*{_L0_PREFIX}(play(?:\s+(?:the\s+)?(?:video|youtube|it|this|again))?|unpause|resume(?:\s+(?:the\s+)?video)?)\b",
            re.I,
        ),
    ),
    # System volume — must run before QUIET so "mute" isn't swallowed as TTS-cancel.
    ("VOL_MUTE", re.compile(rf"^\s*{_L0_PREFIX}(mute|unmute|toggle\s*mute)\b", re.I)),
    ("VOL_UP", re.compile(rf"^\s*{_L0_PREFIX}(volume\s*up|louder|turn\s*up\s*(?:the\s*)?volume)\b", re.I)),
    ("VOL_DOWN", re.compile(rf"^\s*{_L0_PREFIX}(volume\s*down|quieter|softer|turn\s*down\s*(?:the\s*)?volume)\b", re.I)),
    ("BRIGHT_UP", re.compile(rf"^\s*{_L0_PREFIX}(brightness\s*up|brighter|raise\s*brightness)\b", re.I)),
    ("BRIGHT_DOWN", re.compile(rf"^\s*{_L0_PREFIX}(brightness\s*down|dim(?:mer)?|lower\s*brightness)\b", re.I)),
    # TTS only — do not match bare "mute" (that is VOL_MUTE).
    ("QUIET", re.compile(rf"^\s*{_L0_PREFIX}(quiet|shh+|be\s*quiet|silence(?:\s*please)?)\b", re.I)),
    ("LISTEN", re.compile(rf"^\s*{_L0_PREFIX}(listen|hear\s*me)\b", re.I)),
    ("SLEEP", re.compile(rf"^\s*{_L0_PREFIX}(sleep|go\s*to\s*sleep|disable)\b", re.I)),
    (
        "WAKE",
        re.compile(
            r"^\s*(?:hey\s+(?:voxy|voxoryl)|ok(?:ay)?\s+(?:voxy|voxoryl))\b|"
            r"^\s*(?:(?:voxy|voxoryl)[,:]?\s+)?(wake|wake\s*up)\b",
            re.I,
        ),
    ),
]


def match_l0r(text: str, *, partial: bool = False) -> str | None:
    """Return command id or None. Works on partial transcripts for STOP/CANCEL/WAKE."""
    try:
        from voxoryl.speech_normalizer import repair_wake_transcript

        t = repair_wake_transcript(text or "")
    except Exception:
        t = (text or "").strip()
    if not t:
        return None
    if partial:
        # Early wake: "hey voxy" / "hey vox" / repaired "he walks you"
        if re.search(r"\bhey\s+(?:voxy|voxoryl)\b", t, re.I) or re.match(r"^\s*hey\s+vox", t, re.I):
            rest = re.sub(
                r"^(?:hey\s+(?:voxy|voxoryl)|ok(?:ay)?\s+(?:voxy|voxoryl))\b[,:]?\s*",
                "",
                t,
                flags=re.I,
            ).strip()
            if not rest or len(rest) < 3:
                return "WAKE"
        # Early STOP
        if re.search(r"\b(st|sto|stop|can|canc|cancel)\b", t, re.I) or re.match(
            rf"^\s*{_L0_PREFIX}(st|sto|stop)", t, re.I
        ):
            if re.search(r"\b(stop|sto|st)\b", t, re.I) or re.match(
                rf"^\s*{_L0_PREFIX}(st|sto|stop)", t, re.I
            ):
                if re.search(r"\b(stop|halt)\b", t, re.I) or re.match(
                    rf"^\s*{_L0_PREFIX}(stop|sto)\b", t, re.I
                ):
                    return "STOP"
                if len(t) <= 16 and re.search(r"\bsto?\b", t, re.I):
                    return "STOP"
        if re.search(r"\b(cancel|abort)\b", t, re.I):
            return "CANCEL"
    for cmd, pat in L0R_PATTERNS:
        if pat.search(t):
            # WAKE with trailing command → let agent handle (don't swallow)
            if cmd == "WAKE" and not partial:
                from voxoryl.speech_normalizer import wake_only

                if not wake_only(t):
                    continue
            # "play the second video" is ordinal click — not Space toggle
            if cmd in {"MEDIA_PLAY", "MEDIA_PAUSE"}:
                try:
                    from voxoryl.chrome_control import parse_video_ordinal

                    if parse_video_ordinal(t) is not None:
                        continue
                except Exception:
                    pass
            return cmd
    return None


async def execute_l0r(cmd: str) -> dict[str, Any]:
    """Zero LLM / zero memory / zero VL."""
    from voxoryl.cancellation import Scope, get_cancellation
    from voxoryl.event_bus import get_bus
    from voxoryl.state_store import AudioPhase, WakeState, get_state

    cm = get_cancellation()
    state = get_state()
    bus = get_bus()

    if cmd in {"STOP", "CANCEL"}:
        cm.cancel(Scope.TASK, reason=cmd)
        cm.cancel(Scope.TTS, reason=cmd)
        cm.cancel(Scope.TOOL, reason=cmd)
        cm.cancel(Scope.VISION, reason=cmd)
        state.set_task(phase="interrupted", goal=None)
        await bus.emit("realtime", "l0r", {"cmd": cmd})
        # Clear flags so the *next* user turn can run; in-flight work already saw cancel.
        cm.reset()
        return {"ok": True, "mode": "l0r", "cmd": cmd, "speak": "Stopped." if cmd == "STOP" else "Cancelled."}

    if cmd == "PAUSE":
        cm.cancel(Scope.TASK, reason="PAUSE")
        state.set_task(phase="paused")
        await bus.emit("realtime", "l0r", {"cmd": cmd})
        return {"ok": True, "mode": "l0r", "cmd": cmd, "speak": "Paused."}

    if cmd == "RESUME":
        cm.reset(Scope.TASK)
        cm.reset(Scope.GLOBAL)
        state.set_task(phase="idle")
        await bus.emit("realtime", "l0r", {"cmd": cmd})
        return {"ok": True, "mode": "l0r", "cmd": cmd, "speak": "Resuming."}

    if cmd in {"MEDIA_PAUSE", "MEDIA_PLAY"}:
        import asyncio

        from voxoryl.chrome_control import media_transport

        out = await media_transport("pause" if cmd == "MEDIA_PAUSE" else "play")
        await bus.emit("realtime", "l0r", {"cmd": cmd})
        return {
            "ok": bool(out.get("ok")),
            "mode": "l0r",
            "cmd": cmd,
            "speak": "",
            "action_only": True,
            "result": out,
        }

    if cmd == "QUIET":
        cm.cancel(Scope.TTS, reason="QUIET")
        await bus.emit("realtime", "l0r", {"cmd": cmd})
        return {"ok": True, "mode": "l0r", "cmd": cmd, "speak": ""}

    if cmd in {"VOL_MUTE", "VOL_UP", "VOL_DOWN", "BRIGHT_UP", "BRIGHT_DOWN"}:
        import asyncio

        from voxoryl.windows_ops import set_brightness, volume_nudge

        if cmd == "VOL_MUTE":
            out = await asyncio.to_thread(volume_nudge, "mute")
        elif cmd == "VOL_UP":
            out = await asyncio.to_thread(volume_nudge, "up")
        elif cmd == "VOL_DOWN":
            out = await asyncio.to_thread(volume_nudge, "down")
        elif cmd == "BRIGHT_UP":
            out = await asyncio.to_thread(lambda: set_brightness(delta=15))
        else:
            out = await asyncio.to_thread(lambda: set_brightness(delta=-15))
        await bus.emit("realtime", "l0r", {"cmd": cmd})
        return {
            "ok": bool(out.get("ok", True)),
            "mode": "l0r",
            "cmd": cmd,
            "speak": "",
            "action_only": True,
            "result": out,
        }

    if cmd == "LISTEN":
        state.set_wake(WakeState.AWARE)
        state.set_audio(phase=AudioPhase.LISTENING.value)
        cm.reset()
        await bus.emit("realtime", "l0r", {"cmd": cmd})
        return {"ok": True, "mode": "l0r", "cmd": cmd, "speak": "Listening.", "ui": "listening"}

    if cmd == "SLEEP":
        state.set_wake(WakeState.DISABLED)
        cm.cancel(Scope.TTS, reason="SLEEP")
        await bus.emit("realtime", "l0r", {"cmd": cmd})
        return {"ok": True, "mode": "l0r", "cmd": cmd, "speak": "Going quiet."}

    if cmd == "WAKE":
        state.set_wake(WakeState.AWARE)
        state.set_audio(phase=AudioPhase.LISTENING.value)
        cm.reset()
        await bus.emit("realtime", "l0r", {"cmd": cmd, "wake_phrase": "hey voxy"})
        return {"ok": True, "mode": "l0r", "cmd": cmd, "speak": "Listening.", "ui": "listening"}

    return {"ok": False, "mode": "l0r", "cmd": cmd, "speak": "Unknown realtime command."}
