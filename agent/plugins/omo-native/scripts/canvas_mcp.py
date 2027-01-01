#!/usr/bin/env python3
"""Pure-stdlib stdio MCP server for gild-canvas-v1 storage, patching, compilation, and read-only approval inspection."""
from __future__ import annotations

import json
import os
import sys
import time
from typing import Dict, Final, List, Optional, Sequence, Tuple

SCRIPT_DIR: Final[str] = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import canvas_approval  # noqa: E402
import mcp_jsonrpc_server as rpc  # noqa: E402
from canvas_compiler import compile_canvas, project_dag_summary_to_canvas, to_pure_dag_spec  # noqa: E402
from canvas_schema import CanvasValidationError, JsonMap, validate_id  # noqa: E402
from canvas_store import CanvasStore  # noqa: E402

ToolArgs = Dict[str, object]  # noqa: OBJECT_OK

def _out_schema(extra: Dict[str, object]) -> Dict[str, object]:  # noqa: OBJECT_OK
    return {"type": "object", "properties": {"ok": {"type": "boolean"}, "code": {"type": "string"}, "error": {"type": "string"}, **extra}, "required": ["ok"]}


TOOLS: Final[List[Dict[str, object]]] = [  # noqa: OBJECT_OK
    {
        "name": "canvas_list",
        "description": "List canonical gild-canvas-v1 graphs stored under <cwd>/.omo/canvas/.",
        "inputSchema": {"type": "object", "properties": {"cwd": {"type": "string"}}},
        "outputSchema": _out_schema({"items": {"type": "array", "items": {"type": "object"}}}),
    },
    {
        "name": "canvas_get",
        "description": "Read a canonical canvas, active staged preview, and projected DAG run summary (if present).",
        "inputSchema": {"type": "object", "properties": {"canvasId": {"type": "string"}, "cwd": {"type": "string"}, "sessionId": {"type": "string"}}, "required": ["canvasId"]},
        "outputSchema": _out_schema({"canvas": {"type": "object"}, "staged": {"type": ["object", "null"]}, "runSummary": {"type": ["object", "null"]}}),
    },
    {
        "name": "canvas_create",
        "description": "Create and atomically persist a validated gild-canvas-v1 graph from a template or custom nodes/edges.",
        "inputSchema": {"type": "object", "properties": {"canvasId": {"type": "string"}, "title": {"type": "string"}, "template": {"type": "string", "enum": ["default", "branch-join", "hybrid-swarm", "cron-branch"]}, "nodes": {"type": "object"}, "edges": {"type": "object"}, "cwd": {"type": "string"}}, "required": ["canvasId"]},
        "outputSchema": _out_schema({"canvas": {"type": "object"}}),
    },
    {
        "name": "canvas_patch",
        "description": "Apply or stage an RFC 6902 patch against a canvas with baseRev CAS; voice patches always force staging.",
        "inputSchema": {"type": "object", "properties": {"canvasId": {"type": "string"}, "baseRev": {"type": "integer"}, "ops": {"type": "array", "items": {"type": "object"}}, "patch": {"type": "array", "items": {"type": "object"}}, "stageOnly": {"type": "boolean"}, "source": {"type": "string"}, "sessionId": {"type": "string"}, "summary": {"type": "string"}, "cwd": {"type": "string"}}, "required": ["canvasId", "baseRev"]},
        "outputSchema": _out_schema({"canvas": {"type": "object"}, "staged": {"type": ["object", "null"]}, "delta": {"type": "object"}, "stageOnly": {"type": "boolean"}}),
    },
    {
        "name": "canvas_compile_dag",
        "description": "Compile a gild-canvas-v1 graph into executable waves and optional pure DAG spec.",
        "inputSchema": {"type": "object", "properties": {"canvasId": {"type": "string"}, "pureDag": {"type": "boolean"}, "cwd": {"type": "string"}}, "required": ["canvasId"]},
        "outputSchema": _out_schema({"compiled": {"type": "object"}, "pureDagSpec": {"type": "object"}}),
    },
    {
        "name": "canvas_pending_approvals",
        "description": "Read-only listing of pending approval challenges under <cwd>/.omo/dags/runs/*.json.",
        "inputSchema": {"type": "object", "properties": {"canvasId": {"type": "string"}, "cwd": {"type": "string"}}},
        "outputSchema": _out_schema({"items": {"type": "array", "items": {"type": "object"}}}),
    },
]


def _opt_str(args: ToolArgs, key: str, default: str = "") -> str:
    val = args.get(key)
    if val is None: return default
    if not isinstance(val, str): raise CanvasValidationError(f"{key} must be a string", code="INVALID_SCHEMA")
    return val


def _opt_bool(args: ToolArgs, key: str, default: bool = False) -> bool:
    val = args.get(key)
    if val is None: return default
    if not isinstance(val, bool): raise CanvasValidationError(f"{key} must be a boolean", code="INVALID_SCHEMA")
    return val


