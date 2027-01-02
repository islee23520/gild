# PROJECT KNOWLEDGE BASE

**Generated:** 2026-12-29
**Commit:** 566a99e
**Version:** v5.3.0
**Branch:** main

## OVERVIEW
100% standalone MIT companion plugin suite (`omo-native` + `omo-bundle`) aligned with [`../docs/NORTH_STAR.md`](../docs/NORTH_STAR.md) (`agy`-native-first), bringing multi-agent cognitive tiering, 31 subagents (all tracked clean-room MIT), 41 native skills, 23 tracked MIT bundle skills, Rust native multicall hot-path binary (`crates/gild-agent-core`, `v5.3.0`: `pre-tool`, `post-tool`, `stop`, `statusline` with `model.quota_bucket` parity, `conv_dir_readonly`, and `bin/agy-omo-core -> gild-agent-core` live-reload compat alias), strict v1 runtime capability routing (`capability_routing.py`), post-compaction context-efficiency epoch guard, read-only `orchestrator_metrics` + `orchestrator_telemetry`, dual Python 3.9/3.14 AST quality gate, unified pre-driver Stop arbiter & Organic Auto-Goal premature-stop enforcement, Hierarchical Nested `AGENTS.md` lazy context injection, advisory `doom_loop_guard.py` & bounded in-process `post_edit_syntax.py`, zero-nag subagent startup diet & slimmed customization token budget, official 3-tier CLI↔GUI bridge, cross-OS fleet debug logging, pure-Python git-backed memory (`memfs`), native-deduplicated cross-platform statusline, and `herdr-core` (`hc`) fleet orchestration natively onto Antigravity (`agy`) — with zero external `omo-ai` dependency.

## CORE THESIS (NORTH STAR)
- **Thin Native Fabric, Standalone MIT OSS Stack**: `agy-omo-plugins` enhances Antigravity's native harness without becoming a fourth orchestration silo or requiring proprietary runtimes.
- **Explicitly Owns**:
  - `agy` lifecycle hooks, guardrails & Rust multicall hot path (`crates/gild-agent-core`, `SubagentModelTierGuard`, `auto_goal_enforcer.py`, `nested_agents_md.py`, `doom_loop_guard.py`, `post_edit_syntax.py`, normalized edit-error recovery & outcome-aware `agent-lsp` disk-writer receipts, `disabled_harnesses`, ToS sanitization, `claim-receipt` Stop gate)
  - Single-source path & runtime resolution (`omo_paths.py`, byte-identically mirrored into `omo-bundle` for `python3 -I` isolation) and OD-3 unified config precedence (`~/.omo/agy-omo.jsonc` write authority > optional read-only `~/.omo/omo.jsonc` legacy fallback > tracked MIT `default_model_chains.json`)
  - Cross-OS `hc` / `omo-native_relay` orchestration spine, pure-Python git-backed `omo-memory` & `sessions`, and cross-platform `statusline/`
  - Clean-room MIT tracked agents (`31` in `plugins/omo-native/agents/`) and skills (`41` native + `23` in `plugins/omo-bundle/skills/`), directly on disk for Antigravity static discovery
- **Integrates Standalone MIT OSS Engines (Opt-In / On-Demand)**:
  - **LSP**: `blackwell-systems/agent-lsp` (`v0.30.1`, MIT Go static binary) via `lsp_mcp.py` + `lsp_installer.py` (`agy-omo lsp install|doctor`)
  - **Desktop**: Dual-backend engine — `trycua/cua` Driver (`cua-driver-rs-v0.88.0`, MIT Driver only) + `lymvista/DeskDive` (`DeskDive v0.6.0-rc3`, Apache-2.0) + `AGY_DESKTOP_MCP_BIN` override via `computer_use_mcp.py` + `engine_installer.py` + `deskdive_installer.py` (`gild desktop install|use|doctor` / `agy-omo desktop install|doctor`)
  - **Browser**: `Tencent/BrowserSkill` (`bsk`, MIT) + native `/browser` via `bsk_mcp.py` (`agy-omo browser doctor`)
  - **AST Search**: `ast-grep` (MIT) via `ast_grep_mcp.py` + `ast_grep_runner.py` (probes `ast-grep` before `sg` to avoid Linux `shadow-utils` collision)
  - **GitHub & Data**: `gh` (`gh_shortcut.py`) + DuckDB (`query_shortcut.py`)
  - **Optional POSIX Child Threads**: `sisyphuslabs/fap-drivers` (`bun >= 1.5.0`) and `sisyphuslabs/omo-skills` remain strictly opt-in on POSIX; Windows refuses local FAP installs cleanly and redirects to `omo-native_relay` over `hc` via `fap_status`

