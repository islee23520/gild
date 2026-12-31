#!/usr/bin/env python3
"""Clean-room gild-canvas-v1 schema validator, RFC 6902 patcher, and template builders."""
from __future__ import annotations

import copy
import math
import re
from collections import deque
from typing import Deque, Dict, Final, List, Mapping, Optional, Pattern, Sequence, Set, Tuple, Union

JsonVal = Union[None, bool, int, float, str, list, dict]
JsonMap = Dict[str, JsonVal]

SCHEMA_VERSION: Final[str] = "gild-canvas-v1"
VALID_NODE_KINDS: Final[Tuple[str, ...]] = ("trigger", "agent", "hc_lane", "swarm_group", "branch", "join", "approval_gate", "note")
VALID_DATA_TYPES: Final[Tuple[str, ...]] = ("json", "text", "diff", "artifact", "signal", "any")
VALID_EDGE_SEMANTICS: Final[Tuple[str, ...]] = ("flow", "branch_true", "branch_false", "fan_out", "join", "approval_gate", "error")
VALID_MODES: Final[Tuple[str, ...]] = ("hybrid", "dag", "swarm")
VALID_TEAMMATES: Final[Tuple[str, ...]] = ("sora", "mina", "yuna", "haeun", "taemin", "sion", "juno", "leo", "owner")
VALID_ID_RE: Final[Pattern[str]] = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$")
_UNSAFE_TOKENS: Final[Set[str]] = {"__proto__", "constructor", "prototype"}
_BAD_TILDE_RE: Final[Pattern[str]] = re.compile(r"~(?![01])")
_ARRAY_INDEX_RE: Final[Pattern[str]] = re.compile(r"^(?:0|[1-9][0-9]*)$")


class CanvasValidationError(ValueError):
    """Structured error raised for invalid gild-canvas-v1 documents, patches, or state."""

    def __init__(self, message: str, code: str = "INVALID_SCHEMA") -> None:
        super().__init__(message)
        self.code = code


def _check(cond: bool, message: str, code: str = "INVALID_SCHEMA") -> None:
    if not cond: raise CanvasValidationError(message, code=code)


def validate_id(value: JsonVal, label: str = "id") -> str:
    _check(isinstance(value, str) and bool(VALID_ID_RE.match(value)), f"invalid {label}: {value!r}", "INVALID_ID")
    return str(value)


def _is_num(value: JsonVal) -> bool: return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _validate_ports(raw: JsonVal, node_id: str, side: str) -> Dict[str, str]:
    if raw is None: return {}
    _check(isinstance(raw, list), f"node {node_id} {side} must be a list", "INVALID_PORT")
    out: Dict[str, str] = {}
    for item in raw:
        _check(isinstance(item, Mapping), f"node {node_id} {side} entry must be an object", "INVALID_PORT")
        pid, name, dtype = item.get("id"), item.get("name"), item.get("dataType")
        _check(isinstance(pid, str) and bool(VALID_ID_RE.match(pid)), f"node {node_id} invalid port id: {pid!r}", "INVALID_PORT")
        _check(isinstance(name, str) and bool(name.strip()), f"node {node_id} port {pid} requires non-empty name", "INVALID_PORT")
        _check(isinstance(dtype, str) and dtype in VALID_DATA_TYPES, f"node {node_id} port {pid} invalid dataType: {dtype!r}", "INVALID_PORT")
        _check(str(pid) not in out, f"node {node_id} duplicate {side} port: {pid}", "INVALID_PORT")
        out[str(pid)] = str(dtype)
    return out


def _validate_optional_meta(doc: Mapping[str, JsonVal]) -> None:
    mode, vp, sel = doc.get("mode"), doc.get("viewport"), doc.get("selection")
    _check(mode is None or mode in VALID_MODES, f"invalid mode: {mode!r}")
    if vp is not None:
        _check(isinstance(vp, Mapping) and all(_is_num(vp[k]) for k in ("x", "y", "zoom") if k in vp), "invalid viewport")
        _check("zoom" not in vp or float(vp["zoom"]) > 0, "viewport.zoom must be positive")
    if sel is not None:
        _check(isinstance(sel, Mapping), "selection must be an object")
        for key in ("nodeIds", "edgeIds"):
            val = sel.get(key)
            _check(val is None or (isinstance(val, list) and all(isinstance(x, str) for x in val)), f"selection.{key} must be string list")


