#!/usr/bin/env python3
"""Isolated-safe CLI for gild-canvas-v1 storage, RFC 6902 patching, compilation, and execution."""
from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Optional, Sequence, Union

_SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

from canvas_compiler import compile_canvas, project_dag_summary_to_canvas, to_pure_dag_spec  # noqa: E402
from canvas_eval import launch_canvas, resume_canvas  # noqa: E402
from canvas_schedule import (  # noqa: E402
    ScheduleError,
    build_agy_schedule_spec,
    install_git_hook,
    list_schedules,
    register_schedule,
    remove_schedule,
    tick_schedules,
    trigger_hook,
)
from canvas_schema import CanvasValidationError, JsonMap, JsonVal  # noqa: E402
from canvas_store import CanvasStore  # noqa: E402
from dag_store import DagCache, DagStoreError, _safe_name  # noqa: E402


def _emit(payload: JsonMap, compact: bool = False) -> None:
    text = json.dumps(payload, ensure_ascii=False) if compact else json.dumps(payload, indent=2, ensure_ascii=False)
    sys.stdout.write(text + "\n")


def _parse_json_obj(raw: str, flag: str) -> JsonMap:
    val: JsonVal = json.loads(raw)
    if not isinstance(val, dict):
        raise CanvasValidationError(f"{flag} must decode to a JSON object", code="INVALID_SCHEMA")
    return val


