"""Cross-runtime Rust gild-agent-core <-> Python statusline parity tests (v5.1.0 Wave 0 + Wave 2)."""
from __future__ import annotations

import datetime
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
STATUSLINE_DIR = REPO_ROOT / "statusline"
if str(STATUSLINE_DIR) not in sys.path:
    sys.path.insert(0, str(STATUSLINE_DIR))
import statusline_prefs  # noqa: E402
STATUSLINE_PY = REPO_ROOT / "statusline" / "statusline.py"
RUST_BIN = REPO_ROOT / "crates" / "gild-agent-core" / "target" / "release" / ("gild-agent-core.exe" if os.name == "nt" else "gild-agent-core")


def _run_pair(tmp_path: Path, payload: Dict[str, object], surf_dir: Path) -> tuple[str, str, Dict[str, object], Dict[str, object]]:
    if not RUST_BIN.is_file():
        pytest.skip(f"Rust release binary not built at {RUST_BIN}")
    home = tmp_path / "home"
    home.mkdir(exist_ok=True)
    py_snap, rs_snap = tmp_path / "py-snap.json", tmp_path / "rs-snap.json"
    prefs = tmp_path / "prefs.json"
    prefs.write_text(json.dumps({"show_pace": True, "pace_unicode": False, "show_guards": True}), encoding="utf-8")
    base_env = {
        **os.environ,
        "HOME": str(home),
        "USERPROFILE": str(home),
        "NO_COLOR": "1",
        "OMO_SURFACE_BASE": str(surf_dir),
        "OMO_STATUSLINE_PREFS_PATH": str(prefs),
        "OMO_HOME": str(tmp_path / "omo"),
        "OMO_MEMORY_HOME": str(tmp_path / "mem"),
        "OMO_DISABLE_BG_PROBES": "1",
    }
    raw = json.dumps(payload)
    py_res = subprocess.run([sys.executable, "-X", "utf8", "-I", str(STATUSLINE_PY)], input=raw, capture_output=True, text=True, env={**base_env, "OMO_STATUSLINE_SNAPSHOT_PATH": str(py_snap)}, timeout=15)
    rs_res = subprocess.run([str(RUST_BIN), "statusline"], input=raw, capture_output=True, text=True, env={**base_env, "OMO_STATUSLINE_SNAPSHOT_PATH": str(rs_snap)}, timeout=15)
    assert py_res.returncode == 0, py_res.stderr
    assert rs_res.returncode == 0, rs_res.stderr
    return py_res.stdout.strip(), rs_res.stdout.strip(), json.loads(py_snap.read_text(encoding="utf-8")), json.loads(rs_snap.read_text(encoding="utf-8"))


