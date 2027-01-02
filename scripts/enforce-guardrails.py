#!/usr/bin/env python3
"""Deterministic monorepo guardrail enforcer (Prompt-Below Enforcement, 100% stdlib MIT)."""
from __future__ import annotations

import argparse
import json
import pathlib
import plistlib
import re
import subprocess
import sys
from typing import Dict, Final, List, Sequence, Tuple

MAX_PURE_LOC: Final[int] = 250
SHARED_PROBES: Final[Tuple[str, ...]] = ("cockpit_telemetry.py", "agy_subagents.py", "agy_probe.py")
MOBILE_SECRET_SUFFIXES: Final[Tuple[str, ...]] = (".keystore", ".jks", ".p8")
MOBILE_SECRET_NAMES: Final[Tuple[str, ...]] = ("key.properties", "local.properties", "signing.local.xcconfig")
MOBILE_ROOTS: Final[Tuple[str, ...]] = ("apps/mobile", "apps/ios", "apps/android")
IOS_PLISTS: Final[Tuple[Tuple[str, str], ...]] = (
    ("apps/mobile/ios", "apps/mobile/ios/Runner/Info.plist"),
    ("apps/ios", "apps/ios/Gild/Info.plist"),
)


def _pure_loc(path: pathlib.Path, comment_prefixes: Tuple[str, ...]) -> int:
    lines = [l.strip() for l in path.read_text(encoding="utf-8", errors="replace").splitlines()]
    return sum(1 for l in lines if l and not l.startswith(comment_prefixes))


def _check_no_github_workflows(root: pathlib.Path) -> List[Dict[str, str]]:
    wf_dir = root / ".github" / "workflows"
    if not wf_dir.is_dir():
        return []
    hits = sorted(p for p in wf_dir.iterdir() if p.is_file() and p.suffix.lower() in {".yml", ".yaml"})
    return [
        {"rule": "no_github_workflows", "path": str(p.relative_to(root)), "detail": "GitHub Actions workflows are forbidden"}
        for p in hits
    ]


def _check_mobile_secrets(root: pathlib.Path) -> List[Dict[str, str]]:
    present_roots = [rel for rel in MOBILE_ROOTS if (root / rel).is_dir()]
    if not present_roots:
        return []
    candidates: List[str] = []
    if (root / ".git").exists():
        proc = subprocess.run(
            ["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", *present_roots],
            capture_output=True, text=True, check=False,
        )
        if proc.returncode != 0:
            return [{
                "rule": "no_mobile_signing_secrets",
                "path": ",".join(present_roots),
                "detail": f"git ls-files failed (exit {proc.returncode}); failing closed",
            }]
        candidates = [rel for rel in proc.stdout.split("\0") if rel.strip()]
    else:
        for rel_root in present_roots:
            for p in sorted((root / rel_root).rglob("*")):
                if p.is_file() and ".git" not in p.parts and "build" not in p.parts:
                    candidates.append(p.relative_to(root).as_posix())
    out: List[Dict[str, str]] = []
    for rel in sorted(candidates):
        name = pathlib.Path(rel).name
        lname = name.lower()
        if (
            lname in MOBILE_SECRET_NAMES
            or lname.endswith(MOBILE_SECRET_SUFFIXES)
            or (name.startswith("ExportOptions") and name.endswith(".plist"))
        ):
            out.append({"rule": "no_mobile_signing_secrets", "path": rel, "detail": "Mobile signing secret/config must not be tracked or unignored"})
    return out


def _check_mobile_encryption_flag(root: pathlib.Path) -> List[Dict[str, str]]:
    out: List[Dict[str, str]] = []
    for app_root, rel in IOS_PLISTS:
        if not (root / app_root).is_dir():
            continue
        plist_path = root / rel
        if not plist_path.is_file():
            out.append({
                "rule": "mobile_encryption_flag_locked",
                "path": rel,
                "detail": f"Required iOS compliance Info.plist is missing under {app_root}",
            })
            continue
        try:
            with plist_path.open("rb") as fh:
                data = plistlib.load(fh)
        except Exception as exc:
            out.append({
                "rule": "mobile_encryption_flag_locked",
                "path": rel,
                "detail": f"Failed to parse Info.plist structurally: {exc}",
            })
            continue
        val = data.get("ITSAppUsesNonExemptEncryption")
        if val is not False:
            out.append({
                "rule": "mobile_encryption_flag_locked",
                "path": rel,
                "detail": f"ITSAppUsesNonExemptEncryption must be explicitly <false/> (got {val!r})",
            })
    return out


