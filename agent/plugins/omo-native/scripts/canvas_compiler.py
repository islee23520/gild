#!/usr/bin/env python3
"""Clean-room compiler from gild-canvas-v1 graphs to executable waves and pure DAG specs."""
from __future__ import annotations

import ast
import copy
import datetime
import os
import sys
from typing import Dict, Final, List, Mapping, Optional, Set, Tuple

_SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

from canvas_schema import CanvasValidationError, JsonMap, JsonVal, validate_canvas_doc  # noqa: E402

LLM_NODE_KINDS: Final[Tuple[str, ...]] = ("agent", "hc_lane", "swarm_group")
EXEC_NODE_KINDS: Final[Tuple[str, ...]] = ("agent", "hc_lane", "swarm_group", "branch", "join")
VALID_WORKSPACES: Final[Tuple[str, ...]] = ("inherit", "branch", "share")
SAFE_EXPR_FUNCS: Final[Dict[str, int]] = {"len": 1, "bool": 1, "str": 1, "contains": 2}
_MAX_EXPR_LEN: Final[int] = 512
_ALLOWED_CMP_OPS = (ast.Eq, ast.NotEq, ast.Lt, ast.LtE, ast.Gt, ast.GtE, ast.In, ast.NotIn)
_ALLOWED_STATUSES: Final[Set[str]] = {"pending", "running", "completed", "failed", "paused", "skipped"}
_AST_INDEX = getattr(ast, "Index", None)


class CanvasCompileError(CanvasValidationError):
    """Structured error raised when lowering a canvas graph fails."""

    def __init__(self, message: str, code: str = "COMPILE_ERROR") -> None:
        super().__init__(message, code=code)


def _fail_expr(message: str) -> None:
    raise CanvasCompileError(message, code="INVALID_BRANCH_EXPR")


def _validate_ast_node(node: ast.AST) -> None:
    if isinstance(node, ast.Expression):
        _validate_ast_node(node.body)
    elif isinstance(node, ast.Constant):
        if not isinstance(node.value, (type(None), bool, int, float, str)):
            _fail_expr(f"unsupported literal type: {type(node.value).__name__}")
    elif isinstance(node, ast.Name):
        if not isinstance(node.ctx, ast.Load) or node.id.startswith("_"):
            _fail_expr(f"disallowed identifier in branch expression: {node.id!r}")
    elif isinstance(node, ast.Attribute):
        if not isinstance(node.ctx, ast.Load) or node.attr.startswith("_"):
            _fail_expr(f"disallowed attribute access: {node.attr!r}")
        _validate_ast_node(node.value)
    elif isinstance(node, ast.Subscript):
        if not isinstance(node.ctx, ast.Load):
            _fail_expr("disallowed subscript context")
        _validate_ast_node(node.value)
        sl = node.slice.value if (_AST_INDEX is not None and isinstance(node.slice, _AST_INDEX)) else node.slice
        if isinstance(sl, ast.Slice):
            _fail_expr("slicing is not allowed in branch expressions")
        _validate_ast_node(sl)
    elif isinstance(node, (ast.List, ast.Tuple)):
        if not isinstance(node.ctx, ast.Load):
            _fail_expr("disallowed collection context")
        for elt in node.elts:
            _validate_ast_node(elt)
    elif isinstance(node, ast.BoolOp) and isinstance(node.op, (ast.And, ast.Or)):
        for val in node.values:
            _validate_ast_node(val)
    elif isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.Not, ast.UAdd, ast.USub)):
        _validate_ast_node(node.operand)
    elif isinstance(node, ast.Compare):
        _validate_ast_node(node.left)
        for op, comp in zip(node.ops, node.comparators):
            if not isinstance(op, _ALLOWED_CMP_OPS):
                _fail_expr(f"unsupported comparison operator: {type(op).__name__}")
            _validate_ast_node(comp)
    elif isinstance(node, ast.Call):
        if not isinstance(node.func, ast.Name) or node.func.id not in SAFE_EXPR_FUNCS:
            _fail_expr("function call not allowed in branch expression")
        if node.keywords or any(isinstance(a, ast.Starred) for a in node.args):
            _fail_expr("keyword or starred arguments not allowed in branch expression")
        if len(node.args) != SAFE_EXPR_FUNCS[node.func.id]:
            _fail_expr(f"function {node.func.id} expects {SAFE_EXPR_FUNCS[node.func.id]} argument(s)")
        for arg in node.args:
            _validate_ast_node(arg)
    else:
        _fail_expr(f"unsupported AST construct in branch expression: {type(node).__name__}")


