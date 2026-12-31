"""Tests for v5.1.0 producer guardrails, lock/ownership hardening, and claim_flags race fix."""
from __future__ import annotations

import datetime
import hashlib
import json
import os
import stat
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = REPO_ROOT / "plugins" / "omo-native" / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import capabilities_guardrails as cgr  # noqa: E402
import capabilities_memory_surface as cms  # noqa: E402
import dag_orchestration as orch  # noqa: E402
import hook_pre_invoke  # noqa: E402
import hook_state  # noqa: E402


def _setup_mcp(home: Path) -> Path:
    cfg = home / ".gemini" / "antigravity-cli" / "mcp_config.json"
    cfg.parent.mkdir(parents=True, exist_ok=True)
    cfg.write_text(json.dumps({"mcpServers": {"ext-skills": {"command": "echo"}, "ext-mem": {"command": "echo"}}}), encoding="utf-8")
    sdir = home / ".gemini" / "antigravity-cli" / "mcp"
    for srv, tools in (
        ("ext-skills", {"load_skill": "Load a skill from catalog"}),
        ("ext-mem", {"memory_recall": "Recall durable memory"}),
    ):
        d = sdir / srv
        d.mkdir(parents=True, exist_ok=True)
        for t, desc in tools.items():
            (d / f"{t}.json").write_text(json.dumps({"description": desc}), encoding="utf-8")
    return sdir


def _conv_dir(surf: Path, cid: str) -> Path:
    d = surf / hashlib.sha256(cid.encode("utf-8")).hexdigest()[:24]
    d.mkdir(parents=True, exist_ok=True)
    return d


def _init_memfs(home: Path, repo: Path) -> Dict[str, Path]:
    import omo_memory_bridge as mb  # noqa: PLC0415

    subprocess.run(["git", "init", str(repo)], check=True, capture_output=True)
    libs = mb._load_mem_libs()
    assert libs is not None
    ident = mb._resolve_active_identity(libs[0], str(repo), auto_create=True)
    assert ident is not None
    mrepo, mrt = Path(str(ident["repo"])), Path(str(ident["runtime"]))
    for rel, body in (
        ("system/persona.md", "Persona\n"),
        ("system/agreements.md", "---\ndescription: Agreements\n---\n- [a1] (global; status: active) Always verify.\n- [a2] (project; status: active) Keep small.\n"),
        ("notes/alpha.md", "Secret project note body\n"),
        ("notes/facts/2026-12.md", "Fact entry\n"),
        ("reference/arch.md", "Architecture ref\n"),
        ("people/human/observations.md", "Human obs\n"),
        ("skills/demo/SKILL.md", "Skill body\n"),
    ):
        p = mrepo / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body, encoding="utf-8")
    env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}
    subprocess.run(["git", "-C", str(mrepo), "add", "-A"], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(mrepo), "commit", "-m", "init"], check=True, capture_output=True, env=env)
    return {"repo": mrepo, "runtime": mrt}


