import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  ALLOWED_HANDOFF_PROVIDERS,
  buildHandoffPrompt,
  classifyAgentRadar,
  createSessionHandoffHandler,
  extractScreenSummary,
} from '../server/session-handoff.mjs';

const startHandlerServer = async (handler) => {
  const readBodyJson = (req) => new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
  const sendJson = (res, status, body) => {
    const raw = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(raw);
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const handled = await handler({ req, res, url, readBodyJson, sendJson });
    if (!handled) sendJson(res, 404, { ok: false, error: 'not_found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, port };
};

const reqJson = (port, reqPath, { method = 'GET', body = null } = {}) =>
  new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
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

test('classifyAgentRadar: 4-bucket classification, filters exited/internal/stale, sorts by urgency', () => {
  const nowMs = 1_800_000_000_000;
  const min = 60_000;
  const terminals = [
    // Excluded: exited & dori-internal
    { address: 't-exited', status: 'working', exited: true, lastActivityMs: nowMs - 20 * min },
    { address: 't-finished', status: 'working', finished_ms: nowMs - 5 * min, lastActivityMs: nowMs - 10 * min },
    { address: 't-internal', status: 'blocked', isDoriInternal: true, lastActivityMs: nowMs - 30 * min },
    { address: 't-infra', name: 'relay-bridge', status: 'working', lastActivityMs: nowMs - 30 * min },
    // Needs bucket (blocked, needs_input, waiting, pendingPrompt)
    { address: 't-needs-1', status: 'blocked', lastActivityMs: nowMs - 3 * min, provider: 'codex', workspace: 'app' },
    { address: 't-needs-2', status: 'working', waiting: true, lastActivityMs: nowMs - 12 * min, provider: 'agy' },
    { address: 't-needs-3', status: 'working', pendingPrompt: { text: 'Proceed?' }, lastActivityMs: nowMs - 8 * min },
    { address: 't-needs-4', status: 'needs_input', lastActivityMs: nowMs - 1 * min },
    // Quiet bucket (working & idleMinutes >= 5) -> longest idle first
    { address: 't-quiet-short', status: 'working', lastActivityMs: nowMs - 6 * min, provider: 'claude' },
    { address: 't-quiet-long', status: 'working', updatedMs: nowMs - 45 * min, provider: 'omo' },
    { address: 't-quiet-edge', status: 'working', createdMs: nowMs - 5 * min, provider: 'codex' },
    // Work bucket (working & idleMinutes < 5)
    { address: 't-work-fresh', status: 'working', lastActivityMs: nowMs - 1 * min, provider: 'agy' },
    { address: 't-work-2', status: 'working', lastActivityMs: nowMs - 4 * min, provider: 'gemini' },
    // Done bucket (done/idle/empty within recentWindowMs or lastActiveMs === 0)
    { address: 't-done-recent', status: 'done', lastActivityMs: nowMs - 30 * min },
    { address: 't-done-zero', status: 'idle' },
    { address: 't-done-old', status: 'done', lastActivityMs: nowMs - 100_000_000 },
  ];

  const radar = classifyAgentRadar(terminals, { nowMs, quietThresholdMin: 5, recentWindowMs: 86_400_000 });
  assert.equal(radar.ok, true);
  assert.equal(radar.checkedAt, Math.floor(nowMs / 1000));
  assert.equal(radar.quietThresholdMin, 5);
  assert.deepEqual(radar.counts, { needs: 4, quiet: 3, work: 2, done: 2 });

  // Quiet bucket sorted longest idle first
  assert.deepEqual(
    radar.buckets.quiet.map((x) => [x.address, x.idleMinutes]),
    [
      ['t-quiet-long', 45],
      ['t-quiet-short', 6],
      ['t-quiet-edge', 5],
    ],
  );

  // Combined items order: needs -> quiet -> work -> done
  assert.deepEqual(
    radar.items.map((x) => x.kind),
    ['needs', 'needs', 'needs', 'needs', 'quiet', 'quiet', 'quiet', 'work', 'work', 'done', 'done'],
  );
  assert.equal(radar.items.some((x) => x.address === 't-done-old'), false);
  assert.equal(radar.items.some((x) => x.address === 't-internal'), false);
  assert.equal(radar.items.some((x) => x.address === 't-exited'), false);
});

test('buildHandoffPrompt & extractScreenSummary strip ANSI and respect char/line limits', () => {
  const ansiLines = Array.from({ length: 24 }, (_, i) => `\x1b[32mLine ${i + 1}\x1b[0m output`).join('\n\n');
  const summary = extractScreenSummary(ansiLines);
  assert.equal(summary.includes('\x1b['), false);
  assert.equal(summary.split('\n').length, 16);
  assert.equal(summary.startsWith('Line 9'), true);
  assert.equal(summary.endsWith('Line 24 output'), true);

  const hugeSummary = `\x1b[31m${'X'.repeat(3000)}\x1b[0m`;
  const prompt = buildHandoffPrompt({
    fromAddress: 'node-a/t12',
    workspace: 'gild',
    summary: hugeSummary,
    note: '\x1b[1mFix flaky parser\x1b[0m',
  });
  assert.equal(prompt.includes('\x1b['), false);
  assert.equal(prompt.length <= 1600, true);
  assert.equal(prompt.includes('node-a/t12'), true);
  assert.equal(prompt.includes('gild'), true);
  assert.equal(prompt.includes('Fix flaky parser'), true);
  assert.equal(ALLOWED_HANDOFF_PROVIDERS.has('codex'), true);
  assert.equal(ALLOWED_HANDOFF_PROVIDERS.has('bash'), false);
});

test('GET /api/sessions/radar respects quietMin query param', async () => {
  const now = Date.now();
  const mockBridge = {
    async listTerminals() {
      return [
        { address: 't1', status: 'working', lastActivityMs: now - 12 * 60_000, provider: 'codex' },
        { address: 't2', status: 'working', lastActivityMs: now - 7 * 60_000, provider: 'agy' },
      ];
    },
  };
  const handler = createSessionHandoffHandler({ bridge: mockBridge });
  const { server, port } = await startHandlerServer(handler);
  try {
    const resDefault = await reqJson(port, '/api/sessions/radar');
    assert.equal(resDefault.status, 200);
    assert.equal(resDefault.json.ok, true);
    assert.deepEqual(resDefault.json.counts, { needs: 0, quiet: 2, work: 0, done: 0 });

    const resTen = await reqJson(port, '/api/sessions/radar?quietMin=10');
    assert.equal(resTen.status, 200);
    assert.equal(resTen.json.quietThresholdMin, 10);
    assert.deepEqual(resTen.json.counts, { needs: 0, quiet: 1, work: 1, done: 0 });
    assert.equal(resTen.json.buckets.quiet[0].address, 't1');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/sessions/radar tracks observed activity for terminals without explicit lastActivityMs', async () => {
  let fakeNow = 1_800_000_000_000;
  let title = 'Running tests';
  let fgPid = 1001;
  const mockBridge = {
    async listTerminals() {
      return [
        // Only has an old createdMs (30m ago), matching hc-bridge.mjs output
        {
          address: 't-long',
          status: 'working',
          statusTitle: title,
          fgPid,
          createdMs: fakeNow - 30 * 60_000,
          provider: 'codex',
        },
      ];
    },
  };
  const handler = createSessionHandoffHandler({ bridge: mockBridge, nowFn: () => fakeNow });
  const { server, port } = await startHandlerServer(handler);
  try {
    // Initial observation should seed activity as fresh (work, not falsely quiet from createdMs)
    const r1 = await reqJson(port, '/api/sessions/radar?quietMin=5');
    assert.equal(r1.status, 200);
    assert.deepEqual(r1.json.counts, { needs: 0, quiet: 0, work: 1, done: 0 });
    assert.equal(r1.json.buckets.work[0].idleMinutes, 0);

    // 6 minutes later with unchanged state -> accurately transitions to quiet
    fakeNow += 6 * 60_000;
    const r2 = await reqJson(port, '/api/sessions/radar?quietMin=5');
    assert.equal(r2.status, 200);
    assert.deepEqual(r2.json.counts, { needs: 0, quiet: 1, work: 0, done: 0 });
    assert.equal(r2.json.buckets.quiet[0].idleMinutes, 6);

    // 1 minute later with statusTitle change -> resets activity back to work
    fakeNow += 60_000;
    title = 'Building release APK';
    fgPid = 1042;
    const r3 = await reqJson(port, '/api/sessions/radar?quietMin=5');
    assert.equal(r3.status, 200);
    assert.deepEqual(r3.json.counts, { needs: 0, quiet: 0, work: 1, done: 0 });
    assert.equal(r3.json.buckets.work[0].idleMinutes, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/sessions/handoff happy path: reads screen tail, launches provider, sends prompt', async () => {
  const calls = { readScreen: [], launchAgent: [], sendText: [] };
  const mockBridge = {
    async listTerminals() {
      return [
        { address: 'node-a/t10', cwd: '/srv/work/project-x', workspace: 'project-x', provider: 'agy', status: 'working' },
      ];
    },
    async readScreen(addr) {
      calls.readScreen.push(addr);
      return '\x1b[33mCompiling module...\x1b[0m\n\nError: timeout waiting for lock\n';
    },
    async launchAgent({ machine, cwd, argv }) {
      calls.launchAgent.push({ machine, cwd, argv });
      return { code: 0, address: `${machine || 'local'}/t77`, stdout: '', stderr: '' };
    },
    async sendText(addr, text) {
      calls.sendText.push({ addr, text });
      return { code: 0, stdout: '', stderr: '' };
    },
  };

  const handler = createSessionHandoffHandler({ bridge: mockBridge, promptDelayMs: 0 });
  const { server, port } = await startHandlerServer(handler);
  try {
    const res = await reqJson(port, '/api/sessions/handoff', {
      method: 'POST',
      body: {
        fromAddress: 'node-a/t10',
        targetProvider: 'codex',
        targetMachine: 'node-b',
        note: 'Take over and resolve lock error',
      },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, {
      ok: true,
      fromAddress: 'node-a/t10',
      toAddress: 'node-b/t77',
      targetProvider: 'codex',
      targetMachine: 'node-b',
      promptSent: true,
    });
    assert.deepEqual(calls.readScreen, ['node-a/t10']);
    assert.deepEqual(calls.launchAgent, [{ machine: 'node-b', cwd: '/srv/work/project-x', argv: ['codex'] }]);
    assert.equal(calls.sendText.length, 1);
    assert.equal(calls.sendText[0].addr, 'node-b/t77');
    assert.equal(calls.sendText[0].text.includes('node-a/t10'), true);
    assert.equal(calls.sendText[0].text.includes('project-x'), true);
    assert.equal(calls.sendText[0].text.includes('timeout waiting for lock'), true);
    assert.equal(calls.sendText[0].text.includes('Take over and resolve lock error'), true);
    assert.equal(calls.sendText[0].text.includes('\x1b['), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/sessions/handoff falls back to hc execFn when bridge is null', async () => {
  const execCalls = [];
  const mockExec = async (bin, args) => {
    execCalls.push([bin, ...args]);
    if (args[0] === 'run') {
      return { code: 0, stdout: JSON.stringify({ address: 't42' }), stderr: '' };
    }
    if (args[0] === 'send') {
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  const handler = createSessionHandoffHandler({ bridge: null, execFn: mockExec, promptDelayMs: 0 });
  const { server, port } = await startHandlerServer(handler);
  try {
    const res = await reqJson(port, '/api/sessions/handoff', {
      method: 'POST',
      body: { fromAddress: 't1', targetProvider: 'gemini' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.toAddress, 't42');
    assert.equal(res.json.targetMachine, 'local');
    assert.equal(res.json.promptSent, true);
    assert.equal(execCalls.length, 2);
    assert.equal(execCalls[0].includes('handoff-gemini'), true);
    assert.equal(execCalls[1][1], 'send');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/sessions/handoff rejects disallowed providers, machines, and room:// addresses with 400', async () => {
  const handler = createSessionHandoffHandler({ bridge: null, execFn: async () => ({ code: 0, stdout: '{}', stderr: '' }) });
  const { server, port } = await startHandlerServer(handler);
  try {
    const badProvider = await reqJson(port, '/api/sessions/handoff', {
      method: 'POST',
      body: { fromAddress: 't1', targetProvider: 'bash' },
    });
    assert.equal(badProvider.status, 400);
    assert.equal(badProvider.json.ok, false);

    const badMachine = await reqJson(port, '/api/sessions/handoff', {
      method: 'POST',
      body: { fromAddress: 't1', targetProvider: 'codex', targetMachine: 'bad;rm -rf /' },
    });
    assert.equal(badMachine.status, 400);
    assert.equal(badMachine.json.ok, false);

    const roomAddr = await reqJson(port, '/api/sessions/handoff', {
      method: 'POST',
      body: { fromAddress: 'room://team-general', targetProvider: 'codex' },
    });
    assert.equal(roomAddr.status, 400);
    assert.equal(roomAddr.json.ok, false);

    const emptyAddr = await reqJson(port, '/api/sessions/handoff', {
      method: 'POST',
      body: { fromAddress: '   ', targetProvider: 'codex' },
    });
    assert.equal(emptyAddr.status, 400);
    assert.equal(emptyAddr.json.ok, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/sessions/handoff reports promptSent=false and promptError when sendText fails', async () => {
  const mockBridge = {
    async listTerminals() { return [{ address: 't1', cwd: '/tmp/work', provider: 'agy' }]; },
    async readScreen() { return 'Waiting on build'; },
    async launchAgent() { return { code: 0, address: 't88', stdout: '', stderr: '' }; },
    async sendText() { return { code: 1, stderr: 'pty not ready' }; },
  };
  const handler = createSessionHandoffHandler({ bridge: mockBridge, promptDelayMs: 0 });
  const { server, port } = await startHandlerServer(handler);
  try {
    const res = await reqJson(port, '/api/sessions/handoff', {
      method: 'POST',
      body: { fromAddress: 't1', targetProvider: 'codex' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.toAddress, 't88');
    assert.equal(res.json.promptSent, false);
    assert.equal(res.json.promptError, 'pty not ready');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/sessions/handoff fails closed on missing source session (404) or failed screen read (502)', async () => {
  let launchCalled = false;
  const missingBridge = {
    async listTerminals() { return [{ address: 't-other', cwd: '/tmp/other', provider: 'agy' }]; },
    async readScreen() { return 'ok'; },
    async launchAgent() { launchCalled = true; return { code: 0, address: 't99' }; },
  };
  const hMissing = createSessionHandoffHandler({ bridge: missingBridge, promptDelayMs: 0 });
  const s1 = await startHandlerServer(hMissing);
  try {
    const res = await reqJson(s1.port, '/api/sessions/handoff', {
      method: 'POST',
      body: { fromAddress: 't-missing', targetProvider: 'codex' },
    });
    assert.equal(res.status, 404);
    assert.equal(res.json.ok, false);
    assert.equal(launchCalled, false);
  } finally {
    await new Promise((resolve) => s1.server.close(resolve));
  }

  const badScreenBridge = {
    async listTerminals() { return [{ address: 't1', cwd: '/tmp/work', provider: 'agy' }]; },
    async readScreen() { throw new Error('terminal disconnected'); },
    async launchAgent() { launchCalled = true; return { code: 0, address: 't99' }; },
  };
  const hScreen = createSessionHandoffHandler({ bridge: badScreenBridge, promptDelayMs: 0 });
  const s2 = await startHandlerServer(hScreen);
  try {
    const res = await reqJson(s2.port, '/api/sessions/handoff', {
      method: 'POST',
      body: { fromAddress: 't1', targetProvider: 'codex' },
    });
    assert.equal(res.status, 502);
    assert.equal(res.json.ok, false);
    assert.equal(launchCalled, false);
  } finally {
    await new Promise((resolve) => s2.server.close(resolve));
  }

  const blankBridge = {
    async listTerminals() { return [{ address: 't-blank', name: 'Generic Agent', provider: 'agy' }]; },
    async readScreen() { return '\x1b[2J\x1b[H   \n\n'; },
    async launchAgent() { launchCalled = true; return { code: 0, address: 't99' }; },
  };
  const hBlank = createSessionHandoffHandler({ bridge: blankBridge, promptDelayMs: 0 });
  const s3 = await startHandlerServer(hBlank);
  try {
    // Blank screen with only meta.name (no workspace/cwd/note) -> 422
    const resNameOnly = await reqJson(s3.port, '/api/sessions/handoff', {
      method: 'POST',
      body: { fromAddress: 't-blank', targetProvider: 'codex' },
    });
    assert.equal(resNameOnly.status, 422);
    assert.equal(resNameOnly.json.ok, false);
    assert.equal(launchCalled, false);

    // Blank screen with ANSI-only note -> 422
    const resAnsiNote = await reqJson(s3.port, '/api/sessions/handoff', {
      method: 'POST',
      body: { fromAddress: 't-blank', targetProvider: 'codex', note: '\x1b[31m   \x1b[0m' },
    });
    assert.equal(resAnsiNote.status, 422);
    assert.equal(resAnsiNote.json.ok, false);
    assert.equal(launchCalled, false);
  } finally {
    await new Promise((resolve) => s3.server.close(resolve));
  }
});

test('GET /api/sessions/radar syncs observedActivity cache when explicit lastActivityMs disappears', async () => {
  let fakeNow = 1_800_000_000_000;
  let explicitTs = null;
  const mockBridge = {
    async listTerminals() {
      return [
        {
          address: 't-sync',
          status: 'working',
          statusTitle: 'Compiling',
          ...(explicitTs != null ? { lastActivityMs: explicitTs } : {}),
        },
      ];
    },
  };
  const handler = createSessionHandoffHandler({ bridge: mockBridge, nowFn: () => fakeNow });
  const { server, port } = await startHandlerServer(handler);
  try {
    // Poll 1: seeded at t0 without explicit timestamp
    await reqJson(port, '/api/sessions/radar?quietMin=5');
    // Poll 2: 8 minutes later, explicit timestamp proves fresh activity at t0+8m
    fakeNow += 8 * 60_000;
    explicitTs = fakeNow;
    const r2 = await reqJson(port, '/api/sessions/radar?quietMin=5');
    assert.equal(r2.json.counts.work, 1);
    // Poll 3: 1 minute later, explicit timestamp disappears -> must stay fresh (1m idle), NOT jump back to 9m!
    fakeNow += 60_000;
    explicitTs = null;
    const r3 = await reqJson(port, '/api/sessions/radar?quietMin=5');
    assert.equal(r3.json.counts.work, 1);
    assert.equal(r3.json.counts.quiet, 0);
    assert.equal(r3.json.buckets.work[0].idleMinutes, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