## STRUCTURE
```
agy-omo-plugins/
├── install.py                  # Cross-platform standalone/lite installer (--target-home, auto hc-fleet deploy)
├── install.sh / install.ps1    # Zero-prereq standalone bootstrap wrappers
├── crates/gild-agent-core/        # Rust multicall hot-path binary (v5.3.0: pre-tool, post-tool, stop, statusline + model.quota_bucket; unsafe_code="forbid")
├── plugins/
│   ├── omo-native/             # 31 agents, 41 skills, 5 hooks, 10 MCPs, 165 scripts + default_model_chains.json
│   └── omo-bundle/             # 23 tracked MIT skills, 3 MCPs (bsk, ast-grep, omo-memory), 20 scripts (hookless)
├── statusline/                 # Live quota bar, model.quota_bucket native dedupe, GOAL badge, TUI cockpit & Claude bridge (24 .py + 1 .sh)
├── templates/herdr-core/       # 19 persistent `hc` agent templates (agy/codex/claude/grok)
└── tests/                      # 92 pytest suites + MIT quality_ast_gate.py (Py3.8 floor, 250-LOC, privacy gate, token budget & DO-NOT-TAKE guards)
```

## WHERE TO LOOK
| Task | Location | Notes |
|------|----------|-------|
| Install / profiles / fleet deploy | `install.py`, `plugins/omo-native/scripts/install_profile.py` | Default `--profile standalone` (`omo-native` + `omo-bundle`), `--profile lite`, `--target-home <dir>`, canonical source fleet deploy |
| Rust native hot-path binary | `crates/gild-agent-core/`, `plugins/omo-native/scripts/native_core_bin.py`, `native_core_hooks.py` | `v5.3.0` lockstep (`Cargo.toml` + `CORE_VERSION`); `stop.rs` fail-closed Stop fast-path + `conv_dir_readonly()`, `post_tool.rs` edit-recovery/LSP receipts & `nested_q/`, `statusline.rs` `model.quota_bucket`, `bin/agy-omo-core` live-reload compat alias |
| Single-source path resolver | `plugins/*/scripts/omo_paths.py` | Byte-identical in `omo-native` & `omo-bundle` for `python3 -I` isolation |
| Standalone MIT engine wrappers | `lsp_mcp.py`, `lsp_installer.py`, `computer_use_mcp.py`, `engine_installer.py`, `deskdive_installer.py`, `sessions_mcp.py`, `gh_shortcut.py`, `query_shortcut.py` | `agent-lsp v0.30.1`, `cua-driver-rs-v0.88.0`, `DeskDive v0.6.0-rc3` (Apache-2.0), pure-Python `sessions`, `gh`, DuckDB |
| Auto-Goal, Discipline & Nested `AGENTS.md` | `auto_goal_enforcer.py`, `nested_agents_md.py`, `doom_loop_guard.py`, `post_edit_syntax.py` | Unified refusal/approval Stop arbiter, heading-aware `nested_q/`, 3-strike doom-loop advisory, `<50ms` in-process syntax diagnostics |
| DAG, Canvas & HotL approvals | `dag_locks.py`, `dag_launch.py`, `dag_run.py`, `dag_store.py`, `canvas_approval.py`, `canvas_eval.py`, `canvas_mcp.py` | Atomic rwlock/journal primitives, isolated `run_workflow` launcher, hardware-signed HotL approval lifecycle & read-only MCP |
| CLI & short aliases | `plugins/omo-native/scripts/agy_omo.py`, `agy_omo_shortcuts.py`, `macos_permissions.py` | Canonical `gild` CLI surface (`lanes`, `init-deep`, `memory`, `loop`, `dag`, `canvas`, `monitor`, `orch`, `fleet`, `doctor`) + preserved compat aliases (`governor`, `onboard`, `wt-prune`, `ulw`, `agy-omo`) |
| Hooks, routing, `hc` fleet | `plugins/omo-native/scripts/` | See `plugins/omo-native/scripts/AGENTS.md` |
| Memfs, `ast-grep`, `bsk` MCP | `plugins/omo-bundle/scripts/` | See `plugins/omo-bundle/scripts/AGENTS.md` |
| Quota bar & probes | `statusline/` | See `statusline/AGENTS.md` |
| Quality & parity suites | `tests/` | See `tests/AGENTS.md` |
| Runtime plugin rules | `plugins/*/rules/AGENTS.md` | **NOT** project docs — injected into every `agy` session |

