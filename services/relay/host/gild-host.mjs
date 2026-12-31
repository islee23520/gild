#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { createCanvasEventBus } from '../server/canvas-store.mjs';
import { createHcBridge, defaultExec } from '../server/hc-bridge.mjs';
import {
  computeSafetyCode,
  createReplayWindow,
  createSessionIdStore,
  decryptEnvelope,
  decryptV2Envelope,
  deriveV2Keys,
  E2EE_V2_VERSION,
  encryptEnvelope,
  encryptV2Envelope,
  generateE2eeKeyPair,
  isE2eeEnvelope,
  isE2eeV2Envelope,
  isE2eeV2Handshake,
} from '../server/e2ee.mjs';
import { queryTerminalSize, spawnLocalPty } from '../server/pty-ws.mjs';
import { createRouter } from '../server/routes.mjs';
import { createWsFrameParser, encodeWsFrame } from '../server/ws-codec.mjs';

const DEFAULT_CFG_DIR = path.join(os.homedir(), '.config', 'gild-host');
const cfgFile = (dir = DEFAULT_CFG_DIR) => path.join(dir, 'config.json');
const e2eeKeyFile = (dir = DEFAULT_CFG_DIR) => path.join(dir, 'e2ee-key.json');

const loadOrCreateE2eeKey = async (dir = DEFAULT_CFG_DIR) => {
  try {
    const parsed = JSON.parse(await fs.readFile(e2eeKeyFile(dir), 'utf8'));
    if (parsed?.pub && parsed?.priv) return parsed;
  } catch {}
  const pair = generateE2eeKeyPair();
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(e2eeKeyFile(dir), `${JSON.stringify(pair, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  return pair;
};

const readCfg = async (dir) => {
  try { return JSON.parse(await fs.readFile(cfgFile(dir), 'utf8')); } catch { return null; }
};

const writeCfg = async (dir, obj) => {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(cfgFile(dir), `${JSON.stringify(obj, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
};

const buildWsUpgrade = (hubUrl, { hostId, hostCoreId = '', hostLabel, token }) => {
  const u = new URL(hubUrl.replace(/\/+$/, ''));
  const isTls = u.protocol === 'https:' || u.protocol === 'wss:';
  const port = Number(u.port) || (isTls ? 443 : 80);
  const basePath = u.pathname.replace(/\/+$/, '');
  const qp = new URLSearchParams({ hostId, label: hostLabel, platform: process.platform });
  if (hostCoreId) qp.set('hostCoreId', hostCoreId);
  const reqPath = `${basePath}/api/host/ws?${qp.toString()}`;
  const wsKey = crypto.randomBytes(16).toString('base64');
  const rawReq = [
    `GET ${reqPath} HTTP/1.1`,
    `Host: ${u.host}`,
    `Authorization: Bearer ${token}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${wsKey}`,
    'Sec-WebSocket-Version: 13',
    '', '',
  ].join('\r\n');
  return { host: u.hostname, port, isTls, rawReq };
};

export const startHostAgent = async ({
  hubUrl,
  token,
  hostId = `host_${crypto.randomBytes(6).toString('hex')}`,
  hostCoreId = '',
  hostLabel = os.hostname().replace(/\.local$/i, ''),
  bridge = createHcBridge(),
  configDir = DEFAULT_CFG_DIR,
  dataDir = path.join(DEFAULT_CFG_DIR, 'data'),
  pairingCode = process.env.GILD_PAIRING_CODE || '',
  e2eeKeyPair = null,
  execFn = defaultExec,
  spawnPty = spawnLocalPty,
  onConnected = null,
  autoReconnect = true,
  canvasStore = null,
  canvasEvents = null,
  canvasAllowedRoots = null,
} = {}) => {
  const e2eeKeys = e2eeKeyPair || await loadOrCreateE2eeKey(configDir);
  const effectiveHostCoreId = String(hostCoreId || hostId).trim();
  const hostCanvasEvents = canvasEvents || canvasStore?.events || createCanvasEventBus();
  const localRouter = createRouter({
    bridge,
    dataDir,
    authToken: '',
    canvasStore,
    canvasEvents: hostCanvasEvents,
    canvasAllowedRoots,
  });
  const localServer = http.createServer(localRouter);
  await new Promise((r) => localServer.listen(0, '127.0.0.1', r));
  const localPort = localServer.address().port;

  let stopped = false;
  let activeSock = null;
  let reconnectTimer = null;
  let sseSeq = 0;
  const activePtys = new Map();
  const activeSseStreams = new Map();
  const v2Sessions = new Map();
  const v2SessionsByDevice = new Map();
  const seenV2SessionIds = createSessionIdStore(256);

  const unsubCanvasEvents = hostCanvasEvents.subscribe((evt) => {
    const evType = String(evt?.type || '');
    if (!evType.startsWith('canvas.') || activeSseStreams.size === 0) return;
    sseSeq += 1;
    const eventId = `${effectiveHostCoreId}:${sseSeq}`;
    const serialized = JSON.stringify(evt);
    for (const [sid, stream] of activeSseStreams.entries()) {
      if (stream.e2ee) {
        const sessionId = v2SessionsByDevice.get(stream.deviceId);
        const sess = sessionId ? v2Sessions.get(sessionId) : null;
        if (!sess) continue;
        sess.sendSeq += 1;
        const env = encryptV2Envelope({
          key: sess.h2cKey,
          sessionId: sess.sessionId,
          hostCoreId: sess.hostCoreId,
          deviceId: sess.deviceId,
          dir: 'h2c',
          seq: sess.sendSeq,
          kind: 'sse_event',
          streamId: 'sse',
          plaintext: serialized,
        });
        stream.sendJson({ type: 'sse_event', sid, id: eventId, e2ee: env });
      } else {
        stream.sendJson({ type: 'sse_event', sid, id: eventId, event: evType, data: evt });
      }
    }
  });

  const killAllPtys = () => {
    for (const [, ch] of activePtys) {
      try { ch.stdin?.end(); } catch {}
      try { ch.kill('SIGTERM'); } catch {}
    }
    activePtys.clear();
  };

  const handleV2Handshake = (msg) => {
    try {
      const hello = msg?.message;
      if (!isE2eeV2Handshake(hello) || hello.type !== 'e2ee_hello') {
        return { type: 'e2ee_handshake_res', id: msg.id, status: 403, ok: false, code: 'e2ee_required', error: 'e2ee_hello required' };
      }
      const effCoreId = String(hello.hostCoreId || effectiveHostCoreId).trim();
      const deviceId = String(hello.deviceId || '').trim();
      if (!deviceId) {
        return { type: 'e2ee_handshake_res', id: msg.id, status: 400, ok: false, code: 'invalid_device_id', error: 'deviceId required' };
      }
      const hostEph = generateE2eeKeyPair();
      const hostNonce = crypto.randomBytes(16);
      const keys = deriveV2Keys({
        hostCoreId: effCoreId,
        deviceId,
        clientIdPub: hello.clientIdPub,
        hostIdPub: e2eeKeys.pub,
        clientEphPub: hello.clientEphPub,
        hostEphPub: hostEph.pub,
        clientNonce: hello.clientNonce,
        hostNonce,
        role: 'host',
        myIdPriv: e2eeKeys.priv,
        myEphPriv: hostEph.priv,
      });
      seenV2SessionIds.claim(keys.sessionId);
      v2Sessions.set(keys.sessionId, {
        sessionId: keys.sessionId,
        deviceId,
        hostCoreId: effCoreId,
        c2hKey: keys.c2hKey,
        h2cKey: keys.h2cKey,
        recvWin: createReplayWindow(),
        sendSeq: 0,
      });
      v2SessionsByDevice.set(deviceId, keys.sessionId);
      return {
        type: 'e2ee_handshake_res',
        id: msg.id,
        status: 200,
        message: {
          type: 'e2ee_hello_ack',
          v: E2EE_V2_VERSION,
          hostCoreId: effCoreId,
          deviceId,
          hostIdPub: e2eeKeys.pub,
          hostEphPub: hostEph.pub,
          hostNonce: hostNonce.toString('base64url'),
          sessionId: keys.sessionId,
          confirmHost: keys.confirmHost,
        },
      };
    } catch (err) {
      return {
        type: 'e2ee_handshake_res',
        id: msg.id,
        status: 400,
        ok: false,
        code: err?.code || 'handshake_failed',
        error: String(err?.message || err),
      };
    }
  };

  const dispatchLocalRpc = async (msg) => {
    let reqMethod = msg.method || 'GET';
    let reqPath = msg.path;
    let reqBody = msg.body || undefined;
    let e2eePeerPub = '';
    let v2Sess = null;
    let v2StreamId = '';

    if (isE2eeV2Envelope(msg.e2ee)) {
      v2Sess = v2Sessions.get(msg.e2ee.sid) || null;
      if (!v2Sess) {
        return { type: 'rpc_res', id: msg.id, status: 403, code: 'unknown_session' };
      }
      let ptBuf;
      try {
        ptBuf = decryptV2Envelope({
          key: v2Sess.c2hKey,
          sessionId: v2Sess.sessionId,
          hostCoreId: v2Sess.hostCoreId,
          deviceId: v2Sess.deviceId,
          envelope: msg.e2ee,
          replayWindow: v2Sess.recvWin,
          expectedDir: 'c2h',
          expectedKind: 'rpc_req',
        });
      } catch (err) {
        return { type: 'rpc_res', id: msg.id, status: 403, code: err?.code || 'auth_failed' };
      }
      const inner = JSON.parse(ptBuf.toString('utf8'));
      reqMethod = String(inner.method || 'GET').toUpperCase();
      reqPath = String(inner.path || '/api/state');
      if (inner.body !== undefined && inner.body !== null) {
        reqBody = typeof inner.body === 'string' ? inner.body : JSON.stringify(inner.body);
      } else {
        reqBody = undefined;
      }
      v2StreamId = msg.e2ee.streamId;
    } else if (isE2eeEnvelope(msg.e2ee)) {
      const inner = JSON.parse(decryptEnvelope({ myPriv: e2eeKeys.priv, hostId, envelope: msg.e2ee, aad: 'rpc_req' }));
      reqMethod = inner.method || 'GET';
      reqPath = inner.path || '/api/state';
      reqBody = inner.body || undefined;
      e2eePeerPub = msg.e2ee.pub;
    }

    const canHaveBody = reqMethod !== 'GET' && reqMethod !== 'HEAD';
    const res = await fetch(`http://127.0.0.1:${localPort}${reqPath}`, {
      method: reqMethod,
      headers: canHaveBody && reqBody !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: canHaveBody ? reqBody : undefined,
    });
    const ct = res.headers.get('content-type') || 'application/json; charset=utf-8';
    const isBinary = ct.startsWith('image/') || ct.includes('octet-stream');
    const plainRes = isBinary
      ? { status: res.status, contentType: ct, bodyBase64: Buffer.from(await res.arrayBuffer()).toString('base64') }
      : { status: res.status, contentType: ct, body: await res.text() };
    if (v2Sess) {
      v2Sess.sendSeq += 1;
      const env = encryptV2Envelope({
        key: v2Sess.h2cKey,
        sessionId: v2Sess.sessionId,
        hostCoreId: v2Sess.hostCoreId,
        deviceId: v2Sess.deviceId,
        dir: 'h2c',
        seq: v2Sess.sendSeq,
        kind: 'rpc_res',
        streamId: v2StreamId,
        plaintext: JSON.stringify(plainRes),
      });
      return { type: 'rpc_res', id: msg.id, status: 200, contentType: 'application/json; charset=utf-8', e2ee: env };
    }
    if (e2eePeerPub) {
      const env = encryptEnvelope({
        myPriv: e2eeKeys.priv,
        myPub: e2eeKeys.pub,
        peerPub: e2eePeerPub,
        hostId,
        plaintext: JSON.stringify(plainRes),
        aad: 'rpc_res',
      });
      return { type: 'rpc_res', id: msg.id, status: 200, contentType: 'application/json; charset=utf-8', e2ee: env };
    }
    return { type: 'rpc_res', id: msg.id, ...plainRes };
  };

  const connectOnce = () => {
    if (stopped) return;
    const { host, port, isTls, rawReq } = buildWsUpgrade(hubUrl, { hostId, hostCoreId: effectiveHostCoreId, hostLabel, token });
    const sock = isTls
      ? tls.connect({ host, port, servername: host }, () => { sock.setNoDelay?.(true); sock.write(rawReq); })
      : net.connect({ host, port }, () => { sock.setNoDelay?.(true); sock.write(rawReq); });
    activeSock = sock;
    let helloSent = false;

    const sendJson = (obj) => {
      if (!sock.destroyed && sock.writable) sock.write(encodeWsFrame(JSON.stringify(obj), 0x1, true));
    };

    const handleFrame = createWsFrameParser((opcode, payload) => {
      if (opcode === 0x8) { sock.end(); return; }
      if (opcode === 0x9) { if (!sock.destroyed) sock.write(encodeWsFrame(payload, 0xa, true)); return; }
      if (opcode !== 0x1) return;
      let msg;
      try { msg = JSON.parse(payload.toString('utf8')); } catch { return; }
      if (msg.type === 'welcome') {
        if (!helloSent) {
          helloSent = true;
          (async () => {
            const verRes = await execFn('hc', ['--version'], { timeout: 4000 }).catch(() => ({ code: 1, stdout: '' }));
            const hcVerified = verRes?.code === 0 && Boolean(String(verRes?.stdout || '').trim());
            const hcVersion = String(verRes?.stdout || '').trim().split(/\r?\n/)[0].slice(0, 64);
            const hostFingerprint = crypto.createHash('sha256').update(`${os.hostname()}|${process.platform}|${os.arch()}|${hostId}`).digest('hex').slice(0, 32);
            sendJson({
              type: 'hello',
              hostId,
              hostCoreId: effectiveHostCoreId,
              hostLabel,
              platform: process.platform,
              hcVerified,
              hcVersion,
              hostFingerprint,
              e2eePubKey: e2eeKeys.pub,
              e2eeVersion: E2EE_V2_VERSION,
              pairingCode,
            });
          })();
        }
        onConnected?.(msg);
      } else if (msg.type === 'e2ee_handshake' && msg.id) {
        sendJson(handleV2Handshake(msg));
      } else if (msg.type === 'sse_open' && msg.sid) {
        activeSseStreams.set(msg.sid, {
          sid: msg.sid,
          deviceId: String(msg.deviceId || '').trim(),
          e2ee: Boolean(msg.e2ee),
          sendJson,
        });
      } else if (msg.type === 'sse_close' && msg.sid) {
        activeSseStreams.delete(msg.sid);
      } else if (msg.type === 'device_revoked' && msg.deviceId) {
        const dev = String(msg.deviceId).trim();
        const sid = v2SessionsByDevice.get(dev);
        if (sid) v2Sessions.delete(sid);
        v2SessionsByDevice.delete(dev);
        for (const [k, st] of activeSseStreams.entries()) {
          if (st.deviceId === dev) activeSseStreams.delete(k);
        }
      } else if (msg.type === 'rpc_req' && msg.id) {
        dispatchLocalRpc(msg).then(sendJson).catch((err) => sendJson({ type: 'rpc_res', id: msg.id, status: 500, body: JSON.stringify({ error: String(err) }) }));
      } else if (msg.type === 'pty_open' && msg.sid && msg.address) {
        queryTerminalSize(msg.address, execFn).then((desk) => {
          const cols = msg.cols >= 40 && msg.cols <= 240 ? msg.cols : desk.cols;
          const rows = msg.rows >= 12 && msg.rows <= 100 ? msg.rows : desk.rows;
          sendJson({ type: 'pty_meta', sid: msg.sid, cols, rows, desktopCols: desk.cols, desktopRows: desk.rows });
          const child = spawnPty({ address: msg.address, cols, rows, observe: Boolean(msg.observe) });
          activePtys.set(msg.sid, child);
          child.stdout?.on('data', (c) => sendJson({ type: 'pty_data', sid: msg.sid, b64: c.toString('base64') }));
          child.stderr?.on('data', (c) => sendJson({ type: 'pty_data', sid: msg.sid, b64: c.toString('base64') }));
          child.on('exit', (code) => { activePtys.delete(msg.sid); sendJson({ type: 'pty_exit', sid: msg.sid, code: code ?? 0 }); });
        });
      } else if (msg.type === 'pty_input' && msg.sid && activePtys.has(msg.sid)) {
        const ch = activePtys.get(msg.sid);
        if (ch?.stdin?.writable) ch.stdin.write(`${JSON.stringify(msg.b64 ? { type: 'b64', data: msg.b64 } : { type: 'input', data: msg.data || '' })}\n`);
      } else if (msg.type === 'pty_resize' && msg.sid && activePtys.has(msg.sid)) {
        const ch = activePtys.get(msg.sid);
        if (ch?.stdin?.writable) ch.stdin.write(`${JSON.stringify({ type: 'resize', cols: msg.cols, rows: msg.rows })}\n`);
      } else if (msg.type === 'pty_close' && msg.sid && activePtys.has(msg.sid)) {
        const ch = activePtys.get(msg.sid);
        activePtys.delete(msg.sid);
        try { ch.stdin?.end(); } catch {}
        try { ch.kill('SIGTERM'); } catch {}
      }
    });

    let upgraded = false;
    let raw = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      if (upgraded) return handleFrame(chunk);
      raw = Buffer.concat([raw, chunk]);
      const idx = raw.indexOf('\r\n\r\n');
      if (idx < 0) return;
      const head = raw.subarray(0, idx).toString('utf8');
      if (!head.startsWith('HTTP/1.1 101')) { sock.destroy(); return; }
      upgraded = true;
      const rest = raw.subarray(idx + 4);
      if (rest.length) handleFrame(rest);
    });

    const onDisconnect = () => {
      killAllPtys();
      activeSseStreams.clear();
      if (!stopped && autoReconnect) {
        reconnectTimer = setTimeout(connectOnce, 2500);
        reconnectTimer.unref?.();
      }
    };
    sock.on('close', onDisconnect);
    sock.on('error', () => {});
  };

  connectOnce();
  return {
    e2eePubKey: e2eeKeys.pub,
    hostCoreId: effectiveHostCoreId,
    stop: async () => {
      stopped = true;
      unsubCanvasEvents();
      activeSseStreams.clear();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      killAllPtys();
      try { activeSock?.destroy(); } catch {}
      await new Promise((r) => localServer.close(r));
    },
  };
};

const runCli = async () => {
  const args = process.argv.slice(2);
  const cmd = args[0] || 'help';
  const argVal = (flag, fb = '') => { const i = args.indexOf(flag); return i >= 0 && args[i + 1] ? args[i + 1] : fb; };
  const dir = argVal('--config-dir', DEFAULT_CFG_DIR);

  if (cmd === 'login') {
    const hub = (argVal('--relay') || argVal('--hub') || process.env.GILD_RELAY_URL || '').replace(/\/+$/, '');
    const label = argVal('--name', os.hostname().replace(/\.local$/i, ''));
    if (!hub) { console.error('Usage: gild-host login --relay https://<relay-url> [--name <label>]'); process.exit(1); }
    const start = await (await fetch(`${hub}/api/auth/github/start`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceName: label, kind: 'host' }),
    })).json();
    if (!start.ok) { console.error('Login failed:', start.error); process.exit(1); }
    console.log(`\n1) 브라우저에서 열기: ${start.verificationUri}\n2) 코드 입력: ${start.userCode}\n승인 대기 중...`);
    let interval = (start.interval || 5) * 1000;
    while (true) {
      await new Promise((r) => setTimeout(r, interval));
      const poll = await (await fetch(`${hub}/api/auth/github/poll`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ flowId: start.flowId, verifier: start.verifier, deviceName: label }),
      })).json();
      if (poll.status === 'pending') { interval = (poll.interval || 5) * 1000; continue; }
      if (poll.status === 'authorized' && poll.token) {
        await writeCfg(dir, { hubUrl: hub, token: poll.token, login: poll.login, hostId: poll.deviceId, hostLabel: label });
        console.log(`연결 완료! 계정: @${poll.login}, 호스트: ${label}\n실행: gild-host start --relay ${hub}`);
        return;
      }
      console.error('인증 실패:', poll.error || poll.status);
      process.exit(1);
    }
  }

  if (cmd === 'update') {
    const cfg = await readCfg(dir);
    const hub = (argVal('--relay') || argVal('--hub') || cfg?.hubUrl || process.env.GILD_RELAY_URL || '').replace(/\/+$/, '');
    if (!hub) { console.error('Usage: gild-host update --relay https://<relay-url>'); process.exit(1); }
    const isWin = process.platform === 'win32';
    const r = isWin
      ? await defaultExec('powershell', ['-NoProfile', '-Command', `irm '${hub}/install.ps1' | iex -NoLogin`], { timeout: 120_000 })
      : await defaultExec('bash', ['-lc', `curl -fsSL '${hub}/install.sh' | bash -s -- --relay '${hub}' --no-login`], { timeout: 120_000 });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    if (r.code !== 0) process.exit(r.code || 1);
    return;
  }

  if (cmd === 'start') {
    const cfg = await readCfg(dir);
    const hubOverride = (argVal('--relay') || argVal('--hub') || '').replace(/\/+$/, '');
    const hubUrl = hubOverride || cfg?.hubUrl || '';
    if (!hubUrl || !cfg?.token) { console.error('먼저 로그인하세요: gild-host login --relay https://<relay-url>'); process.exit(1); }
    const keys = await loadOrCreateE2eeKey(dir);
    const pairCode = argVal('--pair', process.env.GILD_PAIRING_CODE || '');
    const autoUpdateMs = Number(process.env.GILD_AUTO_UPDATE_MS || 6 * 60 * 60 * 1000);
    let lastDesktopVer = '';
    const checkAutoUpdate = async () => {
      if (process.env.GILD_AUTO_UPDATE === '0') return;
      try {
        const h = await fetch(`${hubUrl}/api/health`).then((r) => r.json());
        const dv = String(h?.desktopVersion || '').trim();
        if (!dv) return;
        if (!lastDesktopVer) { lastDesktopVer = dv; return; }
        if (dv !== lastDesktopVer) {
          lastDesktopVer = dv;
          console.log(`[gild-host] newer desktop version detected (${dv}), auto-updating...`);
          const isWin = process.platform === 'win32';
          if (isWin) {
            await defaultExec('powershell', ['-NoProfile', '-Command', `irm '${hubUrl}/install.ps1' | iex`], { timeout: 120_000 }).catch(() => {});
          } else {
            await defaultExec('bash', ['-lc', `curl -fsSL '${hubUrl}/install.sh' | bash -s -- --relay '${hubUrl}' --no-login`], { timeout: 120_000 }).catch(() => {});
            await defaultExec('herdr-app', ['do', 'layout.switch', '--name', 'chat'], { timeout: 5000 }).catch(() => {});
          }
        }
      } catch {}
    };
    const updateTimer = autoUpdateMs > 0 ? setInterval(checkAutoUpdate, autoUpdateMs) : null;
    checkAutoUpdate().catch(() => {});
    const agent = await startHostAgent({
      hubUrl, token: cfg.token, hostId: cfg.hostId, hostLabel: argVal('--name', cfg.hostLabel),
      configDir: dir, pairingCode: pairCode, e2eeKeyPair: keys,
      onConnected: (m) => console.log(`[gild-host] connected as @${m.login} (${cfg.hostLabel}) · E2EE Safety Code: ${computeSafetyCode(keys.pub)} -> ${hubUrl}`),
    });
    const stop = () => { if (updateTimer) clearInterval(updateTimer); return agent.stop().then(() => process.exit(0)); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }

  if (cmd === 'status' || cmd === 'doctor') {
    const cfg = await readCfg(dir);
    const hub = (argVal('--relay') || argVal('--hub') || cfg?.hubUrl || process.env.GILD_RELAY_URL || '').replace(/\/+$/, '');
    const keys = await loadOrCreateE2eeKey(dir);
    const hcVer = await defaultExec('hc', ['--version'], { timeout: 3000 }).catch(() => ({ code: 1, stdout: '' }));
    let hubHealth = null;
    if (cmd === 'doctor' && hub) {
      hubHealth = await fetch(`${hub}/api/health`).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) }));
    }
    console.log(JSON.stringify({
      loggedIn: Boolean(cfg?.hubUrl && cfg?.token),
      hubUrl: hub || '',
      login: cfg?.login || '',
      hostId: cfg?.hostId || '',
      hostLabel: cfg?.hostLabel || '',
      e2eeSafetyCode: computeSafetyCode(keys.pub),
      hcInstalled: hcVer?.code === 0,
      hcVersion: String(hcVer?.stdout || '').trim().split(/\r?\n/)[0],
      ...(hubHealth ? { hubHealth } : {}),
    }, null, 2));
    return;
  }

  if (cmd === 'logout') {
    const cfg = await readCfg(dir);
    if (cfg?.hubUrl && cfg?.token) {
      await fetch(`${cfg.hubUrl}/api/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${cfg.token}` } }).catch(() => {});
    }
    await fs.rm(cfgFile(dir), { force: true });
    console.log('Logged out');
    return;
  }

  console.log('Usage: gild-host <login|start|status|logout> [--hub URL] [--name LABEL]');
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
