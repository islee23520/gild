from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
CANVAS_MCP = REPO_ROOT / "plugins" / "omo-native" / "scripts" / "canvas_mcp.py"
EXPECTED_TOOLS = {
    "canvas_list",
    "canvas_get",
    "canvas_create",
    "canvas_patch",
    "canvas_compile_dag",
    "canvas_pending_approvals",
}
FORBIDDEN_TOOL_TOKENS = ("approve", "resolve", "sign", "release", "grant")


def _call_mcp(requests: List[Dict[str, object]], env: Optional[Dict[str, str]] = None) -> List[Dict[str, object]]:  # noqa: OBJECT_OK
    stdin_payload = "\n".join(json.dumps(r) for r in requests) + "\n"
    proc = subprocess.run(
        [sys.executable, "-I", "-B", str(CANVAS_MCP)],
        input=stdin_payload,
        env=env or dict(os.environ, PYTHONDONTWRITEBYTECODE="1"),
        capture_output=True,
        text=True,
        timeout=20,
    )
    assert proc.returncode == 0, f"canvas_mcp failed: {proc.stderr}"
    responses = [json.loads(line) for line in proc.stdout.strip().splitlines() if line.strip()]
    for req, resp in zip(requests, responses):
        if req.get("method") == "tools/call":
            result = resp["result"]
            assert isinstance(result, dict)
            text_payload = json.loads(result["content"][0]["text"])
            assert result["structuredContent"] == text_payload
    return responses


def _tool_req(req_id: int, name: str, arguments: Dict[str, object]) -> Dict[str, object]:  # noqa: OBJECT_OK
    return {"jsonrpc": "2.0", "id": req_id, "method": "tools/call", "params": {"name": name, "arguments": arguments}}


def _payload(resp: Dict[str, object]) -> Tuple[bool, Dict[str, object]]:  # noqa: OBJECT_OK
    res = resp["result"]
    assert isinstance(res, dict)
    sc = res["structuredContent"]
    assert isinstance(sc, dict)
    return bool(res["isError"]), sc


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_canvas_mcp_initialize_tools_list_and_zero_approval_mutation_surface(tmp_path: Path) -> None:
    reqs: List[Dict[str, object]] = [  # noqa: OBJECT_OK
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        _tool_req(3, "canvas_resolve_approval", {"canvasId": "c1", "cwd": str(tmp_path)}),
        _tool_req(4, "canvas_approve", {"canvasId": "c1", "cwd": str(tmp_path)}),
        _tool_req(5, "canvas_sign_approval", {"canvasId": "c1", "cwd": str(tmp_path)}),
    ]
    resps = _call_mcp(reqs)
    assert [r["id"] for r in resps] == [1, 2, 3, 4, 5]
    init_res = resps[0]["result"]
    assert isinstance(init_res, dict) and init_res["serverInfo"]["name"] == "omo-native-canvas"

    tools = resps[1]["result"]["tools"]
    names = [t["name"] for t in tools]
    assert len(names) == 6
    assert set(names) == EXPECTED_TOOLS
    for tool in tools:
        out_schema = tool.get("outputSchema")
        assert isinstance(out_schema, dict) and out_schema.get("type") == "object" and "ok" in out_schema.get("required", [])
        lower = tool["name"].lower()
        assert not any(tok in lower for tok in FORBIDDEN_TOOL_TOKENS), f"forbidden tool exposed: {tool['name']}"

    for idx in (2, 3, 4):
        is_err, data = _payload(resps[idx])
        assert is_err is True and data["ok"] is False and data["code"] == "UNKNOWN_TOOL"


