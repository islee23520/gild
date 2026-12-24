# Changelog

All notable changes to `herdr-chat-mobile` are documented in this file.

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
