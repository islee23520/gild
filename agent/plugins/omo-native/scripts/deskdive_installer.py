#!/usr/bin/env python3
"""Pinned Apache-2.0 `lymvista/DeskDive` installer, hardened extractor, and preference store."""
from __future__ import annotations

from contextlib import contextmanager
import hashlib, io, json, os, stat, sys, tarfile, tempfile, time, urllib.parse, urllib.request, zipfile  # noqa: E401
from typing import Callable, Dict, Final, Iterator, Optional, Tuple, TypedDict

DESKDIVE_REPO: Final[str] = "lymvista/DeskDive"
DESKDIVE_VERSION: Final[str] = "0.6.0-rc3"
DESKDIVE_TAG: Final[str] = "v0.6.0-rc3"
DESKDIVE_LICENSE: Final[str] = "Apache-2.0"
VALID_ENGINES: Final[Tuple[str, ...]] = ("cua-driver", "deskdive")
VALID_PREFS: Final[Tuple[str, ...]] = ("auto", "deskdive", "cua-driver", "senpi")
MAX_DOWNLOAD_BYTES: Final[int] = 64 * 1024 * 1024
STALE_TMP_AGE_SECONDS: Final[int] = 3600
_HEX_CHARS: Final[str] = "0123456789abcdefABCDEF"

DESKDIVE_ASSETS: Dict[str, Tuple[str, str]] = {
    "darwin-arm64": ("deskdive-aarch64-apple-darwin.tar.gz", "1c392d1b8275709c01b628bd8508ebf1425cb54eac4dffeae5a3210fb4e788e9"),
    "darwin-x64": ("deskdive-x86_64-apple-darwin.tar.gz", "cfbe675a8c3a2e88472e82fd8d73f4badce6b393d220cf4e991243ac9e4ee3a3"),
    "linux-arm64": ("deskdive-aarch64-unknown-linux-gnu.tar.gz", "95048122dbc87f47ee0480b0f8f9cd77881cb0086e63a565ac89232b2f334874"),
    "linux-x64": ("deskdive-x86_64-unknown-linux-gnu.tar.gz", "f2eea5dc4713736d07335678c579276117e0ccdb5ffc6adc2cce572954a79ab9"),
    "win32-x64": ("deskdive-x86_64-pc-windows-msvc.zip", "e50fbe09ea9aec472c66eec88277a4ab5983495ba91f1b24c40df351746ffa2b"),
}


class EngineInstallError(Exception):
    """Raised when downloading, verifying, extracting, or configuring a desktop engine fails."""


class DeskDiveInstallResult(TypedDict, total=False):
    installed: bool; up_to_date: bool; busy: bool; replaced_while_running: bool; restart_required: bool
    activated: bool; engine: str; path: str; version: Optional[str]; target_version: str
    tag: str; asset: str; sha256: str; license: str; error: str


def deskdive_filename(is_win: Optional[bool] = None) -> str:
    return "deskdive.exe" if ((os.name == "nt") if is_win is None else is_win) else "deskdive"


def release_asset_url(asset_name: str) -> str:
    return f"https://github.com/{DESKDIVE_REPO}/releases/download/{DESKDIVE_TAG}/{asset_name}"


def strip_single_v(raw: str) -> str:
    s = raw.strip()
    return s[1:] if s.startswith("v") else s


def is_valid_sha256(digest: str) -> bool:
    return len(digest) == 64 and all(ch in _HEX_CHARS for ch in digest)


def _is_exec(path: str, is_win: bool) -> bool:
    return os.path.isfile(path) and (is_win or os.access(path, os.X_OK))


def _refuse_symlink(path: str, label: str = "") -> None:
    if os.path.islink(path): raise EngineInstallError(f"Refusing symlink on managed path: {label or path}")


def _assert_https(url: str, ctx: str = "download") -> None:
    if urllib.parse.urlparse(url).scheme.lower() != "https": raise EngineInstallError(f"Non-HTTPS {ctx} URL rejected: {url}")