def validate_canvas_doc(doc: Mapping[str, JsonVal]) -> JsonMap:
    """Validate a gild-canvas-v1 graph, port types, and forward acyclicity."""
    _check(isinstance(doc, Mapping) and doc.get("schemaVersion") == SCHEMA_VERSION, f"schemaVersion must be {SCHEMA_VERSION!r}")
    validate_id(doc.get("id"), "canvas id")
    rev = doc.get("rev")
    _check(isinstance(rev, int) and not isinstance(rev, bool) and rev >= 0, "rev must be a non-negative integer")
    _validate_optional_meta(doc)
    nodes, edges = doc.get("nodes"), doc.get("edges")
    _check(isinstance(nodes, Mapping) and isinstance(edges, Mapping), "nodes and edges must be objects")

    node_in, node_out, node_kinds = {}, {}, {}  # type: Dict[str, Dict[str, str]], Dict[str, Dict[str, str]], Dict[str, str]
    for nkey, node in nodes.items():
        validate_id(nkey, "node id")
        _check(isinstance(node, Mapping), f"node {nkey} must be an object")
        _check(node.get("id") == nkey, f"node key {nkey!r} != node.id {node.get('id')!r}", "INVALID_ID")
        kind, pos, tm = node.get("kind"), node.get("position"), node.get("teammateId")
        _check(isinstance(kind, str) and kind in VALID_NODE_KINDS, f"invalid node kind: {kind!r}", "INVALID_NODE_KIND")
        _check(isinstance(pos, Mapping) and _is_num(pos.get("x")) and _is_num(pos.get("y")), f"node {nkey} requires numeric position")
        _check(tm is None or tm == "" or tm in VALID_TEAMMATES, f"node {nkey} invalid teammateId: {tm!r}")
        node_in[nkey], node_out[nkey], node_kinds[nkey] = _validate_ports(node.get("inputs"), nkey, "inputs"), _validate_ports(node.get("outputs"), nkey, "outputs"), str(kind)

    exec_nodes: Set[str] = {nid for nid, kind in node_kinds.items() if kind != "note"}
    adj: Dict[str, List[str]] = {nid: [] for nid in exec_nodes}
    indeg: Dict[str, int] = {nid: 0 for nid in exec_nodes}
    for ekey, edge in edges.items():
        validate_id(ekey, "edge id")
        _check(isinstance(edge, Mapping), f"edge {ekey} must be an object", "INVALID_EDGE")
        _check(edge.get("id") == ekey, f"edge key {ekey!r} != edge.id {edge.get('id')!r}", "INVALID_ID")
        sem, src, dst = edge.get("semantic", "flow"), edge.get("from"), edge.get("to")
        _check(isinstance(sem, str) and sem in VALID_EDGE_SEMANTICS, f"edge {ekey} invalid semantic: {sem!r}", "INVALID_EDGE")
        _check(isinstance(src, Mapping) and isinstance(dst, Mapping), f"edge {ekey} requires from and to objects", "INVALID_EDGE")
        snid, spid, dnid, dpid = src.get("nodeId"), src.get("portId"), dst.get("nodeId"), dst.get("portId")
        _check(all(isinstance(v, str) for v in (snid, spid, dnid, dpid)), f"edge {ekey} invalid endpoints", "INVALID_EDGE")
        _check(snid in node_out and dnid in node_in, f"edge {ekey} references unknown node", "INVALID_EDGE")
        _check(spid in node_out[str(snid)] and dpid in node_in[str(dnid)], f"edge {ekey} references unknown port", "INVALID_EDGE")
        sdt, ddt = node_out[str(snid)][str(spid)], node_in[str(dnid)][str(dpid)]
        _check(sdt == ddt or sdt == "any" or ddt == "any", f"edge {ekey} port type mismatch: {sdt} -> {ddt}", "PORT_TYPE_MISMATCH")
        if sem != "feedback" and str(snid) in exec_nodes and str(dnid) in exec_nodes:
            adj[str(snid)].append(str(dnid))
            indeg[str(dnid)] += 1

    queue: Deque[str] = deque(nid for nid, deg in indeg.items() if deg == 0)
    visited = 0
    while queue:
        cur = queue.popleft()
        visited += 1
        for nxt in adj[cur]:
            indeg[nxt] -= 1
            if indeg[nxt] == 0: queue.append(nxt)
    _check(visited == len(exec_nodes), "directed cycle detected in canvas graph", "CYCLE_DETECTED")
    return copy.deepcopy(dict(doc))


