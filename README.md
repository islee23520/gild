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

# Local debug/simulator builds
flutter build apk --release
flutter build ios --simulator --no-codesign
```

## Release Distribution

### Android (Signed APK via GitHub Releases + Obtainium)

1. Generate a persistent release keystore once and back it up securely outside Git (never commit `.jks`, `.keystore`, or `android/key.properties`).
2. Create an untracked `android/key.properties` file:

```properties
storeFile=release-keystore.jks
keyAlias=herdr-release
storePassword=<store-password>
keyPassword=<key-password>
applicationId=<your.application.id>
```

3. Build signed ABI-split (`arm64-v8a`, `armeabi-v7a`, `x86_64`) and `universal` APKs plus `SHA256SUMS.txt`:

```bash
bash scripts/release_android.sh
```

4. Attach `dist/v<VERSION>/herdr-chat-mobile-v<VERSION>-arm64-v8a.apk`, `herdr-chat-mobile-v<VERSION>-universal.apk`, and `herdr-chat-mobile-v<VERSION>-SHA256SUMS.txt` to the corresponding versioned GitHub Release (`v<VERSION>`). Android users can install directly or track updates automatically with [Obtainium](https://obtainium.imranr.dev/) pointed at the GitHub Releases feed.

### iOS (TestFlight via App Store Connect API)

1. Copy your personal Apple Developer signing metadata into an untracked local env file (`~/.omo/herdr-chat-mobile-ios.env`, `chmod 600`):

```bash
APPLE_TEAM_ID=<personal-team-id>
FORBIDDEN_APPLE_TEAM_ID=<optional-org-team-id-guard>
IOS_BUNDLE_ID=<your.ios.bundle.id>
ASC_KEY_ID=<app-store-connect-key-id>
ASC_ISSUER_ID=<app-store-connect-issuer-uuid>
ASC_KEY_PATH="$HOME/.appstoreconnect/private_keys/AuthKey_<key-id>.p8"
```

2. Ensure the App record matching `IOS_BUNDLE_ID` exists once in App Store Connect (`Apps -> + New App`).
3. Archive, export with automatic App Store Connect signing, and upload to TestFlight:

```bash
bash scripts/release_ios_testflight.sh
```
