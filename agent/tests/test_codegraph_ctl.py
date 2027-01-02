from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, List

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
NATIVE_SCRIPTS = REPO_ROOT / "plugins" / "omo-native" / "scripts"
if str(NATIVE_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(NATIVE_SCRIPTS))

import agy_omo_shortcuts  # noqa: E402
import codegraph_ctl  # noqa: E402


def _make_exec(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    path.chmod(0o755)
    return path


def test_constants_and_shortcut_registration(monkeypatch: pytest.MonkeyPatch) -> None:
    assert codegraph_ctl.CODEGRAPH_REPO == "colbymchenry/codegraph"
    assert codegraph_ctl.CODEGRAPH_LICENSE == "MIT"
    assert codegraph_ctl.CODEGRAPH_TOOL == "codegraph_explore"
    assert agy_omo_shortcuts.PY_SCRIPT_MAP["codegraph"] == "codegraph_ctl.py"
    assert "codegraph" in agy_omo_shortcuts.SHORTCUT_NAMES

    captured: List[List[str]] = []

    def fake_call(cmd: List[str], **_kwargs: Any) -> int:
        captured.append(list(cmd))
        return 0

    monkeypatch.setattr(agy_omo_shortcuts.subprocess, "call", fake_call)
    rc = agy_omo_shortcuts.dispatch_shortcut("codegraph", ["status", "--json"], str(NATIVE_SCRIPTS))
    assert rc == 0
    assert captured == [[sys.executable, "-X", "utf8", "-I", str(NATIVE_SCRIPTS / "codegraph_ctl.py"), "status", "--json"]]


def test_status_uninstalled_and_local_bin_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    home_dir = tmp_path / "home"
    home_dir.mkdir()
    work_dir = tmp_path / "repo"
    work_dir.mkdir()

    monkeypatch.setenv("HOME", str(home_dir))
    monkeypatch.setattr(codegraph_ctl.shutil, "which", lambda _name: None)

    rc = codegraph_ctl.main(["status", "--cwd", str(work_dir), "--json"])
    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True
    assert payload["installed"] is False
    assert payload["binary"] is None
    assert payload["indexed"] is False
    assert payload["repo"] == "colbymchenry/codegraph"
    assert payload["license"] == "MIT"
    assert payload["singleTool"] == "codegraph_explore"
    assert payload["defaultMcpRegistered"] is False

    local_bin = _make_exec(home_dir / ".local" / "bin" / "codegraph")
    (work_dir / ".codegraph").mkdir()
    rc2 = codegraph_ctl.main(["status", "--cwd", str(work_dir), "--json"])
    assert rc2 == 0
    payload2 = json.loads(capsys.readouterr().out)
    assert payload2["installed"] is True
    assert payload2["binary"] == str(local_bin)
    assert payload2["indexed"] is True


def test_status_symlink_safety(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HOME", str(tmp_path / "empty_home"))
    monkeypatch.setattr(codegraph_ctl.shutil, "which", lambda _name: "/usr/local/bin/codegraph")

    outside = tmp_path / "outside"
    outside.mkdir()
    work_dir = tmp_path / "repo"
    work_dir.mkdir()
    (work_dir / ".codegraph").symlink_to(outside, target_is_directory=True)

    res = codegraph_ctl.codegraph_status(str(work_dir))
    assert res["ok"] is True
    assert res["installed"] is True
    assert res["indexed"] is False

    sym_cwd = tmp_path / "sym_repo"
    sym_cwd.symlink_to(outside, target_is_directory=True)
    res_sym = codegraph_ctl.codegraph_status(str(sym_cwd))
    assert res_sym["ok"] is True
    assert res_sym["indexed"] is False


def test_install_readonly_default_and_execute_modes(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def fail_if_called(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("subprocess.run must not be called in read-only install mode")

    monkeypatch.setattr(codegraph_ctl.subprocess, "run", fail_if_called)

    assert codegraph_ctl.main(["install", "--json"]) == 0
    preview = json.loads(capsys.readouterr().out)
    assert preview["ok"] is True
    assert preview["executed"] is False
    assert "npm i -g @colbymchenry/codegraph" in preview["commands"]["npm"]
    assert "curl" in preview["commands"]["unix"]
    assert "irm" in preview["commands"]["windows"]

    assert codegraph_ctl.main(["install"]) == 0
    text_out = capsys.readouterr().out
    assert "npm i -g @colbymchenry/codegraph" in text_out
    assert "curl" in text_out
    assert "irm" in text_out

    # --execute fails closed when npm is missing
    monkeypatch.setattr(codegraph_ctl.shutil, "which", lambda _name: None)
    assert codegraph_ctl.main(["install", "--execute", "--json"]) == 1
    no_npm = json.loads(capsys.readouterr().out)
    assert no_npm["ok"] is False
    assert no_npm["code"] == "NPM_NOT_FOUND"

    # --execute runs npm install -g @colbymchenry/codegraph with timeout=180
    seen: List[dict[str, Any]] = []

    def fake_run(cmd: List[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        seen.append({"cmd": list(cmd), "timeout": kwargs.get("timeout")})
        return subprocess.CompletedProcess(cmd, 0, stdout="added 1 package\n", stderr="")

    monkeypatch.setattr(codegraph_ctl.shutil, "which", lambda name: f"/usr/bin/{name}" if name in ("npm", "codegraph") else None)
    monkeypatch.setattr(codegraph_ctl.subprocess, "run", fake_run)

    assert codegraph_ctl.main(["install", "--execute", "--json"]) == 0
    exec_out = json.loads(capsys.readouterr().out)
    assert exec_out["ok"] is True
    assert exec_out["executed"] is True
    assert seen == [{"cmd": ["npm", "install", "-g", "@colbymchenry/codegraph"], "timeout": 180}]


def test_init_validation_fail_closed_and_execution(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path / "empty_home"))
    monkeypatch.setattr(codegraph_ctl.shutil, "which", lambda _name: None)

    # Missing directory
    missing = tmp_path / "does_not_exist"
    assert codegraph_ctl.main(["init", "--cwd", str(missing), "--json"]) == 1
    err_missing = json.loads(capsys.readouterr().out)
    assert err_missing["ok"] is False
    assert err_missing["code"] == "INVALID_CWD"

    # Symlinked cwd escape
    real_dir = tmp_path / "real_dir"
    real_dir.mkdir()
    sym_cwd = tmp_path / "sym_cwd"
    sym_cwd.symlink_to(real_dir, target_is_directory=True)
    assert codegraph_ctl.main(["init", "--cwd", str(sym_cwd), "--json"]) == 1
    err_sym = json.loads(capsys.readouterr().out)
    assert err_sym["ok"] is False
    assert err_sym["code"] == "SYMLINK_ESCAPE"

    # Symlinked .codegraph inside cwd
    work_dir = tmp_path / "project"
    work_dir.mkdir()
    (work_dir / ".codegraph").symlink_to(real_dir, target_is_directory=True)
    assert codegraph_ctl.main(["init", "--cwd", str(work_dir), "--json"]) == 1
    err_idx_sym = json.loads(capsys.readouterr().out)
    assert err_idx_sym["ok"] is False
    assert err_idx_sym["code"] == "SYMLINK_ESCAPE"
    (work_dir / ".codegraph").unlink()

    # Absent binary fails closed with CODEGRAPH_NOT_INSTALLED
    assert codegraph_ctl.main(["init", "--cwd", str(work_dir), "--json"]) == 1
    err_nobin = json.loads(capsys.readouterr().out)
    assert err_nobin["ok"] is False
    assert err_nobin["code"] == "CODEGRAPH_NOT_INSTALLED"

    # Installed binary runs `[binary, "init"]` with timeout=120
    fake_bin = "/usr/local/bin/codegraph"
    monkeypatch.setattr(codegraph_ctl.shutil, "which", lambda name: fake_bin if name == "codegraph" else None)
    calls: List[dict[str, Any]] = []

    def fake_run(cmd: List[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        calls.append({"cmd": list(cmd), "cwd": kwargs.get("cwd"), "timeout": kwargs.get("timeout")})
        (work_dir / ".codegraph").mkdir(exist_ok=True)
        return subprocess.CompletedProcess(cmd, 0, stdout="initialized\n", stderr="")

    monkeypatch.setattr(codegraph_ctl.subprocess, "run", fake_run)
    assert codegraph_ctl.main(["init", "--cwd", str(work_dir), "--json"]) == 0
    ok_init = json.loads(capsys.readouterr().out)
    assert ok_init["ok"] is True
    assert ok_init["indexed"] is True
    assert calls == [{"cmd": [fake_bin, "init"], "cwd": os.path.realpath(str(work_dir)), "timeout": 120}]


def test_mcp_config_readonly_and_isolated_python_exec(capsys: pytest.CaptureFixture[str]) -> None:
    plugin_mcp = REPO_ROOT / "plugins" / "omo-native" / "mcp_config.json"
    before_bytes = plugin_mcp.read_bytes() if plugin_mcp.is_file() else None

    assert codegraph_ctl.main(["mcp-config"]) == 0
    snippet = json.loads(capsys.readouterr().out)
    assert snippet == {
        "mcpServers": {
            "codegraph": {
                "command": "codegraph",
                "args": ["serve", "--mcp"],
            }
        }
    }

    assert codegraph_ctl.main(["mcp-config", "--json"]) == 0
    full = json.loads(capsys.readouterr().out)
    assert full["ok"] is True
    assert full["singleTool"] == "codegraph_explore"
    assert full["defaultMcpRegistered"] is False
    assert full["mcpServers"] == snippet["mcpServers"]

    # Isolated `python3 -B -I` invocation proves zero external pip deps
    proc = subprocess.run(
        [sys.executable, "-B", "-I", str(NATIVE_SCRIPTS / "codegraph_ctl.py"), "mcp-config", "--json"],
        capture_output=True,
        text=True,
        timeout=15,
        check=True,
    )
    iso = json.loads(proc.stdout)
    assert iso["ok"] is True
    assert iso["mcpServers"]["codegraph"]["args"] == ["serve", "--mcp"]

    if before_bytes is not None:
        assert plugin_mcp.read_bytes() == before_bytes
