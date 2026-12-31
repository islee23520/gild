import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startHostAgent } from '../host/gild-host.mjs';
import {
  createReplayWindow,
  decryptV2Envelope,
  deriveV2Keys,
  E2EE_V2_VERSION,
  encryptV2Envelope,
  generateE2eeKeyPair,
  verifyV2Confirm,
} from '../server/e2ee.mjs';
import { createGithubAuth } from '../server/github-auth.mjs';
import { startServer } from '../server/index.mjs';
import { createSaasGuard } from '../server/saas-guard.mjs';
import { createSaasStore } from '../server/saas-store.mjs';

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
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceName, kind }),
  })).json();
  const poll = await (await fetch(`${baseUrl}/api/auth/github/poll`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ flowId: st.flowId, verifier: st.verifier, deviceName }),
  })).json();
  assert.equal(poll.status, 'authorized');
  return poll;
};

const makeBridge = () => ({
  listMachines: async () => [],
  listTerminals: async () => [],
  getDori: async () => null,
});

const openEncryptedSse = async (url, token) => {
  const ac = new AbortController();
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: ac.signal,
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const frames = [];
  const done = (async () => {
    try {
      while (true) {
        const { value, done: eof } = await reader.read();
        if (eof) break;
        buf += decoder.decode(value, { stream: true });
        while (buf.includes('\n\n')) {
          const i = buf.indexOf('\n\n');
          frames.push(buf.slice(0, i));
          buf = buf.slice(i + 2);
        }
      }
    } catch {}
  })();
  const waitDataFrame = async (timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const idx = frames.findIndex((f) => f.includes('data: '));
      if (idx >= 0) return frames.splice(idx, 1)[0];
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('Encrypted SSE event timeout');
  };
  return { waitDataFrame, close: () => ac.abort(), done };
};

