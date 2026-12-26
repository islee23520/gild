import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { startHostAgent } from '../host/gonow-host.mjs';
import { createGithubAuth } from '../server/github-auth.mjs';
import { startServer } from '../server/index.mjs';
import { createRelayHub } from '../server/relay-hub.mjs';
import { createWsFrameParser, encodeWsFrame } from '../server/ws-codec.mjs';

const makeMockBridge = (label, addr, wsName) => ({
  listMachines: async () => [{ name: null, hostName: label, label: `${label} (local)`, status: 'ready' }],
  listTerminals: async () => [{ address: addr, machine: null, name: 'agy', where: `${wsName} / 1`, cwd: `/work/${wsName}`, parent: null, provider: 'agy', status: 'working', isAgent: true }],
  getDori: async () => null,
  collectDesktopSnapshots: async () => [],
});

const issueAccountToken = async (ghAuth, login, kind = 'client', deviceName = 'Device') => {
  const start = await ghAuth.startDeviceFlow({ deviceName, kind });
  assert.equal(start.ok, true);
  const poll = await ghAuth.pollDeviceFlow({ flowId: start.flowId, verifier: start.verifier, deviceName });
  assert.equal(poll.status, 'authorized');
  assert.equal(poll.login, login);
  return poll;
};

test('multi-tenant relay hub isolates accounts end-to-end across HTTP, device management, and live PTY WebSocket tunnels', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hcm-mt-'));
  let nextLogin = 'alice';
  const fetchFn = async (url) => {
    if (String(url).includes('/device/code')) return { ok: true, json: async () => ({ device_code: `dc_${nextLogin}`, user_code: 'AAAA-1111', interval: 5, expires_in: 600 }) };
    if (String(url).includes('/access_token')) return { ok: true, json: async () => ({ access_token: `ghu_${nextLogin}` }) };
    if (String(url).includes('api.github.com/user')) return { ok: true, json: async () => ({ login: nextLogin }) };
    throw new Error(`unexpected fetch ${url}`);
  };

  const ghAuth = createGithubAuth({ dataDir: tmp, clientId: 'Iv23liTestClientId01', multiTenant: true, allowedUsers: 'hubowner,alice,bob,charlie', localOwners: 'hubowner', fetchFn });
  const relayHub = createRelayHub();
  const hubBridge = makeMockBridge('hub-owner-box', 't0', 'owner-secret-repo');
  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: hubBridge, dataDir: tmp, authToken: '', githubAuth: ghAuth, relayHub, basePath: '/relay' });
  const { port } = server.address();
  const hubUrl = `http://127.0.0.1:${port}/relay`;

  let aliceHost = null;
  let bobHost = null;
  try {
    nextLogin = 'alice';
    const aliceClient = await issueAccountToken(ghAuth, 'alice', 'client', 'Alice Phone');
    const aliceHostCred = await issueAccountToken(ghAuth, 'alice', 'host', 'Alice Mac');
    nextLogin = 'bob';
    const bobClient = await issueAccountToken(ghAuth, 'bob', 'client', 'Bob Phone');
    const bobHostCred = await issueAccountToken(ghAuth, 'bob', 'host', 'Bob Linux');
    nextLogin = 'charlie';
    const charlieClient = await issueAccountToken(ghAuth, 'charlie', 'client', 'Charlie Phone');
    nextLogin = 'hubowner';
    const ownerClient = await issueAccountToken(ghAuth, 'hubowner', 'client', 'Owner Phone');

    const alicePtyInputs = [];
    let aliceReady;
    const aliceReadyP = new Promise((r) => { aliceReady = r; });
    aliceHost = await startHostAgent({
      hubUrl,
      token: aliceHostCred.token,
      hostId: aliceHostCred.deviceId,
      hostLabel: 'Alice Mac',
      bridge: makeMockBridge('alice-mac', 't10', 'alice-app'),
      dataDir: path.join(tmp, 'alice-data'),
      execFn: async () => ({ code: 0, stdout: JSON.stringify({ cols: 110, rows: 34 }), stderr: '' }),
      spawnPty: () => {
        const proc = new EventEmitter();
        proc.stdin = new PassThrough();
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        proc.kill = () => { proc.killed = true; };
        proc.stdin.on('data', (c) => alicePtyInputs.push(c.toString('utf8')));
        setTimeout(() => proc.stdout.write(Buffer.from('\x1b[36mALICE_PTY_OK\x1b[0m\r\n')), 15);
        return proc;
      },
      onConnected: aliceReady,
      autoReconnect: false,
    });

    let bobReady;
    const bobReadyP = new Promise((r) => { bobReady = r; });
    bobHost = await startHostAgent({
      hubUrl,
      token: bobHostCred.token,
      hostId: bobHostCred.deviceId,
      hostLabel: 'Bob Linux',
      bridge: makeMockBridge('bob-linux', 't20', 'bob-service'),
      dataDir: path.join(tmp, 'bob-data'),
      onConnected: bobReady,
      autoReconnect: false,
    });
    await Promise.all([aliceReadyP, bobReadyP]);

    // 1. Alice sees ONLY Alice's mesh (never Bob or Hub Owner)
    const aliceState = await (await fetch(`${hubUrl}/api/state`, { headers: { authorization: `Bearer ${aliceClient.token}` } })).json();
    assert.equal(aliceState.accountLogin, 'alice');
    assert.equal(aliceState.hostConnected, true);
    assert.deepEqual(aliceState.terminals.map((t) => t.workspace), ['alice-app']);

    // 2. Bob sees ONLY Bob's mesh
    const bobState = await (await fetch(`${hubUrl}/api/state`, { headers: { authorization: `Bearer ${bobClient.token}` } })).json();
    assert.equal(bobState.accountLogin, 'bob');
    assert.equal(bobState.hostConnected, true);
    assert.deepEqual(bobState.terminals.map((t) => t.workspace), ['bob-service']);

    // 3. Charlie (no host linked) NEVER leaks hub owner's local bridge!
    const charlieState = await (await fetch(`${hubUrl}/api/state`, { headers: { authorization: `Bearer ${charlieClient.token}` } })).json();
    assert.equal(charlieState.accountLogin, 'charlie');
    assert.equal(charlieState.hostConnected, false);
    assert.deepEqual(charlieState.terminals, []);
    const charlieChat = await fetch(`${hubUrl}/api/chat?address=t0`, { headers: { authorization: `Bearer ${charlieClient.token}` } });
    assert.equal(charlieChat.status, 503);

    // 4. Hub owner with no external host still seamlessly accesses local hub bridge
    const ownerState = await (await fetch(`${hubUrl}/api/state`, { headers: { authorization: `Bearer ${ownerClient.token}` } })).json();
    assert.equal(ownerState.accountLogin, 'hubowner');
    assert.equal(ownerState.hostConnected, true);
    assert.deepEqual(ownerState.terminals.map((t) => t.workspace), ['owner-secret-repo']);

    // 5. Device list & revoke are strictly tenant-isolated
    const aliceDevs = await (await fetch(`${hubUrl}/api/auth/devices`, { headers: { authorization: `Bearer ${aliceClient.token}` } })).json();
    assert.equal(aliceDevs.devices.every((d) => d.login === 'alice'), true);
    const crossRevoke = await fetch(`${hubUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${aliceClient.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: bobClient.deviceId }),
    });
    assert.equal(crossRevoke.status, 404);

    // 6. Live PTY WebSocket streams end-to-end through Alice's reverse tunnel
    const ptyFrames = [];
    await new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(`GET /relay/api/pty/ws?address=t10 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${aliceClient.token}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let up = false, raw = Buffer.alloc(0);
      const parse = createWsFrameParser((op, pl) => {
        ptyFrames.push({ op, data: pl.toString('utf8') });
        if (ptyFrames.length === 2) {
          sock.write(encodeWsFrame(JSON.stringify({ type: 'input', data: 'pwd\r' }), 0x1, true));
          const wait = () => {
            if (alicePtyInputs.join('').includes('pwd')) { sock.end(); resolve(); }
            else setTimeout(wait, 10);
          };
          setTimeout(wait, 10);
        }
      });
      sock.on('data', (c) => {
        if (up) return parse(c);
        raw = Buffer.concat([raw, c]);
        const idx = raw.indexOf('\r\n\r\n');
        if (idx < 0) return;
        const head = raw.subarray(0, idx).toString('utf8');
        if (!head.startsWith('HTTP/1.1 101')) return reject(new Error(head));
        up = true;
        const rest = raw.subarray(idx + 4);
        if (rest.length) parse(rest);
      });
      sock.on('error', reject);
    });
    assert.equal(JSON.parse(ptyFrames[0].data).desktopCols, 110);
    assert.ok(ptyFrames[1].data.includes('ALICE_PTY_OK'));
    assert.ok(alicePtyInputs.join('').includes('pwd'));
  } finally {
    await aliceHost?.stop();
    await bobHost?.stop();
    await new Promise((r) => server.close(r));
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
