"""Phase 3 T-3.3 integration suite: staged voice previews, CLI/MCP concurrency, conflict guards, and confirm->undo round-trip."""
from __future__ import annotations

import concurrent.futures
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import List, Tuple

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "plugins" / "omo-native" / "scripts"
CLI_SCRIPT = SCRIPTS_DIR / "canvas_cli.py"
MCP_SCRIPT = SCRIPTS_DIR / "canvas_mcp.py"

if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from canvas_schema import CanvasValidationError, JsonMap
from canvas_store import CanvasStore


def _call_mcp_tool(name: str, arguments: JsonMap) -> JsonMap:
    req = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}}
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    proc = subprocess.run(
        [sys.executable, "-I", "-B", str(MCP_SCRIPT)],
        input=json.dumps(req) + "\n",
        capture_output=True,
        text=True,
        env=env,
        timeout=20,
    )
    assert proc.returncode == 0, f"canvas_mcp failed: {proc.stderr}"
    resp = json.loads(proc.stdout.strip().splitlines()[-1])
    return json.loads(resp["result"]["content"][0]["text"])


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _node(nid: str, label: str = "") -> JsonMap:
    return {
        "id": nid,
        "kind": "agent",
        "label": label or nid,
        "position": {"x": 240, "y": 120},
        "inputs": [{"id": "in", "name": "In", "dataType": "json"}],
        "outputs": [{"id": "out", "name": "Out", "dataType": "json"}],
        "config": {"prompt": f"execute {nid}"},
    }


def _edge(eid: str, sn: str, sp: str, dn: str, dp: str) -> JsonMap:
    return {"id": eid, "semantic": "flow", "from": {"nodeId": sn, "portId": sp}, "to": {"nodeId": dn, "portId": dp}}


def _run_cli(args: List[str], cwd: Path) -> Tuple[int, JsonMap]:
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    proc = subprocess.run(
        [sys.executable, "-B", str(CLI_SCRIPT), *args, "--cwd", str(cwd), "--json"],
        capture_output=True,
        text=True,
        env=env,
        timeout=15,
    )
    out = proc.stdout.strip() or proc.stderr.strip()
    return proc.returncode, json.loads(out) if out.startswith("{") else {"raw": out}


def test_voice_source_forces_staging_across_store_cli_and_mcp_with_zero_canonical_mutation(tmp_path: Path) -> None:
    store = CanvasStore(str(tmp_path))
    store.create_canvas("voice-flow", "Voice Flow", template="default")
    canonical = tmp_path / ".omo" / "canvas" / "voice-flow.json"
    sha_initial = _sha256(canonical)

    # 1. Direct CanvasStore call attempting stage_only=False with source="voice"
    store_res = store.patch_canvas(
        "voice-flow",
        base_rev=0,
        ops=[{"op": "replace", "path": "/nodes/agent_main/label", "value": "Voice Direct"}],
        stage_only=False,
        source="voice",
        session_id="voice-s1",
        summary="store voice patch",
    )
    assert store_res["stageOnly"] is True
    assert store_res["canvas"]["rev"] == 0
    assert _sha256(canonical) == sha_initial
    staged_file = tmp_path / ".omo" / "canvas" / ".staged" / "voice-flow.voice-s1.json"
    assert staged_file.is_file()

    # Cancel cleans staged file while keeping canonical 0-byte unchanged
    cancel_res = store.resolve_staged("voice-flow", store_res["staged"]["stagedId"], "cancel", session_id="voice-s1")
    assert cancel_res["resolved"]["action"] == "cancel"
    assert not staged_file.exists()
    assert _sha256(canonical) == sha_initial

    # 2. CLI `patch` with --source voice (without --stage-only) still forces staging
    ops_json = json.dumps([{"op": "replace", "path": "/nodes/agent_main/label", "value": "Voice CLI"}])
    code, cli_res = _run_cli(
        ["patch", "voice-flow", "--base-rev", "0", "--ops-json", ops_json, "--source", "voice", "--session", "voice-cli1"],
        tmp_path,
    )
    assert code == 0 and cli_res["ok"] is True
    assert cli_res["stageOnly"] is True
    assert _sha256(canonical) == sha_initial
    assert (tmp_path / ".omo" / "canvas" / ".staged" / "voice-flow.voice-cli1.json").is_file()

    # 3. MCP `canvas_patch` with source="voice" and stageOnly=False still forces staging
    mcp_res = _call_mcp_tool(
        "canvas_patch",
        {
            "canvasId": "voice-flow",
            "baseRev": 0,
            "ops": [{"op": "replace", "path": "/nodes/agent_main/label", "value": "Voice MCP"}],
            "stageOnly": False,
            "source": "voice",
            "sessionId": "voice-mcp1",
            "cwd": str(tmp_path),
        },
    )
    assert mcp_res["ok"] is True
    assert mcp_res["stageOnly"] is True
    assert _sha256(canonical) == sha_initial
    assert (tmp_path / ".omo" / "canvas" / ".staged" / "voice-flow.voice-mcp1.json").is_file()


