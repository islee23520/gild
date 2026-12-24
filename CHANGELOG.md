# Changelog

All notable changes to `herdr-chat-mobile` are documented in this file.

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