def _parse_pointer(ptr: JsonVal) -> List[str]:
    _check(isinstance(ptr, str), f"JSON pointer must be a string: {ptr!r}")
    if ptr == "": return []
    _check(str(ptr).startswith("/"), f"JSON pointer must start with '/': {ptr!r}")
    tokens: List[str] = []
    for raw in str(ptr)[1:].split("/"):
        _check(not _BAD_TILDE_RE.search(raw), f"invalid RFC 6901 escape in pointer: {ptr!r}")
        tok = raw.replace("~1", "/").replace("~0", "~")
        _check(tok not in _UNSAFE_TOKENS, f"unsafe JSON pointer token: {tok!r}")
        tokens.append(tok)
    return tokens


def _join_pointer(tokens: Sequence[str]) -> str: return "".join("/" + tok.replace("~", "~0").replace("/", "~1") for tok in tokens)


def _list_idx(tok: str, length: int, allow_end: bool) -> int:
    if tok == "-":
        _check(allow_end, "'-' index is only valid for add")
        return length
    _check(bool(_ARRAY_INDEX_RE.match(tok)), f"invalid array index: {tok!r}")
    idx = int(tok)
    _check(0 <= idx <= (length if allow_end else length - 1), f"array index out of range: {idx}")
    return idx


def _json_equal(left: JsonVal, right: JsonVal) -> bool:
    if isinstance(left, bool) != isinstance(right, bool): return False
    if isinstance(left, dict) and isinstance(right, dict): return left.keys() == right.keys() and all(_json_equal(left[k], right[k]) for k in left)
    if isinstance(left, list) and isinstance(right, list): return len(left) == len(right) and all(_json_equal(a, b) for a, b in zip(left, right))
    if isinstance(left, (int, float)) and isinstance(right, (int, float)): return left == right
    return type(left) is type(right) and left == right


def _get_at(root: JsonVal, tokens: Sequence[str]) -> Tuple[bool, JsonVal]:
    cur: JsonVal = root
    for tok in tokens:
        if isinstance(cur, dict) and tok in cur: cur = cur[tok]
        elif isinstance(cur, list) and _ARRAY_INDEX_RE.match(tok) and 0 <= int(tok) < len(cur): cur = cur[int(tok)]
        else: return False, None
    return True, cur


def _resolve_parent(root: JsonVal, tokens: Sequence[str]) -> Tuple[Union[JsonMap, List[JsonVal]], str]:
    ok, parent = _get_at(root, tokens[:-1])
    _check(ok and isinstance(parent, (dict, list)), f"missing parent for pointer {_join_pointer(tokens)!r}")
    return parent, tokens[-1]


def _apply_add(cur: JsonVal, tokens: Sequence[str], val: JsonVal) -> Tuple[JsonVal, List[JsonMap]]:
    if not tokens: return copy.deepcopy(val), [{"op": "replace", "path": "", "value": copy.deepcopy(cur)}]
    parent, leaf = _resolve_parent(cur, tokens)
    if isinstance(parent, dict):
        existed, old = leaf in parent, copy.deepcopy(parent.get(leaf))
        parent[leaf] = copy.deepcopy(val)
        return cur, [{"op": "replace", "path": _join_pointer(tokens), "value": old} if existed else {"op": "remove", "path": _join_pointer(tokens)}]
    idx = _list_idx(leaf, len(parent), allow_end=True)
    parent.insert(idx, copy.deepcopy(val))
    return cur, [{"op": "remove", "path": _join_pointer(list(tokens[:-1]) + [str(idx)])}]


def _apply_remove(cur: JsonVal, tokens: Sequence[str]) -> Tuple[JsonVal, JsonVal, List[JsonMap]]:
    _check(bool(tokens), "cannot remove document root")
    parent, leaf = _resolve_parent(cur, tokens)
    path = _join_pointer(tokens)
    if isinstance(parent, dict):
        _check(leaf in parent, f"missing path for remove: {path}")
        old = parent.pop(leaf)
    else: old = parent.pop(_list_idx(leaf, len(parent), allow_end=False))
    return cur, old, [{"op": "add", "path": path, "value": copy.deepcopy(old)}]


