#!/usr/bin/env python3
"""Cron and git-hook schedule registry, evaluator, and Tier-1 spec builder for Gild Canvas."""
from __future__ import annotations

import datetime, json, os, re, shlex, subprocess, sys, time  # noqa: E401
from pathlib import Path
from typing import Callable, Dict, Final, FrozenSet, List, Mapping, Optional, Sequence, Set, Tuple, Type

_SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPTS_DIR not in sys.path: sys.path.insert(0, _SCRIPTS_DIR)

import canvas_eval, dag_launch, dag_locks  # noqa: E401, E402
from canvas_schema import VALID_ID_RE, CanvasValidationError, JsonMap, JsonVal  # noqa: E402
from dag_orchestration import utc_now  # noqa: E402
from dag_store import DagCache, DagStoreError, _safe_name  # noqa: E402

VALID_HOOKS: Final[Tuple[str, ...]] = ("post-commit", "pre-push")
VALID_POLICIES: Final[Tuple[str, ...]] = ("skip", "catch_up_once")
MAX_CATCHUP_MINUTES: Final[int] = 1440
_COORDINATOR_CLEANUP_MARGIN_SEC: Final[int] = 55
_DEFERRED_TTL_MINUTES: Final[int] = 60
_FIELD_BOUNDS: Final[Tuple[Tuple[int, int], ...]] = ((0, 59), (0, 23), (1, 31), (1, 12), (0, 7))
_OFFSET_RE, _INT_RE = re.compile(r"^([+-])(\d{2}):(\d{2})$"), re.compile(r"^[0-9]+$")
_UTC_NAMES: Final[FrozenSet[str]] = frozenset({"UTC", "Etc/UTC", "GMT"})
_ZONEINFO_CLS = None
_ZONEINFO_ERR: Tuple[Type[BaseException], ...] = (KeyError, ValueError)
try:
    from zoneinfo import ZoneInfo as _ZI, ZoneInfoNotFoundError as _ZIErr  # type: ignore[import-not-found]
    _ZONEINFO_CLS, _ZONEINFO_ERR = _ZI, (_ZIErr, KeyError, ValueError)
except ImportError:
    pass

ParsedCron = Tuple[FrozenSet[int], FrozenSet[int], FrozenSet[int], FrozenSet[int], FrozenSet[int], bool, bool]


class ScheduleError(ValueError):
    """Structured fail-closed error raised by canvas schedule operations."""

    def __init__(self, message: str, code: str = "INVALID_CRON") -> None:
        super().__init__(message); self.code = code


def _validate_id(value: Optional[str], label: str) -> str:
    if not isinstance(value, str) or not VALID_ID_RE.match(value): raise ScheduleError(f"invalid {label}: {value!r}", code="INVALID_ID")
    return value


def _validate_hook(hook: str) -> str:
    name = str(hook or "").strip()
    if name not in VALID_HOOKS: raise ScheduleError(f"unsupported hook: {hook!r}", code="INVALID_HOOK")
    return name


def resolve_tz(tz_name: str) -> datetime.tzinfo:
    """Resolve UTC, fixed [+-]HH:MM offset, or IANA zone via zoneinfo (Py3.8 fallback, fail-closed)."""
    if not isinstance(tz_name, str) or not tz_name.strip(): raise ScheduleError(f"timezone unavailable: {tz_name!r}", code="TZ_UNAVAILABLE")
    name = tz_name.strip()
    if name.startswith("/") or ".." in name or any(ord(c) < 32 or ord(c) == 127 for c in name): raise ScheduleError(f"timezone unavailable: {name!r}", code="TZ_UNAVAILABLE")
    if name in _UTC_NAMES: return datetime.timezone.utc
    if match := _OFFSET_RE.match(name):
        sign, hh, mm = match.group(1), int(match.group(2)), int(match.group(3))
        if hh <= 23 and mm <= 59: return datetime.timezone(datetime.timedelta(minutes=(hh * 60 + mm) * (-1 if sign == "-" else 1)))
        raise ScheduleError(f"timezone offset out of range: {name!r}", code="TZ_UNAVAILABLE")
    if _ZONEINFO_CLS is not None:
        try: return _ZONEINFO_CLS(name)
        except _ZONEINFO_ERR as exc: raise ScheduleError(f"timezone unavailable: {name!r}", code="TZ_UNAVAILABLE") from exc
    raise ScheduleError(f"timezone unavailable on this Python build: {name!r}", code="TZ_UNAVAILABLE")


