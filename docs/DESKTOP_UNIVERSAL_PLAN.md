# Gild Dedicated Desktop App — Flutter Universal Architecture & Roadmap

## Decision Summary

Gild evolves `apps/mobile/` into a unified **5-OS Flutter Universal client** (**macOS · Linux · Windows · iOS · Android**) backed locally on Desktop by the existing pure-Rust daemon **`core/gildd`**, while keeping the legacy `herdr-app` mod (`apps/desktop/`) untouched in parallel until full desktop parity is verified.

### Why Flutter Universal + `core/gildd` (Total Maintenance Analysis)

| Dimension | Flutter Universal (`apps/mobile/` → 5-OS) + `core/gildd` | Tauri v2 (Desktop+Web) + Flutter (Mobile) | Electron + Flutter (Mobile) |
|---|---|---|---|
| **UI Codebases** | **1 (Dart)** — every design/feature update ships to all 5 OSes together | 2 (React/TS + Dart) — permanent double UI maintenance | 2 (React/TS + Dart) |
| **Backend** | **1 (`core/gildd` Rust)** — same loopback/Relay RPC, SSE, and PTY WS protocol already used by Mobile | 1 (`core/gildd` embedded) | 1 (`core/gildd` sidecar) |
| **3-OS Render Consistency** | Impeller/Skia renders identically across macOS, Linux (Wayland/X11), Windows, iOS, Android — zero Linux WebKitGTK fragility | macOS WKWebView / Windows WebView2 / Linux WebKitGTK fragmentation | Identical Chromium, ~150MB+ footprint & high idle RAM |
| **Reuse of Existing Assets** | 100% reuse of 341+ tests, Grok Bot × Optical Craft × OpenFactory UI, 3-pane cockpit, E2EE v2, Voice Call, `DagPipelineCanvas`, `xterm` | Desktop rewritten from scratch | Desktop rewritten from scratch |

## Architecture Boundaries

- **Single Shared UI (`apps/mobile/lib/`)**:
  - `ViewportSpec` (`ViewportTier.wideDesktop` at `>= 1080×500`) renders the 3-pane operator cockpit (Left Sidebar + Center Left-Aligned Chat / Live PTY Terminal + Right Factory/Git/Files Inspector) on Desktop and iPad, while preserving phone/foldable layouts on iOS & Android.
  - Platform abstraction (`lib/src/desktop_platform.dart`) gates OS-specific affordances (`isDesktopHost`, `isEmbeddedWebViewSupported`, OS URL launcher, device labels) cleanly without breaking Mobile builds or tests.
- **Local `gildd` Lifecycle (`lib/src/desktop_daemon.dart`)**:
  - On Desktop launch, probes `http://127.0.0.1:4178/api/health`. Reuses any already-running local `gildd`/Relay without spawning a duplicate.
  - If absent, resolves `gildd` (`GILD_DAEMON_BIN` → adjacent binary → `core/target/{release,debug}/gildd` → `~/.local/bin/gildd` → `PATH`), starts it on loopback, waits for `/api/health`, and terminates **only** its own spawned child on app exit (zero zombies).
- **Zero Orchestration Logic in UI**: Strictly adheres to [docs/NORTH_STAR.md](NORTH_STAR.md) — `agy` + `agent/` + `core/gildd` own orchestration, probes, and governance; the Flutter Universal client is strictly a cockpit.

## Phased Migration Roadmap

### Phase 0 — 3-OS Runners, Local `gildd` Bridge & Live macOS Verification
- Scaffold native `macos/`, `linux/`, and `windows/` Flutter runners in `apps/mobile/` (`1440×920` default window, title `Gild`, non-sandboxed macOS entitlements for local `gildd`/`hc`).
- Add `desktop_platform.dart` and `desktop_daemon.dart` (auto-detect/auto-spawn local `gildd`, clean `SIGTERM` shutdown, skip onboarding when local `gildd` is healthy).
- Enable Desktop 3-pane default (`home_screen.dart`), Desktop `xterm` direct input + `Cmd/Ctrl+C/V` + real PTY reflow (`terminal_view.dart`), and `isEmbeddedWebViewSupported` guards across all 5 `webview_flutter` screens so Linux & Windows run crash-free.
- Verify live macOS `Gild.app` build, screenshot audit, `xterm` Korean IME/latency feel, and zero-zombie exit.

### Phase 1 — 3-OS Parity, Native Studio Widgets & Fleet Packaging
- Replace remaining `webview_flutter` usages (Canvas Studio editor, Image Markup zoom/pan/move/resize, Remote View frame stream) with pure Flutter widgets so all 5 OSes drop WebView overhead entirely.
- Implement native OS Keychain / libsecret / Windows Credential Manager channels for `secure_store`.
- Package signed/portable builds across macOS (`.dmg`), Linux (`.tar.gz` / `.AppImage`), and Windows (`.exe` / `.zip`) on fleet build hosts.

### Phase 2 — Native Desktop Ergonomics & Auto-Update
- System tray, global shortcuts, multi-window / split panes, macOS vibrancy/glass polish, and Relay-hosted 3-OS auto-updater.

### Phase 3 — Cutover from Legacy `herdr-app` Mod
- Complete feature parity checklist against `apps/desktop/`, publish migration guide, and archive legacy mod.
