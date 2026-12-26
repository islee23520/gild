# gonow Public SaaS Relay Deployment Guide (`v0.3.0`)

`gonow-relay` runs as a **zero-trust multi-tenant broker** (`HERDR_SAAS_RELAY_ONLY=1`) backed by Node 22/24 built-in SQLite WAL storage, per-IP/per-account rate limits, host/PTY quotas, and X25519 + AES-256-GCM end-to-end encryption (`gonow-e2ee-v1`).

## Security Properties
- **Zero Local Machine Access**: With `HERDR_SAAS_RELAY_ONLY=1`, the relay server never touches any local `hc` mesh or owner filesystem. Every GitHub account can only reach outbound tunnels registered by that exact GitHub login.
- **Strict Pairing + Fingerprint Lock**: New hosts require a 6-digit pairing code issued from the user's authenticated mobile app, plus persistent host fingerprint binding (`paired_hosts`).
- **End-to-End Encryption (`gonow-e2ee-v1`)**: `gonow-host` generates a local X25519 identity keypair and exposes only its public key + 12-char Safety Code (`XXXX-XXXX-XXXX`). Encrypted RPC/PTY envelopes pass opaquely through the relay so the relay operator cannot read chat or terminal contents.
- **Abuse Controls**: Sliding-window rate limits (auth `20/min/IP`, API `240/min/account`) and tenant quotas (`5` online hosts, `8` concurrent PTYs per account).

## Option 1: Deploy to Fly.io (Recommended — ~2 minutes)
```bash
cd gateway
fly launch --copy-config --no-deploy
fly volumes create gonow_relay_data --region nrt --size 1

# Invite-only beta (friends):
fly secrets set HERDR_GITHUB_CLIENT_ID=Iv23li... HERDR_GITHUB_ALLOWED_USERS="alice,bob"

# Or open public SaaS signup:
# fly secrets set HERDR_GITHUB_CLIENT_ID=Iv23li... HERDR_ALLOW_PUBLIC_SIGNUP=1

fly deploy
curl https://<your-app>.fly.dev/api/health
```

## Option 2: Deploy to Any VPS with Docker Compose
```bash
cd gateway
HERDR_GITHUB_CLIENT_ID=Iv23li... HERDR_ALLOW_PUBLIC_SIGNUP=1 docker compose up -d --build
```
Put Caddy / Nginx / Cloudflare Tunnel in front for HTTPS + WebSocket upgrade.

## End-User / Friend Onboarding (`gonow-host`)
1. On mobile app: open **Connection -> Host**, enter `https://<your-relay-domain>`, and sign in with GitHub.
2. Open **Device Management** to generate a 6-digit **Pairing Code**.
3. On the user's PC/Mac:
```bash
npx gonow-host login --hub https://<your-relay-domain>
npx gonow-host start --pair <6-digit-code>
npx gonow-host doctor
```
4. Verify the 12-char **E2EE Safety Code** displayed by `gonow-host status` matches the mobile app.
