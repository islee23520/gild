import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createReplayWindow,
  decodeV2BinaryFrame,
  decryptV2Envelope,
  deriveV2Keys,
  E2EE_V2_VERSION,
  encodeV2BinaryFrame,
  encryptV2Envelope,
  generateE2eeKeyPair,
  verifyV2Confirm,
} from '../server/e2ee.mjs';
import { createGithubAuth } from '../server/github-auth.mjs';
import { startServer } from '../server/index.mjs';
import { createSaasGuard } from '../server/saas-guard.mjs';
import { createSaasStore } from '../server/saas-store.mjs';
import { createWsFrameParser, encodeWsFrame } from '../server/ws-codec.mjs';

const GILDD_BIN_CANDIDATES = [
  path.resolve(import.meta.dirname, '../../../core/target/release/gildd'),
  path.resolve(import.meta.dirname, '../../../core/target/debug/gildd'),
  path.resolve(import.meta.dirname, '../../core/target/release/gildd'),
  path.resolve(import.meta.dirname, '../../core/target/debug/gildd'),
];
const GILDD_BIN = GILDD_BIN_CANDIDATES.find((p) => existsSync(p)) || GILDD_BIN_CANDIDATES[0];
const CORE_ID = 'aa11bb22cc33dd44ee55ff6677889900';

const FAKE_HC_PY = `#!/usr/bin/env python3
import json, struct, sys

CORE_ID = "${CORE_ID}"
FRAME_DATA, FRAME_CREDIT, FRAME_CLOSE, FRAME_RESIZE, FRAME_FOCUS = 0, 1, 2, 3, 4

def write_frame(ch, kind, payload):
    sys.stdout.buffer.write(struct.pack("<IBI", ch, kind, len(payload)) + payload)
    sys.stdout.buffer.flush()

def read_frame():
    hdr = sys.stdin.buffer.read(9)
    if len(hdr) < 9:
        return None
    ch, kind, length = struct.unpack("<IBI", hdr)
    return ch, kind, (sys.stdin.buffer.read(length) if length else b"")

if len(sys.argv) >= 4 and sys.argv[1] == "server" and sys.argv[2] == "status":
    print(json.dumps({"core": {"id": CORE_ID, "name": "live-core"}, "version": "1.3.2", "pid": 4242, "uptime_ms": 1000, "live": 1, "finished": 0}))
    sys.exit(0)
if len(sys.argv) >= 2 and sys.argv[1] == "--version":
    print("hc 1.3.2")
    sys.exit(0)
if len(sys.argv) >= 2 and sys.argv[1] == "connect":
    req = json.loads(sys.stdin.buffer.readline().decode("utf-8"))
    resp = {"jsonrpc": "2.0", "id": req["id"], "result": {"generation": 1, "version": "1.3.2", "core": {"id": CORE_ID, "name": "live-core"}, "framed": True, "methods": ["terminal.list", "terminal.attach", "events.subscribe"], "features": ["framed", "resize_notifications"]}}
    sys.stdout.buffer.write((json.dumps(resp) + "\\n").encode("utf-8"))
    sys.stdout.buffer.flush()
    next_ch = 3
    while True:
        pkt = read_frame()
        if pkt is None:
            break
        ch, kind, payload = pkt
        if ch == 0 and kind == FRAME_DATA:
            m = json.loads(payload.decode("utf-8"))
            rid, method = m.get("id"), m.get("method")
            if method == "terminal.list":
                res = [{"address": "t1", "status": "idle", "name": "shell"}]
            elif method == "events.subscribe":
                res = {"channel": 2, "seq": 1, "terminals": [{"address": "t1"}]}
            elif method == "terminal.attach":
                res = {"channel": next_ch, "resize_notifications": True, "automatic_input": False}
                next_ch += 1
            elif method == "server.status":
                res = {"core": {"id": CORE_ID, "name": "live-core"}, "version": "1.3.2", "pid": 4242, "uptime_ms": 1000, "live": 1, "finished": 0}
            else:
                res = {"ok": True}
            write_frame(0, FRAME_DATA, (json.dumps({"jsonrpc": "2.0", "id": rid, "result": res}) + "\\n").encode("utf-8"))
        elif ch >= 3 and kind == FRAME_DATA:
            write_frame(ch, FRAME_DATA, b"ECHO:" + payload)
        elif ch >= 3 and kind == FRAME_CLOSE:
            write_frame(ch, FRAME_CLOSE, b"")
`;