def _parse_int_bound(raw: str, lo: int, hi: int, label: str) -> int:
    if not _INT_RE.match(raw): raise ScheduleError(f"invalid cron token {raw!r} in {label}", code="INVALID_CRON")
    val = int(raw)
    if not (lo <= val <= hi): raise ScheduleError(f"cron value {val} out of range {lo}..{hi}", code="INVALID_CRON")
    return val


def _parse_field(field: str, lo: int, hi: int, is_dow: bool) -> FrozenSet[int]:
    if not field or any(not part for part in field.split(",")): raise ScheduleError(f"invalid cron field: {field!r}", code="INVALID_CRON")
    values: Set[int] = set()
    for part in field.split(","):
        if part.count("/") > 1: raise ScheduleError(f"invalid cron step: {part!r}", code="INVALID_CRON")
        base, step_raw = part.split("/", 1) if "/" in part else (part, None)
        step = _parse_int_bound(step_raw, 1, hi - lo + 1, part) if step_raw is not None else 1
        if base == "*": start, end = lo, hi
        elif "-" in base:
            if base.count("-") != 1: raise ScheduleError(f"invalid cron range: {base!r}", code="INVALID_CRON")
            a_raw, b_raw = base.split("-", 1); start, end = _parse_int_bound(a_raw, lo, hi, base), _parse_int_bound(b_raw, lo, hi, base)
            if end < start: raise ScheduleError(f"reversed cron range: {base!r}", code="INVALID_CRON")
        elif step_raw is not None: raise ScheduleError(f"unsupported cron step base: {part!r}", code="INVALID_CRON")
        else: start = end = _parse_int_bound(base, lo, hi, base)
        values.update((v % 7) if is_dow else v for v in range(start, end + 1, step))
    return frozenset(values)


def parse_cron(expr: str) -> ParsedCron:
    """Parse a 5-field POSIX cron expression (min hour dom mon dow, with dow 7->0)."""
    if not isinstance(expr, str) or not expr.strip() or len(expr) > 256: raise ScheduleError(f"invalid cron expression: {expr!r}", code="INVALID_CRON")
    fields = expr.strip().split()
    if len(fields) != 5: raise ScheduleError(f"cron requires 5 fields, got {len(fields)}", code="INVALID_CRON")
    p = [_parse_field(f, lo, hi, i == 4) for i, (f, (lo, hi)) in enumerate(zip(fields, _FIELD_BOUNDS))]
    return p[0], p[1], p[2], p[3], p[4], (fields[2] == "*"), (fields[4] == "*")


def _cron_matches(parsed: ParsedCron, dt: datetime.datetime) -> bool:
    mins, hours, doms, mons, dows, dom_any, dow_any = parsed
    dom_ok, dow_ok = (dt.day in doms), (((dt.weekday() + 1) % 7) in dows)
    return dt.minute in mins and dt.hour in hours and dt.month in mons and ((dom_ok or dow_ok) if (not dom_any and not dow_any) else (dom_ok and dow_ok))


def _parse_iso_utc(raw: Optional[str]) -> datetime.datetime:
    if not isinstance(raw, str) or not raw.strip(): raise ScheduleError(f"invalid ISO timestamp: {raw!r}", code="INVALID_CRON")
    try: dt = datetime.datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    except ValueError as exc: raise ScheduleError(f"invalid ISO timestamp: {raw!r}", code="INVALID_CRON") from exc
    return (dt if dt.tzinfo is not None else dt.replace(tzinfo=datetime.timezone.utc)).astimezone(datetime.timezone.utc)


