"""Speech normalizer — conservative; never LLM-rewrite ASR.

Keep FULL raw transcript for the agent. Only strip exact wake prefixes into
command_text for L0-R matching. Do not eat conversational 'hey' / 'can you' /
discourse fillers that change meaning.
"""

from __future__ import annotations

import re
from typing import Any

# Protect proper nouns / product names from stripping
PROTECTED = {
    "chrome",
    "gmail",
    "github",
    "cursor",
    "voxoryl",
    "voxy",
    "openai",
    "youtube",
    "spotify",
    "notion",
    "slack",
    "profile",
}


def _protected_tokens() -> set[str]:
    """Merge static tokens with owner name parts from env (no hardcoded personal names)."""
    out = set(PROTECTED)
    try:
        from voxoryl.config import settings

        name = (settings.owner_name or "").strip().lower()
        for part in name.replace(",", " ").split():
            if len(part) > 1:
                out.add(part)
    except Exception:
        pass
    return out

# Only true vocalized hesitations — never "hey", "can", "you", "like" as discourse
FILLERS = re.compile(
    r"\b(uh+|um+|erm+|ahh+|hmm+)\b",
    re.I,
)

# Primary wake: "hey voxy". Also accept "hey voxoryl" / ok(ay) variants.
# Note: "voxoryl" is NOT "voxy"+"ryl" — use alternation, not optional suffix.
WAKE_PHRASES: tuple[str, ...] = (
    "hey voxy",
    "hey voxoryl",
    "ok voxy",
    "okay voxy",
    "ok voxoryl",
    "okay voxoryl",
)

# Leading wake only — never strip conversational "hey" alone.
WAKE_PREFIX = re.compile(
    r"^(?:hey\s+(?:voxy|voxi|voxie|voxoryl|boxy|foxy|woxy|proxy|folksy|vox|voksy|voksi|oxy|roxy)|"
    r"ok(?:ay)?\s+(?:voxy|voxi|voxie|voxoryl|boxy|foxy|woxy|proxy|oxy|roxy)|"
    r"voxoryl|voxy|voxi|voxie|oxy|roxy|boxy|foxy)\b[,:]?\s*",
    re.I,
)

# Match wake anywhere at utterance start (partial ASR may be incomplete)
WAKE_DETECT = re.compile(
    r"(?:^|\b)(hey\s+(?:voxy|voxi|voxie|voxoryl|boxy|foxy|woxy|proxy|folksy|oxy|roxy)|"
    r"ok(?:ay)?\s+(?:voxy|voxi|voxoryl)|(?:^|\s)(?:voxy|voxi|voxie|voxoryl|oxy|roxy)\b)",
    re.I,
)

# Parakeet/Whisper phonetic butchering of "Hey Voxy" (e.g. "He walks you…")
_WAKE_ASR_FIXES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"^(he|hey|hay|hi)\s+walks?\s+(you|ya|u|to|sue|zoo|he|she)\b[,:]?\s*", re.I), "hey voxy "),
    (re.compile(r"^(he|hey|hay)\s+walk\s+(you|ya|u|to|sue|he)\b[,:]?\s*", re.I), "hey voxy "),
    # "He walks he played this" / "he walks played"
    (re.compile(r"^(he|hey|hay)\s+walks?\s+(?:he\s+)?play(?:ed|s)?\b", re.I), "hey voxy play"),
    (
        re.compile(
            r"^(he|hey|hay|hi)[,.\s]+(?:oxy|roxy|rocky|vox|voksy|vocsy|foxie|boxy|foxy|woxy|proxy)\b[,:]?\s*",
            re.I,
        ),
        "hey voxy ",
    ),
    (re.compile(r"^(he|hey)[,.\s]+vox(?:y|ie|ee|i)?\b[,:]?\s*", re.I), "hey voxy "),
    (re.compile(r"^(a|the)\s+voxy\b[,:]?\s*", re.I), "hey voxy "),
    (re.compile(r"^(oxy|roxy|rocky|boxy|foxy|woxy|proxy|vocsy|voksy)\b[,:]?\s*", re.I), "voxy "),
    (
        re.compile(
            r"^hey[,.\s]+(boxy|foxy|woxy|proxy|folksy|vox|voksy|voksi|foxie|oxy|roxy)\b[,:]?\s*",
            re.I,
        ),
        "hey voxy ",
    ),
    (re.compile(r"^ok(?:ay)?[,.\s]+(boxy|foxy|woxy|proxy|folksy|vox|oxy|roxy)\b[,:]?\s*", re.I), "okay voxy "),
    (re.compile(r"^hewoxy\b[,:]?\s*", re.I), "hey voxy "),
    (re.compile(r"^heyvoxy\b[,:]?\s*", re.I), "hey voxy "),
    (re.compile(r"^hewalksyou\b[,:]?\s*", re.I), "hey voxy "),
    # "yes" often becomes EES / Vox EES
    (re.compile(r"^(?:vox(?:y|ie)?\s+)?(?:ees|e\s*e\s*s|ye+s+|yeah|yep|ya)\b[,.]?\s*$", re.I), "yes"),
    (re.compile(r"^vox\s+ees\b[,:]?\s*", re.I), "hey voxy "),
)

