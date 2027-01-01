"""Tests for clean-room MIT memory self-maintenance, extended audit, and dynamic env secret guards."""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import sys

import pytest

BUNDLE_SCRIPTS = Path(__file__).resolve().parent.parent / "plugins" / "omo-bundle" / "scripts"
if str(BUNDLE_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(BUNDLE_SCRIPTS))

import omo_memory_admin as admin  # noqa: E402
import omo_memory_core as core  # noqa: E402
import omo_memory_doctor as doctor  # noqa: E402
import omo_memory_maintenance as maint  # noqa: E402
import omo_memory_ops as ops  # noqa: E402
import omo_memory_secrets as dyn_sec  # noqa: E402


def _make_identity(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict:
    mem_home = tmp_path / "memhome"
    monkeypatch.setenv("OMO_MEMORY_HOME", str(mem_home))
    ws = tmp_path / "project-alpha"
    ws.mkdir()
    ident = core.resolve_identity(cwd=str(ws))
    core.init_repo(ident)
    ident["exists"] = True
    return ident


def test_autolink_preserves_protected_spans_and_is_idempotent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ident = _make_identity(tmp_path, monkeypatch)
    core.mutate_memory(
        ident,
        "create",
        "add project note",
        file_path="notes/apollo-engine.md",
        description="Apollo Engine Architecture",
        file_text="# Apollo Engine\n\nCore pipeline spec.\n",
    )
    body = (
        "# Weekly Digest\n\n"
        "Mention Apollo Engine once in prose and Apollo Engine a second time.\n\n"
        "```python\nname = 'Apollo Engine'\n```\n\n"
        "Inline `Apollo Engine` and <!-- Apollo Engine --> stay untouched.\n"
    )
    core.mutate_memory(
        ident,
        "create",
        "add digest",
        file_path="notes/digest.md",
        description="Weekly Digest",
        file_text=body,
    )

    dry = maint.autolink_corpus(ident, dry_run=True)
    assert dry["ok"] is True
    assert dry["dry_run"] is True
    assert dry["files_changed"] == 1
    assert dry["links_added"] == 1

    first = maint.autolink_corpus(ident, dry_run=False)
    assert first["ok"] is True
    assert first["verified"] is True
    assert first["files_changed"] == 1
    assert first["links_added"] == 1
    assert first["commit_sha"]

    updated = (Path(str(ident["repo"])) / "notes" / "digest.md").read_text(encoding="utf-8")
    assert "Mention [[notes/apollo-engine|Apollo Engine]] once in prose and Apollo Engine a second time." in updated
    assert "name = 'Apollo Engine'" in updated
    assert "Inline `Apollo Engine` and <!-- Apollo Engine --> stay untouched." in updated

    second = maint.autolink_corpus(ident, dry_run=False)
    assert second["ok"] is True
    assert second["files_changed"] == 0
    assert second["links_added"] == 0


def test_extended_audit_detects_duplicates_escape_oversized_and_git_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ident = _make_identity(tmp_path, monkeypatch)
    repo = Path(str(ident["repo"]))

    core.mutate_memory(ident, "create", "dup1", file_path="notes/a.md", description="A", file_text="Identical body line.\n")
    core.mutate_memory(ident, "create", "dup2", file_path="notes/b.md", description="B", file_text="Identical body line.\n")
    core.mutate_memory(ident, "create", "esc", file_path="notes/escape.md", description="Esc", file_text="Bad [link](../../../etc/passwd)\n")
    big_text = "x" * 26_000
    (repo / "system" / "big.md").write_text(f"---\ndescription: Big\n---\n{big_text}\n", encoding="utf-8")
    idx_lock = repo / ".git" / "index.lock"
    idx_lock.write_text("locked", encoding="utf-8")

    audit = ops.audit_memfs(ident)
    codes = {iss["code"] for iss in audit["issues"]}
    assert "duplicate_file_hash" in codes
    assert "out_of_root_link" in codes
    assert "oversized_file" in codes
    assert "git_index_locked" in codes

    doc_res = doctor.run_memory_doctor(ident, fix=True)
    assert idx_lock.exists()  # doctor --fix must NEVER auto-unlink .git/index.lock
    check_names = {c["name"] for c in doc_res["checks"]}
    assert "audit:git_index_locked" in check_names
    assert "audit:oversized_file" in check_names


def test_dynamic_env_secret_detector_blocks_encodings(monkeypatch: pytest.MonkeyPatch) -> None:
    secret = "SyntheticSuperSecretValue987654"
    fake_env = {
        "MY_SERVICE_API_TOKEN": secret,
        "SHORT_TOKEN": "short",
        "TOKEN_BUDGET": "999999999999999",
        "API_KEY_PATH": "/tmp/fake/key.pem",
    }
    assert dyn_sec.detect_dynamic_secret(f"leak: {secret}", env=fake_env) == "dynamic_env_secret:raw"
    assert dyn_sec.detect_dynamic_secret(f"rev: {secret[::-1]}", env=fake_env) == "dynamic_env_secret:reversed"
    assert dyn_sec.detect_dynamic_secret(f"hex: {secret.encode().hex()}", env=fake_env) == "dynamic_env_secret:hex"
    b64 = base64.b64encode(secret.encode()).decode("ascii")
    assert dyn_sec.detect_dynamic_secret(f"b64: {b64}", env=fake_env) == "dynamic_env_secret:base64"
    assert dyn_sec.detect_dynamic_secret(f"slice: {secret[4:20]}", env=fake_env) == "dynamic_env_secret:window"
    assert dyn_sec.detect_dynamic_secret("completely benign architecture note", env=fake_env) is None

    monkeypatch.setenv("CUSTOM_INTEGRATION_SECRET", secret)
    with pytest.raises(core.MemoryError, match="dynamic_env_secret"):
        core.check_no_secrets(f"encoded={b64}")


def test_memory_admin_cli_autolink_debloat_audit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    ident = _make_identity(tmp_path, monkeypatch)
    ws = tmp_path / "project-alpha"
    rc = admin.main(["autolink", "--dry-run", "--cwd", str(ws)])
    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True and payload["dry_run"] is True

    rc2 = admin.main(["debloat", "--threshold", "1024", "--cwd", str(ws)])
    assert rc2 == 0
    payload2 = json.loads(capsys.readouterr().out)
    assert payload2["ok"] is True and isinstance(payload2["oversized"], list)

    rc3 = admin.main(["audit", "--cwd", str(ws)])
    assert rc3 == 0
    payload3 = json.loads(capsys.readouterr().out)
    assert payload3["ok"] is True
