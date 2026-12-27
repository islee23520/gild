import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startHostAgent } from '../host/gild-host.mjs';
import { computeSafetyCode, decryptEnvelope, encryptEnvelope, generateE2eeKeyPair } from '../server/e2ee.mjs';
import { createGithubAuth } from '../server/github-auth.mjs';
import { startServer } from '../server/index.mjs';
import { createSaasGuard } from '../server/saas-guard.mjs';
import { handleSiteRequest } from '../server/site-routes.mjs';
import { createSaasStore, isSqliteAvailable } from '../server/saas-store.mjs';

const mkFetchMock = (loginRef) => async (url) => {
  const u = String(url);
  if (u.includes('/login/device/code')) {
    return {
      ok: true,
      json: async () => ({
        device_code: `dc_${loginRef.current}`,
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        interval: 1,
        expires_in: 600,
      }),
    };
  }
  if (u.includes('/login/oauth/access_token')) {
    return { ok: true, json: async () => ({ access_token: `gho_${loginRef.current}` }) };
  }
  if (u.includes('api.github.com/user')) {
    return { ok: true, json: async () => ({ login: loginRef.current }) };
  }
  throw new Error(`unexpected fetch: ${u}`);
};

const mkFakeBridge = (tag) => ({
  listMachines: async () => [{ name: null, label: tag, status: 'ready' }],
  listTerminals: async () => [{ address: 't1', name: 'agy', workspace: tag, provider: 'agy', status: 'idle', isAgent: true }],
  getDori: async () => null,
  fetchDoriFeed: async () => ({ turns: [], waiting: false }),
  fetchChat: async () => ({ turns: [{ role: 'agent', text: `secret-from-${tag}` }], raw: '' }),
  fetchSidePanels: async () => ({ git: {}, dag: {}, diff: [], config: [], slash: [], files: [] }),
  sendMessage: async () => ({ ok: true }),
});

