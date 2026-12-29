import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classifyDeviceClient, createGithubAuth, isStrictBrowserDevice } from '../server/github-auth.mjs';
import { startServer } from '../server/index.mjs';
import { createRelayHub } from '../server/relay-hub.mjs';
import { createSaasStore } from '../server/saas-store.mjs';

const makeBridge = () => ({
  listMachines: async () => [{ name: null, hostName: 'test-box', label: 'test-box (local)', status: 'ready' }],
  listTerminals: async () => [{ address: 't1', machine: null, name: 'agent', where: 'demo / 1', cwd: '/work/demo', parent: null, provider: 'agy', status: 'working', isAgent: true }],
  getDori: async () => null,
  collectDesktopSnapshots: async () => [],
});

const openSseStream = (urlStr, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request(urlStr, { method: 'GET', headers }, (res) => {
    let closed = false;
    let chunks = '';
    let resolveClosed;
    const closedPromise = new Promise((r) => { resolveClosed = r; });
    const markClosed = () => {
      if (closed) return;
      closed = true;
      resolveClosed();
    };
    res.on('data', (d) => { chunks += d.toString('utf8'); });
    res.on('end', markClosed);
    res.on('close', markClosed);
    res.on('error', markClosed);
    resolve({
      statusCode: res.statusCode,
      headers: res.headers,
      getChunks: () => chunks,
      isClosed: () => closed,
      waitClosed: (ms = 2500) => Promise.race([
        closedPromise.then(() => true),
        new Promise((r) => setTimeout(() => r(false), ms)),
      ]),
      destroy: () => {
        try { req.destroy(); } catch {}
        try { res.destroy(); } catch {}
      },
    });
  });
  req.on('error', reject);
  req.end();
});