def validate_branch_expr(expr: str) -> ast.Expression:
    """Parse and strictly validate a safe AST predicate expression without ever calling eval()."""
    if not isinstance(expr, str) or not expr.strip():
        _fail_expr("branch expression must be a non-empty string")
    raw = expr.strip()
    if len(raw) > _MAX_EXPR_LEN:
        _fail_expr("branch expression exceeds maximum length")
    try:
        tree = ast.parse(raw, mode="eval")
    except SyntaxError as exc:
        raise CanvasCompileError(f"invalid branch expression syntax: {exc.msg}", code="INVALID_BRANCH_EXPR") from exc
    _validate_ast_node(tree)
    return tree


def _approval_policy(node: Mapping[str, JsonVal], cfg: Mapping[str, JsonVal]) -> Optional[JsonMap]:
    raw = node.get("approvalPolicy") if isinstance(node.get("approvalPolicy"), Mapping) else cfg.get("approvalPolicy")
    return copy.deepcopy(dict(raw)) if isinstance(raw, Mapping) else None


def _extract_trigger(triggers: List[Tuple[str, Mapping[str, JsonVal]]]) -> Optional[JsonMap]:
    if not triggers:
        return None
    tid, trig = triggers[0]
    cfg = trig.get("config") if isinstance(trig.get("config"), Mapping) else {}
    meta: JsonMap = {"id": tid, "type": str(cfg.get("triggerType") or cfg.get("type") or "manual"), "cron": cfg.get("cron"), "hook": cfg.get("hook"), "targetMachine": cfg.get("targetMachine"), "remoteCwd": cfg.get("remoteCwd")}
    if cfg.get("tz") is not None:
        meta["tz"] = str(cfg["tz"])
    return meta


def _extract_members(node: Mapping[str, JsonVal], cfg: Mapping[str, JsonVal], nid: str) -> Optional[int]:
    raw = cfg.get("members") if "members" in cfg else (cfg.get("workers") if "workers" in cfg else node.get("members"))
    if raw is None:
        return None
    if not isinstance(raw, int) or isinstance(raw, bool) or not (1 <= raw <= 16):
        raise CanvasCompileError(f"invalid members count for {nid}: {raw!r}", code="INVALID_SCHEMA")
    return raw


def _lower_exec_node(nid: str, node: Mapping[str, JsonVal], deps: List[str], in_edges: List[JsonMap], allow_approval_gates: bool) -> JsonMap:
    kind = str(node["kind"])
    cfg = node.get("config") if isinstance(node.get("config"), Mapping) else {}
    prompt = str(cfg.get("prompt") if cfg.get("prompt") is not None else (node.get("prompt") or "")).strip()
    if kind in LLM_NODE_KINDS and not prompt:
        raise CanvasCompileError(f"missing prompt for {kind} node: {nid}", code="MISSING_PROMPT")
    workspace = str(cfg.get("workspace") or node.get("workspace") or "inherit").strip() or "inherit"
    if workspace not in VALID_WORKSPACES:
        raise CanvasCompileError(f"invalid workspace for {nid}: {workspace!r}", code="INVALID_SCHEMA")
    lowered: JsonMap = {"id": nid, "kind": kind, "mode": kind, "label": str(node.get("label") or nid), "teammateId": str(node.get("teammateId") or ""), "category": str(cfg.get("category") or node.get("category") or "quick").strip() or "quick", "prompt": prompt, "workspace": workspace, "channel": str(cfg.get("channel") or node.get("channel") or "").strip(), "members": _extract_members(node, cfg, nid), "verifier": bool(cfg.get("verifier") or node.get("verifier") or False), "dependsOn": sorted(set(deps)), "inEdges": in_edges}
    if kind == "branch":
        raw_expr = cfg.get("branchExpr") if cfg.get("branchExpr") is not None else (cfg.get("expression") if cfg.get("expression") is not None else node.get("branchExpr"))
        expr = str(raw_expr or "").strip()
        validate_branch_expr(expr)
        lowered["branchExpr"] = expr
    ap = _approval_policy(node, cfg)
    if allow_approval_gates and ap is not None:
        lowered["approvalPolicy"] = ap
    return lowered


