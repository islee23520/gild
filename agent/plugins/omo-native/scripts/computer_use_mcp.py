#!/usr/bin/env python3
"""Cross-platform stdio MCP launcher for pinned `cua-driver`, `DeskDive`, or `AGY_DESKTOP_MCP_BIN`."""
from __future__ import annotations

import argparse, json, os, sys  # noqa: E401
from typing import Final, List, Optional

SCRIPT_DIR: Final[str] = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import hook_state, omo_paths  # noqa: E401, E402
from engine_installer import (  # noqa: E402, F401
    CUA_DRIVER_REPO, CUA_DRIVER_TAG, CUA_DRIVER_VERSION,
    DESKDIVE_LICENSE, DESKDIVE_REPO, DESKDIVE_TAG, DESKDIVE_VERSION,
    IS_WIN, VALID_ENGINES, VALID_PREFS,
    DoctorReport, EngineInstallError, InstallResult,
    detect_host, doctor_status, engine_filename, fetch_bytes, find_engine,
    install_engine, installed_engine_version, read_engine_preference,
    resolve_desktop_command, set_engine_preference,
)


def serve_fallback(reason: str) -> None:
    import mcp_stdio_proxy  # noqa: PLC0415

    mcp_stdio_proxy.serve_fallback_stdio(
        "omo-bundle-computer-fallback",
        "computer_status",
        "Reports why the desktop computer-use MCP backend is unavailable and how to install it.",
        reason,
    )


def _fallback_reason() -> str:
    pref, _src, pref_err = read_engine_preference()
    base = (
        "Install a pinned driver via `agy-omo desktop install` (or `--engine deskdive`), "
        "switch via `agy-omo desktop use auto|deskdive|cua-driver|senpi`, "
        "or set `AGY_DESKTOP_MCP_BIN` (with optional `AGY_DESKTOP_MCP_ARGS`). "
        "Run `agy-omo desktop doctor` to inspect readiness and OS permissions."
    )
    if pref_err:
        return f"Desktop computer-use MCP backend preference error: {pref_err}. {base}"
    if pref != "auto":
        return f"Selected desktop computer-use MCP backend '{pref}' is not installed on this machine. {base}"
    return f"Desktop computer-use MCP backend is not installed on this machine. {base}"


def main(argv: Optional[List[str]] = None) -> None:
    hook_state.configure_stdio()
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    if raw_argv[:1] == ["use"]:
        p_use = argparse.ArgumentParser(prog="computer_use_mcp use")
        p_use.add_argument("engine", choices=VALID_PREFS)
        u_args = p_use.parse_args(raw_argv[1:])
        try:
            print(json.dumps({"ok": True, **set_engine_preference(u_args.engine)}, ensure_ascii=False))
            return
        except EngineInstallError as exc:
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
            sys.exit(1)
    parser = argparse.ArgumentParser(description="Desktop computer-use MCP launcher (cua-driver / DeskDive).")
    parser.add_argument("--install", action="store_true", help="Download and SHA-256 verify a pinned desktop engine.")
    parser.add_argument("--engine", choices=VALID_ENGINES, default="cua-driver", help="Desktop engine to install.")
    parser.add_argument("--if-outdated", action="store_true", help="With --install, skip download if pinned version matches.")
    parser.add_argument("--version", default=None, help="Pinned engine version (default: pinned version for --engine).")
    parser.add_argument("--activate", action="store_true", help="With --install, persist engine preference on success.")
    parser.add_argument("--doctor", action="store_true", help="Print JSON desktop MCP readiness report.")
    args, _ = parser.parse_known_args(raw_argv)
    if args.doctor:
        print(json.dumps(doctor_status(), ensure_ascii=False))
        return
    if args.install:
        try:
            res = install_engine(target_version=args.version, if_outdated=args.if_outdated, engine=args.engine)
            if args.activate and res.get("installed"):
                set_engine_preference(args.engine)
                res["activated"] = True
            print(json.dumps(res, ensure_ascii=False))
            if not res.get("installed"):
                sys.exit(1)
            return
        except EngineInstallError as exc:
            print(json.dumps({"installed": False, "error": str(exc)}, ensure_ascii=False))
            sys.exit(1)
    resolved = resolve_desktop_command()
    if not resolved:
        serve_fallback(_fallback_reason())
        return
    cmd, _kind = resolved
    import mcp_stdio_proxy  # noqa: PLC0415

    rc = mcp_stdio_proxy.run_stdio_proxy(
        cmd, env=omo_paths.extended_env(), drop_null_id_errors=True, server_prefix="omo-native_computer",
    )
    sys.exit(rc)


if __name__ == "__main__":
    main()
