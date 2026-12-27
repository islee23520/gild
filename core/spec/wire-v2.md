# GoNow Wire & `gonow-e2ee-v2` Contract Specification (`wire-v2`)

Status: Frozen v2 Contract
Applies to: `gonowd` (Rust), `gonow-relay` (Node.js), mobile/tablet clients (Dart/Flutter), and thin desktop clients (QuickJS/GPUI).

## 1. Versioning & SSOT

- **Application / release version SSOT**: repository root `VERSION` (semver without leading `v`, e.g., `0.2.35`).
  - `pubspec.yaml` tracks `<VERSION>+<build>` (e.g., `0.2.35+47`).
  - Gateway modules (`index.mjs`, `routes.mjs`, `site-routes.mjs`) read `VERSION` once at module load with explicit environment overrides:
    - `HERDR_APK_VERSION` (default: `v<VERSION>`)
    - `HERDR_IOS_VERSION` (default: `v<VERSION>`)
    - `HERDR_DESKTOP_VERSION` (default: `<VERSION>`)
    - `HERDR_IOS_TESTFLIGHT_URL` (default: `""`; never hardcoded in public source)
- **Protocol identifiers**:
  - E2EE suite: `"gonow-e2ee-v2"`
  - Theme schema: `ThemeTokens` v1 (`theme-tokens-v1.schema.json`, `schemaVersion: 1`)
  - Legacy `/api/state` compatibility field `version` remains `"0.2.6"` until v1 clients retire; `/api/health` exposes the SSOT `version`.

## 2. Upstream Terminal Kernel Contract (`hc connect`)

`gonowd` integrates with `herdr-core` (`hc`) exclusively through its official cross-OS stdio OpenRPC 1.3.2 transport (`hc connect`), honoring `HERDR_HC_BIN` override:

1. Immediately after spawning `hc connect`, the host MUST send `hello` with `{ "framed": true }` before invoking `terminal.attach` (otherwise `hc` rejects with `-32000 needs_framed`).
2. Host identity uses stable `core.id` from `hello` / `server.status` (`hc server status --json`). Mutable tuples (`hostname|platform|arch|hostId`) MUST NOT be used as canonical identity.
3. Live events arrive via `events.subscribe` (`event`, 15 s `heartbeat`, and `missed` + snapshot resync on lag).
4. Terminal streaming uses `terminal.attach` framed channels (`DATA`, `RESIZE`, `FOCUS`, `FACTS`, `CREDIT`, `CLOSE`, optional `AUTOMATIC_INPUT`).
5. When `hc` is missing or unverified, emit typed error code `hc_required` (with temporary compatibility alias `compatCode: "dori_host_required"` during transition).

## 3. Drop-In HTTP API Contract

All control-plane routes remain reachable in plaintext over TLS only. All tenant data routes require `gonow-e2ee-v2` envelopes when `HERDR_REQUIRE_E2EE=1`.

### 3.1 Fail-Closed `HERDR_REQUIRE_E2EE=1` Allowlist

When `HERDR_REQUIRE_E2EE=1`, the relay MUST reject every relayed tenant route outside this allowlist unless wrapped in a valid `gonow-e2ee-v2` envelope (`/api/e2ee/rpc` or encrypted WS/SSE):

- `/api/health`
- `/api/auth/*`
- `/api/access/*`
- `/api/admin/*`
- `/api/hosts*` (`/api/hosts` and `/api/hosts/*`)
- `/api/e2ee/*`
- `/api/host/ws` (host outbound tunnel WebSocket upgrade)

Non-`/api/` public landing/installer routes (`/`, `/style.css`, `/app.js`, `/assets/*`, `/install.sh`, `/install.ps1`, `/download/*`, `/setup/github-app*`) remain unaffected.

Rejected plaintext tenant requests MUST return:
- HTTP `403` with `{ "ok": false, "code": "e2ee_required", "error": "E2EE v2 envelope required" }` when unencrypted.
- HTTP `426` with `{ "ok": false, "code": "upgrade_required", "error": "gonow-e2ee-v2 required" }` when a legacy `v1` envelope is supplied.
- Zero plaintext fallback is permitted.

