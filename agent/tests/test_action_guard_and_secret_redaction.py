"""Tests for extended action guards (rm path-scope, destructive gh) and runtime dynamic secret redaction."""
from __future__ import annotations

import base64
from pathlib import Path
import sys

import pytest

NATIVE_SCRIPTS = Path(__file__).resolve().parent.parent / "plugins" / "omo-native" / "scripts"
if str(NATIVE_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(NATIVE_SCRIPTS))

import action_guard_ext as age  # noqa: E402
import log_redactor as lr  # noqa: E402
import runtime_secret_guard as rsg  # noqa: E402
import shell_safety as ss  # noqa: E402


def test_rm_path_scope_blocks_protected_and_ancestors_allows_workspace_child(tmp_path: Path) -> None:
    ws = tmp_path / "workspace" / "proj"
    ws.mkdir(parents=True)
    sub = ws / "build_out"
    sub.mkdir()

    # Protected system path denied
    v_sys = ss.check_destructive_command("rm -rf /etc/nginx", cwd=str(ws))
    assert v_sys is not None and v_sys["decision"] == "deny"

    # Ancestor of workspace denied
    v_anc = ss.check_destructive_command("rm -rf ..", cwd=str(ws))
    assert v_anc is not None and v_anc["decision"] == "deny"

    # Inside workspace allowed
    assert ss.check_destructive_command("rm -rf build_out", cwd=str(ws)) is None

    # Protected home config denied when cwd is outside temp (simulate non-temp path check via direct helper)
    v_ssh = age.check_rm_path_scope("rm", ["-rf", "~/.ssh"], cwd="/non-temp-proj")
    assert v_ssh is not None and v_ssh["decision"] == "deny"


def test_gh_destructive_guard_matrix() -> None:
    v_del = ss.check_destructive_command("gh repo delete org/repo --yes")
    assert v_del is not None and v_del["decision"] == "deny"

    v_sec = ss.check_destructive_command("gh secret delete PROD_KEY -R org/repo")
    assert v_sec is not None and v_sec["decision"] == "force_ask"

    v_api = ss.check_destructive_command("gh api -X DELETE repos/org/repo/releases/1")
    assert v_api is not None and v_api["decision"] == "force_ask"

    v_api2 = ss.check_destructive_command("gh api --method=DELETE repos/org/repo/hooks/1")
    assert v_api2 is not None and v_api2["decision"] == "force_ask"

    assert ss.check_destructive_command("gh pr view 42 --json title") is None
    assert ss.check_destructive_command("gh api repos/org/repo") is None


def test_runtime_secret_guard_redacts_raw_and_encoded_env_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    secret = "RuntimeSecretValueAbCdEf123456"
    b64 = base64.b64encode(secret.encode()).decode("ascii")
    hx = secret.encode().hex()
    rev = secret[::-1]

    fake_env = {"TEST_DEPLOY_SECRET": secret}
    sample = f"raw={secret} rev={rev} hex={hx} b64={b64}"
    redacted = rsg.redact_dynamic_secrets(sample, env=fake_env)
    for leaked in (secret, rev, hx, b64):
        assert leaked not in redacted
    assert rsg.REDACTED_TOKEN in redacted

    monkeypatch.setenv("TEST_LIVE_API_TOKEN", secret)
    lr_out = lr.redact_text(f"failure output leaked {b64} and {rev}")
    assert b64 not in lr_out and rev not in lr_out
    assert rsg.REDACTED_TOKEN in lr_out
