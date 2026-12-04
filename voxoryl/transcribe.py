from __future__ import annotations

"""
Speech-to-text for the voice widget.

Order (asr_backend=auto):
  1. Groq Whisper API — free tier, whisper-large-v3-turbo, fast + accurate (EN/HI mix)
  2. Local Parakeet / faster-whisper fallback when offline or Groq fails
"""

import asyncio
import shutil
import tempfile
from pathlib import Path
from typing import Any

from voxoryl.config import settings

_model = None
_backend: str | None = None
_model_name: str | None = None

# Parakeet v3 covers ~25 European languages; Hindi needs Whisper/Qwen ASR.
_PARAKEET_LANGS = {"en", "es", "fr", "de", "it", "pt", "nl", "pl", "uk", "ru", "cs", "sk", "ro", "hu", "sv", "da", "fi", "no", "el", "bg", "hr", "sl", "et", "lv", "lt"}


def _groq_key() -> str:
    return (settings.groq_api_key or settings.voxoryl_cloud_api_key or "").strip()


def asr_status() -> dict[str, Any]:
    """Public status for /api/transcribe/status (and UI)."""
    preferred = (settings.asr_backend or "auto").strip().lower()
    backends: list[str] = []
    if _groq_key():
        backends.append("groq")
    try:
        import onnx_asr  # noqa: F401

        backends.append("parakeet")
    except ImportError:
        pass
    try:
        import faster_whisper  # noqa: F401

        backends.append("faster-whisper")
    except ImportError:
        pass
    try:
        import whisper  # noqa: F401

        backends.append("openai-whisper")
    except ImportError:
        pass

    if not backends:
        return {
            "ok": False,
            "backend": None,
            "engine": None,
            "model": None,
            "hint": "Set GROQ_API_KEY for fast cloud Whisper, or pip install onnx-asr / faster-whisper",
            "speak": "No speech engine — add GROQ_API_KEY or install a local ASR.",
            "backends": [],
        }

    if preferred == "groq" and "groq" in backends:
        engine = "groq"
    elif preferred == "whisper":
        engine = next((b for b in backends if "whisper" in b), backends[0])
    elif preferred == "parakeet":
        engine = "parakeet" if "parakeet" in backends else backends[0]
    elif preferred == "auto":
        # Cloud first when keyed — Parakeet was mangling Indian-English badly
        engine = "groq" if "groq" in backends else (
            "parakeet" if "parakeet" in backends else backends[0]
        )
    else:
        engine = backends[0]

    if engine == "groq":
        model = settings.groq_whisper_model or "whisper-large-v3-turbo"
        label = f"Fast mic ready (Groq · {model})"
    elif engine == "parakeet":
        model = settings.asr_model
        label = f"Accurate mic ready ({engine} · {model})"
    else:
        model = settings.whisper_model
        label = f"Accurate mic ready ({engine})"
    return {
        "ok": True,
        "backend": engine,
        "engine": engine,
        "model": model,
        "backends": backends,
        "speak": label,
        "note": "Groq Whisper turbo when keyed; local Parakeet/Whisper offline fallback.",
        "cloud": engine == "groq",
    }


def whisper_status() -> dict[str, Any]:
    """Back-compat alias."""
    return asr_status()


def _load_parakeet():
    global _model, _backend, _model_name
    if _backend == "parakeet" and _model is not None:
        return _model, _backend
    import onnx_asr

    name = settings.asr_model or "nemo-parakeet-tdt-0.6b-v3"
    # Prefer CUDA / DirectML when present; onnx-asr picks providers itself.
    _model = onnx_asr.load_model(name)
    _backend = "parakeet"
    _model_name = name
    return _model, _backend


def _load_whisper():
    global _model, _backend, _model_name
    if _backend and "whisper" in _backend and _model is not None:
        return _model, _backend
    try:
        from faster_whisper import WhisperModel

        device = "cuda"
        wmodel = settings.whisper_model or "small"
        try:
            _model = WhisperModel(wmodel, device=device, compute_type="float16")
        except Exception:
            _model = WhisperModel("base", device="cpu", compute_type="int8")
        _backend = "faster-whisper"
        _model_name = wmodel
        return _model, _backend
    except ImportError:
        pass
    import whisper

    _model = whisper.load_model(settings.whisper_model or "base")
    _backend = "openai-whisper"
    _model_name = settings.whisper_model or "base"
    return _model, _backend


