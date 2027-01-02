# Gild Architecture North Star (`agy`-Native First)

This document is the canonical architectural anchor for the Gild monorepo (`core/`, `agent/`, `services/relay/`, `apps/desktop/`, `apps/mobile/`, `apps/web/`). Every feature, refactor, CLI addition, and roadmap wave must align with the boundaries defined here.

Companion operational references:
- [docs/DECISION_PRINCIPLES.md](DECISION_PRINCIPLES.md) — Tradeoffs, defaults, hard-no's, measurable goals, MCP surface diet, and blind A/B eval protocol (`scripts/blind_ab_eval.py`).
- [docs/VERIFICATION_MAP.md](VERIFICATION_MAP.md) — Scoped behavior-level verification map across all 6 Gild surfaces (`scripts/enforce-guardrails.py`, `scripts/gild-check.py`).

---

## 1. North Star Thesis

1. **`agy`-Native First**: Antigravity (`agy`) is the primary default runtime and orchestrator. Gild augments native `agy` capabilities (`teamwork`, `swarm`, `run_workflow`, `/schedule`, `/plan`, `/goal`, `/diff`, `/browser`, native subagents, lifecycle hooks, and local MCP servers) rather than building a competing agent runtime silo.
2. **Thin Native Fabric**: `agent/` provides deterministic guardrails, git-backed memory, fast Rust hot-path execution (`gild-agent-core`), and standalone MIT local MCP bridges that plug directly into `agy` with minimal overhead.
3. **Files-First Git SSOT**: Durable state lives in inspectable, version-controlled files (`.omo/` workspace ledgers/plans/canvases, git-backed `memfs`, hierarchical `AGENTS.md` indexes). Never replace git-backed files with a black-box SaaS or proprietary vector database.
4. **Prompt-Below Deterministic Guardrails**: Safety, secret redaction, completion verification, failure diagnostics, and Human-on-the-Loop (HotL) approvals are enforced in deterministic code below the prompt (`runtime_secret_guard`, `action_guard_ext`, 4-state `completion_check`, `failed_turn_evidence`, cryptographic HotL receipts) rather than relying on prompt advice alone.
5. **Public-Neutral Clean-Room MIT (with Apache-2.0 Native GPUI Desktop Host)**: Every tracked monorepo file is clean-room MIT and strictly public-neutral — zero personal hostnames, usernames, machine names, terminal IDs, UUIDs, local home paths, or secrets. The opt-in native GPUI desktop build (`scripts/build-desktop-native.sh` + `apps/desktop/native/gild-branding.patch`) builds from Apache-2.0 `herdrdev/herdr-app` with preserved Apache-2.0 `LICENSE` and `THIRD-PARTY-NOTICES`.

---

## 2. 5-Layer Ownership Matrix

| Layer | Paths | Owns | Must NOT Own |
|---|---|---|---|
| **1. `agy` Native Runtime** | Antigravity CLI / harness | Primary orchestration, planning, native subagents, `teamwork`/`swarm`, `run_workflow` DAG execution, `/schedule` session timers, `/plan`, `/goal`, `/diff`, `/browser`, lifecycle hooks, MCP hosting | Repo-specific business logic or OS-level reboot-persistent daemons |
| **2. `agent/` Gild Agent Fabric** | `agent/` (`plugins/omo-native`, `plugins/omo-bundle`, `crates/gild-agent-core`, `statusline/`) | `gild` CLI (+ `agy-omo` compat shim), `gild-agent-core` Rust hot-path (+ `agy-omo-core` live-reload compat alias), 13 standalone MIT local MCP servers, git-backed `memfs`, deterministic hooks/guards (`runtime_secret_guard`, `action_guard_ext`, `completion_check`, `failed_turn_evidence`, `lane_governor`, `monitor_contract`), and **Hybrid `hc` Codex auxiliary lanes** reserved for independent cross-model reviews (`gate-reviewer`, `plan-reviewer`, `code-reviewer`) and high-difficulty/remote-machine execution (`omo-hybrid`) | Competing standalone agent runtime, duplicate project cron daemon, or UI rendering |
| **3. `core/` Local Rust Daemon** | `core/` (`gildd` / `gonowd`, `gild-probes`) | Pure-Rust (`rustls`, zero `unsafe`, zero production `.unwrap()`/`.expect()`) local daemon: low-latency Markdown/prompt render offload, local probes, and **Tier-2 reboot-persistent OS maintenance scheduling** (memory `autolink`/`debloat`/`audit`, fleet health, optional persistent canvas triggers) | Interactive LLM orchestration, prompt routing, or cloud sync |
| **4. `services/relay/` E2EE Transport** | `services/relay/` | Zero-external-dependency Node E2EE v2 relay, SSE event fanout, WebAuthn/HotL cryptographic signature verification, `hc` mesh host bridge, and static Studio/web asset serving | Competing agent orchestrator, duplicate cron silo for project tasks, or plaintext E2EE bypasses |
| **5. `apps/desktop/` & `apps/mobile/` Cockpits** | `apps/desktop/`, `apps/mobile/` | **Role-separated Cockpits**: Desktop (`herdr-app` chat-layout, `<= 250` pure LOC/file) = full operator cockpit (chat + DAG/Canvas Studio + failure/governor/guardrail status badges + multi-machine fleet control). Mobile (Flutter) = companion cockpit (chat + voice + one-tap biometric HotL approvals + alert/radar feed) | Agent orchestration loops, retry policies, verification logic, or scheduling engines |