test('E2EE X25519 + AES-256-GCM encrypts/decrypts and rejects tampering or wrong hostId', () => {
  const host = generateE2eeKeyPair();
  const mobile = generateE2eeKeyPair();
  assert.match(computeSafetyCode(host.pub), /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  assert.equal(computeSafetyCode(host.pub), computeSafetyCode(host.pub));

  const env = encryptEnvelope({
    myPriv: mobile.priv,
    myPub: mobile.pub,
    peerPub: host.pub,
    hostId: 'host-alpha',
    plaintext: JSON.stringify({ method: 'GET', path: '/api/state' }),
    aad: 'rpc_req',
  });
  assert.equal(env.e2ee, 'v1');
  assert.equal(env.ct.includes('/api/state'), false);

  const plain = decryptEnvelope({ myPriv: host.priv, hostId: 'host-alpha', envelope: env, aad: 'rpc_req' });
  assert.deepEqual(JSON.parse(plain), { method: 'GET', path: '/api/state' });

  // Wrong hostId or tampered ciphertext must throw
  assert.throws(() => decryptEnvelope({ myPriv: host.priv, hostId: 'host-beta', envelope: env, aad: 'rpc_req' }));
  const flipped = `${env.ct[0] === 'A' ? 'B' : 'A'}${env.ct.slice(1)}`;
  assert.throws(() => decryptEnvelope({ myPriv: host.priv, hostId: 'host-alpha', envelope: { ...env, ct: flipped }, aad: 'rpc_req' }));
});

test('Invite-gated SaaS relay: pending request -> admin approve -> E2EE host tunnel -> admin revoke & rate-limits', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-saas-'));
  const loginRef = { current: 'owner-admin' };
  const saasStore = createSaasStore(tmpDir);
  const saasGuard = createSaasGuard({
    saasRelayOnly: true,
    maxAuthPerMin: 30,
    maxApiPerMin: 120,
    maxHostsPerUser: 1,
  });
  const ghAuth = createGithubAuth({
    dataDir: tmpDir,
    clientId: 'Iv23liTestSaas1234',
    allowedUsers: 'owner-admin',
    adminLogins: 'owner-admin',
    multiTenant: true,
    publicSignup: false,
    saasRelayOnly: true,
    saasStore,
    fetchFn: mkFetchMock(loginRef),
  });

  const server = await startServer({
    host: '127.0.0.1',
    port: 0,
    bridge: mkFakeBridge('SHOULD-NEVER-LEAK'),
    dataDir: tmpDir,
    authToken: '',
    githubAuth: ghAuth,
    saasGuard,
    saasStore,
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let friendHost = null;

  try {
    // 1. Health advertises SaaS relay-only, invite-gated, E2EE supported + Site & One-Shot Installers served
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.saasRelayOnly, true);
    assert.equal(health.inviteGated, true);
    assert.equal(health.e2eeSupported, true);

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Gild') && html.includes('teammate-sora.png'));

    const shRes = await fetch(`${baseUrl}/install.sh`);
    assert.equal(shRes.status, 200);
    const sh = await shRes.text();
    assert.ok(sh.includes('gild-host.tgz') && !sh.includes('{{RELAY_URL}}'));

    const psRes = await fetch(`${baseUrl}/install.ps1`);
    assert.equal(psRes.status, 200);
    const ps = await psRes.text();
    assert.ok(ps.includes('gild-host.tgz') && !ps.includes('{{RELAY_URL}}'));

    const tgzRes = await fetch(`${baseUrl}/download/gild-host.tgz`);
    assert.equal(tgzRes.status, 200);
    assert.ok((await tgzRes.arrayBuffer()).byteLength > 2000);

    const doDeviceLogin = async (login, kind = 'client') => {
      loginRef.current = login;
      const st = await (await fetch(`${baseUrl}/api/auth/github/start`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deviceName: `${login}-${kind}`, kind }),
      })).json();
      const pollRes = await fetch(`${baseUrl}/api/auth/github/poll`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ flowId: st.flowId, verifier: st.verifier, deviceName: `${login}-${kind}` }),
      });
      return { status: pollRes.status, body: await pollRes.json() };
    };

    // 2. Owner logs in; even owner cannot access local bridge in saasRelayOnly mode
    const adminLogin = await doDeviceLogin('owner-admin', 'client');
    assert.equal(adminLogin.status, 200);
    const adminTok = adminLogin.body.token;
    const ownerState = await (await fetch(`${baseUrl}/api/state`, { headers: { authorization: `Bearer ${adminTok}` } })).json();
    assert.equal(ownerState.hostConnected, false);
    assert.deepEqual(ownerState.machines, []);

    // 3. Unapproved friend attempts login -> auto-creates pending access request (403 approval_pending)
    const pendingAttempt = await doDeviceLogin('friend-bob', 'client');
    assert.equal(pendingAttempt.status, 403);
    assert.equal(pendingAttempt.body.status, 'approval_pending');

    // 4. Admin lists pending requests and approves friend-bob
    const listPending = await (await fetch(`${baseUrl}/api/admin/users?status=pending`, {
      headers: { authorization: `Bearer ${adminTok}` },
    })).json();
    assert.equal(listPending.users.some((u) => u.login === 'friend-bob'), true);

    const approveRes = await (await fetch(`${baseUrl}/api/admin/users/approve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminTok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ login: 'friend-bob', note: 'trusted beta friend' }),
    })).json();
    assert.equal(approveRes.ok, true);
    assert.equal(approveRes.status, 'approved');

    // 5. Approved friend logs in (client + host) and cannot access admin routes
    const bobClient = await doDeviceLogin('friend-bob', 'client');
    assert.equal(bobClient.status, 200);
    const bobTok = bobClient.body.token;
    const bobHostAuth = await doDeviceLogin('friend-bob', 'host');
    assert.equal(bobHostAuth.status, 200);
    const nonAdmin = await fetch(`${baseUrl}/api/admin/users`, { headers: { authorization: `Bearer ${bobTok}` } });
    assert.equal(nonAdmin.status, 403);

    // 6. Friend pairs their own host with E2EE keypair and executes E2EE RPC opaquely through relay
    const pairRes = await (await fetch(`${baseUrl}/api/hosts/pairing-code`, {
      method: 'POST', headers: { authorization: `Bearer ${bobTok}`, 'content-type': 'application/json' }, body: '{}',
    })).json();
    assert.equal(pairRes.ok, true);

    const bobHostKeys = generateE2eeKeyPair();
    const bobHostDir = path.join(tmpDir, 'bob-host');
    let connectedPromiseResolve;
    const connectedPromise = new Promise((r) => { connectedPromiseResolve = r; });
    friendHost = await startHostAgent({
      hubUrl: baseUrl,
      token: bobHostAuth.body.token,
      hostId: 'bob-macbook',
      hostLabel: 'Bob Mac',
      bridge: mkFakeBridge('bob-private-workspace'),
      configDir: bobHostDir,
      dataDir: path.join(bobHostDir, 'data'),
      pairingCode: pairRes.code,
      e2eeKeyPair: bobHostKeys,
      execFn: async () => ({ code: 0, stdout: 'hc 1.0.0\n' }),
      onConnected: (m) => { if (m.trusted) connectedPromiseResolve(); },
      autoReconnect: false,
    });
    await connectedPromise;

    const hostsRes = await (await fetch(`${baseUrl}/api/hosts`, { headers: { authorization: `Bearer ${bobTok}` } })).json();
    assert.equal(hostsRes.hosts.length, 1);
    assert.equal(hostsRes.hosts[0].e2eePubKey, bobHostKeys.pub);
    assert.equal(hostsRes.hosts[0].e2eeSafetyCode, computeSafetyCode(bobHostKeys.pub));

    // Client encrypts RPC request for Bob's host; relay cannot read plaintext
    const mobileKeys = generateE2eeKeyPair();
    const reqEnv = encryptEnvelope({
      myPriv: mobileKeys.priv,
      myPub: mobileKeys.pub,
      peerPub: bobHostKeys.pub,
      hostId: 'bob-macbook',
      plaintext: JSON.stringify({ method: 'GET', path: '/api/state' }),
      aad: 'rpc_req',
    });
    const e2eeRes = await (await fetch(`${baseUrl}/api/e2ee/rpc`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bobTok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ hostId: 'bob-macbook', e2ee: reqEnv }),
    })).json();
    assert.equal(e2eeRes.ok, true);
    assert.equal(JSON.stringify(e2eeRes).includes('bob-private-workspace'), false);
    const decrypted = JSON.parse(decryptEnvelope({ myPriv: mobileKeys.priv, hostId: 'bob-macbook', envelope: e2eeRes.e2ee, aad: 'rpc_res' }));
    assert.equal(decrypted.status, 200);
    const decState = JSON.parse(decrypted.body);
    assert.equal(decState.machines[0].label, 'bob-private-workspace');

    // 7. Admin revokes friend-bob -> active tokens become 401 AND host tunnel disconnects immediately
    const revokeRes = await (await fetch(`${baseUrl}/api/admin/users/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminTok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ login: 'friend-bob', note: 'beta ended' }),
    })).json();
    assert.equal(revokeRes.ok, true);
    assert.equal(revokeRes.disconnectedHosts, 1);
    assert.ok(revokeRes.revokedTokens >= 2);

    const afterRevoke = await fetch(`${baseUrl}/api/state`, { headers: { authorization: `Bearer ${bobTok}` } });
    assert.equal(afterRevoke.status, 401);

    // 8. Web GitHub login sets HttpOnly cookie, auto-recognizes Admin, enforces CSRF header on mutations, and clears on logout
    loginRef.current = 'owner-admin';
    const webStart = await (await fetch(`${baseUrl}/api/auth/github/start`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceName: 'Gild Web Console', kind: 'client' }),
    })).json();
    const webPollRes = await fetch(`${baseUrl}/api/auth/github/poll`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ flowId: webStart.flowId, verifier: webStart.verifier, deviceName: 'Gild Web Console', setCookie: true }),
    });
    const setCookie = webPollRes.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('gild_session=') && setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Lax'));
    const webPoll = await webPollRes.json();
    assert.equal(webPoll.ok, true);
    assert.equal(webPoll.isAdmin, true);
    assert.equal(webPoll.token, undefined);

    const cookieVal = setCookie.split(';')[0];
    const webHealth = await (await fetch(`${baseUrl}/api/health`, { headers: { cookie: cookieVal } })).json();
    assert.equal(webHealth.authorized, true);
    assert.equal(webHealth.isAdmin, true);
    assert.equal(webHealth.accountLogin, 'owner-admin');

    const webAdminUsers = await (await fetch(`${baseUrl}/api/admin/users`, { headers: { cookie: cookieVal } })).json();
    assert.equal(webAdminUsers.ok, true);
    assert.ok(webAdminUsers.counts && webAdminUsers.counts.total >= 1);

    // Cookie mutation without X-Requested-With is blocked (CSRF guard)
    const csrfBlocked = await fetch(`${baseUrl}/api/admin/users/approve`, {
      method: 'POST', headers: { cookie: cookieVal, 'content-type': 'application/json' },
      body: JSON.stringify({ login: 'friend-bob' }),
    });
    assert.equal(csrfBlocked.status, 401);

    // Cookie mutation WITH X-Requested-With: gild-web succeeds
    const csrfOk = await (await fetch(`${baseUrl}/api/admin/users/approve`, {
      method: 'POST', headers: { cookie: cookieVal, 'content-type': 'application/json', 'x-requested-with': 'gild-web' },
      body: JSON.stringify({ login: 'friend-bob', note: 'approved via web' }),
    })).json();
    assert.equal(csrfOk.ok, true);

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST', headers: { cookie: cookieVal, 'x-requested-with': 'gild-web' },
    });
    assert.equal(logoutRes.status, 200);
    assert.ok((logoutRes.headers.get('set-cookie') || '').includes('Max-Age=0'));
    const afterLogout = await (await fetch(`${baseUrl}/api/health`, { headers: { cookie: cookieVal } })).json();
    assert.equal(afterLogout.authorized, false);
    assert.equal(afterLogout.isAdmin, false);

    if (isSqliteAvailable()) {
      const audit = await (await fetch(`${baseUrl}/api/admin/audit`, { headers: { authorization: `Bearer ${adminTok}` } })).json();
      assert.ok(audit.events.some((e) => e.event_type === 'access_approved'));
      assert.ok(audit.events.some((e) => e.event_type === 'access_revoked'));
    }
  } finally {
    await friendHost?.stop();
    await new Promise((r) => server.close(r));
    saasStore?.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('SaasGuard enforces auth/API rate limits and per-user host/PTY quotas', () => {
  const g = createSaasGuard({ maxAuthPerMin: 2, maxApiPerMin: 3, maxHostsPerUser: 2, maxPtysPerUser: 1 });
  const fakeReq = { headers: {}, socket: { remoteAddress: '203.0.113.10' } };
  assert.equal(g.checkAuthRate(fakeReq, 1000).ok, true);
  assert.equal(g.checkAuthRate(fakeReq, 1001).ok, true);
  const blocked = g.checkAuthRate(fakeReq, 1002);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterSec >= 1);

  assert.equal(g.checkHostQuota('alice', 1, false).ok, true);
  assert.equal(g.checkHostQuota('alice', 2, false).ok, false);
  assert.equal(g.checkHostQuota('alice', 2, true).ok, true);
  assert.equal(g.checkPtyQuota('alice', 0).ok, true);
  assert.equal(g.checkPtyQuota('alice', 1).ok, false);
});