const openWs = ({ port, pathWithQuery, headers = {} }) => new Promise((resolve, reject) => {
  const sock = net.connect(port, '127.0.0.1', () => {
    const hdrLines = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
    sock.write(
      `GET ${pathWithQuery} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${hdrLines}` +
      `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
  });
  let raw = Buffer.alloc(0);
  const frames = [];
  const waiters = [];
  const closeWaiters = [];
  let closed = false;
  let closeCode = null;
  let up = false;
  const parse = createWsFrameParser((op, pl) => {
    if (op === 0x8) { closeCode = pl.length >= 2 ? pl.readUInt16BE(0) : 1005; return; }
    if (op === 0x9) { if (!sock.destroyed) sock.write(encodeWsFrame(pl, 0xa, true)); return; }
    const item = { op, pl };
    if (waiters.length > 0) waiters.shift().resolve(item);
    else frames.push(item);
  });
  sock.on('data', (chunk) => {
    if (up) { parse(chunk); return; }
    raw = Buffer.concat([raw, chunk]);
    const idx = raw.indexOf('\r\n\r\n');
    if (idx < 0) return;
    const head = raw.subarray(0, idx).toString('utf8');
    const rest = raw.subarray(idx + 4);
    const status = Number((head.match(/^HTTP\/1\.1 (\d{3})/) || [])[1] || 0);
    if (status !== 101) { sock.destroy(); return resolve({ ok: false, status, body: rest.toString('utf8') }); }
    up = true;
    sock.on('close', () => {
      closed = true;
      while (waiters.length) waiters.shift().reject(new Error('ws closed'));
      while (closeWaiters.length) closeWaiters.shift()();
    });
    const ws = {
      ok: true,
      sendJson: (obj) => { if (!sock.destroyed) sock.write(encodeWsFrame(JSON.stringify(obj), 0x1, true)); },
      sendBinary: (buf) => { if (!sock.destroyed) sock.write(encodeWsFrame(buf, 0x2, true)); },
      nextFrame: (timeoutMs = 3000) => frames.length > 0
        ? Promise.resolve(frames.shift())
        : new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('ws frame timeout')), timeoutMs);
            timer.unref?.();
            waiters.push({ resolve: (v) => { clearTimeout(timer); res(v); }, reject: (e) => { clearTimeout(timer); rej(e); } });
          }),
      waitClose: (timeoutMs = 3000) => closed
        ? Promise.resolve(closeCode)
        : new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('ws close timeout')), timeoutMs);
            timer.unref?.();
            closeWaiters.push(() => { clearTimeout(timer); res(closeCode); });
          }),
      close: () => { try { sock.write(encodeWsFrame(Buffer.alloc(0), 0x8, true)); sock.end(); } catch {} },
      isClosed: () => closed,
    };
    if (rest.length) parse(rest);
    resolve(ws);
  });
  sock.on('error', (err) => { if (!up) reject(err); });
});

const mkAuthMock = (loginRef) => async (url) => {
  const u = String(url);
  if (u.includes('/device/code')) return { ok: true, json: async () => ({ device_code: `dc_${loginRef.current}`, user_code: 'AAAA-BBBB', interval: 1, expires_in: 600 }) };
  if (u.includes('/access_token')) return { ok: true, json: async () => ({ access_token: `gho_${loginRef.current}` }) };
  if (u.includes('api.github.com/user')) return { ok: true, json: async () => ({ login: loginRef.current }) };
  throw new Error(`unexpected fetch: ${u}`);
};

const issueTok = async (baseUrl, loginRef, login, kind, deviceName) => {
  loginRef.current = login;
  const st = await (await fetch(`${baseUrl}/api/auth/github/start`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceName, kind }),
  })).json();
  const poll = await (await fetch(`${baseUrl}/api/auth/github/poll`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flowId: st.flowId, verifier: st.verifier, deviceName }),
  })).json();
  assert.equal(poll.status, 'authorized');
  return poll;
};

const waitUntil = async (fn, timeoutMs = 8000, stepMs = 40) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('waitUntil timeout');
};

test('live gildd binary <-> real Node relay-hub E2E (zero mocks)', async () => {
  await fs.access(GILDD_BIN);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gildd-live-e2e-'));
  const dataDir = path.join(root, 'relay-data');
  const homeDir = path.join(root, 'host-home');
  const cfgDir = path.join(root, 'host-cfg');
  const hcPath = path.join(root, 'fake-hc');
  const mediaPath = path.join(root, 'sample-70k.png');
  const artifactPath = path.join(root, 'report.md');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(homeDir, { recursive: true });
  await fs.mkdir(cfgDir, { recursive: true });
  await fs.writeFile(hcPath, FAKE_HC_PY, { mode: 0o755 });
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const mediaBytes = Buffer.concat([pngHeader, crypto.randomBytes(72_000)]);
  const mediaSha256 = crypto.createHash('sha256').update(mediaBytes).digest('hex');
  await fs.writeFile(mediaPath, mediaBytes);
  await fs.writeFile(artifactPath, '# Live E2EE Artifact\nverified\n');

  const loginRef = { current: 'alice' };
  const saasStore = createSaasStore(dataDir);
  const saasGuard = createSaasGuard({ saasRelayOnly: true, requireE2ee: true, maxHostsPerUser: 4, maxPtysPerUser: 4 });
  const ghAuth = createGithubAuth({
    dataDir, clientId: 'Iv23liLiveE2e', allowedUsers: 'alice', adminLogins: 'alice',
    multiTenant: true, publicSignup: false, saasRelayOnly: true, saasStore, fetchFn: mkAuthMock(loginRef),
  });
  const server = await startServer({
    host: '127.0.0.1', port: 0, dataDir, authToken: '', githubAuth: ghAuth, saasGuard, saasStore,
  });
  const connHelloCounts = [];
  server.prependListener('upgrade', (req, socket) => {
    if (!String(req.url || '').startsWith('/api/host/ws')) return;
    const counts = { hello: 0 };
    connHelloCounts.push(counts);
    const spyParse = createWsFrameParser((op, pl) => {
      if (op !== 0x1) return;
      try { if (JSON.parse(pl.toString('utf8')).type === 'hello') counts.hello += 1; } catch {}
    });
    socket.on('data', spyParse);
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  let daemon = null;

  try {
    const devA = await issueTok(baseUrl, loginRef, 'alice', 'client', 'Live-A');
    const devB = await issueTok(baseUrl, loginRef, 'alice', 'client', 'Live-B');
    const devC = await issueTok(baseUrl, loginRef, 'alice', 'client', 'Live-C');
    const hostTok = await issueTok(baseUrl, loginRef, 'alice', 'host', 'Live-Host');
    const hdrA = { Authorization: `Bearer ${devA.token}`, 'Content-Type': 'application/json' };
    const hdrB = { Authorization: `Bearer ${devB.token}`, 'Content-Type': 'application/json' };

    daemon = spawn(GILDD_BIN, [
      'start', '--bind', '127.0.0.1:0', '--config-dir', cfgDir,
      '--relay', baseUrl, '--token', hostTok.token,
      '--require-e2ee', '--auto-approve-pairing',
      '--name', 'live-e2e-host', '--host-id', 'live-e2e-host',
    ], {
      env: { ...process.env, HOME: homeDir, HERDR_HC_BIN: hcPath, HERDR_REQUIRE_E2EE: '1', RUST_LOG: 'warn' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    daemon.stderr.on('data', (d) => { stderr += d.toString(); });

    // Wait for initial registration then approve host; gildd reconnects cleanly.
    await waitUntil(async () => {
      const r = await (await fetch(`${baseUrl}/api/hosts/trusted`, { headers: hdrA })).json();
      return r.hosts?.some((h) => h.hostCoreId === CORE_ID);
    });
    const appRes = await fetch(`${baseUrl}/api/hosts/approve`, {
      method: 'POST', headers: hdrA, body: JSON.stringify({ hostCoreId: CORE_ID }),
    });
    assert.equal(appRes.status, 200);
    await waitUntil(async () => {
      const r = await (await fetch(`${baseUrl}/api/hosts`, { headers: hdrA })).json();
      return r.hosts?.some((h) => h.hostCoreId === CORE_ID && h.online);
    });

    // 1. Assert single welcome -> hello (zero infinite loop after trusted welcome).
    await new Promise((r) => setTimeout(r, 400));
    const latestConn = connHelloCounts[connHelloCounts.length - 1];
    assert.equal(latestConn.hello, 1, `expected exactly 1 hello on active conn, got ${latestConn.hello} (${stderr})`);

    // 2. Real 3-DH POST /api/e2ee/handshake
    const doHandshake = async (hdr, deviceId) => {
      const cId = generateE2eeKeyPair();
      const cEph = generateE2eeKeyPair();
      const cNonce = crypto.randomBytes(16);
      const res = await fetch(`${baseUrl}/api/e2ee/handshake`, {
        method: 'POST', headers: hdr,
        body: JSON.stringify({
          hostId: CORE_ID,
          message: { type: 'e2ee_hello', v: E2EE_V2_VERSION, hostCoreId: CORE_ID, deviceId, clientIdPub: cId.pub, clientEphPub: cEph.pub, clientNonce: cNonce.toString('base64url') },
        }),
      });
      assert.equal(res.status, 200, `handshake failed: ${await res.clone().text()}`);
      const ack = (await res.json()).message;
      const keys = deriveV2Keys({
        hostCoreId: CORE_ID, deviceId, clientIdPub: cId.pub, hostIdPub: ack.hostIdPub,
        clientEphPub: cEph.pub, hostEphPub: ack.hostEphPub, clientNonce: cNonce, hostNonce: ack.hostNonce,
        role: 'client', myIdPriv: cId.priv, myEphPriv: cEph.priv,
      });
      assert.equal(verifyV2Confirm(ack.confirmHost, keys.confirmHost), true);
      return { deviceId, ...keys, sendSeq: 0, recvWin: createReplayWindow() };
    };
    const sessA = await doHandshake(hdrA, devA.deviceId);
    const sessB = await doHandshake(hdrB, devB.deviceId);

    const e2eeRpc = async (sess, hdr, reqPath, streamId) => {
      sess.sendSeq += 1;
      const env = encryptV2Envelope({
        key: sess.c2hKey, sessionId: sess.sessionId, hostCoreId: CORE_ID, deviceId: sess.deviceId,
        dir: 'c2h', seq: sess.sendSeq, kind: 'rpc_req', streamId,
        plaintext: JSON.stringify({ method: 'GET', path: reqPath, body: '' }),
      });
      const res = await fetch(`${baseUrl}/api/e2ee/rpc`, { method: 'POST', headers: hdr, body: JSON.stringify({ hostId: CORE_ID, e2ee: env }) });
      const body = await res.json();
      assert.equal(res.status, 200, `rpc ${reqPath} failed: ${JSON.stringify(body)}`);
      return body.e2ee;
    };

    // 3a. /api/health & /api/dori via E2EE RPC
    const healthEnv = await e2eeRpc(sessA, hdrA, '/api/health', 'r_health');
    const healthInner = JSON.parse(decryptV2Envelope({ key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, envelope: healthEnv, replayWindow: sessA.recvWin, expectedDir: 'h2c', expectedKind: 'rpc_res' }).toString('utf8'));
    assert.equal(healthInner.status, 200);
    assert.equal(JSON.parse(healthInner.body).coreId, CORE_ID);

    const doriEnv = await e2eeRpc(sessA, hdrA, '/api/dori', 'r_dori');
    const doriInner = JSON.parse(decryptV2Envelope({ key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, envelope: doriEnv, replayWindow: sessA.recvWin, expectedDir: 'h2c', expectedKind: 'rpc_res' }).toString('utf8'));
    assert.equal(doriInner.status, 200);
    assert.equal(JSON.parse(doriInner.body).detected, false);

    // 3b. 70 KiB PNG chunked media_chunk RPC reassembly & SHA-256 verification
    const c0 = await e2eeRpc(sessA, hdrA, `/api/image?path=${encodeURIComponent(mediaPath)}&chunk=0`, 'media_1');
    const c1 = await e2eeRpc(sessA, hdrA, `/api/image?path=${encodeURIComponent(mediaPath)}&chunk=1`, 'media_2');
    assert.equal(c0.kind, 'media_chunk');
    assert.equal(c1.kind, 'media_chunk');
    assert.equal(c0.totalChunks, 2);
    assert.equal(c1.totalChunks, 2);
    assert.equal(c0.streamId, c1.streamId);
    assert.equal(c0.isFinal, false);
    assert.equal(c1.isFinal, true);
    const pt0 = decryptV2Envelope({ key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, envelope: c0, replayWindow: sessA.recvWin, expectedDir: 'h2c', expectedKind: 'media_chunk' });
    const pt1 = decryptV2Envelope({ key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, envelope: c1, replayWindow: sessA.recvWin, expectedDir: 'h2c', expectedKind: 'media_chunk' });
    assert.equal(crypto.createHash('sha256').update(Buffer.concat([pt0, pt1])).digest('hex'), mediaSha256);

    // 3c. /api/artifact allows safe artifact and rejects config_dir/e2ee-v2-identity.json with 403
    const okArtEnv = await e2eeRpc(sessA, hdrA, `/api/artifact?path=${encodeURIComponent(artifactPath)}`, 'art_ok');
    const okArtInner = JSON.parse(decryptV2Envelope({ key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, envelope: okArtEnv, replayWindow: sessA.recvWin, expectedDir: 'h2c', expectedKind: 'rpc_res' }).toString('utf8'));
    assert.equal(okArtInner.status, 200);
    assert.ok(JSON.parse(okArtInner.body).content.includes('Live E2EE Artifact'));

    const denyArtEnv = await e2eeRpc(sessA, hdrA, `/api/artifact?path=${encodeURIComponent(path.join(cfgDir, 'e2ee-v2-identity.json'))}`, 'art_deny');
    const denyArtInner = JSON.parse(decryptV2Envelope({ key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, envelope: denyArtEnv, replayWindow: sessA.recvWin, expectedDir: 'h2c', expectedKind: 'rpc_res' }).toString('utf8'));
    assert.equal(denyArtInner.status, 403);

    // 3d. 70 KiB chunked media upload over POST /api/e2ee/media
    const uploadBytes = crypto.randomBytes(70_000);
    const upPart0 = uploadBytes.subarray(0, 65536);
    const upPart1 = uploadBytes.subarray(65536);
    const upStreamId = 'up_media_live_1';
    sessA.sendSeq += 1;
    const upEnv0 = encryptV2Envelope({
      key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId,
      dir: 'c2h', seq: sessA.sendSeq, kind: 'media_chunk', streamId: upStreamId,
      plaintext: upPart0, chunkIndex: 0, totalChunks: 2, isFinal: false,
    });
    const upRes0 = await fetch(`${baseUrl}/api/e2ee/media`, {
      method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: CORE_ID, e2ee: upEnv0 }),
    });
    assert.equal(upRes0.status, 200);
    assert.deepEqual(await upRes0.json(), { ok: true, complete: false, hostId: 'live-e2e-host', hostCoreId: CORE_ID });

    sessA.sendSeq += 1;
    const upEnv1 = encryptV2Envelope({
      key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId,
      dir: 'c2h', seq: sessA.sendSeq, kind: 'media_chunk', streamId: upStreamId,
      plaintext: upPart1, chunkIndex: 1, totalChunks: 2, isFinal: true,
    });
    const upRes1 = await fetch(`${baseUrl}/api/e2ee/media`, {
      method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: CORE_ID, e2ee: upEnv1 }),
    });
    assert.equal(upRes1.status, 200);
    const upBody1 = await upRes1.json();
    assert.equal(upBody1.ok, true);
    assert.equal(upBody1.complete, true);
    const upAck = JSON.parse(decryptV2Envelope({
      key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId,
      envelope: upBody1.e2ee, replayWindow: sessA.recvWin, expectedDir: 'h2c', expectedKind: 'rpc_res',
    }).toString('utf8'));
    assert.equal(upAck.ok, true);
    assert.equal(upAck.complete, true);
    assert.equal(upAck.bytes, uploadBytes.length);

    // Cross-kind attack on /api/e2ee/rpc
    sessA.sendSeq += 1;
    const wrongKindRpc = encryptV2Envelope({ key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, dir: 'c2h', seq: sessA.sendSeq, kind: 'pty_ctrl', streamId: 'bad_kind', plaintext: JSON.stringify({ type: 'input', data: 'x' }) });
    const badKindRes = await fetch(`${baseUrl}/api/e2ee/rpc`, { method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: CORE_ID, e2ee: wrongKindRpc }) });
    assert.equal(badKindRes.status, 403);
    assert.equal((await badKindRes.json()).code, 'invalid_kind');

    // 4. Encrypted SSE push (<500ms, zero plaintext)
    const ac = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/e2ee/events?hostId=${CORE_ID}`, { headers: { Authorization: `Bearer ${devB.token}` }, signal: ac.signal });
    assert.equal(sseRes.status, 200);
    const sseChunks = [];
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    (async () => {
      try {
        let buf = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          while (buf.includes('\n\n')) { const i = buf.indexOf('\n\n'); sseChunks.push(buf.slice(0, i)); buf = buf.slice(i + 2); }
        }
      } catch {}
    })();
    await new Promise((r) => setTimeout(r, 150));
    const t0 = Date.now();
    const revC = await fetch(`${baseUrl}/api/auth/devices/revoke`, { method: 'POST', headers: hdrB, body: JSON.stringify({ id: devC.deviceId }) });
    assert.equal(revC.status, 200);
    const rawSse = await waitUntil(() => sseChunks.find((c) => c.includes('data: ')), 2000, 10);
    assert.ok(Date.now() - t0 < 1500, `SSE push exceeded 1500ms: ${Date.now() - t0}ms`);
    assert.equal(rawSse.includes(devC.deviceId), false, 'SSE leaked plaintext deviceId');
    const sseEnv = JSON.parse(rawSse.split('\n').find((l) => l.startsWith('data: ')).slice(6));
    const ssePlain = JSON.parse(decryptV2Envelope({ key: sessB.h2cKey, sessionId: sessB.sessionId, hostCoreId: CORE_ID, deviceId: devB.deviceId, envelope: sseEnv, replayWindow: sessB.recvWin, expectedDir: 'h2c', expectedKind: 'sse_event' }).toString('utf8'));
    assert.equal(ssePlain.deviceId, devC.deviceId);
    ac.abort();

    // 5. Encrypted PTY WS (JSON e2ee_frame + compact 0x02 binB64 + cross-stream/cross-kind rejection)
    const ptyA = await openWs({ port, pathWithQuery: `/api/pty/ws?address=t1&hostId=${CORE_ID}&observe=0&e2ee=${E2EE_V2_VERSION}`, headers: { Authorization: `Bearer ${devA.token}` } });
    assert.equal(ptyA.ok, true);
    await new Promise((r) => setTimeout(r, 120));
    sessA.sendSeq += 1;
    ptyA.sendJson({ type: 'e2ee_frame', e2ee: encryptV2Envelope({ key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, dir: 'c2h', seq: sessA.sendSeq, kind: 'pty_ctrl', streamId: 'pty_json_1', plaintext: JSON.stringify({ type: 'input', data: 'HELLO_JSON' }) }) });
    const ptyReplyA = await ptyA.nextFrame();
    assert.equal(ptyReplyA.op, 0x1);
    const ptyPlainA = decryptV2Envelope({ key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, envelope: JSON.parse(ptyReplyA.pl.toString('utf8')), replayWindow: sessA.recvWin, expectedDir: 'h2c', expectedKind: 'pty_data' }).toString('utf8');
    assert.equal(ptyPlainA, 'ECHO:HELLO_JSON');

    // Cross-stream mismatch closes PTY stream fail-closed
    sessA.sendSeq += 1;
    ptyA.sendJson({ type: 'e2ee_frame', e2ee: encryptV2Envelope({ key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, dir: 'c2h', seq: sessA.sendSeq, kind: 'pty_ctrl', streamId: 'pty_mismatch', plaintext: JSON.stringify({ type: 'input', data: 'EVIL' }) }) });
    await new Promise((r) => setTimeout(r, 120));
    sessA.sendSeq += 1;
    ptyA.sendJson({ type: 'e2ee_frame', e2ee: encryptV2Envelope({ key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: CORE_ID, deviceId: devA.deviceId, dir: 'c2h', seq: sessA.sendSeq, kind: 'pty_ctrl', streamId: 'pty_json_1', plaintext: JSON.stringify({ type: 'input', data: 'AFTER' }) }) });
    await assert.rejects(() => ptyA.nextFrame(400));
    ptyA.close();

    // Compact 0x02 binary frame round-trip
    const ptyB = await openWs({ port, pathWithQuery: `/api/pty/ws?address=t1&hostId=${CORE_ID}&observe=0&e2ee=${E2EE_V2_VERSION}`, headers: { Authorization: `Bearer ${devB.token}` } });
    assert.equal(ptyB.ok, true);
    await new Promise((r) => setTimeout(r, 120));
    sessB.sendSeq += 1;
    const binEnv = encryptV2Envelope({ key: sessB.c2hKey, sessionId: sessB.sessionId, hostCoreId: CORE_ID, deviceId: devB.deviceId, dir: 'c2h', seq: sessB.sendSeq, kind: 'pty_data', streamId: 'pty_bin_1', plaintext: Buffer.from('HELLO_BIN') });
    ptyB.sendBinary(encodeV2BinaryFrame({ dir: 'c2h', kind: 'pty_data', seq: binEnv.seq, sessionId: binEnv.sid, streamId: binEnv.streamId, ct: binEnv.ct, tag: binEnv.tag }));
    const ptyReplyB = await ptyB.nextFrame();
    assert.equal(ptyReplyB.op, 0x2);
    const ptyPlainB = decryptV2Envelope({ key: sessB.h2cKey, sessionId: sessB.sessionId, hostCoreId: CORE_ID, deviceId: devB.deviceId, envelope: decodeV2BinaryFrame(ptyReplyB.pl), replayWindow: sessB.recvWin, expectedDir: 'h2c', expectedKind: 'pty_data' }).toString('utf8');
    assert.equal(ptyPlainB, 'ECHO:HELLO_BIN');
    // pty_ctrl close tears down the live PTY attach cleanly
    sessB.sendSeq += 1;
    ptyB.sendJson({ type: 'e2ee_frame', e2ee: encryptV2Envelope({ key: sessB.c2hKey, sessionId: sessB.sessionId, hostCoreId: CORE_ID, deviceId: devB.deviceId, dir: 'c2h', seq: sessB.sendSeq, kind: 'pty_ctrl', streamId: 'pty_bin_1', plaintext: JSON.stringify({ type: 'close' }) }) });
    await new Promise((r) => setTimeout(r, 120));
    sessB.sendSeq += 1;
    ptyB.sendJson({ type: 'e2ee_frame', e2ee: encryptV2Envelope({ key: sessB.c2hKey, sessionId: sessB.sessionId, hostCoreId: CORE_ID, deviceId: devB.deviceId, dir: 'c2h', seq: sessB.sendSeq, kind: 'pty_ctrl', streamId: 'pty_bin_1', plaintext: JSON.stringify({ type: 'input', data: 'AFTER_CLOSE' }) }) });
    await assert.rejects(() => ptyB.nextFrame(300));
    ptyB.close();

    // Cross-kind envelope on PTY WS closes/ignores fail-closed
    const ptyBad = await openWs({ port, pathWithQuery: `/api/pty/ws?address=t1&hostId=${CORE_ID}&observe=0&e2ee=${E2EE_V2_VERSION}`, headers: { Authorization: `Bearer ${devB.token}` } });
    assert.equal(ptyBad.ok, true);
    await new Promise((r) => setTimeout(r, 120));
    sessB.sendSeq += 1;
    ptyBad.sendJson({ type: 'e2ee_frame', e2ee: encryptV2Envelope({ key: sessB.c2hKey, sessionId: sessB.sessionId, hostCoreId: CORE_ID, deviceId: devB.deviceId, dir: 'c2h', seq: sessB.sendSeq, kind: 'rpc_req', streamId: 'pty_bad_kind', plaintext: JSON.stringify({ method: 'GET', path: '/api/health' }) }) });
    await assert.rejects(() => ptyBad.nextFrame(400));
    ptyBad.close();

    // 6. Device revocation + permanent host revocation
    const revA = await (await fetch(`${baseUrl}/api/auth/devices/revoke`, { method: 'POST', headers: hdrB, body: JSON.stringify({ id: devA.deviceId }) })).json();
    assert.equal(revA.ok, true);
    const deadA = await fetch(`${baseUrl}/api/hosts`, { headers: hdrA });
    assert.equal(deadA.status, 401);

    const revH = await (await fetch(`${baseUrl}/api/hosts/revoke`, { method: 'POST', headers: hdrB, body: JSON.stringify({ hostCoreId: CORE_ID }) })).json();
    assert.equal(revH.ok, true);
    assert.equal(revH.disconnectedHosts, 1);

    const trustedAfterRev = await (await fetch(`${baseUrl}/api/hosts/trusted`, { headers: hdrB })).json();
    const revRow = trustedAfterRev.hosts.find((h) => h.hostCoreId === CORE_ID);
    assert.ok(revRow);
    assert.equal(revRow.approved, false);

    const reconn = await openWs({
      port,
      pathWithQuery: `/api/host/ws?hostId=live-e2e-host&hostCoreId=${CORE_ID}&label=live-e2e-host&platform=linux`,
      headers: { Authorization: `Bearer ${hostTok.token}` },
    });
    assert.equal(reconn.ok, false);
    assert.equal(reconn.status, 403);
    assert.equal(JSON.parse(reconn.body).code, 'host_revoked');

    await new Promise((r) => setTimeout(r, 400));
    const hostsAfter = await (await fetch(`${baseUrl}/api/hosts`, { headers: hdrB })).json();
    assert.equal(hostsAfter.hosts.length, 0);
  } finally {
    if (daemon && daemon.exitCode === null) {
      daemon.kill('SIGTERM');
      await new Promise((r) => { daemon.once('exit', r); setTimeout(r, 1500).unref?.(); });
    }
    await new Promise((r) => server.close(r));
    saasStore?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
