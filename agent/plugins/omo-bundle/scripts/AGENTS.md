# `plugins/omo-bundle/scripts/`

## OVERVIEW
18 pure-Python modules powering `omo-bundle` (`v4.0.0` standalone MIT, hookless `hooks.json: {}`): git-backed OmO memory (`memfs`), clean-room `ast-grep` MCP (`ast_grep_mcp.py` + `ast_grep_runner.py`), and ToS-hardened MIT `Tencent/BrowserSkill` (`bsk`) MCP (`bsk_mcp.py`) — zero Node/Bun or `omo-ai` runtime dependency.

## WHERE TO LOOK
| Responsibility | Key Files |
|---|---|
| Memory git core & locking | `omo_memory_core.py`, `omo_memory_git.py`, `omo_memory_projection.py`, `omo_memory_notes.py`, `omo_memory_mutations.py`, `omo_memory_win.py` |
| Memory recall & personas | `omo_memory_recall.py`, `omo_memory_ops.py` |
| Memory admin, doctor & memfs | `omo_memory_admin.py`, `omo_memory_doctor.py`, `omo_memory_memfs.py` |
| Memory MCP server | `omo_memory_mcp.py`, `omo_memory_mcp_schema.py` |
| Standalone AST-grep MCP | `ast_grep_runner.py`, `ast_grep_mcp.py` |
| Standalone BrowserSkill (`bsk`) MCP | `bsk_mcp.py` |
| Shared stdio proxy & paths | `bundle_mcp_stdio.py`, `omo_paths.py` (byte-identical to `omo-native/scripts/omo_paths.py`) |

## CONVENTIONS
- **Isolated `python3 -I` Execution**: `omo_memory_admin.py` uses a self-contained stdlib JSONC parser honoring OD-3 config precedence (`agy-omo.jsonc` > read-only `omo.jsonc`) with zero cross-plugin `sys.path` mutation or `omo_config` import.
- **Atomic Git Memory & Write Lock**: Every memory write acquires `RepoWriteLock` (`runtime/locks/memory-write.lock`), scans with `check_no_secrets()`, and commits to `$MEMORY_DIR`.
- **Worktree & Subdir Identity**: `resolve_identity()` maps git worktrees and subdirectories back to the main repository's `<slug>-<hash8>` memory repo.
- **Recompile Cache Bust**: `bust_projection_cache()` writes `runtime/recompile.json`; `omo-native/scripts/omo_memory_bridge.py` includes its `nonce` in `omoMemoryKey`.
- **Safe `ast-grep` Binary Discovery**: `ast_grep_runner.py` probes `ast-grep` before `sg` and verifies `sg --version` contains `"ast-grep"` to prevent Linux `shadow-utils` `/usr/bin/sg` collisions, using preview-first `rewrite`/`scan` (`apply=false` default) with zero `shell=True`.
- **Tracked MIT Bundle Skills**: All 21 skills under `plugins/omo-bundle/skills/` are tracked directly in git as clean-room MIT Markdown (`<= 22,800` B each).

## ANTI-PATTERNS
- **Never store plaintext secrets/tokens in `$MEMORY_DIR`** and never bypass `safe_rel_path()` (blocks symlinks and path traversal).
- **Never add cross-plugin imports from `plugins/omo-native/scripts/`**: keep `omo_paths.py` byte-identical and `python3 -I` safe.
- **Never use cloak/fingerprint evasion or headless fallback** when attached `bsk` (`focused: false`) is requested; always hand off login/OTP/CAPTCHA via `bsk_assist`.