# Post-wake command cleanups (run after wake repairs)
_CMD_ASR_FIXES: tuple[tuple[re.Pattern[str], str], ...] = (
    # Groq/Whisper very often hears "Voxy" as "Voxi"
    (re.compile(r"\bvoxi\b", re.I), "voxy"),
    # "new tab" → "new dev" / "new tap" / "new tag"
    (re.compile(r"\bnew\s+(?:dev|tap|tag)\b", re.I), "new tab"),
    # "cart" misheard as "card"
    (re.compile(r"\b(to\s+(?:the\s+|my\s+)?|the\s+|my\s+)card\b", re.I), r"\1cart"),
    (re.compile(r"\badd\s+(?:few\s+|some\s+|a\s+few\s+)?items?\s+to\s+the\s+card\b", re.I), "add items to the cart"),
    (re.compile(r"\bplayed\s+(this|it|that|the\s+video)\b", re.I), r"play \1"),
    (re.compile(r"\bpaused\s+(this|it|that|the\s+video)\b", re.I), r"pause \1"),
)


# Multilingual ASR (Parakeet) sometimes emits Russian spellings for English apps.
# Owner languages are EN/HI/etc — never leave ютуб / хром in the command text.
_APP_ASR_FIXES: tuple[tuple[re.Pattern[str], str], ...] = (
    # YouTube — Cyrillic + mixed-script + common Latin mangling
    (re.compile(r"\bю\s*ту\s*[бbв]\b", re.I), "youtube"),
    (re.compile(r"\bютьюб\w*\b", re.I), "youtube"),
    (re.compile(r"\bютуб\w*\b", re.I), "youtube"),
    (re.compile(r"\byou[\s\-]?tube\b", re.I), "youtube"),
    (re.compile(r"\byoutub\b", re.I), "youtube"),
    (re.compile(r"\butube\b", re.I), "youtube"),
    (re.compile(r"\by\.?\s*tube\b", re.I), "youtube"),
    # Chrome / Google / Gmail / Spotify (Cyrillic brand spellings)
    (re.compile(r"\bхром\w*\b", re.I), "chrome"),
    (re.compile(r"\bгугл\w*\b", re.I), "google"),
    (re.compile(r"\bджимейл\w*\b", re.I), "gmail"),
    (re.compile(r"\bджи\s*мейл\b", re.I), "gmail"),
    (re.compile(r"\bспотиф(?:ай|а[йи])\w*\b", re.I), "spotify"),
    (re.compile(r"\bвотсап\w*\b", re.I), "whatsapp"),
    (re.compile(r"\bтелеграм\w*\b", re.I), "telegram"),
)


def sanitize_app_names(text: str) -> str:
    """Map Cyrillic/mangled brand names back to English app tokens."""
    t = text or ""
    for pat, rep in _APP_ASR_FIXES:
        t = pat.sub(rep, t)
    return t


def repair_wake_transcript(text: str) -> str:
    """Rewrite ASR mangled wake names to 'hey voxy' so routing still works."""
    t = re.sub(r"\s+", " ", (text or "").strip())
    if not t:
        return ""
    t = sanitize_app_names(t)
    for pat, rep in _WAKE_ASR_FIXES:
        if pat.search(t):
            t = pat.sub(rep, t, count=1)
            break
    for pat, rep in _CMD_ASR_FIXES:
        t = pat.sub(rep, t)
    return re.sub(r"\s+", " ", t).strip()


def has_wake_phrase(text: str) -> bool:
    """True if transcript starts with / contains a dedicated wake phrase."""
    t = repair_wake_transcript(text)
    if not t:
        return False
    if WAKE_PREFIX.match(t):
        return True
    return bool(WAKE_DETECT.search(t))


def strip_wake_prefix(text: str) -> str:
    """Remove leading wake for L0-R / command routing. Preserves rest of utterance."""
    rest = WAKE_PREFIX.sub("", repair_wake_transcript(text)).strip()
    return re.sub(r"^[\s.,!?;:…\-–—]+|[\s.,!?;:…\-–—]+$", "", rest).strip()


def wake_only(text: str) -> bool:
    """True when the utterance is just the wake phrase (no command after)."""
    t = repair_wake_transcript(text)
    if not t:
        return False
    rest = strip_wake_prefix(t)
    if rest and not re.fullmatch(r"[\s.,!?;:…\-–—]*", rest or ""):
        return False
    # Exact wake / near-exact
    low = re.sub(r"[^\w\s]", "", t.lower()).strip()
    low = re.sub(r"\s+", " ", low)
    if low in {p.lower() for p in WAKE_PHRASES} or low in {
        "voxy",
        "voxoryl",
        "hey oxy",
        "hey roxy",
        "oxy",
        "roxy",
    }:
        return True
    return has_wake_phrase(t) and not strip_wake_prefix(t)


def normalize_transcript(raw: str) -> dict[str, Any]:
    text = repair_wake_transcript(raw or "")
    if not text:
        return {
            "raw_text": "",
            "normalized_text": "",
            "command_text": "",
            "normalization_confidence": 1.0,
            "wake_detected": False,
            "wake_only": False,
        }
    # Light cleanup only — keep leading conversational words for the agent
    tokens = text.split()
    kept: list[str] = []
    for tok in tokens:
        bare = re.sub(r"[^\w]", "", tok).lower()
        if bare in _protected_tokens():
            kept.append(tok)
            continue
        if FILLERS.fullmatch(tok.strip(",.")):
            continue
        kept.append(tok)
    normalized = " ".join(kept)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    # Prefer raw-preserving normalized (almost identical) for agent input
    agent_text = normalized or text
    wake = has_wake_phrase(agent_text) or has_wake_phrase(text)
    # Command routing drops wake prefix; agent/UI keep the full transcript.
    stripped = strip_wake_prefix(agent_text)
    if wake:
        command_text = stripped  # may be "" for wake-only
    else:
        command_text = stripped or agent_text
    conf = 0.95 if (command_text or agent_text) else 0.5
    return {
        "raw_text": text,
        "normalized_text": agent_text,
        "command_text": command_text,
        "normalization_confidence": conf,
        "wake_detected": wake,
        "wake_only": wake_only(agent_text) or wake_only(text),
    }
