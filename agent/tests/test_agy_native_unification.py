"""Integration tests for agy-native unification across MCP, external_agents, DAG, /schedule, /init-deep, and gild lanes."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import subprocess
import sys

import pytest

NATIVE_SCRIPTS = Path(__file__).resolve().parent.parent / "plugins" / "omo-native" / "scripts"
BUNDLE_SCRIPTS = Path(__file__).resolve().parent.parent / "plugins" / "omo-bundle" / "scripts"
for _p in (str(NATIVE_SCRIPTS), str(BUNDLE_SCRIPTS)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import dag_run  # noqa: E402
import dag_store  # noqa: E402
import external_agents as ea  # noqa: E402
import hc_lifecycle  # noqa: E402
import init_deep_advisor  # noqa: E402
import omo_memory_core as mem_core  # noqa: E402
import omo_memory_mcp as mem_mcp  # noqa: E402
import omo_memory_ops as mem_ops  # noqa: E402
import repo_onboard  # noqa: E402


def test_memory_mcp_admin_exposes_autolink_debloat_audit_and_persona_oversized(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OMO_MEMORY_HOME", str(tmp_path / "memhome"))
    ws = tmp_path / "ws"
    ws.mkdir()
    ident = mem_core.resolve_identity(cwd=str(ws))
    mem_core.init_repo(ident)
    ident["exists"] = True
    mem_core.mutate_memory(ident, "create", "note1", file_path="notes/orion-service.md", description="Orion", file_text="# Orion Service\n")
    mem_core.mutate_memory(ident, "create", "note2", file_path="notes/summary.md", description="Sum", file_text="Uses Orion Service daily.\n")

    al = mem_mcp.handle_call("omo_memory_admin", {"action": "autolink", "dry_run": True, "cwd": str(ws)})
    assert al["ok"] is True and al["links_added"] == 1

    db = mem_mcp.handle_call("omo_memory_admin", {"action": "debloat", "threshold": 1024, "cwd": str(ws)})
    assert db["ok"] is True and isinstance(db["oversized"], list)

    au = mem_mcp.handle_call("omo_memory_admin", {"action": "audit", "cwd": str(ws)})
    assert isinstance(au["issues"], list)

    prep = mem_ops.prepare_persona_run(ident, persona="dream", cwd=str(ws))
    assert "oversizedCount" in prep and "autolink" in str(prep["personaContext"])


def test_external_agents_failure_attaches_structured_envelope_and_evidence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OMO_DISABLE_HC_LANES", "1")
    monkeypatch.setattr(ea, "find_binary", lambda name: "/fake/codex" if name == "codex" else None)
    monkeypatch.setattr(ea, "probe_harnesses", lambda live_check=False: {"codex": {"installed": True, "usable": True, "path": "/fake/codex"}})
    monkeypatch.setattr(
        ea,
        "_exec_harness",
        lambda *_a, **_kw: (1, None, "", "HTTP 429 Too Many Requests; Retry-After: 30"),
    )
    res = ea.run_agent(harness="codex", role="reviewer", prompt="audit", cwd=str(tmp_path), fallback="none", execution_mode="direct")
    assert res["ok"] is False
    assert res["failureEvidence"]["reason"] == "provider_rate_limited"
    assert res["failureEvidence"]["retry_after_ms"] == 30_000
    assert res["failureEnvelope"]["failure_class"] == "provider_rate_limited"
    assert res["failureEnvelope"]["retryable"] is True


def test_dag_run_supports_procedure_files_cache_bust_and_verify_cmd(tmp_path: Path) -> None:
    ws = tmp_path / "dag-ws"
    ws.mkdir()
    proc_file = ws / "doctrine.md"
    proc_file.write_text("# Rule v1\nAlways run unit tests.\n", encoding="utf-8")

    graph = dag_run.waves([
        {
            "id": "build",
            "prompt": "Implement feature",
            "agent": "quick",
            "tier": "Gemini Neon (Medium)",
            "procedureFiles": ["doctrine.md"],
            "verifyCmd": [sys.executable, "-c", "print('ok')"],
        }
    ])
    calls: list[str] = []

    async def fake_agent(prompt: str, **_kw: object) -> str:
        calls.append(prompt)
        return "done"

    async def fake_parallel(group: list, fn) -> list:
        for item in group:
            await fn(item)
        return []

    cache = dag_store.DagCache("unify-test", cwd=str(ws), conv_id="conv-1")
    asyncio.run(dag_run.execute(graph, cache, fake_agent, fake_parallel))
    assert len(calls) == 1 and "Always run unit tests." in calls[0]

    # Second run hits cache when procedure file is unchanged
    asyncio.run(dag_run.execute(graph, cache, fake_agent, fake_parallel))
    assert len(calls) == 1

    # Editing procedure file automatically invalidates DagCache!
    proc_file.write_text("# Rule v2\nAlso run integration tests.\n", encoding="utf-8")
    asyncio.run(dag_run.execute(graph, cache, fake_agent, fake_parallel))
    assert len(calls) == 2 and "Also run integration tests." in calls[1]

    # Failing verifyCmd fails the node even if agent returned text
    bad_graph = dag_run.waves([
        {
            "id": "bad_check",
            "prompt": "Run",
            "agent": "quick",
            "tier": "Gemini Neon (Medium)",
            "verifyCmd": [sys.executable, "-c", "import sys; print('boom'); sys.exit(1)"],
        }
    ])
    cache2 = dag_store.DagCache("unify-fail", cwd=str(ws), conv_id="conv-2")
    with pytest.raises(dag_store.DagStoreError, match="verifyCmd failed"):
        asyncio.run(dag_run.execute(bad_graph, cache2, fake_agent, fake_parallel))


def test_unified_schedule_init_deep_and_lanes_surfaces(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    repo = tmp_path / "demo-repo"
    repo.mkdir()
    subprocess.run(["git", "-C", str(repo), "init", "-b", "main"], check=True, capture_output=True)

    specs = repo_onboard.recommend_monitors([{"name": "demo-repo", "path": str(repo)}])
    assert all("agySchedule" in s and "CronExpression" in s["agySchedule"] and "Prompt" in s["agySchedule"] for s in specs)

    rc_id = init_deep_advisor.main(["scan-repos", "--root", str(tmp_path)])
    assert rc_id == 0
    scan_out = json.loads(capsys.readouterr().out)
    assert scan_out["ok"] is True and any(r["name"] == "demo-repo" for r in scan_out["repos"])

    rc_ln = hc_lifecycle.main(["check-op", "lane.status"])
    assert rc_ln == 0
    lane_out = json.loads(capsys.readouterr().out)
    assert lane_out["allowed"] is True and lane_out["policy"] == "allowed"
