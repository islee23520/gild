#!/usr/bin/env python3
"""Component-scoped local release manager for the Gild monorepo (`islee23520/gild`).

Manages independent release tracks inside one monorepo with non-colliding tag prefixes:
- `agent`   -> tag `agent-v<version>`   (`gild-agent-v<version>.tgz` + `SHA256SUMS.txt`)
- `desktop` -> tag `desktop-v<version>` (`gild-desktop-v<version>.tgz` + `SHA256SUMS.txt`)
- `core`    -> tag `v<version>`         (Core `gildd` / Relay umbrella release)
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT / "dist"
REPO_SLUG = os.environ.get("GILD_RELEASE_REPO", "islee23520/gild")
TARGETS = ("agent", "desktop", "core")

DESKTOP_IGNORE = {"__pycache__", ".DS_Store", "gpui-kit.d.ts", "jsconfig.json"}
AGENT_IGNORE = {"__pycache__", ".DS_Store", ".git", ".pytest_cache", ".ruff_cache", "target"}
TARGET_PATHS: Dict[str, Tuple[str, ...]] = {
    "agent": ("agent/",),
    "desktop": ("apps/desktop/",),
    "core": ("core/", "services/relay/", "VERSION"),
}


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8").strip()


def read_versions() -> Dict[str, str]:
    """Read current component versions across the Gild monorepo."""
    core = _read_text(ROOT / "VERSION")
    desktop = _read_text(ROOT / "apps/desktop/VERSION")
    agent_json = json.loads((ROOT / "agent/plugins/omo-native/plugin.json").read_text(encoding="utf-8"))
    agent = str(agent_json.get("version") or "").strip()
    pubspec = (ROOT / "apps/mobile/pubspec.yaml").read_text(encoding="utf-8")
    m = re.search(r"^version:\s*([^\s]+)", pubspec, re.MULTILINE)
    mobile = m.group(1).strip() if m else ""
    return {"core": core, "agent": agent, "desktop": desktop, "mobile": mobile}


def tag_for(target: str, vers: Dict[str, str]) -> str:
    if target == "agent":
        return f"agent-v{vers['agent']}"
    if target == "desktop":
        return f"desktop-v{vers['desktop']}"
    return f"v{vers['core']}"


def title_for(target: str, vers: Dict[str, str]) -> str:
    if target == "agent":
        return f"Gild Agent v{vers['agent']}"
    if target == "desktop":
        return f"Gild Desktop v{vers['desktop']}"
    return f"Gild Core v{vers['core']}"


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


def sync_approval_crypto() -> str:
    """Mirror authoritative canvas-approval-crypto.mjs from Agent into Relay."""
    src = ROOT / "agent/plugins/omo-native/scripts/crypto/canvas-approval-crypto.mjs"
    dst = ROOT / "services/relay/server/canvas-approval-crypto.mjs"
    if not src.is_file(): raise FileNotFoundError(f"Missing canonical approval crypto module: {src.relative_to(ROOT)}")
    dst.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(src, dst)
    return str(dst.relative_to(ROOT))


def sync_canvas_assets() -> Dict[str, object]:  # noqa: OBJECT_OK
    """Sync canonical Canvas Studio files, avatars, and approval crypto into relay/mobile bundles."""
    src_studio, src_avatars = ROOT / "apps/desktop/mods/chat-layout/studio", ROOT / "apps/desktop/mods/chat-layout/avatars"
    relay_studio, relay_avatars, mobile_canvas = ROOT / "services/relay/studio", ROOT / "services/relay/studio/avatars", ROOT / "apps/mobile/assets/canvas"
    canvas_files = [src_studio / "canvas.html", src_studio / "canvas.css", *sorted(src_studio.glob("canvas-*.js"))]
    if missing := [str(p.relative_to(ROOT)) for p in canvas_files if not p.is_file()]:
        raise FileNotFoundError(f"Missing canonical canvas studio asset(s): {', '.join(missing)}")
    if not (avatar_files := sorted(p for p in src_avatars.glob("*.png") if p.is_file())):
        raise FileNotFoundError(f"No avatar PNG assets found in {src_avatars.relative_to(ROOT)}")
    for d in (relay_studio, relay_avatars, mobile_canvas): d.mkdir(parents=True, exist_ok=True)
    wanted_canvas, wanted_avatars = {p.name for p in canvas_files}, {p.name for p in avatar_files}
    for dst_dir in (relay_studio, mobile_canvas):
        for stale in dst_dir.glob("canvas-*.js"):
            if stale.name not in wanted_canvas: stale.unlink()
        for src in canvas_files: shutil.copy2(src, dst_dir / src.name)
    for stale in relay_avatars.glob("*.png"):
        if stale.name not in wanted_avatars: stale.unlink()
    for src in avatar_files: shutil.copy2(src, relay_avatars / src.name)
    return {"ok": True, "relay_studio": sorted(p.name for p in canvas_files), "relay_avatars": sorted(p.name for p in avatar_files), "mobile_canvas": sorted(p.name for p in canvas_files), "approval_crypto": sync_approval_crypto()}


def build_release_assets(target: str, vers: Dict[str, str]) -> List[Path]:
    """Build deterministic component tarballs + per-target SHA256SUMS file in `dist/`."""
    sync_canvas_assets()
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    assets: List[Path] = []

    if target == "desktop":
        desktop_tgz = DIST_DIR / f"gild-desktop-v{vers['desktop']}.tgz"
        with tarfile.open(desktop_tgz, "w:gz") as tf:
            tf.add(ROOT / "apps/desktop/mods/chat-layout", arcname="mods/chat-layout", filter=_tar_filter(DESKTOP_IGNORE))
            tf.add(ROOT / "apps/desktop/layouts/chat.json", arcname="layouts/chat.json", filter=_tar_filter(DESKTOP_IGNORE))
            tf.add(ROOT / "apps/desktop/VERSION", arcname="VERSION", filter=_tar_filter(DESKTOP_IGNORE))
        assets.append(desktop_tgz)
    elif target == "agent":
        agent_tgz = DIST_DIR / f"gild-agent-v{vers['agent']}.tgz"
        with tarfile.open(agent_tgz, "w:gz") as tf:
            for rel in ("install.py", "install.sh", "install.ps1", "LICENSE", "README.md", "plugins", "statusline", "templates", "crates"):
                src = ROOT / "agent" / rel
                if src.exists():
                    tf.add(src, arcname=f"agent/{rel}", filter=_tar_filter(AGENT_IGNORE))
        assets.append(agent_tgz)

    if not assets:
        return []
    sums_path = DIST_DIR / f"SHA256SUMS-{target}.txt"
    sums_path.write_text("\n".join(f"{_sha256_file(p)}  {p.name}" for p in assets) + "\n", encoding="utf-8")
    return [*assets, sums_path]


def _run(cmd: List[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    return subprocess.run(cmd, cwd=str(ROOT), env=env, check=check, text=True)


def _ensure_clean_target(target: str) -> None:
    paths = TARGET_PATHS[target]
    res = subprocess.run(["git", "status", "--porcelain", "--", *paths], cwd=str(ROOT), capture_output=True, text=True, check=True)
    if res.stdout.strip():
        raise SystemExit(f"Refusing to release `{target}` with dirty files under {paths}:\n{res.stdout.strip()[:400]}")


def _verify_target(target: str) -> None:
    if target == "desktop":
        _run(["bash", "scripts/verify-local.sh", "--quick"])
        _run(["herdr-app", "check", str(ROOT / "apps/desktop/mods/chat-layout")])
    elif target == "agent":
        _run(["cargo", "test", "--manifest-path", "agent/crates/gild-agent-core/Cargo.toml"])
        _run([
            sys.executable, "-B", "-m", "pytest", "-q",
            "-o", "cache_dir=/tmp/gild-agent-pytest-cache",
            "agent/tests/test_python38_and_quality_gates.py",
            "agent/tests/test_doc_manifest_parity.py",
            "agent/tests/test_public_repo_privacy_gate.py",
        ])
    else:
        _run(["bash", "scripts/verify-local.sh"])


def _build_release_notes(target: str, vers: Dict[str, str], assets: List[Path]) -> str:
    tag = tag_for(target, vers)
    title = title_for(target, vers)
    lines = [f"## {title} (`{tag}`)", ""]
    if target == "agent":
        lines += [
            "Standalone MIT Antigravity Agent Plugin Suite (`gild` CLI, `omo-native`, `omo-bundle`, `gild-agent-core`, `statusline`, `hc` fleet deploy).",
            "",
            "### Install / Upgrade",
            "```bash",
            "git clone https://github.com/islee23520/gild.git && cd gild",
            "python3 -B agent/install.py --with-hc-templates --with-statusline --install-cli",
            "```",
        ]
    elif target == "desktop":
        lines += [
            "Gild `herdr-app` Desktop Chat Layout Mod (`apps/desktop`).",
            "",
            "### Install / Fleet Deploy",
            "```bash",
            "python3 -B apps/desktop/install.py",
            "python3 -B apps/desktop/deploy_fleet.py",
            "```",
        ]
    else:
        lines += [
            f"Gild Core & Relay release (`gildd` / `services/relay`, alongside Agent `v{vers['agent']}`, Desktop `v{vers['desktop']}`, Mobile `v{vers['mobile']}`).",
        ]
    sums_file = DIST_DIR / f"SHA256SUMS-{target}.txt"
    if assets and sums_file.is_file():
        lines += ["", "### SHA-256 Checksums", "```text", sums_file.read_text(encoding="utf-8").strip(), "```"]
    return "\n".join(lines) + "\n"


def _tag_exists(tag: str) -> bool:
    return subprocess.run(["git", "rev-parse", "-q", "--verify", f"refs/tags/{tag}"], cwd=str(ROOT), capture_output=True).returncode == 0


def publish_target(target: str, vers: Dict[str, str], *, skip_verify: bool = False, deploy_fleet: bool = False, draft: bool = False) -> Tuple[str, List[Path]]:
    _ensure_clean_target(target)
    if not skip_verify:
        _verify_target(target)

    tag = tag_for(target, vers)
    title = title_for(target, vers)
    assets = build_release_assets(target, vers)
    notes_file = DIST_DIR / f"RELEASE_NOTES-{tag}.md"
    notes_file.write_text(_build_release_notes(target, vers, assets), encoding="utf-8")

    if not _tag_exists(tag):
        _run(["git", "tag", "-a", tag, "-m", title])
    _run(["git", "push", "origin", "main", "--tags"])

    view = subprocess.run(["gh", "release", "view", tag, "--repo", REPO_SLUG], cwd=str(ROOT), capture_output=True)
    if view.returncode == 0:
        _run(["gh", "release", "edit", tag, "--repo", REPO_SLUG, "--title", title, "--notes-file", str(notes_file)])
        if assets:
            _run(["gh", "release", "upload", tag, "--repo", REPO_SLUG, "--clobber", *(str(p) for p in assets)])
    else:
        cmd = [
            "gh", "release", "create", tag, "--repo", REPO_SLUG,
            "--title", title, "--notes-file", str(notes_file),
            *(["--draft"] if draft else []),
            *(str(p) for p in assets),
        ]
        _run(cmd)

    if deploy_fleet:
        if target == "agent":
            _run([sys.executable, "-B", "agent/install.py", "--with-hc-templates", "--with-statusline", "--install-cli", "--no-permissions-prompt"])
        elif target == "desktop":
            _run([sys.executable, "-B", "apps/desktop/deploy_fleet.py"])
    return tag, assets


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Component-scoped local release manager for islee23520/gild.")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status", help="Print current component versions and release tags as JSON.")
    sub.add_parser("sync-canvas", help="Sync Canvas Studio and avatar assets to relay and mobile bundles.")

    pk = sub.add_parser("pack", help="Build deterministic component tarballs + SHA256SUMS into dist/.")
    pk.add_argument("--target", choices=(*TARGETS, "all"), default="all")

    pub = sub.add_parser("publish", help="Verify, tag, push, and publish component GitHub Release(s).")
    pub.add_argument("--target", choices=(*TARGETS, "all"), required=True, help="Component track: agent, desktop, core, or all.")
    pub.add_argument("--skip-verify", action="store_true")
    pub.add_argument("--deploy-fleet", action="store_true")
    pub.add_argument("--draft", action="store_true")
    args = p.parse_args(argv)

    if args.cmd == "sync-canvas":
        print(json.dumps(sync_canvas_assets(), indent=2))
        return 0
    vers = read_versions()
    if args.cmd == "status":
        print(json.dumps({"ok": True, "repo": REPO_SLUG, "versions": vers, "tags": {t: tag_for(t, vers) for t in TARGETS}}, indent=2))
        return 0
    chosen = TARGETS if args.target == "all" else (args.target,)
    if args.cmd == "pack":
        out = {t: [str(a) for a in build_release_assets(t, vers)] for t in chosen}
        print(json.dumps({"ok": True, "versions": vers, "assets": out}, indent=2))
        return 0
    published = {}
    for t in chosen:
        tag, assets = publish_target(t, vers, skip_verify=args.skip_verify, deploy_fleet=args.deploy_fleet, draft=args.draft)
        published[t] = {"tag": tag, "assets": [a.name for a in assets]}
    print(json.dumps({"ok": True, "repo": REPO_SLUG, "published": published}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