def test_guardrails_collection_privacy_and_sanitization(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    surf = tmp_path / "surf"
    monkeypatch.setenv("OMO_SURFACE_BASE", str(surf))
    hook_state._READY_CONV_DIRS.clear()
    cid = "conv-v510-gr"
    cdir = _conv_dir(surf, cid)

    secret = "ghp_1234567890abcdefghijklmnop"
    secret_path = "/tmp/private-user/secret-repo/file.py"
    (cdir / "claim_flags.json").write_text(
        json.dumps({"items_json": json.dumps([f"- tests passed {secret}", f"- check {secret_path}"]), "delivered": False}),
        encoding="utf-8",
    )
    (cdir / "edit_verify_state.json").write_text(
        json.dumps({"code_edit_step": 10, "last_verified_step": 4, "edited_paths": [secret_path, "/tmp/b.py"]}),
        encoding="utf-8",
    )
    # Must read tool_fail_ring.json, NOT doom_loop_state.json
    (cdir / "doom_loop_state.json").write_text(json.dumps({"streak": 99, "active": True}), encoding="utf-8")
    (cdir / "tool_fail_ring.json").write_text(
        json.dumps({
            "last_edit_step": 3,
            "advised_fp": "",
            "entries": [
                {"tool": "run_command", "target": "cmd", "err": "sig", "edit_step": "3", "fp": "fpA"},
                {"tool": "run_command", "target": "cmd", "err": "sig", "edit_step": "3", "fp": "fpA"},
                {"tool": "run_command", "target": "cmd", "err": "sig", "edit_step": "3", "fp": "fpA"},
            ],
        }),
        encoding="utf-8",
    )
    (cdir / "stale_restart_guard.json").write_text(json.dumps({"active": True, "reason": "host-leak.local"}), encoding="utf-8")
    (cdir / "resume_state.json").write_text(json.dumps({"compactionEpoch": 3}), encoding="utf-8")
    qdir = cdir / "nested_q"
    qdir.mkdir()
    (qdir / "a.json").write_text('{"path":"/secret/a"}', encoding="utf-8")
    (qdir / "b.json").write_text('{"path":"/secret/b"}', encoding="utf-8")
    (qdir / "ignore.txt").write_text("x", encoding="utf-8")
    (qdir / "link.json").symlink_to(qdir / "a.json")

    gr = cgr.collect_guardrails(cid)
    assert gr["claim_flagged_count"] == 2
    assert gr["claim_unverified"] is True
    assert gr["edit_verify_pending"] is True
    assert gr["edit_debt_files"] == 2
    assert gr["doom_loop_max_streak"] == 3
    assert gr["doom_loop_active"] is True
    assert gr["stale_guard_active"] is True
    assert gr["nested_pending"] == 2
    assert gr["compaction_epoch"] == 3
    assert gr["alert_count"] == 3
    assert cgr._safe_iso_ts(gr["observed_at"]) != ""

    dumped = json.dumps(gr)
    for forbidden in (secret, secret_path, "private-user", "host-leak.local", "run_command", "tests passed", "fpA"):
        assert forbidden not in dumped, f"leaked {forbidden!r}"

    # pre_clear_claim_flags overrides on-disk empty claim_flags.json
    (cdir / "claim_flags.json").write_text("{}", encoding="utf-8")
    gr_pre = cgr.collect_guardrails(cid, pre_clear_claim_flags={"items_json": json.dumps(["c1", "c2", "c3"])})
    assert gr_pre["claim_flagged_count"] == 3 and gr_pre["claim_unverified"] is True

    # Verified edits clear edit_verify_pending and edit_debt_files
    (cdir / "edit_verify_state.json").write_text(json.dumps({"code_edit_step": 5, "last_verified_step": 5, "edited_paths": [secret_path]}), encoding="utf-8")
    # Edit progress past old ring entries clears streak when advised_fp is empty
    (cdir / "tool_fail_ring.json").write_text(json.dumps({"last_edit_step": 4, "advised_fp": "", "entries": [{"edit_step": "3", "fp": "fpA"}] * 3}), encoding="utf-8")
    gr_clean = cgr.collect_guardrails(cid)
    assert gr_clean["edit_verify_pending"] is False and gr_clean["edit_debt_files"] == 0
    assert gr_clean["doom_loop_max_streak"] == 0 and gr_clean["doom_loop_active"] is False

    # Non-empty advised_fp still forces doom_loop_active=True
    (cdir / "tool_fail_ring.json").write_text(json.dumps({"last_edit_step": 4, "advised_fp": "active-fp", "entries": []}), encoding="utf-8")
    assert cgr.collect_guardrails(cid)["doom_loop_active"] is True

    # Tampered alert_count, bool-as-int, malformed items_json, and mismatched convId are scrubbed
    san = cgr.sanitize_guardrails({"claim_unverified": True, "doom_loop_active": "yes", "stale_guard_active": False, "alert_count": 999, "compaction_epoch": True, "observed_at": "bad-ts"})
    assert san is not None and san["alert_count"] == 1 and san["doom_loop_active"] is False and san["compaction_epoch"] == 0 and san["observed_at"] == ""
    (cdir / "stale_restart_guard.json").write_text(json.dumps({"convId": "other-conv", "active": True}), encoding="utf-8")
    (cdir / "claim_flags.json").write_text(json.dumps({"items_json": "{broken"}), encoding="utf-8")
    gr_bad = cgr.collect_guardrails(cid)
    assert gr_bad["stale_guard_active"] is False and gr_bad["claim_flagged_count"] == 0


def test_memfs_counts_lifecycle_status_and_workspace_hash(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home, surf, repo, wt = tmp_path / "home", tmp_path / "surf", tmp_path / "repo", tmp_path / "repo-wt"
    repo.mkdir()
    wt.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("OMO_HOME", str(home / ".omo"))
    monkeypatch.setenv("OMO_MEMORY_HOME", str(tmp_path / "mem"))
    monkeypatch.setenv("OMO_SURFACE_BASE", str(surf))
    hook_state._READY_CONV_DIRS.clear()

    paths = _init_memfs(home, repo)
    mrepo, mrt = paths["repo"], paths["runtime"]
    (mrepo / "notes" / "symlink.md").symlink_to(mrepo / "notes" / "alpha.md")
    counts = cgr.collect_memfs_counts(str(mrepo))
    assert counts["notes"] == 2  # alpha.md + facts/2026-12.md (symlink ignored)
    assert counts["facts"] == 1
    assert counts["system"] >= 2
    assert counts["reference"] == 1
    assert counts["people"] == 1
    assert counts["skills"] == 2  # seeded memory-discipline/SKILL.md + demo/SKILL.md
    assert counts["agreements"] == 2
    assert "alpha.md" not in json.dumps(counts)

    # Lifecycle status never fabricates running/completed
    for bogus in ("running", "completed", "done", "idle", None, 123):
        assert cgr.sanitize_lifecycle_status(bogus) == "unknown"
    assert cgr.derive_lifecycle_status(False, False, False, False) == "unknown"
    assert cgr.derive_lifecycle_status(False, True, False, False) == "due"
    assert cgr.derive_lifecycle_status(False, True, True, False) == "advised"
    assert cgr.derive_lifecycle_status(True, True, True, False) == "due"
    assert cgr.derive_lifecycle_status(True, True, True, True) == "prepared"

    cid = "conv-v510-mem"
    dream_p = mrt / "dream" / "state.json"
    dream_p.parent.mkdir(parents=True, exist_ok=True)
    dream_p.write_text(json.dumps({"lastDreamAt": datetime.datetime.now(datetime.timezone.utc).isoformat()}), encoding="utf-8")
    snap_ok = cms.collect_memfs_snapshot(str(repo), cid, hook_state_dict={"memStepsSinceReflection": 1})
    assert snap_ok["lifecycle_status"] == "unknown" and snap_ok["counts"]["facts"] == 1

    old_iso = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=72)).isoformat()
    dream_p.write_text(json.dumps({"lastDreamAt": old_iso}), encoding="utf-8")
    assert cms.collect_memfs_snapshot(str(repo), cid, hook_state_dict={"memStepsSinceReflection": 1})["lifecycle_status"] == "due"
    adv_p = mrepo.parent / "advised.json"
    adv_p.write_text(json.dumps({"dream_ts": time.time()}), encoding="utf-8")
    assert cms.collect_memfs_snapshot(str(repo), cid, hook_state_dict={"memStepsSinceReflection": 1})["lifecycle_status"] == "advised"
    cdir = _conv_dir(surf, cid)
    (cdir / "memory_persona.json").write_text(json.dumps({"persona": "dream"}), encoding="utf-8")
    assert cms.collect_memfs_snapshot(str(repo), cid, hook_state_dict={"memStepsSinceReflection": 1})["lifecycle_status"] == "prepared"

    wh_repo, wh_wt = cgr.workspace_hash(str(repo)), cgr.workspace_hash(str(wt))
    assert len(wh_repo) == 16 and wh_repo != wh_wt and str(repo) not in wh_repo
    link = tmp_path / "repo-link"
    link.symlink_to(repo)
    assert cgr.workspace_hash(str(link)) == wh_repo


