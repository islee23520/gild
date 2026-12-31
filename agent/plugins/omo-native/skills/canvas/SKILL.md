---
name: canvas
description: "Author, patch, compile, and run gild-canvas-v1 graphs via omo-native_canvas MCP and gild canvas."
---

# canvas (`gild-canvas-v1` Visual Workflow Graphs)

Author, inspect, RFC 6902 patch, compile, and execute `gild-canvas-v1` graphs stored under `.omo/canvas/` via `omo-native_canvas` MCP or `gild canvas`.

## 1. `omo-native_canvas` MCP Tools (6 Read/Edit/Compile Tools)

- `canvas_list` — List canonical graphs under `<cwd>/.omo/canvas/`.
- `canvas_get` — Read canonical canvas, active staged preview, and projected DAG `runSummary`.
- `canvas_create` — Create a validated graph from templates (`default`, `branch-join`, `hybrid-swarm`, `cron-branch`) or custom `nodes`/`edges`.
- `canvas_patch` — Apply or stage RFC 6902 `ops` with `baseRev` CAS (`stageOnly: true` previews without committing).
- `canvas_compile_dag` — Compile graph waves (with optional `pureDag: true` lowering).
- `canvas_pending_approvals` — Read-only listing of `.omo/dags/*/paused.json` approval pauses.

## 2. `gild canvas` CLI Shortcuts

```sh
gild canvas list|show <id>|create <id> --template hybrid-swarm
gild canvas patch <id> --base-rev <rev> --ops-json '[...]' [--stage-only]
gild canvas staged-resolve <id> --staged-id <sid> --action confirm|cancel
gild canvas undo|redo <id>
gild canvas compile <id> [--pure-dag]
gild canvas run <id> [--dry-run] [--timeout 300]
```

## 3. `[Canvas Delta]` Chat Handoff

When desktop/mobile Canvas Studio sends `[Canvas Delta] <id> rev=<rev> ...` in chat:
1. Call `canvas_get` (or `gild canvas show <id>`) to read the canonical graph and staged delta.
2. Inspect edits/errors and propose or apply RFC 6902 patches with `canvas_patch` (`baseRev` matched).

## 4. Security Invariants (Mandatory)

- **No approval-release/bypass tools**: `omo-native_canvas` NEVER exposes approval-release, signing, or bypass tools (`canvas_pending_approvals` is strictly read-only, and `canvas_compile_dag` rejects approval gates).
- **Voice always stages**: `canvas_patch` with `source="voice"` always forces `stageOnly` preview — never auto-commits canonical graphs without explicit confirmation.
