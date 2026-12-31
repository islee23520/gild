from __future__ import annotations

import ast
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
STATUSLINE_DIR = REPO_ROOT / "statusline"
if str(STATUSLINE_DIR) not in sys.path:
    sys.path.insert(0, str(STATUSLINE_DIR))

import statusline  # noqa: E402
import statusline_ctl  # noqa: E402
import statusline_dash  # noqa: E402
import statusline_dash_omo  # noqa: E402
import statusline_dash_ui  # noqa: E402
import statusline_omo  # noqa: E402
import statusline_omo_ext  # noqa: E402
import statusline_prefs  # noqa: E402
import statusline_quota_cache as qc  # noqa: E402


def _iso_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, no_color: bool = True) -> Dict[str, Path]:
    paths = {
        "prefs": tmp_path / "statusline-prefs.json",
        "snap": tmp_path / "statusline-last.json",
        "focus": tmp_path / "statusline-focus.json",
        "agy_usage": tmp_path / "agy-usage.json",
        "settings": tmp_path / "settings.json",
        "surf": tmp_path / "surface",
        "mem": tmp_path / "mem-home",
        "omo_home": tmp_path / ".omo-home",
        "repo": tmp_path / "repo",
    }
    paths["repo"].mkdir(parents=True, exist_ok=True)
    (paths["repo"] / ".git").mkdir(exist_ok=True)
    paths["omo_home"].mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("OMO_STATUSLINE_PREFS_PATH", str(paths["prefs"]))
    monkeypatch.setenv("OMO_STATUSLINE_SNAPSHOT_PATH", str(paths["snap"]))
    monkeypatch.setenv("OMO_STATUSLINE_FOCUS_PATH", str(paths["focus"]))
    monkeypatch.setenv("OMO_AGY_USAGE_CACHE_PATH", str(paths["agy_usage"]))
    monkeypatch.setenv("OMO_AGY_SETTINGS_PATH", str(paths["settings"]))
    monkeypatch.setenv("OMO_SURFACE_BASE", str(paths["surf"]))
    monkeypatch.setenv("OMO_MEMORY_HOME", str(paths["mem"]))
    monkeypatch.setenv("OMO_HOME", str(paths["omo_home"]))
    monkeypatch.setenv("OMO_AGENT_READINESS_PATH", str(tmp_path / "missing-readiness.json"))
    monkeypatch.delenv("HC_TERMINAL_ID", raising=False)
    if no_color:
        monkeypatch.setenv("NO_COLOR", "1")
    else:
        monkeypatch.delenv("NO_COLOR", raising=False)
        monkeypatch.setenv("TERM", "xterm-256color")
    statusline_dash_omo.clear_cache()
    statusline_dash_ui._PREVIEW_CACHE = (None, [])
    return paths


def _write_cap(surf: Path, cid: str, payload: Dict[str, object]) -> Path:
    ck = hashlib.sha256(cid.encode("utf-8")).hexdigest()[:24]
    cdir = surf / ck
    cdir.mkdir(parents=True, exist_ok=True)
    cap_p = cdir / "capabilities_memory.json"
    doc: Dict[str, object] = {"schemaVersion": 1, "seq": 4, "conv_id": cid}
    doc.update(payload)
    cap_p.write_text(json.dumps(doc), encoding="utf-8")
    return cap_p


def test_new_modules_zero_plugin_imports() -> None:
    for name in ("statusline_omo_ext.py", "statusline_dash_omo.py"):
        src = (STATUSLINE_DIR / name).read_text(encoding="utf-8")
        tree = ast.parse(src, filename=name, feature_version=(3, 8))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert "plugins" not in alias.name
            elif isinstance(node, ast.ImportFrom) and node.module:
                assert "plugins" not in node.module


