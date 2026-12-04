from __future__ import annotations

"""
Chrome DevTools MCP — real browser control via Google's chrome-devtools-mcp.

Uses the official `chrome-devtools` CLI (same tools as the MCP server: new_page,
navigate_page, take_snapshot, click, fill, …). Prefer attaching to the user's
running Chrome (CDP / --autoConnect) so logins/cookies stay intact.
"""

import json
import os
import re
import shutil
import subprocess
import time
from functools import lru_cache
from pathlib import Path
from typing import Any

CHROME_CDP_PORT = int(os.environ.get("VOXORYL_CHROME_CDP_PORT") or "9222")


def _creationflags() -> int:
    return int(getattr(subprocess, "CREATE_NO_WINDOW", 0)) if os.name == "nt" else 0


@lru_cache(maxsize=1)
def chrome_devtools_bin() -> str | None:
    """Resolve chrome-devtools.js from npx cache or PATH."""
    which = shutil.which("chrome-devtools") or shutil.which("chrome-devtools.cmd")
    if which:
        return which
    roots = [
        Path(os.environ.get("LOCALAPPDATA", "")) / "npm-cache" / "_npx",
        Path(os.environ.get("APPDATA", "")) / "npm" / "node_modules",
    ]
    for root in roots:
        if not root.exists():
            continue
        for hit in root.rglob("chrome-devtools.js"):
            # Prefer the bin under chrome-devtools-mcp package
            if "chrome-devtools-mcp" in str(hit) and "bin" in str(hit):
                return str(hit)
    return None


def cdp_available(timeout_s: float = 0.35) -> bool:
    import urllib.request

    try:
        urllib.request.urlopen(
            f"http://127.0.0.1:{CHROME_CDP_PORT}/json/version",
            timeout=timeout_s,
        )
        return True
    except Exception:
        return False


def _run_cli(*args: str, timeout_s: float = 45.0) -> dict[str, Any]:
    bin_path = chrome_devtools_bin()
    node = shutil.which("node")
    if bin_path and bin_path.endswith(".js") and node:
        cmd = [node, bin_path, *args]
    elif bin_path:
        cmd = [bin_path, *args]
    else:
        npx = shutil.which("npx.cmd") or shutil.which("npx")
        if not npx:
            return {"ok": False, "error": "chrome_devtools_cli_missing", "hint": "npm i -g chrome-devtools-mcp"}
        # npx runs the package CLI entry
        cmd = [npx, "-y", "chrome-devtools-mcp@latest", *args]
        # Actually the CLI is `chrome-devtools` binary inside the package —
        # use npx chrome-devtools-mcp's sibling via node after ensure.
        cmd = [npx, "-y", "--package=chrome-devtools-mcp", "chrome-devtools", *args]

    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout_s,
            creationflags=_creationflags(),
        )
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "chrome_mcp_timeout", "cmd": cmd[:6]}
    except FileNotFoundError as exc:
        return {"ok": False, "error": str(exc)}

    out = (proc.stdout or "").strip()
    err = (proc.stderr or "").strip()
    parsed: Any = None
    if out:
        # CLI often prints JSON; sometimes Markdown — try JSON first / last object
        try:
            parsed = json.loads(out)
        except Exception:
            m = re.search(r"(\{[\s\S]*\}|\[[\s\S]*\])\s*$", out)
            if m:
                try:
                    parsed = json.loads(m.group(1))
                except Exception:
                    parsed = None
    ok = proc.returncode == 0
    return {
        "ok": ok,
        "code": proc.returncode,
        "data": parsed,
        "stdout": out[-2000:],
        "stderr": err[-1200:],
        "cmd": [str(c) for c in cmd[:8]],
    }


def stop_daemon() -> dict[str, Any]:
    return _run_cli("stop", timeout_s=20.0)


