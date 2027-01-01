"""Tests for structured failed-turn evidence extraction, failure_envelope mapping, and 4-state completion_check."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

NATIVE_SCRIPTS = Path(__file__).resolve().parent.parent / "plugins" / "omo-native" / "scripts"
if str(NATIVE_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(NATIVE_SCRIPTS))

import completion_check as cc  # noqa: E402
import failed_turn_evidence as fte  # noqa: E402
import failure_envelope as fe  # noqa: E402
import ulw_loop  # noqa: E402


def test_extract_evidence_all_reasons_and_jsonl(tmp_path: Path) -> None:
    ev_ctx = fte.extract_evidence_from_text("Error: maximum context length exceeded (200k tokens)")
    assert ev_ctx is not None and ev_ctx.reason == "context_exhausted"

    ev_quota = fte.extract_evidence_from_text("insufficient_quota: billing hard limit reached", http_status=402)
    assert ev_quota is not None and ev_quota.reason == "provider_quota_exhausted" and ev_quota.http_status == 402

    ev_rate = fte.extract_evidence_from_text("HTTP 429 Too Many Requests; Retry-After: 45")
    assert ev_rate is not None and ev_rate.reason == "provider_rate_limited"
    assert ev_rate.retry_after_ms == 45_000 and ev_rate.http_status == 429

    ev_ref = fte.extract_evidence_from_text("provider_refusal: policy_category=cyber detailed private text ignored")
    assert ev_ref is not None and ev_ref.reason == "provider_refusal"
    assert ev_ref.refusal_category == "cyber"

    ev_unsup = fte.extract_evidence_from_text("unsupported media type", http_status=415)
    assert ev_unsup is not None and ev_unsup.reason == "unsupported_input"

    jlog = tmp_path / "transcript.jsonl"
    jlog.write_text(
        json.dumps({"event": "start"}) + "\n"
        + json.dumps({"error": {"message": "rate limit exceeded, retry-after: 12", "status_code": 429}}) + "\n",
        encoding="utf-8",
    )
    ev_j = fte.extract_evidence_from_jsonl(str(jlog))
    assert ev_j is not None and ev_j.reason == "provider_rate_limited" and ev_j.retry_after_ms == 12_000


def test_failure_envelope_integration_with_evidence() -> None:
    ev_rate = fte.FailedTurnEvidence(reason="provider_rate_limited", retry_after_ms=5000, http_status=429)
    st, env = fe.classify_worker_outcome(exit_code=1, saw_result=False, saw_action=True, evidence=ev_rate)
    assert st == "failed" and env is not None
    assert env.failure_class == "provider_rate_limited"
    assert env.recoverability == "recoverable" and env.retryable is True

    ev_ref = fte.FailedTurnEvidence(reason="provider_refusal", refusal_category="safety")
    st2, env2 = fe.classify_worker_outcome(exit_code=1, saw_result=False, evidence=ev_ref)
    assert st2 == "failed" and env2 is not None
    assert env2.failure_class == "provider_refusal"
    assert env2.recoverability == "hard" and env2.retryable is False

    ev_quota = fte.FailedTurnEvidence(reason="provider_quota_exhausted")
    _, env3 = fe.classify_worker_outcome(exit_code=1, saw_result=False, evidence=ev_quota)
    assert env3 is not None and env3.recoverability == "degrade"


def test_completion_check_four_states(tmp_path: Path) -> None:
    res_ok = cc.run_completion_check([sys.executable, "-c", "print('all good')"], cwd=str(tmp_path))
    assert res_ok.kind == "passed" and res_ok.exit_code == 0 and "all good" in res_ok.output

    res_fail = cc.run_completion_check([sys.executable, "-c", "print('x' * 70000); import sys; sys.exit(1)"], cwd=str(tmp_path))
    assert res_fail.kind == "failed" and res_fail.exit_code == 1 and res_fail.overflow is True
    assert len(res_fail.output.encode("utf-8")) <= cc.STDOUT_LIMIT_BYTES

    res_wait = cc.run_completion_check([sys.executable, "-c", "import sys; sys.exit(75)"], cwd=str(tmp_path))
    assert res_wait.kind == "waiting" and res_wait.exit_code == 75

    res_to = cc.run_completion_check([sys.executable, "-c", "import time; time.sleep(5)"], cwd=str(tmp_path), timeout_sec=0.3)
    assert res_to.kind == "unavailable" and res_to.cause == "timeout"

    res_spawn = cc.run_completion_check(["/nonexistent-binary-xyz-9999"], cwd=str(tmp_path))
    assert res_spawn.kind == "unavailable" and res_spawn.cause == "spawn_failed"


def test_ulw_loop_verify_subcommand_preserves_state_on_unavailable(tmp_path: Path) -> None:
    ws = tmp_path / "ws"
    ws.mkdir()
    cg = argparse.Namespace(
        session="s-verify",
        brief="Verify completion check",
        when_to_stop=None,
        goals_json=json.dumps([{"id": "G001", "title": "Goal 1", "successCriteria": [{"id": "C001", "scenario": "tests pass", "expected": "rc=0"}]}]),
        force=True,
        cwd=str(ws),
    )
    _, rc = ulw_loop.cmd_create_goals(cg)
    assert rc == 0

    # Unavailable check must NOT mark C001 as failed
    vf_unavail = argparse.Namespace(
        session="s-verify", goal_id="G001", criterion_id="C001", timeout=5.0, cwd=str(ws),
        cmd=["--", "/nonexistent-check-bin-9999"],
    )
    out_u, rc_u = ulw_loop.cmd_verify(vf_unavail)
    assert rc_u == 2 and out_u["ok"] is False
    crit_res, _ = ulw_loop.cmd_criteria(argparse.Namespace(session="s-verify", goal_id="G001", cwd=str(ws)))
    assert crit_res["result"]["successCriteria"][0]["status"] == "pending"

    # Passing check records pass evidence
    vf_pass = argparse.Namespace(
        session="s-verify", goal_id="G001", criterion_id="C001", timeout=5.0, cwd=str(ws),
        cmd=["--", sys.executable, "-c", "print('verified ok')"],
    )
    out_p, rc_p = ulw_loop.cmd_verify(vf_pass)
    assert rc_p == 0 and out_p["ok"] is True
    crit_res2, _ = ulw_loop.cmd_criteria(argparse.Namespace(session="s-verify", goal_id="G001", cwd=str(ws)))
    assert crit_res2["result"]["successCriteria"][0]["status"] == "pass"
