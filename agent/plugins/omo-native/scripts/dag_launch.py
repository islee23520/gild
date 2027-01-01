#!/usr/bin/env python3
"""Workflow runtime module closure, transport wrapping, isolated runner, and launcher for `dag_run`."""
from __future__ import annotations

import json, os, shutil, subprocess, sys, tempfile  # noqa: E401
from pathlib import Path
from typing import TYPE_CHECKING, Final, List, Optional, Tuple

from dag_locks import JsonMap

if TYPE_CHECKING:
    from dag_run import Agent, Parallel, TokensFn

WORKFLOW_RUNTIME_MODULES: Final[Tuple[str, ...]] = (
    "completion_check.py",
    "dag_locks.py",
    "dag_orchestration.py",
    "dag_launch.py",
    "dag_run.py",
    "dag_store.py",
    "dag_swarm_observer.py",
    "hook_state.py",
    "monitor_contract.py",
    "omo_workspace_scan.py",
    "orchestration_focus.py",
    "proc_liveness.py",
)

_TRANSPORT_ENV_KEYS: Final[Tuple[str, ...]] = (
    "TMPDIR",
    "TEMP",
    "TMP",
    "NODE_COMPILE_CACHE",
    "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
    "AGY_OMO_CONFIG_PATH",
    "OMO_CONFIG_PATH",
    "OMO_SURFACE_BASE",
    "PATH",
)


def transport(command: List[str], cwd: Path, timeout: int) -> List[str]:
    dr = sys.modules.get("dag_run")
    sh = getattr(dr, "shutil", shutil) if dr is not None else shutil
    hc = sh.which("hc")
    if not hc or os.environ.get("OMO_DISABLE_HC_LANES", "").strip() == "1":
        return command
    argv = [hc, "exec", "--cwd", str(cwd), "--timeout", str(timeout + 30)]
    for key in _TRANSPORT_ENV_KEYS:
        if os.environ.get(key):
            argv.extend(["--env", f"{key}={os.environ[key]}"])
    return [*argv, "--", *command]


_ORIG_TRANSPORT = transport


async def workflow(folder: str, agent: Agent, parallel: Parallel, conversation: str, tokens_fn: Optional[TokensFn] = None) -> None:
    import dag_run  # noqa: PLC0415

    root = Path(folder)
    spec = json.loads((root / "input.json").read_text(encoding="utf8"))
    with (root / "started").open("x", encoding="utf8") as marker:
        marker.write(conversation)
    cache = dag_run.DagCache(spec["key"], cwd=spec["cwd"], conv_id=conversation, kind=spec.get("kind", ""), budget=spec.get("budget"))
    ids = await dag_run.execute(spec["waves"], cache, agent, parallel, tokens_fn=tokens_fn)
    (root / "done.json").write_text(json.dumps({"conversation": conversation, "children": ids}), encoding="utf8")