### 3.2 Control-Plane Routes

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Service status, SSOT `version`, `e2eeSupported`, `e2eeVersion`, `apkVersion`, `iosVersion`, `iosTestflightUrl`, `desktopVersion`. |
| `GET` | `/api/auth/info` | Auth provider configuration summary. |
| `POST` | `/api/auth/github/start` | Start GitHub Device Flow (`deviceName`, `kind: "client"\|"host"`). |
| `POST` | `/api/auth/github/poll` | Poll Device Flow; optional `setCookie` for web console CSRF-guarded cookie. |
| `GET` | `/api/auth/devices` | List authorized client/host devices for the account. |
| `POST` | `/api/auth/devices/revoke` | Instantly revoke a single device or host (closes only that socket and notifies paired host). |
| `POST` | `/api/auth/ticket` | Issue short-lived (60 s) ticket for local non-E2EE compatibility only; rejected when `HERDR_REQUIRE_E2EE=1`. |
| `POST` | `/api/auth/logout` | Revoke current bearer/cookie token. |
| `DELETE` | `/api/account` | Revoke all devices, disconnect all hosts, purge account rows, anonymize 30-day audit entries. |
| `POST` | `/api/access/request` | Submit invite-gated access request. |
| `GET/POST` | `/api/admin/*` | Admin approval/revocation/audit endpoints (zero-knowledge audit rows only). |
| `GET` | `/api/hosts` | List online hosts with `hostId`, `hostCoreId`, `hostLabel`, `platform`, `e2eePubKey`, `e2eeSafetyCode`, `transport`. |
| `POST` | `/api/hosts/pairing-code` | Issue short-lived 6-digit pairing code. |
| `GET` | `/api/hosts/trusted` | List paired hosts (`requireHcHost` / `requireDoriHost` compat). |
| `POST` | `/api/hosts/approve` | Approve a pending paired host. |
| `POST` | `/api/e2ee/handshake` | Relay `e2ee_hello` / `e2ee_hello_ack` negotiation messages opaquely. |
| `POST` | `/api/e2ee/rpc` | Relay opaque `gonow-e2ee-v2` encrypted RPC request/response envelopes (`{ hostId, e2ee }`). |
| `GET` | `/api/e2ee/events` | Optional explicit encrypted SSE endpoint alias (same semantics as `/api/events`). |

### 3.3 Tenant Data-Plane Routes (Drop-In `routes.mjs` Parity)

Inside an encrypted `rpc_req` inner JSON payload (`{ method, path, body }`), `gonowd` exposes the exact `routes.mjs` API:

- State & transcripts: `GET /api/state`, `GET /api/chat`, `GET /api/machines/status`
- Git & diff: `GET /api/git`, `GET /api/git/commit`, `GET /api/diff`
- DAGs: `GET /api/dags`, `POST /api/dags/invalidate`
- Workspace helpers: `GET /api/files`, `GET /api/slash`, `GET/POST /api/config`
- Control: `POST /api/send`, `POST /api/keys`, `POST /api/upload`, `POST /api/launch`
- Sessions & artifacts: `GET /api/artifact`, `POST /api/artifact/review`, `POST /api/sidebar/archive`, `POST /api/session/pin`, `POST /api/session/close`, `POST /api/session/title`, `GET /api/sessions/history`, `POST /api/sessions/resume`
- Direct bot hub: `POST /api/dori/summon`, `GET /api/dori-avatar/meta`, `GET/POST/DELETE /api/dori-avatar`
- Media (chunked AEAD in v2): `GET /api/image` (max 8 MiB raw, served as 64 KiB `media_chunk` envelopes)
- Preferences & device control: `GET/POST /api/prefs`, `GET/POST /api/device/presence`, `POST /api/device/control`, `POST /api/device/control/ack`

## 4. Real-Time SSE & Loopback QuickJS WebSocket

### 4.1 `/api/events` (SSE)

- Dispatches live `hc events.subscribe`, transcript updates, `theme.changed`, device-control notifications, and revocation events (`target latency < 200 ms` local).
- Idle heartbeat: `: keepalive\n\n` every `15 s`.
- **Per-host bounded ring buffer**:
  - Max events: `64`
  - Max cumulative payload bytes: `1 MiB` (`1,048,576` bytes)
  - Eviction policy: FIFO oldest-first whenever either limit would be exceeded.
