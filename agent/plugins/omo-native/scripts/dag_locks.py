#!/usr/bin/env python3
"""File-locking and atomic-write primitives for DAG/Swarm orchestration state."""
from __future__ import annotations

import contextlib, json, os, sys, tempfile, threading, time  # noqa: E401
from typing import Callable, ContextManager, Dict, Iterator, Mapping, Optional, Tuple, TypeVar, Union

JsonVal = Union[None, bool, int, float, str, list, dict]
JsonMap = Dict[str, JsonVal]
_T = TypeVar("_T")

_LOCK_OWNERS: Dict[str, Tuple[int, int, str]] = {}
_PENDING_RELEASES: Dict[str, Tuple[int, int, str]] = {}
_PATH_LOCKS: Dict[str, threading.Lock] = {}
_LOCK_GUARD = threading.Lock()


def atomic_write_text(path: str, text: str, mode: int = 0o600) -> None:
    """Atomically write UTF-8 text via an exclusive unique sibling temp file with Windows lock retry."""
    raw, parent = text.encode("utf-8"), os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, mode=(0o700 if mode == 0o600 else 0o755), exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{os.path.basename(path)}.", suffix=".tmp", dir=parent); replaced = False
    try:
        with os.fdopen(fd, "wb") as fh: fh.write(raw)
        for attempt in range(5):
            try: os.replace(tmp, path); replaced = True; return
            except OSError as exc:
                if os.name == "nt" and isinstance(exc, PermissionError) and attempt < 4: time.sleep(0.02 * (attempt + 1)); continue
                raise
    finally:
        if not replaced and os.path.exists(tmp): os.remove(tmp)


def _atomic_write_0600(path: str, payload: Mapping[str, JsonVal]) -> None:
    atomic_write_text(path, json.dumps(dict(payload), indent=2, ensure_ascii=False) + "\n", mode=0o600)


def _read_lock_owner_checked(lock_path: str) -> Tuple[str, Optional[JsonMap]]:
    try:
        with open(os.path.join(lock_path, "owner.json"), "r", encoding="utf-8") as fh:
            return ("ok", m) if isinstance(m := json.load(fh), dict) else ("error", None)
    except FileNotFoundError: return "absent", None
    except (OSError, ValueError, UnicodeDecodeError): return "error", None


def _read_lock_owner(lock_path: str) -> Optional[JsonMap]: return _read_lock_owner_checked(lock_path)[1]


def _safe_rm(path: str, dfd: Optional[int] = None) -> None:
    try: (os.unlink(path, dir_fd=dfd) if dfd is not None else os.remove(path))
    except OSError: pass


def _rm_lock_dir(path: str) -> None:
    try:
        for name in os.listdir(path):
            if name in ("owner.json", "owner.tmp") or (name.startswith("owner.") and name.endswith(".tmp")): _safe_rm(os.path.join(path, name))
        os.rmdir(path)
    except OSError: pass


def _os_lock_fd(fd: int, unlock: bool = False) -> None:
    if os.name == "nt":
        import msvcrt  # noqa: PLC0415
        os.lseek(fd, 0, os.SEEK_SET); msvcrt.locking(fd, msvcrt.LK_UNLCK if unlock else msvcrt.LK_NBLCK, 1)
    else:
        import fcntl  # noqa: PLC0415
        fcntl.flock(fd, fcntl.LOCK_UN if unlock else (fcntl.LOCK_EX | fcntl.LOCK_NB))


@contextlib.contextmanager
def _ctl_lock(lock_path: str, deadline: float) -> Iterator[bool]:
    key = os.path.abspath(lock_path)
    with _LOCK_GUARD: tlock = _PATH_LOCKS.setdefault(key, threading.Lock())
    if not tlock.acquire(timeout=max(0.01, deadline - time.monotonic())): yield False; return
    fd, locked_os = None, False
    try:
        os.makedirs(os.path.dirname(key), mode=0o700, exist_ok=True); fd = os.open(f"{key}.ctl", os.O_CREAT | os.O_RDWR, 0o600)
        while True:
            try: _os_lock_fd(fd, unlock=False); locked_os = True; break
            except OSError:
                if time.monotonic() >= deadline: yield False; return
                time.sleep(0.005)
        yield True
    except OSError: yield False
    finally:
        if fd is not None:
            if locked_os:
                try: _os_lock_fd(fd, unlock=True)
                except OSError: pass
            try: os.close(fd)
            except OSError: pass
        tlock.release()


_ORIG_CTL_LOCK = _ctl_lock


def _resolve_ctl_lock() -> Callable[[str, float], ContextManager[bool]]:
    orch_mod = sys.modules.get("dag_orchestration")
    fn = getattr(orch_mod, "_ctl_lock", None) if orch_mod is not None else None
    return fn if callable(fn) and fn is not _ORIG_CTL_LOCK else _ctl_lock