def _req_canvas_id(args: ToolArgs) -> str:
    raw = args.get("canvasId")
    return validate_id(raw if isinstance(raw, str) else None, "canvas id")


def _assert_safe_dag_file(cwd: str, rel_parts: Sequence[str], label: str) -> Optional[str]:
    """Verify containment under <cwd>/.omo/dags without following symlinks; return realpath if file exists."""
    cwd_abs = os.path.abspath(cwd)
    cwd_real = os.path.realpath(cwd_abs)
    cur = cwd_abs
    for part in (".omo", "dags", *rel_parts):
        cur = os.path.join(cur, part)
        if os.path.islink(cur):
            raise CanvasValidationError(f"symlink rejected for {label}", code="INVALID_ID")
    if not os.path.isfile(cur):
        return None
    cur_real = os.path.realpath(cur)
    if os.path.commonpath([cwd_real, cur_real]) != cwd_real:
        raise CanvasValidationError(f"path escape rejected for {label}", code="INVALID_ID")
    return cur_real


def _load_run_summary(cwd: str, cid: str, canvas_doc: JsonMap) -> Optional[JsonMap]:
    path = _assert_safe_dag_file(cwd, (cid, "summary.json"), f"summary:{cid}")
    if path is None:
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
    except (OSError, ValueError):
        return None
    return project_dag_summary_to_canvas(canvas_doc, raw) if isinstance(raw, dict) else None


def _read_safe_json(path: str, parent_real: str, label: str, strict_symlink: bool) -> Optional[JsonMap]:
    if os.path.islink(path):
        if strict_symlink: raise CanvasValidationError(f"symlink rejected for {label}", code="INVALID_ID")
        return None
    if not os.path.isfile(path): return None
    path_real = os.path.realpath(path)
    if os.path.dirname(path_real) != parent_real: return None
    try:
        with open(path_real, "r", encoding="utf-8") as fh: data = json.load(fh)
    except (OSError, ValueError): return None
    return data if isinstance(data, dict) else None


def _collect_run_approvals(dags_dir: str, dags_real: str, filter_cid: Optional[str]) -> List[JsonMap]:
    runs_dir = os.path.join(dags_dir, "runs")
    if os.path.islink(runs_dir):
        raise CanvasValidationError("symlink rejected for .omo/dags/runs", code="INVALID_ID")
    if not os.path.isdir(runs_dir):
        return []
    runs_real = os.path.realpath(runs_dir)
    if os.path.commonpath([dags_real, runs_real]) != dags_real:
        raise CanvasValidationError("path escape rejected for .omo/dags/runs", code="INVALID_ID")
    items: List[JsonMap] = []
    now_ts = time.time()
    for entry in sorted(os.listdir(runs_dir)):
        if entry.startswith(".") or not entry.endswith(".json") or entry.endswith(".continuation.json"):
            continue
        stem = entry[:-5]
        data = _read_safe_json(os.path.join(runs_dir, entry), runs_real, f"run:{stem}", not filter_cid or filter_cid == stem)
        if data is None or str(data.get("status") or "").strip().lower() in ("superseded", "cancelled", "canceled"):
            continue
        pa = data.get("pending_approvals")
        if not isinstance(pa, dict):
            continue
        doc_key = str(data.get("key") or stem)
        doc_cid = str(data.get("canvasId") or doc_key)
        for cid_key, ch in sorted(pa.items()):
            if not isinstance(ch, dict) or str(ch.get("status") or "") != "pending" or ch.get("nonceConsumed") is True:
                continue
            exp = canvas_approval._parse_iso(ch.get("expiresAt"))
            if exp is not None and exp <= now_ts:
                continue
            wf_key = str(ch.get("workflowKey") or doc_key)
            item_cid = str(ch.get("canvasId") or doc_cid or wf_key)
            if filter_cid and filter_cid not in (stem, wf_key, item_cid):
                continue
            rec: JsonMap = dict(ch)
            rec.setdefault("challengeId", str(cid_key))
            rec.setdefault("canvasId", item_cid)
            rec.setdefault("workflowKey", wf_key)
            rec.setdefault("dagKey", wf_key)
            items.append(rec)
    return items


