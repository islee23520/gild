from __future__ import annotations

import hashlib
import io
import json
import os
import stat
import subprocess
import sys
import tarfile
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Dict, Optional, Tuple

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = REPO_ROOT / "plugins" / "omo-native" / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import computer_use_mcp  # noqa: E402
import deskdive_installer  # noqa: E402
import engine_installer  # noqa: E402


def _make_zip(entries: Dict[str, bytes], symlink_entries: Tuple[str, ...] = ()) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            info = zipfile.ZipInfo(name)
            if name in symlink_entries:
                info.external_attr = (stat.S_IFLNK | 0o777) << 16
            else:
                info.external_attr = (stat.S_IFREG | 0o755) << 16
            zf.writestr(info, data)
    return buf.getvalue()


def _make_targz(entries: Dict[str, bytes], extra_members: Tuple[Tuple[str, bytes, str], ...] = ()) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, data in entries.items():
            info = tarfile.TarInfo(name=name)
            info.size = len(data)
            info.mode = 0o755
            tf.addfile(info, io.BytesIO(data))
        for name, mtype, linkname in extra_members:
            info = tarfile.TarInfo(name=name)
            info.type = mtype
            info.linkname = linkname
            tf.addfile(info)
    return buf.getvalue()


def _clean_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, host: str = "darwin-arm64", is_win: bool = False) -> Path:
    omo_home = tmp_path / ".omo"
    monkeypatch.setenv("OMO_HOME", str(omo_home))
    for k in ("AGY_DESKTOP_ENGINE", "AGY_DESKTOP_MCP_BIN", "AGY_DESKTOP_MCP_ARGS", "SENPI_DESKTOP_ENGINE"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(engine_installer, "IS_WIN", is_win)
    monkeypatch.setattr(engine_installer, "detect_host", lambda: host)
    monkeypatch.setattr(engine_installer.shutil, "which", lambda _name, path=None: None)
    return omo_home


def test_c1_pinned_constants_assets_and_clean_room_tokens() -> None:
    assert deskdive_installer.DESKDIVE_REPO == "lymvista/DeskDive"
    assert deskdive_installer.DESKDIVE_VERSION == "0.6.0-rc3"
    assert deskdive_installer.DESKDIVE_TAG == "v0.6.0-rc3"
    assert deskdive_installer.DESKDIVE_LICENSE == "Apache-2.0"
    assert deskdive_installer.VALID_ENGINES == ("cua-driver", "deskdive")
    assert deskdive_installer.VALID_PREFS == ("auto", "deskdive", "cua-driver", "senpi")
    assert deskdive_installer.MAX_DOWNLOAD_BYTES == 64 * 1024 * 1024
    assert "win32-arm64" not in deskdive_installer.DESKDIVE_ASSETS
    expected = {
        "darwin-arm64": ("deskdive-aarch64-apple-darwin.tar.gz", "1c392d1b8275709c01b628bd8508ebf1425cb54eac4dffeae5a3210fb4e788e9"),
        "darwin-x64": ("deskdive-x86_64-apple-darwin.tar.gz", "cfbe675a8c3a2e88472e82fd8d73f4badce6b393d220cf4e991243ac9e4ee3a3"),
        "linux-arm64": ("deskdive-aarch64-unknown-linux-gnu.tar.gz", "95048122dbc87f47ee0480b0f8f9cd77881cb0086e63a565ac89232b2f334874"),
        "linux-x64": ("deskdive-x86_64-unknown-linux-gnu.tar.gz", "f2eea5dc4713736d07335678c579276117e0ccdb5ffc6adc2cce572954a79ab9"),
        "win32-x64": ("deskdive-x86_64-pc-windows-msvc.zip", "e50fbe09ea9aec472c66eec88277a4ab5983495ba91f1b24c40df351746ffa2b"),
    }
    assert deskdive_installer.DESKDIVE_ASSETS == expected
    for rel in ("plugins/omo-native/scripts/deskdive_installer.py", "plugins/omo-native/scripts/computer_use_mcp.py"):
        src = (REPO_ROOT / rel).read_text(encoding="utf-8")
        assert "oh-my-openagent" not in src
        assert "senpi-desktop-engine" not in src


def test_c3_reject_unsupported_host_unpinned_version_bad_sha_and_https(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _clean_env(tmp_path, monkeypatch, host="win32-arm64", is_win=True)
    with pytest.raises(engine_installer.EngineInstallError, match="Unsupported DeskDive"):
        engine_installer.install_engine(engine="deskdive")

    monkeypatch.setattr(engine_installer, "detect_host", lambda: None)
    with pytest.raises(engine_installer.EngineInstallError, match="Unsupported DeskDive"):
        engine_installer.install_engine(engine="deskdive")

    monkeypatch.setattr(engine_installer, "IS_WIN", False)
    monkeypatch.setattr(engine_installer, "detect_host", lambda: "darwin-arm64")
    with pytest.raises(engine_installer.EngineInstallError, match="Unpinned"):
        engine_installer.install_engine(target_version="vv0.6.0-rc3", engine="deskdive")
    with pytest.raises(engine_installer.EngineInstallError, match="Unpinned"):
        engine_installer.install_engine(target_version="0.5.0", engine="deskdive")

    # Non-64-hex SHA rejected before fetch
    monkeypatch.setitem(deskdive_installer.DESKDIVE_ASSETS, "darwin-arm64", ("deskdive.tar.gz", "not-a-valid-sha"))
    with pytest.raises(engine_installer.EngineInstallError, match="Invalid pinned SHA-256"):
        engine_installer.install_engine(engine="deskdive")

    # Non-HTTPS URL and post-redirect non-HTTPS URL rejected
    with pytest.raises(engine_installer.EngineInstallError, match="Non-HTTPS download"):
        deskdive_installer.fetch_bytes_bounded("http://example.com/deskdive.tar.gz")

    class _FakeResp:
        def __init__(self, final_url: str, body: bytes, content_length: Optional[str] = None) -> None:
            self._final_url = final_url
            self._stream = io.BytesIO(body)
            self.headers = {"Content-Length": content_length} if content_length is not None else {}

        def geturl(self) -> str:
            return self._final_url

        def read(self, n: int = -1) -> bytes:
            return self._stream.read(n)

        def __enter__(self) -> "_FakeResp":
            return self

        def __exit__(self, *_a: object) -> None:
            return None

    class _FakeOpener:
        def __init__(self, resp: _FakeResp) -> None:
            self._resp = resp

        def open(self, _req: object, timeout: int = 60) -> _FakeResp:  # noqa: OBJECT_OK
            return self._resp

    monkeypatch.setattr(urllib.request, "build_opener", lambda *_h: _FakeOpener(_FakeResp("http://evil.example/bin", b"abc")))
    with pytest.raises(engine_installer.EngineInstallError, match="Non-HTTPS redirect"):
        deskdive_installer.fetch_bytes_bounded("https://github.com/lymvista/DeskDive/releases/download/v0.6.0-rc3/a.tar.gz")
    # Intermediate HTTPS -> HTTP -> HTTPS redirect hop rejected before following
    redir = deskdive_installer._HttpsOnlyRedirect()
    with pytest.raises(engine_installer.EngineInstallError, match="Non-HTTPS redirect"):
        redir.redirect_request(urllib.request.Request("https://github.com/a"), None, 302, "Found", {}, "http://downgrade.example/b")

    monkeypatch.setattr(urllib.request, "build_opener", lambda *_h: _FakeOpener(_FakeResp("https://cdn.example/bin", b"abc", content_length="1025")))
    with pytest.raises(engine_installer.EngineInstallError, match="Content-Length exceeds"):
        deskdive_installer.fetch_bytes_bounded("https://github.com/x", max_bytes=1024)

    monkeypatch.setattr(urllib.request, "build_opener", lambda *_h: _FakeOpener(_FakeResp("https://cdn.example/bin", b"x" * 200)))
    with pytest.raises(engine_installer.EngineInstallError, match="Download exceeds"):
        deskdive_installer.fetch_bytes_bounded("https://github.com/x", max_bytes=100)


def test_c3_hardened_extractor_rejects_symlinks_dupes_traversal_and_bombs() -> None:
    # ZIP symlink rejected
    z_sym = _make_zip({"deskdive.exe": b"target"}, symlink_entries=("deskdive.exe",))
    with pytest.raises(engine_installer.EngineInstallError, match="symlink"):
        deskdive_installer.extract_deskdive_binary(z_sym, "a.zip", "deskdive.exe")

    # ZIP duplicate binary rejected
    z_dup = _make_zip({"a/deskdive.exe": b"1", "b/deskdive.exe": b"2"})
    with pytest.raises(engine_installer.EngineInstallError, match="Duplicate"):
        deskdive_installer.extract_deskdive_binary(z_dup, "a.zip", "deskdive.exe")

    # ZIP traversal / absolute / drive-relative rejected, plus NUL path validation
    for bad in ("../deskdive.exe", "/abs/deskdive.exe", "C:deskdive.exe"):
        z_bad = _make_zip({bad: b"x"})
        with pytest.raises(engine_installer.EngineInstallError, match="Unsafe archive path"):
            deskdive_installer.extract_deskdive_binary(z_bad, "a.zip", "deskdive.exe")
    with pytest.raises(engine_installer.EngineInstallError, match="Unsafe archive path"):
        deskdive_installer._validate_member_path("dir/desk\x00dive.exe")

    # ZIP bomb / oversize binary rejected
    z_big = _make_zip({"deskdive.exe": b"A" * 2048})
    with pytest.raises(engine_installer.EngineInstallError, match="exceeds"):
        deskdive_installer.extract_deskdive_binary(z_big, "a.zip", "deskdive.exe", max_bytes=512)

    # TAR symlink, hardlink, FIFO rejected
    for mtype in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE):
        t_bad = _make_targz({"deskdive": b"ok"}, extra_members=(("bad_entry", mtype, "deskdive"),))
        with pytest.raises(engine_installer.EngineInstallError, match="Unsafe non-regular"):
            deskdive_installer.extract_deskdive_binary(t_bad, "a.tar.gz", "deskdive")

    # TAR duplicate binary rejected
    t_dup = _make_targz({"a/deskdive": b"1", "b/deskdive": b"2"})
    with pytest.raises(engine_installer.EngineInstallError, match="Duplicate"):
        deskdive_installer.extract_deskdive_binary(t_dup, "a.tar.gz", "deskdive")

    # TAR oversize binary rejected
    t_big = _make_targz({"deskdive": b"B" * 2048})
    with pytest.raises(engine_installer.EngineInstallError, match="exceeds"):
        deskdive_installer.extract_deskdive_binary(t_big, "a.tar.gz", "deskdive", max_bytes=512)


@pytest.mark.skipif(os.name == "nt", reason="POSIX symlink creation requires non-Windows or admin")
def test_c3_refuses_symlinks_on_managed_paths_but_allows_path_symlinks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    omo_home = _clean_env(tmp_path, monkeypatch, host="darwin-arm64", is_win=False)
    archive = _make_targz({"deskdive": b"#!/bin/sh\necho ok\n"})
    sha = hashlib.sha256(archive).hexdigest()
    monkeypatch.setitem(deskdive_installer.DESKDIVE_ASSETS, "darwin-arm64", ("deskdive.tar.gz", sha))
    monkeypatch.setattr(engine_installer, "fetch_bytes", lambda _u: archive)

    # Symlinked desktop-backend.json fails closed
    engines_dir = omo_home / "engines"
    engines_dir.mkdir(parents=True)
    real_pref = tmp_path / "real.json"
    real_pref.write_text(json.dumps({"engine": "deskdive"}), encoding="utf-8")
    (engines_dir / "desktop-backend.json").symlink_to(real_pref)
    pref, src, err = engine_installer.read_engine_preference()
    assert pref == "invalid" and src == "file" and "symlink" in err.lower()
    assert engine_installer.resolve_desktop_command() is None
    doc = engine_installer.doctor_status()
    assert doc["ready"] is False and "preference_error" in doc
    with pytest.raises(engine_installer.EngineInstallError, match="symlink"):
        engine_installer.set_engine_preference("deskdive")
    (engines_dir / "desktop-backend.json").unlink()

    # Symlinked engines/deskdive refused on install and skipped on managed resolution
    real_dir = tmp_path / "external_dd"
    real_dir.mkdir()
    (engines_dir / "deskdive").symlink_to(real_dir)
    with pytest.raises(engine_installer.EngineInstallError, match="symlink"):
        engine_installer.install_engine(engine="deskdive")
    (engines_dir / "deskdive").unlink()

    # Symlinked dest_bin refused on install
    dest_dir = engines_dir / "deskdive" / "darwin-arm64"
    dest_dir.mkdir(parents=True)
    real_bin = tmp_path / "real_bin"
    real_bin.write_text("#!/bin/sh\n", encoding="utf-8")
    real_bin.chmod(0o755)
    (dest_dir / "deskdive").symlink_to(real_bin)
    with pytest.raises(engine_installer.EngineInstallError, match="symlink"):
        engine_installer.install_engine(engine="deskdive")
    assert engine_installer.resolve_desktop_command() is None
    (dest_dir / "deskdive").unlink()

    # Symlinked binary on PATH IS allowed (e.g. Homebrew)
    path_link = tmp_path / "brew-bin" / "deskdive"
    path_link.parent.mkdir()
    path_link.symlink_to(real_bin)
    monkeypatch.setattr(engine_installer.shutil, "which", lambda n, path=None: str(path_link) if n == "deskdive" else None)
    assert engine_installer.resolve_desktop_command() == ([str(path_link), "mcp"], "deskdive-path")


def test_c3_lock_not_held_during_download_sweep_tmp_age_win_retry_and_if_outdated_sha(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    omo_home = _clean_env(tmp_path, monkeypatch, host="win32-x64", is_win=True)
    monkeypatch.setattr(time, "sleep", lambda _s: None)
    bin_v1 = b"DESKDIVE-BIN-V1"
    archive = _make_zip({"deskdive.exe": bin_v1})
    sha = hashlib.sha256(archive).hexdigest()
    monkeypatch.setitem(deskdive_installer.DESKDIVE_ASSETS, "win32-x64", ("deskdive-win.zip", sha))

    dest_dir = omo_home / "engines" / "deskdive" / "win32-x64"
    lock_file = dest_dir / ".install.lock"
    lock_existed_during_fetch = {"seen": False}

    def _fetch_check(_url: str) -> bytes:
        lock_existed_during_fetch["seen"] = lock_file.exists()
        return archive

    monkeypatch.setattr(engine_installer, "fetch_bytes", _fetch_check)
    res = engine_installer.install_engine(target_version="v0.6.0-rc3", engine="deskdive")
    assert res["installed"] is True
    assert res["version"] == "0.6.0-rc3"
    assert res["license"] == "Apache-2.0"
    assert lock_existed_during_fetch["seen"] is False
    assert lock_file.exists()

    # Sweep only deskdive* files, skipping fresh .tmp (< 3600s) and unrelated files
    old_f = dest_dir / "deskdive.exe.old.1.1"
    stale_tmp = dest_dir / "deskdive.exe.stale.tmp"
    fresh_tmp = dest_dir / "deskdive.exe.fresh.tmp"
    other_tmp = dest_dir / "other.tmp"
    for f in (old_f, stale_tmp, fresh_tmp, other_tmp):
        f.write_bytes(b"x")
    now = time.time()
    os.utime(stale_tmp, (now - 7200, now - 7200))
    os.utime(fresh_tmp, (now - 60, now - 60))
    removed = deskdive_installer.sweep_stale_deskdive(str(dest_dir), now=now)
    assert removed == 2
    assert not old_f.exists() and not stale_tmp.exists()
    assert fresh_tmp.exists() and other_tmp.exists()

    # if_outdated checks BOTH version AND sha256
    monkeypatch.setattr(engine_installer, "fetch_bytes", lambda _u: (_ for _ in ()).throw(AssertionError("should skip")))
    up = engine_installer.install_engine(engine="deskdive", if_outdated=True)
    assert up["installed"] is True and up["up_to_date"] is True

    # Corrupt sha256 in release.json -> if_outdated re-downloads!
    (dest_dir / "release.json").write_text(json.dumps({"version": "0.6.0-rc3", "sha256": "0" * 64}), encoding="utf-8")
    fetched = {"n": 0}
    monkeypatch.setattr(engine_installer, "fetch_bytes", lambda _u: (fetched.__setitem__("n", fetched["n"] + 1) or archive))

    # Simulate WinError 32 on first replace -> rename-aside succeeds with time_ns suffix
    class _Win32Err(OSError):
        def __init__(self, code: int) -> None:
            super().__init__(f"WinError {code}")
            self.winerror = code

    real_replace = engine_installer.os.replace
    seen_old_names = []
    first = {"done": False}

    def _flaky(src: str, dst: str) -> None:
        if ".old." in dst:
            seen_old_names.append(dst)
        if dst == str(dest_dir / "deskdive.exe") and src.endswith(".tmp") and not first["done"]:
            first["done"] = True
            raise _Win32Err(32)
        real_replace(src, dst)

    monkeypatch.setattr(engine_installer.os, "replace", _flaky)
    reinstalled = engine_installer.install_engine(engine="deskdive", if_outdated=True)
    assert fetched["n"] == 1
    assert reinstalled["installed"] is True
    assert reinstalled["replaced_while_running"] is True
    assert reinstalled["restart_required"] is True
    assert seen_old_names and len(seen_old_names[0].rsplit(".", 1)[-1]) >= 16  # time_ns() digits


def test_c2_c5_preference_resolution_and_truthful_doctor_status(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    omo_home = _clean_env(tmp_path, monkeypatch, host="darwin-arm64", is_win=False)
    monkeypatch.setattr(engine_installer, "MACOS_APP_PATH", str(tmp_path / "MissingCuaDriver.app"))

    # Seed managed deskdive + managed cua-driver + custom + senpi
    dd_dir = omo_home / "engines" / "deskdive" / "darwin-arm64"
    dd_dir.mkdir(parents=True)
    dd_bin = dd_dir / "deskdive"
    dd_bin.write_text("#!/bin/sh\n", encoding="utf-8")
    dd_bin.chmod(0o755)
    (dd_dir / "release.json").write_text(json.dumps({"version": "0.6.0-rc3"}), encoding="utf-8")

    cua_dir = omo_home / "engines" / "cua-driver" / "darwin-arm64"
    cua_dir.mkdir(parents=True)
    cua_bin = cua_dir / "cua-driver"
    cua_bin.write_text("#!/bin/sh\n", encoding="utf-8")
    cua_bin.chmod(0o755)
    (cua_dir / "release.json").write_text(json.dumps({"version": "0.88.0"}), encoding="utf-8")

    custom_bin = tmp_path / "custom-mcp"
    custom_bin.write_text("#!/bin/sh\n", encoding="utf-8")
    custom_bin.chmod(0o755)

    # auto order: managed cua-driver beats managed deskdive
    assert engine_installer.resolve_desktop_command() == ([str(cua_bin), "mcp"], "cua-driver")
    cua_bin.unlink()
    # auto order: managed deskdive beats PATH cua-driver
    path_cua = tmp_path / "pbin" / "cua-driver"
    path_cua.parent.mkdir()
    path_cua.write_text("#!/bin/sh\n", encoding="utf-8")
    path_cua.chmod(0o755)
    monkeypatch.setattr(engine_installer.shutil, "which", lambda n, path=None: str(path_cua) if n == "cua-driver" else None)
    assert engine_installer.resolve_desktop_command() == ([str(dd_bin), "mcp"], "deskdive")

    # macOS deskdive doctor: ready=True without CuaDriver.app, DeskDive metadata
    doc_dd = engine_installer.doctor_status()
    assert doc_dd["ready"] is True
    assert doc_dd["kind"] == "deskdive"
    assert doc_dd["version"] == "0.6.0-rc3"
    assert doc_dd["pinned_version"] == "0.6.0-rc3"
    assert doc_dd["pinned_tag"] == "v0.6.0-rc3"
    assert doc_dd["repo"] == "lymvista/DeskDive"
    assert doc_dd["license"] == "Apache-2.0"
    assert doc_dd["active_preference"] == "auto"
    assert doc_dd["preference_source"] == "default"
    assert "deskdive" in doc_dd["available_engines"] and "cua-driver" in doc_dd["available_engines"]

    # Explicit preference via file, overridden by AGY_DESKTOP_ENGINE, fail-closed when missing
    engine_installer.set_engine_preference("deskdive")
    assert engine_installer.read_engine_preference() == ("deskdive", "file", "")
    monkeypatch.setenv("AGY_DESKTOP_MCP_BIN", str(custom_bin))
    # Explicit deskdive NEVER falls back to AGY_DESKTOP_MCP_BIN
    assert engine_installer.resolve_desktop_command() == ([str(dd_bin), "mcp"], "deskdive")

    # Explicit deskdive missing -> returns None (no fallback to custom or PATH cua-driver), doctor reports DeskDive pin
    dd_bin.unlink()
    assert engine_installer.resolve_desktop_command() is None
    doc_dd_miss = engine_installer.doctor_status()
    assert doc_dd_miss["ready"] is False
    assert doc_dd_miss["pinned_tag"] == "v0.6.0-rc3"
    assert doc_dd_miss["repo"] == "lymvista/DeskDive"
    assert doc_dd_miss["license"] == "Apache-2.0"

    # deskdive-path never leaks managed deskdive release.json
    path_dd = tmp_path / "pbin" / "deskdive"
    path_dd.write_text("#!/bin/sh\n", encoding="utf-8")
    path_dd.chmod(0o755)
    monkeypatch.setattr(engine_installer.shutil, "which", lambda n, path=None: str(path_dd) if n == "deskdive" else None)
    doc_dd_path = engine_installer.doctor_status()
    assert doc_dd_path["kind"] == "deskdive-path"
    assert doc_dd_path["ready"] is True
    assert doc_dd_path["version"] is None

    # Invalid AGY_DESKTOP_ENGINE fails closed
    monkeypatch.setenv("AGY_DESKTOP_ENGINE", "bogus-engine")
    assert engine_installer.read_engine_preference()[0] == "invalid"
    assert engine_installer.resolve_desktop_command() is None
    doc_inv = engine_installer.doctor_status()
    assert doc_inv["ready"] is False and "preference_error" in doc_inv

    # Corrupt desktop-backend.json fails closed
    monkeypatch.delenv("AGY_DESKTOP_ENGINE", raising=False)
    (omo_home / "engines" / "desktop-backend.json").write_text("{bad json", encoding="utf-8")
    assert engine_installer.read_engine_preference()[0] == "invalid"
    assert engine_installer.resolve_desktop_command() is None


def test_c6_cli_activate_use_error_handling_and_mcp_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _clean_env(tmp_path, monkeypatch, host="linux-x64", is_win=False)
    archive = _make_targz({"deskdive": b"#!/bin/sh\necho dd\n"})
    sha = hashlib.sha256(archive).hexdigest()
    monkeypatch.setitem(deskdive_installer.DESKDIVE_ASSETS, "linux-x64", ("deskdive-linux.tar.gz", sha))
    monkeypatch.setattr(engine_installer, "fetch_bytes", lambda _u: archive)

    # Failed install (busy=True) suppresses maybe_prompt_after_install, does NOT persist --activate, exits 1
    prompted = {"n": 0}
    import macos_permissions  # noqa: PLC0415

    monkeypatch.setattr(macos_permissions, "maybe_prompt_after_install", lambda no_prompt=False: prompted.__setitem__("n", prompted["n"] + 1))
    monkeypatch.setattr(engine_installer, "_replace_with_rename_aside", lambda _t, _d: (False, False, "busy lock"))
    rc_busy = engine_installer.main(["install", "--engine", "deskdive", "--activate"])
    assert rc_busy == 1
    out_busy = json.loads(capsys.readouterr().out)
    assert out_busy["installed"] is False and out_busy["busy"] is True
    assert prompted["n"] == 0
    assert engine_installer.read_engine_preference() == ("auto", "default", "")

    # Successful install with --activate persists preference and exits 0
    monkeypatch.undo()
    _clean_env(tmp_path, monkeypatch, host="linux-x64", is_win=False)
    monkeypatch.setitem(deskdive_installer.DESKDIVE_ASSETS, "linux-x64", ("deskdive-linux.tar.gz", sha))
    monkeypatch.setattr(engine_installer, "fetch_bytes", lambda _u: archive)
    monkeypatch.setattr(macos_permissions, "maybe_prompt_after_install", lambda no_prompt=False: prompted.__setitem__("n", prompted["n"] + 1))
    rc_ok = engine_installer.main(["install", "--engine", "deskdive", "--activate", "--no-permissions-prompt"])
    assert rc_ok == 0
    out_ok = json.loads(capsys.readouterr().out)
    assert out_ok["installed"] is True and out_ok["activated"] is True and out_ok["version"] == "0.6.0-rc3"
    assert engine_installer.read_engine_preference() == ("deskdive", "file", "")
    assert prompted["n"] == 1

    # `use` subcommand switches preference
    assert engine_installer.main(["use", "auto"]) == 0
    assert json.loads(capsys.readouterr().out)["engine"] == "auto"
    assert engine_installer.read_engine_preference() == ("auto", "file", "")

    # computer_use_mcp catches EngineInstallError as JSON + exit 1
    with pytest.raises(SystemExit) as exc_info:
        computer_use_mcp.main(["--install", "--engine", "deskdive", "--version", "9.9.9"])
    assert exc_info.value.code == 1
    mcp_err = json.loads(capsys.readouterr().out)
    assert mcp_err["installed"] is False and "Unpinned" in mcp_err["error"]

    # Hermetic stdio fallback with invalid AGY_DESKTOP_ENGINE preserves required substrings
    env = {
        "HOME": str(tmp_path), "USERPROFILE": str(tmp_path), "OMO_HOME": str(tmp_path / ".omo"),
        "PATH": os.path.dirname(sys.executable), "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
        "AGY_DESKTOP_ENGINE": "invalid-choice",
    }
    reqs = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "computer_status", "arguments": {}}},
    ]
    proc = subprocess.run(
        [sys.executable, "-X", "utf8", "-I", str(SCRIPTS_DIR / "computer_use_mcp.py")],
        input="\n".join(json.dumps(r) for r in reqs) + "\n",
        env=env, capture_output=True, text=True, timeout=15,
    )
    assert proc.returncode == 0, proc.stderr
    resps = [json.loads(ln) for ln in proc.stdout.splitlines() if ln.strip()]
    status_text = resps[1]["result"]["content"][0]["text"]
    assert "agy-omo desktop install" in status_text
    assert "AGY_DESKTOP_MCP_BIN" in status_text
    assert "oh-my-openagent" not in status_text
    assert "Invalid AGY_DESKTOP_ENGINE" in status_text


