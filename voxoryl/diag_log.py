"""Human + machine diagnostic logs for “where did Voxy get stuck?”.

Files (under %LOCALAPPDATA%\\VOXORYL\\data\\logs\\):
  thinking.log  — plain English timeline (open this when stuck)
  diag.jsonl    — one JSON object per event (for agents / grep)

Every ask turn gets a short id. Steps show stage, ms since turn start, model, and detail.
"""

from __future__ import annotations

import contextvars
import json
import threading
import time
import traceback
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

_lock = threading.Lock()
_turn_id: contextvars.ContextVar[str | None] = contextvars.ContextVar("vox_diag_turn", default=None)
_turn_t0: contextvars.ContextVar[float | None] = contextvars.ContextVar("vox_diag_t0", default=None)

_MAX_BYTES = 4_000_000  # ~4 MB then rotate


def _log_dir() -> Path:
    try:
        from voxoryl.lifecycle import log_dir

        d = log_dir()
    except Exception:
        from voxoryl.config import settings

        d = Path(settings.voxoryl_data_dir) / "logs"
    d.mkdir(parents=True, exist_ok=True)
    return d


def thinking_log_path() -> Path:
    return _log_dir() / "thinking.log"


def diag_jsonl_path() -> Path:
    return _log_dir() / "diag.jsonl"


def _rotate_if_needed(path: Path) -> None:
    try:
        if path.is_file() and path.stat().st_size > _MAX_BYTES:
            bak = path.with_suffix(path.suffix + ".1")
            if bak.exists():
                bak.unlink()
            path.replace(bak)
    except OSError:
        pass


def _write(line_human: str, event: dict[str, Any]) -> None:
    human_path = thinking_log_path()
    json_path = diag_jsonl_path()
    with _lock:
        _rotate_if_needed(human_path)
        _rotate_if_needed(json_path)
        try:
            with human_path.open("a", encoding="utf-8") as f:
                f.write(line_human.rstrip() + "\n")
        except OSError:
            pass
        try:
            with json_path.open("a", encoding="utf-8") as f:
                f.write(json.dumps(event, ensure_ascii=False, default=str) + "\n")
        except OSError:
            pass


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def current_turn() -> str | None:
    return _turn_id.get()


def elapsed_ms() -> int | None:
    t0 = _turn_t0.get()
    if t0 is None:
        return None
    return int((time.perf_counter() - t0) * 1000)


def start_turn(message: str, *, source: str = "ask") -> str:
    """Begin a diagnostic turn. Returns turn id."""
    tid = uuid.uuid4().hex[:8]
    _turn_id.set(tid)
    _turn_t0.set(time.perf_counter())
    preview = " ".join((message or "").strip().split())
    if len(preview) > 160:
        preview = preview[:157] + "…"
    step(
        "turn_start",
        detail=preview or "(empty)",
        source=source,
        message_len=len(message or ""),
    )
    return tid


def end_turn(*, ok: bool = True, mode: str = "", speak: str = "", **extra: Any) -> None:
    preview = " ".join((speak or "").strip().split())
    if len(preview) > 120:
        preview = preview[:117] + "…"
    step(
        "turn_end",
        ok=ok,
        mode=mode or None,
        speak=preview or None,
        **extra,
    )
    _turn_id.set(None)
    _turn_t0.set(None)


def step(stage: str, *, detail: str = "", level: str = "info", **fields: Any) -> None:
    """Append one diagnostic step. Safe to call from anywhere."""
    tid = _turn_id.get() or "-"
    ms = elapsed_ms()
    ms_s = f"{ms:>6}ms" if ms is not None else "   ---"
    det = " ".join(str(detail).split()) if detail else ""
    if len(det) > 200:
        det = det[:197] + "…"
    stamp = datetime.now().strftime("%H:%M:%S")
    human = f"{stamp}  [{tid}]  {ms_s}  {stage}"
    if det:
        human += f"  —  {det}"
    # Extra compact hints on the human line
    for key in ("model", "pipeline", "cmd", "error", "path"):
        if fields.get(key) is not None:
            human += f"  ({key}={fields[key]})"
    event = {
        "ts": _now_iso(),
        "turn": tid if tid != "-" else None,
        "elapsed_ms": ms,
        "level": level,
        "stage": stage,
        "detail": detail or None,
        **{k: v for k, v in fields.items() if v is not None},
    }
    _write(human, event)


def error(stage: str, exc: BaseException, *, detail: str = "") -> None:
    step(
        stage,
        detail=detail or str(exc)[:200],
        level="error",
        error=type(exc).__name__,
        traceback="".join(traceback.format_exception(type(exc), exc, exc.__traceback__))[-1500:],
    )


@contextmanager
def span(stage: str, *, detail: str = "", **fields: Any) -> Iterator[None]:
    """Time a block; logs start + end with duration_ms."""
    t0 = time.perf_counter()
    step(f"{stage}:start", detail=detail, **fields)
    try:
        yield
    except Exception as exc:
        error(f"{stage}:error", exc, detail=detail)
        raise
    finally:
        dur = int((time.perf_counter() - t0) * 1000)
        step(f"{stage}:end", detail=detail, duration_ms=dur, **fields)


def tail_thinking(n: int = 80) -> str:
    path = thinking_log_path()
    if not path.is_file():
        return f"(no log yet — will appear at {path})"
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        return "\n".join(lines[-max(1, min(n, 500)) :])
    except OSError as exc:
        return f"(read failed: {exc})"


def paths() -> dict[str, str]:
    return {
        "thinking_log": str(thinking_log_path()),
        "diag_jsonl": str(diag_jsonl_path()),
        "log_dir": str(_log_dir()),
    }
