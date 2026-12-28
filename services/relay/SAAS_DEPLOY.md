# Gild Public SaaS Relay Deployment Guide

`gild-relay` runs as a **zero-trust multi-tenant broker** (`HERDR_SAAS_RELAY_ONLY=1`, `HERDR_REQUIRE_E2EE=1`) backed by Node 22/24 built-in SQLite WAL storage, per-IP/per-account rate limits, host/PTY quotas, and **`gild-e2ee-v2`** end-to-end encryption (`core/spec/wire-v2.md`).

The application version is read from the repository root `VERSION` file (SSOT) and exposed at `GET /api/health` alongside `e2eeVersion: "gild-e2ee-v2"` and `requireE2ee`.

## Security Properties
- **Zero Local Machine Access**: With `HERDR_SAAS_RELAY_ONLY=1`, the relay server never touches any local `hc` mesh or owner filesystem. Every GitHub account can only reach outbound tunnels registered by that exact GitHub login.
- **Strict Pairing, `hc core.id`, & Fingerprint Lock**: New hosts require a 6-digit pairing code issued from the user's authenticated client, plus persistent host fingerprint pinning in `paired_hosts` keyed by stable `hc core.id` (`login::core:<coreId>`, migrating legacy `login::<hostId>` rows automatically). Unverified hosts without `hc` are rejected with `code: "hc_required"` (transition alias `compatCode: "dori_host_required"`).
- **End-to-End Encryption (`gild-e2ee-v2`)**:
  - 3-DH X25519 handshake with both-side 16-byte CSPRNG nonces (`sessionId = clientNonce || hostNonce`) and HKDF-SHA256 direction-separated keys (`c2hKey`, `h2cKey`).
  - AES-256-GCM with deterministic direction-separated 96-bit nonces, canonical binary AAD, 64-sequence anti-replay sliding window, and constant-time key confirmation HMACs.
  - Chunked `media_chunk` envelopes (`64 KiB` max chunk, `8 MiB` max raw media) and compact `0x02` binary WebSocket frames for `/api/pty/ws`.
  - Opaque encrypted SSE forwarding on `/api/e2ee/events` (supports `Last-Event-ID` resume and `resync` overflow events; no 15s keepalive stub).
  - Public key + 12-char Safety Code (`XXXX-XXXX-XXXX`) verified out-of-band.
- **Fail-Closed `HERDR_REQUIRE_E2EE=1` Allowlist**:
  - Control-plane allowlist: `/api/health`, `/api/auth/*` (excluding `/api/auth/ticket`, rejected `403`), `/api/account`, `/api/access/*`, `/api/admin/*`, `/api/hosts`, `/api/hosts/*`, `/api/e2ee/*`, and `/api/host/ws`.
  - Every other `/api/*` tenant route (`/api/state`, `/api/events`, `/api/chat`, `/api/send`, `/api/keys`, `/api/upload`, `/api/artifact`, `/api/image`, `/api/dori-avatar`, plaintext `/api/pty/ws`, and any unlisted path) fails closed with HTTP `403` (`e2ee_required`) or HTTP `426` (`upgrade_required` for legacy `v1` envelopes) with zero plaintext fallback.
  - Encrypted PTY upgrades connect with `e2ee=gild-e2ee-v2` (query param or `X-Gild-E2EE: gild-e2ee-v2`) and accept only `gild-e2ee-v2` JSON envelopes (`e2ee_frame` or raw envelope) or compact `0x02` binary frames.
- **Instant Revocation, Account Deletion & Zero-Knowledge Audit**:
  - `POST /api/auth/devices/revoke` disconnects only the revoked device's SSE/PTY (or host) socket and pushes `device_revoked` to remaining paired hosts while sibling devices stay live.
  - `POST /api/hosts/revoke` disconnects only the targeted host tunnel (by `hostId` or `hostCoreId`).
  - `DELETE /api/account` disconnects all hosts and client streams, revokes and deletes `devices`/`paired_hosts`/`access_users` rows, deletes `audit_events` older than 30 days, and anonymizes remaining 30-day audit rows.
  - `audit_events` scrubs `meta_json` and `target_id` to an allowlist of safe non-content fields so plaintext paths, titles, prompts, and payloads are never written.
- **Abuse Controls**: Sliding-window rate limits (auth `20/min/IP`, API `240/min/account`), tenant quotas (`5` online hosts, `8` concurrent PTYs per account), and RPC payload cap (`6 MiB` default, configurable via `HERDR_MAX_RPC_BYTES`).

## Option 1: Deploy to Fly.io (Recommended — ~2 minutes)
```bash
cd services/relay
fly launch --copy-config --no-deploy
fly volumes create gild_relay_data --region nrt --size 1

# Invite-only / owner-approved server (with fail-closed E2EE v2):
fly secrets set \
  HERDR_SAAS_RELAY_ONLY=1 \
  HERDR_REQUIRE_E2EE=1 \
  HERDR_MULTI_TENANT=1 \
  HERDR_INVITE_APPROVAL=1 \
  HERDR_ADMIN_LOGINS="your-github-login" \
  HERDR_GITHUB_ALLOWED_USERS="your-github-login" \
  HERDR_GITHUB_CLIENT_ID=Iv23li...

# Or open public SaaS signup:
# fly secrets set HERDR_SAAS_RELAY_ONLY=1 HERDR_REQUIRE_E2EE=1 HERDR_GITHUB_CLIENT_ID=Iv23li... HERDR_ALLOW_PUBLIC_SIGNUP=1

fly deploy
curl https://<your-app>.fly.dev/api/health
```

## Option 2: Deploy to Any VPS with Docker Compose
```bash
cd services/relay
HERDR_SAAS_RELAY_ONLY=1 \
HERDR_REQUIRE_E2EE=1 \
HERDR_MULTI_TENANT=1 \
HERDR_INVITE_APPROVAL=1 \
HERDR_ADMIN_LOGINS="your-github-login" \
HERDR_GITHUB_ALLOWED_USERS="your-github-login" \
HERDR_GITHUB_CLIENT_ID=Iv23li... \
docker compose up -d --build
```
Put Caddy / Nginx / Cloudflare Tunnel in front for HTTPS + WebSocket upgrade.

## End-User Onboarding (`gildd` / `gild-host`)
1. On the mobile/tablet app: enter `https://<your-relay-domain>`, and sign in with GitHub.
2. Open **Device Management** to generate a 6-digit **Pairing Code**.
3. On the user's PC/Mac, pair the host daemon with `herdr-core` (`hc`) running and confirm the 12-char **E2EE Safety Code** matches the client app.
4. Keep `HERDR_REQUIRE_E2EE=1` enabled in production so unencrypted tenant routes and legacy `v1` envelopes are always rejected.