def test_round1_security_regressions_zip_nul_5000_digit_json_and_custom_sibling_leak(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    omo_home = _clean_env(tmp_path, monkeypatch, host="darwin-arm64", is_win=False)

    # 1. ZIP orig_filename NUL bypass rejected even when ZipInfo.filename is truncated
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("deskdive.exeXtail", b"ELF")
    raw_nul_zip = buf.getvalue().replace(b"deskdive.exeXtail", b"deskdive.exe\x00tail")
    with pytest.raises(engine_installer.EngineInstallError, match="Unsafe archive path"):
        deskdive_installer.extract_deskdive_binary(raw_nul_zip, "bad.zip", "deskdive.exe")

    # 2. 5,000-digit integer JSON in desktop-backend.json fails closed cleanly (no uncaught ValueError)
    pref_p = omo_home / "engines" / "desktop-backend.json"
    pref_p.parent.mkdir(parents=True, exist_ok=True)
    pref_p.write_text('{"engine": ' + ("9" * 5000) + "}", encoding="utf-8")
    assert engine_installer.resolve_desktop_command() is None
    st_bad = engine_installer.doctor_status()
    assert st_bad["ready"] is False and st_bad["active_preference"] == "invalid" and st_bad.get("preference_error")
    pref_p.unlink()

    # 3. Custom binary does NOT inherit sibling DeskDive/cua-driver release.json version (including prefix collisions)
    custom_dir = tmp_path / "custom_bin"
    custom_dir.mkdir()
    (custom_dir / "release.json").write_text(json.dumps({"version": "0.6.0-rc3", "repo": "lymvista/DeskDive"}), encoding="utf-8")
    for name in ("my-custom-mcp", "deskdive-helper"):
        b = custom_dir / name
        b.write_text("#!/bin/sh\n", encoding="utf-8")
        b.chmod(0o755)
        monkeypatch.setenv("AGY_DESKTOP_MCP_BIN", str(b))
        st_custom = engine_installer.doctor_status()
        assert st_custom["kind"] == "custom" and st_custom["version"] is None
    exact_dd = custom_dir / "deskdive"
    exact_dd.write_text("#!/bin/sh\n", encoding="utf-8")
    exact_dd.chmod(0o755)
    monkeypatch.setenv("AGY_DESKTOP_MCP_BIN", str(exact_dd))
    st_exact_dd = engine_installer.doctor_status()
    assert st_exact_dd["kind"] == "custom" and st_exact_dd["version"] == "0.6.0-rc3"

    cua_custom_dir = tmp_path / "cua_custom_bin"
    cua_custom_dir.mkdir()
    (cua_custom_dir / "release.json").write_text(json.dumps({"version": "0.88.0", "repo": "trycua/cua"}), encoding="utf-8")
    cua_wrapper = cua_custom_dir / "cua-driver-wrapper"
    cua_wrapper.write_text("#!/bin/sh\n", encoding="utf-8")
    cua_wrapper.chmod(0o755)
    monkeypatch.setenv("AGY_DESKTOP_MCP_BIN", str(cua_wrapper))
    st_cua_wrap = engine_installer.doctor_status()
    assert st_cua_wrap["kind"] == "custom" and st_cua_wrap["version"] is None
    exact_cua = cua_custom_dir / "cua-driver"
    exact_cua.write_text("#!/bin/sh\n", encoding="utf-8")
    exact_cua.chmod(0o755)
    monkeypatch.setenv("AGY_DESKTOP_MCP_BIN", str(exact_cua))
    st_exact_cua = engine_installer.doctor_status()
    assert st_exact_cua["kind"] == "custom" and st_exact_cua["version"] == "0.88.0"