def test_canvas_mcp_full_roundtrip_patch_voice_staging_and_summary(tmp_path: Path) -> None:
    cwd = str(tmp_path)
    reqs: List[Dict[str, object]] = [  # noqa: OBJECT_OK
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
        _tool_req(2, "canvas_create", {"canvasId": "wf_main", "title": "Main Flow", "template": "default", "cwd": cwd}),
        _tool_req(3, "canvas_list", {"cwd": cwd}),
        _tool_req(4, "canvas_get", {"canvasId": "wf_main", "cwd": cwd}),
        _tool_req(
            5,
            "canvas_patch",
            {
                "canvasId": "wf_main",
                "baseRev": 0,
                "ops": [
                    {"op": "test", "path": "/title", "value": "Main Flow"},
                    {"op": "replace", "path": "/title", "value": "Main Flow v2"},
                ],
                "summary": "rename title",
                "cwd": cwd,
            },
        ),
        _tool_req(
            6,
            "canvas_patch",
            {
                "canvasId": "wf_main",
                "baseRev": 1,
                "patch": [{"op": "replace", "path": "/title", "value": "Main Flow v3"}],
                "cwd": cwd,
            },
        ),
        _tool_req(
            7,
            "canvas_patch",
            {"canvasId": "wf_main", "baseRev": 0, "ops": [{"op": "replace", "path": "/title", "value": "stale"}], "cwd": cwd},
        ),
        _tool_req(
            8,
            "canvas_patch",
            {
                "canvasId": "wf_main",
                "baseRev": 2,
                "ops": [{"op": "test", "path": "/title", "value": "Wrong Title"}],
                "cwd": cwd,
            },
        ),
        _tool_req(9, "canvas_patch", {"canvasId": "wf_main", "baseRev": True, "ops": [], "cwd": cwd}),
        _tool_req(10, "canvas_patch", {"canvasId": "wf_main", "baseRev": 2, "ops": "not-a-list", "cwd": cwd}),
    ]
    resps = _call_mcp(reqs)

    is_err, created = _payload(resps[1])
    assert is_err is False and created["ok"] is True and created["canvas"]["id"] == "wf_main"

    is_err, listed = _payload(resps[2])
    assert is_err is False and len(listed["items"]) == 1 and listed["items"][0]["id"] == "wf_main"

    is_err, fetched = _payload(resps[3])
    assert is_err is False and fetched["canvas"]["rev"] == 0 and fetched["staged"] is None and fetched["runSummary"] is None

    is_err, patched1 = _payload(resps[4])
    assert is_err is False and patched1["canvas"]["rev"] == 1 and patched1["canvas"]["title"] == "Main Flow v2"

    is_err, patched2 = _payload(resps[5])
    assert is_err is False and patched2["canvas"]["rev"] == 2 and patched2["canvas"]["title"] == "Main Flow v3"

    is_err, conflict = _payload(resps[6])
    assert is_err is True and conflict["code"] == "REV_CONFLICT"

    is_err, test_fail = _payload(resps[7])
    assert is_err is True and test_fail["code"] == "PATCH_TEST_FAILED"

    for idx in (8, 9):
        is_err, bad = _payload(resps[idx])
        assert is_err is True and bad["code"] == "INVALID_SCHEMA"

    canonical_file = tmp_path / ".omo" / "canvas" / "wf_main.json"
    before_hash = _sha256(canonical_file)

    summary_dir = tmp_path / ".omo" / "dags" / "wf_main"
    summary_dir.mkdir(parents=True)
    (summary_dir / "summary.json").write_text(
        json.dumps({"key": "wf_main", "status": "completed", "nodes": {"agent_main": {"status": "completed", "model": "neon"}}}),
        encoding="utf-8",
    )

    voice_resps = _call_mcp(
        [
            _tool_req(
                11,
                "canvas_patch",
                {
                    "canvasId": "wf_main",
                    "baseRev": 2,
                    "ops": [{"op": "replace", "path": "/title", "value": "Voice Preview"}],
                    "stageOnly": False,
                    "source": "voice",
                    "sessionId": "sess-v1",
                    "cwd": cwd,
                },
            ),
            _tool_req(12, "canvas_get", {"canvasId": "wf_main", "sessionId": "sess-v1", "cwd": cwd}),
        ]
    )
    is_err, voice_patch = _payload(voice_resps[0])
    assert is_err is False and voice_patch["stageOnly"] is True
    assert voice_patch["staged"]["source"] == "voice"
    assert voice_patch["staged"]["preview"]["title"] == "Voice Preview"
    assert _sha256(canonical_file) == before_hash

    is_err, got_after = _payload(voice_resps[1])
    assert is_err is False
    assert got_after["canvas"]["title"] == "Main Flow v3"
    assert got_after["staged"]["sessionId"] == "sess-v1"
    assert got_after["runSummary"]["status"] == "completed"
    assert got_after["runSummary"]["nodes"]["agent_main"]["status"] == "completed"


