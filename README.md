# Gild

Unified open-source monorepo for the **Gild** product family — desktop thin client (`herdr-app`), iOS/iPadOS & Android apps, product website, self-hostable zero-knowledge E2EE v2 relay server, Rust host daemon (`gildd`), and shared wire/crypto specs.

- **Website**: https://gild.islee.dev
- **Repository**: https://github.com/islee23520/gild

## Repository Layout

| Path | Role | Stack |
|---|---|---|
| [`core/`](core/) | `gildd` host daemon + 5 crates (`gild-hc`, `gild-crypto`, `gild-probes`, `gild-omarchy`, `gild-dori`) + shared specs (`core/spec/`) | Rust (`rustls`, 0 `openssl-sys`) |
| [`agent/`](agent/) | Embedded Gild Agent Plugin Suite (migrated from `agy-omo-plugins`, MIT) — Antigravity plugins, 31 subagents, 40+23 skills, 12 MCP servers, `gild` CLI (+ `agy-omo` compat shim), statusline, `hc` fleet deploy, and Rust hot-path core (`gild-agent-core`) | Python 3.8+ stdlib + Rust |
| [`services/relay/`](services/relay/) | Zero-knowledge E2EE v2 relay server (`gild-relay`), multi-tenant GitHub auth, invite-approval gate, probes, and 3-OS installers | Node.js 22/24 (ESM) + Python 3 stdlib |
| [`apps/desktop/`](apps/desktop/) | `herdr-app` chat layout mod + optional `gildd` loopback WS thin client + live Omarchy WCAG AA theme | QuickJS / GPUI |
| [`apps/mobile/`](apps/mobile/) | iOS, iPadOS, and Android client with pure-Dart `gild-e2ee-v2`, chunked `Image.memory` media, encrypted SSE, and dynamic app-icon/Direct Bot sync | Flutter / Dart |
| [`apps/web/`](apps/web/) | Static product & onboarding site served by `services/relay` | HTML / CSS / JS |

---

## Self-Hosting Your Own Gild Relay

Anyone can run their own isolated **zero-knowledge E2EE v2** Gild relay server and connect their own desktop, iOS/iPadOS, and Android apps directly to it. Full security specs live in [`services/relay/SAAS_DEPLOY.md`](services/relay/SAAS_DEPLOY.md).

### 1. Prerequisites
- A VPS, home server (Docker + Node 22/24), or [Fly.io](https://fly.io) account
- A domain with HTTPS + WebSocket upgrade support (Caddy, Nginx, or Cloudflare Tunnel)
- A **GitHub App** (or OAuth App) with **Device Flow** enabled (`Settings → Developer settings → GitHub Apps → Enable Device Flow`) to obtain `HERDR_GITHUB_CLIENT_ID` (`Iv23li...`)

### 2. Key Environment Variables

| Variable | Recommended Value | Purpose |
|---|---|---|
| `HERDR_SAAS_RELAY_ONLY` | `1` | Never exposes the relay host's local filesystem or local `hc` sessions; every user reaches only their own paired machines. |
| `HERDR_REQUIRE_E2EE` | `1` | Fail-closed `gild-e2ee-v2` enforcement — rejects all unencrypted tenant routes (`403`) and legacy `v1` envelopes (`426`). |
| `HERDR_MULTI_TENANT` | `1` | Isolates hosts, devices, PTYs, and SSE streams per GitHub account. |
| `HERDR_INVITE_APPROVAL` | `1` | **Invite-only gate**: unknown GitHub logins land in a pending queue until approved by an admin (leave `HERDR_ALLOW_PUBLIC_SIGNUP` unset). |
| `HERDR_ADMIN_LOGINS` | `your-github-login` | Comma-separated GitHub usernames who can approve/revoke access in the web admin console. |
| `HERDR_GITHUB_ALLOWED_USERS` | `your-github-login` | Pre-approved GitHub usernames allowed to sign in immediately. |
| `HERDR_GITHUB_CLIENT_ID` | `Iv23li...` | Client ID from your GitHub App with Device Flow enabled. |
| `PORT` | `4178` | Internal HTTP/WebSocket listening port. |

### 3. Option A — Docker Compose (VPS / Home Server)
```bash
git clone https://github.com/islee23520/gild.git
cd gild/services/relay

HERDR_SAAS_RELAY_ONLY=1 \
HERDR_REQUIRE_E2EE=1 \
HERDR_MULTI_TENANT=1 \
HERDR_INVITE_APPROVAL=1 \
HERDR_ADMIN_LOGINS="your-github-login" \
HERDR_GITHUB_ALLOWED_USERS="your-github-login" \
HERDR_GITHUB_CLIENT_ID="Iv23li..." \
docker compose up -d --build
```

Put HTTPS in front of `127.0.0.1:4178` (example `Caddyfile`):
```caddyfile
gild.yourdomain.com {
  reverse_proxy 127.0.0.1:4178
}
```
Verify health:
```bash
curl https://gild.yourdomain.com/api/health
```

### 4. Option B — Fly.io (~2 minutes)
```bash
git clone https://github.com/islee23520/gild.git
cd gild/services/relay

fly launch --copy-config --no-deploy
fly volumes create gild_relay_data --region nrt --size 1

fly secrets set \
  HERDR_SAAS_RELAY_ONLY=1 \
  HERDR_REQUIRE_E2EE=1 \
  HERDR_MULTI_TENANT=1 \
  HERDR_INVITE_APPROVAL=1 \
  HERDR_ADMIN_LOGINS="your-github-login" \
  HERDR_GITHUB_ALLOWED_USERS="your-github-login" \
  HERDR_GITHUB_CLIENT_ID="Iv23li..."

fly deploy
curl https://<your-app>.fly.dev/api/health
```

### 5. Connect Your Devices & Machines
1. **Mobile / iPad App**: Open **Settings → Connection**, enter `https://gild.yourdomain.com`, and sign in via GitHub Device Flow.
2. **Generate Pairing Code**: Open **Device Management** in the app to issue a 6-digit pairing code.
3. **Pair Your PC / Mac**: Run the Gild host daemon (`gildd` or `herdr-core` `hc`) on your machine, pair with the 6-digit code, and verify the **12-char E2EE v2 Safety Code** (`XXXX-XXXX-XXXX`) matches your mobile/desktop client.
4. **Desktop Layout**: Install `apps/desktop` (`python3 -B apps/desktop/install.py`) for `herdr-app` chat layout across macOS, Linux, and Windows.
5. **Agent Plugin Suite (`gild` CLI + Antigravity plugins)**: Install `agent/` locally and across your `hc` fleet (`python3 -B agent/install.py --with-hc-templates --with-statusline --install-cli`). Installs both `gild` (primary CLI) and `agy-omo` (compatibility shim).

---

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
```