def compile_canvas(doc: Mapping[str, JsonVal], allow_approval_gates: bool = True) -> JsonMap:
    """Validate and lower a gild-canvas-v1 graph into topologically ordered executable waves."""
    try:
        validated = validate_canvas_doc(doc)
    except CanvasValidationError as exc:
        if exc.code == "CYCLE_DETECTED":
            raise CanvasCompileError(str(exc), code="CYCLE_DETECTED") from exc
        raise
    nodes_map, edges_map = validated["nodes"], validated["edges"]
    triggers: List[Tuple[str, Mapping[str, JsonVal]]] = []
    exec_raw: Dict[str, Mapping[str, JsonVal]] = {}
    for nid in sorted(nodes_map.keys()):
        node = nodes_map[nid]
        kind = str(node["kind"])
        cfg = node.get("config") if isinstance(node.get("config"), Mapping) else {}
        ap = _approval_policy(node, cfg)
        if not allow_approval_gates and (kind == "approval_gate" or (ap is not None and ap.get("required") is True)):
            raise CanvasCompileError("approval_gate requires Phase 4 executor", code="UNSUPPORTED_IN_PHASE")
        if kind == "note":
            continue
        if kind == "trigger":
            triggers.append((nid, node))
            continue
        exec_raw[nid] = node
    if not exec_raw:
        raise CanvasCompileError("canvas contains no executable nodes", code="EMPTY_EXECUTABLE_GRAPH")

    deps_map: Dict[str, List[str]] = {nid: [] for nid in exec_raw}
    in_edges_map: Dict[str, List[JsonMap]] = {nid: [] for nid in exec_raw}
    for eid in sorted(edges_map.keys()):
        edge = edges_map[eid]
        snid, dnid = str(edge["from"]["nodeId"]), str(edge["to"]["nodeId"])
        if snid in exec_raw and dnid in exec_raw:
            deps_map[dnid].append(snid)
            in_edges_map[dnid].append({"from": snid, "semantic": str(edge.get("semantic") or "flow"), "label": str(edge.get("label") or "")})

    pending: Dict[str, JsonMap] = {nid: _lower_exec_node(nid, node, deps_map[nid], in_edges_map[nid], allow_approval_gates) for nid, node in exec_raw.items()}
    ordered_nodes: List[JsonMap] = []
    waves: List[List[str]] = []
    while pending:
        ready = sorted(nid for nid, n in pending.items() if not (set(n["dependsOn"]) & pending.keys()))
        if not ready:
            raise CanvasCompileError(f"cycle detected in executable graph: {sorted(pending)}", code="CYCLE_DETECTED")
        waves.append(ready)
        ordered_nodes.extend(pending.pop(nid) for nid in ready)

    has_swarm = any(n["mode"] == "swarm_group" for n in ordered_nodes)
    has_non_swarm = any(n["mode"] != "swarm_group" for n in ordered_nodes)
    graph_kind = "hybrid" if (has_swarm and has_non_swarm) else ("swarm" if has_swarm else "dag")
    return {"ok": True, "key": str(validated["id"]), "title": str(validated.get("title") or validated["id"]), "kind": graph_kind, "canvasRev": int(validated["rev"]), "trigger": _extract_trigger(triggers), "nodes": ordered_nodes, "waves": waves}