test('E2EE v2 handshake -> /api/e2ee/rpc (/api/canvas/*) -> gild-host -> encrypted /api/e2ee/events SSE & fail-closed plaintext rejection', async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-canvas-e2ee-'));
  const relayDataDir = path.join(rootDir, 'relay-data');
  const hostCfgDir = path.join(rootDir, 'host-cfg');
  const hostDataDir = path.join(rootDir, 'host-data');
  const workDir = path.join(rootDir, 'workspace');
  await Promise.all([
    fs.mkdir(relayDataDir, { recursive: true }),
    fs.mkdir(hostCfgDir, { recursive: true }),
    fs.mkdir(hostDataDir, { recursive: true }),
    fs.mkdir(workDir, { recursive: true }),
  ]);

  const loginRef = { current: 'alice' };
  const saasStore = createSaasStore(relayDataDir);
  const saasGuard = createSaasGuard({ saasRelayOnly: true, requireE2ee: true });
  const ghAuth = createGithubAuth({
    dataDir: relayDataDir,
    clientId: 'Iv23liCanvasE2eeTest',
    allowedUsers: 'alice',
    adminLogins: 'alice',
    multiTenant: true,
    publicSignup: false,
    saasRelayOnly: true,
    saasStore,
    fetchFn: mkAuthMock(loginRef),
  });

  const server = await startServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: relayDataDir,
    authToken: '',
    githubAuth: ghAuth,
    saasGuard,
    saasStore,
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  let hostAgent = null;
  let sseClient = null;
  try {
    const devA = await issueTok(baseUrl, loginRef, 'alice', 'client', 'Alice-Mobile');
    const hostTok = await issueTok(baseUrl, loginRef, 'alice', 'host', 'Alice-Workstation');
    const hdrA = { Authorization: `Bearer ${devA.token}`, 'Content-Type': 'application/json' };

    const pairRes = await fetch(`${baseUrl}/api/hosts/pairing-code`, { method: 'POST', headers: hdrA, body: '{}' });
    assert.equal(pairRes.status, 200);
    const { code: pairingCode } = await pairRes.json();

    const hostCoreId = 'core_canvas_e2ee_001122334455';
    let resolveTrusted;
    const trustedReady = new Promise((r) => { resolveTrusted = r; });

    hostAgent = await startHostAgent({
      hubUrl: baseUrl,
      token: hostTok.token,
      hostId: hostTok.deviceId,
      hostCoreId,
      hostLabel: 'Alice-Workstation',
      bridge: makeBridge(),
      configDir: hostCfgDir,
      dataDir: hostDataDir,
      pairingCode,
      execFn: async () => ({ code: 0, stdout: 'hc 1.4.0\n', stderr: '' }),
      onConnected: (msg) => { if (msg?.trusted) resolveTrusted(); },
      autoReconnect: false,
      canvasAllowedRoots: [workDir],
    });
    await trustedReady;

    // 1. Plaintext /api/canvas/list, POST /api/canvas, and /api/studio/canvas MUST be rejected 403 e2ee_required
    for (const [method, p] of [
      ['GET', `/api/canvas/list?cwd=${encodeURIComponent(workDir)}`],
      ['POST', '/api/canvas'],
      ['GET', `/api/studio/canvas?id=demo&cwd=${encodeURIComponent(workDir)}`],
    ]) {
      const r = await fetch(`${baseUrl}${p}`, {
        method,
        headers: hdrA,
        ...(method === 'POST' ? { body: JSON.stringify({ id: 'plain-fail', cwd: workDir }) } : {}),
      });
      assert.equal(r.status, 403, `${method} ${p} expected 403 got ${r.status}`);
      assert.equal((await r.json()).code, 'e2ee_required');
    }

    // 2. Real E2EE v2 handshake (e2ee_hello -> e2ee_hello_ack via gild-host.mjs)
    const clientId = generateE2eeKeyPair();
    const clientEph = generateE2eeKeyPair();
    const clientNonce = crypto.randomBytes(16);
    const hsRes = await fetch(`${baseUrl}/api/e2ee/handshake`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        hostId: hostCoreId,
        message: {
          type: 'e2ee_hello',
          v: E2EE_V2_VERSION,
          hostCoreId,
          deviceId: devA.deviceId,
          clientIdPub: clientId.pub,
          clientEphPub: clientEph.pub,
          clientNonce: clientNonce.toString('base64url'),
        },
      }),
    });
    assert.equal(hsRes.status, 200);
    const hsJson = await hsRes.json();
    assert.equal(hsJson.ok, true);
    const ack = hsJson.message;
    assert.equal(ack.type, 'e2ee_hello_ack');
    assert.equal(ack.v, E2EE_V2_VERSION);
    assert.equal(ack.hostIdPub, hostAgent.e2eePubKey);

    const keys = deriveV2Keys({
      hostCoreId,
      deviceId: devA.deviceId,
      clientIdPub: clientId.pub,
      hostIdPub: ack.hostIdPub,
      clientEphPub: clientEph.pub,
      hostEphPub: ack.hostEphPub,
      clientNonce,
      hostNonce: ack.hostNonce,
      role: 'client',
      myIdPriv: clientId.priv,
      myEphPriv: clientEph.priv,
    });
    assert.equal(keys.sessionId, ack.sessionId);
    assert.equal(verifyV2Confirm(ack.confirmHost, keys.confirmHost), true);

    let sendSeq = 0;
    const recvWin = createReplayWindow();

    const sendV2Rpc = async (method, reqPath, bodyObj = null, streamId = 'rpc') => {
      sendSeq += 1;
      const env = encryptV2Envelope({
        key: keys.c2hKey,
        sessionId: keys.sessionId,
        hostCoreId,
        deviceId: devA.deviceId,
        dir: 'c2h',
        seq: sendSeq,
        kind: 'rpc_req',
        streamId,
        plaintext: JSON.stringify({
          method,
          path: reqPath,
          ...(bodyObj !== null ? { body: JSON.stringify(bodyObj) } : {}),
        }),
      });
      const httpRes = await fetch(`${baseUrl}/api/e2ee/rpc`, {
        method: 'POST',
        headers: hdrA,
        body: JSON.stringify({ hostId: hostCoreId, e2ee: env }),
      });
      const rawText = await httpRes.text();
      return { httpStatus: httpRes.status, rawText, json: JSON.parse(rawText), reqEnv: env };
    };

    const decryptRpcReply = (rpcOut) => {
      assert.equal(rpcOut.httpStatus, 200);
      assert.equal(rpcOut.json.ok, true);
      const pt = decryptV2Envelope({
        key: keys.h2cKey,
        sessionId: keys.sessionId,
        hostCoreId,
        deviceId: devA.deviceId,
        envelope: rpcOut.json.e2ee,
        replayWindow: recvWin,
        expectedDir: 'h2c',
        expectedKind: 'rpc_res',
      }).toString('utf8');
      const inner = JSON.parse(pt);
      return { ...inner, parsedBody: JSON.parse(inner.body) };
    };

    // 3. Open encrypted /api/e2ee/events SSE stream before mutating canvas
    sseClient = await openEncryptedSse(`${baseUrl}/api/e2ee/events?hostId=${encodeURIComponent(hostCoreId)}`, devA.token);
    await new Promise((r) => setTimeout(r, 40));

    // 4. Encrypted POST /api/canvas via /api/e2ee/rpc
    const createSentinel = 'SECRET_E2EE_CANVAS_TITLE_9911';
    const createRpc = await sendV2Rpc('POST', '/api/canvas', {
      id: 'e2ee-flow',
      title: createSentinel,
      template: 'branch-join',
      cwd: workDir,
    }, 'canvas_create');
    assert.equal(createRpc.rawText.includes(createSentinel), false, 'relay leaked canvas title in RPC response');
    const createInner = decryptRpcReply(createRpc);
    assert.equal(createInner.status, 201);
    assert.equal(createInner.parsedBody.ok, true);
    assert.equal(createInner.parsedBody.canvas.id, 'e2ee-flow');
    assert.equal(createInner.parsedBody.canvas.title, createSentinel);

    // 5. Encrypted POST /api/canvas/e2ee-flow/patch -> verify encrypted RPC response + live encrypted SSE canvas.delta
    const patchSentinel = 'SECRET_PATCHED_TITLE_4422';
    const patchRpc = await sendV2Rpc('POST', '/api/canvas/e2ee-flow/patch', {
      baseRev: 0,
      patch: [{ op: 'replace', path: '/title', value: patchSentinel }],
      source: 'ui',
      summary: 'e2ee rename',
      cwd: workDir,
    }, 'canvas_patch');
    assert.equal(patchRpc.rawText.includes(patchSentinel), false, 'relay leaked patched title in RPC response');
    const patchInner = decryptRpcReply(patchRpc);
    assert.equal(patchInner.status, 200);
    assert.equal(patchInner.parsedBody.ok, true);
    assert.equal(patchInner.parsedBody.canvas.rev, 1);
    assert.equal(patchInner.parsedBody.canvas.title, patchSentinel);

    // Receive and decrypt live SSE event on /api/e2ee/events
    const rawSseFrame = await sseClient.waitDataFrame();
    assert.equal(rawSseFrame.includes(patchSentinel), false, 'relay leaked patched title on SSE wire');
    assert.equal(rawSseFrame.includes('canvas.delta'), false, 'relay leaked canvas event name on encrypted SSE wire');
    const sseDataLine = rawSseFrame.split('\n').find((l) => l.startsWith('data: '));
    assert.ok(sseDataLine);
    const sseEnv = JSON.parse(sseDataLine.slice(6));
    const ssePlain = JSON.parse(decryptV2Envelope({
      key: keys.h2cKey,
      sessionId: keys.sessionId,
      hostCoreId,
      deviceId: devA.deviceId,
      envelope: sseEnv,
      replayWindow: recvWin,
      expectedDir: 'h2c',
      expectedKind: 'sse_event',
    }).toString('utf8'));
    assert.equal(ssePlain.type, 'canvas.delta');
    assert.equal(ssePlain.canvasId, 'e2ee-flow');
    assert.equal(ssePlain.rev, 1);
    assert.equal(ssePlain.patch[0].value, patchSentinel);

    // 6. Encrypted voice patch -> emits encrypted canvas.staged SSE event
    const voiceSentinel = 'SECRET_VOICE_STAGED_7788';
    const voiceRpc = await sendV2Rpc('POST', '/api/canvas/e2ee-flow/patch', {
      baseRev: 1,
      patch: [{ op: 'replace', path: '/title', value: voiceSentinel }],
      source: 'voice',
      sessionId: 'v-e2ee',
      cwd: workDir,
    }, 'canvas_voice_patch');
    const voiceInner = decryptRpcReply(voiceRpc);
    assert.equal(voiceInner.status, 200);
    assert.equal(voiceInner.parsedBody.stageOnly, true);

    const rawStagedFrame = await sseClient.waitDataFrame();
    assert.equal(rawStagedFrame.includes(voiceSentinel), false);
    const stagedEnv = JSON.parse(rawStagedFrame.split('\n').find((l) => l.startsWith('data: ')).slice(6));
    const stagedPlain = JSON.parse(decryptV2Envelope({
      key: keys.h2cKey,
      sessionId: keys.sessionId,
      hostCoreId,
      deviceId: devA.deviceId,
      envelope: stagedEnv,
      replayWindow: recvWin,
      expectedDir: 'h2c',
      expectedKind: 'sse_event',
    }).toString('utf8'));
    assert.equal(stagedPlain.type, 'canvas.staged');
    assert.equal(stagedPlain.canvasId, 'e2ee-flow');
    assert.equal(stagedPlain.staged.preview.title, voiceSentinel);

    // 7. Replay protection: re-sending an accepted RPC envelope is rejected 403 seq_replayed
    const replayRes = await fetch(`${baseUrl}/api/e2ee/rpc`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({ hostId: hostCoreId, e2ee: patchRpc.reqEnv }),
    });
    assert.equal(replayRes.status, 403);
    assert.equal((await replayRes.json()).code, 'seq_replayed');
  } finally {
    sseClient?.close();
    await hostAgent?.stop();
    await new Promise((r) => server.close(r));
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});
