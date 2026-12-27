import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDeviceControlHub } from '../server/device-control.mjs';
import { createGithubAuth } from '../server/github-auth.mjs';
import { createHostTrustStore, createLocalSecretManager, createTicketStore } from '../server/security-tickets.mjs';
import { startServer } from '../server/index.mjs';

const mkBridge = () => ({
  listMachines: async () => [{ name: 'local', state: 'connected' }],
  listTerminals: async () => [
    { address: 't1', name: 'Session A', isAgent: true, status: 'idle', workspace: 'proj-a', provider: 'agy' },
    { address: 't2', name: 'Session B', isAgent: true, status: 'working', workspace: 'proj-b', provider: 'codex' },
  ],
  getDori: async () => ({ detected: true, label: 'Dori' }),
});

test('device-control hub enforces same-owner isolation, pushes SSE, queues poll & resolves ACK', async () => {
  const hub = createDeviceControlHub();
  hub.reportPresence({ login: 'alice', deviceId: 'dev_a', deviceName: 'Phone A', platform: 'android', activeTab: 'chat', activeAddress: 't1', activeTitle: 'Session A', viewMode: 'chat' });
  hub.reportPresence({ login: 'bob', deviceId: 'dev_b', deviceName: 'Phone B', platform: 'ios', activeTab: 'home', activeAddress: 't2', activeTitle: 'Session B', viewMode: 'chat' });

  assert.equal(hub.listPresence('alice').length, 1);
  assert.equal(hub.listPresence('alice')[0].activeAddress, 't1');

  // Alice cannot control Bob's deviceId
  const cross = hub.queueCommand({ login: 'alice', deviceId: 'dev_b', action: 'focus_session', address: 't2' });
  assert.equal(cross.ok, false);

  const pushed = [];
  const unsub = hub.subscribe('alice', 'dev_a', (evt) => pushed.push(evt));
  const queued = hub.queueCommand({ login: 'alice', action: 'focus_session', address: 't2', byAgent: 'herdr-bot', reason: 'switch' });
  assert.equal(queued.ok, true);
  assert.equal(queued.pushedLive, 1);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].type, 'device_control');
  assert.equal(pushed[0].command.address, 't2');

  const ackP = hub.waitForAck(queued.command.cmdId, 1000);
  hub.ackCommand({ login: 'alice', deviceId: 'dev_a', cmdId: queued.command.cmdId, ok: true, activeTab: 'chat', activeAddress: 't2', activeTitle: 'Session B', viewMode: 'chat' });
  const ack = await ackP;
  assert.equal(ack.ok, true);
  assert.equal(ack.activeAddress, 't2');
  assert.equal(hub.listPresence('alice')[0].activeAddress, 't2');
  unsub();
});

test('security-tickets: short-lived tickets, host trust & dori-host verification + fingerprint pinning', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hcm-sec-'));
  try {
    const tickets = createTicketStore(10_000);
    const { ticket } = tickets.issue({ login: 'alice', kind: 'client' }, 10_000, 1000);
    assert.equal(tickets.verify(ticket, 5000)?.login, 'alice');
    assert.equal(tickets.verify(ticket, 20_000), null);

    const trust = createHostTrustStore(dir, { requireDoriHost: true });
    const noHc = await trust.verifyHostHandshake({ login: 'alice', hostId: 'h1', hcVerified: false, hostFingerprint: 'fp1', isLocalOwner: true });
    assert.equal(noHc.ok, false);
    assert.equal(noHc.code, 'hc_required');
    assert.equal(noHc.compatCode, 'dori_host_required');

    const unapproved = await trust.verifyHostHandshake({ login: 'bob', hostId: 'h2', hcVerified: true, hcVersion: 'hc 1.0', hostFingerprint: 'fp2', isLocalOwner: false });
    assert.equal(unapproved.ok, false);
    assert.equal(unapproved.code, 'pairing_required');

    const { code } = trust.issuePairingCode('bob');
    const paired = await trust.verifyHostHandshake({ login: 'bob', hostId: 'h2', hcVerified: true, hcVersion: 'hc 1.0', hostFingerprint: 'fp2', pairingCode: code, isLocalOwner: false });
    assert.equal(paired.ok, true);

    const spoof = await trust.verifyHostHandshake({ login: 'bob', hostId: 'h2', hcVerified: true, hostFingerprint: 'fp-evil', isLocalOwner: false });
    assert.equal(spoof.ok, false);
    assert.equal(spoof.code, 'fingerprint_mismatch');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('github-auth enforces allowedUsers whitelist even when multiTenant=true unless publicSignup=true', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hcm-gh-'));
  try {
    const mockFetch = async (url) => {
      if (String(url).includes('/device/code')) return new Response(JSON.stringify({ device_code: 'dc1', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 600, interval: 1 }), { status: 200 });
      if (String(url).includes('/oauth/access_token')) return new Response(JSON.stringify({ access_token: 'gho_test' }), { status: 200 });
      return new Response(JSON.stringify({ login: 'stranger' }), { status: 200 });
    };
    const gh = createGithubAuth({ dataDir: dir, clientId: 'Iv23li1234567890', allowedUsers: 'owner1', multiTenant: true, publicSignup: false, fetchFn: mockFetch });
    const st = await gh.startDeviceFlow({ deviceName: 'Phone' });
    assert.equal(st.ok, true);
    const poll = await gh.pollDeviceFlow({ flowId: st.flowId, verifier: st.verifier });
    assert.equal(poll.ok, false);
    assert.equal(poll.status, 'user_not_allowed');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('gateway rejects permanent ?token= on JSON APIs, accepts short-lived ticket & loopback local-control-secret', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hcm-srv-'));
  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: mkBridge(), dataDir: dir, authToken: 'static-secret-token' });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Permanent ?token= rejected on JSON API
    const qRes = await fetch(`${base}/api/state?token=static-secret-token`);
    assert.equal(qRes.status, 401);

    // Bearer accepted
    const hRes = await fetch(`${base}/api/device/presence`, {
      method: 'POST',
      headers: { Authorization: 'Bearer static-secret-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev_1', deviceName: 'ZFlip', platform: 'android', activeTab: 'chat', activeAddress: 't1', activeTitle: 'Session A', viewMode: 'chat' }),
    });
    assert.equal(hRes.status, 200);

    // Issue short-lived ticket
    const tRes = await fetch(`${base}/api/auth/ticket`, { method: 'POST', headers: { Authorization: 'Bearer static-secret-token' } });
    const tJson = await tRes.json();
    assert.equal(tRes.status, 200);
    assert.ok(tJson.ticket?.startsWith('tkt_'));

    // Loopback MCP local control secret can inspect & control mobile
    const localSec = await createLocalSecretManager(dir).ensure();
    const pRes = await fetch(`${base}/api/device/presence`, { headers: { 'X-Gonow-Local-Secret': localSec } });
    const pJson = await pRes.json();
    assert.equal(pRes.status, 200);
    assert.equal(pJson.devices[0].activeAddress, 't1');

    const cRes = await fetch(`${base}/api/device/control`, {
      method: 'POST',
      headers: { 'X-Gonow-Local-Secret': localSec, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'focus_session', address: 't2', byAgent: 'herdr-bot', waitAckMs: 0 }),
    });
    const cJson = await cRes.json();
    assert.equal(cRes.status, 200);
    assert.equal(cJson.ok, true);
    assert.equal(cJson.command.address, 't2');

    // No wildcard CORS header for unknown Origin
    const optRes = await fetch(`${base}/api/health`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(optRes.headers.get('access-control-allow-origin'), null);
  } finally {
    await new Promise((r) => server.close(r));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
