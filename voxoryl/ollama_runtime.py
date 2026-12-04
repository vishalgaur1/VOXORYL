"""Keep Ollama to ONE resident model on consumer GPUs (6GB etc.).

Ollama defaults to up to 3 loaded models per GPU. Chat (4B) + vision + embed
will thrash a 1660 Ti. We:
  - Cap loaded models when *we* start Ollama (OLLAMA_MAX_LOADED_MODELS=1)
  - Unload every other runner before loading the one we need
  - Use short keep_alive for chat; unload vision/embed immediately after use
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any

from voxoryl.config import settings

# Chat stays hot briefly for back-to-back commands; side models never stay.
CHAT_KEEP_ALIVE = "3m"
TRANSIENT_KEEP_ALIVE = 0  # unload right after response


def _base() -> str:
    base = (settings.ollama_base_url or "http://127.0.0.1:11434").rstrip("/")
    if not base.startswith("http"):
        base = f"http://{base}"
    return base


def list_loaded() -> list[dict[str, Any]]:
    try:
        with urllib.request.urlopen(f"{_base()}/api/ps", timeout=2.0) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        models = data.get("models") if isinstance(data, dict) else None
        return list(models) if isinstance(models, list) else []
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError):
        return []


def unload_model(name: str) -> dict[str, Any]:
    """Force-unload a model from VRAM/RAM (keep_alive=0)."""
    name = (name or "").strip()
    if not name:
        return {"ok": False, "error": "empty model"}
    payload = json.dumps({"model": name, "keep_alive": 0, "prompt": "", "stream": False}).encode()
    req = urllib.request.Request(
        f"{_base()}/api/generate",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=8.0) as resp:
            return {"ok": 200 <= resp.status < 300, "model": name, "unloaded": True}
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"ok": False, "model": name, "error": str(exc)[:200]}


def unload_others(keep: str) -> list[dict[str, Any]]:
    """Unload every loaded runner except `keep` (name or prefix match)."""
    keep = (keep or "").strip()
    keep_base = keep.split(":")[0] if keep else ""
    results: list[dict[str, Any]] = []
    for entry in list_loaded():
        name = str(entry.get("name") or entry.get("model") or "").strip()
        if not name:
            continue
        if keep and (name == keep or name.startswith(keep + ":") or name.split(":")[0] == keep_base):
            continue
        results.append(unload_model(name))
    return results


async def ensure_single_slot(model: str) -> None:
    """Before a heavy call: free VRAM so only this model can occupy the GPU."""
    import asyncio

    model = (model or "").strip()
    if not model:
        return
    await asyncio.to_thread(unload_others, model)