class _HttpsOnlyRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: urllib.request.Request, fp: object, code: int, msg: str, headers: object, newurl: str) -> Optional[urllib.request.Request]:  # noqa: OBJECT_OK
        _assert_https(newurl, "redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)  # type: ignore[arg-type]


def fetch_bytes_bounded(url: str, max_bytes: int = MAX_DOWNLOAD_BYTES) -> bytes:
    _assert_https(url, "download")
    req = urllib.request.Request(url, headers={"User-Agent": "agy-omo-plugins-desktop/4.0"})
    opener = urllib.request.build_opener(_HttpsOnlyRedirect())
    with opener.open(req, timeout=60) as resp:
        _assert_https(resp.geturl() or url, "redirect")
        cl = resp.headers.get("Content-Length") if getattr(resp, "headers", None) else None
        if isinstance(cl, str) and cl.strip().isdigit() and int(cl.strip()) > max_bytes:
            raise EngineInstallError(f"Download Content-Length exceeds {max_bytes} byte limit")
        buf = bytearray()
        while True:
            chunk = resp.read(65536)
            if not chunk: return bytes(buf)
            buf.extend(chunk)
            if len(buf) > max_bytes: raise EngineInstallError(f"Download exceeds {max_bytes} byte limit")


def _validate_member_path(name: str) -> str:
    if not name or "\x00" in name: raise EngineInstallError(f"Unsafe archive path: {name!r}")
    norm = name.replace("\\", "/"); parts = norm.split("/")
    if norm.startswith("/") or (len(norm) >= 2 and norm[1] == ":") or ":" in parts[0] or ".." in parts:
        raise EngineInstallError(f"Unsafe archive path traversal: {name}")
    return norm


def _read_bounded(stream: io.BufferedIOBase, expected_fname: str, max_bytes: int) -> bytes:
    data = stream.read(max_bytes + 1)
    if len(data) > max_bytes: raise EngineInstallError(f"Extracted binary '{expected_fname}' exceeds {max_bytes} byte limit")
    return data


def extract_deskdive_binary(
    archive_bytes: bytes, asset_name: str, expected_fname: str, max_bytes: int = MAX_DOWNLOAD_BYTES,
) -> bytes:
    if asset_name.endswith(".zip"):
        try:
            with zipfile.ZipFile(io.BytesIO(archive_bytes), "r") as zf:
                hit: Optional[zipfile.ZipInfo] = None
                for info in zf.infolist():
                    raw_name = getattr(info, "orig_filename", info.filename)
                    _validate_member_path(raw_name)
                    norm = _validate_member_path(info.filename)
                    if stat.S_ISLNK(info.external_attr >> 16): raise EngineInstallError(f"Unsafe symlink in zip archive: {info.filename}")
                    if not info.is_dir() and os.path.basename(norm).lower() == expected_fname.lower():
                        if hit is not None: raise EngineInstallError(f"Duplicate target binary '{expected_fname}' in {asset_name}")
                        hit = info
                if hit is None: raise EngineInstallError(f"Archive {asset_name} missing binary '{expected_fname}'")
                if hit.file_size > max_bytes: raise EngineInstallError(f"Extracted binary '{expected_fname}' exceeds {max_bytes} byte limit")
                with zf.open(hit, "r") as fh: return _read_bounded(fh, expected_fname, max_bytes)
        except zipfile.BadZipFile as exc: raise EngineInstallError(f"Invalid zip archive {asset_name}: {exc}") from exc
    try:
        with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:gz") as tf:
            target: Optional[tarfile.TarInfo] = None
            for m in tf.getmembers():
                norm = _validate_member_path(m.name)
                if m.isdir(): continue
                if m.issym() or m.islnk() or not m.isreg(): raise EngineInstallError(f"Unsafe non-regular member in tar archive: {m.name}")
                if os.path.basename(norm) == expected_fname:
                    if target is not None: raise EngineInstallError(f"Duplicate target binary '{expected_fname}' in {asset_name}")
                    target = m
            if target is None: raise EngineInstallError(f"Archive {asset_name} missing binary '{expected_fname}'")
            if target.size > max_bytes: raise EngineInstallError(f"Extracted binary '{expected_fname}' exceeds {max_bytes} byte limit")
            extracted = tf.extractfile(target)
            if extracted is None: raise EngineInstallError(f"Archive {asset_name} missing binary '{expected_fname}'")
            return _read_bounded(extracted, expected_fname, max_bytes)
    except (tarfile.TarError, EOFError, OSError) as exc: raise EngineInstallError(f"Invalid tar.gz archive {asset_name}: {exc}") from exc


def sweep_stale_deskdive(dest_dir: str, now: Optional[float] = None) -> int:
    if not os.path.isdir(dest_dir): return 0
    cur_now, removed = (time.time() if now is None else now), 0
    for entry in os.listdir(dest_dir):
        if not entry.startswith("deskdive"): continue
        full = os.path.join(dest_dir, entry)
        if ".old." in entry or entry.endswith(".tmp"):
            try:
                if entry.endswith(".tmp") and (cur_now - os.lstat(full).st_mtime) < STALE_TMP_AGE_SECONDS: continue
                os.unlink(full); removed += 1
            except OSError as exc: print(f"note: stale deskdive artifact retained ({entry}): {exc}", file=sys.stderr)
    return removed


def _flock(fd: int, unlock: bool = False) -> None:
    if os.name == "nt":
        import msvcrt  # noqa: PLC0415

        os.lseek(fd, 0, os.SEEK_SET); msvcrt.locking(fd, msvcrt.LK_UNLCK if unlock else msvcrt.LK_LOCK, 1)
    else:
        import fcntl  # noqa: PLC0415

        fcntl.flock(fd, fcntl.LOCK_UN if unlock else fcntl.LOCK_EX)


@contextmanager
def _install_lock(lock_path: str) -> Iterator[None]:
    _refuse_symlink(lock_path, ".install.lock")
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        _flock(fd, unlock=False)
        try: yield
        finally: _flock(fd, unlock=True)
    finally: os.close(fd)


def read_release_meta(meta_path: str) -> Optional[Dict[str, str]]:
    if os.path.islink(meta_path) or not os.path.isfile(meta_path): return None
    try:
        with open(meta_path, encoding="utf-8") as fh: data = json.load(fh)
        if not isinstance(data, dict): return None
        return {k: v.strip() for k, v in data.items() if isinstance(k, str) and isinstance(v, str) and v.strip()}
    except (OSError, UnicodeDecodeError, ValueError) as exc:
        print(f"warning: unreadable {meta_path}: {exc}", file=sys.stderr); return None


def managed_deskdive_bin(omo_home: str, host: Optional[str], is_win: bool) -> Optional[str]:
    if not host: return None
    engines_dir = os.path.join(omo_home, "engines"); pkg_dir = os.path.join(engines_dir, "deskdive")
    host_dir = os.path.join(pkg_dir, host); cand = os.path.join(host_dir, deskdive_filename(is_win))
    return None if any(os.path.islink(p) for p in (engines_dir, pkg_dir, host_dir, cand)) else (cand if _is_exec(cand, is_win) else None)


def preference_path(omo_home: str) -> str:
    return os.path.join(omo_home, "engines", "desktop-backend.json")


def read_engine_preference(omo_home: str) -> Tuple[str, str, str]:
    env_raw = os.environ.get("AGY_DESKTOP_ENGINE")
    if env_raw is not None and env_raw.strip() != "":
        norm = env_raw.strip().lower()
        return (norm, "env", "") if norm in VALID_PREFS else ("invalid", "env", f"Invalid AGY_DESKTOP_ENGINE={env_raw!r}; expected one of {', '.join(VALID_PREFS)}")
    engines_dir, pref_file = os.path.join(omo_home, "engines"), preference_path(omo_home)
    if os.path.islink(engines_dir) or os.path.islink(pref_file):
        return "invalid", "file", f"Refusing symlink on managed preference path: {pref_file}"
    if os.path.exists(pref_file):
        if not os.path.isfile(pref_file): return "invalid", "file", f"Preference path is not a regular file: {pref_file}"
        try:
            with open(pref_file, encoding="utf-8") as fh: data = json.load(fh)
        except (OSError, UnicodeDecodeError, ValueError) as exc:
            return "invalid", "file", f"Unreadable desktop-backend.json: {exc}"
        eng = data.get("engine") if isinstance(data, dict) else None
        if not isinstance(eng, str) or eng.strip().lower() not in VALID_PREFS:
            return "invalid", "file", f"Invalid engine in desktop-backend.json: {eng!r}"
        return eng.strip().lower(), "file", ""
    return "auto", "default", ""


def write_engine_preference(engine: str, omo_home: str) -> Dict[str, str]:
    norm = engine.strip().lower()
    if norm not in VALID_PREFS:
        raise EngineInstallError(f"Invalid desktop engine preference {engine!r}; expected one of {', '.join(VALID_PREFS)}")
    engines_dir, pref_file = os.path.join(omo_home, "engines"), preference_path(omo_home)
    _refuse_symlink(engines_dir, "engines"); _refuse_symlink(pref_file, "desktop-backend.json")
    os.makedirs(engines_dir, exist_ok=True)
    import hook_state  # noqa: PLC0415

    hook_state.atomic_write_text(pref_file, json.dumps({"engine": norm}, ensure_ascii=False))
    return {"engine": norm, "path": pref_file}


def _refuse_symlinks(paths: Tuple[Tuple[str, str], ...]) -> None:
    for p, lbl in paths: _refuse_symlink(p, lbl)


def install_deskdive(
    target_version: Optional[str] = None, if_outdated: bool = False, *,
    host: Optional[str], omo_home: str, is_win: bool,
    fetch_fn: Callable[[str], bytes], replace_fn: Callable[[str, str], Tuple[bool, bool, str]],
) -> DeskDiveInstallResult:
    if not host or host not in DESKDIVE_ASSETS: raise EngineInstallError(f"Unsupported DeskDive platform/arch: {host or 'unknown'}")
    ver = strip_single_v(DESKDIVE_VERSION if target_version is None else target_version)
    if ver != DESKDIVE_VERSION:
        raise EngineInstallError(f"Unpinned deskdive version '{ver}'; only pinned {DESKDIVE_LICENSE} {DESKDIVE_VERSION} is allowed.")
    asset_name, expected_sha = DESKDIVE_ASSETS[host]
    if not is_valid_sha256(expected_sha): raise EngineInstallError(f"Invalid pinned SHA-256 digest for {asset_name}")
    engines_dir, pkg_dir = os.path.join(omo_home, "engines"), os.path.join(omo_home, "engines", "deskdive")
    dest_dir, fname = os.path.join(pkg_dir, host), deskdive_filename(is_win)
    dest_bin, meta_path = os.path.join(dest_dir, fname), os.path.join(dest_dir, "release.json")
    dir_checks = ((engines_dir, "engines"), (pkg_dir, "engines/deskdive"), (dest_dir, f"engines/deskdive/{host}"))
    _refuse_symlinks(dir_checks + ((dest_bin, fname), (meta_path, "release.json")))
    if if_outdated and _is_exec(dest_bin, is_win):
        cur_meta = read_release_meta(meta_path)
        if cur_meta and cur_meta.get("version") == ver and (cur_meta.get("sha256") or "").lower() == expected_sha.lower():
            return {"installed": True, "up_to_date": True, "engine": "deskdive", "path": dest_bin, "version": ver, "tag": DESKDIVE_TAG, "sha256": expected_sha.lower(), "license": DESKDIVE_LICENSE}
    url = release_asset_url(asset_name); _assert_https(url, "download")
    archive_bytes = fetch_fn(url)
    if len(archive_bytes) > MAX_DOWNLOAD_BYTES: raise EngineInstallError(f"Download exceeds {MAX_DOWNLOAD_BYTES} byte limit")
    actual_sha = hashlib.sha256(archive_bytes).hexdigest().lower()
    if actual_sha != expected_sha.lower(): raise EngineInstallError(f"SHA-256 mismatch for {asset_name}: expected {expected_sha}, got {actual_sha}")
    binary_bytes = extract_deskdive_binary(archive_bytes, asset_name, fname)
    _refuse_symlinks(dir_checks); os.makedirs(dest_dir, exist_ok=True)
    with _install_lock(os.path.join(dest_dir, ".install.lock")):
        _refuse_symlinks(((dest_bin, fname), (meta_path, "release.json"))); sweep_stale_deskdive(dest_dir)
        fd, tmp_bin = tempfile.mkstemp(prefix=f"{fname}.", suffix=".tmp", dir=dest_dir)
        try:
            with os.fdopen(fd, "wb") as fh: fh.write(binary_bytes)
            if not is_win: os.chmod(tmp_bin, 0o755)
        except OSError:
            if os.path.exists(tmp_bin): os.unlink(tmp_bin)
            raise
        ok, replaced_running, err = replace_fn(tmp_bin, dest_bin)
        if not ok:
            cur_meta = read_release_meta(meta_path)
            return {"installed": False, "busy": True, "engine": "deskdive", "path": dest_bin, "version": cur_meta.get("version") if cur_meta else None, "target_version": ver, "error": err}
        import hook_state  # noqa: PLC0415

        meta: Dict[str, str] = {"engine": "deskdive", "version": ver, "tag": DESKDIVE_TAG, "repo": DESKDIVE_REPO, "asset": asset_name, "sha256": actual_sha, "license": DESKDIVE_LICENSE}
        hook_state.atomic_write_text(meta_path, json.dumps(meta, ensure_ascii=False))
    out: DeskDiveInstallResult = {"installed": True, "engine": "deskdive", "path": dest_bin, "version": ver, "tag": DESKDIVE_TAG, "asset": asset_name, "sha256": actual_sha, "license": DESKDIVE_LICENSE}
    if replaced_running: out["replaced_while_running"] = True; out["restart_required"] = True
    return out