def _add_common_flags(target: argparse.ArgumentParser, is_root: bool = False) -> None:
    cwd_default: Optional[str] = None if is_root else argparse.SUPPRESS
    json_default: Union[bool, str] = False if is_root else argparse.SUPPRESS
    target.add_argument("--cwd", default=cwd_default, help="Workspace directory (defaults to cwd).")
    target.add_argument("--json", action="store_true", default=json_default, help="Emit compact machine JSON.")


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="canvas_cli.py", description="Manage and execute gild-canvas-v1 graphs.")
    _add_common_flags(parser, is_root=True)
    sub = parser.add_subparsers(dest="command", required=True)

    p_list = sub.add_parser("list", help="List canvases in .omo/canvas/.")
    _add_common_flags(p_list)

    p_create = sub.add_parser("create", help="Create a new canvas document.")
    p_create.add_argument("id", help="Canvas identifier.")
    p_create.add_argument("--title", default="", help="Canvas display title.")
    p_create.add_argument("--template", default="default", choices=("default", "branch-join", "hybrid-swarm", "cron-branch"))
    p_create.add_argument("--nodes-json", default=None, help="Optional JSON object of initial nodes.")
    p_create.add_argument("--edges-json", default=None, help="Optional JSON object of initial edges.")
    _add_common_flags(p_create)

    p_show = sub.add_parser("show", help="Show a canvas, active staged preview, and latest run summary.")
    p_show.add_argument("id", help="Canvas identifier.")
    p_show.add_argument("--session", default="", help="Session identifier for staged lookup.")
    _add_common_flags(p_show)

    p_patch = sub.add_parser("patch", help="Apply or stage an RFC 6902 patch against a canvas.")
    p_patch.add_argument("id", help="Canvas identifier.")
    p_patch.add_argument("--base-rev", type=int, required=True, help="Expected canonical revision.")
    src_grp = p_patch.add_mutually_exclusive_group(required=True)
    src_grp.add_argument("--ops-json", default=None, help="JSON array of RFC 6902 ops.")
    src_grp.add_argument("--stdin", action="store_true", help="Read RFC 6902 ops JSON array from stdin.")
    p_patch.add_argument("--stage-only", action="store_true", help="Stage patch without committing.")
    p_patch.add_argument("--source", default="cli", choices=("ui", "voice", "mcp", "cli"))
    p_patch.add_argument("--session", default="default", help="Session identifier.")
    p_patch.add_argument("--summary", default="", help="Human summary of patch.")
    _add_common_flags(p_patch)

    p_res = sub.add_parser("staged-resolve", help="Confirm or cancel a staged preview patch.")
    p_res.add_argument("id", help="Canvas identifier.")
    p_res.add_argument("--staged-id", required=True, help="Staged patch identifier.")
    p_res.add_argument("--action", required=True, choices=("confirm", "cancel"))
    p_res.add_argument("--session", default="default", help="Session identifier.")
    _add_common_flags(p_res)

    for cmd_name, help_text in (("undo", "Undo the latest committed patch."), ("redo", "Redo the most recently undone patch.")):
        p_hist = sub.add_parser(cmd_name, help=help_text)
        p_hist.add_argument("id", help="Canvas identifier.")
        _add_common_flags(p_hist)

    p_comp = sub.add_parser("compile", help="Compile a canvas into executable waves or pure DAG spec.")
    p_comp.add_argument("id", help="Canvas identifier.")
    p_comp.add_argument("--pure-dag", action="store_true", help="Lower to dag_run.waves()-compatible spec.")
    _add_common_flags(p_comp)

    p_run = sub.add_parser("run", help="Compile and execute a canvas via isolated run_workflow runtime.")
    p_run.add_argument("id", help="Canvas identifier.")
    p_run.add_argument("--dry-run", action="store_true", help="Return compiled plan without executing.")
    p_run.add_argument("--timeout", type=int, default=300, help="Execution timeout in seconds (1..570).")
    p_run.add_argument("--initiator", default="", help="Optional initiator principal ID for self-review prevention.")
    _add_common_flags(p_run)

    p_resume = sub.add_parser("resume", help="Resume a paused canvas workflow after approvals are verified.")
    p_resume.add_argument("id", help="Canvas workflow key.")
    p_resume.add_argument("--timeout", type=int, default=300, help="Execution timeout in seconds (1..570).")
    _add_common_flags(p_resume)

    p_ap = sub.add_parser("approvals", help="Read-only inspection of approval challenges and receipts for a workflow.")
    p_ap.add_argument("id", help="Canvas workflow key.")
    _add_common_flags(p_ap)

    p_sched = sub.add_parser("schedule", help="Manage cron and git-hook schedules for canvases.")
    _add_common_flags(p_sched)
    ssub = p_sched.add_subparsers(dest="schedule_cmd", required=True)

    ps_reg = ssub.add_parser("register", help="Register or update a canvas schedule.")
    ps_reg.add_argument("id", help="Schedule identifier.")
    ps_reg.add_argument("--canvas", required=True, help="Target canvas identifier.")
    ps_reg.add_argument("--cron", default=None, help="5-field POSIX cron expression.")
    ps_reg.add_argument("--tz", default="UTC", help="Timezone name (UTC, offset, or IANA).")
    ps_reg.add_argument("--missed-policy", default="skip", choices=("skip", "catch_up_once"))
    ps_reg.add_argument("--hook", action="append", choices=("post-commit", "pre-push"), default=[])
    ps_reg.add_argument("--target-machine", default=None, help="Optional remote hc target machine.")
    ps_reg.add_argument("--remote-cwd", default=None, help="Remote workspace path (required for remote target).")
    ps_reg.add_argument("--disabled", action="store_true", help="Register schedule in disabled state.")
    _add_common_flags(ps_reg)

    ps_list = ssub.add_parser("list", help="List registered canvas schedules.")
    _add_common_flags(ps_list)

    ps_rm = ssub.add_parser("remove", help="Remove a registered canvas schedule.")
    ps_rm.add_argument("id", help="Schedule identifier.")
    _add_common_flags(ps_rm)

    ps_tick = ssub.add_parser("tick", help="Evaluate due cron schedules (dry-run by default).")
    ps_tick.add_argument("--now", default=None, help="Optional ISO-8601 timestamp override.")
    ps_tick.add_argument("--execute", action="store_true", help="Execute due schedules (otherwise dry-run).")
    ps_tick.add_argument("--timeout", type=int, default=300, help="Execution timeout in seconds (1..570).")
    ps_tick.add_argument("--max-total-sec", type=int, default=None, help="Optional total batch deadline in seconds for sequential due schedules.")
    _add_common_flags(ps_tick)

    ps_ih = ssub.add_parser("install-hook", help="Install an idempotent git hook block.")
    ps_ih.add_argument("hook", choices=("post-commit", "pre-push"))
    _add_common_flags(ps_ih)

    ps_trig = ssub.add_parser("trigger", help="Trigger schedules matching a git hook.")
    ps_trig.add_argument("hook", choices=("post-commit", "pre-push"))
    ps_trig.add_argument("--execute", action="store_true", help="Execute matching schedules (otherwise dry-run).")
    ps_trig.add_argument("--timeout", type=int, default=300, help="Execution timeout in seconds (1..570).")
    _add_common_flags(ps_trig)

    ps_spec = ssub.add_parser("agy-schedule-spec", help="Emit Tier-1 agy /schedule contract JSON.")
    ps_spec.add_argument("id", help="Schedule identifier.")
    _add_common_flags(ps_spec)
    return parser


