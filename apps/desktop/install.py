#!/usr/bin/env python3

from __future__ import annotations

import argparse
import datetime
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

BACKUP_TARGETS = (
    ("layouts/chat.json", "file"),
    ("mods/chat-layout", "dir"),
    ("themes/tokyo-night.json", "file"),
    ("themes/gild-obsidian.json", "file"),
    ("themes/gild-paper-light.json", "file"),
    ("themes/gild-optical-dark.json", "file"),
    ("keys.json", "file"),
)
APP_INSTALL_SH = "https://releases.herdr.dev/app/install.sh"
APP_INSTALL_PS1 = "https://releases.herdr.dev/app/install.ps1"


def default_app_home() -> Path:
    env_home = os.environ.get("HERDR_APP_HOME")
    if env_home:
        return Path(env_home).expanduser()
    return Path.home() / ".config" / "herdr-app"


def find_herdr_app() -> str | None:
    found = shutil.which("herdr-app")
    if found:
        return found
    home = Path.home()
    candidates = [
        home / ".local" / "bin" / "herdr-app",
        Path("/Applications/Herdr.app/Contents/MacOS/Herdr"),
    ]
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        candidates.append(Path(local_app_data) / "Programs" / "herdr-app" / "herdr-app.exe")
    for cand in candidates:
        if cand.is_file() and os.access(cand, os.X_OK):
            return str(cand)
    return None


def install_herdr_app() -> str | None:
    if os.name == "nt":
        cmd = ["powershell", "-NoProfile", "-Command", f"irm {APP_INSTALL_PS1} | iex"]
    else:
        cmd = ["sh", "-c", f"curl -fsSL {APP_INSTALL_SH} | sh"]
    proc = subprocess.run(cmd, check=False)
    if proc.returncode != 0:
        raise SystemExit(f"herdr-app installer exited with code {proc.returncode}")
    return find_herdr_app()