## CONVENTIONS
- **Byte-Identical `omo_paths.py` & `-I` Isolation**: `plugins/omo-native/scripts/omo_paths.py` and `plugins/omo-bundle/scripts/omo_paths.py` stay byte-identical (zero cross-plugin imports under `python3 -I`).
- **OD-3 Config Precedence**: Explicit path > project `.omo/agy-omo.jsonc` > project `.omo/omo.jsonc` > global `$OMO_HOME/agy-omo.jsonc` > global read-only `$OMO_HOME/omo.jsonc` > tracked MIT `default_model_chains.json`. `~/.omo/agy-omo.jsonc` is the sole write authority; `deploy_hc_fleet.py` never writes `omo.jsonc` unless `--sync-omo-config` is passed.
- **Python 3.8+ Compatibility Floor**: macOS system `/usr/bin/python3` is 3.9.6 and hooks/MCPs run under `python3 -I`. Use `from __future__ import annotations`, no `str.removeprefix`/`removesuffix`, no `A | B` runtime `isinstance`, no `tomllib`, and **no backslashes inside f-string `{...}` expressions**.
- **250 Pure LOC Ceiling (MIT `quality_ast_gate.py`)**: Every `.py` file under `plugins/`, `statusline/`, `install.py`, and `tests/quality_ast_gate.py` must pass `tests/quality_ast_gate.py` (`<= 250` pure LOC excluding blanks, `#`-only comments, and docstrings; zero bare `except:`; zero unannotated `dict`/`object` escapes without `# noqa: DICT_OK`/`# noqa: OBJECT_OK`).
- **Rust Core Lockstep**: Keep `crates/gild-agent-core/Cargo.toml`, `Cargo.lock`, and `native_core_bin.py` (`CORE_VERSION = "5.3.0"`) synchronized; any version mismatch cleanly falls back to Python.
- **Static Customization Token Budget & Live OmO Memory Parity**: Keep `plugins/omo-native/rules/AGENTS.md` `<= 7,500 B`, `plugins/omo-bundle/rules/AGENTS.md` `<= 1,600 B`, skill `description:` `<= 160` chars, agent `description:` `<= 180` chars, and combined static budget `<= 42,000` chars (`10,500` est. tok; enforced in `tests/test_v410_matrix_invariants.py`). OmO local memory (`~/.omo/memory/`) shares `Omo-Writer: memory-tool` commit trailers & default-ON interactive lifecycles (`memory.auto_nudges: false` or `memory.enabled: false` to opt out; child subagents stay silent), and `omo_upstream_adapter.py` selectively adapts live `omo` personas/engine/changelog while keeping `agy`-native layers isolated.
- **Windows vs POSIX Rendering**: `install_tree.py` and `hc_fleet_transport.py` share `render_python_commands` regex rewriting (`python3` -> `python`) for Windows `hooks.json`/`mcp_config.json`, normalize `%USERPROFILE%` paths, and retry transient Windows `os error 5`/`32` `hc file write` failures.
- **Canonical Source Fleet Deploy & Strict Receipts**: `deploy_hc_fleet.py` transfers canonical unfiltered repo payloads so remote hosts run target-side `install_profile.apply_post_copy_profile(...)`, safely cleans legacy symlink/manifest remnants without deleting mixed user files, and propagates any host/doctor failure to a nonzero exit code.
- **Cross-Harness Disable & Config**: `cross_harness.disabled_harnesses` in `~/.omo/agy-omo.jsonc` marks inactive CLIs unusable in `harness_probe`, routes via `agy` 3P Claude / Codex fallbacks, blocks disabled `hc` templates in `hc_lanes`, and hides dead statusline chips.
- **Auto-Release & `hc` Fleet Deploy**: Updating plugins or `statusline` deploys across all connected `hc` machines by default unless `--no-fleet` / `--local-only` or `OMO_IN_FLEET_DEPLOY=1` is set. Every release bumps `plugin.json`/`Cargo.toml`/`CORE_VERSION`, commits (no `Co-Authored-By`), tags `vX.Y.Z`, pushes `origin main` + tag, and deploys locally + across the fleet.