def test_rust_python_parity_pace_trust_allowlist_and_omo_summary(tmp_path: Path) -> None:
    cid = "conv:parity/special@id"
    surf = tmp_path / "surf"
    cdir = surf / hashlib.sha256(cid.encode("utf-8")).hexdigest()[:24]
    cdir.mkdir(parents=True)
    cap = {
        "schemaVersion": 1,
        "seq": 5,
        "conv_id": cid,
        "cwd": str(tmp_path),
        "updated_at": "2026-12-31T10:00:00Z",
        "modes": {"keywords": ["ULW-LOOP"], "armed": True, "goal_loop": "running", "compound_mode": "ulw-loop"},
        "capabilities": {"by_role": {"skill_catalog": {"connected": True, "loaded_skills": ["ulw-plan", "review-work"]}}, "recent_events": []},
        "memfs": {"enabled": True, "agent_id": "demo", "head_sha": "abcdef123456", "system_tokens_est": 900, "system_token_cap": 4000, "steps_since_reflection": 4, "reflection_due": True, "dream_overdue": False, "kibitz": {"surfaced_count": 2, "last_paths": ["notes/a.md"]}},
        "guardrails": {"alert_count": 1, "claim_unverified": True, "claim_flagged_count": 1, "edit_verify_pending": True, "edit_debt_files": 1, "doom_loop_active": False, "doom_loop_max_streak": 0, "stale_guard_active": False, "nested_pending": 1, "compaction_epoch": 2, "observed_at": "2026-12-31T10:00:00Z"},
    }
    (cdir / "capabilities_memory.json").write_text(json.dumps(cap), encoding="utf-8")
    payload = {
        "conversation_id": cid,
        "cwd": str(tmp_path),
        "terminal_width": 100,
        "agent_state": "working",
        "secret_rogue_field": "ghp_SHOULD_NOT_BE_SAVED_1234567890",
        "model": {"id": "gemini-4-neon-high", "quota_bucket": "gemini"},
        "quota": {"gemini-weekly": {"remaining_fraction": 0.62, "reset_in_seconds": 302400}},
        "subagents": [{"name": f"sub-{i}", "status": "running", "secret": "drop"} for i in range(20)],
    }
    py_out, rs_out, py_snap, rs_snap = _run_pair(tmp_path, payload, surf)
    assert "!claim" in py_out and "!claim" in rs_out
    assert "G7d 62% ██|░░" in py_out and "G7d 62% ██|░░" in rs_out
    assert "secret_rogue_field" not in py_snap and "secret_rogue_field" not in rs_snap
    assert len(py_snap.get("subagents") or []) == 16 and len(rs_snap.get("subagents") or []) == 16
    assert all("secret" not in s for s in (rs_snap.get("subagents") or []))
    py_sum, rs_sum = py_snap.get("omo_summary") or {}, rs_snap.get("omo_summary") or {}
    for k in ("seq", "keywords", "armed", "goal_loop", "compound_mode", "memfs_head", "memfs_tokens_est", "kibitz_count", "active_cap_roles", "reflection_due", "dream_overdue", "system_token_cap", "kibitz_paths", "loaded_skills"):
        assert py_sum.get(k) == rs_sum.get(k), f"omo_summary mismatch on {k}: py={py_sum.get(k)!r} rs={rs_sum.get(k)!r}"
    assert (py_sum.get("guardrails") or {}) == (rs_sum.get("guardrails") or {})