def ensure_daemon(*, attach_existing: bool = True, force_launch: bool = False) -> dict[str, Any]:
    """Start chrome-devtools-mcp daemon; attach to user Chrome when possible."""
    st = _run_cli("status", timeout_s=15.0)
    running = bool(st.get("ok") and (st.get("stdout") or "").lower().find("running") >= 0)

    if running and not force_launch:
        return {"ok": True, "already": True, "status": st}

    if running and force_launch:
        stop_daemon()
        time.sleep(0.4)

    args = ["start", "--no-usage-statistics"]
    mode = "launch"
    if not force_launch and attach_existing and cdp_available():
        args.append(f"--browserUrl=http://127.0.0.1:{CHROME_CDP_PORT}")
        mode = "browserUrl"
    elif not force_launch and attach_existing:
        # Chrome 144+: enable at chrome://inspect/#remote-debugging
        args.append("--autoConnect")
        mode = "autoConnect"
    else:
        # Launch a DevTools-managed Chrome (still real MCP — not hotkeys)
        args.extend(["--channel=stable"])
        mode = "launch"

    started = _run_cli(*args, timeout_s=90.0)
    st2 = _run_cli("status", timeout_s=15.0)
    ok = bool(started.get("ok") or (st2.get("ok") and "running" in (st2.get("stdout") or "").lower()))
    return {"ok": ok, "start": started, "status": st2, "mode": mode, "attach": attach_existing}


def list_pages() -> dict[str, Any]:
    ensure_daemon()
    return _run_cli("list_pages", timeout_s=30.0)


def new_page(url: str, *, background: bool = False) -> dict[str, Any]:
    """Open URL in a new tab via Chrome DevTools MCP."""
    url = (url or "").strip()
    if not url:
        return {"ok": False, "error": "empty_url"}
    ensure_daemon()
    args = ["new_page", url]
    if background:
        args.extend(["--background", "true"])
    out = _run_cli(*args, timeout_s=60.0)
    # autoConnect daemon without remote-debugging → relaunch MCP Chrome
    err_txt = f"{out.get('stdout') or ''} {out.get('stderr') or ''}".lower()
    if not out.get("ok") and (
        "could not connect to chrome" in err_txt
        or "devtoolsactiveport" in err_txt
        or "remote debugging" in err_txt
    ):
        ensure_daemon(attach_existing=False, force_launch=True)
        out = _run_cli(*args, timeout_s=90.0)
    data = out.get("data")
    page_id = None
    if isinstance(data, dict):
        pages = data.get("pages") or []
        if pages:
            for p in reversed(pages):
                if url.rstrip("/") in str(p.get("url") or ""):
                    page_id = p.get("id")
                    break
            if page_id is None and pages:
                page_id = pages[-1].get("id")
    # Some CLI successes return pages JSON without exit 0 edge cases — treat pages as ok
    if not out.get("ok") and isinstance(data, dict) and data.get("pages"):
        out["ok"] = True
    return {
        "ok": bool(out.get("ok")),
        "method": "chrome_devtools_mcp",
        "pageId": page_id,
        "url": url,
        "result": out,
        "speak": "" if out.get("ok") else "Couldn't open that page via Chrome MCP.",
        "action_only": True,
    }


def navigate_page(page_id: int | str, url: str) -> dict[str, Any]:
    ensure_daemon()
    out = _run_cli("navigate_page", str(page_id), "--url", url, timeout_s=60.0)
    return {
        "ok": bool(out.get("ok")),
        "method": "chrome_devtools_mcp",
        "pageId": page_id,
        "url": url,
        "result": out,
        "action_only": True,
    }


def take_snapshot(page_id: int | str, *, verbose: bool = False) -> dict[str, Any]:
    ensure_daemon()
    args = ["take_snapshot", str(page_id)]
    if verbose:
        args.extend(["--verbose", "true"])
    return _run_cli(*args, timeout_s=45.0)


def click_uid(page_id: int | str, uid: str) -> dict[str, Any]:
    ensure_daemon()
    out = _run_cli("click", str(page_id), str(uid), timeout_s=30.0)
    return {"ok": bool(out.get("ok")), "result": out, "action_only": True}


def fill_uid(page_id: int | str, uid: str, text: str) -> dict[str, Any]:
    ensure_daemon()
    out = _run_cli("fill", str(page_id), str(uid), text, timeout_s=30.0)
    return {"ok": bool(out.get("ok")), "result": out, "action_only": True}