def _store_paths(cwd: str) -> Tuple[str, str, str, str]:
    root = os.path.abspath(cwd or os.getcwd()); root_real, omo_dir = os.path.realpath(root), os.path.join(root, ".omo")
    sched_dir = os.path.join(omo_dir, "canvas-schedules")
    reg, fired, lock = os.path.join(sched_dir, "registry.json"), os.path.join(sched_dir, "last-fired.json"), os.path.join(sched_dir, ".tick.lock")
    for cand in (omo_dir, sched_dir, reg, fired, lock):
        if os.path.islink(cand): raise ScheduleError(f"symlink rejected: {cand}", code="PATH_ESCAPE")
    sched_real = os.path.realpath(sched_dir)
    if os.path.commonpath([root_real, os.path.realpath(omo_dir)]) != root_real or os.path.commonpath([root_real, sched_real]) != root_real: raise ScheduleError("schedule store escapes workspace", code="PATH_ESCAPE")
    if any(os.path.dirname(os.path.realpath(fp)) != sched_real for fp in (reg, fired, lock)): raise ScheduleError("schedule file escapes store", code="PATH_ESCAPE")
    return reg, fired, lock, sched_dir


def _read_json(path: str, key: str) -> JsonMap:
    try: data = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError: return {"schemaVersion": 1, key: {}}
    except (OSError, ValueError) as exc: raise ScheduleError(f"corrupt schedule store ({path}): {exc}", code="INVALID_CRON") from exc
    if not isinstance(data, dict) or not isinstance(data.get(key), dict): raise ScheduleError(f"invalid schedule store shape ({path})", code="INVALID_CRON")
    return data


def _with_lock(lock_path: str, fn: Callable[[], JsonMap]) -> JsonMap:
    if not dag_locks.acquire_lock_dir(lock_path, timeout=2.0): raise ScheduleError(f"schedule lock timeout: {lock_path}", code="LOCK_TIMEOUT")
    try: return fn()
    finally: dag_locks.release_lock_dir(lock_path)


def register_schedule(cwd: str, schedule_id: str, canvas_id: str, *, cron: Optional[str] = None, tz: str = "UTC", missed_policy: str = "skip", hooks: Optional[Sequence[str]] = None, target_machine: Optional[str] = None, remote_cwd: Optional[str] = None, enabled: bool = True) -> JsonMap:
    """Register or update a canvas cron/hook schedule in .omo/canvas-schedules/registry.json."""
    sid, cid = _validate_id(schedule_id, "schedule id"), _validate_id(canvas_id, "canvas id")
    norm_cron = cron.strip() if isinstance(cron, str) and cron.strip() else None
    if cron is not None and norm_cron is None: raise ScheduleError("cron expression cannot be empty", code="INVALID_CRON")
    if norm_cron is not None: parse_cron(norm_cron)
    norm_hooks = sorted({_validate_hook(h) for h in (hooks or [])})
    if norm_cron is None and not norm_hooks: raise ScheduleError("cron or hook is required", code="INVALID_CRON")
    resolve_tz(tz)
    if missed_policy not in VALID_POLICIES: raise ScheduleError(f"invalid missed policy: {missed_policy!r}", code="INVALID_CRON")
    machine, rcwd = dag_launch.validate_remote_target(target_machine, remote_cwd)
    reg_p, fired_p, lock_p, _ = _store_paths(cwd)
    def _op() -> JsonMap:
        doc = _read_json(reg_p, "schedules"); schedules = doc["schedules"]; prev = schedules.get(sid) if isinstance(schedules.get(sid), dict) else {}; now = utc_now()
        rec: JsonMap = {"id": sid, "canvasId": cid, "cron": norm_cron, "tz": tz.strip(), "missedPolicy": missed_policy, "hooks": norm_hooks, "targetMachine": machine, "remoteCwd": rcwd, "enabled": bool(enabled), "createdAt": str(prev.get("createdAt") or now), "updatedAt": now}
        if os.path.isfile(fired_p) and isinstance((fdoc := _read_json(fired_p, "fired")).get("deferred"), dict) and fdoc["deferred"].pop(sid, None) is not None: dag_locks._atomic_write_0600(fired_p, fdoc)
        schedules[sid] = rec; dag_locks._atomic_write_0600(reg_p, doc); return dict(rec)
    return _with_lock(lock_p, _op)


