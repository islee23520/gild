"""End-to-end isolated CLI tests for canvas_cli.py and agy-omo canvas shortcut."""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
from typing import Dict, List, Optional, Tuple

import agy_omo_shortcuts
from canvas_schema import JsonMap
from dag_store import DagCache

_CANVAS_CLI = Path(__file__).resolve().parent.parent / "plugins" / "omo-native" / "scripts" / "canvas_cli.py"


def _run_cli(args: List[str], cwd: Path, stdin_text: Optional[str] = None) -> Tuple[int, Dict[str, object], str]:  # noqa: OBJECT_OK
    cmd = [sys.executable, "-I", "-B", str(_CANVAS_CLI), *args]
    proc = subprocess.run(cmd, cwd=str(cwd), input=stdin_text, capture_output=True, text=True, encoding="utf-8")
    return proc.returncode, json.loads(proc.stdout), proc.stderr


def test_canvas_registered_in_shortcuts() -> None:
    assert agy_omo_shortcuts.PY_SCRIPT_MAP.get("canvas") == "canvas_cli.py"
    assert "canvas" in agy_omo_shortcuts.SHORTCUT_NAMES


def test_cli_create_list_show_and_run_summary_projection(tmp_path: Path) -> None:
    rc, created, _ = _run_cli(["create", "demo-bj", "--title", "Branch Demo", "--template", "branch-join", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc == 0 and created["ok"] is True
    canvas = created["canvas"]
    assert isinstance(canvas, dict) and canvas["id"] == "demo-bj" and canvas["rev"] == 0
    assert "branch_check" in canvas["nodes"]

    rc_list, listed, _ = _run_cli(["list", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_list == 0 and listed["ok"] is True
    items = listed["items"]
    assert isinstance(items, list) and len(items) == 1 and items[0]["id"] == "demo-bj"

    rc_show, shown, _ = _run_cli(["show", "demo-bj", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_show == 0 and shown["ok"] is True and shown["staged"] is None and shown["runSummary"] is None

    DagCache("demo-bj", cwd=str(tmp_path), kind="dag").set("agent_plan", "fp-plan", '{"ok": true}', status="completed", route="sora", model="neon")
    rc_show2, shown2, _ = _run_cli(["show", "demo-bj", "--cwd", str(tmp_path), "--json"], tmp_path)
    summary = shown2["runSummary"]
    assert rc_show2 == 0 and isinstance(summary, dict) and summary["nodes"]["agent_plan"]["status"] == "completed"


def test_cli_create_with_custom_nodes_and_edges_json(tmp_path: Path) -> None:
    nodes: JsonMap = {"a1": {"id": "a1", "kind": "agent", "label": "Solo", "position": {"x": 10, "y": 20}, "inputs": [], "outputs": [], "config": {"prompt": "say hi"}}}
    rc, res, _ = _run_cli(["create", "custom-one", "--nodes-json", json.dumps(nodes), "--edges-json", "{}", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc == 0 and res["ok"] is True
    assert list(res["canvas"]["nodes"].keys()) == ["a1"]  # type: ignore[index]


def test_cli_patch_stdin_conflict_test_fail_and_undo_redo(tmp_path: Path) -> None:
    assert _run_cli(["create", "pflow", "--template", "branch-join", "--cwd", str(tmp_path), "--json"], tmp_path)[0] == 0
    ops = [{"op": "test", "path": "/title", "value": "pflow"}, {"op": "replace", "path": "/title", "value": "Updated Title"}]
    rc_ok, patched, _ = _run_cli(["patch", "pflow", "--base-rev", "0", "--stdin", "--summary", "rename", "--cwd", str(tmp_path), "--json"], tmp_path, json.dumps(ops))
    assert rc_ok == 0 and patched["ok"] is True and patched["stageOnly"] is False
    assert patched["canvas"]["rev"] == 1 and patched["canvas"]["title"] == "Updated Title"  # type: ignore[index]

    rc_stale, stale_err, _ = _run_cli(["patch", "pflow", "--base-rev", "0", "--stdin", "--cwd", str(tmp_path), "--json"], tmp_path, json.dumps([{"op": "replace", "path": "/title", "value": "Nope"}]))
    assert rc_stale == 1 and stale_err["ok"] is False and stale_err["code"] == "REV_CONFLICT"

    rc_test_fail, test_err, _ = _run_cli(["patch", "pflow", "--base-rev", "1", "--stdin", "--cwd", str(tmp_path), "--json"], tmp_path, json.dumps([{"op": "test", "path": "/title", "value": "Wrong"}]))
    assert rc_test_fail == 1 and test_err["ok"] is False and test_err["code"] == "PATCH_TEST_FAILED"

    rc_undo, undone, _ = _run_cli(["undo", "pflow", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_undo == 0 and undone["ok"] is True and undone["canvas"]["rev"] == 2 and undone["canvas"]["title"] == "pflow"  # type: ignore[index]

    rc_redo, redone, _ = _run_cli(["redo", "pflow", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_redo == 0 and redone["ok"] is True and redone["canvas"]["rev"] == 3 and redone["canvas"]["title"] == "Updated Title"  # type: ignore[index]


def test_cli_voice_patch_forces_staged_and_resolve_cancel_confirm(tmp_path: Path) -> None:
    assert _run_cli(["create", "vflow", "--template", "default", "--cwd", str(tmp_path), "--json"], tmp_path)[0] == 0
    voice_ops = json.dumps([{"op": "replace", "path": "/title", "value": "Voice Draft"}])
    patch_base = ["patch", "vflow", "--base-rev", "0", "--ops-json", voice_ops, "--source", "voice", "--session", "sess-v", "--cwd", str(tmp_path), "--json"]

    rc_v1, staged1, _ = _run_cli(patch_base, tmp_path)
    assert rc_v1 == 0 and staged1["ok"] is True and staged1["stageOnly"] is True and staged1["canvas"]["rev"] == 0  # type: ignore[index]
    sid1 = str(staged1["staged"]["stagedId"])  # type: ignore[index]

    rc_show, shown, _ = _run_cli(["show", "vflow", "--session", "sess-v", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_show == 0 and shown["staged"]["stagedId"] == sid1  # type: ignore[index]

    rc_cancel, canceled, _ = _run_cli(["staged-resolve", "vflow", "--staged-id", sid1, "--action", "cancel", "--session", "sess-v", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_cancel == 0 and canceled["ok"] is True and canceled["resolved"] == {"stagedId": sid1, "action": "cancel"} and canceled["canvas"]["rev"] == 0  # type: ignore[index]

    rc_v2, staged2, _ = _run_cli(patch_base, tmp_path)
    sid2 = str(staged2["staged"]["stagedId"])  # type: ignore[index]
    assert rc_v2 == 0

    rc_confirm, confirmed, _ = _run_cli(["staged-resolve", "vflow", "--staged-id", sid2, "--action", "confirm", "--session", "sess-v", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_confirm == 0 and confirmed["ok"] is True and confirmed["resolved"] == {"stagedId": sid2, "action": "confirm"}
    assert confirmed["canvas"]["rev"] == 1 and confirmed["canvas"]["title"] == "Voice Draft"  # type: ignore[index]


def test_cli_compile_pure_dag_run_dry_run_and_errors(tmp_path: Path) -> None:
    _run_cli(["create", "bj", "--template", "branch-join", "--cwd", str(tmp_path), "--json"], tmp_path)
    _run_cli(["create", "def1", "--template", "default", "--cwd", str(tmp_path), "--json"], tmp_path)

    rc_comp, compiled, _ = _run_cli(["compile", "bj", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_comp == 0 and compiled["ok"] is True
    assert compiled["waves"] == [["agent_plan"], ["branch_check"], ["agent_false", "agent_true"], ["join_merge"]]

    rc_pure_ok, pure_ok, _ = _run_cli(["compile", "def1", "--pure-dag", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_pure_ok == 0 and pure_ok["ok"] is True and pure_ok["key"] == "def1"

    rc_pure_err, pure_err, _ = _run_cli(["compile", "bj", "--pure-dag", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_pure_err == 1 and pure_err["ok"] is False and pure_err["code"] == "UNSUPPORTED_IN_PURE_DAG"

    rc_run, dry, _ = _run_cli(["run", "bj", "--dry-run", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_run == 0 and dry["ok"] is True and dry["dryRun"] is True and dry["key"] == "bj"

    rc_missing, missing_err, _ = _run_cli(["show", "does-not-exist", "--cwd", str(tmp_path), "--json"], tmp_path)
    assert rc_missing == 1 and missing_err["ok"] is False and missing_err["code"] == "NOT_FOUND"

    rc_bad_json, bad_json_err, _ = _run_cli(["patch", "bj", "--base-rev", "0", "--stdin", "--cwd", str(tmp_path), "--json"], tmp_path, "{not-valid")
    assert rc_bad_json == 1 and bad_json_err["ok"] is False and bad_json_err["code"] == "INVALID_JSON"
