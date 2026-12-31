"""TDD suite for gild-canvas-v1 compiler, AST branch evaluator, and wave validation."""
from __future__ import annotations

from typing import List, Optional

import pytest

import dag_run
from canvas_compiler import CanvasCompileError, compile_canvas, to_pure_dag_spec
from canvas_eval import canvas_waves, eval_branch_expr
from canvas_schema import SCHEMA_VERSION, JsonMap, make_template_canvas


def _node(nid: str, kind: str = "agent", cfg: Optional[JsonMap] = None, ins: Optional[List[JsonMap]] = None, outs: Optional[List[JsonMap]] = None) -> JsonMap:
    return {
        "id": nid,
        "kind": kind,
        "label": nid,
        "position": {"x": 100, "y": 100},
        "inputs": ins if ins is not None else [{"id": "in", "name": "In", "dataType": "any"}],
        "outputs": outs if outs is not None else [{"id": "out", "name": "Out", "dataType": "json"}],
        "config": cfg if cfg is not None else ({"prompt": f"run {nid}"} if kind in ("agent", "hc_lane", "swarm_group") else {}),
    }


def _edge(eid: str, sn: str, sp: str, dn: str, dp: str, sem: str = "flow") -> JsonMap:
    return {"id": eid, "semantic": sem, "from": {"nodeId": sn, "portId": sp}, "to": {"nodeId": dn, "portId": dp}}


def test_compile_default_branch_join_and_hybrid_templates() -> None:
    c_def = compile_canvas(make_template_canvas("c-def", "Default", "default"))
    assert c_def["ok"] is True and c_def["kind"] == "dag" and c_def["trigger"]["type"] == "manual"
    assert c_def["waves"] == [["agent_main"]] and c_def["nodes"][0]["dependsOn"] == []

    c_bj = compile_canvas(make_template_canvas("c-bj", "Branch Join", "branch-join"))
    ids = [n["id"] for n in c_bj["nodes"]]
    assert "note_overview" not in ids and "trig_start" not in ids and c_bj["kind"] == "dag"
    assert c_bj["waves"] == [["agent_plan"], ["branch_check"], ["agent_false", "agent_true"], ["join_merge"]]
    by_id = {n["id"]: n for n in c_bj["nodes"]}
    assert by_id["agent_plan"]["dependsOn"] == []
    assert by_id["branch_check"]["branchExpr"] == "input.ok == true"
    assert by_id["join_merge"]["prompt"] == ""
    assert by_id["agent_true"]["inEdges"] == [{"from": "branch_check", "semantic": "branch_true", "label": ""}]
    assert by_id["agent_false"]["inEdges"] == [{"from": "branch_check", "semantic": "branch_false", "label": ""}]

    c_hyb = compile_canvas(make_template_canvas("c-hyb", "Hybrid", "hybrid-swarm"))
    assert c_hyb["kind"] == "hybrid"
    assert {n["id"]: n for n in c_hyb["nodes"]}["swarm_workers"]["members"] == 3
    assert c_hyb["waves"] == [["agent_arch"], ["swarm_workers"], ["agent_verify"]]


def test_compile_trigger_lowering_and_swarm_only_kind() -> None:
    doc: JsonMap = {
        "schemaVersion": SCHEMA_VERSION,
        "id": "swarm-cron",
        "title": "Swarm Cron",
        "rev": 2,
        "nodes": {
            "trig": _node("trig", "trigger", {"triggerType": "cron", "cron": "0 9 * * *", "hook": "post-commit", "targetMachine": "worker-a", "remoteCwd": "/srv/repo"}, ins=[]),
            "sw": _node("sw", "swarm_group", {"prompt": "Coordinate workers", "channel": "#ops", "members": 4, "verifier": True}),
            "note1": _node("note1", "note", {"text": "docs"}, ins=[], outs=[]),
        },
        "edges": {"e1": _edge("e1", "trig", "out", "sw", "in")},
    }
    compiled = compile_canvas(doc)
    assert compiled["kind"] == "swarm" and compiled["canvasRev"] == 2
    assert compiled["trigger"] == {"id": "trig", "type": "cron", "cron": "0 9 * * *", "hook": "post-commit", "targetMachine": "worker-a", "remoteCwd": "/srv/repo"}
    assert [n["id"] for n in compiled["nodes"]] == ["sw"] and compiled["nodes"][0]["dependsOn"] == []


