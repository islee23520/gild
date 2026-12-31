#!/usr/bin/env python3
"""Unified local release manager for the Gild monorepo (Core, Agent, Desktop, Mobile, Relay).

Zero GitHub Actions CI required: verifies locally, packages deterministic tarballs with
SHA-256 checksums into `dist/` (gitignored), creates annotated git tags, pushes `main`
and tags, publishes GitHub Releases via `gh`, and optionally deploys across `hc` fleet.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tarfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT / "dist"
REPO_SLUG = os.environ.get("GILD_RELEASE_REPO", "islee23520/gild")

DESKTOP_IGNORE = {"__pycache__", ".DS_Store", "gpui-kit.d.ts", "jsconfig.json"}
AGENT_IGNORE = {"__pycache__", ".DS_Store", ".git", ".pytest_cache", ".ruff_cache", "target"}


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8").strip()


def read_versions() -> Dict[str, str]:
    """Read current component versions across the Gild monorepo."""
    monorepo = _read_text(ROOT / "VERSION")
    desktop = _read_text(ROOT / "apps/desktop/VERSION")
    agent_json = json.loads((ROOT / "agent/plugins/omo-native/plugin.json").read_text(encoding="utf-8"))
    agent = str(agent_json.get("version") or "").strip()
    pubspec = (ROOT / "apps/mobile/pubspec.yaml").read_text(encoding="utf-8")
    m = re.search(r"^version:\s*([^\s]+)", pubspec, re.MULTILINE)
    mobile = m.group(1).strip() if m else ""
    return {"monorepo": monorepo, "agent": agent, "desktop": desktop, "mobile": mobile}


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _tar_filter(ignore_names: set[str]):
    def _keep(ti: tarfile.TarInfo) -> Optional[tarfile.TarInfo]:
        parts = Path(ti.name).parts
        if any(p in ignore_names or p.endswith((".pyc", ".pyo")) for p in parts):
            return None
        ti.uid = 0
        ti.gid = 0
        ti.uname = ""
        ti.gname = ""
        return ti
    return _keep


def build_release_assets(vers: Dict[str, str]) -> List[Path]:
    """Build deterministic Desktop & Agent tarballs + SHA256SUMS.txt in `dist/`."""
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    desktop_tgz = DIST_DIR / f"gild-desktop-v{vers['desktop']}.tgz"
    agent_tgz = DIST_DIR / f"gild-agent-v{vers['agent']}.tgz"
    sums_path = DIST_DIR / "SHA256SUMS.txt"

    with tarfile.open(desktop_tgz, "w:gz") as tf:
        tf.add(ROOT / "apps/desktop/mods/chat-layout", arcname="mods/chat-layout", filter=_tar_filter(DESKTOP_IGNORE))
        tf.add(ROOT / "apps/desktop/layouts/chat.json", arcname="layouts/chat.json", filter=_tar_filter(DESKTOP_IGNORE))
        tf.add(ROOT / "apps/desktop/VERSION", arcname="VERSION", filter=_tar_filter(DESKTOP_IGNORE))

    with tarfile.open(agent_tgz, "w:gz") as tf:
        for rel in ("install.py", "install.sh", "install.ps1", "LICENSE", "README.md", "plugins", "statusline", "templates", "crates"):
            src = ROOT / "agent" / rel
            if src.exists():
                tf.add(src, arcname=f"agent/{rel}", filter=_tar_filter(AGENT_IGNORE))

    assets = [desktop_tgz, agent_tgz]
    lines = [f"{_sha256_file(p)}  {p.name}" for p in assets]
    sums_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return [*assets, sums_path]


def _run(cmd: List[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    return subprocess.run(cmd, cwd=str(ROOT), env=env, check=check, text=True)


def _extract_changelog_section(version: str) -> str:
    cl = ROOT / "CHANGELOG.md"
    if not cl.is_file():
        return ""
    txt = cl.read_text(encoding="utf-8")
    pat = re.compile(rf"^##\s+\[?v?{re.escape(version)}\]?[^\n]*\n(.*?)(?=^##\s+|\Z)", re.MULTILINE | re.DOTALL)
    m = pat.search(txt)
    return m.group(1).strip() if m else ""


def _build_release_notes(vers: Dict[str, str], assets: List[Path]) -> str:
    section = _extract_changelog_section(vers["monorepo"])
    header = "\n".join([
        f"## Gild Unified Release `v{vers['monorepo']}`",
        "",
        "| Component | Version |",
        "|---|---|",
        f"| Monorepo / Core (`gildd`) | `v{vers['monorepo']}` |",
        f"| Embedded Agent Suite (`gild` CLI / `agent/`) | `v{vers['agent']}` |",
        f"| Desktop Mod (`apps/desktop`) | `v{vers['desktop']}` |",
        f"| Mobile / iPad (`apps/mobile`) | `v{vers['mobile']}` |",
        "",
    ])
    body = section if section else "Unified Gild monorepo release."
    sums = (DIST_DIR / "SHA256SUMS.txt").read_text(encoding="utf-8").strip() if (DIST_DIR / "SHA256SUMS.txt").is_file() else ""
    footer = f"\n\n### SHA-256 Checksums\n```text\n{sums}\n```\n" if sums else ""
    return f"{header}\n{body}{footer}"


def _ensure_clean_tree() -> None:
    res = subprocess.run(["git", "status", "--porcelain"], cwd=str(ROOT), capture_output=True, text=True, check=True)
    if res.stdout.strip():
        raise SystemExit(f"Refusing to release with dirty working tree:\n{res.stdout.strip()[:400]}")


def _tag_exists(tag: str) -> bool:
    r = subprocess.run(["git", "rev-parse", "-q", "--verify", f"refs/tags/{tag}"], cwd=str(ROOT), capture_output=True)
    return r.returncode == 0


def publish_release(vers: Dict[str, str], *, skip_verify: bool = False, deploy_fleet: bool = False, draft: bool = False) -> Tuple[str, List[Path]]:
    """Verify, tag, push, build release assets, and publish a GitHub Release."""
    _ensure_clean_tree()
    if not skip_verify:
        _run(["bash", "scripts/verify-local.sh", "--all"])
        _run([
            sys.executable, "-B", "-m", "pytest", "-q",
            "-o", "cache_dir=/tmp/gild-agent-pytest-cache",
            "agent/tests/test_python38_and_quality_gates.py",
            "agent/tests/test_doc_manifest_parity.py",
            "agent/tests/test_public_repo_privacy_gate.py",
        ])

    tag = f"v{vers['monorepo']}"
    assets = build_release_assets(vers)
    notes = _build_release_notes(vers, assets)
    notes_file = DIST_DIR / f"RELEASE_NOTES-{tag}.md"
    notes_file.write_text(notes, encoding="utf-8")

    if not _tag_exists(tag):
        _run(["git", "tag", "-a", tag, "-m", f"Gild {tag} (agent v{vers['agent']} / desktop v{vers['desktop']} / mobile v{vers['mobile']})"])
    _run(["git", "push", "origin", "main", "--tags"])

    view = subprocess.run(["gh", "release", "view", tag, "--repo", REPO_SLUG], cwd=str(ROOT), capture_output=True)
    if view.returncode == 0:
        _run(["gh", "release", "edit", tag, "--repo", REPO_SLUG, "--title", f"Gild {tag}", "--notes-file", str(notes_file)])
        _run(["gh", "release", "upload", tag, "--repo", REPO_SLUG, "--clobber", *(str(p) for p in assets)])
    else:
        cmd = [
            "gh", "release", "create", tag, "--repo", REPO_SLUG,
            "--title", f"Gild {tag}", "--notes-file", str(notes_file),
            *(["--draft"] if draft else []),
            *(str(p) for p in assets),
        ]
        _run(cmd)

    if deploy_fleet:
        _run([sys.executable, "-B", "agent/install.py", "--with-hc-templates", "--with-statusline", "--install-cli", "--no-permissions-prompt"])
        _run([sys.executable, "-B", "apps/desktop/deploy_fleet.py"])
    return tag, assets


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Unified local release manager for islee23520/gild.")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status", help="Print current monorepo/agent/desktop/mobile versions as JSON.")
    sub.add_parser("pack", help="Build deterministic release tarballs + SHA256SUMS.txt into dist/.")
    pub = sub.add_parser("publish", help="Verify, tag, push, and publish a GitHub Release on islee23520/gild.")
    pub.add_argument("--skip-verify", action="store_true", help="Skip re-running local verification suite.")
    pub.add_argument("--deploy-fleet", action="store_true", help="Redeploy Agent & Desktop across local + hc fleet after release.")
    pub.add_argument("--draft", action="store_true", help="Create GitHub Release as draft.")
    args = p.parse_args(argv)

    vers = read_versions()
    if args.cmd == "status":
        print(json.dumps({"ok": True, "repo": REPO_SLUG, "versions": vers}, indent=2))
        return 0
    if args.cmd == "pack":
        assets = build_release_assets(vers)
        print(json.dumps({"ok": True, "versions": vers, "assets": [str(a) for a in assets]}, indent=2))
        return 0
    tag, assets = publish_release(vers, skip_verify=args.skip_verify, deploy_fleet=args.deploy_fleet, draft=args.draft)
    print(json.dumps({"ok": True, "repo": REPO_SLUG, "tag": tag, "versions": vers, "assets": [a.name for a in assets]}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
