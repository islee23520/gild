#!/usr/bin/env python3
"""Tests for token-hygiene guards: bounded `<agreements>` projection and `review-round-cap`."""
from __future__ import annotations

import json
from pathlib import Path
import sys

import pytest

AGENT_ROOT = Path(__file__).resolve().parent.parent
NATIVE_SCRIPTS = AGENT_ROOT / "plugins" / "omo-native" / "scripts"
BUNDLE_SCRIPTS = AGENT_ROOT / "plugins" / "omo-bundle" / "scripts"
for p in (NATIVE_SCRIPTS, BUNDLE_SCRIPTS):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import doom_loop_guard  # noqa: E402
import hook_pre_tool  # noqa: E402
import omo_memory_core  # noqa: E402
import omo_memory_projection  # noqa: E402


def test_agreements_projection_strips_event_comments_and_caps_size(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OMO_MEMORY_HOME", str(tmp_path / "mem"))
    ws = tmp_path / "proj"
    ws.mkdir()
    ident = omo_memory_core.resolve_identity(cwd=str(ws))
    omo_memory_core.init_repo(ident)
    big_entries = [
        f"- [ag-{i:03d}] (project; since 2026-12-01; status: active) Standing agreement entry number {i} " + ("x" * 180)
        for i in range(1, 140)
    ]
    event_comments = [f"<!-- agreement-event: {'a' * 60}{i:04d} -->" for i in range(40)]
    body = "\n".join(big_entries + event_comments) + "\n"
    omo_memory_core.mutate_memory(ident, "create", "seed oversized agreements", file_path="system/agreements.md", description="Working agreements", file_text=body)

    proj = omo_memory_projection.render_projection(ident)
    assert proj is not None
    assert "<!-- agreement-event:" not in proj
    ag_start = proj.index("<agreements>")
    ag_end = proj.index("</agreements>") + len("</agreements>")
    ag_block = proj[ag_start:ag_end]
    assert len(ag_block.encode("utf-8")) <= omo_memory_projection.DEFAULT_MAX_AGREEMENTS_BYTES + 256
    assert "agreements truncated to latest entries" in ag_block
    assert "ag-139" in ag_block
    assert "ag-001" not in ag_block


def test_review_round_cap_blocks_round_4_across_subagent_and_mcp_and_resets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OMO_HOME", str(tmp_path / ".omo"))
    monkeypatch.setenv("OMO_SURFACE_BASE", str(tmp_path / "surface"))
    monkeypatch.delenv("OMO_MAX_REVIEW_ROUNDS", raising=False)
    conv_id = "conv-review-cap-1"
    cwd = str(tmp_path)

    sub_payload = json.dumps({
        "conversationId": conv_id,
        "cwd": cwd,
        "toolCall": {"name": "invoke_subagent", "args": {"TypeName": "codex-reviewer", "Model": "pro"}},
    })
    mcp_payload = json.dumps({
        "conversationId": conv_id,
        "cwd": cwd,
        "toolCall": {
            "name": "call_mcp_tool",
            "args": {
                "ServerName": "omo-native_agents",
                "ToolName": "run",
                "Arguments": {"category": "gate-reviewer", "role": "reviewer", "prompt": "audit"},
            },
        },
    })
    direct_mcp_payload = json.dumps({
        "conversationId": conv_id,
        "cwd": cwd,
        "toolCall": {"name": "mcp_omo-native_agents_run", "args": {"category": "gate-reviewer", "role": "reviewer"}},
    })
    worker_payload = json.dumps({
        "conversationId": conv_id,
        "cwd": cwd,
        "toolCall": {
            "name": "call_mcp_tool",
            "args": {
                "ServerName": "omo-native_agents",
                "ToolName": "run",
                "Arguments": {"category": "deep-low", "role": "implementer", "prompt": "code"},
            },
        },
    })

    # Avoid harness probe denial on codex-reviewer during unit test
    import subagent_model_guard  # noqa: PLC0415

    monkeypatch.setattr(subagent_model_guard, "check_subagent_model_policy", lambda _inp: None)

    assert hook_pre_tool.evaluate_pre_tool(sub_payload)["decision"] == "allow"
    assert hook_pre_tool.evaluate_pre_tool(mcp_payload)["decision"] == "allow"
    assert hook_pre_tool.evaluate_pre_tool(direct_mcp_payload)["decision"] == "allow"

    # 4th reviewer launch in the same autonomous run is blocked across all surfaces
    v4 = hook_pre_tool.evaluate_pre_tool(sub_payload)
    assert v4["decision"] == "deny" and "review-round-cap" in v4["reason"]
    v4_mcp = hook_pre_tool.evaluate_pre_tool(mcp_payload)
    assert v4_mcp["decision"] == "deny" and "review-round-cap" in v4_mcp["reason"]

    # Non-reviewer implementer calls are never blocked
    assert hook_pre_tool.evaluate_pre_tool(worker_payload)["decision"] == "allow"

    # Reset on new user turn restores fresh 3-round budget
    doom_loop_guard.reset_review_rounds(conv_id)
    assert hook_pre_tool.evaluate_pre_tool(mcp_payload)["decision"] == "allow"

    # OMO_MAX_REVIEW_ROUNDS=0 disables cap
    monkeypatch.setenv("OMO_MAX_REVIEW_ROUNDS", "0")
    for _ in range(5):
        assert hook_pre_tool.evaluate_pre_tool(sub_payload)["decision"] == "allow"