def _pick_backend(language: str | None) -> str:
    preferred = (settings.asr_backend or "auto").strip().lower()
    lang = ((language or "en").strip().lower()[:2]) or "en"
    status = asr_status()
    available = set(status.get("backends") or [])

    if preferred == "groq" and "groq" in available:
        return "groq"
    if preferred == "whisper" and any("whisper" in b for b in available):
        return "whisper"
    if preferred == "parakeet" and "parakeet" in available:
        return "parakeet"

    # auto: Groq Whisper first (fast + handles Indian-English), then local
    if preferred in {"", "auto"} and "groq" in available:
        return "groq"
    if lang in _PARAKEET_LANGS and "parakeet" in available:
        return "parakeet"
    if any("whisper" in b for b in available):
        return "whisper"
    if "parakeet" in available:
        return "parakeet"
    if "groq" in available:
        return "groq"
    raise RuntimeError("No ASR backend installed")


def _transcribe_groq(path: Path, *, language: str | None = None) -> tuple[str, str]:
    """Groq OpenAI-compatible Whisper — typically well under 1s for short clips."""
    import json
    import urllib.error
    import urllib.request

    key = _groq_key()
    if not key:
        raise RuntimeError("GROQ_API_KEY not set")
    model = (settings.groq_whisper_model or "whisper-large-v3-turbo").strip()
    lang = (language or "").strip()[:2] or "en"
    raw = path.read_bytes()
    boundary = "----VoxorylGroqBoundary7MA4YWxkTrZu0gW"
    filename = path.name or "audio.wav"
    ctype = "audio/wav" if filename.lower().endswith(".wav") else "application/octet-stream"
    parts: list[bytes] = []

    def _field(name: str, value: str) -> None:
        parts.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
                f"{value}\r\n"
            ).encode("utf-8")
        )

    _field("model", model)
    _field("response_format", "json")
    _field("temperature", "0")
    if lang and lang != "auto":
        _field("language", lang)
    parts.append(
        (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f"Content-Type: {ctype}\r\n\r\n"
        ).encode("utf-8")
    )
    parts.append(raw)
    parts.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(parts)
    req = urllib.request.Request(
        "https://api.groq.com/openai/v1/audio/transcriptions",
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            # Cloudflare blocks bare Python-urllib without a UA (HTTP 403 / 1010)
            "User-Agent": "Mozilla/5.0 Voxoryl/1.0 (Groq-Whisper)",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            payload = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"groq_http_{exc.code}: {detail}") from exc
    try:
        data = json.loads(payload)
        text = str(data.get("text") or "").strip()
    except Exception:
        text = payload.strip()
    global _backend, _model_name
    _backend = "groq"
    _model_name = model
    return text, "groq"


def _transcribe_file(path: Path, *, language: str | None = None) -> tuple[str, str]:
    choice = _pick_backend(language)
    lang = (language or "").strip() or None
    if lang and len(lang) > 2:
        lang = lang[:2]

    def _cleanup(text: str) -> str:
        try:
            from voxoryl.speech_normalizer import sanitize_app_names

            return sanitize_app_names(text)
        except Exception:
            return text

    def _local_fallback() -> tuple[str, str]:
        # Prefer Parakeet when installed, else Whisper
        status = asr_status()
        available = set(status.get("backends") or [])
        if "parakeet" in available:
            model, backend = _load_parakeet()
            result = model.recognize(str(path))
            if isinstance(result, (list, tuple)):
                text = " ".join(str(x).strip() for x in result if str(x).strip())
            else:
                text = str(result or "").strip()
            return _cleanup(text), backend
        text, backend = _transcribe_whisper(path, language=lang)
        return _cleanup(text), backend

    if choice == "groq":
        try:
            text, backend = _transcribe_groq(path, language=lang)
            text = _cleanup(text)
            if text:
                return text, backend
        except Exception:
            # Offline / rate-limit → local without failing the utterance
            return _local_fallback()

    if choice == "parakeet":
        model, backend = _load_parakeet()
        result = model.recognize(str(path))
        if isinstance(result, (list, tuple)):
            text = " ".join(str(x).strip() for x in result if str(x).strip())
        else:
            text = str(result or "").strip()
        text = _cleanup(text)
        if lang in {"en", "hi"} and text and _mostly_non_latin(text):
            try:
                wtext, wbackend = _transcribe_whisper(path, language=lang)
                wtext = _cleanup(wtext)
                if wtext:
                    return wtext, wbackend
            except Exception:
                pass
        return text, backend

    text, backend = _transcribe_whisper(path, language=lang)
    return _cleanup(text), backend


def _mostly_non_latin(text: str) -> bool:
    letters = [c for c in text if c.isalpha()]
    if len(letters) < 3:
        return False
    non_latin = sum(1 for c in letters if ord(c) > 127)
    return non_latin / len(letters) >= 0.35