def test_stale_base_rev_and_session_mismatch_reject_confirm_without_mutating_canonical(tmp_path: Path) -> None:
    store = CanvasStore(str(tmp_path))
    store.create_canvas("guard-flow", "Guard Flow", template="default")
    canonical = tmp_path / ".omo" / "canvas" / "guard-flow.json"

    # Stage a voice patch against rev=0 for session "sess-A"
    staged_res = store.patch_canvas(
        "guard-flow",
        base_rev=0,
        ops=[{"op": "replace", "path": "/nodes/agent_main/label", "value": "Staged Rename"}],
        stage_only=True,
        source="voice",
        session_id="sess-A",
        summary="rename node",
    )
    staged_id = staged_res["staged"]["stagedId"]
    sha_rev0 = _sha256(canonical)

    # 1. Target session switched ("sess-B") -> SESSION_MISMATCH (409 in HTTP/CLI), canonical untouched
    with pytest.raises(CanvasValidationError) as mism:
        store.resolve_staged("guard-flow", staged_id, "confirm", session_id="sess-B")
    assert mism.value.code == "SESSION_MISMATCH"
    assert _sha256(canonical) == sha_rev0

    code_mism, cli_mism = _run_cli(
        ["staged-resolve", "guard-flow", "--staged-id", staged_id, "--action", "confirm", "--session", "sess-B"],
        tmp_path,
    )
    assert code_mism != 0 and cli_mism["code"] == "SESSION_MISMATCH"

    # 2. Advance canonical rev 0 -> 1 via normal UI patch
    store.patch_canvas(
        "guard-flow",
        base_rev=0,
        ops=[{"op": "replace", "path": "/title", "value": "Guard Flow v1"}],
        stage_only=False,
        source="ui",
    )
    sha_rev1 = _sha256(canonical)

    # Confirming stale staged patch (baseRev=0 != current rev=1) -> STALE_STAGED_PATCH (409), canonical untouched
    with pytest.raises(CanvasValidationError) as stale:
        store.resolve_staged("guard-flow", staged_id, "confirm", session_id="sess-A")
    assert stale.value.code == "STALE_STAGED_PATCH"
    assert _sha256(canonical) == sha_rev1

    code_stale, cli_stale = _run_cli(
        ["staged-resolve", "guard-flow", "--staged-id", staged_id, "--action", "confirm", "--session", "sess-A"],
        tmp_path,
    )
    assert code_stale != 0 and cli_stale["code"] == "STALE_STAGED_PATCH"
    assert _sha256(canonical) == sha_rev1


