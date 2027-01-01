#!/usr/bin/env python3
"""Clean-room MIT monitor contract: `changeOnly` fact/revision deduplication and `procedureFiles` SHA-256 snapshotting."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from typing import Dict, Final, List, Optional, Sequence

SCRIPT_DIR: Final[str] = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import hook_state  # noqa: E402

MAX_CONFIRMED_FACTS: Final[int] = 4096
MAX_PROCEDURE_FILES: Final[int] = 8
MAX_INLINE_BYTES: Final[int] = 24 * 1024


def default_state_path(cwd: str) -> str:
    return os.path.join(os.path.abspath(cwd), ".omo", "monitors", "change-state.json")


def _load_state(path: str) -> Dict[str, object]:  # noqa: OBJECT_OK
    if not os.path.isfile(path):
        return {"version": 1, "seq": 0, "monitors": {}}
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            data = json.load(fh)
        if isinstance(data, dict) and isinstance(data.get("monitors"), dict):
            data.setdefault("version", 1)
            data.setdefault("seq", 0)
            return data
    except (OSError, ValueError):
        pass
    return {"version": 1, "seq": 0, "monitors": {}}


def _save_state(path: str, state: Dict[str, object]) -> None:  # noqa: OBJECT_OK
    os.makedirs(os.path.dirname(os.path.abspath(path)), mode=0o700, exist_ok=True)
    hook_state.atomic_write_text(path, json.dumps(state, indent=2, ensure_ascii=False) + "\n")


def _mon_bucket(state: Dict[str, object], monitor_id: str) -> Dict[str, object]:  # noqa: OBJECT_OK
    monitors = state.setdefault("monitors", {})
    if not isinstance(monitors, dict):
        monitors = {}
        state["monitors"] = monitors
    bucket = monitors.get(monitor_id)
    if not isinstance(bucket, dict):
        bucket = {"confirmed": {}, "pending": {}}
        monitors[monitor_id] = bucket
    bucket.setdefault("confirmed", {})
    bucket.setdefault("pending", {})
    return bucket


def _fact_slot(origin: str, fact_key: str) -> str:
    return f"{origin}\x1f{fact_key}"


def reserve_change(
    state_path: str,
    monitor_id: str,
    origin: str,
    fact_key: str,
    revision: str,
    delivery_id: str,
    max_confirmed: int = MAX_CONFIRMED_FACTS,
) -> Dict[str, object]:  # noqa: OBJECT_OK
    """Reserve `(origin, fact_key, revision)` for change-only delivery; suppress duplicates atomically."""
    _ = max_confirmed
    state = _load_state(state_path)
    bucket = _mon_bucket(state, monitor_id)
    confirmed: Dict[str, Dict[str, object]] = bucket["confirmed"]  # type: ignore[assignment]  # noqa: OBJECT_OK
    pending: Dict[str, Dict[str, object]] = bucket["pending"]  # type: ignore[assignment]  # noqa: OBJECT_OK
    slot = _fact_slot(origin, fact_key)

    cur_conf = confirmed.get(slot)
    if isinstance(cur_conf, dict) and str(cur_conf.get("revision") or "") == revision:
        return {"ok": True, "reportable": False, "reason": "duplicate_confirmed", "fact_key": fact_key, "revision": revision}
    for pend in pending.values():
        if isinstance(pend, dict) and pend.get("slot") == slot and str(pend.get("revision") or "") == revision:
            return {"ok": True, "reportable": False, "reason": "duplicate_pending", "fact_key": fact_key, "revision": revision}

    seq = int(str(state.get("seq") or 0)) + 1
    state["seq"] = seq
    pending[delivery_id] = {
        "slot": slot,
        "origin": origin,
        "fact_key": fact_key,
        "revision": revision,
        "admitted_seq": seq,
        "admitted_at": int(time.time()),
    }
    _save_state(state_path, state)
    return {"ok": True, "reportable": True, "reservation_id": delivery_id, "admitted_seq": seq}


def confirm_change(
    state_path: str,
    monitor_id: str,
    delivery_id: str,
    max_confirmed: int = MAX_CONFIRMED_FACTS,
) -> Dict[str, object]:  # noqa: OBJECT_OK
    """Promote a pending reservation to confirmed without allowing a late delivery to clobber a newer admission."""
    state = _load_state(state_path)
    bucket = _mon_bucket(state, monitor_id)
    confirmed: Dict[str, Dict[str, object]] = bucket["confirmed"]  # type: ignore[assignment]  # noqa: OBJECT_OK
    pending: Dict[str, Dict[str, object]] = bucket["pending"]  # type: ignore[assignment]  # noqa: OBJECT_OK
    rec = pending.pop(delivery_id, None)
    if not isinstance(rec, dict):
        return {"ok": False, "confirmed": False, "reason": "reservation_not_found"}
    slot = str(rec.get("slot") or "")
    adm_seq = int(str(rec.get("admitted_seq") or 0))
    prev = confirmed.get(slot)
    if isinstance(prev, dict) and int(str(prev.get("admitted_seq") or 0)) > adm_seq:
        _save_state(state_path, state)
        return {"ok": True, "confirmed": False, "reason": "stale_late_confirmation"}
    confirmed[slot] = {
        "origin": rec.get("origin"),
        "fact_key": rec.get("fact_key"),
        "revision": rec.get("revision"),
        "admitted_seq": adm_seq,
        "confirmed_at": int(time.time()),
    }
    cap = max(1, int(max_confirmed))
    if len(confirmed) > cap:
        ordered = sorted(confirmed.items(), key=lambda kv: int(str(kv[1].get("admitted_seq") or 0)))
        for evict_key, _ in ordered[: len(confirmed) - cap]:
            confirmed.pop(evict_key, None)
    _save_state(state_path, state)
    return {"ok": True, "confirmed": True, "fact_key": rec.get("fact_key"), "revision": rec.get("revision")}


def expire_change(state_path: str, monitor_id: str, delivery_id: str) -> Dict[str, object]:  # noqa: OBJECT_OK
    """Release an expired pending reservation without recording confirmation."""
    state = _load_state(state_path)
    bucket = _mon_bucket(state, monitor_id)
    pending: Dict[str, Dict[str, object]] = bucket["pending"]  # type: ignore[assignment]  # noqa: OBJECT_OK
    removed = pending.pop(delivery_id, None) is not None
    if removed:
        _save_state(state_path, state)
    return {"ok": True, "expired": removed}


def _inside_any_root(target_real: str, roots_real: Sequence[str]) -> bool:
    for r in roots_real:
        if target_real == r or target_real.startswith(r + os.sep):
            return True
    return False


def snapshot_procedure_files(
    workspace_root: str,
    rel_paths: Sequence[str],
    extra_allowed_roots: Sequence[str] = (),
) -> List[Dict[str, object]]:  # noqa: OBJECT_OK
    """Resolve up to 8 procedure files within allowed roots and capture SHA-256 + bounded inline content."""
    ws_real = os.path.realpath(os.path.abspath(workspace_root))
    allowed_roots = [ws_real] + [os.path.realpath(os.path.abspath(p)) for p in extra_allowed_roots if p]
    out: List[Dict[str, object]] = []  # noqa: OBJECT_OK
    for raw_rel in list(rel_paths)[:MAX_PROCEDURE_FILES]:
        rel = str(raw_rel or "").strip()
        if not rel or "\x00" in rel or os.path.isabs(rel):
            out.append({"path": rel, "status": "out_of_scope", "sha256": None, "mtime": None, "bytes": 0})
            continue
        cand = os.path.join(ws_real, rel)
        resolved = os.path.realpath(cand)
        if not _inside_any_root(resolved, allowed_roots):
            out.append({"path": rel, "status": "out_of_scope", "sha256": None, "mtime": None, "bytes": 0})
            continue
        if not os.path.isfile(resolved):
            out.append({"path": rel, "status": "missing", "sha256": None, "mtime": None, "bytes": 0})
            continue
        try:
            st = os.stat(resolved)
            data = open(resolved, "rb").read()
        except OSError:
            out.append({"path": rel, "status": "unreadable", "sha256": None, "mtime": None, "bytes": 0})
            continue
        digest = hashlib.sha256(data).hexdigest()
        entry: Dict[str, object] = {  # noqa: OBJECT_OK
            "path": rel,
            "status": "inlined" if len(data) <= MAX_INLINE_BYTES else "versioned_external",
            "sha256": digest,
            "mtime": int(st.st_mtime),
            "bytes": len(data),
        }
        if len(data) <= MAX_INLINE_BYTES:
            entry["content"] = data.decode("utf-8", errors="replace")
        out.append(entry)
    return out


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(prog="gild monitor", description="Monitor changeOnly and procedureFiles contract CLI.")
    sub = p.add_subparsers(dest="cmd", required=True)
    p_res = sub.add_parser("reserve")
    for fl in ("--monitor-id", "--origin", "--fact-key", "--revision", "--delivery-id"):
        p_res.add_argument(fl, required=True)
    p_res.add_argument("--state-path", default=None)

    for cname in ("confirm", "expire"):
        sp = sub.add_parser(cname)
        sp.add_argument("--monitor-id", required=True)
        sp.add_argument("--delivery-id", required=True)
        sp.add_argument("--state-path", default=None)

    p_snap = sub.add_parser("snapshot-procedures")
    p_snap.add_argument("--workspace", default=os.getcwd())
    p_snap.add_argument("files", nargs="+")

    args = p.parse_args(argv)
    if args.cmd == "snapshot-procedures":
        print(json.dumps({"ok": True, "procedures": snapshot_procedure_files(args.workspace, args.files)}, indent=2, ensure_ascii=False))
        return 0
    spath = args.state_path or default_state_path(os.getcwd())
    if args.cmd == "reserve":
        out = reserve_change(spath, args.monitor_id, args.origin, args.fact_key, args.revision, args.delivery_id)
    elif args.cmd == "confirm":
        out = confirm_change(spath, args.monitor_id, args.delivery_id)
    else:
        out = expire_change(spath, args.monitor_id, args.delivery_id)
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0 if out.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