const loginViaHttpDeviceFlow = async ({ baseUrl, deviceName, kind = 'client', setCookie = false }) => {
  const startRes = await fetch(`${baseUrl}/api/auth/github/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'gild-web' },
    body: JSON.stringify({ deviceName, kind }),
  });
  const start = await startRes.json();
  assert.equal(startRes.status, 200);
  assert.equal(start.ok, true);

  const pollRes = await fetch(`${baseUrl}/api/auth/github/poll`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'gild-web' },
    body: JSON.stringify({ flowId: start.flowId, verifier: start.verifier, deviceName, setCookie }),
  });
  const poll = await pollRes.json();
  assert.equal(pollRes.status, 200);
  assert.equal(poll.status, 'authorized');
  const setCookieHdr = pollRes.headers.get('set-cookie') || '';
  const cookiePair = setCookieHdr ? setCookieHdr.split(';')[0] : '';
  return { ...poll, setCookieHdr, cookiePair };
};

test('classifyDeviceClient and isStrictBrowserDevice fail closed on missing kind, missing owner, contradictory metadata, and ambiguous names', () => {
  const allowed = [
    { kind: 'client', login: 'alice-test', deviceName: 'Gild Web Console' },
    { kind: 'client', login: 'alice-test', deviceName: 'Gild Web Console (Chrome)' },
    { kind: 'client', login: 'alice-test', deviceName: 'Web Console' },
    { kind: 'client', login: 'alice-test', deviceName: 'Chrome on macOS' },
    { kind: 'client', login: 'alice-test', deviceName: 'Safari (iPadOS)' },
    { kind: 'client', login: 'alice-test', deviceName: 'Firefox' },
    { kind: 'client', login: 'alice-test', deviceName: 'Microsoft Edge on Windows' },
  ];
  for (const dev of allowed) {
    assert.deepEqual(classifyDeviceClient(dev), { clientType: 'browser', isBrowser: true }, dev.deviceName);
    assert.equal(isStrictBrowserDevice(dev, 'alice-test'), true, dev.deviceName);
    assert.equal(isStrictBrowserDevice(dev, 'bob-test'), false, `foreign owner guard for ${dev.deviceName}`);
    assert.equal(isStrictBrowserDevice(dev, ''), false, `empty owner must fail closed for ${dev.deviceName}`);
    assert.equal(isStrictBrowserDevice(dev, '__local__'), false, `__local__ owner must fail closed for ${dev.deviceName}`);
  }

  const excluded = [
    { login: 'alice-test', deviceName: 'Arc', expectType: 'unknown' }, // missing kind
    { kind: 'client', login: 'alice-test', clientType: 'desktop', deviceName: 'Gild Web Console', expectType: 'desktop' }, // contradictory metadata
    { kind: 'client', login: 'alice-test', deviceName: 'Gild Web Console (Desktop)', expectType: 'unknown' },
    { kind: 'client', login: 'alice-test', deviceName: 'Gild Web Console (Native App)', expectType: 'unknown' },
    { kind: 'client', login: 'alice-test', deviceName: 'Chrome on Personal PC', expectType: 'unknown' },
    { kind: 'client', login: 'alice-test', deviceName: 'Chrome on My Laptop', expectType: 'unknown' },
    { kind: 'client', login: 'alice-test', deviceName: 'Gild Web Console (Mobile Device)', expectType: 'unknown' },
    { kind: 'client', login: 'alice-test', deviceName: 'Gild iOS', expectType: 'mobile' },
    { kind: 'client', login: 'alice-test', deviceName: 'Gild Android', expectType: 'mobile' },
    { kind: 'client', login: 'alice-test', deviceName: 'Gild Mobile', expectType: 'mobile' },
    { kind: 'client', login: 'alice-test', deviceName: 'iPhone 16 Pro', expectType: 'mobile' },
    { kind: 'client', login: 'alice-test', deviceName: 'Gild iOS (Web Console)', expectType: 'mobile' },
    { kind: 'client', login: 'alice-test', deviceName: 'Gild Desktop', expectType: 'desktop' },
    { kind: 'client', login: 'alice-test', deviceName: 'herdr-app', expectType: 'desktop' },
    { kind: 'client', login: 'alice-test', deviceName: 'Gild Desktop Chrome', expectType: 'desktop' },
    { kind: 'host', login: 'alice-test', deviceName: 'Gild Web Console', expectType: 'host' },
    { kind: 'client', login: 'alice-test', deviceName: 'gild-host', expectType: 'host' },
    { kind: 'client', login: 'alice-test', deviceName: 'Mobile Device', expectType: 'unknown' },
    { kind: 'client', login: 'alice-test', deviceName: 'Device', expectType: 'unknown' },
    { kind: 'client', login: 'alice-test', deviceName: 'My Laptop', expectType: 'unknown' },
    { kind: 'client', login: 'alice-test', deviceName: 'Web App', expectType: 'unknown' },
    { kind: 'client', login: 'alice-test', deviceName: '', expectType: 'unknown' },
  ];
  for (const dev of excluded) {
    assert.deepEqual(classifyDeviceClient(dev), { clientType: dev.expectType, isBrowser: false }, dev.deviceName);
    assert.equal(isStrictBrowserDevice(dev, 'alice-test'), false, dev.deviceName);
  }
  for (const badIsBr of ['false', 0, 1, {}, []]) {
    const mal = { kind: 'client', login: 'alice-test', deviceName: 'Gild Web Console', isBrowser: badIsBr };
    assert.deepEqual(classifyDeviceClient(mal), { clientType: 'unknown', isBrowser: false }, `malformed isBrowser=${JSON.stringify(badIsBr)} must fail closed`);
    assert.equal(isStrictBrowserDevice(mal, 'alice-test'), false);
  }
});

test('SQLite-backed E2E: browser-scoped revoke, SSE disconnect, live device-control push preservation, mixed cookie safety, CSRF, and restart durability', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-web-revoke-'));
  let nextLogin = 'alice-test';
  const fetchFn = async (url) => {
    const s = String(url);
    if (s.includes('/device/code')) return { ok: true, json: async () => ({ device_code: `dc_${nextLogin}_${Math.random()}`, user_code: 'TEST-1234', interval: 2, expires_in: 600 }) };
    if (s.includes('/access_token')) return { ok: true, json: async () => ({ access_token: `ghu_${nextLogin}` }) };
    if (s.includes('api.github.com/user')) return { ok: true, json: async () => ({ login: nextLogin }) };
    throw new Error(`unexpected fetch ${s}`);
  };

  const saasStore = createSaasStore(tmp);
  const ghAuth = createGithubAuth({
    dataDir: tmp,
    clientId: 'Iv23liTestClientId99',
    multiTenant: true,
    allowedUsers: 'alice-test,bob-test',
    localOwners: 'alice-test',
    saasStore,
    fetchFn,
  });
  const relayHub = createRelayHub();
  const server = await startServer({
    host: '127.0.0.1',
    port: 0,
    bridge: makeBridge(),
    dataDir: tmp,
    authToken: 'static_local_admin_tok',
    githubAuth: ghAuth,
    relayHub,
    saasStore,
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let web1Sse = null;
  let iosSse = null;
  try {
    nextLogin = 'alice-test';
    const web1 = await loginViaHttpDeviceFlow({ baseUrl, deviceName: 'Gild Web Console', kind: 'client', setCookie: true });
    const web2 = await loginViaHttpDeviceFlow({ baseUrl, deviceName: 'Gild Web Console (Safari)', kind: 'client', setCookie: true });
    const ios = await loginViaHttpDeviceFlow({ baseUrl, deviceName: 'Gild iOS', kind: 'client', setCookie: false });
    const desktop = await loginViaHttpDeviceFlow({ baseUrl, deviceName: 'Gild Desktop', kind: 'client', setCookie: false });
    const ambiguous = await loginViaHttpDeviceFlow({ baseUrl, deviceName: 'Mobile Device', kind: 'client', setCookie: false });
    const hostDev = await loginViaHttpDeviceFlow({ baseUrl, deviceName: 'Alice Workstation', kind: 'host', setCookie: false });

    nextLogin = 'bob-test';
    const bobWeb = await loginViaHttpDeviceFlow({ baseUrl, deviceName: 'Gild Web Console', kind: 'client', setCookie: true });

    // 1. Cookie-authenticated GET /api/auth/devices sets current=true on Web Console #1
    const listByWeb1Res = await fetch(`${baseUrl}/api/auth/devices`, { headers: { cookie: web1.cookiePair } });
    assert.equal(listByWeb1Res.status, 200);
    const listByWeb1 = await listByWeb1Res.json();
    assert.equal(listByWeb1.accountLogin, 'alice-test');
    const byId = new Map(listByWeb1.devices.map((d) => [d.id, d]));
    assert.equal(byId.get(web1.deviceId)?.current, true);
    assert.equal(byId.get(web1.deviceId)?.isBrowser, true);
    assert.equal(byId.get(ios.deviceId)?.isBrowser, false);
    assert.equal(byId.get(ambiguous.deviceId)?.isBrowser, false);

    // 2. Server-side scope='browser' rejects non-browser, ambiguous, host, foreign, and __local__ static-token callers
    const rejectIos = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ios.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: ios.deviceId, scope: 'browser' }),
    });
    assert.equal(rejectIos.status, 403);
    const rejectAmbiguous = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ios.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: ambiguous.deviceId, scope: 'browser' }),
    });
    assert.equal(rejectAmbiguous.status, 403);
    const rejectStaticLocal = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { authorization: 'Bearer static_local_admin_tok', 'content-type': 'application/json' },
      body: JSON.stringify({ id: web1.deviceId, scope: 'browser' }),
    });
    assert.equal(rejectStaticLocal.status, 403);

    // 3. CSRF guard: cookie-only mutation WITHOUT X-Requested-With: gild-web is rejected with 401
    const csrfBlocked = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { cookie: web1.cookiePair, 'content-type': 'application/json' },
      body: JSON.stringify({ id: web1.deviceId, scope: 'browser' }),
    });
    assert.equal(csrfBlocked.status, 401);

    // 4. Live mobile device-control push STILL works on SSE while authDeviceId revocation stays selective!
    const mobileRoutingId = 'ios_presence_dev_42';
    const presRes = await fetch(`${baseUrl}/api/device/presence`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ios.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: mobileRoutingId, platform: 'ios', deviceName: 'Gild iOS' }),
    });
    assert.equal(presRes.status, 200);

    iosSse = await openSseStream(`${baseUrl}/api/events?deviceId=${encodeURIComponent(mobileRoutingId)}`, {
      authorization: `Bearer ${ios.token}`,
    });
    assert.equal(iosSse.statusCode, 200);

    const dcRes = await fetch(`${baseUrl}/api/device/control`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ios.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: mobileRoutingId, action: 'switch_tab', tab: 'chat', waitAckMs: 0 }),
    });
    assert.equal(dcRes.status, 200);
    const dcBody = await dcRes.json();
    assert.equal(dcBody.pushedLive, 1, 'live mobile device-control push must still deliver via controlDeviceId');

    // 5. Open live Web Console #1 SSE + ticket, then revoke via Bearer + UNRELATED cookie (must NOT clear unrelated cookie!)
    const ticketRes = await fetch(`${baseUrl}/api/auth/ticket`, {
      method: 'POST',
      headers: { cookie: web1.cookiePair, 'x-requested-with': 'gild-web', 'content-type': 'application/json' },
      body: '{}',
    });
    const { ticket: web1Ticket } = await ticketRes.json();
    web1Sse = await openSseStream(`${baseUrl}/api/events`, { cookie: web1.cookiePair });
    assert.equal(web1Sse.statusCode, 200);

    const crossRevokeRes = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ios.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: bobWeb.deviceId, scope: 'browser' }),
    });
    assert.equal(crossRevokeRes.status, 404);

    const hostRevokeRes = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${hostDev.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: web1.deviceId, scope: 'browser' }),
    });
    assert.equal(hostRevokeRes.status, 403);

    // Mixed credential: Bearer=ios revoking web1 while an unrelated web2 cookie is attached -> must NOT clear web2's cookie!
    const revokeWeb1Res = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ios.token}`, cookie: web2.cookiePair, 'content-type': 'application/json' },
      body: JSON.stringify({ id: web1.deviceId, scope: 'browser' }),
    });
    assert.equal(revokeWeb1Res.status, 200);
    assert.equal(revokeWeb1Res.headers.get('set-cookie'), null, 'must NOT clear unrelated session cookie');
    const revokeWeb1Body = await revokeWeb1Res.json();
    assert.ok(revokeWeb1Body.disconnectedClients >= 1);
    assert.ok(revokeWeb1Body.invalidatedTickets >= 1);
    assert.equal(await web1Sse.waitClosed(2500), true);
    assert.equal(iosSse.isClosed(), false);

    // Reconnection with revoked cookie & old ticket blocked with 401
    assert.equal((await fetch(`${baseUrl}/api/auth/devices`, { headers: { cookie: web1.cookiePair } })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/events`, { headers: { cookie: web1.cookiePair } })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/events?ticket=${encodeURIComponent(web1Ticket)}`)).status, 401);

    // 6. Self-revoke Web Console #2 via matching cookie clears gild_session Max-Age=0
    const selfRevokeRes = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { cookie: web2.cookiePair, 'x-requested-with': 'gild-web', 'content-type': 'application/json' },
      body: JSON.stringify({ id: web2.deviceId, scope: 'browser' }),
    });
    assert.equal(selfRevokeRes.status, 200);
    assert.match(selfRevokeRes.headers.get('set-cookie') || '', /gild_session=.*Max-Age=0/i);
    assert.equal((await fetch(`${baseUrl}/api/auth/devices`, { headers: { cookie: web2.cookiePair } })).status, 401);

    // 7. Non-local multi-tenant waiting-host SSE closes immediately on revoke
    const bobSse = await openSseStream(`${baseUrl}/api/events`, { cookie: bobWeb.cookiePair });
    try {
      assert.equal(bobSse.statusCode, 200);
      const bobRev = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
        method: 'POST',
        headers: { cookie: bobWeb.cookiePair, 'x-requested-with': 'gild-web', 'content-type': 'application/json' },
        body: JSON.stringify({ id: bobWeb.deviceId, scope: 'browser' }),
      });
      assert.equal(bobRev.status, 200);
      assert.equal(await bobSse.waitClosed(2500), true);
      assert.equal((await fetch(`${baseUrl}/api/events`, { headers: { cookie: bobWeb.cookiePair } })).status, 401);
    } finally {
      bobSse.destroy();
    }

    // 8. Remaining non-browser devices for Alice stay intact
    const finalList = await (await fetch(`${baseUrl}/api/auth/devices`, { headers: { authorization: `Bearer ${ios.token}` } })).json();
    const remIds = new Set(finalList.devices.map((d) => d.id));
    assert.equal(remIds.has(web1.deviceId), false);
    assert.equal(remIds.has(web2.deviceId), false);
    assert.equal(remIds.has(ios.deviceId), true);
    assert.equal(remIds.has(desktop.deviceId), true);
    assert.equal(remIds.has(ambiguous.deviceId), true);
    assert.equal(remIds.has(hostDev.deviceId), true);
  } finally {
    web1Sse?.destroy();
    iosSse?.destroy();
    await new Promise((r) => server.close(r));
    saasStore.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('SQLite preserves negative browser metadata & revoking/deleting legacy devices.json NEVER resurrects after restart', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-web-restart-'));
  const futureIso = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
  const mkHash = (raw) => crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  const rawLegacyWeb = 'hcm_legacy_browser_token_1234567890';
  const rawMissingKind = 'hcm_legacy_missing_kind_1234567890';
  const rawContradictory = 'hcm_legacy_contradictory_1234567890';
  const rawExplicitFalse = 'hcm_legacy_explicit_false_1234567890';

  await fs.writeFile(path.join(tmp, 'devices.json'), JSON.stringify({
    devices: [
      { id: 'dev_legacy_web', tokenHash: mkHash(rawLegacyWeb), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', createdAt: '2026-12-29T00:00:00.000Z', lastUsedAt: '2026-12-29T00:00:00.000Z', expiresAt: futureIso, revoked: false },
      { id: 'dev_missing_kind', tokenHash: mkHash(rawMissingKind), login: 'alice-test', deviceName: 'Arc', createdAt: '2026-12-29T00:00:00.000Z', lastUsedAt: '2026-12-29T00:00:00.000Z', expiresAt: futureIso, revoked: false },
      { id: 'dev_contra_type', tokenHash: mkHash(rawContradictory), login: 'alice-test', kind: 'client', clientType: 'desktop', deviceName: 'Gild Web Console', createdAt: '2026-12-29T00:00:00.000Z', lastUsedAt: '2026-12-29T00:00:00.000Z', expiresAt: futureIso, revoked: false },
      { id: 'dev_false_flag', tokenHash: mkHash(rawExplicitFalse), login: 'alice-test', kind: 'client', isBrowser: false, deviceName: 'Chrome', createdAt: '2026-12-29T00:00:00.000Z', lastUsedAt: '2026-12-29T00:00:00.000Z', expiresAt: futureIso, revoked: false },
    ],
  }), 'utf8');

  const store1 = createSaasStore(tmp);
  try {
    const auth1 = createGithubAuth({ dataDir: tmp, clientId: 'Iv23liTestClientId99', allowedUsers: 'alice-test', saasStore: store1 });
    assert.ok(await auth1.verifyDeviceToken(rawLegacyWeb));
    // All 3 negative-metadata records MUST stay excluded after SQLite round-trip
    for (const badId of ['dev_missing_kind', 'dev_contra_type', 'dev_false_flag']) {
      const rejected = await auth1.revokeDevice(badId, 'alice-test', { scope: 'browser' });
      assert.equal(rejected.ok, false, `${badId} must be rejected by scope=browser after SQLite import`);
      assert.equal(rejected.httpStatus, 403);
    }
    const rev = await auth1.revokeDevice('dev_legacy_web', 'alice-test', { scope: 'browser' });
    assert.equal(rev.ok, true);
    assert.equal(await auth1.verifyDeviceToken(rawLegacyWeb), null);
    // Delete the last account (drops SQLite devices count to 0)
    store1.deleteAccount('alice-test');
    assert.equal(store1.countAllDevices(), 0);
  } finally {
    store1.close();
  }

  // Even if an external backup left a stale devices.json behind, durable meta marker blocks re-import!
  await fs.writeFile(path.join(tmp, 'devices.json'), JSON.stringify({
    devices: [
      { id: 'dev_legacy_web', tokenHash: mkHash(rawLegacyWeb), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', createdAt: '2026-12-29T00:00:00.000Z', lastUsedAt: '2026-12-29T00:00:00.000Z', expiresAt: futureIso, revoked: false },
    ],
  }), 'utf8');

  const store2 = createSaasStore(tmp);
  try {
    const auth2 = createGithubAuth({ dataDir: tmp, clientId: 'Iv23liTestClientId99', allowedUsers: 'alice-test', saasStore: store2 });
    assert.equal(await auth2.verifyDeviceToken(rawLegacyWeb), null, 'deleted/revoked legacy browser MUST NOT resurrect after restart');
    assert.deepEqual(await auth2.listDevices('', 'alice-test'), []);
  } finally {
    store2.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('pre-upgrade SQLite DB reconciles negative metadata from devices.json and interrupted migration rolls back atomically', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-web-upgrade-'));
  const futureIso = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
  const mkHash = (raw) => crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  const { DatabaseSync } = await import('node:sqlite');

  // Create a pre-upgrade SQLite DB (old schema without client_type / is_browser) with coerced kind='client'
  const dbPath = path.join(tmp, 'gild-saas.sqlite');
  const rawDb = new DatabaseSync(dbPath);
  rawDb.exec(`
    CREATE TABLE devices (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      login TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'client',
      device_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL,
      expires_at TEXT NOT NULL DEFAULT '',
      revoked INTEGER NOT NULL DEFAULT 0
    );
  `);
  const ins = rawDb.prepare('INSERT INTO devices (id, token_hash, login, kind, device_name, created_at, last_used_at, expires_at, revoked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  ins.run('dev_up_arc', mkHash('tok_arc'), 'alice-test', 'client', 'Arc', '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z', futureIso, 0);
  ins.run('dev_up_desk', mkHash('tok_desk'), 'alice-test', 'client', 'Gild Web Console', '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z', futureIso, 0);
  ins.run('dev_up_false', mkHash('tok_false'), 'alice-test', 'client', 'Chrome', '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z', futureIso, 0);
  ins.run('dev_up_revoked', mkHash('tok_rev'), 'alice-test', 'client', 'Gild Web Console', '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z', futureIso, 1);
  rawDb.close();

  await fs.writeFile(path.join(tmp, 'devices.json'), JSON.stringify({
    devices: [
      { id: 'dev_up_arc', tokenHash: mkHash('tok_arc'), login: 'alice-test', deviceName: 'Arc', revoked: false },
      { id: 'dev_up_desk', tokenHash: mkHash('tok_desk'), login: 'alice-test', kind: 'client', clientType: 'desktop', deviceName: 'Gild Web Console', revoked: false },
      { id: 'dev_up_false', tokenHash: mkHash('tok_false'), login: 'alice-test', kind: 'client', isBrowser: false, deviceName: 'Chrome', revoked: false },
      { id: 'dev_up_revoked', tokenHash: mkHash('tok_rev'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', revoked: false },
      { id: 'dev_deleted_user', tokenHash: mkHash('tok_del'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', revoked: false },
    ],
  }), 'utf8');

  const store = createSaasStore(tmp);
  try {
    const auth = createGithubAuth({ dataDir: tmp, clientId: 'Iv23liTestClientId99', allowedUsers: 'alice-test', saasStore: store });
    const list = await auth.listDevices('', 'alice-test');
    const byId = new Map(list.map((d) => [d.id, d]));
    // Reconciled negative metadata blocks browser classification without resurrecting deleted or revoked rows
    assert.equal(byId.get('dev_up_arc')?.isBrowser, false);
    assert.equal(byId.get('dev_up_desk')?.isBrowser, false);
    assert.equal(byId.get('dev_up_false')?.isBrowser, false);
    assert.equal(byId.has('dev_up_revoked'), false, 'already-revoked row must stay revoked');
    assert.equal(byId.has('dev_deleted_user'), false, 'deleted row must NOT be resurrected');
    for (const badId of ['dev_up_arc', 'dev_up_desk', 'dev_up_false']) {
      const r = await auth.revokeDevice(badId, 'alice-test', { scope: 'browser' });
      assert.equal(r.ok, false);
      assert.equal(r.httpStatus, 403);
    }
  } finally {
    store.close();
  }

  // Interrupted migration (duplicate token_hash throws mid-transaction) rolls back atomically so retry succeeds with all valid rows
  const tmp2 = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-web-tx-'));
  const storeTx = createSaasStore(tmp2);
  try {
    assert.throws(() => {
      storeTx.migrateLegacyDevices([
        { id: 'dev_1', tokenHash: mkHash('dup_tok'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console' },
        { id: 'dev_2', tokenHash: mkHash('dup_tok'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console' },
      ]);
    });
    assert.equal(storeTx.countAllDevices(), 0, 'failed migration transaction must roll back inserted rows');
    assert.equal(storeTx.getMeta('legacy_devices_migrated'), '', 'failed migration must not set marker');
    const ok = storeTx.migrateLegacyDevices([
      { id: 'dev_1', tokenHash: mkHash('tok_1'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console' },
      { id: 'dev_2', tokenHash: mkHash('tok_2'), login: 'alice-test', kind: 'client', deviceName: 'Safari on macOS' },
    ]);
    assert.equal(ok.migrated, true);
    assert.equal(ok.inserted, 2);
    assert.equal(storeTx.countAllDevices(), 2);
  } finally {
    storeTx.close();
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(tmp2, { recursive: true, force: true });
  }
});

test('corrupt devices.json defers legacy migration marker until repaired and falsy clientType survives SQLite round-trip', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-web-corrupt-'));
  const futureIso = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
  const mkHash = (raw) => crypto.createHash('sha256').update(raw, 'utf8').digest('hex');

  // 1. Corrupt JSON must NOT mark legacy_devices_migrated
  await fs.writeFile(path.join(tmp, 'devices.json'), '{not-valid-json', 'utf8');
  const store1 = createSaasStore(tmp);
  try {
    const auth1 = createGithubAuth({ dataDir: tmp, clientId: 'Iv23liTestClientId99', allowedUsers: 'alice-test', saasStore: store1 });
    assert.deepEqual(await auth1.listDevices('', 'alice-test'), []);
    assert.equal(store1.getMeta('legacy_devices_migrated'), '', 'corrupt devices.json must not finalize migration marker');
  } finally {
    store1.close();
  }

  // 2. After repairing devices.json, migration runs and falsy clientType (false / 0) is preserved verbatim (blocking browser fallback)
  await fs.writeFile(path.join(tmp, 'devices.json'), JSON.stringify({
    devices: [
      { id: 'dev_falsy_bool', tokenHash: mkHash('tok_fb'), login: 'alice-test', kind: 'client', clientType: false, deviceName: 'Gild Web Console', createdAt: '2026-12-29T00:00:00Z', lastUsedAt: '2026-12-29T00:00:00Z', expiresAt: futureIso, revoked: false },
      { id: 'dev_falsy_zero', tokenHash: mkHash('tok_f0'), login: 'alice-test', kind: 'client', clientType: 0, deviceName: 'Chrome on macOS', createdAt: '2026-12-29T00:00:00Z', lastUsedAt: '2026-12-29T00:00:00Z', expiresAt: futureIso, revoked: false },
    ],
  }), 'utf8');
  const store2 = createSaasStore(tmp);
  try {
    const auth2 = createGithubAuth({ dataDir: tmp, clientId: 'Iv23liTestClientId99', allowedUsers: 'alice-test', saasStore: store2 });
    const list = await auth2.listDevices('', 'alice-test');
    const rawById = new Map(store2.listDevices('alice-test').map((d) => [d.id, d]));
    assert.equal(rawById.get('dev_falsy_bool')?.clientType, 'false');
    assert.equal(rawById.get('dev_falsy_zero')?.clientType, '0');
    const byId = new Map(list.map((d) => [d.id, d]));
    assert.equal(byId.get('dev_falsy_bool')?.clientType, 'unknown');
    assert.equal(byId.get('dev_falsy_bool')?.isBrowser, false);
    assert.equal(byId.get('dev_falsy_zero')?.clientType, 'unknown');
    assert.equal(byId.get('dev_falsy_zero')?.isBrowser, false);
    assert.equal((await auth2.revokeDevice('dev_falsy_bool', 'alice-test', { scope: 'browser' })).httpStatus, 403);
    assert.equal((await auth2.revokeDevice('dev_falsy_zero', 'alice-test', { scope: 'browser' })).httpStatus, 403);
    assert.ok(store2.getMeta('legacy_devices_migrated'));
  } finally {
    store2.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('authorization boundary blocks empty-owner wildcard, browser-session scope omission, bearer name spoofing, and reverse legacy overwrite', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-web-authz-'));
  const futureIso = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
  const mkHash = (raw) => crypto.createHash('sha256').update(raw, 'utf8').digest('hex');

  // 1. Reverse-direction reconciliation: authoritative SQLite metadata (is_browser=0, host, desktop) & mismatched tokenHash/login MUST NOT be overwritten by stale devices.json
  const storeRev = createSaasStore(tmp);
  try {
    storeRev.upsertDevice({ id: 'dev_auth_desk', tokenHash: mkHash('tok_d'), login: 'alice-test', kind: 'client', clientType: 'desktop', isBrowser: false, deviceName: 'Gild Web Console', createdAt: '2026-12-29T00:00:00Z', lastUsedAt: '2026-12-29T00:00:00Z', expiresAt: futureIso, revoked: false });
    storeRev.upsertDevice({ id: 'dev_auth_host', tokenHash: mkHash('tok_h'), login: 'alice-test', kind: 'host', clientType: 'host', isBrowser: false, deviceName: 'Gild Web Console', createdAt: '2026-12-29T00:00:00Z', lastUsedAt: '2026-12-29T00:00:00Z', expiresAt: futureIso, revoked: false });
    storeRev.upsertDevice({ id: 'dev_mismatch', tokenHash: mkHash('tok_real'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Gild Web Console', createdAt: '2026-12-29T00:00:00Z', lastUsedAt: '2026-12-29T00:00:00Z', expiresAt: futureIso, revoked: false });

    // Empty / __local__ owner wildcard in SQLite MUST return false
    assert.equal(storeRev.revokeDevice('dev_auth_desk', ''), false);
    assert.equal(storeRev.revokeDevice('dev_auth_desk', '__local__'), false);

    storeRev.migrateLegacyDevices([
      { id: 'dev_auth_desk', tokenHash: mkHash('tok_d'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Gild Web Console' },
      { id: 'dev_auth_host', tokenHash: mkHash('tok_h'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Gild Web Console' },
      { id: 'dev_mismatch', tokenHash: mkHash('tok_WRONG'), login: 'alice-test', kind: 'host', clientType: 'host', isBrowser: false, deviceName: 'Spoof' },
    ]);
    const rawMap = new Map(storeRev.listDevices('alice-test').map((d) => [d.id, d]));
    assert.equal(rawMap.get('dev_auth_desk')?.isBrowser, false);
    assert.equal(rawMap.get('dev_auth_desk')?.clientType, 'desktop');
    assert.equal(rawMap.get('dev_auth_host')?.kind, 'host');
    assert.equal(rawMap.get('dev_auth_host')?.isBrowser, false);
    assert.equal(rawMap.get('dev_mismatch')?.isBrowser, true, 'mismatched tokenHash must not alter existing SQLite row');
  } finally {
    storeRev.close();
  }

  // 2. HTTP boundary: bearer client spoofing 'Gild Web Console' is NOT classified as browser, and browser cookie omitting scope CANNOT revoke non-browser devices
  const tmp2 = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-web-bound-'));
  let mockLogin = 'alice-test';
  const fetchFn = async (urlStr) => {
    if (String(urlStr).includes('/login/device/code')) return new Response(JSON.stringify({ device_code: `dc_${Math.random()}`, user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 1 }), { status: 200 });
    if (String(urlStr).includes('/login/oauth/access_token')) return new Response(JSON.stringify({ access_token: 'gho_test_token' }), { status: 200 });
    if (String(urlStr).includes('api.github.com/user')) return new Response(JSON.stringify({ login: mockLogin }), { status: 200 });
    return new Response('{}', { status: 404 });
  };
  const saasStore = createSaasStore(tmp2);
  const githubAuth = createGithubAuth({ dataDir: tmp2, clientId: 'Iv23liTestClientId99', allowedUsers: 'alice-test', multiTenant: true, saasStore, fetchFn });
  const server = await startServer({
    host: '127.0.0.1',
    port: 0,
    bridge: makeBridge(),
    dataDir: tmp2,
    authToken: 'static_local_admin_tok',
    githubAuth,
    relayHub: createRelayHub(),
    saasStore,
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const spoofBearer = await loginViaHttpDeviceFlow({ baseUrl, deviceName: 'Gild Web Console', kind: 'client', setCookie: false });
    const realWeb = await loginViaHttpDeviceFlow({ baseUrl, deviceName: 'Gild Web Console', kind: 'client', setCookie: true });
    const customWeb = await loginViaHttpDeviceFlow({ baseUrl, deviceName: 'Home Browser', kind: 'client', setCookie: true });

    const devs = (await (await fetch(`${baseUrl}/api/auth/devices`, { headers: { authorization: `Bearer ${spoofBearer.token}` } })).json()).devices;
    const byId = new Map(devs.map((d) => [d.id, d]));
    assert.equal(byId.get(spoofBearer.deviceId)?.isBrowser, false, 'bearer client spoofing browser display name must NOT be classified as browser');
    assert.equal(byId.get(realWeb.deviceId)?.isBrowser, true, 'web cookie issuance must be classified as browser');
    assert.equal(byId.get(customWeb.deviceId)?.isBrowser, true, 'web cookie with custom display name must preserve trusted browser provenance');
    assert.equal(byId.get(customWeb.deviceId)?.clientType, 'browser');

    // Custom-named web_cookie session presented as Bearer still enforces browser_scope_only AND can be revoked under scope='browser'
    const customCookieRev = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { cookie: customWeb.cookiePair, 'x-requested-with': 'gild-web', 'content-type': 'application/json' },
      body: JSON.stringify({ id: spoofBearer.deviceId }),
    });
    assert.equal(customCookieRev.status, 403);
    const revokeCustomWeb = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${spoofBearer.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: customWeb.deviceId, scope: 'browser' }),
    });
    assert.equal(revokeCustomWeb.status, 200, 'custom-named web_cookie session must remain revocable under scope=browser');

    // Browser cookie omitting scope MUST still fail closed with 403 when targeting non-browser device!
    const omitScopeRes = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { cookie: realWeb.cookiePair, 'x-requested-with': 'gild-web', 'content-type': 'application/json' },
      body: JSON.stringify({ id: spoofBearer.deviceId }),
    });
    assert.equal(omitScopeRes.status, 403);

    // Browser cookie explicitly passing scope='device' MUST be rejected with 403!
    const escScopeRes = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { cookie: realWeb.cookiePair, 'x-requested-with': 'gild-web', 'content-type': 'application/json' },
      body: JSON.stringify({ id: spoofBearer.deviceId, scope: 'device' }),
    });
    assert.equal(escScopeRes.status, 403);

    // Static local-owner token (unowned) omitting scope MUST be rejected with 403 owner_required!
    const unownedRes = await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST',
      headers: { authorization: 'Bearer static_local_admin_tok', 'content-type': 'application/json' },
      body: JSON.stringify({ id: realWeb.deviceId }),
    });
    assert.equal(unownedRes.status, 403);
    // Duplicate matching legacy IDs preserve revocation regardless of order ([active, revoked] and [revoked, active]); conflicting ID throws & rolls back
    const tmpDup1 = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-web-dup1-'));
    const tmpDup2 = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-web-dup2-'));
    const sDup1 = createSaasStore(tmpDup1), sDup2 = createSaasStore(tmpDup2);
    try {
      const activeRec = { id: 'dev_d1', tokenHash: mkHash('dup_same'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', isBrowser: 'false', revoked: false };
      const revokedRec = { ...activeRec, revoked: true };
      sDup1.migrateLegacyDevices([activeRec, revokedRec]);
      sDup2.migrateLegacyDevices([revokedRec, activeRec]);
      assert.equal(sDup1.findActiveDeviceById('dev_d1'), null, '[active, revoked] duplicate must stay revoked');
      assert.equal(sDup2.findActiveDeviceById('dev_d1'), null, '[revoked, active] duplicate must stay revoked');
      // Malformed isBrowser='false' stored as 0 (never null), order-independent expiresAt + conflicting deviceName merge, and conflicting duplicate ID throws even when existingCount > 0!
      const tmpMal = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-web-mal-'));
      const sMal = createSaasStore(tmpMal);
      try {
        sMal.migrateLegacyDevices([{ id: 'dev_mal', tokenHash: mkHash('mal_tok'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', isBrowser: 'false', revoked: false }]);
        assert.equal(sMal.findActiveDeviceById('dev_mal')?.isBrowser, false, 'malformed isBrowser must persist as false, not null');

        const sOrd1 = createSaasStore(path.join(tmpMal, 'ord1')), sOrd2 = createSaasStore(path.join(tmpMal, 'ord2'));
        try {
          const recExp = { id: 'dev_ord', tokenHash: mkHash('ord_tok'), login: 'alice-test', kind: 'host', clientType: 'desktop', deviceName: 'Gild Desktop', expiresAt: '2026-01-01T00:00:00Z', revoked: false };
          const recFut = { id: 'dev_ord', tokenHash: mkHash('ord_tok'), login: 'alice-test', kind: '', clientType: 'mobile', deviceName: 'Chrome', expiresAt: futureIso, revoked: false };
          sOrd1.migrateLegacyDevices([recExp, recFut]);
          sOrd2.migrateLegacyDevices([recFut, recExp]);
          const r1 = sOrd1.findActiveDeviceById('dev_ord'), r2 = sOrd2.findActiveDeviceById('dev_ord');
          assert.equal(r1?.expiresAt, '2026-01-01T00:00:00.000Z');
          assert.equal(r2?.expiresAt, '2026-01-01T00:00:00.000Z');
          assert.equal(r1?.kind, 'host', 'host must win over empty kind regardless of order');
          assert.equal(r2?.kind, 'host');
          assert.equal(r1?.clientType, 'unknown', 'conflicting desktop vs mobile must fail closed to unknown regardless of order');
          assert.equal(r2?.clientType, 'unknown');
          assert.equal(r1?.isBrowser, false);
          assert.equal(r2?.isBrowser, false);
          assert.equal(r1?.deviceName, r2?.deviceName);
        } finally { sOrd1.close(); sOrd2.close(); }

        // Populated SQLite reconciliation must also apply merged revoked=1 and earlier expiresAt (both duplicate orders!)
        for (const revOrder of [false, true]) {
          const sRecPop = createSaasStore(path.join(tmpMal, `recpop_${revOrder ? 'ba' : 'ab'}`));
          try {
            sRecPop.upsertDevice({ id: 'dev_p1', tokenHash: mkHash('p1_tok'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', createdAt: '2026-12-29T00:00:00Z', lastUsedAt: '2026-12-29T00:00:00Z', expiresAt: '2030-01-01T00:00:00Z', revoked: false });
            sRecPop.upsertDevice({ id: 'dev_p2', tokenHash: mkHash('p2_tok'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', createdAt: '2026-12-29T00:00:00Z', lastUsedAt: '2026-12-29T00:00:00Z', expiresAt: '2030-01-01T00:00:00Z', revoked: false });
            const pair1 = [
              { id: 'dev_p1', tokenHash: mkHash('p1_tok'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', expiresAt: '2030-01-01T00:00:00Z', revoked: false },
              { id: 'dev_p1', tokenHash: mkHash('p1_tok'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', expiresAt: '2020-01-01T00:00:00Z', revoked: true },
            ];
            const pair2 = [
              { id: 'dev_p2', tokenHash: mkHash('p2_tok'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', expiresAt: '2020-01-01T00:00:00Z', revoked: false },
              { id: 'dev_p2', tokenHash: mkHash('p2_tok'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console', expiresAt: '2030-01-01T00:00:00Z', revoked: false },
            ];
            sRecPop.migrateLegacyDevices([...(revOrder ? pair1.reverse() : pair1), ...(revOrder ? pair2.reverse() : pair2)]);
            assert.equal(sRecPop.findActiveDeviceById('dev_p1'), null, 'populated SQLite reconciliation must preserve legacy revoked=true');
            assert.equal(sRecPop.findActiveDeviceById('dev_p2')?.expiresAt, '2020-01-01T00:00:00.000Z', 'populated SQLite reconciliation must adopt earlier legacy expiresAt');
          } finally { sRecPop.close(); }
        }

        const sPop = createSaasStore(path.join(tmpMal, 'pop'));
        try {
          sPop.upsertDevice({ id: 'dev_existing', tokenHash: mkHash('ex_tok'), login: 'alice-test', kind: 'client', deviceName: 'Gild iOS', createdAt: '2026-12-29T00:00:00Z', lastUsedAt: '2026-12-29T00:00:00Z', expiresAt: futureIso, revoked: false });
          assert.throws(() => {
            sPop.migrateLegacyDevices([
              { id: 'dev_c', tokenHash: mkHash('tA'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console' },
              { id: 'dev_c', tokenHash: mkHash('tB'), login: 'alice-test', kind: 'client', deviceName: 'Gild Web Console' },
            ]);
          });
          assert.equal(sPop.getMeta('legacy_devices_migrated'), '', 'conflicting duplicate on populated DB must not finalize migration');
        } finally { sPop.close(); }
      } finally { sMal.close(); await fs.rm(tmpMal, { recursive: true, force: true }); }
    } finally {
      sDup1.close(); sDup2.close();
      await fs.rm(tmpDup1, { recursive: true, force: true });
      await fs.rm(tmpDup2, { recursive: true, force: true });
    }
  } finally {
    await new Promise((r) => server.close(r));
    saasStore.close();
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(tmp2, { recursive: true, force: true });
  }
});

test('apps/web/app.js deferred-response behavioral test blocks stale mutateUser 401 and out-of-order startGithubLogin races', async () => {
  const vm = await import('node:vm');
  const src = await fs.readFile(new URL('../../../apps/web/app.js', import.meta.url), 'utf8');
  const mkEl = (id = '') => {
    const classes = new Set();
    const listeners = new Map();
    return {
      id, textContent: '', value: '', href: '', hidden: false, className: '', dataset: {},
      children: [],
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (x, f) => (f === undefined ? (classes.has(x) ? classes.delete(x) : classes.add(x)) : (f ? classes.add(x) : classes.delete(x))),
        contains: (x) => classes.has(x),
      },
      addEventListener: (ev, fn) => { (listeners.get(ev) || listeners.set(ev, []).get(ev)).push(fn); },
      emit: (ev, payload = { preventDefault() {} }) => (listeners.get(ev) || []).forEach((fn) => fn(payload)),
      setAttribute() {}, removeAttribute() {}, scrollIntoView() {},
      querySelector: () => null, querySelectorAll: () => [],
      append(...nodes) { this.children.push(...nodes); },
      appendChild(n) { this.children.push(n); return n; },
    };
  };
  const els = new Map();
  const getEl = (id) => (els.has(id) ? els.get(id) : (els.set(id, mkEl(id)), els.get(id)));
  const defer = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };
  const startCalls = [];
  const mutateCalls = [];
  const mutateSignals = [];
  let pendingLogoutDefer = null;
  let healthAuthorized = true;
  let healthLogin = 'admin-test';
  let logoutStatus = 200;
  let failAdminUsers = false;
  const mockFetch = (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('/api/health')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, authorized: healthAuthorized, isAdmin: healthAuthorized, accountLogin: healthAuthorized ? healthLogin : '' }) });
    }
    if (u.startsWith('/api/admin/users?')) {
      if (failAdminUsers) return Promise.resolve({ ok: false, status: 500, json: async () => ({ ok: false, error: 'admin load failed' }) });
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, users: [{ login: 'u1', status: 'pending' }, { login: 'u2', status: 'pending' }], counts: { pending: 2, approved: 0, revoked: 0, total: 2 } }) });
    }
    if (u.startsWith('/api/admin/users/approve')) {
      const d = defer(); mutateCalls.push(d); mutateSignals.push(opts?.signal || null); return d.promise;
    }
    if (u === '/api/auth/github/start') {
      const d = defer(); startCalls.push(d); return d.promise;
    }
    if (u === '/api/auth/github/poll') {
      healthAuthorized = true;
      healthLogin = 'admin-new';
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, status: 'authorized', isAdmin: true, login: 'admin-new' }) });
    }
    if (u === '/api/auth/logout') {
      if (logoutStatus === 200) healthAuthorized = false;
      if (pendingLogoutDefer) return pendingLogoutDefer.promise;
      return Promise.resolve({ ok: logoutStatus >= 200 && logoutStatus < 300, status: logoutStatus, json: async () => ({ ok: logoutStatus === 200 }) });
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  };
  const doc = {
    visibilityState: 'visible',
    getElementById: (id) => getEl(id),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => mkEl(),
    addEventListener() {},
  };
  const winListeners = new Map();
  const win = {
    location: { protocol: 'https:', origin: 'https://gild.example.test', pathname: '/' },
    addEventListener(ev, fn) { (winListeners.get(ev) || winListeners.set(ev, []).get(ev)).push(fn); },
    emit(ev) { (winListeners.get(ev) || []).forEach((fn) => fn()); },
    GILD_I18N: { t: (k) => k, getLang: () => 'en' },
  };
  const timers = [];
  const ctx = vm.createContext({
    window: win, document: doc, fetch: mockFetch, AbortController, URL, Promise,
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout() {},
    navigator: { clipboard: { writeText: async () => {} } },
  });
  vm.runInContext(src, ctx);
  await new Promise((r) => setTimeout(r, 20));

  // Race 1a: overlapping mutateUser clicks on u1 and u2 MUST NOT abort u1's POST!
  const approveBtn1 = getEl('admin-users-list').children[0]?.children[1]?.children[0];
  const approveBtn2 = getEl('admin-users-list').children[1]?.children[1]?.children[0];
  assert.ok(approveBtn1 && approveBtn2, 'admin approve buttons must render');
  approveBtn1.emit('click');
  approveBtn2.emit('click');
  assert.equal(mutateCalls.length, 2);
  assert.equal(mutateSignals[0]?.aborted, false, 'clicking second user must NOT abort first user mutation');
  mutateCalls[1].resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  await new Promise((r) => setTimeout(r, 10));

  // Race 1b: clicking Sign-In during pending logout MUST be ignored (0 start calls), and stale mutateUser 401 after re-login MUST NOT expire newer session!
  pendingLogoutDefer = defer();
  getEl('admin-logout-btn').emit('click');
  getEl('admin-gh-login-btn').emit('click');
  assert.equal(startCalls.length, 0, 'startGithubLogin must be blocked while logout is in flight');
  assert.equal(getEl('admin-gh-login-btn').disabled, true);
  pendingLogoutDefer.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  pendingLogoutDefer = null;
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(getEl('admin-gh-login-btn').disabled, false);

  getEl('admin-gh-login-btn').emit('click');
  startCalls.pop().resolve({ ok: true, status: 200, json: async () => ({ ok: true, flowId: 'flow_relogin', verifier: 'vr', userCode: 'RELG-0001', interval: 2 }) });
  await new Promise((r) => setTimeout(r, 15));
  await timers.pop()();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(getEl('admin-session-actions').classList.contains('is-hidden'), false, 'newer session must be active');
  mutateCalls[0].resolve({ ok: false, status: 401, json: async () => ({ ok: false }) });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(getEl('admin-session-actions').classList.contains('is-hidden'), false, 'stale mutateUser 401 must NOT expire newer authenticated session');

  // Race 2: out-of-order startGithubLogin (#1 resolves AFTER #2) MUST NOT overwrite #2's userCode!
  getEl('admin-gh-login-btn').emit('click');
  getEl('admin-gh-login-btn').emit('click');
  assert.equal(startCalls.length, 2);
  startCalls[1].resolve({ ok: true, status: 200, json: async () => ({ ok: true, flowId: 'flow_2', verifier: 'v2', userCode: 'NEW2-2222', interval: 5 }) });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(getEl('device-user-code').textContent, 'NEW2-2222');
  startCalls[0].resolve({ ok: true, status: 200, json: async () => ({ ok: true, flowId: 'flow_1', verifier: 'v1', userCode: 'OLD1-1111', interval: 5 }) });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(getEl('device-user-code').textContent, 'NEW2-2222', 'stale out-of-order startGithubLogin must NOT overwrite newer flow');

  // Race 3: Failed logout (503) preserves actual error text even after hydrateHealth -> loadAdminUsers succeeds!
  logoutStatus = 503;
  getEl('admin-logout-btn').emit('click');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(getEl('admin-feedback').textContent, 'adm.authCheckFailed', 'failed HTTP 503 logout must preserve error feedback across revalidation');

  // Race 4: Account switch A -> B on hydrateHealth advances sessionEpoch, synchronously clears A's rendered rows & counters when B's load fails, and A's delayed 401 does NOT expire B!
  const bApprove = getEl('admin-users-list').children[0]?.children[1]?.children[0];
  bApprove.emit('click');
  const staleSwitchMutate = mutateCalls[mutateCalls.length - 1];
  healthAuthorized = true;
  healthLogin = 'admin-account-b';
  failAdminUsers = true;
  win.emit('focus');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(getEl('admin-users-list').children.length, 0, 'identity switch A->B must synchronously clear prior admin rendered rows');
  assert.equal(getEl('cnt-pending').textContent, '0', 'identity switch A->B must reset prior admin counters');
  staleSwitchMutate.resolve({ ok: false, status: 401, json: async () => ({ ok: false }) });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(getEl('admin-session-actions').classList.contains('is-hidden'), false, 'account A delayed 401 must NOT expire switched account B');
});

test('SQLite expiry timestamps normalize to canonical UTC ISO across equivalent timezone offsets regardless of order', async () => {
  const mkHash = (raw) => crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  const t1 = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-exp-1-'));
  const t2 = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-exp-2-'));
  const s1 = createSaasStore(t1), s2 = createSaasStore(t2);
  try {
    const recUtc = { id: 'dev_eq', tokenHash: mkHash('eq_tok'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Web', expiresAt: '2028-01-01T00:00:00Z', revoked: false };
    const recKst = { ...recUtc, expiresAt: '2028-01-01T09:00:00+09:00' };
    s1.migrateLegacyDevices([recUtc, recKst]);
    s2.migrateLegacyDevices([recKst, recUtc]);
    assert.equal(s1.listDevices('alice-test')[0].expiresAt, '2028-01-01T00:00:00.000Z');
    assert.equal(s2.listDevices('alice-test')[0].expiresAt, '2028-01-01T00:00:00.000Z');

    // Direct upsertDevice with non-UTC offset also normalizes for lexicographical SQLite expiry checks
    s1.upsertDevice({ id: 'dev_tz', tokenHash: mkHash('tz_tok'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Web TZ', expiresAt: '2028-01-01T09:00:00+09:00', revoked: false });
    assert.equal(s1.findActiveDeviceByHash(mkHash('tz_tok'), '2027-12-31T23:59:59.000Z')?.expiresAt, '2028-01-01T00:00:00.000Z');
    assert.equal(s1.findActiveDeviceByHash(mkHash('tz_tok'), '2028-01-01T00:00:00.000Z'), null);

    // Malformed non-empty expiry MUST fail closed (treated as expired), while empty string stays non-expiring; pruneExpiredDevices normalizes non-UTC nowIso
    s1.upsertDevice({ id: 'dev_bad_exp', tokenHash: mkHash('bad_exp'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Bad', expiresAt: 'not-a-date', revoked: false });
    s1.upsertDevice({ id: 'dev_no_exp', tokenHash: mkHash('no_exp'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Forever', expiresAt: '', revoked: false });
    s1.upsertDevice({ id: 'dev_01z', tokenHash: mkHash('tok_01z'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Later', expiresAt: '2028-01-01T01:00:00Z', revoked: false });
    assert.equal(s1.findActiveDeviceByHash(mkHash('bad_exp'), '2026-01-01T00:00:00.000Z'), null, 'malformed non-empty expiresAt must fail closed');
    assert.ok(s1.findActiveDeviceByHash(mkHash('no_exp'), '2035-01-01T00:00:00.000Z'), 'empty expiresAt must remain non-expiring');
    assert.equal(s1.pruneExpiredDevices('2028-01-01T09:00:00+09:00'), 1, '09:00+09:00 (=00:00Z) must prune 00:00Z dev_eq but NOT 01:00Z dev_01z');
    assert.ok(s1.findActiveDeviceByHash(mkHash('tok_01z'), '2028-01-01T00:30:00.000Z'), 'dev_01z must remain active at 00:30Z');

    // Whitespace-only & calendar-rollover expiries MUST fail closed (treated as expired), and JSON fallback enforces expiry too
    s1.upsertDevice({ id: 'dev_ws_exp', tokenHash: mkHash('ws_exp'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'WS', expiresAt: '   ', revoked: false });
    s1.upsertDevice({ id: 'dev_roll_exp', tokenHash: mkHash('roll_exp'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Roll', expiresAt: '2030-02-30T00:00:00Z', revoked: false });
    assert.equal(s1.findActiveDeviceByHash(mkHash('ws_exp'), '2026-01-01T00:00:00.000Z'), null, 'whitespace-only expiresAt must fail closed');
    assert.equal(s1.findActiveDeviceByHash(mkHash('roll_exp'), '2026-01-01T00:00:00.000Z'), null, 'calendar-rollover expiresAt must fail closed');

    const tmpJson = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-json-exp-'));
    try {
      await fs.writeFile(path.join(tmpJson, 'devices.json'), JSON.stringify({
        devices: [
          { id: 'j_exp', tokenHash: mkHash('j_exp_tok'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Web', expiresAt: '2020-01-01T00:00:00Z', revoked: false },
          { id: 'j_ok', tokenHash: mkHash('j_ok_tok'), login: 'alice-test', kind: 'client', clientType: 'browser', isBrowser: true, deviceName: 'Web', expiresAt: '2030-01-01T00:00:00Z', revoked: false },
        ],
      }));
      const ghJson = createGithubAuth({ dataDir: tmpJson, clientId: 'Iv23liJsonTest', allowedUsers: 'alice-test', saasStore: null });
      assert.equal(await ghJson.verifyDeviceToken('j_exp_tok'), null, 'JSON fallback verifyDeviceToken must enforce expiry');
      assert.equal(await ghJson.resolveTokenDevice('j_exp_tok'), null, 'JSON fallback resolveTokenDevice must enforce expiry');
      assert.equal((await ghJson.listDevices('', 'alice-test')).some((d) => d.id === 'j_exp'), false, 'JSON fallback listDevices must omit expired device');
      assert.ok(await ghJson.verifyDeviceToken('j_ok_tok'));
    } finally { await fs.rm(tmpJson, { recursive: true, force: true }); }
  } finally {
    s1.close();
    s2.close();
    await fs.rm(t1, { recursive: true, force: true });
    await fs.rm(t2, { recursive: true, force: true });
  }
});