def apply_rfc6902_patch(doc: Mapping[str, JsonVal], ops: Sequence[Mapping[str, JsonVal]]) -> Tuple[JsonMap, List[JsonMap]]:
    """Apply an RFC 6902 patch and return (patched_doc, exact_inverse_ops)."""
    _check(isinstance(doc, Mapping) and isinstance(ops, Sequence) and not isinstance(ops, (str, bytes)), "patch requires mapping doc and op sequence")
    cur: JsonVal = copy.deepcopy(dict(doc))
    step_inverses: List[List[JsonMap]] = []
    for raw in ops:
        _check(isinstance(raw, Mapping), "each patch op must be an object")
        op, tokens = raw.get("op"), _parse_pointer(raw.get("path"))
        if op == "add":
            _check("value" in raw, "add op requires value")
            cur, inv = _apply_add(cur, tokens, raw["value"])
        elif op == "remove": cur, _, inv = _apply_remove(cur, tokens)
        elif op == "replace":
            _check("value" in raw, "replace op requires value")
            if not tokens: inv, cur = [{"op": "replace", "path": "", "value": copy.deepcopy(cur)}], copy.deepcopy(raw["value"])
            else:
                parent, leaf = _resolve_parent(cur, tokens)
                if isinstance(parent, dict):
                    _check(leaf in parent, f"missing path for replace: {_join_pointer(tokens)}")
                    old, parent[leaf] = copy.deepcopy(parent[leaf]), copy.deepcopy(raw["value"])
                else:
                    idx = _list_idx(leaf, len(parent), allow_end=False)
                    old, parent[idx] = copy.deepcopy(parent[idx]), copy.deepcopy(raw["value"])
                inv = [{"op": "replace", "path": _join_pointer(tokens), "value": old}]
        elif op == "move":
            src_tokens = _parse_pointer(raw.get("from"))
            _check(not (len(src_tokens) < len(tokens) and tokens[: len(src_tokens)] == src_tokens), "move 'from' cannot prefix 'path'")
            cur, moved, inv_rm = _apply_remove(cur, src_tokens)
            cur, inv_add = _apply_add(cur, tokens, moved)
            inv = inv_add + inv_rm
        elif op == "copy":
            ok, found = _get_at(cur, _parse_pointer(raw.get("from")))
            _check(ok, "copy 'from' path not found")
            cur, inv = _apply_add(cur, tokens, found)
        elif op == "test":
            _check("value" in raw, "test op requires value")
            ok, found = _get_at(cur, tokens)
            _check(ok and _json_equal(found, raw["value"]), f"RFC 6902 test failed at {_join_pointer(tokens)!r}", "PATCH_TEST_FAILED")
            inv = []
        else: raise CanvasValidationError(f"unsupported patch op: {op!r}", code="INVALID_SCHEMA")
        step_inverses.append(inv)
    _check(isinstance(cur, dict), "patched document root must remain an object")
    return cur, [item for grp in reversed(step_inverses) for item in grp]


def _pt(pid: str, name: str, dtype: str) -> JsonMap: return {"id": pid, "name": name, "dataType": dtype}
def _ed(eid: str, sn: str, sp: str, dn: str, dp: str, sem: str = "flow") -> JsonMap: return {"id": eid, "semantic": sem, "from": {"nodeId": sn, "portId": sp}, "to": {"nodeId": dn, "portId": dp}}


def _nd(nid: str, kind: str, label: str, x: int, y: int, ins: List[JsonMap], outs: List[JsonMap], tm: Optional[str] = None, cfg: Optional[JsonMap] = None) -> JsonMap:
    return {"id": nid, "kind": kind, "label": label, "position": {"x": x, "y": y}, "inputs": ins, "outputs": outs, "config": cfg or {}, **({"teammateId": tm} if tm else {})}