def _pick_page_id(prefer_url_substr: str | None = None) -> int | None:
    pages = list_pages()
    data = pages.get("data") or {}
    plist = data.get("pages") if isinstance(data, dict) else None
    if not isinstance(plist, list) or not plist:
        return None
    needle = (prefer_url_substr or "").lower()
    if needle:
        for p in plist:
            if needle in str(p.get("url") or "").lower() or needle in str(p.get("title") or "").lower():
                try:
                    return int(p.get("id"))
                except Exception:
                    continue
    for p in plist:
        if p.get("selected"):
            try:
                return int(p.get("id"))
            except Exception:
                pass
    try:
        return int(plist[-1].get("id"))
    except Exception:
        return None


def open_url_in_chrome(url: str) -> dict[str, Any]:
    """Primary entry: MCP new_page, with CDP /json/new fallback."""
    url = (url or "").strip()
    if not (url.startswith("http://") or url.startswith("https://")):
        return {"ok": False, "error": "need_http_url", "url": url}

    # Fast path: CDP HTTP when the user already enabled remote debugging
    if cdp_available():
        import urllib.parse
        import urllib.request

        try:
            req = urllib.request.Request(
                f"http://127.0.0.1:{CHROME_CDP_PORT}/json/new?{urllib.parse.quote(url, safe='')}",
                method="PUT",
            )
            with urllib.request.urlopen(req, timeout=8) as resp:
                body = json.loads(resp.read().decode("utf-8", errors="replace"))
            return {
                "ok": True,
                "method": "cdp_json_new",
                "url": body.get("url") or url,
                "id": body.get("id"),
                "speak": "",
                "action_only": True,
            }
        except Exception as exc:
            cdp_err = str(exc)
    else:
        cdp_err = "cdp_unavailable"

    mcp = new_page(url)
    if mcp.get("ok"):
        return mcp
    mcp["cdp_error"] = cdp_err
    return mcp


def page_act_add_to_cart(goal: str = "") -> dict[str, Any]:
    """Snapshot the active page and click an Add to cart / similar control via MCP uids."""
    page_id = _pick_page_id()
    if page_id is None:
        return {
            "ok": False,
            "speak": "No Chrome page attached via MCP — open a site first, or enable Remote Debugging.",
            "action_only": True,
        }
    snap = take_snapshot(page_id, verbose=True)
    text = (snap.get("stdout") or "") + "\n" + json.dumps(snap.get("data") or {})
    # uid patterns from a11y snapshot lines: uid=1_12 button "Add to Cart"
    patterns = [
        r'uid[=:]?\s*([0-9_]+)\b[^\n]{0,120}(?:add\s+to\s+cart|add\s+to\s+basket|add\s+item)',
        r'(?:add\s+to\s+cart|add\s+to\s+basket)[^\n]{0,80}uid[=:]?\s*([0-9_]+)',
        r'uid[=:]?\s*([0-9_]+)\b[^\n]{0,80}\bbutton\b[^\n]{0,40}\badd\b',
    ]
    uid = None
    low = text.lower()
    for pat in patterns:
        m = re.search(pat, low, re.I)
        if m:
            uid = m.group(1)
            break
    if not uid:
        return {
            "ok": False,
            "speak": "Couldn't find an Add to cart button on the page — open a product first.",
            "snapshot_ok": bool(snap.get("ok")),
            "goal": goal,
            "action_only": True,
            "method": "chrome_devtools_mcp",
        }
    clicked = click_uid(page_id, uid)
    return {
        "ok": bool(clicked.get("ok")),
        "method": "chrome_devtools_mcp",
        "pageId": page_id,
        "uid": uid,
        "clicked": clicked,
        "speak": "" if clicked.get("ok") else "Couldn't click Add to cart.",
        "action_only": True,
    }


def chrome_mcp_status() -> dict[str, Any]:
    return {
        "ok": True,
        "cli": chrome_devtools_bin(),
        "cdp": cdp_available(),
        "cdp_port": CHROME_CDP_PORT,
        "daemon": _run_cli("status", timeout_s=12.0),
        "hint": (
            "For your logged-in Chrome: chrome://inspect/#remote-debugging → enable, "
            f"or start Chrome with --remote-debugging-port={CHROME_CDP_PORT}."
        ),
    }