- **Resume & overflow**:
  - Every SSE event carries `id: <hostCoreId>:<seq>` (monotonic integer `seq` per host epoch).
  - Clients reconnect with `Last-Event-ID: <hostCoreId>:<seq>`.
  - If the requested `seq` is missing (evicted, stale epoch, or buffer overflow), the host emits:
    ```
    event: resync
    id: <hostCoreId>:<latestSeq>
    data: {"type":"resync","reason":"buffer_overflow","latestSeq":70,"ts":1760000000000}
    ```
    Clients receiving `resync` MUST perform a full `/api/state` refresh and re-anchor their cursor.
- In E2EE mode, relay forwards opaque encrypted `sse_event` envelopes without parsing contents.

### 4.2 `/api/events/ws` (Loopback QuickJS Stream)

- Bound exclusively to `127.0.0.1` / `::1` for QuickJS clients (`herdr-app`) that lack `EventSource` and `ReadableStream`.
- Supports `?lastEventId=<hostCoreId>:<seq>` query parameter matching `Last-Event-ID` resume and `resync` behavior.
- Carries UTF-8 JSON text frames containing the exact same event payloads (`state`, `transcript`, `theme.changed`, `resync`, `revoked`).

## 5. 60fps Binary/Framed PTY Stream (`/api/pty/ws`)

Terminal streaming is isolated from HTTP RPC to prevent head-of-line blocking:

- Query params: `address`, `cols`, `rows`, `observe` (`1` default for mobile/secondary viewers), `hostId`.
- **Flow control (`AttachResult.CREDIT`)**:
  - Viewer starts with an explicit byte credit window (recommended: `262,144` bytes / `256 KiB`).
  - Host stops forwarding `pty_data` when outstanding credit hits `0`.
  - Viewer sends `{ "type": "credit", "bytes": N }` (encrypted inside `pty_ctrl`) as its terminal buffer drains.
- **Multi-client resize policy (`observe`-default)**:
  - Secondary viewers default to `observe: true`, leaving desktop geometry untouched.
  - `RESIZE` updates are only sent upstream when the client explicitly claims interactive control (`observe: false`).
  - When `AttachResult.resize_notifications` is `true`, viewers apply core-sent `RESIZE` frames before replacement paints.
- **Control JSON payloads** (plaintext only on local loopback compatibility; ALWAYS encrypted as `kind: "pty_ctrl"` in E2EE v2):
  - `meta`: `{ "type": "meta", "address", "cols", "rows", "desktopCols", "desktopRows", "resizeNotifications", "automaticInput" }`
  - `input`: `{ "type": "input", "data": "<utf8>" }`
  - `resize`: `{ "type": "resize", "cols": 100, "rows": 32 }`
  - `credit`: `{ "type": "credit", "bytes": 65536 }`
  - `focus`: `{ "type": "focus", "focused": true }`
  - `exit`: `{ "type": "exit", "code": 0 }`
  - `close`: `{ "type": "close" }`
- **Encrypted binary transport**:
  - Relay `/api/pty/ws` accepts ONLY `gonow-e2ee-v2` JSON envelopes or compact `0x02` binary frames (Section 7.6) when `HERDR_REQUIRE_E2EE=1`. Plaintext base64 PTY messages are forbidden.

## 6. Per-Route `TransportAdapter` & Host Deduplication

`gonowd` selects routing per request/route without global split-brain:

- **`DorifaceCompatTransport`**: checks live runtime readiness of an optional local `doriface-host` backend (not merely binary presence on `PATH`). When healthy, owner `hc --on <machine>` traffic passes through untouched.
- **`GonowRelayTransport`**: serves zero-Doriterm external/SaaS and mobile/tablet clients via outbound WSS tunnel (`/api/host/ws`) to `gonow-relay`.
- **Deduplication key**: machines appearing on both transports are merged strictly by `hc core.id` (`hc server status --json`), preserving the fastest healthy route and surfacing `transport: "doriface" | "relay" | "local"`.
- **Host error code**: missing/unverified `hc` returns `code: "hc_required"` with optional transition field `compatCode: "dori_host_required"`.
- **Zero-knowledge relay logs**: `audit_events` and relay error logs MUST omit plaintext paths, terminal titles, prompts, command arguments, and decrypted payloads.