def launch(filename: str, cwd: str, timeout: int) -> JsonMap:
    import agy_omo_config  # noqa: PLC0415
    import dag_run  # noqa: PLC0415
    import omo_hybrid_policy as hp  # noqa: PLC0415
    import omo_workspace_scan as ws_scan  # noqa: PLC0415

    dr_find = getattr(dag_run, "find_binary", None)
    if callable(dr_find):
        find_bin = dr_find
    else:
        from harness_probe import find_binary as find_bin  # noqa: PLC0415
    dr_transport = getattr(dag_run, "transport", None)
    transport_fn = dr_transport if callable(dr_transport) and dr_transport is not _ORIG_TRANSPORT else transport
    sp = getattr(dag_run, "subprocess", subprocess)
    sh = getattr(dag_run, "shutil", shutil)

    work = Path(cwd).resolve(strict=True)
    spec = json.loads((work / filename).read_text(encoding="utf-8-sig"))
    if not isinstance(spec, dict) or not dag_run._valid_id(spec.get("key", "")) or not (1 <= timeout <= 570):
        raise dag_run.DagStoreError("expected valid graph key and timeout 1..570 seconds")
    graph, agy = dag_run.waves(spec.get("nodes", [])), find_bin("agy")
    if not agy:
        raise dag_run.DagStoreError("agy executable not found")
    cfg = agy_omo_config.load_agy_omo_config(cwd=str(work))[0]
    _, model = hp.resolve_active_session_model(cfg)
    model = model or agy_omo_config.get_orchestrator_model(cwd=str(work)) or "gemini-pro-orchestrator"
    command = [agy, "--no-server", "--model", model, "--print-timeout", f"{timeout}s", "--output-format", "json"]
    argv = transport_fn(command, work, timeout)
    via_hc, key, budget = (argv != command), spec["key"], (spec.get("budget") if isinstance(spec.get("budget"), dict) else None)
    mode = "hc" if via_hc else "native"
    dag_run._resolve(graph, via_hc, cwd=str(work))
    omo_root = Path(ws_scan.resolve_omo_root(str(work))) if not (work / ".omo").is_dir() else work
    runs_dir = (omo_root if (omo_root / ".omo").is_dir() else work) / ".omo" / "dags" / "runs"
    runs_dir.mkdir(parents=True, exist_ok=True)
    lock = runs_dir / f"{dag_run._safe_name(key)}.json.lock"
    try:
        lock.mkdir()
    except FileExistsError as exc:
        raise dag_run.DagStoreError(f"DAG already running; check {lock}") from exc
    try:
        cache = dag_run.DagCache(key, cwd=str(work), kind=str(spec.get("kind") or ""), budget=budget)
        modules = getattr(dag_run, "WORKFLOW_RUNTIME_MODULES", WORKFLOW_RUNTIME_MODULES)
        with tempfile.TemporaryDirectory(prefix="agy-graph-", dir=work) as folder:
            root = Path(folder)
            (root / "input.json").write_text(json.dumps({"key": key, "cwd": str(work), "waves": graph, "kind": str(spec.get("kind") or ""), "budget": budget}), encoding="utf8")
            for module in modules:
                sh.copyfile(Path(__file__).with_name(module), root / module)
            script = root / "run.py"
            script.write_text(f"import sys\nsys.path.insert(0, {folder!r})\nfrom dag_run import workflow\nawait workflow({folder!r}, agent, parallel, CONVERSATION_ID, tokens_fn=globals().get('tokens_used'))\nprint('DAG completed')\n", encoding="utf8")
            prompt = f"TASK: Execute my workflow exactly once using run_workflow with ScriptPath={json.dumps(str(script))} and Description=\"Run task graph\". Wait for completion. Only run_workflow and manage_task allowed. Do not edit the script or do its tasks yourself. Report completion or the exact tool error."
            try:
                proc = sp.run([*argv, "-p", prompt], cwd=str(work), capture_output=True, text=True, encoding="utf8", errors="replace", timeout=timeout + 50, stdin=sp.DEVNULL)
            except sp.TimeoutExpired as exc:
                raise dag_run.DagStoreError(f"{mode} coordinator timeout; check dag status before retrying") from exc
            if proc.returncode or not (root / "done.json").is_file():
                raise dag_run.DagStoreError(f"{mode} workflow failed (exit {proc.returncode}, no automatic retry): {(proc.stderr or proc.stdout).strip()[-1000:]}")
            receipt, summary = json.loads((root / "done.json").read_text(encoding="utf8")), cache.summary()
            selected = {n["id"]: summary["nodes"].get(n["id"]) for group in graph for n in group}
            if any(not n or n.get("status") != "completed" for n in selected.values()):
                raise dag_run.DagStoreError("incomplete workflow journal")
            return {"ok": True, "transport": mode, "key": key, "kind": summary["kind"], "model": model, **receipt, "nodes": selected}
    finally:
        lock.rmdir()
