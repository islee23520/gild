"""Tests for lane_governor, monitor_contract, and repo_onboard clean-room MIT modules."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys

NATIVE_SCRIPTS = Path(__file__).resolve().parent.parent / "plugins" / "omo-native" / "scripts"
if str(NATIVE_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(NATIVE_SCRIPTS))

import lane_governor as lg  # noqa: E402
import monitor_contract as mc  # noqa: E402
import repo_onboard as ro  # noqa: E402


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-C", str(cwd), *args],
        check=True,
        capture_output=True,
        env={**os.environ, "GIT_AUTHOR_NAME": "test", "GIT_AUTHOR_EMAIL": "t@example.com", "GIT_COMMITTER_NAME": "test", "GIT_COMMITTER_EMAIL": "t@example.com"},
    )


def test_lane_governor_policy_recovery_and_worktree_audit(tmp_path: Path) -> None:
    assert lg.classify_operation("lane.status")["allowed"] is True
    assert lg.classify_operation("lane.kill", operator_approved=False)["allowed"] is False
    assert lg.classify_operation("lane.kill", operator_approved=False)["requires_operator"] is True
    assert lg.classify_operation("lane.kill", operator_approved=True)["allowed"] is True
    assert lg.classify_operation("repo.delete", operator_approved=True)["allowed"] is False
    assert lg.classify_operation("unknown.op", operator_approved=True)["allowed"] is False

    # 5-action recovery matrix
    assert lg.decide_recovery(authority_valid=True, owner_matches=True, session_live=True, op_active=True).action == "observe"
    assert lg.decide_recovery(authority_valid=True, owner_matches=True, session_live=True, op_active=False).action == "fresh_turn"
    assert lg.decide_recovery(authority_valid=True, owner_matches=True, session_live=False, op_active=False, resumable=True).action == "session_resume"
    assert lg.decide_recovery(authority_valid=True, owner_matches=True, session_live=False, op_active=False, resumable=False).action == "recreate"
    hold_dup = lg.decide_recovery(authority_valid=True, owner_matches=True, session_live=False, op_active=False, duplicate_owners=2)
    assert hold_dup.action == "operator_hold" and hold_dup.hold_kind == "duplicate_owner"
    hold_auth = lg.decide_recovery(authority_valid=False, owner_matches=True, session_live=True, op_active=False)
    assert hold_auth.action == "operator_hold" and hold_auth.hold_kind == "ambiguous_authority"
    hold_dead_op = lg.decide_recovery(authority_valid=True, owner_matches=True, session_live=False, op_active=True)
    assert hold_dead_op.action == "operator_hold" and hold_dead_op.hold_kind == "session_not_live_but_op_active"

    # Real temp git repo with a clean merged worktree and an unlanded worktree
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "main")
    (repo / "README.md").write_text("hello\n", encoding="utf-8")
    _git(repo, "add", "README.md")
    _git(repo, "commit", "-m", "init")

    wt_clean = tmp_path / "wt-clean"
    _git(repo, "worktree", "add", "-b", "feat-clean", str(wt_clean))
    wt_unlanded = tmp_path / "wt-unlanded"
    _git(repo, "worktree", "add", "-b", "feat-unlanded", str(wt_unlanded))
    (wt_unlanded / "new.txt").write_text("wip\n", encoding="utf-8")
    _git(wt_unlanded, "add", "new.txt")
    _git(wt_unlanded, "commit", "-m", "unlanded work")

    aud = lg.audit_worktree_lanes(str(repo), base="main", caller_cwd=str(repo))
    assert aud["ok"] is True
    by_branch = {l["branch"]: l["state"] for l in aud["lanes"]}
    assert by_branch["feat-clean"] == "retire_safe"
    assert by_branch["feat-unlanded"] == "hold_unlanded"


def test_monitor_contract_change_only_and_procedures(tmp_path: Path) -> None:
    spath = str(tmp_path / "change-state.json")
    r1 = mc.reserve_change(spath, "mon1", "chat:1", "pr-42", "sha-a", "del-1")
    assert r1["reportable"] is True
    # Duplicate pending suppressed
    r1_dup = mc.reserve_change(spath, "mon1", "chat:1", "pr-42", "sha-a", "del-1b")
    assert r1_dup["reportable"] is False and r1_dup["reason"] == "duplicate_pending"
    assert mc.confirm_change(spath, "mon1", "del-1")["confirmed"] is True
    # Duplicate confirmed suppressed
    r1_cdup = mc.reserve_change(spath, "mon1", "chat:1", "pr-42", "sha-a", "del-2")
    assert r1_cdup["reportable"] is False and r1_cdup["reason"] == "duplicate_confirmed"
    # New revision reportable, then revert back to sha-a is ALSO reportable
    r2 = mc.reserve_change(spath, "mon1", "chat:1", "pr-42", "sha-b", "del-3")
    assert r2["reportable"] is True
    assert mc.confirm_change(spath, "mon1", "del-3")["confirmed"] is True
    r3 = mc.reserve_change(spath, "mon1", "chat:1", "pr-42", "sha-a", "del-4")
    assert r3["reportable"] is True
    # Expired reservation releases without confirming
    assert mc.expire_change(spath, "mon1", "del-4")["expired"] is True
    r4 = mc.reserve_change(spath, "mon1", "chat:1", "pr-42", "sha-a", "del-5")
    assert r4["reportable"] is True

    # Cap eviction test
    for i in range(5):
        mc.reserve_change(spath, "mon-cap", "chat:1", f"k{i}", "v1", f"d{i}", max_confirmed=3)
        mc.confirm_change(spath, "mon-cap", f"d{i}", max_confirmed=3)
    # k0 was evicted when cap=3 -> reportable again
    assert mc.reserve_change(spath, "mon-cap", "chat:1", "k0", "v1", "d-re")["reportable"] is True

    # Procedure files snapshotting & confinement
    ws = tmp_path / "ws"
    ws.mkdir()
    (ws / "small.md").write_text("# Doctrine\nBe concise.\n", encoding="utf-8")
    (ws / "large.md").write_text("A" * (mc.MAX_INLINE_BYTES + 100), encoding="utf-8")
    snaps = mc.snapshot_procedure_files(str(ws), ["small.md", "large.md", "missing.md", "../outside.md"])
    by_path = {s["path"]: s for s in snaps}
    assert by_path["small.md"]["status"] == "inlined" and "Be concise." in str(by_path["small.md"]["content"])
    assert by_path["large.md"]["status"] == "versioned_external" and "content" not in by_path["large.md"]
    assert by_path["missing.md"]["status"] == "missing"
    assert by_path["../outside.md"]["status"] == "out_of_scope"


def test_repo_onboard_readonly_scan_and_no_clobber(tmp_path: Path) -> None:
    scan_root = tmp_path / "code"
    r1 = scan_root / "alpha-app"
    r1.mkdir(parents=True)
    _git(r1, "init", "-b", "main")
    (r1 / ".env").write_text("SUPER_SECRET=never-read-me\n", encoding="utf-8")
    (r1 / "main.py").write_text("print(1)\n", encoding="utf-8")
    _git(r1, "add", "main.py")
    _git(r1, "commit", "-m", "secret commit title should not appear")

    rep = ro.scan_repos(str(scan_root), max_repos=12)
    assert rep["ok"] is True
    assert len(rep["repos"]) == 1
    assert rep["repos"][0]["name"] == "alpha-app"
    assert "never-read-me" not in json.dumps(rep)
    assert "secret commit title" not in json.dumps(rep)

    out_dir = tmp_path / "out"
    w1 = ro.write_onboarding_files(str(out_dir), rep, force=False)
    assert w1["ok"] is True and w1["profile_status"] == "written"

    prof = out_dir / "ONBOARD_PROFILE.md"
    prof.write_text("HAND_EDITED\n", encoding="utf-8")
    w2 = ro.write_onboarding_files(str(out_dir), rep, force=False)
    assert w2["ok"] is True and w2["profile_status"] == "preserved"
    assert prof.read_text(encoding="utf-8") == "HAND_EDITED\n"

    w3 = ro.write_onboarding_files(str(out_dir), rep, force=True)
    assert w3["ok"] is True and w3["profile_status"] == "written"
    assert "alpha-app" in prof.read_text(encoding="utf-8")