def list_schedules(cwd: str) -> List[JsonMap]:
    """List registered canvas schedules without creating files or directories."""
    scheds = _read_json(_store_paths(cwd)[0], "schedules")["schedules"]
    return [dict(scheds[k]) for k in sorted(scheds.keys()) if isinstance(scheds[k], dict)]


def remove_schedule(cwd: str, schedule_id: str) -> JsonMap:
    """Remove a schedule entry and any associated last-fired watermark."""
    sid = _validate_id(schedule_id, "schedule id"); reg_p, fired_p, lock_p, _ = _store_paths(cwd)
    def _op() -> JsonMap:
        doc = _read_json(reg_p, "schedules")
        if sid not in doc["schedules"]: raise ScheduleError(f"schedule not found: {sid}", code="NOT_FOUND")
        doc["schedules"].pop(sid, None); dag_locks._atomic_write_0600(reg_p, doc)
        if os.path.isfile(fired_p):
            fdoc = _read_json(fired_p, "fired")
            rm_f = fdoc["fired"].pop(sid, None) is not None
            rm_d = isinstance(fdoc.get("deferred"), dict) and fdoc["deferred"].pop(sid, None) is not None
            if rm_f or rm_d: dag_locks._atomic_write_0600(fired_p, fdoc)
        return {"removed": sid}
    return _with_lock(lock_p, _op)


def find_due_slot(cron_expr: str, tz_name: str, now_dt: datetime.datetime, last_fired_iso: Optional[str] = None, missed_policy: str = "skip") -> Optional[str]:
    """Return the canonical UTC ISO minute slot due to fire (at most once), or None."""
    if missed_policy not in VALID_POLICIES: raise ScheduleError(f"invalid missed policy: {missed_policy!r}", code="INVALID_CRON")
    parsed, tz = parse_cron(cron_expr), resolve_tz(tz_name)
    now_utc = (now_dt if now_dt.tzinfo is not None else now_dt.replace(tzinfo=datetime.timezone.utc)).astimezone(datetime.timezone.utc).replace(second=0, microsecond=0)
    last_utc = _parse_iso_utc(last_fired_iso).replace(second=0, microsecond=0) if last_fired_iso else None
    if missed_policy == "skip": return now_utc.isoformat() if ((last_utc is None or now_utc > last_utc) and _cron_matches(parsed, now_utc.astimezone(tz))) else None
    for offset in range(MAX_CATCHUP_MINUTES + 1):
        cand = now_utc - datetime.timedelta(minutes=offset)
        if last_utc is not None and cand <= last_utc: break
        if _cron_matches(parsed, cand.astimezone(tz)): return cand.isoformat()
    return None


def _paused_approval_ids(cwd: str, canvas_id: str) -> List[str]:
    import omo_workspace_scan as ws_scan  # noqa: PLC0415
    raw_cwd = os.path.abspath(cwd); root = raw_cwd if os.path.isdir(os.path.join(raw_cwd, ".omo")) else ws_scan.resolve_omo_root(raw_cwd)
    eff = root if os.path.isdir(os.path.join(root, ".omo")) else raw_cwd
    if not os.path.isfile(os.path.join(eff, ".omo", "dags", "runs", f"{_safe_name(canvas_id)}.json")): return []
    summ = DagCache(canvas_id, cwd=cwd, read_only=True).summary(); pa = summ.get("pending_approvals")
    return [str(k) for k, v in sorted(pa.items()) if isinstance(v, Mapping) and v.get("status") == "pending"] if (summ.get("status") == "paused" and isinstance(pa, Mapping)) else []