def test_rust_python_parity_worktree_commondir_and_kibitz_sha_suffix(tmp_path: Path) -> None:
    repo = tmp_path / "main-repo"
    wt = tmp_path / "wt-branch"
    repo.mkdir()
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    subprocess.run(["git", "-C", str(repo), "config", "user.email", "test@example.com"], check=True)
    subprocess.run(["git", "-C", str(repo), "config", "user.name", "Test"], check=True)
    (repo / "README.md").write_text("hi\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(repo), "add", "README.md"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "init"], check=True)
    subprocess.run(["git", "-C", str(repo), "worktree", "add", "-q", "-b", "wt1", str(wt)], check=True)

    # Seed memfs repo keyed by main-repo path (resolving via commondir!) + kibitz ledger with special-char conv_id
    slug_src = os.path.realpath(str(repo))
    slug = f"{Path(slug_src).name}-{hashlib.sha256(slug_src.encode('utf-8')).hexdigest()[:8]}"
    mem_agent = tmp_path / "mem" / "agents" / slug
    (mem_agent / "repo" / ".git").mkdir(parents=True)
    cid = "sess:with/special@chars"
    sc = "sess_with_special_chars"
    safe_id = f"{sc[:40]}-{hashlib.sha256(cid.encode('utf-8')).hexdigest()[:8]}"
    ledger_dir = mem_agent / "runtime" / "recall" / "ledger"
    ledger_dir.mkdir(parents=True)
    (ledger_dir / f"{safe_id}.json").write_text(json.dumps({"surfaced": {"notes/x.md": 1}, "ts": time.time()}), encoding="utf-8")

    payload = {"conversation_id": cid, "cwd": str(wt), "terminal_width": 110, "agent_state": "working"}
    py_out, rs_out, _, _ = _run_pair(tmp_path, payload, tmp_path / "surf")
    assert "kibitz:1" in py_out and "kibitz:1" in rs_out


def test_rust_python_parity_live_reset_time_combining_kana_kibitz_max_and_narrow_goal(tmp_path: Path) -> None:
    cid = "conv-parity-p2"
    surf = tmp_path / "surf"
    cdir = surf / hashlib.sha256(cid.encode("utf-8")).hexdigest()[:24]
    cdir.mkdir(parents=True)

    # P2 #10: mirror kibitz_count=3 > ledger surfaced=1 -> both emit kibitz:3
    repo = tmp_path / "repo"
    (repo / ".git").mkdir(parents=True)
    slug_src = os.path.realpath(str(repo))
    slug = f"{Path(slug_src).name}-{hashlib.sha256(slug_src.encode('utf-8')).hexdigest()[:8]}"
    ledger_dir = tmp_path / "mem" / "agents" / slug / "runtime" / "recall" / "ledger"
    (tmp_path / "mem" / "agents" / slug / "repo" / ".git").mkdir(parents=True)
    ledger_dir.mkdir(parents=True)
    (ledger_dir / f"{cid}.json").write_text(json.dumps({"surfaced": {"notes/a.md": 1}, "ts": time.time()}), encoding="utf-8")

    # P2 #9 & #11: active goal with stale criteria + combining kana title + active keywords pushing goal past line 1 of extra
    gdir = repo / ".omo" / "ulw-loop" / cid
    gdir.mkdir(parents=True)
    (gdir / "goals.json").write_text(json.dumps({
        "driverStatus": "running",
        "goals": [{
            "id": "G001",
            "title": "か\u3099" * 20,
            "status": "running",
            "successCriteria": [
                {"text": "c1", "status": "pending", "stale": True},
                {"text": "c2", "status": "pending", "stale": True},
            ],
        }],
    }), encoding="utf-8")
    (cdir / "active_keyword.json").write_text(json.dumps({"convId": cid, "items": ["ULTRAWORK-MODE", "ULW-LOOP-ACTIVE", "TEAMMODE-RUN"], "ts": time.time()}), encoding="utf-8")
    (cdir / "active_todos.json").write_text(json.dumps({"ts": time.time(), "incomplete_count": 2, "total": 5, "incomplete_json": "[]"}), encoding="utf-8")
    cap = {
        "schemaVersion": 1,
        "seq": 7,
        "conv_id": cid,
        "cwd": str(repo),
        "memfs": {"enabled": True, "agent_id": slug, "kibitz": {"surfaced_count": 3}},
        "guardrails": {"alert_count": 1, "claim_unverified": True},
    }
    (cdir / "capabilities_memory.json").write_text(json.dumps(cap), encoding="utf-8")

    # P2 #8: live stdin quota carries absolute reset_time without reset_in_seconds
    reset_iso = datetime.datetime.fromtimestamp(time.time() + 302400.0 + 30.0, tz=datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    wide_payload = {
        "conversation_id": cid,
        "cwd": str(repo),
        "terminal_width": 120,
        "agent_state": "working",
        "quota": {"gemini-weekly": {"remaining_fraction": 0.62, "reset_time": reset_iso}},
    }
    py_wide, rs_wide, _, _ = _run_pair(tmp_path, wide_payload, surf)
    assert "G7d 62% ██|░░ 3d12h" in py_wide and "G7d 62% ██|░░ 3d12h" in rs_wide
    assert "kibitz:3" in py_wide and "kibitz:3" in rs_wide

    # Narrow width (avail=44 < 52): goal is on extra line 2+, still promoted to line 1 WITHOUT stale suffix
    py_46, rs_46, _, _ = _run_pair(tmp_path, {**wide_payload, "terminal_width": 46}, surf)
    py_l1, rs_l1 = py_46.splitlines()[0], rs_46.splitlines()[0]
    assert "!claim" in py_l1 and "!claim" in rs_l1
    assert "goal G001 0/1" in py_l1 and "goal G001 0/1" in rs_l1
    assert "stale" not in py_l1 and "stale" not in rs_l1
    for ln in py_46.splitlines():
        assert statusline_prefs.vis_width(ln) <= 44
    for ln in rs_46.splitlines():
        assert statusline_prefs.vis_width(ln) <= 44
    # Combining kana title line truncated with zero-width \u3099 (width 2 per か\u3099, so 15 fit in 44 cols)
    py_kana = next(ln for ln in py_46.splitlines() if "か\u3099" in ln)
    rs_kana = next(ln for ln in rs_46.splitlines() if "か\u3099" in ln)
    assert statusline_prefs.vis_width(py_kana) <= 44
    assert statusline_prefs.vis_width(rs_kana) == 44
    assert rs_kana.count("か\u3099") == 15

    # Mid-narrow width (avail=56, 52 <= avail <= 62): goal promoted to line 1 WITH stale suffix
    py_58, rs_58, _, _ = _run_pair(tmp_path, {**wide_payload, "terminal_width": 58}, surf)
    assert "goal G001 0/1 stale 2" in py_58.splitlines()[0]
    assert "goal G001 0/1 stale 2" in rs_58.splitlines()[0]


def test_rust_python_parity_width_46_lightning_keywords_and_combining_marks(tmp_path: Path) -> None:
    cid = "conv-parity-width46-marks"
    surf = tmp_path / "surf"
    cdir = surf / hashlib.sha256(cid.encode("utf-8")).hexdigest()[:24]
    cdir.mkdir(parents=True)
    repo = tmp_path / "repo"
    (repo / ".git").mkdir(parents=True)
    gdir = repo / ".omo" / "ulw-loop" / cid
    gdir.mkdir(parents=True)
    title = (
        "क\u093c\u094d" * 8
        + "中\u302a" * 8
        + "а\ua670" * 24
    )
    (gdir / "goals.json").write_text(json.dumps({
        "driverStatus": "running",
        "goals": [{"id": "G046", "title": title, "status": "running", "successCriteria": [{"text": "c1", "status": "pending"}]}],
    }), encoding="utf-8")
    (cdir / "active_keyword.json").write_text(json.dumps({
        "convId": cid,
        "items": ["ULTRAWORK-MODE-LONG-KEYWORD", "ULW-LOOP-ACTIVE-LONG-KEYWORD"],
        "ts": time.time(),
    }), encoding="utf-8")
    payload = {
        "conversation_id": cid,
        "cwd": str(repo),
        "terminal_width": 46,
        "agent_state": "working",
        "model": {"id": "gemini-4-neon-high", "quota_bucket": "gemini"},
        "quota": {"gemini-weekly": {"remaining_fraction": 0.75, "reset_in_seconds": 172800}},
    }
    py_out, rs_out, _, _ = _run_pair(tmp_path, payload, surf)
    py_lines = py_out.splitlines()
    rs_lines = rs_out.splitlines()
    assert any("⚡" in ln for ln in py_lines) and any("⚡" in ln for ln in rs_lines)
    for ln in py_lines:
        assert statusline_prefs.vis_width(ln) <= 44, f"py line exceeded 44: {ln!r}"
    for ln in rs_lines:
        assert statusline_prefs.vis_width(ln) <= 44, f"rs line exceeded 44: {ln!r}"
    rs_kw = next(ln for ln in rs_lines if "⚡" in ln)
    assert statusline_prefs.vis_width(rs_kw) == 44
    rs_goal = next(ln for ln in rs_lines if "▸ goal G046:" in ln)
    assert statusline_prefs.vis_width(rs_goal) == 44
    assert rs_goal.count("क\u093c\u094d") == 8
    assert rs_goal.count("中\u302a") == 8
    assert rs_goal.count("а\ua670") == 6
