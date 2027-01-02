"""End-to-end HotL approval_gate invariant tests for scheduled cron and git-hook Canvas runs."""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Dict, List

import pytest

_SCRIPTS = Path(__file__).resolve().parents[1] / "plugins" / "omo-native" / "scripts"
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))

import canvas_approval as approval
import canvas_cli
import canvas_eval
import canvas_schedule
from canvas_store import CanvasStore
from dag_store import DagCache, DagStoreError


def _create_hotl_canvas(cwd: Path, slug: str = "sched-hotl") -> None:
    store = CanvasStore(str(cwd))
    nodes = {
        "trig": {"id": "trig", "kind": "trigger", "label": "Cron", "position": {"x": 0, "y": 0}, "inputs": [], "outputs": [{"id": "out", "name": "Out", "dataType": "signal"}], "config": {"triggerType": "cron", "cron": "*/5 * * * *"}},
        "gate": {"id": "gate", "kind": "approval_gate", "label": "Deploy Gate", "position": {"x": 200, "y": 0}, "inputs": [{"id": "in", "name": "In", "dataType": "signal"}], "outputs": [{"id": "out", "name": "Out", "dataType": "signal"}], "config": {"approvalPolicy": {"required": True, "ttlSec": 900, "preventSelfReview": True}}},
        "deploy": {"id": "deploy", "kind": "agent", "label": "Deploy", "position": {"x": 400, "y": 0}, "inputs": [{"id": "in", "name": "In", "dataType": "signal"}], "outputs": [], "config": {"prompt": "deploy release", "category": "quick"}},
    }
    edges = {
        "e1": {"id": "e1", "from": {"nodeId": "trig", "portId": "out"}, "to": {"nodeId": "gate", "portId": "in"}, "semantic": "flow"},
        "e2": {"id": "e2", "from": {"nodeId": "gate", "portId": "out"}, "to": {"nodeId": "deploy", "portId": "in"}, "semantic": "approval_gate"},
    }
    store.create_canvas(slug, "Scheduled HotL", nodes=nodes, edges=edges)


def _patch_inprocess_runner(monkeypatch: pytest.MonkeyPatch, executed_prompts: List[str]) -> None:
    """Replace coordinator subprocess with in-process canvas_eval.canvas_workflow execution."""
    monkeypatch.setattr(canvas_eval.dag_run, "find_binary", lambda name: "/usr/bin/true" if name == "agy" else None, raising=False)
    monkeypatch.setattr(canvas_eval.dag_run, "transport", lambda cmd, _cwd, _timeout: cmd, raising=False)

    def _fake_run(argv, cwd=None, **_kw):  # noqa: ANN001
        prompt_text = argv[-1]
        marker = "ScriptPath="
        i = prompt_text.index(marker) + len(marker)
        script_path = json.loads(prompt_text[i : prompt_text.index(" and Description", i)])
        folder = str(Path(script_path).parent)

        async def _fake_agent(p: str, **_akw) -> str:
            executed_prompts.append(p)
            return "deployed-ok"

        async def _fake_parallel(items, fn):  # noqa: ANN001
            return [await fn(x) for x in items]

        asyncio.run(canvas_eval.canvas_workflow(folder, _fake_agent, _fake_parallel, "conv-sched-hotl"))

        class _Proc:
            returncode = 0
            stdout = "ok"
            stderr = ""

        return _Proc()

    monkeypatch.setattr(canvas_eval.dag_run.subprocess, "run", _fake_run)