def _check_pure_loc(root: pathlib.Path) -> List[Dict[str, str]]:
    out: List[Dict[str, str]] = []
    desktop_dir = root / "apps" / "desktop" / "mods" / "chat-layout"
    if desktop_dir.is_dir():
        for p in sorted(desktop_dir.rglob("*")):
            if p.suffix in {".js", ".mjs", ".py", ".sh"} and p.is_file():
                cnt = _pure_loc(p, ("//", "#", "/*", "*"))
                if cnt > MAX_PURE_LOC:
                    out.append({"rule": "pure_loc_cap_250", "path": p.relative_to(root).as_posix(), "detail": f"{cnt} > {MAX_PURE_LOC} pure LOC"})
    for crate_name in ("gildd", "gild-client-core"):
        crate_src = root / "core" / "crates" / crate_name / "src"
        if crate_src.is_dir():
            for p in sorted(crate_src.rglob("*.rs")):
                if p.is_file():
                    if crate_name == "gildd" and p.name == "artifact_review.rs":
                        continue
                    cnt = _pure_loc(p, ("//", "/*", "*"))
                    if cnt > MAX_PURE_LOC:
                        out.append({"rule": "pure_loc_cap_250", "path": p.relative_to(root).as_posix(), "detail": f"{cnt} > {MAX_PURE_LOC} pure LOC"})
    return out


def _check_probe_byte_parity(root: pathlib.Path) -> List[Dict[str, str]]:
    relay_dir = root / "services" / "relay" / "probes"
    desktop_dir = root / "apps" / "desktop" / "mods" / "chat-layout" / "providers"
    if not (relay_dir.is_dir() and desktop_dir.is_dir()):
        return []
    out: List[Dict[str, str]] = []
    for name in SHARED_PROBES:
        a, b = relay_dir / name, desktop_dir / name
        if a.is_file() and b.is_file() and a.read_bytes() != b.read_bytes():
            out.append({
                "rule": "probe_byte_parity",
                "path": f"services/relay/probes/{name}",
                "detail": f"Relay and Desktop copies of {name} are not byte-identical",
            })
    return out


def _check_zero_relay_deps(root: pathlib.Path) -> List[Dict[str, str]]:
    pkg = root / "services" / "relay" / "package.json"
    if not pkg.is_file():
        return []
    try:
        data = json.loads(pkg.read_text(encoding="utf-8"))
    except ValueError as exc:
        return [{"rule": "zero_relay_external_deps", "path": "services/relay/package.json", "detail": f"Invalid JSON: {exc}"}]
    deps = data.get("dependencies") if isinstance(data, dict) else None
    if isinstance(deps, dict) and len(deps) > 0:
        return [{
            "rule": "zero_relay_external_deps",
            "path": "services/relay/package.json",
            "detail": f"External dependencies forbidden: {sorted(deps.keys())}",
        }]
    return []


def _check_zero_bytecode(root: pathlib.Path) -> List[Dict[str, str]]:
    out: List[Dict[str, str]] = []
    for p in sorted(root.rglob("*")):
        if ".git" in p.parts or "node_modules" in p.parts or "target" in p.parts:
            continue
        if (p.is_dir() and p.name == "__pycache__") or (p.is_file() and p.suffix == ".pyc"):
            out.append({"rule": "zero_bytecode_artifacts", "path": p.relative_to(root).as_posix(), "detail": "Python bytecode artifact found"})
            if len(out) >= 10:
                break
    return out


def enforce_guardrails(root: pathlib.Path) -> Dict[str, object]:
    checks = (
        ("no_github_workflows", _check_no_github_workflows),
        ("no_mobile_signing_secrets", _check_mobile_secrets),
        ("mobile_encryption_flag_locked", _check_mobile_encryption_flag),
        ("pure_loc_cap_250", _check_pure_loc),
        ("probe_byte_parity", _check_probe_byte_parity),
        ("zero_relay_external_deps", _check_zero_relay_deps),
        ("zero_bytecode_artifacts", _check_zero_bytecode),
    )
    violations: List[Dict[str, str]] = []
    for _name, fn in checks:
        violations.extend(fn(root))
    return {
        "ok": len(violations) == 0,
        "checked_rules": [name for name, _ in checks],
        "violation_count": len(violations),
        "violations": violations,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Enforce deterministic Gild monorepo guardrails.")
    parser.add_argument("--root", default=str(pathlib.Path(__file__).resolve().parents[1]))
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    report = enforce_guardrails(pathlib.Path(args.root).resolve())
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    elif report["ok"]:
        print(f"GUARDRAILS_OK ({len(report['checked_rules'])} rules passed, 0 violations)")
    else:
        for v in report["violations"]:
            print(f"[FAIL:{v['rule']}] {v['path']}: {v['detail']}", file=sys.stderr)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
