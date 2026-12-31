"""TDD suite for gild-canvas-v1 schema validation, templates, and RFC 6902/6901 patching."""
from __future__ import annotations

import copy
from typing import List, Optional

import pytest

from canvas_schema import (
    SCHEMA_VERSION,
    CanvasValidationError,
    JsonMap,
    apply_rfc6902_patch,
    make_template_canvas,
    validate_canvas_doc,
)


def _node(nid: str, kind: str = "agent", ins: Optional[List[JsonMap]] = None, outs: Optional[List[JsonMap]] = None) -> JsonMap:
    return {
        "id": nid,
        "kind": kind,
        "label": nid,
        "position": {"x": 100, "y": 100},
        "inputs": ins if ins is not None else [{"id": "in", "name": "In", "dataType": "json"}],
        "outputs": outs if outs is not None else [{"id": "out", "name": "Out", "dataType": "json"}],
        "config": {"prompt": "run"},
    }


def _edge(eid: str, sn: str, sp: str, dn: str, dp: str, sem: str = "flow") -> JsonMap:
    return {"id": eid, "semantic": sem, "from": {"nodeId": sn, "portId": sp}, "to": {"nodeId": dn, "portId": dp}}


@pytest.mark.parametrize("tpl", ["default", "branch-join", "hybrid-swarm", "cron-branch"])
def test_templates_are_valid(tpl: str) -> None:
    doc = make_template_canvas(f"tpl-{tpl}", f"Title {tpl}", template=tpl)
    assert doc["schemaVersion"] == SCHEMA_VERSION
    assert doc["rev"] == 0
    assert validate_canvas_doc(doc) == doc


def test_branch_join_template_fixture_shape() -> None:
    doc = make_template_canvas("qa-branch", "Branch Join", template="branch-join")
    kinds = {n["kind"] for n in doc["nodes"].values()}
    assert {"trigger", "agent", "branch", "join", "note"}.issubset(kinds)
    sems = {e["semantic"] for e in doc["edges"].values()}
    assert {"flow", "branch_true", "branch_false", "join"}.issubset(sems)


def test_unknown_template_rejected() -> None:
    with pytest.raises(CanvasValidationError) as exc:
        make_template_canvas("demo", "Demo", template="nonexistent")
    assert exc.value.code == "INVALID_SCHEMA"


@pytest.mark.parametrize("bad_id", ["", "../evil", ".hidden", "-dash", "a/b", "has space", "x" * 81])
def test_invalid_ids_and_traversal_rejected(bad_id: str) -> None:
    with pytest.raises(CanvasValidationError) as exc:
        make_template_canvas(bad_id, "Bad")
    assert exc.value.code == "INVALID_ID"


def test_schema_rejects_bad_version_rev_kind_teammate_and_ports() -> None:
    doc = make_template_canvas("c1", "C1")

    bad_ver = copy.deepcopy(doc)
    bad_ver["schemaVersion"] = "gild-canvas-v99"
    with pytest.raises(CanvasValidationError) as exc:
        validate_canvas_doc(bad_ver)
    assert exc.value.code == "INVALID_SCHEMA"

    bad_rev = copy.deepcopy(doc)
    bad_rev["rev"] = True
    with pytest.raises(CanvasValidationError) as exc:
        validate_canvas_doc(bad_rev)
    assert exc.value.code == "INVALID_SCHEMA"

    bad_kind = copy.deepcopy(doc)
    bad_kind["nodes"]["agent_main"]["kind"] = "magic_box"
    with pytest.raises(CanvasValidationError) as exc:
        validate_canvas_doc(bad_kind)
    assert exc.value.code == "INVALID_NODE_KIND"

    bad_tm = copy.deepcopy(doc)
    bad_tm["nodes"]["agent_main"]["teammateId"] = "unknown_bot"
    with pytest.raises(CanvasValidationError) as exc:
        validate_canvas_doc(bad_tm)
    assert exc.value.code == "INVALID_SCHEMA"

    dup_port = copy.deepcopy(doc)
    dup_port["nodes"]["agent_main"]["inputs"].append({"id": "in", "name": "Dup", "dataType": "any"})
    with pytest.raises(CanvasValidationError) as exc:
        validate_canvas_doc(dup_port)
    assert exc.value.code == "INVALID_PORT"