## 7. `gonow-e2ee-v2` Cryptographic Specification

Canonical test vectors live in `core/spec/e2ee-v2-vectors.json`. All raw X25519 keys are 32 bytes; JSON fields use unpadded `base64url`.

### 7.1 Handshake & Both-Side CSPRNG `sessionId`

1. Each peer maintains a persistent X25519 identity keypair:
   - Host: `(hostIdPriv, hostIdPub)` stored `0600`.
   - Client device: `(deviceIdPriv, deviceIdPub)` stored in OS secure storage (Keychain / Keystore).
   - Safety Code: uppercase hex of `SHA-256(rawPub)` first 6 bytes formatted `XXXX-XXXX-XXXX`.
2. For every new session, reconnect, or app restart, both peers generate fresh CSPRNG material:
   - Client generates `clientEph = X25519()` and 16-byte `clientNonce = CSPRNG(16)`.
   - Host generates `hostEph = X25519()` and 16-byte `hostNonce = CSPRNG(16)`.
3. Client sends `e2ee_hello`:
   ```json
   {
     "type": "e2ee_hello",
     "v": "gonow-e2ee-v2",
     "hostCoreId": "<core.id>",
     "deviceId": "<deviceId>",
     "clientIdPub": "<b64url 32B>",
     "clientEphPub": "<b64url 32B>",
     "clientNonce": "<b64url 16B>"
   }
   ```
4. Host verifies device approval, non-revocation, pinned `clientIdPub`, matching `hostCoreId`, and rejects previously seen `(deviceId, clientNonce)`. Host replies `e2ee_hello_ack`:
   ```json
   {
     "type": "e2ee_hello_ack",
     "v": "gonow-e2ee-v2",
     "hostCoreId": "<core.id>",
     "deviceId": "<deviceId>",
     "hostIdPub": "<b64url 32B>",
     "hostEphPub": "<b64url 32B>",
     "hostNonce": "<b64url 16B>",
     "sessionId": "<b64url(clientNonce || hostNonce)>",
     "confirmHost": "<b64url HMAC-SHA256(h2cKey, 'confirm-host' || sessionIdRaw)>"
   }
   ```
5. `sessionIdRaw = clientNonce || hostNonce` (exact 32 bytes). Both sides record seen `sessionId` values in a bounded store and MUST reject any reuse across reconnects or restarts with `code: "session_id_reused"`.
6. Client verifies `hostIdPub` matches the pinned identity key for `hostCoreId` and verifies `confirmHost` in constant time before transmitting data frames.

### 7.2 3-DH Key Schedule & HKDF-SHA256

All Diffie-Hellman outputs MUST be rejected if equal to 32 zero bytes (low-order point check).

```
dh1 = X25519(clientIdPriv, hostEphPub)   == X25519(hostEphPriv, clientIdPub)
dh2 = X25519(clientEphPriv, hostIdPub)   == X25519(hostIdPriv, clientEphPub)
dh3 = X25519(clientEphPriv, hostEphPub)  == X25519(hostEphPriv, clientEphPub)
ikm = dh1 || dh2 || dh3                  (96 bytes)

lp(b)      = u32_be(len(b)) || b
transcript = lp(utf8(hostCoreId))
          || lp(utf8(deviceId))
          || clientIdPubRaw (32B)
          || hostIdPubRaw   (32B)
          || clientEphPubRaw(32B)
          || hostEphPubRaw  (32B)

salt     = SHA-256(sessionIdRaw || transcript)
info_c2h = utf8("gonow-e2ee-v2|c2h|" + hostCoreId + "|" + deviceId + "|") || sessionIdRaw
info_h2c = utf8("gonow-e2ee-v2|h2c|" + hostCoreId + "|" + deviceId + "|") || sessionIdRaw

c2hKey = HKDF-SHA256(ikm, salt, info_c2h, 32)
h2cKey = HKDF-SHA256(ikm, salt, info_h2c, 32)
```

- `c2hKey` encrypts client → host frames only (`dir = "c2h"`, `dirByte = 0x01`).
- `h2cKey` encrypts host → client frames only (`dir = "h2c"`, `dirByte = 0x02`).
- Private and ephemeral key buffers MUST be zeroized on drop where supported.

