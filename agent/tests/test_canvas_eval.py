"""TDD suite for canvas_eval async execution, projection, dry-run, and isolated runtime closure."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from typing import Awaitable, Callable, Dict, List, Optional

import pytest

from canvas_compiler import compile_canvas, project_dag_summary_to_canvas
from canvas_eval import WORKFLOW_RUNTIME_MODULES, canvas_waves, execute_canvas, launch_canvas
from canvas_schema import SCHEMA_VERSION, JsonMap, make_template_canvas
from canvas_store import CanvasStore
from dag_store import DagCache, DagStoreError

_SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "plugins" / "omo-native" / "scripts"


def _node(nid: str, kind: str = "agent", cfg: Optional[JsonMap] = None) -> JsonMap:
    return {
        "id": nid,
        "kind": kind,
        "label": nid,
        "position": {"x": 100, "y": 100},
        "inputs": [{"id": "in", "name": "In", "dataType": "any"}],
        "outputs": [{"id": "out", "name": "Out", "dataType": "json"}],
        "config": cfg if cfg is not None else {"prompt": f"run {nid}"},
    }


def _edge(eid: str, sn: str, sp: str, dn: str, dp: str, sem: str = "flow") -> JsonMap:
    return {"id": eid, "semantic": sem, "from": {"nodeId": sn, "portId": sp}, "to": {"nodeId": dn, "portId": dp}}


async def _mock_parallel(items: List[JsonMap], fn: Callable[[JsonMap], Awaitable[None]]) -> List[None]:
    return list(await asyncio.gather(*(fn(item) for item in items)))


class _FakeChild:
    def __init__(self, result: Optional[str] = None, err: Optional[BaseException] = None, conv_id: str = "conv-1", tokens: int = 0) -> None:
        self._result, self._err, self.conversation_id, self.tokens_used = result, err, conv_id, tokens

    def __await__(self):
        async def _run() -> str:
            if self._err is not None:
                raise self._err
            return str(self._result or "")

        return _run().__await__()


@pytest.mark.parametrize("branch_ok,expected_ran,expected_skipped", [(True, "agent_true", "agent_false"), (False, "agent_false", "agent_true")])
def test_execute_canvas_branch_join_paths_and_projection(tmp_path: Path, branch_ok: bool, expected_ran: str, expected_skipped: str) -> None:
    doc = make_template_canvas(f"bj-{str(branch_ok).lower()}", "Branch Join", "branch-join")
    compiled = compile_canvas(doc)
    waves = canvas_waves(compiled["nodes"])
    cache = DagCache(compiled["key"], cwd=str(tmp_path), kind=compiled["kind"])
    called_roles: List[str] = []

    def fake_agent(prompt: str, **kwargs: object) -> _FakeChild:  # noqa: OBJECT_OK
        role = str(kwargs["role"])
        called_roles.append(role)
        if role == "agent_plan":
            return _FakeChild(json.dumps({"ok": branch_ok, "plan": "step1"}), conv_id=f"c-{role}", tokens=25)
        return _FakeChild(json.dumps({"doneBy": role}), conv_id=f"c-{role}", tokens=15)

    convs = asyncio.run(execute_canvas(waves, cache, fake_agent, _mock_parallel))
    assert called_roles == ["agent_plan", expected_ran]
    assert set(convs.keys()) == {"agent_plan", expected_ran}

    summary = cache.summary()
    nodes = summary["nodes"]
    assert nodes["branch_check"]["result"] == ("true" if branch_ok else "false")
    assert nodes[expected_ran]["status"] == "completed"
    assert nodes[expected_skipped]["status"] == "skipped" and nodes[expected_skipped]["error"] == "branch not taken"
    assert list(json.loads(nodes["join_merge"]["result"]).keys()) == [expected_ran]
    assert summary["budget"]["tokens_used"] == 40

    proj = project_dag_summary_to_canvas(doc, summary)
    assert "note_overview" not in proj["nodes"] and proj["nodes"][expected_skipped]["status"] == "skipped"

    called_roles.clear()
    asyncio.run(execute_canvas(waves, cache, fake_agent, _mock_parallel))
    assert called_roles == [] and cache.summary()["nodes"]["agent_plan"]["cached"] is True


@pytest.mark.parametrize("should_fail", [True, False])
def test_execute_canvas_error_edge_fires_only_on_upstream_failure(tmp_path: Path, should_fail: bool) -> None:
    doc: JsonMap = {
        "schemaVersion": SCHEMA_VERSION,
        "id": f"err-edge-{int(should_fail)}",
        "title": "Error Edge",
        "rev": 0,
        "nodes": {
            "risky": _node("risky", "agent", {"prompt": "Attempt risky operation"}),
            "happy": _node("happy", "agent", {"prompt": "Continue on success"}),
            "recover": _node("recover", "agent", {"prompt": "Recover from failure"}),
        },
        "edges": {"e_ok": _edge("e_ok", "risky", "out", "happy", "in", "flow"), "e_err": _edge("e_err", "risky", "out", "recover", "in", "error")},
    }
    compiled = compile_canvas(doc)
    waves = canvas_waves(compiled["nodes"])
    cache = DagCache(compiled["key"], cwd=str(tmp_path), kind=compiled["kind"])
    called: List[str] = []
    prompts: Dict[str, str] = {}

    def fake_agent(prompt: str, **kwargs: object) -> _FakeChild:  # noqa: OBJECT_OK
        role = str(kwargs["role"])
        called.append(role)
        prompts[role] = prompt
        if role == "risky" and should_fail:
            return _FakeChild(err=RuntimeError("boom-disk-full"))
        return _FakeChild(f"ok:{role}", conv_id=f"c-{role}")

    asyncio.run(execute_canvas(waves, cache, fake_agent, _mock_parallel))
    nodes = cache.summary()["nodes"]
    if should_fail:
        assert called == ["risky", "recover"] and nodes["happy"]["status"] == "skipped" and "boom-disk-full" in prompts["recover"]
    else:
        assert called == ["risky", "happy"] and nodes["recover"]["status"] == "skipped" and nodes["recover"]["error"] == "no upstream error"


def test_execute_canvas_budget_abort(tmp_path: Path) -> None:
    doc = make_template_canvas("budget-cap", "Budget", "hybrid-swarm")
    compiled = compile_canvas(doc)
    cache = DagCache(compiled["key"], cwd=str(tmp_path), kind=compiled["kind"], budget={"max_tokens": 10})

    def fake_agent(prompt: str, **kwargs: object) -> _FakeChild:  # noqa: OBJECT_OK
        return _FakeChild("done", conv_id="c1", tokens=50)

    with pytest.raises(DagStoreError, match="budget exceeded"):
        asyncio.run(execute_canvas(canvas_waves(compiled["nodes"]), cache, fake_agent, _mock_parallel))
    assert cache.summary()["nodes"]["agent_verify"]["status"] == "skipped"


def test_launch_canvas_dry_run(tmp_path: Path) -> None:
    CanvasStore(str(tmp_path)).create_canvas("dry-demo", "Dry Demo", template="branch-join")
    plan = launch_canvas("dry-demo", str(tmp_path), timeout=60, dry_run=True)
    assert plan["ok"] is True and plan["dryRun"] is True and plan["key"] == "dry-demo"
    assert plan["waves"] == [["agent_plan"], ["branch_check"], ["agent_false", "agent_true"], ["join_merge"]]


def test_project_dag_summary_paused_elapsed_and_board_tail() -> None:
    doc = make_template_canvas("proj-demo", "Proj", "hybrid-swarm")
    summary: JsonMap = {
        "key": "proj-demo",
        "status": "paused",
        "phase": "Wave 2/3",
        "counts": {"total": 3, "completed": 1, "paused": 1, "pending": 1, "running": 0, "failed": 0, "skipped": 0, "other": 0},
        "board_tail": [{"ts": "2026-12-31T00:00:00Z", "sender": "swarm_workers", "channel": "#ops", "kind": "post", "text": "waiting"}],
        "budget": {"tokens_used": 100, "elapsed_seconds": 4.2},
        "nodes": {
            "agent_arch": {"status": "completed", "started_at": "2026-12-31T00:00:00Z", "completed_at": "2026-12-31T00:00:02.500000Z", "cached": True, "model": "gemini", "route": "architect", "error": None},
            "swarm_workers": {"status": "paused", "pauseReason": "awaiting_approval", "elapsed_seconds": 1.25, "cached": False, "model": "codex", "route": "swarm", "error": None},
        },
    }
    proj = project_dag_summary_to_canvas(doc, summary)
    assert proj["status"] == "paused" and proj["nodes"]["agent_arch"]["elapsed_seconds"] == 2.5
    assert proj["nodes"]["swarm_workers"]["pauseReason"] == "awaiting_approval" and proj["nodes"]["agent_verify"]["status"] == "pending"


def test_isolated_tempdir_workflow_runtime_modules_closure(tmp_path: Path) -> None:
    iso_dir, work_dir = tmp_path / "isolated_runtime", tmp_path / "workspace"
    iso_dir.mkdir(); work_dir.mkdir()
    for module in WORKFLOW_RUNTIME_MODULES:
        src = _SCRIPTS_DIR / module
        assert src.is_file(), f"missing runtime module: {module}"
        shutil.copyfile(src, iso_dir / module)

    compiled = compile_canvas(make_template_canvas("iso-bj", "Isolated BJ", "branch-join"))
    waves = canvas_waves(compiled["nodes"])
    (iso_dir / "input.json").write_text(json.dumps({"key": compiled["key"], "cwd": str(work_dir), "waves": waves, "kind": compiled["kind"]}), encoding="utf-8")

    runner = (
        "import asyncio, json, sys\n"
        f"sys.path.insert(0, {str(iso_dir)!r})\n"
        "from canvas_eval import canvas_workflow\n"
        "from dag_store import DagCache\n"
        "class C:\n"
        "  def __init__(self, r, cid): self.r, self.conversation_id = r, cid\n"
        "  def __await__(self):\n"
        "    async def _f(): return self.r\n"
        "    return _f().__await__()\n"
        "def ag(prompt, **kw):\n"
        "  role = kw['role']\n"
        "  return C(json.dumps({'ok': True}) if role == 'agent_plan' else f'ran:{role}', f'cid-{role}')\n"
        "async def par(items, fn): return list(await asyncio.gather(*(fn(i) for i in items)))\n"
        f"asyncio.run(canvas_workflow({str(iso_dir)!r}, ag, par, 'conv-iso-1'))\n"
        f"print(json.dumps(DagCache('iso-bj', cwd={str(work_dir)!r}, read_only=True).summary()))\n"
    )
    env = dict(os.environ, PYTHONPATH=str(iso_dir), PYTHONDONTWRITEBYTECODE="1")
    proc = subprocess.run([sys.executable, "-I", "-B", "-c", runner], capture_output=True, text=True, env=env, timeout=30)
    assert proc.returncode == 0, f"isolated subprocess failed:\n{proc.stderr}"
    summary = json.loads(proc.stdout)
    assert (iso_dir / "done.json").is_file() and summary["nodes"]["join_merge"]["status"] == "completed"