def test_canvas_mcp_compile_dag_and_phase1_approval_gate_rejection(tmp_path: Path) -> None:
    cwd = str(tmp_path)
    gate_nodes = {
        "trig_1": {"id": "trig_1", "kind": "trigger", "label": "Start", "position": {"x": 0, "y": 0}, "inputs": [], "outputs": [{"id": "out", "name": "Out", "dataType": "signal"}], "config": {}},
        "gate_1": {"id": "gate_1", "kind": "approval_gate", "label": "Approve", "position": {"x": 200, "y": 0}, "inputs": [{"id": "in", "name": "In", "dataType": "any"}], "outputs": [{"id": "out", "name": "Out", "dataType": "json"}], "config": {}},
    }
    gate_edges = {"e_1": {"id": "e_1", "semantic": "approval_gate", "from": {"nodeId": "trig_1", "portId": "out"}, "to": {"nodeId": "gate_1", "portId": "in"}}}

    resps = _call_mcp(
        [
            _tool_req(1, "canvas_create", {"canvasId": "pure_wf", "template": "default", "cwd": cwd}),
            _tool_req(2, "canvas_create", {"canvasId": "branch_wf", "template": "branch-join", "cwd": cwd}),
            _tool_req(3, "canvas_create", {"canvasId": "gate_wf", "nodes": gate_nodes, "edges": gate_edges, "cwd": cwd}),
            _tool_req(4, "canvas_compile_dag", {"canvasId": "pure_wf", "pureDag": False, "cwd": cwd}),
            _tool_req(5, "canvas_compile_dag", {"canvasId": "pure_wf", "pureDag": True, "cwd": cwd}),
            _tool_req(6, "canvas_compile_dag", {"canvasId": "branch_wf", "pureDag": False, "cwd": cwd}),
            _tool_req(7, "canvas_compile_dag", {"canvasId": "branch_wf", "pureDag": True, "cwd": cwd}),
            _tool_req(8, "canvas_compile_dag", {"canvasId": "gate_wf", "pureDag": False, "cwd": cwd}),
        ]
    )

    is_err, c_pure_false = _payload(resps[3])
    assert is_err is False and c_pure_false["compiled"]["key"] == "pure_wf" and "pureDagSpec" not in c_pure_false

    is_err, c_pure_true = _payload(resps[4])
    assert is_err is False and c_pure_true["pureDagSpec"]["key"] == "pure_wf" and len(c_pure_true["pureDagSpec"]["nodes"]) == 1

    is_err, c_branch = _payload(resps[5])
    assert is_err is False and len(c_branch["compiled"]["waves"]) >= 3

    is_err, c_branch_pure = _payload(resps[6])
    assert is_err is True and c_branch_pure["code"] == "UNSUPPORTED_IN_PURE_DAG"

    is_err, c_gate = _payload(resps[7])
    assert is_err is True and c_gate["code"] == "UNSUPPORTED_IN_PHASE"


def test_canvas_mcp_pending_approvals_readonly_and_symlink_blocked(tmp_path: Path) -> None:
    empty_dir = tmp_path / "empty_ws"
    empty_dir.mkdir()
    r_empty = _call_mcp([_tool_req(1, "canvas_pending_approvals", {"cwd": str(empty_dir)})])
    is_err, empty_data = _payload(r_empty[0])
    assert is_err is False and empty_data == {"ok": True, "items": []}

    seeded_dir = tmp_path / "seeded_ws"
    (seeded_dir / ".omo" / "dags" / "wf_a").mkdir(parents=True)
    (seeded_dir / ".omo" / "dags" / "wf_b").mkdir(parents=True)
    (seeded_dir / ".omo" / "dags" / "wf_a" / "paused.json").write_text(
        json.dumps({"canvasId": "wf_a", "nodeId": "gate_a", "reason": "deploy confirmation"}),
        encoding="utf-8",
    )
    (seeded_dir / ".omo" / "dags" / "wf_b" / "paused.json").write_text(
        json.dumps({"canvasId": "wf_b", "nodeId": "gate_b", "reason": "db migration"}),
        encoding="utf-8",
    )
    r_seeded = _call_mcp(
        [
            _tool_req(2, "canvas_pending_approvals", {"cwd": str(seeded_dir)}),
            _tool_req(3, "canvas_pending_approvals", {"canvasId": "wf_b", "cwd": str(seeded_dir)}),
        ]
    )
    is_err, all_items = _payload(r_seeded[0])
    assert is_err is False and [i["canvasId"] for i in all_items["items"]] == ["wf_a", "wf_b"]
    is_err, filtered = _payload(r_seeded[1])
    assert is_err is False and len(filtered["items"]) == 1 and filtered["items"][0]["nodeId"] == "gate_b"

    outside = tmp_path / "outside_omo"
    (outside / "dags" / "leak").mkdir(parents=True)
    (outside / "dags" / "leak" / "paused.json").write_text(json.dumps({"canvasId": "leak", "secret": "no"}), encoding="utf-8")
    sym_ws = tmp_path / "symlink_ws"
    sym_ws.mkdir()
    os.symlink(str(outside), str(sym_ws / ".omo"))

    r_sym = _call_mcp([_tool_req(4, "canvas_pending_approvals", {"cwd": str(sym_ws)})])
    is_err, sym_data = _payload(r_sym[0])
    assert is_err is True and sym_data["ok"] is False and sym_data["code"] == "INVALID_ID"