test('site-routes injects content-hash cache busting for CSS/JS and redirects bare basePath', async () => {
  const capture = async (url, pathname, opts = {}) => {
    let status = 0;
    let headers = {};
    let body = '';
    const res = {
      writeHead(code, hdrs) { status = code; headers = hdrs || {}; },
      end(chunk) { body = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || ''); },
    };
    const handled = await handleSiteRequest({ method: 'GET', url, headers: {} }, res, pathname, opts);
    return { handled, status, headers, body };
  };

  const home = await capture('/', '/');
  assert.equal(home.handled, true);
  assert.equal(home.status, 200);
  assert.match(home.headers['cache-control'] || '', /no-store/);
  const cssMatch = home.body.match(/href="style\.css\?v=([0-9a-f]{8})"/);
  const jsMatch = home.body.match(/src="app\.js\?v=([0-9a-f]{8})"/);
  assert.ok(cssMatch, 'index.html should inject 8-hex hash on style.css');
  assert.ok(jsMatch, 'index.html should inject 8-hex hash on app.js');

  const cssRes = await capture(`/style.css?v=${cssMatch[1]}`, '/style.css');
  assert.equal(cssRes.status, 200);
  assert.match(cssRes.headers['cache-control'] || '', /immutable/);
  assert.ok(cssRes.body.includes('.preview-stage'));

  const redir = await capture('/gild-relay', '/', { basePath: '/gild-relay' });
  assert.equal(redir.handled, true);
  assert.equal(redir.status, 302);
  assert.equal(redir.headers.location, '/gild-relay/');
});