---

## 3. 2-Tier Background Operations Model

Background automation is split strictly into two non-overlapping tiers:

| Tier | Scope & Workloads | Execution Engine | Contract & Delivery |
|---|---|---|---|
| **Tier 1: Session & Project Monitors** | Project/task watches, PR/CI status, workspace drift, session-scoped recurring checks | `agy` native `/schedule` + `gild monitor` | `changeOnly` fingerprint suppression + escalation policy (`monitor_contract.py`); zero shell `sleep` loops |
| **Tier 2: Reboot-Persistent Core Maintenance** | Git memory `autolink`/`debloat`/`audit`, fleet health checks, optional reboot-persistent Canvas scheduled triggers | `gildd` + native OS service scheduler (LaunchAgent / `systemd --user` / Task Scheduler) | Local-only, restart-safe, bounded resource budget, `changeOnly` surfacing to Cockpit |

**Mandatory Safety Invariant**: Unattended or scheduled execution in either tier MUST NEVER bypass `approval_gate` HotL cryptographic verification. Whenever a scheduled run reaches an `approval_gate`, it executes Pause-and-Exit (`status: "paused"`, `pauseReason: "awaiting_approval"`), emits an alert to the Cockpit, and resumes only after verified biometric/WebAuthn signature receipt.

---

## 4. Explicit Non-Goals & Duplicate-Philosophy Kill List

To prevent architectural drift, the following patterns are explicitly forbidden:

- **No competing agent runtime silo**: Do not build a parallel orchestrator, custom agent loop, or proprietary harness wrapper that duplicates `agy` native `teamwork`, `swarm`, `run_workflow`, or subagent dispatch.
- **No duplicate cron daemon in Relay or ad-hoc polling loops**: Project monitoring belongs to Tier 1 (`agy /schedule` + `gild monitor`); reboot-persistent maintenance belongs to Tier 2 (`gildd` + OS scheduler). Never add a third independent cron engine in `services/relay/` or shell `sleep` polling loops.
- **No orchestration logic in Desktop or Mobile UI**: `apps/desktop/` and `apps/mobile/` render telemetry, edit canvases, and collect human approvals/voice input. All execution, retries, verification, and governance stay in `agy` + `agent/` (and `core/gildd`).
- **No black-box memory database**: Keep `memfs` as plain, inspectable, git-committed Markdown files with deterministic maintenance (`autolink`, `debloat`, `audit`).
- **No prompt-only safety or completion gates**: Secret redaction, destructive command guards, 4-state completion checks, and HotL approvals must be enforced deterministically in runtime code and hooks.
- **No copyleft or proprietary code reuse**: Tracked monorepo code, schemas, and assets remain clean-room MIT; the opt-in native GPUI desktop host (`scripts/build-desktop-native.sh`) uses permissive Apache-2.0 `herdrdev/herdr-app` with preserved notices.
- **No GitHub Actions CI**: Never add `.github/workflows/*.yml`; verify locally and across the fleet via `scripts/verify-local.sh` and component test suites.

---

## 5. Canonical CLI & Surface Map

Each operational concern has **one canonical CLI command / native surface**. Legacy command names and binaries are retained as thin compatibility aliases so existing scripts and live sessions continue working with zero downtime.

