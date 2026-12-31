---
name: memory
description: "Inspect committed git-backed OmO memory (HEAD, system bodies, dirty changes), adopt external edits, run doctor, or unlock stale locks."
---

# `/memory` — Inspect and Maintain OmO Git Memory

Use `omo-bundle_omo-memory` MCP tools and `gild memory` to inspect and maintain `$MEMORY_DIR`.

## Subcommands

- `/memory` (default): call `omo_memory_status()` (and `omo_memory_read` on requested files) to show `agent_id`, `HEAD`, committed blocks, and uncommitted changes.
- `/memory adopt`: commit external edits made to `$MEMORY_DIR` by running `omo_memory_admin(action="adopt")` or `gild memory adopt`.
- `/memory doctor [--fix] [--json]`: run deterministic memory health checks via `omo_memory_admin(action="doctor", fix=...)` or `gild memory doctor [--fix] [--json]`.
- `/memory unlock <lock> [--force]`: inspect or release a stale lock via `omo_memory_admin(action="unlock", lock_path=..., force=...)` or `gild memory unlock [lock] [--force]`.