def test_scheduled_cron_and_hook_runs_pause_at_approval_gate_and_resume_only_with_receipt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _create_hotl_canvas(tmp_path, "sched-hotl")
    executed_prompts: List[str] = []
    _patch_inprocess_runner(monkeypatch, executed_prompts)

    canvas_schedule.register_schedule(
        str(tmp_path), "nightly", "sched-hotl", cron="*/5 * * * *", tz="UTC", hooks=["post-commit"]
    )

    # 1. Scheduled cron tick hits approval_gate -> MUST Pause-and-Exit (exit code 2), never run deploy!
    rc1 = canvas_cli.main(["--cwd", str(tmp_path), "--json", "schedule", "tick", "--now", "2027-01-02T03:05:00Z", "--execute"])
    out1 = json.loads(capsys.readouterr().out)
    assert rc1 == 2
    assert out1["exitCode"] == 2
    assert len(out1["paused"]) == 1
    assert out1["paused"][0]["reason"] == "awaiting_approval"
    assert executed_prompts == []

    # Continuation snapshot and pending challenge must exist with scheduler:cron initiator
    cont = tmp_path / ".omo" / "dags" / "runs" / "sched-hotl.continuation.json"
    assert cont.is_file()
    cache = DagCache("sched-hotl", cwd=str(tmp_path), read_only=True)
    summary = cache.summary()
    assert summary["status"] == "paused"
    assert summary["pauseReason"] == "awaiting_approval"
    pending_map: Dict[str, dict] = summary["pending_approvals"]  # type: ignore[assignment]
    assert len(pending_map) == 1
    challenge = next(iter(pending_map.values()))
    assert challenge["initiatorPrincipalId"] == "scheduler:cron"

    # 2. Second cron tick + git hook trigger while paused MUST NOT create duplicate challenges or run deploy
    rc2 = canvas_cli.main(["--cwd", str(tmp_path), "--json", "schedule", "tick", "--now", "2027-01-02T03:10:00Z", "--execute"])
    out2 = json.loads(capsys.readouterr().out)
    assert rc2 == 2
    assert len(out2["paused"]) == 1
    assert out2["paused"][0]["reason"] == "awaiting_approval"

    rc_hook = canvas_cli.main(["--cwd", str(tmp_path), "--json", "schedule", "trigger", "post-commit", "--execute"])
    out_hook = json.loads(capsys.readouterr().out)
    assert rc_hook == 2
    assert len(out_hook["paused"]) == 1
    assert executed_prompts == []
    assert len(DagCache("sched-hotl", cwd=str(tmp_path), read_only=True).summary()["pending_approvals"]) == 1

    # 3. Unsigned resume MUST fail closed
    with pytest.raises(approval.ApprovalError):
        canvas_eval.resume_canvas("sched-hotl", str(tmp_path), timeout=60)
    assert executed_prompts == []

    # 4. Enroll human approver, verify self-review is rejected, then resolve & resume cleanly
    approval.enroll_approver(
        str(tmp_path),
        credential_id="cred-sched-owner",
        principal_id="owner-human",
        public_key_spki_pem="-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----\n",
        platform="apple_secure_enclave",
        biometry_only=True,
    )
    approval.enroll_approver(
        str(tmp_path),
        credential_id="cred-sched-self",
        principal_id="scheduler:cron",
        public_key_spki_pem="-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAself\n-----END PUBLIC KEY-----\n",
        platform="apple_secure_enclave",
        biometry_only=True,
    )

    def _fake_verifier(req: Dict[str, object]) -> Dict[str, object]:
        op = req.get("op")
        if op == "canonicalize":
            return {"ok": True, "canonical": "canon-payload", "sha256": "b" * 64, "challengeB64u": "Y2hhbA"}
        if op == "verify":
            return {"ok": True, "assuranceLevel": "biometric_hardware"}
        if op == "verify_receipt":
            return {"ok": True}
        if op == "receipt_hash":
            return {"ok": True, "receiptSha256": "a" * 64}
        return {"ok": False, "code": "UNKNOWN_OP"}

    monkeypatch.setattr(approval, "_run_verifier", _fake_verifier)
    rw_cache = DagCache("sched-hotl", cwd=str(tmp_path))

    with pytest.raises(approval.ApprovalError) as self_exc:
        approval.resolve_challenge(
            rw_cache, str(tmp_path), challenge["challengeId"],
            decision="approve", credential_id="cred-sched-self", signature_b64="c2ln", principal_id="scheduler:cron",
        )
    assert self_exc.value.code == "SELF_REVIEW_FORBIDDEN"

    resolved = approval.resolve_challenge(
        rw_cache, str(tmp_path), challenge["challengeId"],
        decision="approve", credential_id="cred-sched-owner", signature_b64="c2ln", principal_id="owner-human",
    )
    assert resolved["ok"] is True

    resumed = canvas_eval.resume_canvas("sched-hotl", str(tmp_path), timeout=60)
    assert resumed["ok"] is True
    assert resumed["status"] == "completed"
    assert len(executed_prompts) == 1
    assert executed_prompts[0].startswith("deploy release")
    assert "owner-human" in executed_prompts[0]
    assert "biometric_hardware" in executed_prompts[0]