def test_canvas_mcp_pending_approvals_reads_real_run_journals_and_skips_continuations(tmp_path: Path) -> None:
    scripts_dir = str(CANVAS_MCP.parent)
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    import canvas_approval as approval  # noqa: PLC0415
    from dag_store import DagCache  # noqa: PLC0415

    ws = tmp_path / "run_ws"
    ws.mkdir()
    cache_a = DagCache("wf_run_a", cwd=str(ws))
    cache_b = DagCache("wf_run_b", cwd=str(ws))
    node_a = {"id": "gate_a", "kind": "approval_gate", "mode": "approval_gate", "prompt": "Deploy A"}
    node_b = {"id": "gate_b", "kind": "approval_gate", "mode": "approval_gate", "prompt": "Deploy B"}
    node_done = {"id": "gate_done", "kind": "approval_gate", "mode": "approval_gate", "prompt": "Old"}
    node_exp = {"id": "gate_exp", "kind": "approval_gate", "mode": "approval_gate", "prompt": "Exp"}
    ch_a = approval.create_challenge(cache_a, node_a, approval.compute_action_digest(node_a, {}), "Deploy A", 1)
    ch_b = approval.create_challenge(cache_b, node_b, approval.compute_action_digest(node_b, {}), "Deploy B", 1)
    ch_done = approval.create_challenge(cache_a, node_done, approval.compute_action_digest(node_done, {"n": 2}), "Old", 2)
    ch_exp = approval.create_challenge(cache_a, node_exp, approval.compute_action_digest(node_exp, {"n": 3}), "Exp", 3)

    run_a_path = ws / ".omo" / "dags" / "runs" / "wf_run_a.json"
    doc_a = json.loads(run_a_path.read_text(encoding="utf-8"))
    doc_a["pending_approvals"][ch_done["challengeId"]]["status"] = "approved"
    doc_a["pending_approvals"][ch_exp["challengeId"]]["expiresAt"] = "2000-01-01T00:00:00+00:00"
    run_a_path.write_text(json.dumps(doc_a, indent=2), encoding="utf-8")
    approval.save_continuation(
        str(ws / ".omo" / "dags" / "runs"),
        "wf_run_a",
        canvas_id="wf_run_a",
        canvas_rev=0,
        kind="dag",
        waves=[],
        budget_baseline={},
        pending_challenge_ids=[ch_a["challengeId"]],
    )

    hash_a_before = _sha256(run_a_path)
    resps = _call_mcp(
        [
            _tool_req(1, "canvas_pending_approvals", {"cwd": str(ws)}),
            _tool_req(2, "canvas_pending_approvals", {"canvasId": "wf_run_b", "cwd": str(ws)}),
        ]
    )
    assert _sha256(run_a_path) == hash_a_before

    is_err, all_data = _payload(resps[0])
    assert is_err is False
    assert {item["challengeId"] for item in all_data["items"]} == {ch_a["challengeId"], ch_b["challengeId"]}
    assert all(item["status"] == "pending" for item in all_data["items"])

    is_err, b_data = _payload(resps[1])
    assert is_err is False and len(b_data["items"]) == 1
    assert b_data["items"][0]["challengeId"] == ch_b["challengeId"]
    assert b_data["items"][0]["canvasId"] == "wf_run_b"

    sym_runs_ws = tmp_path / "sym_runs_ws"
    (sym_runs_ws / ".omo" / "dags").mkdir(parents=True)
    os.symlink(str(ws / ".omo" / "dags" / "runs"), str(sym_runs_ws / ".omo" / "dags" / "runs"))
    r_sym = _call_mcp([_tool_req(3, "canvas_pending_approvals", {"cwd": str(sym_runs_ws)})])
    is_err, sym_err = _payload(r_sym[0])
    assert is_err is True and sym_err["ok"] is False and sym_err["code"] == "INVALID_ID"
