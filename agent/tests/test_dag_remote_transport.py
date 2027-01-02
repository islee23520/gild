"""Tests for fail-closed remote hc exec --on validation, transport, and launcher guards."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

import pytest

import canvas_eval
import dag_launch
import dag_run
from canvas_schema import JsonMap
from canvas_store import CanvasStore
from dag_store import DagStoreError


@pytest.mark.parametrize("machine", [None, "", "local", "LOCAL", "Local"])
def test_validate_remote_target_local_returns_none(machine: Optional[str]) -> None:
    assert dag_launch.validate_remote_target(machine, None) == (None, None)
    assert dag_launch.validate_remote_target(machine, "") == (None, None)
    with pytest.raises(DagStoreError) as exc:
        dag_launch.validate_remote_target(machine, "/srv/repo")
    assert exc.value.code == "INVALID_TARGET_MACHINE"


@pytest.mark.parametrize(
    "bad_machine",
    ["-bad", "--on", "has space", "has\ttab", "has\nnewline", "has\x00nul", "bad/path", "bad\\path", "   ", "\x7fctrl"],
)
def test_validate_remote_target_rejects_bad_machine(bad_machine: str) -> None:
    with pytest.raises(DagStoreError) as exc:
        dag_launch.validate_remote_target(bad_machine, "/srv/repo")
    assert exc.value.code == "INVALID_TARGET_MACHINE"


@pytest.mark.parametrize("missing_cwd", [None, "", "   "])
def test_validate_remote_target_requires_remote_cwd(missing_cwd: Optional[str]) -> None:
    with pytest.raises(DagStoreError) as exc:
        dag_launch.validate_remote_target("worker-a", missing_cwd)
    assert exc.value.code == "REMOTE_CWD_REQUIRED"


@pytest.mark.parametrize(
    "bad_cwd",
    [
        "relative/path",
        "./local",
        "-flag",
        "/srv/../etc",
        "/srv/a/..",
        "C:\\work\\..\\secret",
        "/srv/repo\x00evil",
        "/srv/repo\nevil",
        "/srv/repo\revil",
        "/" + ("a" * 512),
    ],
)
def test_validate_remote_target_rejects_invalid_remote_cwd(bad_cwd: str) -> None:
    with pytest.raises(DagStoreError) as exc:
        dag_launch.validate_remote_target("worker-a", bad_cwd)
    assert exc.value.code == "INVALID_REMOTE_CWD"


def test_validate_remote_target_accepts_posix_and_windows_abs() -> None:
    assert dag_launch.validate_remote_target("worker-a", "/srv/foo..bar/repo") == ("worker-a", "/srv/foo..bar/repo")
    assert dag_launch.validate_remote_target("win-node", "C:\\workspace\\repo") == ("win-node", "C:\\workspace\\repo")


def test_transport_remote_fail_closed_and_command_shape(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cmd = ["agy", "--no-server"]
    # Local fallback still works when disabled or hc absent
    monkeypatch.setenv("PATH", str(tmp_path))
    monkeypatch.delenv("OMO_DISABLE_HC_LANES", raising=False)
    assert dag_launch.transport(cmd, tmp_path, 60) == cmd

    # Remote with hc missing -> HC_REQUIRED (never falls back to local)
    with pytest.raises(DagStoreError) as exc_miss:
        dag_launch.transport(cmd, tmp_path, 60, target_machine="worker-a", remote_cwd="/srv/repo")
    assert exc_miss.value.code == "HC_REQUIRED"

    # Remote with OMO_DISABLE_HC_LANES=1 -> HC_DISABLED_FOR_REMOTE (never falls back to local)
    monkeypatch.setenv("OMO_DISABLE_HC_LANES", "1")
    with pytest.raises(DagStoreError) as exc_dis:
        dag_launch.transport(cmd, tmp_path, 60, target_machine="worker-a", remote_cwd="/srv/repo")
    assert exc_dis.value.code == "HC_DISABLED_FOR_REMOTE"

    # Remote with hc present -> builds exact `hc exec --on <machine> --cwd <rcwd> --timeout <t+30> ... -- *cmd`
    monkeypatch.delenv("OMO_DISABLE_HC_LANES", raising=False)
    monkeypatch.setattr(dag_run.shutil, "which", lambda name: "/usr/local/bin/hc" if name == "hc" else None)
    argv = dag_launch.transport(cmd, tmp_path, 60, target_machine="worker-a", remote_cwd="/srv/repo")
    assert argv[:8] == ["/usr/local/bin/hc", "exec", "--on", "worker-a", "--cwd", "/srv/repo", "--timeout", "90"]
    assert argv[-3:] == ["--", "agy", "--no-server"]


def test_dag_launch_and_canvas_launch_fail_closed_on_remote_target(tmp_path: Path) -> None:
    spec = {
        "key": "remote-dag",
        "targetMachine": "worker-a",
        "remoteCwd": "/srv/repo",
        "nodes": [{"id": "n1", "prompt": "run task"}],
    }
    (tmp_path / "remote.json").write_text(json.dumps(spec), encoding="utf-8")
    with pytest.raises(DagStoreError) as exc_dag:
        dag_launch.launch("remote.json", str(tmp_path), 60)
    assert exc_dag.value.code == "REMOTE_STAGE_UNSUPPORTED"
    assert not list((tmp_path / ".omo" / "dags" / "runs").glob("*.lock")) if (tmp_path / ".omo" / "dags" / "runs").exists() else True

    # Invalid remote trigger fails upfront even in dry-run
    bad_nodes: JsonMap = {
        "trig": {"id": "trig", "kind": "trigger", "label": "T", "position": {"x": 0, "y": 0}, "inputs": [], "outputs": [{"id": "out", "name": "Out", "dataType": "signal"}], "config": {"triggerType": "manual", "targetMachine": "worker-a"}},
        "a1": {"id": "a1", "kind": "agent", "label": "A", "position": {"x": 200, "y": 0}, "inputs": [{"id": "in", "name": "In", "dataType": "any"}], "outputs": [], "config": {"prompt": "hi"}},
    }
    bad_edges: JsonMap = {
        "e1": {"id": "e1", "semantic": "flow", "from": {"nodeId": "trig", "portId": "out"}, "to": {"nodeId": "a1", "portId": "in"}},
    }
    CanvasStore(str(tmp_path)).create_canvas("bad-rem", "Bad Remote", nodes=bad_nodes, edges=bad_edges)
    with pytest.raises(DagStoreError) as exc_dry:
        canvas_eval.launch_canvas("bad-rem", str(tmp_path), timeout=60, dry_run=True)
    assert exc_dry.value.code == "REMOTE_CWD_REQUIRED"

    # Valid remote trigger allows dry-run plan inspection, fails closed on execute
    ok_nodes = json.loads(json.dumps(bad_nodes))
    ok_nodes["trig"]["config"]["remoteCwd"] = "/srv/repo"
    CanvasStore(str(tmp_path)).create_canvas("ok-rem", "OK Remote", nodes=ok_nodes, edges=bad_edges)
    plan = canvas_eval.launch_canvas("ok-rem", str(tmp_path), timeout=60, dry_run=True)
    assert plan["ok"] is True and plan["dryRun"] is True
    with pytest.raises(DagStoreError) as exc_exec:
        canvas_eval.launch_canvas("ok-rem", str(tmp_path), timeout=60, dry_run=False)
    assert exc_exec.value.code == "REMOTE_STAGE_UNSUPPORTED"
    assert not (tmp_path / ".omo" / "dags" / "runs" / "ok-rem.json").exists()

    # Remote continuation snapshot MUST fail closed on resume before lock/coordinator launch
    rdir = tmp_path / ".omo" / "dags" / "runs"
    rdir.mkdir(parents=True, exist_ok=True)
    (rdir / "ok-rem.continuation.json").write_text(
        json.dumps({"canvasId": "ok-rem", "kind": "dag", "waves": [], "pendingChallengeIds": [], "targetMachine": "worker-a", "remoteCwd": "/srv/repo", "targetHost": "worker-a"}),
        encoding="utf-8",
    )
    with pytest.raises(DagStoreError) as exc_res:
        canvas_eval.resume_canvas("ok-rem", str(tmp_path), timeout=60)
    assert exc_res.value.code == "REMOTE_STAGE_UNSUPPORTED"
    assert not (rdir / "ok-rem.json.lock").exists()
