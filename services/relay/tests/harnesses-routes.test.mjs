import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { createRouter } from '../server/routes.mjs';
import { computeQuotaPace, enrichHarnessQuotaPace } from '../server/harness-routes.mjs';

const reqJson = (port, reqPath, { method = 'GET', body = null, token = 'secret-tok' } = {}) =>
  new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch {}
          resolve({ status: res.statusCode, json, raw });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });

test('harnesses routes: status schemaVersion=1, allowlisted login PTY spawn, injection rejection & install/update actions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-harnesses-'));
  const execCalls = [];
  const launched = [];

  const mockBridge = {
    async listMachines() { return [{ name: 'node-b', online: true }]; },
    async listTerminals() { return []; },
    async launchAgent({ machine, cwd, argv }) {
      launched.push({ machine, cwd, argv });
      return { code: 0, address: `${machine || 'local'}/t91`, stdout: '', stderr: '' };
    },
  };

  const mockExec = async (bin, args) => {
    execCalls.push([bin, ...args]);
    if (args[0] === 'harnesses' && args[1] === 'status') {
      return {
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          schemaVersion: 1,
          checkedAt: 1798703500,
          machines: [
            {
              machine: 'local',
              os: 'unix',
              state: 'connected',
              harnesses: {
                agy: { installed: true, version: '1.x', latest: null, updateAvailable: false, authReady: true, authMethod: 'oauth', disabled: false, usable: true, reason: 'ready', loginCommand: ['agy', 'login'], updateCommand: null, installCommand: null },
                grok: { installed: true, version: '1.0.70', latest: '1.0.122', updateAvailable: true, authReady: false, authMethod: 'none', disabled: false, usable: false, reason: 'auth marker missing', loginCommand: ['grok', 'login'], remoteLoginCommand: ['grok', 'login', '--device-auth'], updateCommand: ['grok', 'update'], installCommand: null },
                codex: { installed: false, version: null, latest: null, updateAvailable: false, authReady: false, authMethod: 'none', disabled: false, usable: false, reason: 'not installed', loginCommand: ['codex', 'login'], updateCommand: null, installCommand: 'npm install -g @openai/codex' },
              },
            },
          ],
        }),
        stderr: '',
      };
    }
    if (args[0] === 'harnesses' && (args[1] === 'install' || args[1] === 'update')) {
      return { code: 0, stdout: JSON.stringify({ ok: true, tool: args[2], action: args[1] }), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };

  const router = createRouter({
    bridge: mockBridge,
    dataDir: tmpDir,
    authToken: 'secret-tok',
    harnessExecFn: mockExec,
  });
  const server = http.createServer(router);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    // 1. GET /api/harnesses/status -> returns schemaVersion 1 payload
    const st = await reqJson(port, '/api/harnesses/status');
    assert.equal(st.status, 200);
    assert.equal(st.json.ok, true);
    assert.equal(st.json.schemaVersion, 1);
    assert.equal(st.json.machines.length, 1);
    assert.equal(st.json.machines[0].harnesses.grok.authReady, false);

    // 2. Refresh passes --refresh flag
    const stRef = await reqJson(port, '/api/harnesses/status?refresh=1');
    assert.equal(stRef.status, 200);
    assert.equal(execCalls.some((c) => c.includes('--refresh')), true);

    // 3. POST /api/harnesses/login remote grok uses --device-auth allowlisted command & extracts authUrl/deviceCode
    mockBridge.readScreen = async () => 'Visit https://accounts.x.ai/device and enter code XAI7-9921\n';
    const loginRes = await reqJson(port, '/api/harnesses/login', {
      method: 'POST',
      body: { machine: 'node-b', tool: 'grok' },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.json.ok, true);
    assert.equal(loginRes.json.address, 'node-b/t91');
    assert.equal(loginRes.json.authUrl, 'https://accounts.x.ai/device');
    assert.equal(loginRes.json.deviceCode, 'XAI7-9921');
    assert.deepEqual(loginRes.json.command, ['grok', 'login', '--device-auth']);
    assert.deepEqual(launched[0], { machine: 'node-b', cwd: '', argv: ['grok', 'login', '--device-auth'] });

    // 4. Reject disallowed command / shell injection / unknown tool
    const badCmd = await reqJson(port, '/api/harnesses/login', {
      method: 'POST',
      body: { machine: 'local', tool: 'grok', command: ['grok', 'login', '; rm -rf /'] },
    });
    assert.equal(badCmd.status, 400);
    const badTool = await reqJson(port, '/api/harnesses/login', {
      method: 'POST',
      body: { machine: 'local', tool: 'bash' },
    });
    assert.equal(badTool.status, 400);

    // 5. POST /api/harnesses/action install codex on node-b (and reject removed gemini CLI)
    const inst = await reqJson(port, '/api/harnesses/action', {
      method: 'POST',
      body: { machine: 'node-b', tool: 'codex', action: 'install' },
    });
    assert.equal(inst.status, 200);
    assert.equal(inst.json.ok, true);
    assert.equal(execCalls.some((c) => c.includes('install') && c.includes('codex') && c.includes('--on') && c.includes('node-b')), true);
    const badGem = await reqJson(port, '/api/harnesses/action', {
      method: 'POST',
      body: { machine: 'node-b', tool: 'gemini', action: 'install' },
    });
    assert.equal(badGem.status, 400);
  } finally {
    await new Promise((r) => server.close(r));
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
});

