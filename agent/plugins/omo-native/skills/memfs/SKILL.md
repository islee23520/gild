---
name: memfs
description: "Manage OmO's git-backed memory filesystem: status, init, sync, repair, reset, backup, restore, diff, and system token usage."
---

# `/memfs` — Memory Filesystem Administration

Route `/memfs <subcommand>` to `omo_memory_admin` (`omo-bundle_omo-memory` MCP) or `gild memory memfs ...`:

- `status`: `omo_memory_status()` or `gild memory status`
- `init`: `omo_memory(command="init")`
- `diff`: `omo_memory_admin(action="memfs_diff")` or `gild memory memfs diff`
- `tokens`: `omo_memory_admin(action="memfs_tokens")` or `gild memory memfs tokens`
- `backup`: `omo_memory_admin(action="memfs_backup")` or `gild memory memfs backup`
- `restore [name]`: `omo_memory_admin(action="memfs_restore", backup_name=...)` or `gild memory memfs restore [name]`
- `reset --force`: ask confirmation via `ask_question` first if interactive, then `omo_memory_admin(action="memfs_reset", force=True)` or `gild memory memfs reset --force`
- `repair`: `omo_memory_admin(action="memfs_repair")` or `gild memory memfs repair`
- `sync`: `omo_memory_admin(action="memfs_sync")` or `gild memory memfs sync`