def _run_entry(cwd: str, entry: Mapping[str, JsonVal], slot: Optional[str], initiator: str, timeout: int, execute: bool, executed: List[JsonMap], paused: List[JsonMap], failed: List[JsonMap], on_fired: Optional[Callable[[str], None]] = None, before_launch: Optional[Callable[[], None]] = None) -> None:
    sid, cid = str(entry["id"]), str(entry["canvasId"])
    if pend := _paused_approval_ids(cwd, cid): paused.append({"id": sid, "canvasId": cid, "slot": slot, "reason": "awaiting_approval", "pendingApprovalIds": pend}); return
    if not execute: executed.append({"id": sid, "canvasId": cid, "slot": slot, "status": "dry_run"}); return
    try:
        machine, _ = dag_launch.validate_remote_target(entry.get("targetMachine"), entry.get("remoteCwd"))  # type: ignore[arg-type]
        if machine is not None: raise DagStoreError(f"remote target {machine!r} requires remote staging before execution", code="REMOTE_STAGE_UNSUPPORTED")
        if before_launch is not None: before_launch()
        res = canvas_eval.launch_canvas(cid, cwd, timeout=timeout, initiator_principal=initiator, target_host=str(entry.get("targetMachine") or "local"))
    except (DagStoreError, CanvasValidationError, ScheduleError, OSError, ValueError) as exc:
        failed.append({"id": sid, "canvasId": cid, "slot": slot, "code": str(getattr(exc, "code", "RUN_ERROR")), "error": str(exc)}); return
    if on_fired is not None and slot is not None: on_fired(slot)
    if res.get("status") == "paused": paused.append({"id": sid, "canvasId": cid, "slot": slot, "reason": "awaiting_approval", "pendingApprovalId": res.get("pendingApprovalId")})
    else: executed.append({"id": sid, "canvasId": cid, "slot": slot, "status": str(res.get("status") or "completed")})


def _resolve_deferred_slot(deferred: Dict[str, JsonVal], sid: str, last_iso: Optional[str], now_utc: datetime.datetime) -> Tuple[Optional[str], bool]:
    raw = deferred.get(sid)
    if not isinstance(raw, str): return None, False
    try: def_utc = _parse_iso_utc(raw).replace(second=0, microsecond=0)
    except ScheduleError: deferred.pop(sid, None); return None, True
    last_utc = _parse_iso_utc(last_iso).replace(second=0, microsecond=0) if last_iso else None
    age_min = (now_utc - def_utc).total_seconds() / 60.0
    if (last_utc is not None and def_utc <= last_utc) or age_min < 0 or age_min > _DEFERRED_TTL_MINUTES:
        deferred.pop(sid, None); return None, True
    return def_utc.isoformat(), False


