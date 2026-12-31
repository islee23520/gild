# Changelog

All notable changes to the **Gild** unified monorepo (`core/`, `agent/`, `services/relay/`, `apps/desktop/`, `apps/mobile/`, `apps/web/`) are documented in this file.

## [0.3.0] - 2026-12-31

### Added
- **Embedded Gild Agent Plugin Suite (`agent/` `v5.0.1`)**:
  - Migrated the standalone MIT Antigravity plugin suite (`omo-native`, `omo-bundle`, `crates/agy-omo-core`, `statusline/`, `templates/herdr-core/`, `install.py`) directly into `islee23520/gild` (archiving `islee23520/agy-omo-plugins`).
  - Standardized on **`gild`** as the single CLI binary across Relay, Desktop, Mobile, skills, rules, and `hc` fleet deploy, removing the legacy `agy-omo` wrapper.
  - Updated self-update (`plugin_self_update.py`) and issue reporting (`issue_report_fmt.py`) to target `islee23520/gild`.
- **Gild-Native Repo Health & Unified Pipeline**:
  - Upgraded Repo Health audit (`services/relay/server/factory-audit.mjs`, `apps/desktop/mods/chat-layout/lib/factory-audit-client.js`) to natively inspect `.omo/` (`plans/`, `ulw-loop/`, `dags/`) and embedded `agent/plugins/omo-native/` (`mcp_config.json`, `gate-reviewer.md`, auto-updates) alongside 14-day git delivery/repair pace (while keeping optional `factory/` & `.noodle/` compatibility).
  - Wired Mobile & Relay `/api/factory/audit` to dynamically allowlist and audit the active session's `cwd` (`?path=` / `?address=`) without relaxing path-traversal guards.
- **Auto-Open Official CLI Login Page & Device-Code Copy**:
  - Relay (`POST /api/harnesses/login`), Desktop (`harnesses-client.js`, `harnesses-panel.js`), and Mobile (`harness_accounts_card.dart`) now extract official OAuth/Device-Auth URLs and one-time codes from the login PTY, auto-copy the device code to clipboard, and immediately open the official login page in the browser.
- **Unified Local Release Manager (`scripts/release.py`)**:
  - Added `python3 -B scripts/release.py status|pack|publish` to manage monorepo versions, deterministic `dist/` tarballs + `SHA256SUMS.txt`, annotated tags, GitHub Releases on `islee23520/gild`, and optional `hc` fleet deploys without GitHub Actions CI.

### Changed / Removed
- **Retired External `@google/gemini-cli` Harness**:
  - Removed redundant `gemini.md` & `gemini-reviewer.md` `hc` templates (auto-pruned across local & fleet hosts via `RETIRED_TEMPLATE_NAMES`) and retired `gemini` CLI from Harness Accounts, Handoff, tool updates, and routing — unifying Gemini execution strictly under Antigravity (`agy`).
- **Desktop (`v0.1.115`) & Mobile (`v0.2.82+95`)**:
  - Included Remote View v2 streaming, Biometric Lock, Artifact Review TUI, Agent Radar & Handoff, Harness Accounts with quota pace ETA, and Gild Repo Health.

## [0.0.2] - 2026-12-24

### Added
- **Vector Cubic-Bezier `Git Graph` (`lib/src/git_lanes.dart`, `lib/src/widgets/git_graph_painter.dart`)**:
  - Pure Dart topological multi-lane layout (`layoutGitLanes`, `withUncommittedRow`, `buildCommitLabels`) matching `herdr-chat-layout`'s vector Git Graph (`[fromLane, fromY, toLane, toY, colorLane, dashed]`, dashed `Uncommitted changes (N)` top row, and combined branch + tracking remote pills).
  - Flutter `CustomPainter` drawing smooth `Path.cubicTo(...)` multi-lane fork/merge curves, ring/solid commit nodes, `[All branches | Current]` and `[✓] Remotes` toolbar toggles, and tap-to-expand commit details & changed file stats (`SHA 복사`, `↩ 인용`).
- **Live `Swarm × DAG` Dynamic Workflow Tab (`lib/src/widgets/dag_inspector_tab.dart`)**:
  - Dedicated `DAG` inspector tab (`실행 그래프` + `라이브러리`), Overview `SWARM × DAG` summary card, and unified bottom statusline `dag N` live indicator.
  - Wave-ordered (`WAVE 1`, `WAVE 2`, ...) node cards with `CustomPainter` cubic-bezier dependency connectors between waves, `RUNNING`/`DONE`/`FAILED` status badges, route/model/`hc` lane/`#channel` chips, `↻ 실패 캐시 초기화` action, and `↩ 인용`.
- **Mobile Gateway `v0.0.2` Endpoints (`gateway/`)**:
  - Added `gateway/probes/dag_probe.py` and upgraded `gateway/probes/git_probe.py` (`parents`, `dirtyCount`, `headHash`, `refItems`, `scope`, `remotes`, `commit <sha>`).
  - Added `GET /api/dags`, `POST /api/dags/invalidate`, `GET /api/git?scope=all|current&remotes=1|0`, and `GET /api/git/commit?address=...&sha=...`.

## [0.0.1] - 2026-12-24

### Added
- **Native Flutter iOS & Android Client (`lib/`)**:
  - Team-chat mobile UI paired with a live `[Chat | Term]` mode toggle and unified bottom statusline across both views (model badge, cycle/approval mode, context usage, quota meters, `ULW` indicator, goal/plan/memory counters).
  - Root-agent navigation drawer and quick switcher that fold live child sub-lanes underneath their parent root agent while excluding plain non-agent shells from agent cycling.
  - Per-session composer draft isolation, `@` file mention and `/` slash command pickers, force-send dispatch, and interactive `NEEDS ANSWER` cards for blocked sessions.
  - Right inspector drawer with `Overview`, `Git` (commit graph, worktrees, pull requests, issues), `Config`, `Diff`, `Todos`, `Subagents`, `Swarm`, `Artifacts`, and Direct Bot `Slack` thread isolation hub (`external` vs `discuss` reply modes with resolved channel and sender names).
  - Built-in offline demo transport (`DemoHerdrTransport`) for instant preview prior to pairing with a live gateway, plus persistent gateway profile and preference storage.
- **Self-Hosted `herdr-core (hc)` Mobile Gateway (`gateway/`)**:
  - Pure Node.js (`>=20`) ES module HTTP + Server-Sent Events (`/api/events`) gateway bridging live local and mesh `herdr-core (hc)` sessions with optional Bearer token authentication (`HERDR_MOBILE_TOKEN`).
  - Standalone Python 3 probes (`gateway/probes/*.py`, `PYTHONDONTWRITEBYTECODE=1`) for AGY, Codex, OmO, Direct Bot (`dori://`), Git graph/PRs/issues, unified diffs, runtime config mutation, workspace file indexing, and slash commands.
- **Automated Verification**:
  - Node built-in test suite (`gateway/tests/gateway.test.mjs`) and Flutter unit/widget test suite (`test/app_test.dart`).
