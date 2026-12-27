# Gild Monorepo

Unified source of truth for the Gild / GoNow product family — desktop thin client, mobile & iPad apps, website, E2EE relay gateway, Rust host daemon, and shared wire/crypto specs.

## Layout

| Path | Role | Stack |
|---|---|---|
| [`core/`](core/) | `gonowd` host daemon + 5 crates (`gonow-hc`, `gonow-crypto`, `gonow-probes`, `gonow-omarchy`, `gonow-dori`) + shared specs (`core/spec/`) | Rust (`rustls`, 0 `openssl-sys`) |
| [`services/relay/`](services/relay/) | Zero-knowledge E2EE v2 relay server (`gonow-relay`), multi-tenant auth, probes, and 3-OS cutover/rollback installers | Node.js (ESM) + Python 3 stdlib |
| [`apps/desktop/`](apps/desktop/) | `herdr-app` chat layout mod + optional `gonowd` loopback WS thin client + live Omarchy WCAG AA theme (mirrored to public `islee23520/herdr-chat-layout`) | QuickJS / GPUI |
| [`apps/mobile/`](apps/mobile/) | iOS, iPadOS, and Android client with pure-Dart `gonow-e2ee-v2`, chunked `Image.memory` media, encrypted SSE, and dynamic app-icon/Direct Bot sync | Flutter / Dart |
| [`apps/web/`](apps/web/) | Static product & onboarding site served by `services/relay` | HTML / CSS / JS |
| [`scripts/mirror-desktop.sh`](scripts/mirror-desktop.sh) | Splits `apps/desktop` via `git subtree split`, verifies neutrality/LOC hygiene & tests, and mirrors cleanly to public `herdr-chat-layout` | Bash |

## Quick Verification

```bash
# 1. Rust core workspace + release gonowd
cargo test --manifest-path core/Cargo.toml --workspace
cargo clippy --manifest-path core/Cargo.toml --workspace --tests -- -D warnings
cargo build --release --manifest-path core/Cargo.toml --bin gonowd

# 2. Relay + Website + Live gonowd <-> relay E2E
PYTHONDONTWRITEBYTECODE=1 node --test services/relay/tests/*.test.mjs

# 3. Desktop mod (herdr-chat-layout)
(cd apps/desktop && PYTHONDONTWRITEBYTECODE=1 node --test tests/*.test.mjs)

# 4. Mobile & iPad (requires Flutter SDK)
cd apps/mobile && flutter analyze && flutter test

# 5. Public desktop mirror dry-run
./scripts/mirror-desktop.sh --dry-run
```