def test_compile_rejects_approval_gate_and_missing_prompt_and_empty_graph() -> None:
    gate_doc: JsonMap = {
        "schemaVersion": SCHEMA_VERSION,
        "id": "gated",
        "rev": 0,
        "nodes": {"a": _node("a"), "g": _node("g", "approval_gate", {})},
        "edges": {"e1": _edge("e1", "a", "out", "g", "in")},
    }
    with pytest.raises(CanvasCompileError) as exc:
        compile_canvas(gate_doc, allow_approval_gates=False)
    assert exc.value.code == "UNSUPPORTED_IN_PHASE"
    assert [n["id"] for n in compile_canvas(gate_doc, allow_approval_gates=True)["nodes"]] == ["a", "g"]

    policy_doc = make_template_canvas("pol", "Policy", "default")
    policy_doc["nodes"]["agent_main"]["approvalPolicy"] = {"required": True, "requireBiometricOnly": True}
    with pytest.raises(CanvasCompileError) as exc_pol:
        compile_canvas(policy_doc, allow_approval_gates=False)
    assert exc_pol.value.code == "UNSUPPORTED_IN_PHASE"

    no_prompt = make_template_canvas("nop", "No Prompt", "default")
    no_prompt["nodes"]["agent_main"]["config"]["prompt"] = "   "
    with pytest.raises(CanvasCompileError) as exc_mp:
        compile_canvas(no_prompt)
    assert exc_mp.value.code == "MISSING_PROMPT"

    only_notes: JsonMap = {"schemaVersion": SCHEMA_VERSION, "id": "empty", "rev": 0, "nodes": {"n": _node("n", "note", {"text": "hi"}, [], [])}, "edges": {}}
    with pytest.raises(CanvasCompileError) as exc_empty:
        compile_canvas(only_notes)
    assert exc_empty.value.code == "EMPTY_EXECUTABLE_GRAPH"


def test_to_pure_dag_spec_passes_dag_run_waves_and_rejects_control_nodes() -> None:
    for tpl in ("default", "hybrid-swarm"):
        pure = to_pure_dag_spec(make_template_canvas(f"pure-{tpl}", "Pure", tpl))
        assert len(dag_run.waves(pure["nodes"])) >= 1

    with pytest.raises(CanvasCompileError) as exc_bj:
        to_pure_dag_spec(make_template_canvas("bj-pure", "BJ", "branch-join"))
    assert exc_bj.value.code == "UNSUPPORTED_IN_PURE_DAG"

    gate_doc: JsonMap = {"schemaVersion": SCHEMA_VERSION, "id": "g-pure", "rev": 0, "nodes": {"g": _node("g", "approval_gate", {})}, "edges": {}}
    with pytest.raises(CanvasCompileError) as exc_g:
        to_pure_dag_spec(gate_doc)
    assert exc_g.value.code == "UNSUPPORTED_IN_PURE_DAG"


def test_eval_branch_expr_safe_expressions() -> None:
    assert eval_branch_expr("input.ok == true", {"agent_plan": '{"ok": true, "plan": "go"}'}) is True
    assert eval_branch_expr("input.ok == true", {"agent_plan": '{"ok": false}'}) is False
    assert eval_branch_expr("output['score'] >= 80 and 'pass' in output['tags']", {"a": '{"score": 92, "tags": ["pass", "fast"]}'}) is True
    assert eval_branch_expr("upstream.a.count < 5 or not upstream.b.ok", {"a": '{"count": 3}', "b": '{"ok": true}'}) is True
    assert eval_branch_expr("contains(output.msg, 'ready') and len(output.items) == 2", {"n": '{"msg": "system ready", "items": [1, 2]}'}) is True
    assert eval_branch_expr("bool(input.flag) and str(input.code) == '200' and input.status not in ['err', 'fail']", {"n": '{"flag": 1, "code": 200, "status": "ok"}'}) is True
    assert eval_branch_expr("input.delta > -5", {"n": '{"delta": -2}'}) is True


@pytest.mark.parametrize(
    "unsafe_expr",
    [
        "__import__('os').system('id')",
        "().__class__.__mro__[1].__subclasses__()",
        "open('/etc/passwd').read()",
        "(lambda x: x)(1)",
        "[x for x in [1, 2]]",
        "input.__dict__",
        "eval('1 + 1')",
        "",
        "input.ok == true; import os",
    ],
)
def test_eval_branch_expr_rejects_code_injection(unsafe_expr: str) -> None:
    with pytest.raises(CanvasCompileError) as exc:
        eval_branch_expr(unsafe_expr, {"ok": True})
    assert exc.value.code == "INVALID_BRANCH_EXPR"


def test_canvas_waves_validates_cycle_and_unknown_deps() -> None:
    with pytest.raises(CanvasCompileError) as exc_cyc:
        canvas_waves([{"id": "a", "mode": "join", "dependsOn": ["b"]}, {"id": "b", "mode": "join", "dependsOn": ["a"]}])
    assert exc_cyc.value.code == "CYCLE_DETECTED"

    with pytest.raises(CanvasCompileError) as exc_unk:
        canvas_waves([{"id": "a", "mode": "join", "dependsOn": ["ghost"]}])
    assert exc_unk.value.code == "INVALID_SCHEMA"
