"""Tests for canvas_schedule.py and canvas_cli.py schedule subcommands."""
from __future__ import annotations

import datetime
import json
import os
import stat
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import pytest

import canvas_eval
import canvas_schedule as cs
from canvas_schema import JsonMap
from canvas_store import CanvasStore
from dag_store import DagCache, DagStoreError

_CANVAS_CLI = Path(__file__).resolve().parent.parent / "plugins" / "omo-native" / "scripts" / "canvas_cli.py"


def _run_cli(args: List[str], cwd: Path) -> Tuple[int, JsonMap, str]:
    proc = subprocess.run(
        [sys.executable, "-I", "-B", str(_CANVAS_CLI), *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"),
    )
    return proc.returncode, json.loads(proc.stdout), proc.stderr


def test_cron_parser_posix_semantics_and_invalid_expressions() -> None:
    parsed = cs.parse_cron("*/15 9-17/2 1,15 1-6 5-7")
    mins, hours, doms, mons, dows, dom_any, dow_any = parsed
    assert mins == frozenset({0, 15, 30, 45})
    assert hours == frozenset({9, 11, 13, 15, 17})
    assert doms == frozenset({1, 15})
    assert mons == frozenset({1, 2, 3, 4, 5, 6})
    assert dows == frozenset({5, 6, 0})
    assert dom_any is False and dow_any is False

    # DOM/DOW OR semantics when both are restricted (15th OR Monday)
    slot_fri_15 = cs.find_due_slot("0 9 15 * 1", "UTC", datetime.datetime(2027, 1, 15, 9, 0, tzinfo=datetime.timezone.utc))
    slot_mon_11 = cs.find_due_slot("0 9 15 * 1", "UTC", datetime.datetime(2027, 1, 11, 9, 0, tzinfo=datetime.timezone.utc))
    slot_tue_12 = cs.find_due_slot("0 9 15 * 1", "UTC", datetime.datetime(2027, 1, 12, 9, 0, tzinfo=datetime.timezone.utc))
    assert slot_fri_15 == "2027-01-15T09:00:00+00:00"
    assert slot_mon_11 == "2027-01-11T09:00:00+00:00"
    assert slot_tue_12 is None

    # Sunday 7 -> 0 equivalence (2027-01-03 is Sunday)
    assert cs.find_due_slot("30 8 * * 7", "UTC", datetime.datetime(2027, 1, 3, 8, 30, tzinfo=datetime.timezone.utc)) == "2027-01-03T08:30:00+00:00"
    assert cs.find_due_slot("30 8 * * 7", "UTC", datetime.datetime(2027, 1, 4, 8, 30, tzinfo=datetime.timezone.utc)) is None

    for bad in ("", "0 9 * *", "0 9 * * * *", "60 9 * * *", "0 24 * * *", "0 9 0 * *", "0 9 * 13 *", "0 9 * * 8", "*/0 * * * *", "5-2 * * * *", "1,,2 * * * *", "1/2 * * * *", "*/2/3 * * * *"):
        with pytest.raises(cs.ScheduleError) as exc:
            cs.parse_cron(bad)
        assert exc.value.code == "INVALID_CRON", bad


def test_resolve_tz_and_py38_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    assert cs.resolve_tz("UTC") == datetime.timezone.utc
    assert cs.resolve_tz("Etc/UTC") == datetime.timezone.utc
    assert cs.resolve_tz("GMT") == datetime.timezone.utc
    assert cs.resolve_tz("+09:00").utcoffset(None) == datetime.timedelta(hours=9)
    assert cs.resolve_tz("-05:30").utcoffset(None) == datetime.timedelta(hours=-5, minutes=-30)

    for bad_tz in ("", "../UTC", "/etc/localtime", "+24:00", "+09:99", "Invalid/Zone_Name"):
        with pytest.raises(cs.ScheduleError) as exc:
            cs.resolve_tz(bad_tz)
        assert exc.value.code == "TZ_UNAVAILABLE", bad_tz

    # Simulate Python 3.8 without zoneinfo module
    monkeypatch.setattr(cs, "_ZONEINFO_CLS", None)
    assert cs.resolve_tz("UTC") == datetime.timezone.utc
    assert cs.resolve_tz("+09:00").utcoffset(None) == datetime.timedelta(hours=9)
    with pytest.raises(cs.ScheduleError) as exc_py38:
        cs.resolve_tz("Asia/Seoul")
    assert exc_py38.value.code == "TZ_UNAVAILABLE"


def test_find_due_slot_skip_vs_catch_up_once_and_tz_offset() -> None:
    # 09:00 in +09:00 is 00:00 UTC
    now_exact = datetime.datetime(2027, 1, 2, 0, 0, tzinfo=datetime.timezone.utc)
    assert cs.find_due_slot("0 9 * * *", "+09:00", now_exact) == "2027-01-02T00:00:00+00:00"
    assert cs.find_due_slot("0 9 * * *", "+09:00", now_exact, last_fired_iso="2027-01-02T00:00:00+00:00") is None

    # Missed 09:00 UTC (now is 11:30 UTC)
    now_late = datetime.datetime(2027, 1, 2, 11, 30, tzinfo=datetime.timezone.utc)
    assert cs.find_due_slot("0 9 * * *", "UTC", now_late, missed_policy="skip") is None
    slot = cs.find_due_slot("0 9 * * *", "UTC", now_late, last_fired_iso="2027-01-01T09:00:00+00:00", missed_policy="catch_up_once")
    assert slot == "2027-01-02T09:00:00+00:00"
    # Second check after recording that slot returns None (fires AT MOST ONCE)
    assert cs.find_due_slot("0 9 * * *", "UTC", now_late + datetime.timedelta(minutes=1), last_fired_iso=slot, missed_policy="catch_up_once") is None

    # Bounded max 1440m back: monthly slot at Jan 1 09:00 is inside bound at Jan 2 09:00, outside at Jan 2 09:01
    at_1440 = datetime.datetime(2027, 1, 2, 9, 0, tzinfo=datetime.timezone.utc)
    at_1441 = datetime.datetime(2027, 1, 2, 9, 1, tzinfo=datetime.timezone.utc)
    assert cs.find_due_slot("0 9 1 * *", "UTC", at_1440, missed_policy="catch_up_once") == "2027-01-01T09:00:00+00:00"
    assert cs.find_due_slot("0 9 1 * *", "UTC", at_1441, missed_policy="catch_up_once") is None


def test_registry_isolation_symlink_guard_and_remove(tmp_path: Path) -> None:
    CanvasStore(str(tmp_path)).create_canvas("cv1", "Canvas 1")
    rec = cs.register_schedule(str(tmp_path), "s-daily", "cv1", cron="0 9 * * *", tz="+09:00", missed_policy="catch_up_once", hooks=["post-commit"])
    assert rec["id"] == "s-daily" and rec["canvasId"] == "cv1"
    assert [c["id"] for c in CanvasStore(str(tmp_path)).list_canvases()] == ["cv1"]
    assert [s["id"] for s in cs.list_schedules(str(tmp_path))] == ["s-daily"]
    assert (tmp_path / ".omo" / "canvas-schedules" / "registry.json").is_file()

    # Remote schedule requires remote_cwd
    with pytest.raises(DagStoreError) as exc_rem:
        cs.register_schedule(str(tmp_path), "s-rem", "cv1", cron="0 * * * *", target_machine="worker-a")
    assert exc_rem.value.code == "REMOTE_CWD_REQUIRED"

    with pytest.raises(cs.ScheduleError) as exc_id:
        cs.register_schedule(str(tmp_path), "../evil", "cv1", cron="0 * * * *")
    assert exc_id.value.code == "INVALID_ID"

    with pytest.raises(cs.ScheduleError) as exc_hk:
        cs.register_schedule(str(tmp_path), "bad-hk", "cv1", hooks=["pre-commit"])
    assert exc_hk.value.code == "INVALID_HOOK"

    assert cs.remove_schedule(str(tmp_path), "s-daily") == {"removed": "s-daily"}
    with pytest.raises(cs.ScheduleError) as exc_nf:
        cs.remove_schedule(str(tmp_path), "s-daily")
    assert exc_nf.value.code == "NOT_FOUND"

    # Symlink escape rejected fail-closed
    sym_root = tmp_path / "sym-ws"
    (sym_root / ".omo").mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    os.symlink(str(outside), str(sym_root / ".omo" / "canvas-schedules"))
    with pytest.raises(cs.ScheduleError) as exc_sym:
        cs.list_schedules(str(sym_root))
    assert exc_sym.value.code == "PATH_ESCAPE"


def test_tick_dry_run_execute_dedupe_hotl_pause_and_remote_fail_closed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    CanvasStore(str(tmp_path)).create_canvas("cv-ok", "OK Canvas")
    CanvasStore(str(tmp_path)).create_canvas("cv-paused", "Paused Canvas")
    cs.register_schedule(str(tmp_path), "s-ok", "cv-ok", cron="0 9 * * *", tz="UTC", missed_policy="catch_up_once")
    calls: List[Tuple[str, str, str]] = []

    def _fake_launch(cid: str, cwd: str, timeout: int = 300, dry_run: bool = False, initiator_principal: str = "", target_host: str = "local") -> JsonMap:
        calls.append((cid, initiator_principal, target_host))
        if cid == "cv-paused":
            return {"ok": True, "status": "paused", "pendingApprovalId": "ap-first"}
        return {"ok": True, "status": "completed"}

    monkeypatch.setattr(canvas_eval, "launch_canvas", _fake_launch)
    sched_dir = tmp_path / ".omo" / "canvas-schedules"
    runs_dir = tmp_path / ".omo" / "dags" / "runs"

    # Dry-run on empty workspace creates zero directories/files
    empty_ws = tmp_path / "empty-ws"
    empty_ws.mkdir()
    dry_empty = cs.tick_schedules(str(empty_ws), now_iso="2027-01-02T09:05:00Z", execute=False)
    assert dry_empty["ok"] is True and dry_empty["dryRun"] is True and dry_empty["exitCode"] == 0
    assert not (empty_ws / ".omo").exists()

    # Dry-run: zero writes to last-fired.json, zero .omo/dags/runs/*, zero .tick.lock / .tick.lock.ctl
    ctl_file = sched_dir / ".tick.lock.ctl"
    if ctl_file.exists():
        ctl_file.unlink()
    dry = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:05:00Z", execute=False)
    assert dry["ok"] is True and dry["dryRun"] is True and dry["exitCode"] == 0
    assert len(dry["executed"]) == 1 and dry["executed"][0]["id"] == "s-ok"
    assert calls == []
    assert not (sched_dir / "last-fired.json").exists()
    assert not (sched_dir / ".tick.lock").exists()
    assert not ctl_file.exists()
    assert sorted(p.name for p in sched_dir.iterdir()) == ["registry.json"]
    assert not runs_dir.exists()

    # Execute fires once and records last-fired watermark
    res1 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:05:00Z", execute=True)
    assert res1["ok"] is True and res1["dryRun"] is False and res1["exitCode"] == 0
    assert calls == [("cv-ok", "scheduler:cron", "local")]
    assert (sched_dir / "last-fired.json").is_file()
    assert not (sched_dir / ".tick.lock").exists()

    # Repeated tick skips already-fired slot
    res2 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:06:00Z", execute=True)
    assert res2["exitCode"] == 0 and res2["executed"] == [] and len(res2["skipped"]) == 1
    assert len(calls) == 1

    # Paused canvas with pending_approvals is skipped (no challenge storm) and yields exitCode=2
    pcache = DagCache("cv-paused", cwd=str(tmp_path), kind="dag")
    pcache._mutate(lambda d: d.update({"status": "paused", "pauseReason": "awaiting_approval", "pendingApprovalId": "ap-1", "pending_approvals": {"ap-1": {"challengeId": "ap-1", "status": "pending"}}}))
    cs.register_schedule(str(tmp_path), "s-paused", "cv-paused", cron="*/5 * * * *", tz="UTC")
    res_p = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:10:00Z", execute=True)
    assert res_p["ok"] is True and res_p["exitCode"] == 2
    assert len(res_p["paused"]) == 1 and res_p["paused"][0]["reason"] == "awaiting_approval"
    assert res_p["paused"][0]["pendingApprovalIds"] == ["ap-1"]
    assert len(calls) == 1  # launch_canvas was NOT called for paused canvas

    # Remote schedule fails closed with REMOTE_STAGE_UNSUPPORTED (exitCode=1)
    cs.register_schedule(str(tmp_path), "s-remote", "cv-ok", cron="*/5 * * * *", tz="UTC", target_machine="worker-a", remote_cwd="/srv/repo")
    res_r = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:15:00Z", execute=True)
    assert res_r["ok"] is False and res_r["exitCode"] == 2  # paused is non-empty -> exitCode 2
    assert len(res_r["failed"]) == 1 and res_r["failed"][0]["code"] == "REMOTE_STAGE_UNSUPPORTED"
    assert len(calls) == 1

    cs.remove_schedule(str(tmp_path), "s-paused")
    res_r2 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:15:00Z", execute=True)
    assert res_r2["ok"] is False and res_r2["exitCode"] == 1
    assert res_r2["failed"][0]["code"] == "REMOTE_STAGE_UNSUPPORTED"


def test_git_hook_install_idempotent_trigger_and_cli_exit_code_2(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    subprocess.run(["git", "init", "-q"], cwd=str(tmp_path), check=True)
    hooks_dir = tmp_path / ".git" / "hooks"
    hooks_dir.mkdir(parents=True, exist_ok=True)
    post_hook = hooks_dir / "post-commit"
    post_hook.write_text("#!/bin/sh\necho user-existing-hook", encoding="utf-8")

    ins1 = cs.install_git_hook(str(tmp_path), "post-commit")
    assert ins1["ok"] is True and ins1["updated"] is True
    mode = stat.S_IMODE(post_hook.stat().st_mode)
    assert mode == 0o755
    content1 = post_hook.read_text(encoding="utf-8")
    assert "echo user-existing-hook" in content1
    assert content1.count("# >>> gild-canvas-schedule post-commit") == 1
    assert content1.count("# <<< gild-canvas-schedule post-commit") == 1

    # Idempotent reinstall
    ins2 = cs.install_git_hook(str(tmp_path), "post-commit")
    assert ins2["ok"] is True and ins2["updated"] is False
    assert post_hook.read_text(encoding="utf-8") == content1

    # trigger_hook uses initiator_principal="scheduler:hook"
    seen: List[Tuple[str, str]] = []
    monkeypatch.setattr(canvas_eval, "launch_canvas", lambda cid, cwd, timeout=300, dry_run=False, initiator_principal="", target_host="local": (seen.append((cid, initiator_principal)), {"ok": True, "status": "completed"})[1])
    cs.register_schedule(str(tmp_path), "hk-build", "cv-hook", hooks=["post-commit"])
    tr = cs.trigger_hook(str(tmp_path), "post-commit", execute=True)
    assert tr["ok"] is True and tr["exitCode"] == 0 and seen == [("cv-hook", "scheduler:hook")]

    # CLI end-to-end: register, list, agy-schedule-spec, trigger paused -> exit code 2, remove
    rc_reg, reg_out, _ = _run_cli(["schedule", "register", "cli-s", "--canvas", "cv-hook", "--cron", "0 8 * * *", "--tz", "UTC", "--hook", "pre-push", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_reg == 0 and reg_out["ok"] is True

    rc_list, list_out, _ = _run_cli(["schedule", "list", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_list == 0 and {i["id"] for i in list_out["items"]} == {"hk-build", "cli-s"}  # type: ignore[union-attr]

    rc_spec, spec_out, _ = _run_cli(["schedule", "agy-schedule-spec", "cli-s", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_spec == 0 and spec_out["tier"] == "tier1" and spec_out["changeOnly"] is True and spec_out["approvalInvariant"] == "pause_and_exit"

    # Pause cv-hook with pending approval and verify CLI returns exit code 2 on both tick and trigger
    pcache = DagCache("cv-hook", cwd=str(tmp_path), kind="dag")
    pcache._mutate(lambda d: d.update({"status": "paused", "pauseReason": "awaiting_approval", "pendingApprovalId": "ap-cli", "pending_approvals": {"ap-cli": {"challengeId": "ap-cli", "status": "pending"}}}))

    rc_tick, tick_out, _ = _run_cli(["schedule", "tick", "--now", "2027-01-02T08:00:00Z", "--execute", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_tick == 2 and tick_out["exitCode"] == 2 and tick_out["paused"][0]["reason"] == "awaiting_approval"  # type: ignore[index]

    rc_trig, trig_out, _ = _run_cli(["schedule", "trigger", "post-commit", "--execute", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_trig == 2 and trig_out["exitCode"] == 2 and trig_out["paused"][0]["reason"] == "awaiting_approval"  # type: ignore[index]

    # Actually executing the installed POSIX sh hook propagates exit code 2 and preserves user line
    hook_proc = subprocess.run([str(post_hook)], cwd=str(tmp_path), capture_output=True, text=True, encoding="utf-8")
    assert hook_proc.returncode == 2 and "user-existing-hook" in hook_proc.stdout

    rc_rm, rm_out, _ = _run_cli(["schedule", "remove", "cli-s", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_rm == 0 and rm_out["removed"] == "cli-s"

    # Symlinked hook file rejected and lock timeout returns LOCK_TIMEOUT
    sym_hook = hooks_dir / "pre-push"
    target_hook = tmp_path / "outside-hook.sh"
    target_hook.write_text("#!/bin/sh\n", encoding="utf-8")
    os.symlink(str(target_hook), str(sym_hook))
    with pytest.raises(cs.ScheduleError) as exc_hl:
        cs.install_git_hook(str(tmp_path), "pre-push")
    assert exc_hl.value.code == "PATH_ESCAPE"

    monkeypatch.setattr(cs.dag_locks, "acquire_lock_dir", lambda _p, timeout=2.0: False)
    with pytest.raises(cs.ScheduleError) as exc_lk:
        cs.tick_schedules(str(tmp_path), execute=True)
    assert exc_lk.value.code == "LOCK_TIMEOUT"


def test_tick_schedules_batch_deadline_clamps_timeout_and_defers_remaining(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cs.register_schedule(str(tmp_path), "a-first", "cv-a", cron="*/5 * * * *", tz="UTC")
    cs.register_schedule(str(tmp_path), "b-second", "cv-b", cron="*/5 * * * *", tz="UTC")

    clock = [1000.0]
    seen: List[Tuple[str, int]] = []
    monkeypatch.setattr(cs.time, "monotonic", lambda: clock[0])

    def _fake_launch(cid: str, cwd: str, timeout: int = 300, dry_run: bool = False, initiator_principal: str = "", target_host: str = "local") -> dict:
        seen.append((cid, timeout))
        clock[0] += 80.0  # consume 80s so remaining < 55s cleanup margin for b-second
        return {"ok": True, "status": "completed"}

    monkeypatch.setattr(canvas_eval, "launch_canvas", _fake_launch)

    res = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:05:00Z", execute=True, timeout=180, max_total_sec=120)
    assert res["ok"] is True and res["exitCode"] == 0
    # First entry clamped to 120 - 55 = 65s (< 180s)
    assert seen == [("cv-a", 65)]
    assert [e["id"] for e in res["executed"]] == ["a-first"]
    assert any(s["id"] == "b-second" and s["reason"] == "budget_exhausted" for s in res["skipped"])
    # Deferred entry MUST NOT be marked fired, and MUST be queued in deferred map
    fdoc = json.loads(Path(cs._store_paths(str(tmp_path))[1]).read_text(encoding="utf-8"))
    assert "a-first" in fdoc["fired"] and "b-second" not in fdoc["fired"]
    assert fdoc["deferred"]["b-second"] == "2027-01-02T09:05:00+00:00"
    assert any(s["id"] == "b-second" and s.get("deferred") is True for s in res["skipped"])

    # CLI passes --max-total-sec through and invalid <= 0 fails closed
    rc_low, low_out, _ = _run_cli(["schedule", "tick", "--now", "2027-01-02T09:05:00Z", "--execute", "--max-total-sec", "10", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_low == 0 and any(s["id"] == "b-second" and s["reason"] == "budget_exhausted" for s in low_out["skipped"])  # type: ignore[index]
    with pytest.raises(cs.ScheduleError) as exc_bad:
        cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:05:00Z", execute=True, max_total_sec=0)
    assert exc_bad.value.code == "INVALID_TIMEOUT"


def test_budget_exhausted_deferred_slot_retries_once_on_next_tick_and_expires_after_ttl(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cs.register_schedule(str(tmp_path), "a-first", "cv-a", cron="5 9 * * *", tz="UTC", missed_policy="skip")
    cs.register_schedule(str(tmp_path), "b-fixed", "cv-b", cron="5 9 * * *", tz="UTC", missed_policy="skip")
    cs.register_schedule(str(tmp_path), "c-stale", "cv-c", cron="5 9 * * *", tz="UTC", missed_policy="skip")

    clock = [2000.0]
    seen: List[str] = []
    monkeypatch.setattr(cs.time, "monotonic", lambda: clock[0])

    def _fake_launch(cid: str, cwd: str, timeout: int = 300, dry_run: bool = False, initiator_principal: str = "", target_host: str = "local") -> dict:
        seen.append(cid)
        clock[0] += 80.0
        return {"ok": True, "status": "completed"}

    monkeypatch.setattr(canvas_eval, "launch_canvas", _fake_launch)

    # At 09:05, a-first runs and consumes budget -> b-fixed & c-stale are deferred
    r1 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:05:00Z", execute=True, timeout=180, max_total_sec=120)
    assert [e["id"] for e in r1["executed"]] == ["a-first"]
    assert {s["id"] for s in r1["skipped"] if s.get("deferred")} == {"b-fixed", "c-stale"}

    # At 09:06 (cron "5 9 * * *" does NOT match!), b-fixed retries once via deferred slot; c-stale defers again
    clock[0] = 3000.0
    r2 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:06:00Z", execute=True, timeout=180, max_total_sec=120)
    assert [e["id"] for e in r2["executed"]] == ["b-fixed"]
    assert seen == ["cv-a", "cv-b"]

    # At 09:07, b-fixed MUST NOT double-fire
    r3 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T09:07:00Z", execute=True)
    assert [e["id"] for e in r3["executed"]] == ["c-stale"]

    # Stale deferred entry (> 60 min old) is pruned without firing
    fired_p = Path(cs._store_paths(str(tmp_path))[1])
    fdoc = json.loads(fired_p.read_text(encoding="utf-8"))
    fdoc["deferred"]["b-fixed"] = "2027-01-02T08:00:00+00:00"
    fdoc["fired"].pop("b-fixed", None)
    fired_p.write_text(json.dumps(fdoc), encoding="utf-8")
    r4 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T10:15:00Z", execute=True)
    assert r4["executed"] == []
    fdoc_after = json.loads(fired_p.read_text(encoding="utf-8"))
    assert "b-fixed" not in fdoc_after.get("deferred", {})

    # Deferred retry is strictly one-shot even if launch_canvas raises an exception
    fdoc_after["deferred"]["b-fixed"] = "2027-01-02T11:05:00+00:00"
    fired_p.write_text(json.dumps(fdoc_after), encoding="utf-8")
    fail_calls: List[str] = []

    def _boom(cid: str, *_a: object, **_kw: object) -> dict:
        fail_calls.append(cid)
        raise DagStoreError("boom", code="RUN_ERROR")

    monkeypatch.setattr(canvas_eval, "launch_canvas", _boom)
    r_fail1 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T11:06:00Z", execute=True)
    assert len(r_fail1["failed"]) == 1 and fail_calls == ["cv-b"]
    r_fail2 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T11:07:00Z", execute=True)
    assert r_fail2["failed"] == [] and fail_calls == ["cv-b"]

    # Re-registering a schedule ID invalidates its stale deferred slot BEFORE writing registry.json
    fdoc_rep = json.loads(fired_p.read_text(encoding="utf-8"))
    fdoc_rep["deferred"]["b-fixed"] = "2027-01-02T11:10:00+00:00"
    fired_p.write_text(json.dumps(fdoc_rep), encoding="utf-8")
    real_write = cs.dag_locks._atomic_write_0600
    reg_p = cs._store_paths(str(tmp_path))[0]

    def _fail_reg_write(path: str, payload: object) -> None:
        if path == reg_p:
            raise OSError("simulated registry write failure")
        real_write(path, payload)

    monkeypatch.setattr(cs.dag_locks, "_atomic_write_0600", _fail_reg_write)
    with pytest.raises(OSError):
        cs.register_schedule(str(tmp_path), "b-fixed", "cv-replacement", cron="5 9 * * *", tz="UTC", missed_policy="skip")
    assert "b-fixed" not in json.loads(fired_p.read_text(encoding="utf-8")).get("deferred", {})
    monkeypatch.setattr(cs.dag_locks, "_atomic_write_0600", real_write)
    cs.register_schedule(str(tmp_path), "b-fixed", "cv-replacement", cron="5 9 * * *", tz="UTC", missed_policy="skip")

    # Under catch_up_once, a failed deferred retry also consumes the slot watermark so it is strictly one-shot
    cs.register_schedule(str(tmp_path), "d-catchup", "cv-cu", cron="5 12 * * *", tz="UTC", missed_policy="catch_up_once")
    fdoc_cu = json.loads(fired_p.read_text(encoding="utf-8"))
    fdoc_cu["deferred"]["d-catchup"] = "2027-01-02T12:05:00+00:00"
    fired_p.write_text(json.dumps(fdoc_cu), encoding="utf-8")
    cu_calls: List[str] = []
    monkeypatch.setattr(canvas_eval, "launch_canvas", lambda cid, *_a, **_kw: (cu_calls.append(cid), (_ for _ in ()).throw(DagStoreError("boom", code="RUN_ERROR")))[1])
    r_cu1 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T12:06:00Z", execute=True)
    assert len(r_cu1["failed"]) == 1 and cu_calls == ["cv-cu"]
    r_cu2 = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T12:07:00Z", execute=True)
    assert r_cu2["failed"] == [] and cu_calls == ["cv-cu"]

    # HotL pause race: if approval becomes pending between tick_schedules and _run_entry, deferred & fired stay untouched
    fdoc_race = json.loads(fired_p.read_text(encoding="utf-8"))
    fdoc_race["fired"].pop("d-catchup", None)
    fdoc_race["deferred"]["d-catchup"] = "2027-01-02T13:05:00+00:00"
    fired_p.write_text(json.dumps(fdoc_race), encoding="utf-8")
    checks = {"n": 0}
    monkeypatch.setattr(cs, "_paused_approval_ids", lambda _cwd, _cid: (checks.__setitem__("n", checks["n"] + 1), ["ap-race"] if checks["n"] >= 2 else [])[1])
    race_calls: List[str] = []
    monkeypatch.setattr(canvas_eval, "launch_canvas", lambda cid, *_a, **_kw: (race_calls.append(cid), {"ok": True, "status": "completed"})[1])
    r_race = cs.tick_schedules(str(tmp_path), now_iso="2027-01-02T13:06:00Z", execute=True)
    assert r_race["exitCode"] == 2 and len(r_race["paused"]) == 1 and race_calls == []
    fdoc_race_after = json.loads(fired_p.read_text(encoding="utf-8"))
    assert "d-catchup" not in fdoc_race_after["fired"] and fdoc_race_after["deferred"]["d-catchup"] == "2027-01-02T13:05:00+00:00"
