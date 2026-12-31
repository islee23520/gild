"""TDD suite for atomic single-writer CanvasStore, undo/redo, staged previews, and symlink containment."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import List, Optional

import pytest

import canvas_store as store_mod
from canvas_schema import CanvasValidationError, JsonMap
from canvas_store import MAX_UNDO, CanvasStore


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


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


def test_store_crud_list_filters_hidden_and_staged(tmp_path: Path) -> None:
    store = CanvasStore(str(tmp_path))
    assert store.list_canvases() == []

    created = store.create_canvas("alpha", "Alpha Flow", template="branch-join")
    assert created["id"] == "alpha" and created["rev"] == 0

    with pytest.raises(CanvasValidationError) as dup:
        store.create_canvas("alpha", "Dup")
    assert dup.value.code == "ALREADY_EXISTS"

    canvas_dir = tmp_path / ".omo" / "canvas"
    (canvas_dir / ".hidden.json").write_text("{}", encoding="utf-8")
    (canvas_dir / "readme.txt").write_text("ignore", encoding="utf-8")
    store.patch_canvas("alpha", 0, [{"op": "replace", "path": "/title", "value": "Staged"}], stage_only=True, session_id="s1")

    listed = store.list_canvases()
    assert [item["id"] for item in listed] == ["alpha"]
    assert listed[0]["nodeCount"] == len(created["nodes"])

    got = store.get_canvas("alpha", session_id="s1")
    assert got["canvas"]["title"] == "Alpha Flow"
    assert got["staged"] is not None and got["staged"]["sessionId"] == "s1"
    assert store.get_canvas("alpha", session_id="other-session")["staged"] is None

    with pytest.raises(CanvasValidationError) as missing:
        store.get_canvas("does-not-exist")
    assert missing.value.code == "NOT_FOUND"


def test_store_create_custom_nodes_and_edges(tmp_path: Path) -> None:
    store = CanvasStore(str(tmp_path))
    doc = store.create_canvas("custom", "Custom", nodes={"n1": _node("n1"), "n2": _node("n2")}, edges={"e1": _edge("e1", "n1", "out", "n2", "in")})
    assert set(doc["nodes"].keys()) == {"n1", "n2"} and set(doc["edges"].keys()) == {"e1"}


def test_store_patch_delta_conflict_vs_test_failed(tmp_path: Path) -> None:
    store = CanvasStore(str(tmp_path))
    store.create_canvas("flow1", "Flow 1", template="default")
    canonical = tmp_path / ".omo" / "canvas" / "flow1.json"

    res = store.patch_canvas(
        "flow1",
        base_rev=0,
        ops=[
            {"op": "add", "path": "/nodes/agent_two", "value": _node("agent_two")},
            {"op": "add", "path": "/edges/e_main_two", "value": _edge("e_main_two", "agent_main", "out", "agent_two", "in")},
            {"op": "replace", "path": "/nodes/agent_main/label", "value": "Renamed Main"},
        ],
        summary="add second agent",
    )
    assert res["stageOnly"] is False and res["canvas"]["rev"] == 1
    assert res["delta"] == {"addedNodes": ["agent_two"], "modifiedNodes": ["agent_main"], "removedNodes": [], "addedEdges": ["e_main_two"], "removedEdges": []}

    before_hash = _sha256(canonical)
    with pytest.raises(CanvasValidationError) as rev_err:
        store.patch_canvas("flow1", base_rev=0, ops=[{"op": "test", "path": "/title", "value": "WRONG"}])
    assert rev_err.value.code == "REV_CONFLICT"

    with pytest.raises(CanvasValidationError) as test_err:
        store.patch_canvas("flow1", base_rev=1, ops=[{"op": "test", "path": "/title", "value": "WRONG"}])
    assert test_err.value.code == "PATCH_TEST_FAILED"
    assert _sha256(canonical) == before_hash


def test_store_undo_redo_and_bounded_stack(tmp_path: Path) -> None:
    store = CanvasStore(str(tmp_path))
    store.create_canvas("hist", "V0", template="default")
    store.patch_canvas("hist", 0, [{"op": "replace", "path": "/title", "value": "V1"}])
    store.patch_canvas("hist", 1, [{"op": "add", "path": "/nodes/n2", "value": _node("n2")}])

    u1 = store.undo("hist")
    assert "n2" not in u1["canvas"]["nodes"] and u1["delta"]["removedNodes"] == ["n2"] and u1["canvas"]["rev"] == 3
    assert store.undo("hist")["canvas"]["title"] == "V0"
    with pytest.raises(CanvasValidationError) as empty_u:
        store.undo("hist")
    assert empty_u.value.code == "NOT_FOUND"

    assert store.redo("hist")["canvas"]["title"] == "V1"
    r2 = store.redo("hist")
    assert "n2" in r2["canvas"]["nodes"]

    cur_rev = r2["canvas"]["rev"]
    for i in range(MAX_UNDO + 10):
        cur_rev = store.patch_canvas("hist", cur_rev, [{"op": "replace", "path": "/title", "value": f"T{i}"}])["canvas"]["rev"]
    assert len(store.get_canvas("hist")["canvas"]["undoStack"]) == MAX_UNDO


def test_staged_preview_zero_byte_canonical_mutation_and_cancel(tmp_path: Path) -> None:
    store = CanvasStore(str(tmp_path))
    store.create_canvas("safe", "Safe Flow", template="default")
    canonical = tmp_path / ".omo" / "canvas" / "safe.json"
    orig_sha = _sha256(canonical)

    staged_res = store.patch_canvas("safe", base_rev=0, ops=[{"op": "add", "path": "/nodes/ghost", "value": _node("ghost")}], stage_only=True, session_id="sess-a", summary="preview add ghost")
    assert staged_res["stageOnly"] is True and _sha256(canonical) == orig_sha
    assert (tmp_path / ".omo" / "canvas" / ".staged" / "safe.sess-a.json").is_file()

    cancel_res = store.resolve_staged("safe", staged_res["staged"]["stagedId"], "cancel", session_id="sess-a")
    assert cancel_res["resolved"]["action"] == "cancel" and _sha256(canonical) == orig_sha
    assert not (tmp_path / ".omo" / "canvas" / ".staged" / "safe.sess-a.json").exists()


def test_voice_source_forces_staging_and_confirm_session_stale_guards(tmp_path: Path) -> None:
    store = CanvasStore(str(tmp_path))
    store.create_canvas("voice-flow", "Voice Flow", template="default")
    canonical = tmp_path / ".omo" / "canvas" / "voice-flow.json"
    orig_sha = _sha256(canonical)

    res = store.patch_canvas("voice-flow", base_rev=0, ops=[{"op": "add", "path": "/nodes/v_node", "value": _node("v_node")}], stage_only=False, source="voice", session_id="voice-sess-1", summary="voice add")
    assert res["stageOnly"] is True and _sha256(canonical) == orig_sha
    staged_id = res["staged"]["stagedId"]

    with pytest.raises(CanvasValidationError) as sess_err:
        store.resolve_staged("voice-flow", staged_id, "confirm", session_id="voice-sess-2")
    assert sess_err.value.code == "SESSION_MISMATCH" and _sha256(canonical) == orig_sha

    ok = store.resolve_staged("voice-flow", staged_id, "confirm", session_id="voice-sess-1")
    assert ok["canvas"]["rev"] == 1 and "v_node" in ok["canvas"]["nodes"]

    res2 = store.patch_canvas("voice-flow", base_rev=1, ops=[{"op": "replace", "path": "/title", "value": "Stale"}], stage_only=True, session_id="voice-sess-1")
    store.patch_canvas("voice-flow", base_rev=1, ops=[{"op": "replace", "path": "/title", "value": "Direct UI Edit"}])
    with pytest.raises(CanvasValidationError) as stale_err:
        store.resolve_staged("voice-flow", res2["staged"]["stagedId"], "confirm", session_id="voice-sess-1")
    assert stale_err.value.code == "STALE_STAGED_PATCH"
    assert store.get_canvas("voice-flow")["canvas"]["title"] == "Direct UI Edit"


def test_store_lock_timeout_traversal_and_symlink_blocked(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(str(tmp_path))
    with pytest.raises(CanvasValidationError) as trav:
        store.create_canvas("../escape", "Escape")
    assert trav.value.code == "INVALID_ID"

    outside = tmp_path / "outside.json"
    outside.write_text('{"id": "leaked", "title": "Leaked", "stagedId": "stg-leak", "sessionId": "s1"}', encoding="utf-8")
    canvas_dir = tmp_path / ".omo" / "canvas"
    staged_dir = canvas_dir / ".staged"
    staged_dir.mkdir(parents=True, exist_ok=True)
    os.symlink(outside, canvas_dir / "linked.json")
    with pytest.raises(CanvasValidationError) as sym_err:
        store.get_canvas("linked")
    assert sym_err.value.code == "INVALID_ID"
    assert store.list_canvases() == []

    store.create_canvas("real", "Real", template="default")
    os.symlink(outside, staged_dir / "real.s1.json")
    assert store.get_canvas("real")["staged"] is None
    with pytest.raises(CanvasValidationError) as staged_sym:
        store.get_canvas("real", session_id="s1")
    assert staged_sym.value.code == "INVALID_ID"

    ext_ws = tmp_path / "ws_ancestor"
    ext_ws.mkdir()
    ext_omo = tmp_path / "outside_omo"
    (ext_omo / "canvas").mkdir(parents=True)
    (ext_omo / "canvas" / "hijack.json").write_text('{"id":"hijack","title":"Hijack"}', encoding="utf-8")
    os.symlink(ext_omo, ext_ws / ".omo")
    anc_store = CanvasStore(str(ext_ws))
    assert anc_store.list_canvases() == []
    with pytest.raises(CanvasValidationError) as anc_err:
        anc_store.get_canvas("hijack")
    assert anc_err.value.code == "INVALID_ID"

    monkeypatch.setattr(store_mod, "acquire_lock_dir", lambda *_a, **_kw: False)
    with pytest.raises(CanvasValidationError) as lock_err:
        store.create_canvas("locked", "Locked")
    assert lock_err.value.code == "LOCK_TIMEOUT"
    assert not (canvas_dir / "locked.json").exists()