def test_port_type_compatibility_and_mismatch() -> None:
    doc: JsonMap = {
        "schemaVersion": SCHEMA_VERSION,
        "id": "ports-test",
        "rev": 0,
        "nodes": {
            "a": _node("a", outs=[{"id": "out", "name": "Diff", "dataType": "diff"}]),
            "b": _node("b", ins=[{"id": "in", "name": "Text", "dataType": "text"}]),
        },
        "edges": {"e1": _edge("e1", "a", "out", "b", "in")},
    }
    with pytest.raises(CanvasValidationError) as exc:
        validate_canvas_doc(doc)
    assert exc.value.code == "PORT_TYPE_MISMATCH"
    doc["nodes"]["b"]["inputs"][0]["dataType"] = "any"
    assert validate_canvas_doc(doc)["id"] == "ports-test"


def test_cycle_detection_blocks_loops_and_self_loops() -> None:
    doc: JsonMap = {
        "schemaVersion": SCHEMA_VERSION,
        "id": "cycle-test",
        "rev": 0,
        "nodes": {"a": _node("a"), "b": _node("b")},
        "edges": {"e1": _edge("e1", "a", "out", "b", "in"), "e2": _edge("e2", "b", "out", "a", "in")},
    }
    with pytest.raises(CanvasValidationError) as exc:
        validate_canvas_doc(doc)
    assert exc.value.code == "CYCLE_DETECTED"

    self_loop: JsonMap = {
        "schemaVersion": SCHEMA_VERSION,
        "id": "self-loop",
        "rev": 0,
        "nodes": {"a": _node("a")},
        "edges": {"e1": _edge("e1", "a", "out", "a", "in")},
    }
    with pytest.raises(CanvasValidationError) as exc2:
        validate_canvas_doc(self_loop)
    assert exc2.value.code == "CYCLE_DETECTED"


def test_rfc6902_all_ops_and_exact_inverse_roundtrip() -> None:
    original: JsonMap = {
        "title": "Start",
        "meta": {"a/b": 1, "c~d": "tilde", "nested": {"keep": True}},
        "items": ["x", "y"],
        "extra": "drop-me",
    }
    ops: List[JsonMap] = [
        {"op": "test", "path": "/title", "value": "Start"},
        {"op": "replace", "path": "/title", "value": "Updated"},
        {"op": "add", "path": "/meta/a~1b", "value": 42},
        {"op": "add", "path": "/meta/newKey", "value": {"k": [1, 2]}},
        {"op": "add", "path": "/items/-", "value": "z"},
        {"op": "copy", "from": "/meta/c~0d", "path": "/copiedTilde"},
        {"op": "move", "from": "/items/0", "path": "/movedFirst"},
        {"op": "remove", "path": "/extra"},
    ]
    patched, inverse = apply_rfc6902_patch(original, ops)
    assert patched["title"] == "Updated"
    assert patched["meta"]["a/b"] == 42
    assert patched["copiedTilde"] == "tilde"
    assert patched["movedFirst"] == "x"
    assert patched["items"] == ["y", "z"]
    assert "extra" not in patched
    restored, _ = apply_rfc6902_patch(patched, inverse)
    assert restored == original


def test_rfc6902_test_failure_and_bool_int_distinction() -> None:
    doc: JsonMap = {"count": 1, "flag": True}
    with pytest.raises(CanvasValidationError) as exc:
        apply_rfc6902_patch(doc, [{"op": "test", "path": "/count", "value": True}])
    assert exc.value.code == "PATCH_TEST_FAILED"

    with pytest.raises(CanvasValidationError) as exc2:
        apply_rfc6902_patch(doc, [{"op": "test", "path": "/missing", "value": None}])
    assert exc2.value.code == "PATCH_TEST_FAILED"


@pytest.mark.parametrize("bad_ptr", ["/__proto__/polluted", "/nodes/constructor", "/a/prototype/x", "/bad~2escape", "no-slash"])
def test_rfc6902_rejects_unsafe_and_malformed_pointers(bad_ptr: str) -> None:
    with pytest.raises(CanvasValidationError) as exc:
        apply_rfc6902_patch({"nodes": {}}, [{"op": "add", "path": bad_ptr, "value": 1}])
    assert exc.value.code == "INVALID_SCHEMA"


def test_rfc6902_move_into_self_prefix_rejected() -> None:
    with pytest.raises(CanvasValidationError) as exc:
        apply_rfc6902_patch({"a": {"b": 1}}, [{"op": "move", "from": "/a", "path": "/a/b/c"}])
    assert exc.value.code == "INVALID_SCHEMA"