| Concern | Canonical Command / Surface | Compatibility Aliases (Kept) | Backing Integration |
|---|---|---|---|
| **Lane lifecycle & governance** | `gild lanes` (`list\|audit\|recover\|check-op\|prune`) | `gild governor`, `gild wt-prune`, `gild worktree` | `hc_lifecycle.py` + `lane_governor.py` + `worktree_hygiene.py` |
| **Repo onboarding & `AGENTS.md` index** | `gild init-deep` (`scan-repos`, drift index) | `gild onboard` | `init_deep_advisor.py` + `repo_onboard.py` |
| **Git memory & maintenance** | `gild memory` + `omo-bundle_omo-memory` MCP (`autolink\|debloat\|audit\|doctor`) | `agy-omo memory` | `omo_memory_ops.py` + `omo_memory_maintenance.py` + `omo_memory_mcp.py` |
| **Verification & durable execution** | `gild loop` (`verify` 4-state) + `gild dag` (`verifyCmd`, `procedureFiles`) + `gild canvas` | `gild ulw` | `ulw_loop.py` + `dag_run.py` + `canvas_cli.py` |
| **Monitors & schedules** | `gild monitor` (`changeOnly`) + `agy /schedule` (Tier 1) / `gildd` (Tier 2) | — | `monitor_contract.py` |
| **Hot-path native binary & CLI shim** | `gild` CLI + `gild-agent-core` | `agy-omo` CLI shim + `bin/agy-omo-core -> gild-agent-core` live-reload alias | `agent/crates/gild-agent-core` |
| **Routing, fleet, & diagnostics** | `gild orch`, `gild fleet`, `gild reload`, `gild logs`, `gild doctor` | `gild orchestrator` | `orchestrator_ctl.py`, `deploy_hc_fleet.py`, `hot_reload_lanes.py`, `fleet_log_collector.py`, `doctor.py` |

---

## 6. 3-Wave Evolution Roadmap

Active execution tracking lives in the single consolidated master plan (`.omo/plans/gild-agy-native-north-star.md`).

- **Wave 1 — Foundations & Consolidation (Complete)**:
  - Clean-room MIT agent hardening (`agent-v5.1.1`: memory maintenance, failed-turn evidence, 4-state completion checks, runtime secret/action guards, lane governor, monitor contract, repo onboarding).
  - Rust hot-path rename `gild-agent-core` + zero-downtime live-reload `agy-omo-core` compatibility alias (`agent-v5.1.2`, `agent-v5.1.3`).
  - Native `agy` surface unification (`agent-v5.1.4`: MCP memory maintenance, `external_agents` failure diagnostics, `dag_run` `procedureFiles` SHA-256 cache & 4-state `verifyCmd`, native `agySchedule` payloads, `init-deep scan-repos`, `gild lanes audit|recover|check-op`).
  - Canonical `docs/NORTH_STAR.md`, root `AGENTS.md` anchor, and single master plan consolidation.
- **Wave 2 — Cockpit Telemetry Parity & Canonical CLI Hygiene**:
  - Project `failedTurnEvidence`, `laneGovernorSummary`, `monitorContractState`, and `memoryOversizedCount` through Relay probes into Desktop Cockpit status badges (`apps/desktop/`, `<= 250` pure LOC/file) and Mobile Companion alert/HotL summaries (`apps/mobile/`).
  - Align CLI help, `agent/README.md`, `agent/AGENTS.md`, and skill documentation around the canonical CLI surface map while keeping compatibility aliases tested.
- **Wave 3 — 2-Tier Always-On Maintenance & Scheduled Canvas Triggers**:
  - Ship Tier-2 `gildd` OS-scheduled maintenance runner (LaunchAgent / `systemd --user` / Task Scheduler) for reboot-persistent memory `autolink`/`debloat`/`audit` and fleet health checks.
  - Complete Canvas Phase-5 scheduled triggers (`canvas_schedule.py`, `.omo/canvas-schedules/`, 5-field cron + IANA timezone + `dry-run` + git hook shim) wired to Tier-1 `agy /schedule` and Tier-2 `gildd`, plus explicit remote execution (`hc exec --on <machine> --cwd <remoteCwd>`, fail-closed on missing `remoteCwd`), preserving mandatory HotL `approval_gate` pause/resume invariants end-to-end.