def test_quota_countdown_aging_and_window_map(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    paths = _iso_env(tmp_path, monkeypatch)
    now = 1_750_000_000.0
    assert statusline_omo_ext.window_seconds_for("5h") == 18000.0
    assert statusline_omo_ext.window_seconds_for("7d") == 604800.0
    assert statusline_omo_ext.window_seconds_for("weekly") == 604800.0
    assert statusline_omo_ext.window_seconds_for("gemini-5h") == 18000.0
    assert statusline_omo_ext.window_seconds_for("3p-weekly") == 604800.0
    assert statusline_omo_ext.window_seconds_for("custom", window_minutes=120) == 7200.0
    assert statusline_omo_ext.window_seconds_for("unknown") is None

    # Prefers absolute reset_time over stale reset_in_seconds
    abs_val = statusline_omo_ext.aged_reset_seconds(
        {"reset_time": now + 3600.0, "reset_in_seconds": 99999.0}, cache_ts=now - 500.0, now=now
    )
    assert abs_val is not None and abs(abs_val - 3600.0) < 0.01

    # Falls back to aged reset_in_seconds when no absolute timestamp exists; clock skew doesn't inflate
    assert statusline_omo_ext.aged_reset_seconds({"reset_in_seconds": 500.0}, cache_ts=now - 120.0, now=now) == 380.0
    assert statusline_omo_ext.aged_reset_seconds({"reset_in_seconds": 50.0}, cache_ts=now - 120.0, now=now) == 0.0
    assert statusline_omo_ext.aged_reset_seconds({"reset_in_seconds": 500.0}, cache_ts=now + 60.0, now=now) == 500.0

    # Integration with statusline_quota_cache.load_cached_agy_quota_with_ts
    paths["agy_usage"].write_text(
        json.dumps({"ts": now - 100.0, "quota": {"gemini-weekly": {"remaining_fraction": 0.5, "reset_in_seconds": 1000.0}}}),
        encoding="utf-8",
    )
    loaded, ts = qc.load_cached_agy_quota_with_ts(now)
    assert ts == now - 100.0 and loaded is not None
    assert loaded["gemini-weekly"]["reset_in_seconds"] == 900.0


def test_render_paced_bar_glyphs_width_bounds_and_behind_tint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _iso_env(tmp_path, monkeypatch, no_color=True)
    # Default prefs
    assert statusline_prefs.DEFAULTS["show_pace"] is True
    assert statusline_prefs.DEFAULTS["pace_unicode"] is False
    assert statusline_prefs.DEFAULTS["show_guards"] is True

    # ASCII `|` default, exact vis_width == width
    bar_ascii = statusline_omo_ext.render_paced_bar(46, 5, "", reset_in_sec=302400.0, window_sec=604800.0, show_pace=True, pace_unicode=False)
    assert bar_ascii == "██|░░" and statusline_prefs.vis_width(bar_ascii) == 5

    # Unicode `┊` opt-in only
    bar_uni = statusline_omo_ext.render_paced_bar(46, 5, "", reset_in_sec=302400.0, window_sec=604800.0, show_pace=True, pace_unicode=True)
    assert bar_uni == "██┊░░" and statusline_prefs.vis_width(bar_uni) == 5

    # Strict interior gates: width < 4, endpoints, show_pace=False
    assert "|" not in statusline_omo_ext.render_paced_bar(50, 3, "", reset_in_sec=9000.0, window_sec=18000.0)
    assert "|" not in statusline_omo_ext.render_paced_bar(50, 5, "", reset_in_sec=0.0, window_sec=18000.0)
    assert "|" not in statusline_omo_ext.render_paced_bar(50, 5, "", reset_in_sec=18000.0, window_sec=18000.0)
    assert "|" not in statusline_omo_ext.render_paced_bar(50, 5, "", reset_in_sec=900.0, window_sec=18000.0)   # idx=0
    assert "|" not in statusline_omo_ext.render_paced_bar(50, 5, "", reset_in_sec=17100.0, window_sec=18000.0) # idx=4
    assert "|" not in statusline_omo_ext.render_paced_bar(50, 5, "", reset_in_sec=9000.0, window_sec=18000.0, show_pace=False)

    # Color mode: behind pace (> 10% below ideal_rem) tints tick yellow/red, vis_width stays exact
    _iso_env(tmp_path, monkeypatch, no_color=False)
    bar_yellow = statusline_omo_ext.render_paced_bar(35, 5, "", reset_in_sec=302400.0, window_sec=604800.0)  # ideal=0.5, rem=0.35 -> yellow
    bar_red = statusline_omo_ext.render_paced_bar(15, 5, "", reset_in_sec=302400.0, window_sec=604800.0)     # ideal=0.5, rem=0.15 -> red
    assert "\x1b[33m|\x1b[0m" in bar_yellow and statusline_prefs.vis_width(bar_yellow) == 5
    assert "\x1b[31m|\x1b[0m" in bar_red and statusline_prefs.vis_width(bar_red) == 5


def test_trust_pill_bounded_reader_summary_extension_and_mem_suffix(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    paths = _iso_env(tmp_path, monkeypatch)
    cid = "conv-trust"

    # Healthy / missing guardrails -> ZERO Trust tokens
    assert statusline_omo_ext.format_trust_pill(None) is None
    _write_cap(paths["surf"], cid, {"guardrails": {"alert_count": 0, "claim_unverified": False, "doom_loop_active": False, "stale_guard_active": False}})
    healthy_doc = statusline_omo_ext.load_capabilities_doc(cid)
    assert healthy_doc is not None and statusline_omo_ext.format_trust_pill(healthy_doc) is None

    # Individual & consolidated pills + show_guards=False
    assert statusline_omo_ext.format_trust_pill({"guardrails": {"claim_unverified": True}}) == "!claim"
    assert statusline_omo_ext.format_trust_pill({"guardrails": {"doom_loop_active": True, "doom_loop_count": 3}}) == "!doom:3"
    assert statusline_omo_ext.format_trust_pill({"guardrails": {"stale_guard_active": True}}) == "!stale"
    assert statusline_omo_ext.format_trust_pill({"guardrails": {"claim_unverified": True, "doom_loop_active": True}}) == "!2 trust"
    assert statusline_omo_ext.format_trust_pill({"guardrails": {"claim_unverified": True}}, show_guards=False) is None

    # Bounded <= 32 KiB & symlink rejection
    big_p = paths["surf"] / "big.json"
    big_p.parent.mkdir(parents=True, exist_ok=True)
    big_p.write_text(json.dumps({"pad": "x" * 40000}), encoding="utf-8")
    assert statusline_omo_ext.read_json_bounded(str(big_p)) is None
    if os.name != "nt":
        link_p = paths["surf"] / "link.json"
        link_p.symlink_to(paths["prefs"] if paths["prefs"].exists() else big_p)
        assert statusline_omo_ext.read_json_bounded(str(link_p)) is None

    # Calm / actionable memory suffix
    assert statusline_omo_ext.format_memfs_suffix(0, False, False) == ""
    assert statusline_omo_ext.format_memfs_suffix(2, False, False) == " kibitz:2"
    assert statusline_omo_ext.format_memfs_suffix(0, True, True) == " ref! dream!"
    assert statusline_omo_ext.format_memfs_suffix(3, True, False) == " kibitz:3 ref!"

    # omo_summary keeps all 9 legacy keys frozen + mirrors additive guardrails/mem signals
    _write_cap(paths["surf"], cid, {
        "modes": {"keywords": ["ULW"], "armed": True, "goal_loop": "running", "compound_mode": ""},
        "memfs": {"enabled": True, "head_sha": "deadbeef1234", "system_tokens_est": 500, "system_token_cap": 2500, "reflection_due": True, "dream_overdue": False, "kibitz": {"surfaced_count": 2}},
        "capabilities": {"by_role": {"skill_catalog": {"connected": True}}},
        "guardrails": {"alert_count": 1, "claim_unverified": True, "doom_loop_active": False, "doom_loop_count": 0, "stale_guard_active": False, "nested_pending": 2},
    })
    summ = statusline_prefs._load_omo_summary(cid)
    assert summ is not None
    legacy_9 = {"seq", "keywords", "armed", "goal_loop", "compound_mode", "memfs_head", "memfs_tokens_est", "kibitz_count", "active_cap_roles"}
    assert legacy_9.issubset(set(summ.keys()))
    assert summ["reflection_due"] is True and summ["dream_overdue"] is False and summ["system_token_cap"] == 2500
    assert summ["guardrails"]["claim_unverified"] is True and summ["guardrails"]["nested_pending"] == 2


def test_hc_parked_vs_running_and_narrow_line1_priority(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    paths = _iso_env(tmp_path, monkeypatch)
    cid = "conv-prio"
    now = time.time()
    paths["surf"].mkdir(parents=True, exist_ok=True)
    (paths["surf"] / "_hc_lanes.json").write_text(json.dumps({"lanes": {
        "l1": {"lane_id": "t1", "model": "codex-sol", "status": "running", "conv_id": cid, "ts": now},
        "l2": {"lane_id": "t2", "model": "codex-quick", "status": "paused", "conv_id": cid, "ts": now},
    }}), encoding="utf-8")
    gdir = paths["repo"] / ".omo" / "ulw-loop" / cid
    gdir.mkdir(parents=True, exist_ok=True)
    (gdir / "goals.json").write_text(json.dumps({"driverStatus": "running", "goals": [{"id": "G001", "title": "Ship v5.1", "status": "running", "successCriteria": [{"text": "Tests green", "status": "pending", "stale": True}]}]}), encoding="utf-8")
    _write_cap(paths["surf"], cid, {
        "memfs": {"enabled": True, "head_sha": "abcdef01", "system_tokens_est": 300, "system_token_cap": 2500, "reflection_due": True, "dream_overdue": True, "kibitz": {"surfaced_count": 1}},
        "guardrails": {"alert_count": 1, "claim_unverified": True},
    })
    payload: Dict[str, object] = {
        "conversation_id": cid, "cwd": str(paths["repo"]), "terminal_width": 120,
        "quota": {"gemini-weekly": {"remaining_fraction": 0.46, "reset_in_seconds": 302400}},
    }
    wide_out = statusline.render(payload)
    assert "!claim" in wide_out.splitlines()[0]
    assert "hc ▶1 ⏸1" in wide_out and "⏸" in wide_out

    for w in (44, 60):
        narrow_out = statusline.render({**payload, "terminal_width": w})
        lines = narrow_out.splitlines()
        assert lines and all(statusline_prefs.vis_width(ln) <= max(24, w - 2) for ln in lines)
        assert "!claim" in lines[0] and "ref!" in lines[0] and "dream!" in lines[0] and "goal G001" in lines[0]

    # Healthy session emits ZERO `!` trust tokens
    _write_cap(paths["surf"], cid, {"guardrails": {"alert_count": 0}})
    clean_out = statusline.render({**payload, "terminal_width": 100})
    assert "!claim" not in clean_out and "!doom" not in clean_out and "!stale" not in clean_out and "trust" not in clean_out


def test_four_tab_cockpit_lazy_ttl_clear_states_and_box_geometry(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    paths = _iso_env(tmp_path, monkeypatch)
    cid = "conv-tab4"
    paths["snap"].write_text(json.dumps({"conversation_id": cid, "cwd": str(paths["repo"])}), encoding="utf-8")

    # Tab isolation: collect_omo_tab_state runs ONLY when tab == 3!
    seen_calls: List[str] = []
    real_collect = statusline_dash_omo.collect_omo_tab_state

    def _spy_collect(*a: object, **kw: object) -> statusline_dash.JsonMap:
        seen_calls.append(str(kw.get("conv_id") or ""))
        return real_collect(*a, **kw)  # type: ignore[arg-type]

    monkeypatch.setattr(statusline_dash_omo, "collect_omo_tab_state", _spy_collect)
    for t in (0, 1, 2):
        st_other = statusline_dash.collect_live_state(cwd=str(paths["repo"]), tab=t)
        assert "omo_tab" not in st_other
    assert seen_calls == []

    # Populate OmO artifacts & JSONC routing config + upstream-adapt.json
    (paths["omo_home"] / "agy-omo.jsonc").write_text('// comment\n{"routing_strategy": "omo-hybrid", "reasoning_floor": "neon", "cross_harness": {"disabled_harnesses": ["claude"],},}\n', encoding="utf-8")
    (paths["omo_home"] / "upstream-adapt.json").write_text(json.dumps({"version": "2.4.1"}), encoding="utf-8")
    (paths["repo"] / ".omo").mkdir(parents=True, exist_ok=True)
    (paths["repo"] / ".omo" / "boulder.json").write_text(json.dumps({"works": {"w1": {"status": "running", "session_ids": [cid]}, "w2": {"status": "running", "session_ids": ["other"]}}}), encoding="utf-8")
    gdir = paths["repo"] / ".omo" / "ulw-loop" / cid
    gdir.mkdir(parents=True, exist_ok=True)
    (gdir / "goals.json").write_text(json.dumps({"driverStatus": "running", "goals": [{"id": "G002", "title": "Cockpit Ledger", "status": "running", "successCriteria": [{"text": "Box bounds", "status": "completed"}, {"text": "TTL cache", "status": "pending", "stale": True}]}]}), encoding="utf-8")

    # Clear guardrail state renders explicit clear string (NOT blank!)
    _write_cap(paths["surf"], cid, {
        "memfs": {"enabled": True, "head_sha": "12345678abcd", "head_updated_at": "2026-12-30T00:00:00Z", "system_tokens_est": 420, "system_token_cap": 2500, "reflection_due": False, "dream_overdue": False, "kibitz": {"surfaced_count": 2}},
        "guardrails": {"alert_count": 0},
    })
    st_omo = statusline_dash.collect_live_state(cwd=str(paths["repo"]), tab=3)
    assert seen_calls == [cid] and "omo_tab" in st_omo

    # TTL cache prevents disk re-read within OMO_TAB_TTL_SEC
    _write_cap(paths["surf"], cid, {"guardrails": {"alert_count": 1, "claim_unverified": True}})
    cached_res = real_collect([str(paths["repo"])], cid, cwd=str(paths["repo"]), now=float(st_omo["ts"]))
    assert cached_res["guardrails"]["active"] is False

    # Box geometry across all required viewports & all 4 tabs
    for cols, rows in ((36, 10), (44, 12), (73, 20), (100, 24), (120, 32)):
        for tab in (0, 1, 2, 3):
            lines, _ = statusline_dash.build_dashboard_lines(st_omo, tab=tab, cursor=0, show_detail=True, msg="ok", cols=cols, rows=rows)
            assert 1 <= len(lines) <= rows
            assert all(statusline_prefs.vis_width(ln) <= cols for ln in lines), (cols, rows, tab, lines)
            if cols >= 44 and rows >= 12:
                joined = "\n".join(lines)
                assert joined.count("╭") == 1 and joined.count("╮") == 1 and joined.count("╰") == 1 and joined.count("╯") == 1
                expected_lbl = "4:OmO"
                assert expected_lbl in joined
                if cols < 74:
                    assert "1:Over" in joined and "2:Pipe" in joined and "3:Set" in joined
                else:
                    assert "1:Overview" in joined and "2:Pipeline" in joined and "3:Settings" in joined

    tab4_txt = "\n".join(statusline_dash.build_dashboard_lines(st_omo, tab=3, cols=100, rows=24)[0])
    assert "✓ guardrails clear (claim · doom · stale · nested)" in tab4_txt
    assert "HEAD 12345678" in tab4_txt and "420/2500" in tab4_txt and "kibitz:2" in tab4_txt
    assert "G002" in tab4_txt and "✓" in tab4_txt and "[stale]" in tab4_txt and "1/2" in tab4_txt
    assert "omo-hybrid" in tab4_txt and "floor:neon" in tab4_txt and "off:[claude]" in tab4_txt and "upstream 2.4.1" in tab4_txt

    # Keys 1-4 and `% 4` wrap + `u` invalidates TTL cache
    assert statusline_dash._handle_key("4", 0, 0, False, [], st_omo)[0] == 3
    assert statusline_dash._handle_key("RIGHT", 3, 0, False, [], st_omo)[0] == 0
    assert statusline_dash._handle_key("LEFT", 0, 0, False, [], st_omo)[0] == 3
    assert statusline_dash._handle_key("l", 2, 0, False, [], st_omo)[0] == 3
    assert statusline_dash._handle_key("h", 0, 0, False, [], st_omo)[0] == 3

    # CLI `--tab omo`, `--tab=3`, `--tab 3` support
    for extra in (["dash", "--tab", "omo", "--once"], ["dash", "--tab=3", "--once"]):
        capsys.readouterr()
        assert statusline_ctl.run_cli(extra) == 0
        out = capsys.readouterr().out
        assert "4:OmO" in out and "Trust" in out


def test_isolated_py_minus_i_execution(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    paths = _iso_env(tmp_path, monkeypatch)
    cid = "conv-iso-i"
    _write_cap(paths["surf"], cid, {"guardrails": {"alert_count": 1, "doom_loop_active": True, "doom_loop_count": 3}})
    env = dict(os.environ)
    res = subprocess.run(
        [sys.executable, "-X", "utf8", "-I", str(STATUSLINE_DIR / "statusline.py")],
        input=json.dumps({"conversation_id": cid, "cwd": str(paths["repo"]), "terminal_width": 80, "quota": {"gemini-weekly": {"remaining_fraction": 0.46, "reset_in_seconds": 302400}}}),
        env=env, capture_output=True, text=True, timeout=10,
    )
    assert res.returncode == 0
    assert "!doom:3" in res.stdout.splitlines()[0]
    assert "██|░" in res.stdout
