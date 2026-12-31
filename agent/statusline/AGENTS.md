# `statusline/`

## OVERVIEW
Cross-platform Antigravity CLI statusline renderer (19 `.py` + 1 `.sh`) displaying native-deduplicated model/provider quotas (`statusline_native_dedupe.py`), CLI↔GUI bridge status chip, dynamic session state, smooth 24-bit animations, OmO active modes/keywords, bound `.omo/boulder.json` plans, active DAG/workflow pipeline graphs, `hc` child lanes, memory chip, pure-TUI interactive cockpit (`statusline_dash.py` + `statusline_dash_ui.py`), window title script, and Claude Code statusline bridging.

## WHERE TO LOOK
| File | Role |
|---|---|
| `statusline.py` / `statusline.sh` | Main entrypoint (`~/.gemini/antigravity-cli/statusline.py`) |
| `statusline_anim.py` | 24-bit cosine-eased smooth shimmer, pulse, and traveling flow-edge animations |
| `statusline_dynamic.py` | Official Antigravity telemetry chips, fine-grain ctx bar, focus pin, window title formatter |
| `statusline_graph.py` | Width-adaptive DAG/workflow pipeline graph (`flow`/`graph`/`compact`/`tree`/`off`) & topology |
| `statusline_omo.py` | OmO keyword badges, `.omo/` boulder plan, DAG/workflow, `hc` lane & memfs chips |
| `statusline_hc_format.py` | Formatting and merge helpers for live `hc` child lanes and native subagents (category + exact model) |
| `statusline_hc_lanes.py` | Non-blocking live `hc` child-lane probe, cache, and exact model/category extractor scoped by `$HC_TERMINAL_ID` |
| `statusline_agents.py` | Active/installed agent & fleet quota aggregation |
| `statusline_other_agents.py` | Copilot, Gemini CLI, Cursor, OpenCode, Amp quota/usage rendering |
| `statusline_quota_probes.py` / `statusline_quota_cache.py` | Official local quota probes with non-blocking cache |
| `statusline_dash.py` / `statusline_dash_ui.py` | Flicker-free ~25 FPS pure-TUI 3-tab interactive cockpit (`agy-omo sl` / `dash`) with width/height-locked box geometry and interactive settings |
| `statusline_prefs.py` / `statusline_native_dedupe.py` / `statusline_ctl.py` | `statusline-prefs.json` schema, native `settings.json` deduplication + GUI bridge chip, and `agy-omo statusline`/`sl` CLI |
| `title.py` | Dynamic terminal window title script (`~/.gemini/antigravity-cli/title.py`) |
| `claude_statusline_bridge.py` | Official Claude Code `statusLine` bridge for cross-agent quota display |

## CONVENTIONS
- **Cross-Machine Session Isolation (Strict Fail-Closed)**: Mode keywords, `ulw-loop` goals, `boulder.json` plans, `update_steps` todos, DAG runs, active `run_workflow` runs, `hc` lanes, and per-session memory counters require a non-empty `conversation_id`/`session_id` AND exact ownership match (zero CWD or untagged fallbacks). `external_agents_mcp` and `relay_mcp` extract `params._meta["antigravity.google/root_conversation_id"]` so `_hc_lanes.json` entries stay strictly scoped to their launching session, while `statusline_hc_lanes.py` scopes live `hc` descendant probes strictly by `$HC_TERMINAL_ID` ancestry and still fails closed when `conversation_id`/`session_id` is absent.
- **Prefs-Driven Visibility**: Code defaults enable installed providers (`show_other_agents: True`), while user overrides live in `~/.gemini/antigravity-cli/statusline-prefs.json` and sync via `agy-omo statusline sync --fleet`.
- **Helper Copy Order**: `install.py` and `deploy_hc_fleet.py` copy `STATUSLINE_HELPER_FILES` before `statusline.py` atomically to avoid mid-render import errors.

## ANTI-PATTERNS
- **Never block rendering on slow network/CLI probes or unbounded NTFS walks**: Use `statusline_quota_cache.py` TTL caching, bounded `os.scandir` scans (`0.08s` scan / `0.12s` parse budgets in `statusline_agents.py`), and skip rollout scans when `codex-rate-limits.json` is `< 15s` old.
- **Never exit non-zero on transient hot-deploy races**: `statusline.py` exits `0` on import/render failures so `statusline_runner` skips a single tick without surfacing error banners.
- **Never use Python 3.10+ syntax**: Deployed directly to macOS Python 3.9 hosts.