def _transcribe_whisper(path: Path, *, language: str | None = None) -> tuple[str, str]:
    model, backend = _load_whisper()
    lang = (language or "").strip() or None
    if lang and len(lang) > 2:
        lang = lang[:2]
    if backend == "faster-whisper":
        segments, _info = model.transcribe(
            str(path),
            language=lang or "en",
            beam_size=1,
            vad_filter=True,
            condition_on_previous_text=False,
        )
        return " ".join(s.text.strip() for s in segments).strip(), backend
    result = model.transcribe(str(path), language=lang or "en", fp16=False)
    return str(result.get("text") or "").strip(), backend


def _resolve_ffmpeg() -> str | None:
    """Prefer system ffmpeg; fall back to imageio-ffmpeg's bundled binary (Windows-friendly)."""
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def _decode_with_pyav(raw_path: Path, wav_path: Path) -> bool:
    """In-process decode — no console window on Windows."""
    try:
        import av  # type: ignore
        import wave
    except Exception:
        return False
    try:
        container = av.open(str(raw_path))
        resampler = av.audio.resampler.AudioResampler(format="s16", layout="mono", rate=16000)
        chunks: list[bytes] = []
        stream = next((s for s in container.streams if s.type == "audio"), None)
        if stream is None:
            return False
        for frame in container.decode(stream):
            for rf in resampler.resample(frame) or []:
                chunks.append(rf.to_ndarray().tobytes())
        for rf in resampler.resample(None) or []:
            chunks.append(rf.to_ndarray().tobytes())
        pcm = b"".join(chunks)
        if not pcm:
            return False
        with wave.open(str(wav_path), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(pcm)
        return wav_path.exists() and wav_path.stat().st_size > 44
    except Exception:
        return False


async def _to_wav16k(raw_path: Path, wav_path: Path) -> Path:
    """Decode browser MediaRecorder webm/ogg/mp4 into 16 kHz mono WAV for Parakeet/Whisper."""
    # Prefer PyAV first — no ffmpeg.exe console flash every ambient listen tick
    if await asyncio.to_thread(_decode_with_pyav, raw_path, wav_path):
        return wav_path

    ffmpeg = _resolve_ffmpeg()
    if ffmpeg:
        import subprocess as _sp

        # Windows: CREATE_NO_WINDOW so ffmpeg never pops a cmd on each clip
        creationflags = getattr(_sp, "CREATE_NO_WINDOW", 0)
        try:
            proc = await asyncio.create_subprocess_exec(
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(raw_path),
                "-vn",
                "-acodec",
                "pcm_s16le",
                "-ar",
                "16000",
                "-ac",
                "1",
                str(wav_path),
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
                creationflags=creationflags,
            )
        except TypeError:
            proc = await asyncio.create_subprocess_exec(
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(raw_path),
                "-vn",
                "-acodec",
                "pcm_s16le",
                "-ar",
                "16000",
                "-ac",
                "1",
                str(wav_path),
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
        await proc.wait()
        if wav_path.exists() and wav_path.stat().st_size > 44:
            return wav_path
    return raw_path


async def transcribe_bytes(data: bytes, *, filename: str = "audio.webm", language: str = "en") -> dict[str, Any]:
    status = asr_status()
    if not status.get("ok"):
        return {"ok": False, **status}

    suffix = Path(filename).suffix or ".webm"
    tmp_dir = Path(tempfile.mkdtemp(prefix="voxoryl_stt_"))
    raw_path = tmp_dir / f"in{suffix}"
    wav_path = tmp_dir / "in.wav"
    try:
        raw_path.write_bytes(data)
        path_for_model: Path = raw_path
        if suffix.lower() not in {".wav", ".flac"}:
            path_for_model = await _to_wav16k(raw_path, wav_path)
        elif suffix.lower() == ".wav":
            # Ensure 16k mono when ffmpeg is available; otherwise pass through
            converted = await _to_wav16k(raw_path, wav_path)
            if converted != raw_path:
                path_for_model = converted

        # Guard: Parakeet expects RIFF/WAV (or formats onnx-asr can sniff). Refuse raw webm.
        head = path_for_model.read_bytes()[:4]
        if path_for_model.suffix.lower() != ".wav" and head != b"RIFF":
            return {
                "ok": False,
                "error": "audio_decode_failed",
                "speak": "Couldn't decode mic audio — install failed or clip too short.",
            }

        text, backend = await asyncio.to_thread(
            _transcribe_file, path_for_model, language=language or "en"
        )
        if not text:
            return {"ok": False, "error": "empty transcript", "speak": "Couldn't catch that — try again."}
        return {
            "ok": True,
            "text": text,
            "backend": backend,
            "model": _model_name or status.get("model"),
            "speak": text,
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc), "speak": f"Transcribe failed: {exc}"}
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