def test_silent_erasure_lock_outside_io_stale_resurrection_and_ownership(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home, surf, repo, wt = tmp_path / "home", tmp_path / "surf", tmp_path / "repo", tmp_path / "wt"
    repo.mkdir()
    wt.mkdir()
    sdir = _setup_mcp(home)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("OMO_MEMORY_HOME", str(tmp_path / "no-mem"))
    monkeypatch.setenv("OMO_SURFACE_BASE", str(surf))
    monkeypatch.setenv("AGY_MCP_SCHEMA_DIR", str(sdir))
    hook_state._READY_CONV_DIRS.clear()

    cid = "conv-v510-lock"
    cdir = _conv_dir(surf, cid)
    (cdir / "claim_flags.json").write_text(json.dumps({"items_json": json.dumps(["unverified 1"])}), encoding="utf-8")

    # Verify slow I/O runs strictly OUTSIDE acquire_lock_dir
    lock_state = {"held": False}
    io_during_lock: List[str] = []
    real_acq, real_rel = orch.acquire_lock_dir, orch.release_lock_dir

    def _acq(lp: str, *a: object, **kw: object) -> bool:  # noqa: OBJECT_OK
        ok = real_acq(lp, *a, **kw)
        if ok:
            lock_state["held"] = True
        return ok

    def _rel(lp: str) -> None:
        lock_state["held"] = False
        real_rel(lp)

    real_mem, real_gr = cms.collect_memfs_snapshot, cms.collect_guardrails
    import runtime_capability_discovery as rcd  # noqa: PLC0415

    real_disc = rcd.discover_external_capabilities

    monkeypatch.setattr(orch, "acquire_lock_dir", _acq)
    monkeypatch.setattr(orch, "release_lock_dir", _rel)
    monkeypatch.setattr(rcd, "discover_external_capabilities", lambda **kw: (io_during_lock.append("disc") if lock_state["held"] else None) or real_disc(**kw))
    monkeypatch.setattr(cms, "collect_memfs_snapshot", lambda *a, **kw: (io_during_lock.append("memfs") if lock_state["held"] else None) or real_mem(*a, **kw))
    monkeypatch.setattr(cms, "collect_guardrails", lambda *a, **kw: (io_during_lock.append("gr") if lock_state["held"] else None) or real_gr(*a, **kw))

    out_p = cms.record_pre_invoke_snapshot(cid, str(repo), home=str(home), mcp_dir=str(sdir), modes={"keywords": ["ULW"], "armed": True, "goal_loop": "running", "compound_mode": "", "observed_at": "2026-12-31T10:00:10Z"})
    assert out_p is not None and io_during_lock == []
    cap_path = Path(out_p)
    if os.name != "nt":
        assert stat.S_IMODE(cap_path.stat().st_mode) == 0o600
    assert cap_path.stat().st_size <= 65536

    # Post-tool MCP call preserves guardrails, workspace_hash, memfs.counts, lifecycle_status; runs I/O outside lock
    assert cms.record_post_tool_mcp(cid, str(repo), "call_mcp_tool", {"ServerName": "ext-skills", "ToolName": "load_skill", "Arguments": json.dumps({"name": "demo-skill"})}, ok=True, home=str(home), mcp_dir=str(sdir)) is not None
    assert io_during_lock == []
    d1 = json.loads(cap_path.read_text(encoding="utf-8"))
    assert d1["guardrails"]["claim_flagged_count"] == 1
    assert d1["workspace_hash"] == cgr.workspace_hash(str(repo))
    assert d1["memfs"]["lifecycle_status"] == "unknown"
    assert d1["memfs"]["counts"]["notes"] == 0
    assert d1["capabilities"]["by_role"]["skill_catalog"]["loaded_skills"] == ["demo-skill"]

    # Stale out-of-lock snapshot NEVER overwrites newer observed_at sections, while seq increments
    monkeypatch.setattr(cms, "collect_memfs_snapshot", lambda *a, **kw: {**real_mem(*a, **kw), "head_sha": "000000000000", "observed_at": "2026-12-31T00:00:01Z"})
    monkeypatch.setattr(cms, "collect_guardrails", lambda *a, **kw: {**real_gr(*a, **kw), "claim_flagged_count": 0, "claim_unverified": False, "observed_at": "2026-12-31T00:00:01Z"})
    monkeypatch.setattr(rcd, "discover_external_capabilities", lambda **kw: {"by_role": {}, "servers": {}, "observed_at": "2026-12-31T00:00:01Z"})
    prev_seq = d1["seq"]
    prev_head = d1["memfs"]["head_sha"]
    assert cms.record_pre_invoke_snapshot(cid, str(repo), home=str(home), mcp_dir=str(sdir), modes={"keywords": ["OLD"], "armed": False, "goal_loop": "none", "compound_mode": "", "observed_at": "2026-12-31T00:00:01Z"}) is not None
    d2 = json.loads(cap_path.read_text(encoding="utf-8"))
    assert d2["seq"] == prev_seq + 1
    assert d2["modes"]["keywords"] == ["ULW"]
    assert d2["memfs"]["head_sha"] == prev_head
    assert d2["guardrails"]["claim_flagged_count"] == 1
    assert d2["capabilities"]["by_role"]["skill_catalog"]["connected"] is True

    # Restore real discovery for ownership tests
    monkeypatch.setattr(rcd, "discover_external_capabilities", real_disc)
    # Subagent pre-invoke is rejected; subagent post-tool does NOT create new doc or mutate existing
    before_sub = json.loads(cap_path.read_text(encoding="utf-8"))
    assert cms.record_pre_invoke_snapshot(cid, str(wt), home=str(home), mcp_dir=str(sdir), is_subagent=True) is None
    assert cms.record_post_tool_mcp("conv-sub-new", str(wt), "call_mcp_tool", {"ServerName": "ext-skills", "ToolName": "load_skill"}, ok=True, home=str(home), mcp_dir=str(sdir), is_subagent=True) is None
    assert cms.record_post_tool_mcp(cid, str(wt), "call_mcp_tool", {"ServerName": "ext-skills", "ToolName": "load_skill", "Arguments": {"name": "sub-skill"}}, ok=True, home=str(home), mcp_dir=str(sdir), is_subagent=True) is None
    assert json.loads(cap_path.read_text(encoding="utf-8")) == before_sub
    # Non-subagent post-tool from worktree NEVER relabels workspace_hash or overwrites modes/memfs/guardrails; raw cwd is omitted
    assert cms.record_post_tool_mcp(cid, str(wt), "call_mcp_tool", {"ServerName": "ext-mem", "ToolName": "memory_recall"}, ok=True, home=str(home), mcp_dir=str(sdir), is_subagent=False) is not None
    d3 = json.loads(cap_path.read_text(encoding="utf-8"))
    assert "cwd" not in d3 and str(repo) not in json.dumps(d3) and str(wt) not in json.dumps(d3)
    assert d3["workspace_hash"] == cgr.workspace_hash(str(repo))
    assert d3["modes"]["keywords"] == ["ULW"]
    assert d3["guardrails"]["claim_flagged_count"] == 1
    assert d3["capabilities"]["by_role"]["external_memory"]["recall_count"] == 1

    # Legacy fixture missing workspace_hash backfills from prev cwd without persisting raw cwd or relabeling to worktree
    cid_leg = "conv-v510-legacy"
    p_leg = Path(str(cms.surface_capabilities_path(cid_leg)))
    p_leg.parent.mkdir(parents=True, exist_ok=True)
    p_leg.write_text(json.dumps({
        "schemaVersion": 1, "seq": 3, "conv_id": cid_leg, "cwd": str(repo),
        "orchestrator_metrics": {"global": True},
        "capabilities": {"by_role": {}, "recent_events": []},
    }), encoding="utf-8")
    assert cms.record_post_tool_mcp(cid_leg, str(wt), "call_mcp_tool", {"ServerName": "ext-mem", "ToolName": "memory_recall"}, ok=True, home=str(home), mcp_dir=str(sdir)) is not None
    d_leg = json.loads(p_leg.read_text(encoding="utf-8"))
    assert "cwd" not in d_leg and str(repo) not in json.dumps(d_leg)
    assert d_leg["workspace_hash"] == cgr.workspace_hash(str(repo))
    assert "orchestrator_metrics" not in d_leg

    # P1 #1: Pre-I/O obs_ts is captured once before slow I/O, and slow earlier invocation A never overwrites newer snapshot B
    cid_race = "conv-v510-monotonic"
    p_race = Path(str(cms.surface_capabilities_path(cid_race)))
    clock_state = {"now": "2026-12-31T10:00:20Z", "calls": 0}
    monkeypatch.setattr(cms, "utc_now", lambda: (clock_state.__setitem__("calls", int(clock_state["calls"]) + 1) or str(clock_state["now"])))
    seen_obs: List[str] = []
    monkeypatch.setattr(cms, "collect_memfs_snapshot", lambda *a, **kw: (seen_obs.append(f"mem:{kw.get('observed_at')}"), clock_state.__setitem__("now", "2026-12-31T10:01:59Z")) and real_mem(*a, **kw))
    monkeypatch.setattr(cms, "collect_guardrails", lambda *a, **kw: (seen_obs.append(f"gr:{kw.get('observed_at')}") or real_gr(*a, **kw)))
    assert cms.record_pre_invoke_snapshot(cid_race, str(wt), home=str(home), mcp_dir=str(sdir), modes={"keywords": ["ULW"], "armed": True, "goal_loop": "running", "compound_mode": ""}) is not None
    b_doc = json.loads(p_race.read_text(encoding="utf-8"))
    assert clock_state["calls"] == 1
    assert seen_obs == ["mem:2026-12-31T10:00:20Z", "gr:2026-12-31T10:00:20Z"]
    assert b_doc["updated_at"] == "2026-12-31T10:00:20Z"
    assert b_doc["capabilities"]["observed_at"] == "2026-12-31T10:00:20Z"
    assert b_doc["workspace_hash"] == cgr.workspace_hash(str(wt))
    # Slow earlier invocation A (obs_ts=10:00:05Z < B=10:00:20Z) finishes after B with post-I/O clock=10:01:59Z -> rejected
    clock_state["now"] = "2026-12-31T10:00:05Z"
    assert cms.record_pre_invoke_snapshot(cid_race, str(repo), home=str(home), mcp_dir=str(sdir), modes={"keywords": ["OLD"], "armed": False, "goal_loop": "none", "compound_mode": ""}) is None
    assert clock_state["calls"] == 2
    assert json.loads(p_race.read_text(encoding="utf-8")) == b_doc


def test_hook_pre_invoke_captures_claim_flags_before_clear(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home, surf, repo = tmp_path / "home", tmp_path / "surf", tmp_path / "repo"
    repo.mkdir()
    sdir = _setup_mcp(home)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("OMO_MEMORY_HOME", str(tmp_path / "no-mem"))
    monkeypatch.setenv("OMO_SURFACE_BASE", str(surf))
    monkeypatch.setenv("AGY_MCP_SCHEMA_DIR", str(sdir))
    hook_state._READY_CONV_DIRS.clear()

    cid = "conv-v510-race"
    hook_state.write_turn_state(cid, "claim_flags", {"items_json": json.dumps(["- claim 1", "- claim 2"]), "delivered": False})
    hook_pre_invoke.process_pre_invoke({
        "conversationId": cid, "cwd": str(repo), "workspacePaths": [str(repo)],
        "lastUserInput": "continue checking", "invocationNum": 0,
    })
    assert hook_state.read_turn_state(cid, "claim_flags") == {}
    cap = json.loads(Path(str(cms.surface_capabilities_path(cid))).read_text(encoding="utf-8"))
    assert cap["guardrails"]["claim_flagged_count"] == 2
    assert cap["guardrails"]["claim_unverified"] is True
    assert cap["guardrails"]["alert_count"] == 1

    # Subsequent post-tool MCP preserves pre-clear claim_flags inside guardrails
    assert cms.record_post_tool_mcp(cid, str(repo), "call_mcp_tool", {"ServerName": "ext-mem", "ToolName": "memory_recall"}, ok=True, home=str(home), mcp_dir=str(sdir)) is not None
    cap2 = json.loads(Path(str(cms.surface_capabilities_path(cid))).read_text(encoding="utf-8"))
    assert cap2["guardrails"]["claim_flagged_count"] == 2 and cap2["guardrails"]["claim_unverified"] is True

    # stale_restart_guard early-return preserves claim_flags AND publishes stale_guard_active: True via record_guardrails_only
    cid_sg = "conv-v510-sg-order"
    tr = tmp_path / "stale.jsonl"
    tr.write_text('{"step_index":1,"type":"USER_INPUT","created_at":"2026-01-01T00:00:00Z"}\n', encoding="utf-8")
    hook_state.write_turn_state(cid_sg, "claim_flags", {"items_json": json.dumps(["- keep me"]), "delivered": False})
    hook_state.write_turn_state(cid_sg, "stale_restart_guard", {"active": True, "reason": "stale-server-restart", "prior_step": 1, "restart_step": 2, "gap_sec": 3600, "ts": time.time()})
    sg_out = hook_pre_invoke.process_pre_invoke({
        "conversationId": cid_sg, "cwd": str(repo), "workspacePaths": [str(repo)],
        "transcriptPath": str(tr), "lastUserInput": "continue", "invocationNum": 0,
    })
    assert "stale-restart-guard" in json.dumps(sg_out)
    assert hook_state.read_turn_state(cid_sg, "claim_flags") == {"items_json": json.dumps(["- keep me"]), "delivered": False}
    sg_cap_p = Path(str(cms.surface_capabilities_path(cid_sg)))
    sg_cap = json.loads(sg_cap_p.read_text(encoding="utf-8"))
    assert "cwd" not in sg_cap
    assert sg_cap["guardrails"]["stale_guard_active"] is True
    assert sg_cap["guardrails"]["claim_flagged_count"] == 1
    assert sg_cap["guardrails"]["claim_unverified"] is True
    assert sg_cap["guardrails"]["alert_count"] == 2
    # Clear turn (newer USER_INPUT, empty lastUserInput so full snapshot does not run) clears stale_guard_active cleanly
    tr.write_text(
        '{"step_index":1,"type":"USER_INPUT","created_at":"2026-01-01T00:00:00Z"}\n'
        + json.dumps({"step_index": 5, "type": "USER_INPUT", "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat()}) + "\n",
        encoding="utf-8",
    )
    hook_pre_invoke.process_pre_invoke({
        "conversationId": cid_sg, "cwd": str(repo), "workspacePaths": [str(repo)],
        "transcriptPath": str(tr), "lastUserInput": "", "invocationNum": 1,
    })
    sg_cap_clr = json.loads(sg_cap_p.read_text(encoding="utf-8"))
    assert sg_cap_clr["guardrails"]["stale_guard_active"] is False
    assert sg_cap_clr["guardrails"]["claim_flagged_count"] == 1
    assert sg_cap_clr["guardrails"]["alert_count"] == 1


def test_hook_post_tool_subagent_mcp_bypass(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import hook_post_tool  # noqa: PLC0415

    home, surf, repo, wt = tmp_path / "home", tmp_path / "surf", tmp_path / "repo", tmp_path / "wt"
    repo.mkdir()
    wt.mkdir()
    sdir = _setup_mcp(home)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("OMO_MEMORY_HOME", str(tmp_path / "no-mem"))
    monkeypatch.setenv("OMO_SURFACE_BASE", str(surf))
    monkeypatch.setenv("AGY_MCP_SCHEMA_DIR", str(sdir))
    hook_state._READY_CONV_DIRS.clear()

    # Fresh subagent conversations must NOT create capabilities_memory.json on either mcp_* or call_mcp_tool
    for cid_s, tname, args in (
        ("conv-sub-direct", "mcp_ext-skills_load_skill", {"name": "s1"}),
        ("conv-sub-call", "call_mcp_tool", {"ServerName": "ext-skills", "ToolName": "load_skill", "Arguments": {"name": "s2"}}),
    ):
        hook_post_tool.handle_post_tool(json.dumps({
            "conversationId": cid_s, "cwd": str(wt), "stepIdx": 1, "isSubagent": True,
            "toolCall": {"name": tname, "args": args}, "toolResult": {"ok": True},
        }))
        assert not Path(str(cms.surface_capabilities_path(cid_s))).exists()

    # Subagent call sharing parent convId must NOT mutate workspace_hash, modes, memfs, or guardrails
    parent_cid = "conv-parent-sub-safe"
    p_path = Path(str(cms.record_pre_invoke_snapshot(parent_cid, str(repo), home=str(home), mcp_dir=str(sdir), modes={"keywords": ["ULW"], "armed": True, "goal_loop": "running", "compound_mode": ""})))
    before = json.loads(p_path.read_text(encoding="utf-8"))
    for tname, args in (
        ("mcp_ext-skills_load_skill", {"name": "s3"}),
        ("call_mcp_tool", {"ServerName": "ext-mem", "ToolName": "memory_recall"}),
    ):
        hook_post_tool.handle_post_tool(json.dumps({
            "conversationId": parent_cid, "cwd": str(wt), "stepIdx": 2, "isSubagent": True,
            "toolCall": {"name": tname, "args": args}, "toolResult": {"ok": True},
        }))
    after = json.loads(p_path.read_text(encoding="utf-8"))
    assert after == before


def test_build_omo_summary_bounded_dump_and_isolated_import() -> None:
    legacy_keys = {"seq", "keywords", "armed", "goal_loop", "compound_mode", "memfs_head", "memfs_tokens_est", "kibitz_count", "active_cap_roles"}
    std_keys = legacy_keys | {"reflection_due", "dream_overdue", "system_token_cap", "kibitz_paths", "loaded_skills", "guardrails"}
    gr_keys = {"alert_count", "claim_unverified", "doom_loop_active", "doom_loop_max_streak", "stale_guard_active", "edit_verify_pending", "nested_pending", "compaction_epoch"}
    legacy_doc = {"schemaVersion": 1, "seq": 2, "modes": {"keywords": ["ULW"], "armed": True, "goal_loop": "running", "compound_mode": ""}, "capabilities": {"by_role": {"skill_catalog": {"connected": True}, "rogue": {"connected": True}}}}
    s_leg = cms.build_omo_summary(legacy_doc)
    assert s_leg is not None and set(s_leg.keys()) == std_keys and s_leg["active_cap_roles"] == ["skill_catalog"]
    assert s_leg["reflection_due"] is False and s_leg["dream_overdue"] is False and s_leg["system_token_cap"] == 0
    assert s_leg["kibitz_paths"] == [] and s_leg["loaded_skills"] == []
    assert set(s_leg["guardrails"].keys()) == gr_keys and s_leg["guardrails"]["alert_count"] == 0
    assert cms.build_omo_summary({"schemaVersion": 2}) is None
    assert cms.build_omo_summary({"schemaVersion": True}) is None

    full_doc = {
        **legacy_doc,
        "memfs": {"enabled": True, "head_sha": "abcdef0123456789", "system_tokens_est": 500, "system_token_cap": 4000, "reflection_due": True, "dream_overdue": {"bad": 1}, "kibitz": {"surfaced_count": 2, "last_paths": ["notes/a.md", "/abs/secret.md"]}},
        "guardrails": {"claim_flagged_count": 1, "claim_unverified": True, "edit_verify_pending": True, "edit_debt_files": 2, "doom_loop_max_streak": 3, "doom_loop_active": True, "stale_guard_active": False, "nested_pending": 1, "compaction_epoch": 4, "alert_count": 99},
        "capabilities": {"by_role": {"skill_catalog": {"connected": True, "loaded_skills": ["s1", "glpat-secret12345678"]}}},
    }
    s_full = cms.build_omo_summary(full_doc)
    assert s_full is not None and set(s_full.keys()) == std_keys and set(s_full["guardrails"].keys()) == gr_keys
    assert s_full["guardrails"] == {"alert_count": 2, "claim_unverified": True, "doom_loop_active": True, "doom_loop_max_streak": 3, "stale_guard_active": False, "edit_verify_pending": True, "nested_pending": 1, "compaction_epoch": 4}
    assert s_full["reflection_due"] is True and s_full["dream_overdue"] is False and s_full["system_token_cap"] == 4000
    assert s_full["kibitz_paths"] == ["notes/a.md"] and s_full["loaded_skills"] == ["s1"]

    # Bounded 64 KB serialization rejects irreducibly huge payloads
    assert cms._dump_bounded({"blob": "x" * 70000}) is None

    # python3 -I isolated import works cleanly
    res = subprocess.run(
        [sys.executable, "-I", "-c", f"import sys; sys.path.insert(0, {str(SCRIPTS_DIR)!r}); import capabilities_guardrails as g, capabilities_memory_surface as s; assert len(g.workspace_hash('/tmp')) == 16; assert s.sanitize_guardrails is g.sanitize_guardrails"],
        check=True, capture_output=True, text=True,
    )
    assert res.returncode == 0


def test_round2_p1_hook_entry_ts_mcp_staleness_subagent_stop_autoclear_and_guardrail_gate(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import hook_stop  # noqa: PLC0415
    import runtime_capability_discovery as rcd  # noqa: PLC0415

    home, surf, repo = tmp_path / "home", tmp_path / "surf", tmp_path / "repo"
    repo.mkdir()
    sdir = _setup_mcp(home)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("OMO_MEMORY_HOME", str(tmp_path / "no-mem"))
    monkeypatch.setenv("OMO_SURFACE_BASE", str(surf))
    monkeypatch.setenv("AGY_MCP_SCHEMA_DIR", str(sdir))
    hook_state._READY_CONV_DIRS.clear()

    # P1 #1: hook_pre_invoke captures obs_ts at hook entry BEFORE claim_flags clear and format_pre_decision_advisory
    cid_p1 = "conv-r2-p1-entry-ts"
    clk = {"now": "2026-12-31T10:00:05Z"}
    real_adv = rcd.format_pre_decision_advisory
    seen_entry: List[str] = []
    real_snap = cms.record_pre_invoke_snapshot
    monkeypatch.setattr(orch, "utc_now", lambda: str(clk["now"]))
    monkeypatch.setattr(cms, "utc_now", lambda: str(clk["now"]))
    monkeypatch.setattr(rcd, "format_pre_decision_advisory", lambda *a, **kw: (clk.__setitem__("now", "2026-12-31T10:00:59Z") or real_adv(*a, **kw)))
    monkeypatch.setattr(cms, "record_pre_invoke_snapshot", lambda *a, **kw: (seen_entry.append(str(kw.get("observed_at") or "")) or real_snap(*a, **kw)))
    hook_state.write_turn_state(cid_p1, "claim_flags", {"items_json": json.dumps(["- c1"])})
    hook_pre_invoke.process_pre_invoke({"conversationId": cid_p1, "cwd": str(repo), "workspacePaths": [str(repo)], "lastUserInput": "check status", "invocationNum": 0})
    assert seen_entry == ["2026-12-31T10:00:05Z"]
    p1_doc = json.loads(Path(str(cms.surface_capabilities_path(cid_p1))).read_text(encoding="utf-8"))
    assert p1_doc["updated_at"] == "2026-12-31T10:00:05Z"
    assert p1_doc["guardrails"]["observed_at"] == "2026-12-31T10:00:05Z"
    monkeypatch.setattr(rcd, "format_pre_decision_advisory", real_adv)
    monkeypatch.setattr(cms, "record_pre_invoke_snapshot", real_snap)

    # P1 #2: record_post_tool_mcp captures obs_ts before discovery, drops stale updates without bumping seq, and never regresses updated_at
    cid_p2 = "conv-r2-p2-mcp-ts"
    p2_path = Path(str(cms.surface_capabilities_path(cid_p2)))
    clk["now"] = "2026-12-31T10:01:00Z"
    assert cms.record_pre_invoke_snapshot(cid_p2, str(repo), home=str(home), mcp_dir=str(sdir), observed_at="2026-12-31T10:01:00Z") is not None
    # Simulate newer updated_at (10:05:00Z) with older capabilities.observed_at (10:01:00Z)
    d_base = json.loads(p2_path.read_text(encoding="utf-8"))
    d_base["updated_at"] = "2026-12-31T10:05:00Z"
    d_base["capabilities"]["observed_at"] = "2026-12-31T10:01:00Z"
    d_base["guardrails"]["observed_at"] = "2026-12-31T10:00:00Z"
    p2_path.write_text(json.dumps(d_base), encoding="utf-8")
    real_disc = rcd.discover_external_capabilities
    monkeypatch.setattr(rcd, "discover_external_capabilities", lambda **kw: (clk.__setitem__("now", "2026-12-31T10:09:00Z") or real_disc(**kw)))
    clk["now"] = "2026-12-31T10:02:00Z"
    assert cms.record_post_tool_mcp(cid_p2, str(repo), "call_mcp_tool", {"ServerName": "ext-mem", "ToolName": "memory_recall"}, ok=True, home=str(home), mcp_dir=str(sdir)) is not None
    d_after_mcp = json.loads(p2_path.read_text(encoding="utf-8"))
    assert d_after_mcp["updated_at"] == "2026-12-31T10:05:00Z"
    assert d_after_mcp["capabilities"]["observed_at"] == "2026-12-31T10:02:00Z"
    assert d_after_mcp["capabilities"]["by_role"]["external_memory"]["recall_count"] == 1
    # Stale post-tool MCP (obs_ts=10:01:30Z < caps.observed_at=10:02:00Z) is dropped with no seq bump
    clk["now"] = "2026-12-31T10:01:30Z"
    assert cms.record_post_tool_mcp(cid_p2, str(repo), "call_mcp_tool", {"ServerName": "ext-mem", "ToolName": "memory_recall"}, ok=True, home=str(home), mcp_dir=str(sdir)) is None
    assert json.loads(p2_path.read_text(encoding="utf-8")) == d_after_mcp

    # P1 #3: record_post_tool_mcp rejects subagent before discovery; record_guardrails_only preserves workspace_hash on init
    disc_calls: List[str] = []
    monkeypatch.setattr(rcd, "discover_external_capabilities", lambda **kw: (disc_calls.append("hit") or real_disc(**kw)))
    assert cms.record_post_tool_mcp(cid_p2, str(repo), "call_mcp_tool", {"ServerName": "ext-mem", "ToolName": "memory_recall"}, ok=True, home=str(home), mcp_dir=str(sdir), is_subagent=True) is None
    assert disc_calls == []
    monkeypatch.setattr(rcd, "discover_external_capabilities", real_disc)
    cid_gr_init = "conv-r2-p3-gr-ws"
    clk["now"] = "2026-12-31T10:02:00Z"
    assert cms.record_guardrails_only(cid_gr_init, cwd=str(repo)) is not None
    assert json.loads(Path(str(cms.surface_capabilities_path(cid_gr_init))).read_text(encoding="utf-8"))["workspace_hash"] == cgr.workspace_hash(str(repo))

    # P1 #5: Newer unrelated MCP write NEVER drops a guardrail update and updated_at never regresses
    hook_state.write_turn_state(cid_p2, "claim_flags", {"items_json": json.dumps(["- unverified alert"]), "delivered": False})
    clk["now"] = "2026-12-31T10:01:00Z"  # newer than guardrails (10:00:00Z), older than updated_at (10:05:00Z) & caps (10:02:00Z)
    assert cms.record_guardrails_only(cid_p2, cwd=str(repo)) is not None
    d_after_gr = json.loads(p2_path.read_text(encoding="utf-8"))
    assert d_after_gr["updated_at"] == "2026-12-31T10:05:00Z"
    assert d_after_gr["guardrails"]["claim_unverified"] is True
    assert d_after_gr["guardrails"]["claim_flagged_count"] == 1
    assert d_after_gr["guardrails"]["observed_at"] == "2026-12-31T10:01:00Z"
    assert d_after_gr["seq"] == d_after_mcp["seq"] + 1

    # P1 #4: hook_stop auto-clear of stale_restart_guard publishes stale_guard_active: False while preserving pending claims & workspace_hash
    cid_stop_sg = "conv-r2-p4-stop-clear"
    tr = tmp_path / "stop_stale.jsonl"
    tr.write_text('{"step_index":1,"type":"USER_INPUT","created_at":"2026-01-01T00:00:00Z"}\n', encoding="utf-8")
    hook_state.write_turn_state(cid_stop_sg, "claim_flags", {"items_json": json.dumps(["- pending claim"]), "delivered": False})
    hook_state.write_turn_state(cid_stop_sg, "stale_restart_guard", {"active": True, "reason": "stale-server-restart", "prior_step": 1, "restart_step": 2, "gap_sec": 3600, "ts": time.time()})
    clk["now"] = "2026-12-31T10:03:00Z"
    hook_pre_invoke.process_pre_invoke({"conversationId": cid_stop_sg, "cwd": str(repo), "workspacePaths": [str(repo)], "transcriptPath": str(tr), "lastUserInput": "continue", "invocationNum": 0})
    stop_cap_p = Path(str(cms.surface_capabilities_path(cid_stop_sg)))
    before_stop = json.loads(stop_cap_p.read_text(encoding="utf-8"))
    assert before_stop["guardrails"]["stale_guard_active"] is True
    assert before_stop["workspace_hash"] == cgr.workspace_hash(str(repo))
    tr.write_text(
        '{"step_index":1,"type":"USER_INPUT","created_at":"2026-01-01T00:00:00Z"}\n'
        + json.dumps({"step_index": 5, "type": "USER_INPUT", "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat()}) + "\n",
        encoding="utf-8",
    )
    clk["now"] = "2026-12-31T10:04:00Z"
    hook_stop.evaluate_stop({"conversationId": cid_stop_sg, "cwd": str(repo), "workspacePaths": [str(repo)], "transcriptPath": str(tr), "terminationReason": "NO_TOOL_CALL"})
    after_stop = json.loads(stop_cap_p.read_text(encoding="utf-8"))
    assert after_stop["guardrails"]["stale_guard_active"] is False
    assert after_stop["guardrails"]["claim_unverified"] is True
    assert after_stop["guardrails"]["claim_flagged_count"] == 1
    assert after_stop["guardrails"]["alert_count"] == 1
    assert after_stop["workspace_hash"] == cgr.workspace_hash(str(repo))