def make_backup(app_home: Path, backup_dir: Path) -> dict[str, dict[str, object]]:
    backup_dir.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, dict[str, object]] = {}
    for rel, kind in BACKUP_TARGETS:
        src = app_home / rel
        dst = backup_dir / rel
        exists = src.exists()
        manifest[rel] = {"exists": exists, "kind": kind}
        if exists:
            dst.parent.mkdir(parents=True, exist_ok=True)
            if kind == "dir":
                shutil.copytree(src, dst)
            else:
                shutil.copy2(src, dst)
    with (backup_dir / "manifest.json").open("w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2)
    return manifest


def read_version(repo_dir: Path) -> str:
    v_file = repo_dir / "VERSION"
    if v_file.is_file():
        return v_file.read_text(encoding="utf-8").strip() or "0.0.1"
    return "0.0.1"


def merge_keys(keys_path: Path, patch_path: Path) -> None:
    with patch_path.open("r", encoding="utf-8") as fh:
        patch = json.load(fh)
    if keys_path.exists():
        with keys_path.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
    else:
        data = {}
    if not isinstance(data, dict):
        raise SystemExit(f"Expected JSON object in {keys_path}")
    patch_chat = patch.get("layout:chat")
    if not isinstance(patch_chat, dict):
        return
    existing = data.get("layout:chat")
    if not isinstance(existing, dict):
        data["layout:chat"] = dict(patch_chat)
        changed = True
    else:
        existing_cmds = set(existing.values())
        changed = False
        for k, cmd in patch_chat.items():
            if k not in existing and cmd not in existing_cmds:
                existing[k] = cmd
                changed = True
    if not changed and keys_path.exists():
        return
    with keys_path.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
        fh.write("\n")


def sync_mod_tree_inplace(src_dir: Path, dst_dir: Path) -> int:
    ignore_names = {"__pycache__", ".DS_Store", "gpui-kit.d.ts", "jsconfig.json"}
    ignore_exts = (".pyc", ".pyo")
    dst_dir.mkdir(parents=True, exist_ok=True)
    src_files: list[Path] = []
    expected_rels: set[Path] = set()
    for p in sorted(src_dir.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(src_dir)
        if any(part in ignore_names for part in rel.parts) or p.name.endswith(ignore_exts):
            continue
        expected_rels.add(rel)
        src_files.append(rel)

    def copy_atomic(rel: Path, touch_now: bool = False) -> None:
        s = src_dir / rel
        d = dst_dir / rel
        d.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix=".hcl-tmp-", dir=str(d.parent))
        os.close(fd)
        try:
            shutil.copy2(s, tmp_name)
            if touch_now:
                os.utime(tmp_name, None)
            os.replace(tmp_name, d)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    for rel in src_files:
        if rel != Path("main.js"):
            copy_atomic(rel, touch_now=False)
    for existing in sorted(dst_dir.rglob("*"), reverse=True):
        rel = existing.relative_to(dst_dir)
        if existing.is_file() or existing.is_symlink():
            if rel.name.startswith(".hcl-tmp-"):
                continue
            if rel not in expected_rels:
                try:
                    existing.unlink()
                except OSError:
                    pass
        elif existing.is_dir():
            try:
                existing.rmdir()
            except OSError:
                pass
    if Path("main.js") in expected_rels:
        copy_atomic(Path("main.js"), touch_now=True)
    return len(src_files)


def _preserve_chat_layout_prefs(src_path: Path, dst_path: Path) -> None:
    if not dst_path.is_file():
        shutil.copy2(src_path, dst_path)
        return
    try:
        old = json.loads(dst_path.read_text(encoding="utf-8"))
        new = json.loads(src_path.read_text(encoding="utf-8"))
        if not isinstance(old, dict) or not isinstance(new, dict):
            raise ValueError("non-dict")
        for k in ("theme", "terminal_opacity", "window_blur", "font_size", "ui_font"):
            if k in old:
                if k == "theme" and old[k] in ({"light": "paper", "dark": "tokyo-night"}, "tokyo-night"):
                    continue
                new[k] = old[k]
        blur_on = bool(new.get("window_blur"))
        if blur_on:
            new["background"] = "#00000000"
        else:
            new.pop("background", None)
        old_sizes: dict[str, object] = {}
        def _collect(node: object) -> None:
            if isinstance(node, dict):
                nid = node.get("id")
                if nid in ("sidebar", "artifact-pane") and isinstance(node.get("size"), dict):
                    old_sizes[str(nid)] = node["size"]
                for ch in node.get("children") or []:
                    _collect(ch)
        def _apply(node: object) -> None:
            if isinstance(node, dict):
                nid = node.get("id")
                if isinstance(nid, str) and nid in old_sizes:
                    node["size"] = old_sizes[nid]
                content = node.get("content")
                if isinstance(content, dict) and isinstance(content.get("pane"), dict):
                    content["pane"]["background"] = "#00000000" if blur_on else "background"
                for ch in node.get("children") or []:
                    _apply(ch)
        _collect(old)
        _apply(new)
        dst_path.write_text(json.dumps(new, indent=2) + "\n", encoding="utf-8")
    except (OSError, ValueError):
        shutil.copy2(src_path, dst_path)


def _heal_chat_layout_state(app_home: Path) -> None:
    state_path = app_home / "layouts" / ".state" / "chat.json"
    if not state_path.is_file():
        return
    try:
        st = json.loads(state_path.read_text(encoding="utf-8"))
        nodes = st.get("nodes") if isinstance(st, dict) else None
        top_node = nodes.get("top") if isinstance(nodes, dict) else None
        if isinstance(top_node, dict) and top_node.get("hidden") is True:
            top_node.pop("hidden", None)
            if not top_node:
                nodes.pop("top", None)
            state_path.write_text(json.dumps(st, indent=2) + "\n", encoding="utf-8")
    except (OSError, ValueError):
        pass


def install_files(repo_dir: Path, app_home: Path) -> int:
    chat_layout_dst = app_home / "layouts" / "chat.json"
    had_existing_layout = chat_layout_dst.is_file()
    _preserve_chat_layout_prefs(repo_dir / "layouts" / "chat.json", chat_layout_dst)
    _heal_chat_layout_state(app_home)
    if not had_existing_layout and (app_home / "themes" / "omarchy.json").is_file():
        try:
            ldata = json.loads(chat_layout_dst.read_text(encoding="utf-8"))
            if isinstance(ldata, dict):
                ldata["theme"] = "omarchy"
                chat_layout_dst.write_text(json.dumps(ldata, indent=2) + "\n", encoding="utf-8")
        except (OSError, ValueError):
            pass
    mod_dst = app_home / "mods" / "chat-layout"
    count = sync_mod_tree_inplace(repo_dir / "mods" / "chat-layout", mod_dst)
    themes_src = repo_dir / "themes"
    if themes_src.is_dir():
        for theme_src in sorted(themes_src.glob("*.json")):
            theme_dst = app_home / "themes" / theme_src.name
            if theme_src.name == "tokyo-night.json" and theme_dst.exists():
                try:
                    tdata = json.loads(theme_dst.read_text(encoding="utf-8"))
                    if isinstance(tdata, dict) and tdata.get("selection") == "#292e42":
                        tdata["selection"] = "#3b5998"
                        theme_dst.write_text(json.dumps(tdata, indent=2) + "\n", encoding="utf-8")
                except (OSError, ValueError):
                    pass
                continue
            shutil.copy2(theme_src, theme_dst)
    merge_keys(app_home / "keys.json", repo_dir / "keys.chat.json")
    return count


def build_preview(repo_dir: Path, dest: Path) -> None:
    if sys.platform != "win32":
        raise SystemExit("--windows-preview requires Windows")
    subprocess.run([
        "dotnet", "publish", str(repo_dir / "windows-preview"),
        "--artifacts-path", str(dest / "build"), "-c", "Release",
        "-o", str(dest / "publish"),
    ], check=True, stdout=sys.stderr)
    from preview_assets import install_three
    install_three(dest / 'publish')


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Install herdr-chat-layout safely with backup.")
    parser.add_argument("--skip-check", action="store_true", help="Skip running herdr-app check")
    parser.add_argument("--install-app", action="store_true", help="Install herdr-app first if missing")
    parser.add_argument("--json", action="store_true", help="Print structured JSON summary")
    parser.add_argument("--fleet", action="store_true", help="Also deploy to all connected hc machines via deploy_fleet.py")
    parser.add_argument("--windows-preview", action="store_true", help="Build and install the WebView2 child panel (.NET 8 SDK)")
    args = parser.parse_args(argv)
    if args.fleet:
        repo_dir = Path(__file__).resolve().parent
        cmd = [sys.executable, "-B", str(repo_dir / "deploy_fleet.py")] + (["--json"] if args.json else [])
        return subprocess.run(cmd, check=False).returncode

    herdr_bin = find_herdr_app()
    if not herdr_bin and args.install_app:
        herdr_bin = install_herdr_app()

    repo_dir = Path(__file__).resolve().parent
    preview = None
    if args.windows_preview:
        preview = tempfile.TemporaryDirectory(prefix="herdr-preview-")
        build_preview(repo_dir, Path(preview.name))
    app_home = default_app_home()
    for sub in ("layouts", "mods", "themes", ".backups"):
        (app_home / sub).mkdir(parents=True, exist_ok=True)

    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_dir = app_home / ".backups" / f"herdr-chat-layout-{stamp}"
    make_backup(app_home, backup_dir)

    latest_file = app_home / ".backups" / "herdr-chat-layout-latest"
    latest_file.write_text(f"{backup_dir}\n", encoding="utf-8")

    standalone_rollback = app_home / ".backups" / "herdr-chat-layout-rollback.py"
    rollback_src = repo_dir / "rollback.py"
    shutil.copy2(rollback_src, standalone_rollback)

    file_count = install_files(repo_dir, app_home)
    if preview:
        mod = app_home / "mods" / "chat-layout"
        shutil.copytree(Path(preview.name) / "publish", mod / "preview-bin")
        (mod / "lib" / "preview-config.js").write_text("export const enabled = true;\n", encoding="utf-8")
        preview.cleanup()
    check_status = "skipped"
    check_output = ""

    if not args.skip_check and herdr_bin:
        env = os.environ.copy()
        env["HERDR_APP_HOME"] = str(app_home)
        proc = subprocess.run(
            [herdr_bin, "check", str(app_home / "mods" / "chat-layout")],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        check_output = ((proc.stdout or "") + (proc.stderr or "")).strip()
        if proc.returncode != 0:
            subprocess.run([sys.executable, str(rollback_src), str(backup_dir)], env=env, check=False)
            if args.json:
                print(json.dumps({
                    "ok": False,
                    "app_home": str(app_home),
                    "herdr_app": herdr_bin,
                    "backup_dir": str(backup_dir),
                    "check": "failed",
                    "check_output": check_output,
                    "file_count": file_count,
                }, ensure_ascii=False))
            else:
                print(check_output, file=sys.stderr)
                print("herdr-app check failed; rolled back.", file=sys.stderr)
            return proc.returncode
        check_status = "passed"
        for gen in ("gpui-kit.d.ts", "ui/gpui-kit.d.ts", "jsconfig.json"):
            gp = app_home / "mods" / "chat-layout" / gen
            if gp.exists():
                gp.unlink()
    elif not herdr_bin:
        check_status = "no-binary"

    version = read_version(repo_dir)
    summary = {
        "ok": True,
        "version": version,
        "app_home": str(app_home),
        "herdr_app": herdr_bin,
        "backup_dir": str(backup_dir),
        "rollback_script": str(standalone_rollback),
        "check": check_status,
        "check_output": check_output,
        "file_count": file_count,
        "mods_chat_exists": (app_home / "mods" / "chat").exists(),
    }
    if args.json:
        print(json.dumps(summary, ensure_ascii=False))
    else:
        if check_output:
            print(check_output)
        print(f"Installed herdr-chat-layout v{version} into {app_home} ({file_count} files)")
        print(f"Backup saved to: {backup_dir}")
        print(f"Rollback anytime with: {sys.executable} {standalone_rollback}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