## ANTI-PATTERNS
- **Do NOT reintroduce external `omo-ai` runtime dependencies**: All 31 agents, 23 bundle skills, MCP servers, `default_model_chains.json`, and `tests/quality_ast_gate.py` are standalone clean-room MIT; `OMO_AI_ROOT=/nonexistent` must pass 100%.
- **Do NOT bridge raw `FAP_DRIVERS_SKILL_ROOTS` or `FAP_DRIVERS_MEMORY_ROOT`**: bypasses ToS sanitization and `RepoWriteLock`/`safe_rel_path`.
- **Do NOT collapse `hc_lanes`/`relay_threads` behind `fap-drivers` or tunnel FAP MCP stdio over `hc` on Windows**: `fap-drivers` is POSIX-only + `bun >= 1.5.0`; `hc`/`omo-native_relay` stays the universal cross-OS spine.
- **Do NOT add custom `mainAgent: true` overrides**: `agy` replaces rather than extends native tools (`swarm`, `exit_plan_mode`) when a custom `mainAgent` is selected.
- **Do NOT edit `plugins/*/rules/AGENTS.md` as project knowledge docs**: Those are live agent system instructions.
- **Do NOT rely on default `rg`/`git status` for `.omo/`**: `.omo/` (`boulder.json`, `ulw-loop/`, `dags/`, `plans/`) is routinely `.gitignore`d; inspect directly or use `--no-ignore --hidden`.
- **Do NOT invoke `agy` print-mode via raw `subprocess.run(..., timeout=...)`**: Hard-killing `agy` leaves `not_fully_idle=1` orphan rows that trigger mass quota storms on server restart. Always pass `--print-timeout` and route through `agy_print_runner.run_agy_print` (live `conversation_id` capture, graceful termination, official `ConversationService/DeleteConversation` cleanup, and zero-gap `aborted-agy-convs.json` registration), and keep `stale_restart_guard` wired in both `hook_pre_invoke.py` and `hook_stop.py` (never `activate_guard` in `hook_session_start.py`).
- **Do NOT emit `additionalContext` from `PostToolUse` or drain `nested_q/` before `stale_restart_guard`**: `nested_agents_md.py` queues atomically in `PostToolUse` (Python & Rust) and delivers strictly via `PreInvocation` `injectSteps` after `stale_restart_guard`.
- **Do NOT add `Co-Authored-By` trailers** on commits unless explicitly requested.

## COMMANDS
```bash
env -u OMO_AI_ROOT OMO_AI_ROOT=/nonexistent pytest -q  # Full standalone suite + Py3.8 AST + 250-LOC gate + strict validate
python3 install.py --with-statusline --install-cli     # Local standalone install + auto-deploy all connected hc machines
agy-omo doctor                                         # Profile-aware plugin, agent, skill, MCP & subsystem audit
agy plugin validate plugins/omo-native --strict --json
agy plugin validate plugins/omo-bundle --strict --json
```
