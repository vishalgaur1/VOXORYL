"""Minimal smoke tests — keep public clone green."""

from __future__ import annotations


def test_import_voxoryl():
    import voxoryl

    assert getattr(voxoryl, "__version__", None)


def test_settings_load():
    from voxoryl.config import settings

    assert settings.voxoryl_port > 0
    assert str(settings.voxoryl_data_dir)


def test_software_knowledge_seed_has_no_hardcoded_owner_email():
    from voxoryl.software_knowledge import SEED

    blob = str(SEED.get("chrome", {}).get("profiles", {}))
    assert "vishalgaur2002" not in blob
    assert "neuoptic" not in blob.lower()


def test_reels_module_and_instagram_scaffold():
    from voxoryl import instagram, reels

    assert callable(reels.list_reels)
    assert callable(reels.ingest_url)
    assert callable(reels.import_collection)
    assert callable(reels.gate_reel)
    assert callable(reels.list_quarantined)
    assert callable(reels.collection_learned)
    assert callable(instagram.publish_reel)
    assert callable(instagram.is_configured)
    assert callable(instagram.list_recent_media)
    st = instagram.status()
    assert st.get("ok") is True
    assert "configured" in st
    assert "Jarvis" not in (st.get("hint") or "")
    assert "saved_note" in st


def test_reels_url_extract_and_heuristic_gate():
    from voxoryl.reels import _heuristic_gate, extract_urls_multiline

    text = (
        "https://www.instagram.com/reel/AAA/\n"
        "https://www.instagram.com/reel/BBB/\n"
    )
    urls = extract_urls_multiline(text)
    assert len(urls) == 2
    gate = _heuristic_gate(
        title="Shortcut tip",
        caption="Use this keyboard shortcut to speed up your workflow in VS Code",
        transcript="",
        summary="A reusable editor shortcut tip.",
    )
    assert gate["outcome"] in {"promote", "quarantine", "reject"}
    empty = _heuristic_gate(title="", caption="", transcript="", summary="")
    assert empty["outcome"] == "reject"


def test_user_data_paths_outside_repo_by_default():
    from voxoryl.paths import repo_root, resolve_data_dir, user_data_dir

    ud = user_data_dir()
    # Unless VOXORYL_USE_REPO_DATA is set, user data is not the clone root.
    import os

    if os.environ.get("VOXORYL_USE_REPO_DATA", "").strip() not in ("1", "true", "yes"):
        assert ud.resolve() != repo_root().resolve()
    data = resolve_data_dir(None)
    assert data.name == "data" or "data" in str(data).replace("\\", "/")
    assert "Jarvis" not in str(ud)


def test_model_planner_prefers_small_on_low_ram():
    from voxoryl.model_planner import plan_models

    hw = {
        "ok": True,
        "os": "Windows",
        "ram_gb": 8.0,
        "best_vram_gb": 0.0,
        "gpus": [],
        "cpu_cores": 4,
        "hardware_score": {"score": 2.0, "tier": "cpu_only"},
    }
    plan = plan_models(hw=hw, installed=[], prefer_installed=True)
    assert plan["ok"] is True
    chat = str(plan.get("chat_model") or "")
    # Must not recommend a huge default on 8GB / no VRAM
    assert "32b" not in chat.lower()
    assert "70b" not in chat.lower()


def test_env_config_form_schema():
    from voxoryl.env_config import ENV_FORM_FIELDS, form_schema

    assert any(f["key"] == "GROQ_API_KEY" for f in ENV_FORM_FIELDS)
    schema = form_schema(include_values=True, empty_only=False)
    assert schema.get("ok") is True
    assert schema.get("path")
    keys = {f["key"] for f in schema.get("fields") or []}
    assert "GROQ_API_KEY" in keys
    assert "VOXORYL_OWNER_NAME" in keys
    assert "Jarvis" not in str(schema)


def test_spoken_open_browser_and_youtube_are_real_commands():
    """'open browser' must launch Chrome; 'open youtube' must be the chrome pipeline."""
    from voxoryl.chrome_control import classify_chrome_intent
    from voxoryl.pipelines import match_pipeline
    from voxoryl.windows_ops import detect_app_name, is_open_app_request

    assert detect_app_name("open browser") == "chrome"
    assert detect_app_name("open the browser") == "chrome"
    assert detect_app_name("open notepad") == "notepad"
    assert is_open_app_request("hey voxy open browser")
    assert match_pipeline("open browser") == "windows"
    assert match_pipeline("open the browser") == "windows"
    assert match_pipeline("open youtube") == "chrome"
    assert match_pipeline("hey voxy open youtube") == "chrome"
    assert classify_chrome_intent("open youtube") == "instant_nav"
    assert classify_chrome_intent("open the browser and youtube into it") == "instant_nav"
    assert classify_chrome_intent("play the first video") == "youtube_play"


