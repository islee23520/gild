---
name: memory-repository
description: "Configure, inspect, unset, or push the remote git mirror (`origin`) for OmO's memory repository."
---

# `/memory-repository` — Memory Remote Mirror

Manage the `origin` remote for `$MEMORY_DIR` using `omo_memory_admin` or `gild memory repo`:

- `/memory-repository status`: `omo_memory_admin(action="repo_status")` or `gild memory repo status` (redacts credentials).
- `/memory-repository set <url>`: `omo_memory_admin(action="repo_set", url=...)` or `gild memory repo set <url>`.
- `/memory-repository unset`: `omo_memory_admin(action="repo_unset")` or `gild memory repo unset`.
- `/memory-repository push`: `omo_memory_admin(action="repo_push")` or `gild memory repo push`.