test('relay serves /gild-relay primary and preserves /gonow-relay legacy alias on HTTP & WS upgrade', async () => {
  const net = await import('node:net');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-relay-alias-'));
  const saasStore = createSaasStore(tmpDir);
  const server = await startServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: tmpDir,
    authToken: 'tok_alias',
    basePath: '/gild-relay',
    saasStore,
  });
  try {
    const port = server.address().port;
    const primaryRes = await fetch(`http://127.0.0.1:${port}/gild-relay/api/health`);
    assert.equal(primaryRes.status, 200);
    const primaryJson = await primaryRes.json();
    assert.equal(primaryJson.e2eeVersion, 'gild-e2ee-v2');

    const legacyRes = await fetch(`http://127.0.0.1:${port}/gonow-relay/api/health`);
    assert.equal(legacyRes.status, 200);
    const legacyJson = await legacyRes.json();
    assert.equal(legacyJson.e2eeVersion, 'gild-e2ee-v2');

    const wsStatus = await new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(
          'GET /gonow-relay/api/pty/ws?address=t1 HTTP/1.1\r\n' +
          `Host: 127.0.0.1:${port}\r\n` +
          'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
          'Sec-WebSocket-Version: 13\r\n\r\n',
        );
      });
      let buf = '';
      sock.on('data', (d) => {
        buf += d.toString('utf8');
        const m = buf.match(/^HTTP\/1\.1 (\d{3})/);
        if (m) { sock.destroy(); resolve(Number(m[1])); }
      });
      sock.on('error', reject);
    });
    assert.equal(wsStatus, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    saasStore?.close?.();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