def tick_schedules(cwd: str, *, now_iso: Optional[str] = None, execute: bool = False, timeout: int = 300, max_total_sec: Optional[int] = None) -> JsonMap:
    """Evaluate due cron schedules; dry-run performs zero writes and creates no lock or run files."""
    if max_total_sec is not None and max_total_sec < 1: raise ScheduleError("max_total_sec must be >= 1", code="INVALID_TIMEOUT")
    reg_p, fired_p, lock_p, _ = _store_paths(cwd); now_dt = _parse_iso_utc(now_iso) if now_iso is not None else datetime.datetime.now(datetime.timezone.utc)
    now_utc = now_dt.astimezone(datetime.timezone.utc).replace(second=0, microsecond=0)
    def _run() -> JsonMap:
        scheds, fdoc = _read_json(reg_p, "schedules")["schedules"], _read_json(fired_p, "fired")
        fired, deferred = fdoc["fired"], (fdoc["deferred"] if isinstance(fdoc.get("deferred"), dict) else {})
        fdoc["deferred"], executed, skipped, paused, failed, fdoc_dirty = deferred, [], [], [], [], False
        deadline = (time.monotonic() + max_total_sec) if (execute and max_total_sec is not None) else None
        for sid in sorted(scheds.keys()):
            entry = scheds[sid]
            if not isinstance(entry, dict) or not entry.get("enabled", True) or not entry.get("cron"): skipped.append({"id": sid, "reason": "disabled_or_no_cron"}); continue
            last_iso = fired.get(sid) if isinstance(fired.get(sid), str) else None
            slot, used_deferred = find_due_slot(str(entry["cron"]), str(entry.get("tz") or "UTC"), now_dt, last_iso, str(entry.get("missedPolicy") or "skip")), False
            if slot is None:
                slot, pruned = _resolve_deferred_slot(deferred, sid, last_iso, now_utc); fdoc_dirty = fdoc_dirty or pruned; used_deferred = slot is not None
            if slot is None: skipped.append({"id": sid, "canvasId": str(entry["canvasId"]), "reason": "not_due"}); continue
            entry_timeout, cid = timeout, str(entry["canvasId"])
            if execute and (pend := _paused_approval_ids(cwd, cid)): paused.append({"id": sid, "canvasId": cid, "slot": slot, "reason": "awaiting_approval", "pendingApprovalIds": pend}); continue
            if deadline is not None:
                avail = int(deadline - time.monotonic()) - _COORDINATOR_CLEANUP_MARGIN_SEC
                if avail < 1:
                    deferred[sid] = slot; dag_locks._atomic_write_0600(fired_p, fdoc); fdoc_dirty = False
                    skipped.append({"id": sid, "canvasId": cid, "slot": slot, "reason": "budget_exhausted", "deferred": True}); continue
                entry_timeout = min(timeout, avail)
            def _consume(_sid: str = sid, _slot: str = slot) -> None:
                nonlocal fdoc_dirty
                deferred.pop(_sid, None); fired[_sid] = _slot; dag_locks._atomic_write_0600(fired_p, fdoc); fdoc_dirty = False
            def _mark(s: str, _sid: str = sid) -> None: fired[_sid] = s; deferred.pop(_sid, None); dag_locks._atomic_write_0600(fired_p, fdoc)
            _run_entry(cwd, entry, slot, "scheduler:cron", entry_timeout, execute, executed, paused, failed, on_fired=_mark, before_launch=(_consume if (execute and (used_deferred or deferred.get(sid) == slot)) else None))
        if execute and fdoc_dirty: dag_locks._atomic_write_0600(fired_p, fdoc)
        return {"ok": not failed, "dryRun": not execute, "executed": executed, "skipped": skipped, "paused": paused, "failed": failed, "exitCode": 2 if paused else (1 if failed else 0)}
    return _with_lock(lock_p, _run) if execute else _run()


def trigger_hook(cwd: str, hook: str, *, execute: bool = False, timeout: int = 300) -> JsonMap:
    """Trigger enabled schedules matching a git hook name with HotL pause-and-exit semantics."""
    hname = _validate_hook(hook); reg_p, _, lock_p, _ = _store_paths(cwd)
    def _run() -> JsonMap:
        scheds, executed, skipped, paused, failed = _read_json(reg_p, "schedules")["schedules"], [], [], [], []  # type: JsonMap, List[JsonMap], List[JsonMap], List[JsonMap], List[JsonMap]
        for sid in sorted(scheds.keys()):
            entry = scheds[sid]
            if not isinstance(entry, dict) or not entry.get("enabled", True) or hname not in (entry.get("hooks") or []): skipped.append({"id": sid, "reason": "hook_mismatch"}); continue
            _run_entry(cwd, entry, None, "scheduler:hook", timeout, execute, executed, paused, failed)
        return {"ok": not failed, "dryRun": not execute, "hook": hname, "executed": executed, "skipped": skipped, "paused": paused, "failed": failed, "exitCode": 2 if paused else (1 if failed else 0)}
    return _with_lock(lock_p, _run) if execute else _run()