### 7.3 Deterministic 96-bit Nonce & `seq`

```
nonce = dirByte (1B) || 0x00 0x00 0x00 (3B) || u64_be(seq) (8B)
```

- `seq` starts at `1` independently for each `(sessionId, direction)` and strictly increments by `1` per sent frame (`seq == 0` is invalid).
- Nonces are derived on both ends and omitted from wire envelopes.
- Senders MUST re-handshake before reaching `2^32` frames (recommended soft ceiling) or `24 h` session age.

### 7.4 Canonical Binary AAD & Cipher

Cipher: `AES-256-GCM` with 16-byte authentication tag.

```
baseAad = lp(utf8("gonow-e2ee-v2"))
       || sessionIdRaw (32B)
       || lp(utf8(hostCoreId))
       || lp(utf8(deviceId))
       || u8(dirByte)
       || u64_be(seq)
       || lp(utf8(kind))
       || lp(utf8(streamId))
```

Allowed `kind` values: `"rpc_req"` (`c2h`), `"rpc_res"` (`h2c`), `"sse_event"` (`h2c`), `"pty_data"`, `"pty_ctrl"`, `"media_chunk"`.

For `kind == "media_chunk"`:
```
mediaAad = baseAad || u32_be(chunkIndex) || u32_be(totalChunks) || u8(isFinal ? 1 : 0)
```
- Max plaintext chunk size: `65,536` bytes (`64 KiB`).
- Max total raw media size: `8,388,608` bytes (`8 MiB`).
- `chunkIndex` is 0-based (`0 <= chunkIndex < totalChunks`); `isFinal` is `true` iff `chunkIndex == totalChunks - 1`.
- Receivers MUST reject missing, duplicate, out-of-bounds, or truncated sequences (`isFinal == false` at EOF).

### 7.5 Anti-Replay Sliding Window

- Per `(sessionId, direction)` receive state: `maxSeq = 0`, `windowBits = 0` (64-bit mask, window size `W = 64`).
- Reject before decrypt if:
  - `seq == 0` → `invalid_seq`
  - `seq <= maxSeq && (maxSeq - seq) >= 64` → `seq_out_of_window`
  - `seq <= maxSeq && ((windowBits >> (maxSeq - seq)) & 1) == 1` → `seq_replayed`
- Check device/host revocation status BEFORE decrypting any frame.
- Update `(maxSeq, windowBits)` ONLY AFTER AES-256-GCM tag verification succeeds:
  - If `seq > maxSeq`: shift `windowBits` left by `seq - maxSeq` (clamped to 64 bits), OR `1`, set `maxSeq = seq`.
  - Else: `windowBits |= (1 << (maxSeq - seq))`.

### 7.6 Wire Envelopes

JSON envelope (HTTP `/api/e2ee/rpc`, SSE `data:`, WS text):
```json
{
  "v": "gonow-e2ee-v2",
  "sid": "<base64url 32B>",
  "dir": "c2h",
  "seq": 1,
  "kind": "rpc_req",
  "streamId": "req_01",
  "ct": "<base64url>",
  "tag": "<base64url 16B>"
}
```
When `kind == "media_chunk"`, also include `"chunkIndex"`, `"totalChunks"`, and `"isFinal"`.

Compact binary WS frame (optional 60fps `/api/pty/ws` framing):
```
[u8 version=0x02]
[u8 dirByte=0x01|0x02]
[u8 kindByte=0x10(pty_data)|0x11(pty_ctrl)]
[u64_be seq]
[32B sessionIdRaw]
[u16_be streamIdLen][streamId UTF-8]
[u32_be ctLen][ciphertext]
[16B gcmTag]
```

## 8. Theme Sync Contract (`ThemeTokens` v1)

Host theme watchers normalize every `(fg, bg)` pair (`fg`, `muted`, `dim` over `bg`/`chrome`/`raised`, `accentFg` over `accent`, `secondaryFg` over `secondary`, `errorFg` over `error`, `green`/`yellow` over `bg`) to WCAG 2.1 contrast ratio `>= 4.5:1` before emitting `theme.changed` over SSE/WS conforming to `core/spec/theme-tokens-v1.schema.json`. Mobile/tablet clients default `syncHostTheme` to `false` (opt-in only).