def make_template_canvas(canvas_id: str, title: str, template: str = "default") -> JsonMap:
    """Create a validated starter gild-canvas-v1 graph from a named template."""
    cid, tpl, mode = validate_id(canvas_id, "canvas id"), str(template or "default").strip().lower(), "dag"
    if tpl == "default":
        nlist = [_nd("trig_start", "trigger", "Start", 80, 160, [], [_pt("out", "Out", "signal")], cfg={"triggerType": "manual"}), _nd("agent_main", "agent", "Main Agent", 360, 160, [_pt("in", "In", "any")], [_pt("out", "Out", "json")], "sora", {"prompt": "Execute workflow task and return JSON."})]
        elist = [_ed("e_start_main", "trig_start", "out", "agent_main", "in")]
    elif tpl == "branch-join":
        nlist = [_nd("trig_start", "trigger", "Start", 60, 200, [], [_pt("out", "Out", "signal")], cfg={"triggerType": "manual"}), _nd("agent_plan", "agent", "Planner", 300, 200, [_pt("in", "In", "any")], [_pt("out", "Out", "json")], "sora", {"prompt": "Analyze task and return {ok: bool, plan: str}."}), _nd("branch_check", "branch", "Check OK", 560, 200, [_pt("in", "In", "json")], [_pt("true", "True", "json"), _pt("false", "False", "json")], cfg={"expression": "input.ok == true"}), _nd("agent_true", "agent", "Builder", 820, 100, [_pt("in", "In", "json")], [_pt("out", "Out", "json")], "mina", {"prompt": "Implement approved plan."}), _nd("agent_false", "agent", "Debugger", 820, 300, [_pt("in", "In", "json")], [_pt("out", "Out", "json")], "yuna", {"prompt": "Diagnose issue and suggest fix."}), _nd("join_merge", "join", "Merge", 1100, 200, [_pt("in_true", "True", "json"), _pt("in_false", "False", "json")], [_pt("out", "Out", "json")], cfg={"strategy": "merge"}), _nd("note_overview", "note", "Overview", 300, 40, [], [], cfg={"text": "Branch and join workflow fixture."})]
        elist = [_ed("e_trig_plan", "trig_start", "out", "agent_plan", "in"), _ed("e_plan_branch", "agent_plan", "out", "branch_check", "in"), _ed("e_branch_true", "branch_check", "true", "agent_true", "in", "branch_true"), _ed("e_branch_false", "branch_check", "false", "agent_false", "in", "branch_false"), _ed("e_true_join", "agent_true", "out", "join_merge", "in_true", "join"), _ed("e_false_join", "agent_false", "out", "join_merge", "in_false", "join")]
    elif tpl == "hybrid-swarm":
        mode = "hybrid"
        nlist = [_nd("trig_start", "trigger", "Start", 60, 180, [], [_pt("out", "Out", "signal")], cfg={"triggerType": "manual"}), _nd("agent_arch", "agent", "Architect", 320, 180, [_pt("in", "In", "any")], [_pt("out", "Out", "json")], "sora", {"prompt": "Decompose task for swarm workers."}), _nd("swarm_workers", "swarm_group", "Swarm", 620, 180, [_pt("in", "In", "json")], [_pt("out", "Out", "diff")], "mina", {"prompt": "Execute parallel worker tasks.", "workers": 3}), _nd("agent_verify", "agent", "Verifier", 920, 180, [_pt("in", "In", "diff")], [_pt("out", "Out", "json")], "taemin", {"prompt": "Verify combined diff and report status."})]
        elist = [_ed("e_trig_arch", "trig_start", "out", "agent_arch", "in"), _ed("e_arch_swarm", "agent_arch", "out", "swarm_workers", "in", "fan_out"), _ed("e_swarm_verify", "swarm_workers", "out", "agent_verify", "in", "join")]
    elif tpl == "cron-branch":
        nlist = [_nd("trig_cron", "trigger", "Schedule", 60, 200, [], [_pt("out", "Out", "signal")], cfg={"triggerType": "cron", "cron": "0 * * * *", "tz": "UTC"}), _nd("agent_check", "agent", "Health Check", 320, 200, [_pt("in", "In", "any")], [_pt("out", "Out", "json")], "leo", {"prompt": "Inspect health and emit {healthy: bool}."}), _nd("branch_health", "branch", "Healthy?", 580, 200, [_pt("in", "In", "json")], [_pt("true", "Yes", "json"), _pt("false", "No", "json")], cfg={"expression": "input.healthy == true"}), _nd("agent_report", "agent", "Reporter", 840, 110, [_pt("in", "In", "json")], [_pt("out", "Out", "json")], "sion", {"prompt": "Log healthy summary."}), _nd("agent_alert", "agent", "Responder", 840, 290, [_pt("in", "In", "json")], [_pt("out", "Out", "json")], "juno", {"prompt": "Triage unhealthy state."}), _nd("join_done", "join", "Complete", 1100, 200, [_pt("in_ok", "OK", "json"), _pt("in_alert", "Alert", "json")], [_pt("out", "Out", "json")], cfg={"strategy": "merge"})]
        elist = [_ed("e_cron_check", "trig_cron", "out", "agent_check", "in"), _ed("e_check_branch", "agent_check", "out", "branch_health", "in"), _ed("e_branch_ok", "branch_health", "true", "agent_report", "in", "branch_true"), _ed("e_branch_alert", "branch_health", "false", "agent_alert", "in", "branch_false"), _ed("e_ok_join", "agent_report", "out", "join_done", "in_ok", "join"), _ed("e_alert_join", "agent_alert", "out", "join_done", "in_alert", "join")]
    else: raise CanvasValidationError(f"unknown canvas template: {template!r}", code="INVALID_SCHEMA")
    return validate_canvas_doc({"schemaVersion": SCHEMA_VERSION, "id": cid, "title": str(title or cid).strip() or cid, "rev": 0, "mode": mode, "viewport": {"x": 0, "y": 0, "zoom": 1.0}, "selection": {"nodeIds": [], "edgeIds": []}, "nodes": {str(n["id"]): n for n in nlist}, "edges": {str(e["id"]): e for e in elist}})