def _reclaim_stale_locked(lock_path: str, stale_sec: float = 30.0) -> bool:
    try: st0 = os.stat(lock_path)
    except OSError: return False
    age, (ost, meta) = (time.time() - st0.st_mtime), _read_lock_owner_checked(lock_path)
    if ost == "error": return False
    if ost == "ok":
        pid, tok = (meta.get("pid") if isinstance(meta, dict) else None), (meta.get("token") if isinstance(meta, dict) else None)
        if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0 or pid > 0x7FFFFFFF or not isinstance(tok, str) or not tok.strip() or pid == os.getpid() or age < 1.0 or __import__("proc_liveness").is_pid_alive(pid): return False
    elif age < stale_sec: return False
    _rm_lock_dir(lock_path); return not os.path.exists(lock_path)


def _try_reclaim_stale_lock(lock_path: str, stale_sec: float = 30.0) -> bool:
    with _resolve_ctl_lock()(lock_path, time.monotonic() + 1.0) as ok: return _reclaim_stale_locked(lock_path, stale_sec=stale_sec) if ok else False


def _write_owner_locked(lock_path: str, tok: str, key: str) -> bool:
    tmp_p, dst_p = os.path.join(lock_path, f"owner.{tok}.tmp"), os.path.join(lock_path, "owner.json")
    try:
        raw = json.dumps({"pid": os.getpid(), "tid": threading.get_ident(), "token": tok, "ts": time.time()}).encode("utf-8")
        with os.fdopen(os.open(tmp_p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as fh: fh.write(raw)
        os.replace(tmp_p, dst_p)
        with _LOCK_GUARD: _LOCK_OWNERS[key] = (os.getpid(), threading.get_ident(), tok)
        return True
    except OSError: _rm_lock_dir(lock_path); return False


def _drain_pending_release_locked(lock_path: str, key: str) -> None:
    with _LOCK_GUARD: pend = _PENDING_RELEASES.get(key)
    if not pend: return
    ost, meta = _read_lock_owner_checked(lock_path)
    if ost == "ok" and meta is not None and str(meta.get("token") or "") == pend[2]: _rm_lock_dir(lock_path)
    if not os.path.exists(lock_path) or (ost == "ok" and meta is not None and str(meta.get("token") or "") != pend[2]):
        with _LOCK_GUARD:
            if _PENDING_RELEASES.get(key) == pend: _PENDING_RELEASES.pop(key, None)
            if _LOCK_OWNERS.get(key) == pend: _LOCK_OWNERS.pop(key, None)


def acquire_lock_dir(lock_path: str, timeout: float = 2.0, stale_sec: float = 30.0) -> bool:
    key, deadline, tok = os.path.abspath(lock_path), time.monotonic() + max(0.05, timeout), os.urandom(8).hex()
    try: os.makedirs(os.path.dirname(key), mode=0o700, exist_ok=True)
    except OSError: return False
    while True:
        with _resolve_ctl_lock()(lock_path, deadline) as got_ctl:
            if not got_ctl: return False
            _drain_pending_release_locked(lock_path, key)
            try: os.mkdir(lock_path, 0o700)
            except FileExistsError:
                if _reclaim_stale_locked(lock_path, stale_sec=stale_sec):
                    try: os.mkdir(lock_path, 0o700); return _write_owner_locked(lock_path, tok, key)
                    except OSError: pass
            except OSError: return False
            else: return _write_owner_locked(lock_path, tok, key)
        if time.monotonic() >= deadline: return False
        time.sleep(0.02)


def release_lock_dir(lock_path: str) -> None:
    key, pid, tid = os.path.abspath(lock_path), os.getpid(), threading.get_ident()
    with _LOCK_GUARD:
        if not (owned := _LOCK_OWNERS.get(key)) or owned[0] != pid or owned[1] != tid: return
        _PENDING_RELEASES[key] = owned
    with _resolve_ctl_lock()(lock_path, time.monotonic() + 3.0) as ok:
        if ok: _drain_pending_release_locked(lock_path, key)


_ORIG_ACQUIRE, _ORIG_RELEASE = acquire_lock_dir, release_lock_dir


def run_locked(lock_path: str, fn: Callable[[], _T], busy_error: Callable[[str], BaseException]) -> _T:
    """Execute `fn` while holding `lock_path`, honoring monkeypatches on either `dag_orchestration` or `dag_locks`."""
    orch_mod = sys.modules.get("dag_orchestration")
    acq = getattr(orch_mod, "acquire_lock_dir", None) if orch_mod is not None else None
    rel = getattr(orch_mod, "release_lock_dir", None) if orch_mod is not None else None
    acq_fn = acq if callable(acq) and acq is not _ORIG_ACQUIRE else acquire_lock_dir
    rel_fn = rel if callable(rel) and rel is not _ORIG_RELEASE else release_lock_dir
    if not acq_fn(lock_path): raise busy_error(f"journal lock busy: {lock_path}")
    try: return fn()
    finally: rel_fn(lock_path)