test('computeQuotaPace: exhausted, lasts-before-reset, critical/warn ETA, and fallback thresholds', () => {
  const nowMs = 1_800_000_000_000;
  const H = 3_600_000;

  // 1. Exhausted (usedPct >= 100)
  assert.deepEqual(
    computeQuotaPace({ usedPct: 100, windowHours: 5, resetAtMs: nowMs + 2 * H, nowMs }),
    { exhausted: true, lasts: false, etaHours: 0, paceStatus: 'critical' },
  );

  // 2. Lasts before reset (safe): 40% used over 3h elapsed (2h until reset) -> burn 13.33%/h, ETA 4.5h >= 2h
  assert.deepEqual(
    computeQuotaPace({ usedPct: 40, windowHours: 5, resetAtMs: nowMs + 2 * H, nowMs }),
    {
      exhausted: false,
      lasts: true,
      etaHours: 4.5,
      hoursUntilReset: 2,
      burnRatePerHour: 13.33,
      paceStatus: 'safe',
    },
  );

  // 3. Critical ETA (<= 2h, won't last): 60% used over 2h elapsed (3h until reset) -> burn 30%/h, ETA 1.3h
  assert.deepEqual(
    computeQuotaPace({ usedPct: 60, windowHours: 5, resetAtMs: nowMs + 3 * H, nowMs }),
    {
      exhausted: false,
      lasts: false,
      etaHours: 1.3,
      hoursUntilReset: 3,
      burnRatePerHour: 30,
      paceStatus: 'critical',
    },
  );

  // 4. Warn ETA (> 2h, won't last): 50% used over 48h elapsed (120h until reset) -> burn 1.04%/h, ETA 48h
  assert.deepEqual(
    computeQuotaPace({ usedPct: 50, windowHours: 168, resetAtMs: nowMs + 120 * H, nowMs }),
    {
      exhausted: false,
      lasts: false,
      etaHours: 48,
      hoursUntilReset: 120,
      burnRatePerHour: 1.04,
      paceStatus: 'warn',
    },
  );

  // 5. Fallback when resetAtMs absent or elapsed < 0.25h
  assert.deepEqual(
    computeQuotaPace({ usedPct: 92, windowHours: 5, nowMs }),
    { exhausted: false, lasts: false, etaHours: null, hoursUntilReset: null, paceStatus: 'critical' },
  );
  assert.deepEqual(
    computeQuotaPace({ usedPct: 78, windowHours: 5, resetAtMs: nowMs + 4.9 * H, nowMs }),
    { exhausted: false, lasts: true, etaHours: null, hoursUntilReset: 4.9, paceStatus: 'warn' },
  );
  assert.deepEqual(
    computeQuotaPace({ usedPct: 20, windowHours: 5, nowMs }),
    { exhausted: false, lasts: true, etaHours: null, hoursUntilReset: null, paceStatus: 'safe' },
  );
});

