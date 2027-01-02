# Gild Decision Principles, Measurable Goals & Empirical Protocol

This one-page companion to [docs/NORTH_STAR.md](NORTH_STAR.md) resolves routine engineering tradeoffs deterministically so agents do not stall on settled defaults. When a genuine new architectural tradeoff is not covered here, decide once with the owner and record the answer in this file.

---

## 1. Tradeoffs, Defaults & Hard-No's

| Decision Axis | Default Choice | Hard-No (Forbidden) |
|---|---|---|
| **Runtime & Orchestration** | `agy` native (`teamwork`, `swarm`, `run_workflow`, `/schedule`, native subagents/MCP) + `hc` Codex for cross-model review & remote/heavy lanes | Building a competing orchestrator/runtime silo or patching official client binaries/selectors |
| **Dependencies** | Pure stdlib (Python 3.8+, Node >=22 built-ins, pure-Rust `rustls`) | Adding external npm/pip runtime dependencies to `services/relay/` or `agent/`, or `openssl-sys` to `core/` |
| **Safety & Verification** | Deterministic code checks below the prompt (`scripts/enforce-guardrails.py`, hooks, tests, cryptographic HotL receipts) | Relying on prompt-only instructions for security, secrets, or completion claims |
| **Failure Mode** | Fail-closed (explicit error code + structured evidence) | Silent fallback to insecure/plaintext/unauthenticated modes |
| **Modularity** | Small cohesive modules `<= 250` pure LOC per file | Monolithic bundles or `> 250` pure LOC files in Desktop/Agent/`gonowd` |
| **Licensing & Neutrality** | 100% clean-room MIT and strictly public-neutral | Copying AGPL/ELv2/PolyForm code or hardcoding personal hostnames, usernames, machine names, terminal IDs, UUIDs, or home paths |
| **Review Discipline** | One independent cross-model reviewer (`codex`), blocking strictly on reproducible bugs or spec/security violations, capped at 2 focused rounds | Self-review approval, style-only bikeshedding, or infinite review loops |

---

## 2. Measurable Project Goals

| Metric | Target / Ceiling | Enforced By |
|---|---|---|
| Desktop/Agent/`gonowd` module size | `<= 250` pure LOC per file | `scripts/enforce-guardrails.py`, `agent/tests/quality_ast_gate.py` |
| Static customization token budget (`agent/`) | `<= 42,000` chars (`<= 10,500` est. tok) | `agent/tests/test_v410_matrix_invariants.py` |
| External runtime deps (`services/relay/`, `agent/`) | `0` | `scripts/enforce-guardrails.py` |
| Bytecode artifacts (`*.pyc`, `__pycache__`) | `0` | `scripts/enforce-guardrails.py` |
| Public privacy leaks (hostnames/paths/IDs/UUIDs) | `0` | `agent/tests/test_public_repo_privacy_gate.py` |
| Quick local check latency (`gild-check.py run --quick`) | `< 15s` wall-clock | `scripts/gild-check.py` per-target timing |
| Inline failing check output per target | `<= 8 KB` error-focused hunks (full logs in SQLite FTS5) | `scripts/gild-check.py` |

---

## 3. Empirical Research & Blind A/B Protocol

1. **Measure before building**: Inspect live schemas, disk state, and exact measurements before adding fields or metrics. Never fabricate unmeasured telemetry (e.g., `tok/s` or cache-hit ratios when the underlying runtime does not emit them).
2. **Explain before touching unfamiliar subsystems**: Before modifying an unfamiliar cross-file subsystem, map its entry points, invariants, and failure modes first (read-only exploration) so edits preserve contracts.
3. **Rule-to-Check promotion**: Whenever a prompt rule is repeatedly violated, convert it into an automated check in `scripts/enforce-guardrails.py` or a unit test, plant a deliberate bug to prove the check catches it, and trim the redundant prose.
4. **Blind A/B for skill/rule edits**: Evaluate meaningful skill, hook, or rule edits using `scripts/blind_ab_eval.py` (`prepare` -> blind execution/judging -> `score`). Keep an edit **only** if `verdict == "KEEP"` (zero regressions and `win_rate >= 0.55`).

---

## 4. MCP Tool Surface Diet

- Prefer **fewer, stronger composite MCP tools** over large menus of narrow single-purpose tools: fewer schemas reduce per-turn prompt bloat and improve tool-selection accuracy.
- Optional third-party MIT engines (such as `agent-lsp`, `cua-driver`, `bsk`, `ast-grep`, or opt-in `codegraph` single-tool `codegraph_explore`) must stay lazy/opt-in, fail cleanly when absent, and never require client binary patching.
