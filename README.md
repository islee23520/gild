# Gild Monorepo

Unified open-source monorepo for the Gild product family — desktop thin client, mobile & iPad apps, website, self-hostable zero-knowledge E2EE v2 relay gateway, Rust host daemon, and shared wire/crypto specs.

## Layout

| Path | Role | Stack |
|---|---|---|
| [`core/`](core/) | `gildd` host daemon + 5 crates (`gild-hc`, `gild-crypto`, `gild-probes`, `gild-omarchy`, `gild-dori`) + shared specs (`core/spec/`) | Rust (`rustls`, 0 `openssl-sys`) |
| [`services/relay/`](services/relay/) | Zero-knowledge E2EE v2 relay server (`gild-relay`), multi-tenant auth, invite-approval gate, probes, and 3-OS installers | Node.js (ESM) + Python 3 stdlib |
| [`apps/desktop/`](apps/desktop/) | `herdr-app` chat layout mod + optional `gildd` loopback WS thin client + live Omarchy WCAG AA theme (mirrored to public `islee23520/herdr-chat-layout`) | QuickJS / GPUI |
| [`apps/mobile/`](apps/mobile/) | iOS, iPadOS, and Android client with pure-Dart `gild-e2ee-v2`, chunked `Image.memory` media, encrypted SSE, and dynamic app-icon/Direct Bot sync | Flutter / Dart |
| [`apps/web/`](apps/web/) | Static product & onboarding site served by `services/relay` | HTML / CSS / JS |
| [`scripts/mirror-desktop.sh`](scripts/mirror-desktop.sh) | Splits `apps/desktop` via `git subtree split`, verifies neutrality/LOC hygiene & tests, and mirrors cleanly to public `herdr-chat-layout` | Bash |

## Self-Hosting Your Own Gild Relay

Anyone can host their own isolated zero-knowledge Gild relay server and connect their own desktop, iOS/iPadOS, and Android apps to it. Full deployment & security properties live in [`services/relay/SAAS_DEPLOY.md`](services/relay/SAAS_DEPLOY.md).

### Option A — Docker Compose (VPS / Home Server)
```bash
git clone https://github.com/islee23520/gild.git
cd gild/services/relay

# Invite-only / owner-approved server (recommended):
HERDR_SAAS_RELAY_ONLY=1 \
HERDR_REQUIRE_E2EE=1 \
HERDR_MULTI_TENANT=1 \
HERDR_INVITE_APPROVAL=1 \
HERDR_ADMIN_LOGINS="your-github-login" \
HERDR_GITHUB_ALLOWED_USERS="your-github-login" \
HERDR_GITHUB_CLIENT_ID="Iv23li..." \
docker compose up -d --build
```
- Put Caddy, Nginx, or Cloudflare Tunnel in front for HTTPS + WebSocket upgrades (`PORT=4178`).
- **Strict Access Control**: With `HERDR_INVITE_APPROVAL=1` and `HERDR_GITHUB_ALLOWED_USERS`, only explicitly allowed or admin-approved GitHub accounts can connect. With `HERDR_SAAS_RELAY_ONLY=1`, the relay never exposes the server host's local `hc` sessions — each user can only reach their own E2EE-paired machines.
- **Connect Clients**: Point the Gild mobile/iPad app (or desktop `gildd`) to `https://<your-relay-domain>`, sign in with GitHub, issue a 6-digit pairing code, and verify the 12-char E2EE v2 Safety Code.

### Option B — Fly.io (~2 minutes)
See [`services/relay/SAAS_DEPLOY.md`](services/relay/SAAS_DEPLOY.md) for the ready-to-use `fly.toml` deployment steps.

## Quick Verification

```bash
# 1. Rust core workspace + release gildd
cargo test --manifest-path core/Cargo.toml --workspace
cargo clippy --manifest-path core/Cargo.toml --workspace --tests -- -D warnings
cargo build --release --manifest-path core/Cargo.toml --bin gildd

# 2. Relay + Website + Live gildd <-> relay E2E
PYTHONDONTWRITEBYTECODE=1 node --test services/relay/tests/*.test.mjs

# 3. Desktop mod (herdr-chat-layout)
(cd apps/desktop && PYTHONDONTWRITEBYTECODE=1 node --test tests/*.test.mjs)

# 4. Mobile & iPad (requires Flutter SDK)
cd apps/mobile && flutter analyze && flutter test

# 5. Public desktop mirror dry-run
./scripts/mirror-desktop.sh --dry-run
```