test('GET /api/harnesses/status enriches optional quota fields with pace non-destructively', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-harnesses-pace-'));
  const H = 3_600_000;
  const nowMs = Date.now();

  const rawPayload = {
    ok: true,
    schemaVersion: 1,
    checkedAt: Math.floor(nowMs / 1000),
    machines: [
      {
        machine: 'local',
        os: 'unix',
        state: 'connected',
        harnesses: {
          agy: { installed: true, authReady: true, disabled: false, usable: true },
          codex: {
            installed: true,
            authReady: true,
            disabled: false,
            usable: true,
            quota: {
              pct5h: 60,
              reset5hAt: nowMs + 3 * H,
              pct7d: 47,
              reset7dAt: nowMs + 72 * H,
            },
          },
          claude: {
            installed: true,
            authReady: true,
            disabled: false,
            usable: true,
            quotaPct5h: 40,
            reset5hAt: nowMs + 2 * H,
          },
        },
      },
    ],
  };

  // Direct unit check: enrichHarnessQuotaPace is non-destructive
  const enrichedDirect = enrichHarnessQuotaPace(rawPayload, nowMs);
  assert.equal('pace' in rawPayload.machines[0].harnesses.codex, false);
  assert.equal('pace' in enrichedDirect.machines[0].harnesses.agy, false);
  assert.equal(enrichedDirect.machines[0].harnesses.codex.pace.summaryStatus, 'critical');
  assert.equal(enrichedDirect.machines[0].harnesses.codex.pace.window5h.etaHours, 1.3);
  assert.equal(enrichedDirect.machines[0].harnesses.codex.pace.window7d.lasts, true);
  assert.equal(enrichedDirect.machines[0].harnesses.claude.pace.summaryStatus, 'safe');
  assert.equal(enrichedDirect.machines[0].harnesses.claude.pace.window7d, null);

  // Route integration check via GET /api/harnesses/status
  const mockBridge = {
    async listMachines() { return []; },
    async listTerminals() { return []; },
  };
  const mockExec = async (_bin, args) => {
    if (args[0] === 'harnesses' && args[1] === 'status') {
      return { code: 0, stdout: JSON.stringify(rawPayload), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };

  const router = createRouter({
    bridge: mockBridge,
    dataDir: tmpDir,
    authToken: 'secret-tok',
    harnessExecFn: mockExec,
  });
  const server = http.createServer(router);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    const st = await reqJson(port, '/api/harnesses/status');
    assert.equal(st.status, 200);
    assert.equal(st.json.schemaVersion, 1);
    const harnesses = st.json.machines[0].harnesses;
    assert.equal('pace' in harnesses.agy, false);
    assert.equal(harnesses.codex.pace.summaryStatus, 'critical');
    assert.equal(harnesses.codex.pace.window5h.paceStatus, 'critical');
    assert.equal(harnesses.codex.pace.window5h.lasts, false);
    assert.equal(harnesses.codex.pace.window7d.paceStatus, 'safe');
    assert.equal(harnesses.codex.pace.window7d.lasts, true);
    assert.equal(harnesses.claude.pace.summaryStatus, 'safe');
    assert.equal(harnesses.claude.pace.window5h.lasts, true);
    assert.equal(harnesses.claude.pace.window7d, null);
  } finally {
    await new Promise((r) => server.close(r));
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
});

test('GET /api/harnesses/status preserves partial fleet machines on non-zero exit and honors fleet=0', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-harnesses-partial-'));
  const seenArgs = [];
  const mockExec = async (_bin, args) => {
    seenArgs.push(args);
    if (args.includes('--fleet')) {
      return {
        code: 1,
        stdout: JSON.stringify({
          ok: false,
          schemaVersion: 1,
          checkedAt: 1798705600,
          machines: [
            { machine: 'local', os: 'unix', state: 'connected', harnesses: { codex: { installed: true, authReady: true } } },
            { machine: 'peer-offline', os: 'unix', state: 'error', error: 'unreachable', harnesses: {} },
          ],
        }),
        stderr: '',
      };
    }
    return {
      code: 0,
      stdout: JSON.stringify({
        ok: true,
        schemaVersion: 1,
        checkedAt: 1798705601,
        machines: [
          { machine: 'local', os: 'unix', state: 'connected', harnesses: { codex: { installed: true, authReady: true } } },
        ],
      }),
      stderr: '',
    };
  };

  const router = createRouter({
    bridge: { async listMachines() { return []; }, async listTerminals() { return []; } },
    dataDir: tmpDir,
    authToken: 'secret-tok',
    harnessExecFn: mockExec,
  });
  const server = http.createServer(router);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const fleetRes = await reqJson(port, '/api/harnesses/status');
    assert.equal(fleetRes.status, 200);
    assert.equal(fleetRes.json.ok, true);
    assert.equal(fleetRes.json.partial, true);
    assert.equal(fleetRes.json.machines.length, 2);
    assert.equal(fleetRes.json.machines[0].harnesses.codex.authReady, true);

    const localRes = await reqJson(port, '/api/harnesses/status?fleet=0');
    assert.equal(localRes.status, 200);
    assert.equal(localRes.json.ok, true);
    assert.equal(localRes.json.partial, undefined);
    assert.equal(localRes.json.machines.length, 1);
    assert.equal(seenArgs.some((a) => !a.includes('--fleet')), true);
  } finally {
    await new Promise((r) => server.close(r));
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
});

test('computeQuotaPace compares unrounded ETA before rounding and enrichHarnessQuotaPace strips non-semver versions', () => {
  const nowMs = 1_800_000_000_000;
  const H = 3_600_000;
  // 80.5% used over 4h elapsed (1h remaining) -> raw ETA = 19.5 / 20.125 = 0.9689h < 1.0h -> must NOT be safe!
  const edge = computeQuotaPace({ usedPct: 80.5, windowHours: 5, resetAtMs: nowMs + 1 * H, nowMs });
  assert.equal(edge.lasts, false);
  assert.equal(edge.paceStatus, 'critical');

  const cleaned = enrichHarnessQuotaPace({
    ok: true,
    schemaVersion: 1,
    machines: [
      {
        machine: 'node-mac',
        state: 'connected',
        harnesses: {
          gemini: { installed: true, version: 'env: node: No such file or directory', latest: '0.74.1' },
          codex: { installed: true, version: 'v0.180.0', latest: '0.180.0' },
        },
      },
    ],
  }, nowMs);
  assert.equal(cleaned.machines[0].harnesses.gemini.version, null);
  assert.equal(cleaned.machines[0].harnesses.gemini.latest, '0.74.1');
  assert.equal(cleaned.machines[0].harnesses.codex.version, '0.180.0');
});