def to_pure_dag_spec(doc: Mapping[str, JsonVal]) -> JsonMap:
    """Lower a pure LLM canvas graph into a dag_run.waves()-compatible spec."""
    compiled = compile_canvas(doc, allow_approval_gates=True)
    pure_nodes: List[JsonMap] = []
    for node in compiled["nodes"]:
        kind, ap = str(node["kind"]), node.get("approvalPolicy")
        if kind not in LLM_NODE_KINDS or (isinstance(ap, Mapping) and ap.get("required") is True):
            raise CanvasCompileError(f"node {node['id']} ({kind}) is unsupported in pure DAG; use canvas_eval.launch_canvas()", code="UNSUPPORTED_IN_PURE_DAG")
        entry: JsonMap = {"id": str(node["id"]), "prompt": str(node["prompt"]), "category": str(node["category"]), "workspace": str(node["workspace"]), "mode": str(node["mode"]), "dependsOn": list(node["dependsOn"])}
        if node.get("channel"):
            entry["channel"] = str(node["channel"])
        if isinstance(node.get("members"), int):
            entry["members"] = int(node["members"])
        if node.get("verifier"):
            entry["verifier"] = True
        pure_nodes.append(entry)
    return {"key": compiled["key"], "kind": compiled["kind"], "nodes": pure_nodes}


def _node_elapsed(entry: Mapping[str, JsonVal]) -> Optional[float]:
    raw = entry.get("elapsed_seconds")
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return round(max(0.0, float(raw)), 3)
    s_at, c_at = entry.get("started_at"), entry.get("completed_at")
    if isinstance(s_at, str) and isinstance(c_at, str):
        try:
            t0 = datetime.datetime.fromisoformat(s_at.replace("Z", "+00:00"))
            t1 = datetime.datetime.fromisoformat(c_at.replace("Z", "+00:00"))
            return round(max(0.0, (t1 - t0).total_seconds()), 3)
        except ValueError:
            return None
    return None


def project_dag_summary_to_canvas(doc: Mapping[str, JsonVal], run_summary: Mapping[str, JsonVal]) -> JsonMap:
    """Project DagCache.summary() node statuses, counts, and board_tail onto canvas node IDs."""
    canvas_nodes = doc.get("nodes") if isinstance(doc.get("nodes"), Mapping) else {}
    run_nodes = run_summary.get("nodes") if isinstance(run_summary.get("nodes"), Mapping) else {}
    projected: Dict[str, JsonMap] = {}
    counts: Dict[str, int] = {"total": 0, "completed": 0, "running": 0, "pending": 0, "failed": 0, "paused": 0, "skipped": 0}
    for nid, cnode in canvas_nodes.items():
        ckind = str(cnode.get("kind") or "") if isinstance(cnode, Mapping) else ""
        rentry = run_nodes.get(nid)
        if ckind in ("note", "trigger") and not isinstance(rentry, Mapping):
            continue
        if isinstance(rentry, Mapping):
            raw_st = str(rentry.get("status") or "pending").strip().lower()
            st = raw_st if raw_st in _ALLOWED_STATUSES else "pending"
            item: JsonMap = {"status": st, "pauseReason": rentry.get("pauseReason"), "pendingApprovalId": rentry.get("pendingApprovalId"), "elapsed_seconds": _node_elapsed(rentry), "cached": bool(rentry.get("cached", False)), "model": str(rentry.get("model") or ""), "route": str(rentry.get("route") or ""), "error": rentry.get("error")}
        else:
            st, item = "pending", {"status": "pending", "pauseReason": None, "pendingApprovalId": None, "elapsed_seconds": None, "cached": False, "model": "", "route": "", "error": None}
        projected[str(nid)] = item
        counts["total"] += 1
        counts[st] += 1

    raw_counts = run_summary.get("counts") if isinstance(run_summary.get("counts"), Mapping) else None
    board_tail = list(run_summary.get("board_tail") or []) if isinstance(run_summary.get("board_tail"), list) else []
    budget = dict(run_summary.get("budget")) if isinstance(run_summary.get("budget"), Mapping) else {}
    return {"canvasId": str(doc.get("id") or ""), "canvasRev": doc.get("rev", 0), "key": str(run_summary.get("key") or doc.get("id") or ""), "status": str(run_summary.get("status") or "pending"), "pauseReason": run_summary.get("pauseReason"), "pendingApprovalId": run_summary.get("pendingApprovalId"), "phase": str(run_summary.get("phase") or ""), "counts": dict(raw_counts) if raw_counts is not None else counts, "board_tail": board_tail, "budget": budget, "nodes": projected}
