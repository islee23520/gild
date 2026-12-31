---
name: onboarding
description: "Guide standalone gild v4.1 setup: MIT engines (agent-lsp, cua-driver, bsk, gh), codex/claude/hc readiness, statusline, memfs, init-deep, and fleet."
---

# `/onboarding` — Guided `gild` Workspace Setup

Walk the user through setup in their language, checking real state first:

1. Run `gild status` (or `gild doctor`) to inspect `codex`, `claude`, `agy` 3P, `hc` fleet, `gh`, `ast-grep`, `agent-lsp` (`gild lsp doctor`), `cua-driver` (`gild desktop doctor`), and `bsk` (`gild browser doctor`).
2. Check local git-backed memory (`omo_memory_status()`): if uninitialized, offer `/memory` / `omo_memory(command="init")` and record initial preferences via `omo_memory_record_fact`.
3. Check project `AGENTS.md` coverage (`gild init-deep status --root .`): if `coverage-gap` or drift triggers, offer `/init-deep`.
4. Offer optional `/sl` statusline configuration, missing MIT engine installs (`gild lsp install`, `gild desktop install`), and `hc` fleet sync (`gild fleet --hot-reload-lanes`) via `ask_question`.
