# UI Region Labeling Contract (7 Regions — Mobile Companion Parity)

`herdr-chat-mobile` mirrors the exact 7-Region Single-Source Labeling Contract defined in `herdr-chat-layout/docs/UI-REGIONS.md` so desktop and mobile never duplicate location, tab context, task goals, send targets, or runtime telemetry.

## Single-Source Role Matrix

| # | Region | Mobile Files | Allowed Content & Format | Forbidden / Non-Duplication Rules |
|---|--------|--------------|--------------------------|-----------------------------------|
| 1 | **Top Titlebar** (`AppBar`) | `lib/src/home_screen.dart`, `lib/src/widgets/session_header_bars.dart`, `lib/src/ui_regions.dart` | **Location only**: `[machine] / #space` for regular and sub-agent sessions; `{Bot} · {machine}` for the auto-detected direct bot. Local relay host resolves dynamically from gateway `hostName` (fallback `local`). | No status dots/pills, no model names, no goal titles, no terminal address duplication. |
| 2 | **Feed / Terminal Header** (`SessionFeedBar`) | `lib/src/widgets/session_header_bars.dart` | **Active session identity, root stepping, and `[ Chat \| Term ]` toggle only**: `status dot + name + short ID` (`bareAddress`) for agents, or active sub-view (`다이렉트` / Slack thread) for direct bot. | Do not repeat `[machine]` or `#space`; do not place goal/plan prose here. |
| 3 | **Session Goal Bar** (`SessionGoalBar`) | `lib/src/widgets/session_header_bars.dart`, `lib/src/ui_regions.dart` | **Current task goal summary**: 1-line goal/todo summary + progress badge (`GOAL` / `PLAN` / `SWARM` / `TODO`) + subagent count (`서브 N`). | Do not repeat machine/space location or runtime telemetry (model/Ctx/quotas). |
| 4 | **Sessions Drawer & Quick Strip** (`SessionsDrawer` / `QuickWorkspaceStrip`) | `lib/src/widgets/sessions_drawer.dart`, `lib/src/widgets/session_header_bars.dart` | **Hierarchical tree**: machine header -> `#space` + `name · short ID` (`bareAddress`). **Flat lists** (`DIRECT BOT`, `NEEDS ANSWER`, `mobile-quick-workspace-strip`) **must** include a compact machine chip on every item. | Do not repeat `host/` prefixes inside hierarchical machine sections; never omit machine chips in flat lists. |
| 5 | **Composer** (`ComposerBar`) | `lib/src/widgets/composer_bar.dart`, `lib/src/ui_regions.dart` | **Send target & input controls**: render `To` bar **only** for direct bot, sub-agents, active Slack thread routing, or missing targets. | Do not render a redundant `To` bar on standard root agent sessions. |
| 6 | **Bottom Statusbar** (`UnifiedBottomStatusBar`) | `lib/src/widgets/bottom_status_bar.dart`, `lib/src/ui_regions.dart` | **Runtime telemetry only**: `provider`, `model`, `cycleMode`, `⚙ 설정`, `Ctx %`, `quotas`, `⚡ ULW`, `dag`, `swarm`, `mem`. Plain terminal fallback renders `{name} · {state}`. | Do not repeat machine, space, folder, or terminal address; do not duplicate goal/plan/todo prose owned by Region 3 / Region 7. |
| 7 | **Right Inspector** (`RightInspectorDrawer`) | `lib/src/widgets/right_inspector_drawer.dart` | **Detailed panels only**: `홈`, `DAG`, `Git`, `Diff`, `Todo`, `Sub`, `Art`, `설정` (and Slack hub for direct bot). | Do not duplicate topbar/feedbar/composer chrome duties. |

## Single Implementation Source

All formatting and visibility predicates live in `lib/src/ui_regions.dart` (pure Dart, zero Flutter UI imports) and are verified by unit and widget tests in `test/app_test.dart`.