def _dispatch_schedule(args: argparse.Namespace, cwd: str) -> JsonMap:
    scmd = str(args.schedule_cmd)
    if scmd == "register":
        rec = register_schedule(cwd, args.id, args.canvas, cron=args.cron, tz=args.tz, missed_policy=args.missed_policy, hooks=args.hook, target_machine=args.target_machine, remote_cwd=args.remote_cwd, enabled=not bool(args.disabled))
        return {"ok": True, "schedule": rec}
    if scmd == "list":
        return {"ok": True, "items": list_schedules(cwd)}
    if scmd == "remove":
        return {"ok": True, **remove_schedule(cwd, args.id)}
    if scmd == "tick":
        return tick_schedules(cwd, now_iso=args.now, execute=bool(args.execute), timeout=args.timeout, max_total_sec=args.max_total_sec)
    if scmd == "install-hook":
        return install_git_hook(cwd, args.hook)
    if scmd == "trigger":
        return trigger_hook(cwd, args.hook, execute=bool(args.execute), timeout=args.timeout)
    if scmd == "agy-schedule-spec":
        return build_agy_schedule_spec(cwd, args.id)
    raise ScheduleError(f"unknown schedule subcommand: {scmd}", code="INVALID_ID")


def _dispatch(args: argparse.Namespace) -> JsonMap:
    store = CanvasStore(args.cwd or os.getcwd())
    cmd = str(args.command)
    if cmd == "schedule":
        return _dispatch_schedule(args, store.cwd)
    if cmd == "list":
        return {"ok": True, "items": store.list_canvases()}
    if cmd == "create":
        nodes = _parse_json_obj(args.nodes_json, "--nodes-json") if args.nodes_json is not None else None
        edges = _parse_json_obj(args.edges_json, "--edges-json") if args.edges_json is not None else None
        doc = store.create_canvas(args.id, args.title or args.id, template=args.template, nodes=nodes, edges=edges)
        return {"ok": True, "canvas": doc}
    if cmd == "show":
        res = store.get_canvas(args.id, session_id=args.session)
        run_file = os.path.join(store.cwd, ".omo", "dags", "runs", f"{_safe_name(args.id)}.json")
        run_summary: Optional[JsonMap] = None
        if os.path.isfile(run_file):
            run_summary = project_dag_summary_to_canvas(res["canvas"], DagCache(args.id, cwd=store.cwd, read_only=True).summary())
        return {"ok": True, "canvas": res["canvas"], "staged": res["staged"], "runSummary": run_summary}
    if cmd == "patch":
        raw_ops = sys.stdin.read() if args.stdin else str(args.ops_json)
        ops = json.loads(raw_ops)
        if not isinstance(ops, list):
            raise CanvasValidationError("patch ops must be a JSON array", code="INVALID_SCHEMA")
        res = store.patch_canvas(args.id, args.base_rev, ops, stage_only=args.stage_only, source=args.source, session_id=args.session, summary=args.summary)
        return {"ok": True, **res}
    if cmd == "staged-resolve":
        return {"ok": True, **store.resolve_staged(args.id, args.staged_id, args.action, session_id=args.session)}
    if cmd == "undo":
        return {"ok": True, **store.undo(args.id)}
    if cmd == "redo":
        return {"ok": True, **store.redo(args.id)}
    if cmd == "compile":
        doc = store.get_canvas(args.id)["canvas"]
        compiled = to_pure_dag_spec(doc) if args.pure_dag else compile_canvas(doc)
        return {"ok": True, **compiled}
    if cmd == "run":
        return {"ok": True, **launch_canvas(args.id, store.cwd, timeout=args.timeout, dry_run=args.dry_run, initiator_principal=args.initiator)}
    if cmd == "resume":
        return {"ok": True, **resume_canvas(args.id, store.cwd, timeout=args.timeout)}
    if cmd == "approvals":
        s = DagCache(args.id, cwd=store.cwd, read_only=True).summary()
        pa = s.get("pending_approvals") if isinstance(s.get("pending_approvals"), dict) else {}
        return {"ok": True, "key": args.id, "status": s.get("status"), "pauseReason": s.get("pauseReason"), "pendingApprovalId": s.get("pendingApprovalId"), "pendingApprovals": [pa[k] for k in sorted(pa.keys())], "approvals": list(s.get("approvals") or [])}
    raise CanvasValidationError(f"unknown subcommand: {cmd}", code="INVALID_SCHEMA")


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    compact = bool(getattr(args, "json", False))
    try:
        res = _dispatch(args)
        _emit(res, compact=compact)
        ec = res.get("exitCode")
        return int(ec) if isinstance(ec, int) and not isinstance(ec, bool) else 0
    except (CanvasValidationError, ScheduleError) as exc:
        _emit({"ok": False, "code": exc.code, "error": str(exc)}, compact=compact)
        return 1
    except (DagStoreError, json.JSONDecodeError, OSError, ValueError) as exc:
        code = "INVALID_JSON" if isinstance(exc, json.JSONDecodeError) else (exc.code if isinstance(exc, DagStoreError) else "CLI_ERROR")
        _emit({"ok": False, "code": code, "error": str(exc)}, compact=compact)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