def install_git_hook(cwd: str, hook: str) -> JsonMap:
    """Install an idempotent marker-fenced POSIX sh hook block preserving existing hook content."""
    hname, work = _validate_hook(hook), Path(os.path.abspath(cwd or os.getcwd()))
    proc = subprocess.run(["git", "rev-parse", "--git-path", "hooks"], cwd=str(work), capture_output=True, text=True, encoding="utf-8")
    if proc.returncode != 0 or not proc.stdout.strip(): raise ScheduleError(f"git hooks path unavailable: {proc.stderr.strip()}", code="INVALID_HOOK")
    raw_dir = proc.stdout.strip(); hooks_dir = Path(raw_dir) if os.path.isabs(raw_dir) else (work / raw_dir); hook_path = hooks_dir / hname
    if os.path.islink(hooks_dir) or os.path.islink(hook_path): raise ScheduleError("symlink rejected for git hook path", code="PATH_ESCAPE")
    start_m, end_m, cli_path = f"# >>> gild-canvas-schedule {hname}", f"# <<< gild-canvas-schedule {hname}", str(Path(__file__).resolve().with_name("canvas_cli.py"))
    block = "\n".join([start_m, 'repo_root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"', f'PYTHONDONTWRITEBYTECODE=1 {shlex.quote(sys.executable)} -I -B {shlex.quote(cli_path)} schedule trigger {hname} --cwd "$repo_root" --execute --json || exit $?', end_m]) + "\n"
    existing = hook_path.read_text(encoding="utf-8") if hook_path.is_file() else "#!/bin/sh\n"
    s_idx = existing.find(start_m); e_idx = existing.find(end_m, s_idx) if s_idx >= 0 else -1
    if s_idx >= 0 and e_idx >= 0: end_line = existing.find("\n", e_idx); updated = existing[:s_idx] + block + (existing[end_line + 1 :] if end_line >= 0 else "")
    else: updated = existing + ("" if (not existing or existing.endswith("\n")) else "\n") + block
    hooks_dir.mkdir(parents=True, exist_ok=True); dag_locks.atomic_write_text(str(hook_path), updated, mode=0o755); os.chmod(str(hook_path), 0o755)
    return {"ok": True, "hook": hname, "path": str(hook_path), "updated": updated != existing}


def build_agy_schedule_spec(cwd: str, schedule_id: str) -> JsonMap:
    """Build a read-only Tier-1 agy /schedule contract spec for a registered schedule."""
    sid = _validate_id(schedule_id, "schedule id"); entry = _read_json(_store_paths(cwd)[0], "schedules")["schedules"].get(sid)
    if not isinstance(entry, dict): raise ScheduleError(f"schedule not found: {sid}", code="NOT_FOUND")
    cron_val = str(entry["cron"]) if entry.get("cron") else ""
    return {"ok": True, "tier": "tier1", "scheduleId": sid, "canvasId": str(entry["canvasId"]), "cron": entry.get("cron"), "tz": str(entry.get("tz") or "UTC"), "missedPolicy": str(entry.get("missedPolicy") or "skip"), "changeOnly": True, "approvalInvariant": "pause_and_exit", "command": ["gild", "canvas", "schedule", "tick", "--cwd", os.path.abspath(cwd or os.getcwd()), "--execute", "--json"], "slashCommand": f"/schedule {cron_val} gild canvas schedule tick --execute --json".strip()}
