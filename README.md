# herdr-chat-mobile

Native Flutter iOS & Android client and self-hosted `herdr-core (hc)` gateway providing mobile feature parity with `herdr-chat-layout`.

## Highlights

- **Chat + Terminal Parity**: Switch seamlessly between structured Markdown/GFM chat feeds and live terminal screens while keeping the unified bottom statusline anchored in both modes.
- **Multi-Machine `hc` Mesh Support**: Browse machines and root coding agents (AGY, Codex, OmO), inspect folded child sub-lanes, launch new sessions, and answer blocked prompts (`NEEDS ANSWER`) from mobile.
- **Direct Bot & Slack Thread Hub**: Keep direct conversations isolated from external Slack threads while viewing real channel/participant names and choosing external reply or internal discussion mode per thread.
- **Deep Workspace Inspector**: Inspect vector cubic-bezier Git commit graphs (`All branches` / `Current` / `Remotes` / commit file stats), live `Swarm × DAG` dynamic workflow waves, worktrees, pull requests, issues, unified diffs, live model/mode config, todos, subagents, swarms, and markdown artifacts.
- **Offline Preview Mode**: Starts in built-in demo mode out of the box and connects to any reachable `herdr-chat-mobile` gateway over localhost, LAN, or private mesh HTTPS (e.g., Tailscale Serve).

## Repository Layout

```text
.
├── lib/                    # Flutter application (models, transport, controller, widgets)
├── test/                   # Flutter unit & widget tests
├── android/                # Android platform scaffold
├── ios/                    # iOS platform scaffold
├── gateway/
│   ├── server/             # Node.js HTTP + SSE gateway over herdr-core (hc)
│   ├── probes/             # Bytecode-free Python 3 session/git/diff/config probes
│   └── tests/              # Node built-in gateway test suite
├── VERSION                 # Release version (0.0.2)
└── CHANGELOG.md            # Release history
```

## Running the Mobile Gateway

Requires Node.js `>=20`, Python 3, and `herdr-core` (`hc`) on the host machine.

```bash
cd gateway
HOST=127.0.0.1 PORT=4178 HERDR_MOBILE_TOKEN="<secret-token>" PYTHONDONTWRITEBYTECODE=1 node server/index.mjs
```

To expose privately over Tailscale HTTPS without opening public ports:

```bash
tailscale serve --bg 4178
```

Then open **Gateway Connection** in the mobile app and enter your `https://<host>.<tailnet>.ts.net` (or LAN `http://<host>:4178`) URL and Bearer token.

## Verification & Builds

```bash
# Gateway unit & integration tests (zero .pyc files)
cd gateway && PYTHONDONTWRITEBYTECODE=1 node --test tests/*.test.mjs

# Flutter static analysis & widget tests
flutter pub get
flutter analyze
flutter test

# Release Android APK & iOS simulator bundle
flutter build apk --release
flutter build ios --simulator --no-codesign
```