def _list_pending_approvals(cwd: str, canvas_id: Optional[str]) -> List[JsonMap]:
    cwd_abs = os.path.abspath(cwd)
    cwd_real = os.path.realpath(cwd_abs)
    omo_dir = os.path.join(cwd_abs, ".omo")
    dags_dir = os.path.join(omo_dir, "dags")
    if os.path.islink(omo_dir) or os.path.islink(dags_dir):
        raise CanvasValidationError("symlink rejected for .omo/dags", code="INVALID_ID")
    filter_cid = validate_id(canvas_id, "canvas id") if canvas_id else None
    if not os.path.isdir(dags_dir):
        return []
    dags_real = os.path.realpath(dags_dir)
    if os.path.commonpath([cwd_real, dags_real]) != cwd_real:
        raise CanvasValidationError("path escape rejected for .omo/dags", code="INVALID_ID")
    items = _collect_run_approvals(dags_dir, dags_real, filter_cid)
    for entry in sorted(os.listdir(dags_dir)):
        if entry.startswith(".") or entry == "runs":
            continue
        entry_dir = os.path.join(dags_dir, entry)
        if os.path.islink(entry_dir):
            if filter_cid and entry == filter_cid:
                raise CanvasValidationError(f"symlink rejected for paused approval: {entry}", code="INVALID_ID")
            continue
        if not os.path.isdir(entry_dir):
            continue
        entry_real = os.path.realpath(entry_dir)
        if os.path.commonpath([dags_real, entry_real]) != dags_real:
            continue
        data = _read_safe_json(os.path.join(entry_dir, "paused.json"), entry_real, f"paused approval: {entry}", bool(filter_cid and entry == filter_cid))
        if data is None:
            continue
        item_cid = str(data.get("canvasId") or data.get("key") or entry)
        if filter_cid and filter_cid not in (entry, item_cid):
            continue
        rec: JsonMap = dict(data)
        rec.setdefault("canvasId", item_cid)
        rec.setdefault("dagKey", entry)
        items.append(rec)
    return items


def _dispatch(name: str, args: ToolArgs) -> Dict[str, object]:  # noqa: OBJECT_OK
    cwd = _opt_str(args, "cwd", "") or os.getcwd()
    store = CanvasStore(cwd)
    if name == "canvas_list":
        return {"ok": True, "items": store.list_canvases()}
    if name == "canvas_get":
        cid = _req_canvas_id(args)
        session_id = _opt_str(args, "sessionId", "")
        res = store.get_canvas(cid, session_id=session_id)
        summary = _load_run_summary(store.cwd, cid, res["canvas"])
        return {"ok": True, "canvas": res["canvas"], "staged": res["staged"], "runSummary": summary}
    if name == "canvas_create":
        cid = _req_canvas_id(args)
        title = _opt_str(args, "title", "")
        template = _opt_str(args, "template", "default") or "default"
        nodes, edges = args.get("nodes"), args.get("edges")
        if nodes is not None and not isinstance(nodes, dict):
            raise CanvasValidationError("nodes must be an object", code="INVALID_SCHEMA")
        if edges is not None and not isinstance(edges, dict):
            raise CanvasValidationError("edges must be an object", code="INVALID_SCHEMA")
        doc = store.create_canvas(cid, title or cid, template=template, nodes=nodes, edges=edges)
        return {"ok": True, "canvas": doc}
    if name == "canvas_patch":
        cid = _req_canvas_id(args)
        base_rev = args.get("baseRev")
        if not isinstance(base_rev, int) or isinstance(base_rev, bool):
            raise CanvasValidationError("baseRev must be an integer", code="INVALID_SCHEMA")
        raw_ops = args["ops"] if ("ops" in args and args["ops"] is not None) else args.get("patch")
        if not isinstance(raw_ops, list):
            raise CanvasValidationError("ops must be a list", code="INVALID_SCHEMA")
        stage_only = _opt_bool(args, "stageOnly", False)
        source = _opt_str(args, "source", "agent") or "agent"
        session_id = _opt_str(args, "sessionId", "default") or "default"
        summary = _opt_str(args, "summary", "")
        res = store.patch_canvas(cid, base_rev, raw_ops, stage_only=stage_only, source=source, session_id=session_id, summary=summary)
        return {"ok": True, **res}
    if name == "canvas_compile_dag":
        cid = _req_canvas_id(args)
        pure_dag = _opt_bool(args, "pureDag", False)
        doc = store.get_canvas(cid)["canvas"]
        compiled = compile_canvas(doc, allow_approval_gates=False)
        out: Dict[str, object] = {"ok": True, "compiled": compiled}  # noqa: OBJECT_OK
        if pure_dag:
            out["pureDagSpec"] = to_pure_dag_spec(doc)
        return out
    if name == "canvas_pending_approvals":
        raw_cid = _opt_str(args, "canvasId", "")
        return {"ok": True, "items": _list_pending_approvals(store.cwd, raw_cid or None)}
    raise CanvasValidationError(f"Unknown tool: {name}", code="UNKNOWN_TOOL")


def _handle_call(name: str, args: ToolArgs, _conv_id: str = "") -> Tuple[bool, Dict[str, object]]:  # noqa: OBJECT_OK
    try:
        return False, _dispatch(name, args)
    except CanvasValidationError as exc:
        return True, {"ok": False, "code": exc.code, "error": str(exc)}


def main() -> None:
    """Serve JSON-RPC 2.0 MCP requests over stdio."""
    rpc.serve_stdio("omo-native-canvas", "1.0.0", TOOLS, _handle_call)


if __name__ == "__main__":
    main()