def test_open_browser_and_youtube_skips_llm(monkeypatch):
    """Plain open/launch phrases launch Chrome locally and never call the model."""
    import asyncio

    from voxoryl import agent, chrome_control, windows_ops

    opened: list[tuple[str, list[str] | None]] = []
    llm_calls = {"n": 0}

    def fake_open(app, **kwargs):
        opened.append((app, kwargs.get("extra_args")))
        return {"ok": True, "app": app, "launched": "chrome.exe", "speak": "", "action_only": True}

    async def refuse_llm(*_args, **_kwargs):
        llm_calls["n"] += 1
        raise AssertionError("LLM must not run for a plain open command")

    monkeypatch.setattr(windows_ops, "open_app", fake_open)
    monkeypatch.setattr(chrome_control, "learn", lambda *_a, **_k: {})
    monkeypatch.setattr(agent, "chat_local", refuse_llm)

    def no_append(*_a, **_k):
        return None

    async def no_compact():
        return False

    monkeypatch.setattr("voxoryl.chat_session.append", no_append)
    monkeypatch.setattr("voxoryl.chat_session.compact_if_needed", no_compact)

    phrases = [
        "open browser",
        "open the browser",
        "open youtube",
        "open browser and youtube into it",
        "open the browser and youtube into it",
        "hey voxy open the browser and youtube into it",
    ]
    for phrase in phrases:
        result = asyncio.run(agent.route_and_act(phrase))
        assert result.get("ok") is True, phrase
        assert result.get("llm_calls") == 0, phrase
        assert result.get("action_only") is True, phrase
        assert not str(result.get("speak") or "").strip(), phrase
        assert result.get("pipeline") == "instant", phrase

    assert llm_calls["n"] == 0
    assert all(app == "chrome" for app, _args in opened)
    youtube_launches = [args for _app, args in opened if args and any("youtube.com" in str(a) for a in args)]
    browser_only = [args for _app, args in opened if not args]
    assert len(browser_only) == 2
    assert len(youtube_launches) == 4
    assert chrome_control.instant_desktop_kind("play the second video on youtube") is None


def test_youtube_nav_launches_chrome_when_no_window(monkeypatch):
    """Site commands must start Chrome instead of sending keys at the widget."""
    import asyncio

    from voxoryl import chrome_control
    from voxoryl import wait_for
    from voxoryl import windows_ops

    launched: dict[str, str] = {}

    def fake_focus(*_needles):
        return {"ok": False, "error": "window not found"}

    def fake_open(app, **_kwargs):
        launched["app"] = app
        return {"ok": True, "app": app, "launched": "chrome.exe"}

    monkeypatch.setattr(windows_ops, "focus_window_by_title", fake_focus)
    monkeypatch.setattr(windows_ops, "open_app", fake_open)
    monkeypatch.setattr(chrome_control, "_hotkey", lambda *_a, **_k: {"ok": True})
    monkeypatch.setattr(chrome_control, "_paste", lambda *_a, **_k: {"ok": True})
    monkeypatch.setattr(chrome_control, "learn", lambda *_a, **_k: {})

    async def fast_sleep(_seconds):
        return None

    monkeypatch.setattr(chrome_control.asyncio, "sleep", fast_sleep)

    async def fake_wait(*_a, **_k):
        return {"ok": True, "verified": True, "url": "https://www.youtube.com/"}

    monkeypatch.setattr(wait_for, "wait_after_open", fake_wait)

    result = asyncio.run(chrome_control.chrome_new_tab_url("youtube"))
    assert launched.get("app") == "chrome"
    assert result.get("ok") is True
    assert "youtube.com" in str(result.get("url") or "")


def test_setup_wizard_script_exists():
    from pathlib import Path

    from voxoryl.paths import repo_root

    root = repo_root()
    assert (root / "scripts" / "setup_voxoryl.py").is_file()
    assert (root / "scripts" / "Setup VOXORYL.bat").is_file()
    assert (root / "scripts" / "Setup VOXORYL.command").is_file()