def test_confirm_then_undo_redo_roundtrip_and_concurrent_cli_mcp_store_serialization(tmp_path: Path) -> None:
    store = CanvasStore(str(tmp_path))
    initial = store.create_canvas("roundtrip-flow", "Roundtrip Flow", template="default")
    canonical = tmp_path / ".omo" / "canvas" / "roundtrip-flow.json"
    orig_label = initial["nodes"]["agent_main"]["label"]
    sha_before = _sha256(canonical)

    # Stage add + replace ops
    ops = [
        {"op": "add", "path": "/nodes/qa_gate", "value": _node("qa_gate", "QA Gate")},
        {"op": "add", "path": "/edges/e_main_qa", "value": _edge("e_main_qa", "agent_main", "out", "qa_gate", "in")},
        {"op": "replace", "path": "/nodes/agent_main/label", "value": "Primary Worker"},
    ]
    staged = store.patch_canvas(
        "roundtrip-flow",
        base_rev=0,
        ops=ops,
        stage_only=True,
        source="voice",
        session_id="sess-rt",
        summary="add qa gate",
    )
    staged_id = staged["staged"]["stagedId"]
    assert _sha256(canonical) == sha_before

    # Confirm -> rev increments to 1, staged file removed, graph updated
    confirmed = store.resolve_staged("roundtrip-flow", staged_id, "confirm", session_id="sess-rt")
    assert confirmed["canvas"]["rev"] == 1
    assert confirmed["canvas"]["nodes"]["agent_main"]["label"] == "Primary Worker"
    assert "qa_gate" in confirmed["canvas"]["nodes"]
    assert "e_main_qa" in confirmed["canvas"]["edges"]
    assert not (tmp_path / ".omo" / "canvas" / ".staged" / "roundtrip-flow.sess-rt.json").exists()

    # Undo -> restores original label and removes qa_gate + edge
    undone = store.undo("roundtrip-flow")
    assert undone["canvas"]["rev"] == 2
    assert undone["canvas"]["nodes"]["agent_main"]["label"] == orig_label
    assert "qa_gate" not in undone["canvas"]["nodes"]
    assert "e_main_qa" not in undone["canvas"]["edges"]

    # Redo -> re-applies confirmed patch cleanly
    redone = store.redo("roundtrip-flow")
    assert redone["canvas"]["rev"] == 3
    assert redone["canvas"]["nodes"]["agent_main"]["label"] == "Primary Worker"
    assert "qa_gate" in redone["canvas"]["nodes"]

    # Concurrent CLI + MCP + Store patch attempts against the same baseRev=3:
    # Exactly ONE writer MUST win rev=4; all others MUST fail cleanly with REV_CONFLICT (zero JSON corruption).
    def worker_store() -> str:
        try:
            store.patch_canvas("roundtrip-flow", 3, [{"op": "replace", "path": "/title", "value": "Win Store"}], source="ui")
            return "OK"
        except CanvasValidationError as err:
            return err.code

    def worker_mcp() -> str:
        res = _call_mcp_tool(
            "canvas_patch",
            {"canvasId": "roundtrip-flow", "baseRev": 3, "ops": [{"op": "replace", "path": "/title", "value": "Win MCP"}], "cwd": str(tmp_path)},
        )
        return "OK" if res.get("ok") else str(res.get("code") or "ERR")

    def worker_cli() -> str:
        ops_str = json.dumps([{"op": "replace", "path": "/title", "value": "Win CLI"}])
        code, res = _run_cli(["patch", "roundtrip-flow", "--base-rev", "3", "--ops-json", ops_str, "--source", "cli"], tmp_path)
        return "OK" if code == 0 and res.get("ok") else str(res.get("code") or "ERR")

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        outcomes = [f.result() for f in [pool.submit(worker_store), pool.submit(worker_mcp), pool.submit(worker_cli)]]

    assert outcomes.count("OK") == 1, f"Expected exactly 1 winner, got {outcomes}"
    assert outcomes.count("REV_CONFLICT") == 2, f"Expected 2 REV_CONFLICT losers, got {outcomes}"
    final_doc = store.get_canvas("roundtrip-flow")["canvas"]
    assert final_doc["rev"] == 4
    assert final_doc["title"] in {"Win Store", "Win MCP", "Win CLI"}
