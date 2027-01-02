#!/usr/bin/env python3
"""Opt-in MIT `codegraph` CLI bridge (`gild codegraph ...`)."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from typing import Any, Dict, Final, Optional, Sequence, Tuple

CODEGRAPH_REPO: Final[str] = "colbymchenry/codegraph"
CODEGRAPH_LICENSE: Final[str] = "MIT"
CODEGRAPH_TOOL: Final[str] = "codegraph_explore"
CODEGRAPH_NPM_PKG: Final[str] = "@colbymchenry/codegraph"
INSTALL_TIMEOUT_SEC: Final[int] = 180
INIT_TIMEOUT_SEC: Final[int] = 120


def _is_executable(path: str) -> bool:
    return os.path.isfile(path) and (os.name == "nt" or os.access(path, os.X_OK))


def find_codegraph_bin() -> Optional[str]:
    """Locate `codegraph` on PATH or under `~/.local/bin`."""
    found = shutil.which("codegraph")
    if found:
        return found
    home = os.path.expanduser("~")
    names = ("codegraph.exe", "codegraph") if os.name == "nt" else ("codegraph",)
    for name in names:
        cand = os.path.join(home, ".local", "bin", name)
        if _is_executable(cand):
            return cand
    return None


def _check_index_dir(cwd_real: str) -> Tuple[str, bool]:
    index_dir = os.path.join(cwd_real, ".codegraph")
    if os.path.islink(index_dir) or not os.path.isdir(index_dir):
        return index_dir, False
    try:
        contained = os.path.commonpath([cwd_real, os.path.realpath(index_dir)]) == cwd_real
    except ValueError:
        contained = False
    return index_dir, contained


def codegraph_status(cwd: Optional[str] = None) -> Dict[str, Any]:
    """Probe `codegraph` installation and symlink-safe `.codegraph` index state."""
    abs_cwd = os.path.abspath(os.path.expanduser(cwd or os.getcwd()))
    if os.path.islink(abs_cwd) or not os.path.isdir(abs_cwd):
        index_dir, indexed = os.path.join(abs_cwd, ".codegraph"), False
    else:
        index_dir, indexed = _check_index_dir(os.path.realpath(abs_cwd))
    binary = find_codegraph_bin()
    return {
        "ok": True, "installed": bool(binary), "binary": binary,
        "indexed": indexed, "indexDir": index_dir, "repo": CODEGRAPH_REPO,
        "license": CODEGRAPH_LICENSE, "singleTool": CODEGRAPH_TOOL,
        "defaultMcpRegistered": False,
    }


def codegraph_install(execute: bool = False) -> Dict[str, Any]:
    """Show opt-in install commands, or execute `npm install -g` when requested."""
    commands = {
        "npm": f"npm i -g {CODEGRAPH_NPM_PKG}",
        "unix": f"curl -fsSL https://raw.githubusercontent.com/{CODEGRAPH_REPO}/main/install.sh | sh",
        "windows": f"irm https://raw.githubusercontent.com/{CODEGRAPH_REPO}/main/install.ps1 | iex",
    }
    if not execute:
        return {
            "ok": True, "executed": False, "repo": CODEGRAPH_REPO,
            "license": CODEGRAPH_LICENSE, "package": CODEGRAPH_NPM_PKG,
            "commands": commands,
            "hint": f"Read-only preview. Pass --execute to run `npm install -g {CODEGRAPH_NPM_PKG}`.",
        }
    npm_bin = shutil.which("npm")
    if not npm_bin:
        return {
            "ok": False, "executed": False, "code": "NPM_NOT_FOUND",
            "error": "`npm` binary not found on PATH.", "commands": commands,
        }
    cmd = [npm_bin if os.name == "nt" else "npm", "install", "-g", CODEGRAPH_NPM_PKG]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=INSTALL_TIMEOUT_SEC)
    except subprocess.TimeoutExpired:
        return {"ok": False, "executed": True, "code": "INSTALL_TIMEOUT", "error": f"npm install timed out after {INSTALL_TIMEOUT_SEC}s."}
    except OSError as exc:
        return {"ok": False, "executed": True, "code": "INSTALL_FAILED", "error": str(exc)}
    return {
        "ok": proc.returncode == 0, "executed": True, "command": cmd,
        "returncode": proc.returncode, "stdout": (proc.stdout or "").strip(),
        "stderr": (proc.stderr or "").strip(), "binary": find_codegraph_bin(),
    }


def codegraph_init(cwd: Optional[str] = None) -> Dict[str, Any]:
    """Run `codegraph init` inside a validated, symlink-safe working directory."""
    abs_cwd = os.path.abspath(os.path.expanduser(cwd or os.getcwd()))
    if os.path.islink(abs_cwd):
        return {"ok": False, "code": "SYMLINK_ESCAPE", "error": f"Refusing symlinked cwd: {abs_cwd}"}
    if not os.path.isdir(abs_cwd):
        return {"ok": False, "code": "INVALID_CWD", "error": f"Directory does not exist: {abs_cwd}"}
    real_cwd = os.path.realpath(abs_cwd)
    index_dir = os.path.join(real_cwd, ".codegraph")
    if os.path.islink(index_dir):
        return {"ok": False, "code": "SYMLINK_ESCAPE", "error": f"Refusing symlinked index dir: {index_dir}"}
    binary = find_codegraph_bin()
    if not binary:
        return {
            "ok": False, "code": "CODEGRAPH_NOT_INSTALLED",
            "error": "`codegraph` binary not found. Run `gild codegraph install` for setup instructions.",
        }
    try:
        proc = subprocess.run([binary, "init"], cwd=real_cwd, capture_output=True, text=True, timeout=INIT_TIMEOUT_SEC)
    except subprocess.TimeoutExpired:
        return {"ok": False, "code": "INIT_TIMEOUT", "error": f"codegraph init timed out after {INIT_TIMEOUT_SEC}s."}
    except OSError as exc:
        return {"ok": False, "code": "INIT_FAILED", "error": str(exc)}
    _, indexed = _check_index_dir(real_cwd)
    return {
        "ok": proc.returncode == 0, "binary": binary, "cwd": real_cwd,
        "indexDir": index_dir, "indexed": indexed, "returncode": proc.returncode,
        "stdout": (proc.stdout or "").strip(), "stderr": (proc.stderr or "").strip(),
    }


def codegraph_mcp_config() -> Dict[str, Any]:
    """Return copy-pasteable opt-in MCP snippet without modifying plugin config."""
    return {
        "ok": True, "repo": CODEGRAPH_REPO, "license": CODEGRAPH_LICENSE,
        "singleTool": CODEGRAPH_TOOL, "defaultMcpRegistered": False,
        "mcpServers": {"codegraph": {"command": "codegraph", "args": ["serve", "--mcp"]}},
    }


def _render_text(cmd: str, res: Dict[str, Any]) -> str:
    if cmd == "mcp-config":
        return json.dumps({"mcpServers": res["mcpServers"]}, indent=2, ensure_ascii=False)
    if cmd == "install" and not res.get("executed") and res.get("ok"):
        cmds = res["commands"]
        return "\n".join([
            f"Opt-in MIT codegraph ({CODEGRAPH_REPO}, {CODEGRAPH_LICENSE}):",
            f"  npm:     {cmds['npm']}",
            f"  Unix:    {cmds['unix']}",
            f"  Windows: {cmds['windows']}",
            str(res.get("hint", "")),
        ])
    return json.dumps(res, indent=2, ensure_ascii=False)


def main(argv: Optional[Sequence[str]] = None) -> int:
    """CLI entrypoint for `gild codegraph`."""
    parser = argparse.ArgumentParser(prog="gild codegraph", description="Opt-in MIT codegraph CLI bridge.")
    sub = parser.add_subparsers(dest="cmd")
    for name in ("status", "init"):
        sp = sub.add_parser(name)
        sp.add_argument("--cwd", default=None)
        sp.add_argument("--json", action="store_true")
    p_install = sub.add_parser("install")
    p_install.add_argument("--execute", action="store_true")
    p_install.add_argument("--json", action="store_true")
    sub.add_parser("mcp-config").add_argument("--json", action="store_true")

    args = parser.parse_args(argv)
    cmd = args.cmd or "status"
    as_json = bool(getattr(args, "json", False))
    if cmd == "status":
        res = codegraph_status(cwd=getattr(args, "cwd", None))
    elif cmd == "install":
        res = codegraph_install(execute=bool(args.execute))
    elif cmd == "init":
        res = codegraph_init(cwd=args.cwd)
    else:
        res = codegraph_mcp_config()

    out = json.dumps(res, indent=2, ensure_ascii=False) if as_json else _render_text(cmd, res)
    sys.stdout.write(out + "\n")
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
