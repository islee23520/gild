# `tests/`

## OVERVIEW
78 pytest suites (plus `conftest.py` and standalone MIT `quality_ast_gate.py`) validating standalone `v4.0.0` zero-`omo-ai` independence (`OMO_AI_ROOT=/nonexistent`), Python 3.8+ compatibility & `<= 250` pure-LOC static AST gates, `agy plugin validate --strict`, public-repo privacy gate, Rust `gild-agent-core` multicall & TLA+ invariants, Organic Auto-Goal enforcer, Hierarchical Nested `AGENTS.md` injection, standalone MIT engines (`agent-lsp`, `cua-driver`, `bsk`, `ast-grep`, pure-Python `sessions`, `gh`/`query`, `omo-memory`), official 3-tier CLI↔GUI bridge, native statusline deduplication, `hc` lanes, and canonical-payload fleet deployment.

## WHERE TO LOOK
| Group | Key Test Files |
|---|---|
| Quality, AST & strict manifest gates | `quality_ast_gate.py`, `test_python38_and_quality_gates.py` (Py3.8 AST, f-string backslash ban, `<= 250` pure LOC, `agy_print_runner` + `stale_restart_guard` invariants, `agy plugin validate --strict`), `test_doc_manifest_parity.py`, `test_public_repo_privacy_gate.py` |
| Standalone MIT engines & shortcuts | `test_lsp_agent_lsp.py`, `test_lsp_mutation_and_verify.py`, `test_engine_installer.py`, `test_browser_bsk_standalone.py`, `test_ast_grep_standalone.py`, `test_sessions_standalone.py`, `test_gh_query_standalone.py` |
| Auto-Goal, Nested `AGENTS.md` & Rust core | `test_auto_goal_enforcer.py`, `test_nested_agents_md.py`, `test_native_core_rust_and_tla.py`, `test_stale_restart_guard.py` |
| Hook, MCP & memory contracts | `test_hook_and_mcp_wiring_audit.py`, `test_hook_mcp_contract.py`, `test_surface_hooks_and_parity.py`, `test_mcp_smoke.py`, `test_omo_memory_personas.py`, `test_omo_paths_and_memory_lock.py`, `test_agy_omo_shortcuts.py` |
| Routing, model chains & `hc` lanes | `test_omo_effective_models.py`, `test_external_agents.py`, `test_hc_native_lanes.py`, `test_hc_lane_lifecycle.py`, `test_astra_policy.py`, `test_agy_omo_config.py`, `test_omo_hybrid_and_direct_mode.py`, `test_omo_harness_and_agents.py` |
| Install profiles, fleet deploy & ops | `test_install_profiles_and_conflicts.py`, `test_install_and_deploy.py`, `test_fleet_v4_upgrade_and_receipts.py`, `test_continuation_and_fleet_auto_deploy.py`, `test_tool_updates.py`, `test_plugin_self_update.py`, `test_windows_reliability.py`, `test_gui_bridge.py`, `test_issue_channel.py` |
| Statusline & `.omo/` scanning | `test_statusline.py`, `test_statusline_native_dedupe.py`, `test_statusline_dynamic_pipeline.py`, `test_statusline_interactive.py`, `test_omo_gitignore_and_workspace_scan.py`, `test_interrupted_todo_resume.py` |

## CONVENTIONS
- **Hermetic Temp Isolation**: Always `monkeypatch` `HOME`, `OMO_HOME`, `OMO_MEMORY_HOME`, `hook_state.SURFACE_BASE`, `init_deep_advisor.STATE_DIR`, and `skill_resolver.*_SKILLS_DIR` to `tmp_path` — never mutate live `~/.gemini/` or `~/.omo/` state.
- **Automatic AST Quality Gate Discovery**: `test_python38_and_quality_gates.py` automatically audits every `.py` under `plugins/`, `statusline/`, `install.py`, and `tests/quality_ast_gate.py` through `tests/quality_ast_gate.py` (`<= 250` pure LOC, Py3.8+ AST, zero bare/broad `except:`, no unannotated `dict`/`object` escapes).
- **Zero-`omo-ai` Clean Environment**: Every test suite must pass with `env -u OMO_AI_ROOT OMO_AI_ROOT=/nonexistent` and zero external `omo-ai` checkout.
- **Real-Surface Assertions**: Assert exact behavioral outcomes (git commits, JSON-RPC stdio replies, `gild-agent-core` CLI outputs, `py_compile`, `agy plugin validate --strict`), avoiding tautological mocks.

## COMMANDS
```bash
env -u OMO_AI_ROOT OMO_AI_ROOT=/nonexistent pytest -q
env -u OMO_AI_ROOT OMO_AI_ROOT=/nonexistent pytest -q tests/test_python38_and_quality_gates.py
```
