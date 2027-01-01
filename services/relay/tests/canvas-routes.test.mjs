import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCanvasRouteHandler } from '../server/canvas-routes.mjs';
import { createRouter } from '../server/routes.mjs';

const makeBridge = () => ({
  listMachines: async () => [],
  listTerminals: async () => [],
  getDori: async () => null,
});

const openSse = async (url, headers = {}) => {
  const ac = new AbortController();
  const res = await fetch(url, { headers, signal: ac.signal });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const frames = [];
  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        while (buf.includes('\n\n')) {
          const i = buf.indexOf('\n\n');
          frames.push(buf.slice(0, i));
          buf = buf.slice(i + 2);
        }
      }
    } catch {}
  })();
  const waitFrame = async (predicate, timeoutMs = 4000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const idx = frames.findIndex(predicate);
      if (idx >= 0) return frames.splice(idx, 1)[0];
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('SSE waitFrame timeout');
  };
  return { waitFrame, close: () => ac.abort(), pump };
};

test('canvas REST routes enforce auth/cwd isolation, RFC 6902 patching, voice staging, undo/redo, compile/run, and live SSE', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-canvas-routes-'));
  const dataDir = path.join(rootDir, 'data');
  const allowedRoot = path.join(rootDir, 'workspaces');
  const workDir = path.join(allowedRoot, 'proj-a');
  const outsideDir = path.join(rootDir, 'outside-secret');
  const escapeLink = path.join(workDir, 'escape-link');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.symlinkSync(outsideDir, escapeLink);

  const router = createRouter({
    bridge: makeBridge(),
    dataDir,
    authToken: 'canvas-secret-tok',
    canvasAllowedRoots: [allowedRoot],
  });
  const srv = http.createServer((req, res) => router(req, res));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const auth = { Authorization: 'Bearer canvas-secret-tok', 'Content-Type': 'application/json' };

  let sse = null;
  try {
    // 1. Auth required (401 without token)
    const noAuth = await fetch(`${base}/api/canvas/list?cwd=${encodeURIComponent(workDir)}`);
    assert.equal(noAuth.status, 401);

    // 2. Path traversal & symlink escape rejected (403)
    const trav = await fetch(`${base}/api/canvas/list?cwd=${encodeURIComponent(`${workDir}/../../etc`)}`, { headers: auth });
    assert.equal(trav.status, 403);
    assert.equal((await trav.json()).code, 'FORBIDDEN');

    const symEsc = await fetch(`${base}/api/canvas/list?cwd=${encodeURIComponent(escapeLink)}`, { headers: auth });
    assert.equal(symEsc.status, 403);
    assert.equal((await symEsc.json()).code, 'FORBIDDEN');

    const outRoot = await fetch(`${base}/api/canvas/list?cwd=${encodeURIComponent(outsideDir)}`, { headers: auth });
    assert.equal(outRoot.status, 403);
    assert.equal((await outRoot.json()).code, 'FORBIDDEN');

    // 3. Create (201) with branch-join template
    const createRes = await fetch(`${base}/api/canvas`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ id: 'flow-alpha', title: 'Flow Alpha', template: 'branch-join', cwd: workDir }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.ok, true);
    assert.equal(created.canvas.id, 'flow-alpha');
    assert.equal(created.canvas.rev, 0);

    // 4. List & Get
    const listRes = await fetch(`${base}/api/canvas/list?cwd=${encodeURIComponent(workDir)}`, { headers: auth });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.ok, true);
    assert.equal(listJson.items.length, 1);
    assert.equal(listJson.items[0].id, 'flow-alpha');

    const getRes = await fetch(`${base}/api/canvas/flow-alpha?cwd=${encodeURIComponent(workDir)}&session=sess-1`, { headers: auth });
    assert.equal(getRes.status, 200);
    const getJson = await getRes.json();
    assert.equal(getJson.ok, true);
    assert.equal(getJson.canvas.title, 'Flow Alpha');
    assert.deepEqual(getJson.pendingApprovals, []);

    // Open SSE stream for live canvas.delta / canvas.staged / canvas.run_update verification
    sse = await openSse(`${base}/api/events`, { Authorization: 'Bearer canvas-secret-tok' });
    await sse.waitFrame((f) => f.includes('"type":"state"'));

    // 5. Valid patch (200) -> emits live canvas.delta SSE
    const patchRes = await fetch(`${base}/api/canvas/flow-alpha/patch`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        baseRev: 0,
        patch: [
          { op: 'test', path: '/title', value: 'Flow Alpha' },
          { op: 'replace', path: '/title', value: 'Flow Alpha v1' },
        ],
        source: 'ui',
        summary: 'rename title',
        cwd: workDir,
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchJson = await patchRes.json();
    assert.equal(patchJson.ok, true);
    assert.equal(patchJson.canvas.rev, 1);
    assert.equal(patchJson.canvas.title, 'Flow Alpha v1');

    const deltaFrame = await sse.waitFrame((f) => f.includes('event: canvas.delta'));
    const deltaDataLine = deltaFrame.split('\n').find((l) => l.startsWith('data: '));
    const deltaEvt = JSON.parse(deltaDataLine.slice(6));
    assert.equal(deltaEvt.type, 'canvas.delta');
    assert.equal(deltaEvt.canvasId, 'flow-alpha');
    assert.equal(deltaEvt.rev, 1);

    // 6. Stale baseRev -> 409 REV_CONFLICT
    const conflictRes = await fetch(`${base}/api/canvas/flow-alpha/patch`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        baseRev: 0,
        patch: [{ op: 'replace', path: '/title', value: 'Stale' }],
        cwd: workDir,
      }),
    });
    assert.equal(conflictRes.status, 409);
    assert.equal((await conflictRes.json()).code, 'REV_CONFLICT');

    // 7. Failed RFC 6902 test op -> 422 PATCH_TEST_FAILED
    const testFailRes = await fetch(`${base}/api/canvas/flow-alpha/patch`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        baseRev: 1,
        patch: [
          { op: 'test', path: '/title', value: 'Wrong Title' },
          { op: 'replace', path: '/title', value: 'Should Not Apply' },
        ],
        cwd: workDir,
      }),
    });
    assert.equal(testFailRes.status, 422);
    assert.equal((await testFailRes.json()).code, 'PATCH_TEST_FAILED');

    // 8. source="voice" forces staged preview + cancel produces 0-byte canonical diff + confirm commits
    const canonicalPath = path.join(workDir, '.omo', 'canvas', 'flow-alpha.json');
    const canonicalBefore = fs.readFileSync(canonicalPath);

    const voiceRes = await fetch(`${base}/api/canvas/flow-alpha/patch`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        baseRev: 1,
        patch: [{ op: 'replace', path: '/title', value: 'Voice Proposed Title' }],
        stageOnly: false,
        source: 'voice',
        sessionId: 'voice-s1',
        summary: 'voice rename',
        cwd: workDir,
      }),
    });
    assert.equal(voiceRes.status, 200);
    const voiceJson = await voiceRes.json();
    assert.equal(voiceJson.stageOnly, true);
    assert.ok(voiceJson.staged?.stagedId);
    assert.equal(Buffer.compare(fs.readFileSync(canonicalPath), canonicalBefore), 0);

    const stagedFrame = await sse.waitFrame((f) => f.includes('event: canvas.staged'));
    assert.match(stagedFrame, /"canvasId":"flow-alpha"/);

    // Cancel staged patch -> canonical file stays 0-byte diff
    const cancelRes = await fetch(`${base}/api/canvas/flow-alpha/staged/resolve`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        action: 'cancel',
        stagedId: voiceJson.staged.stagedId,
        sessionId: 'voice-s1',
        cwd: workDir,
      }),
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(Buffer.compare(fs.readFileSync(canonicalPath), canonicalBefore), 0);

    // Stage again via voice and confirm
    const voiceRes2 = await fetch(`${base}/api/canvas/flow-alpha/patch`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        baseRev: 1,
        patch: [{ op: 'replace', path: '/title', value: 'Voice Confirmed Title' }],
        source: 'voice',
        sessionId: 'voice-s2',
        cwd: workDir,
      }),
    });
    assert.equal(voiceRes2.status, 200);
    const voiceJson2 = await voiceRes2.json();

    const confirmRes = await fetch(`${base}/api/canvas/flow-alpha/staged/resolve`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        action: 'confirm',
        stagedId: voiceJson2.staged.stagedId,
        sessionId: 'voice-s2',
        cwd: workDir,
      }),
    });
    assert.equal(confirmRes.status, 200);
    const confirmJson = await confirmRes.json();
    assert.equal(confirmJson.canvas.rev, 2);
    assert.equal(confirmJson.canvas.title, 'Voice Confirmed Title');
    await sse.waitFrame((f) => f.includes('event: canvas.delta') && f.includes('"rev":2'));

    // 9. Undo & Redo
    const undoRes = await fetch(`${base}/api/canvas/flow-alpha/undo`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ cwd: workDir }),
    });
    assert.equal(undoRes.status, 200);
    const undoJson = await undoRes.json();
    assert.equal(undoJson.canvas.title, 'Flow Alpha v1');
    assert.equal(undoJson.canvas.rev, 3);

    const redoRes = await fetch(`${base}/api/canvas/flow-alpha/redo`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ cwd: workDir }),
    });
    assert.equal(redoRes.status, 200);
    const redoJson = await redoRes.json();
    assert.equal(redoJson.canvas.title, 'Voice Confirmed Title');
    assert.equal(redoJson.canvas.rev, 4);

    // 10. Compile (branch-join)
    const compileRes = await fetch(`${base}/api/canvas/flow-alpha/compile`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ pureDag: false, cwd: workDir }),
    });
    assert.equal(compileRes.status, 200);
    const compileJson = await compileRes.json();
    assert.equal(compileJson.ok, true);
    assert.ok(Array.isArray(compileJson.waves) && compileJson.waves.length >= 2);

    // 11. Run --dry-run -> returns 202 { ok, runKey, status } and emits canvas.run_update
    const runRes = await fetch(`${base}/api/canvas/flow-alpha/run`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ dryRun: true, timeout: 60, cwd: workDir }),
    });
    assert.equal(runRes.status, 202);
    const runJson = await runRes.json();
    assert.equal(runJson.ok, true);
    assert.equal(runJson.runKey, 'flow-alpha');
    assert.equal(runJson.status, 'running');
    assert.equal(runJson.outcome, 'dry_run');
    assert.equal(runJson.dryRun, true);
    const runFrame = await sse.waitFrame((f) => f.includes('event: canvas.run_update'));
    assert.match(runFrame, /"canvasId":"flow-alpha"/);
  } finally {
    sse?.close();
    srv.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('standalone relay serves /api/studio/canvas, canvas static assets, and /api/studio/avatars/*.png without apps/desktop fallback', async () => {
  const prevStandalone = process.env.GILD_RELAY_STANDALONE_STUDIO;
  process.env.GILD_RELAY_STANDALONE_STUDIO = '1';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-relay-canvas-studio-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const router = createRouter({ bridge: makeBridge(), dataDir, authToken: 'studio-tok' });
  const srv = http.createServer((req, res) => router(req, res));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const auth = { Authorization: 'Bearer studio-tok' };

  try {
    const tktRes = await fetch(`${base}/api/auth/ticket`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(tktRes.status, 200);
    const { ticket } = await tktRes.json();

    // Unauthenticated /api/studio/canvas rejected 401
    const unauthCanvas = await fetch(`${base}/api/studio/canvas?id=demo`);
    assert.equal(unauthCanvas.status, 401);

    // Ticket-authenticated /api/studio/canvas serves HTML with rewritten static paths, __STUDIO_CONFIG__, and strict CSP
    const htmlRes = await fetch(`${base}/api/studio/canvas?id=demo-1&cwd=${encodeURIComponent(dir)}&ticket=${encodeURIComponent(ticket)}`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') || '', /text\/html/);
    assert.equal(
      htmlRes.headers.get('content-security-policy'),
      "default-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'",
    );
    const html = await htmlRes.text();
    assert.match(html, /\/api\/studio\/static\/canvas\.css/);
    assert.match(html, /\/api\/studio\/static\/canvas-interact\.js/);
    assert.doesNotMatch(html, /__STUDIO_CONFIG__/);
    const cfgMatch = html.match(/<script id="studio-config" type="application\/json">([\s\S]*?)<\/script>/);
    assert.ok(cfgMatch);
    const cfg = JSON.parse(cfgMatch[1]);
    assert.equal(cfg.apiBase, '/api');
    assert.equal(cfg.eventsUrl, '/api/events');
    assert.equal(cfg.avatarBaseUrl, '/api/studio/avatars');
    assert.equal(cfg.staticBase, '/api/studio/static');
    assert.equal(cfg.canvasId, 'demo-1');
    assert.equal(cfg.cwd, dir);
    assert.equal(cfg.token, ticket);

    // Static CSS & JS served strictly from services/relay/studio/
    const cssRes = await fetch(`${base}/api/studio/static/canvas.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type') || '', /text\/css/);

    const jsRes = await fetch(`${base}/api/studio/static/canvas-interact.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') || '', /javascript/);

    // Avatar PNG served strictly from services/relay/studio/avatars/
    const avatarRes = await fetch(`${base}/api/studio/avatars/teammate-sora.png`);
    assert.equal(avatarRes.status, 200);
    assert.equal(avatarRes.headers.get('content-type'), 'image/png');
    const pngBytes = Buffer.from(await avatarRes.arrayBuffer());
    assert.deepEqual([...pngBytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // Avatar traversal & non-PNG strictly blocked (403)
    for (const bad of ['..%2Fcanvas.html', 'sub%2Fteammate-sora.png', 'teammate-sora.svg', '..%5Csecret.png', 'teammate%5Csora.png']) {
      const badRes = await fetch(`${base}/api/studio/avatars/${bad}`);
      assert.equal(badRes.status, 403, `expected 403 for avatar path ${bad}, got ${badRes.status}`);
    }
  } finally {
    if (prevStandalone === undefined) delete process.env.GILD_RELAY_STANDALONE_STUDIO;
    else process.env.GILD_RELAY_STANDALONE_STUDIO = prevStandalone;
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R2-M03 run and resume endpoints normalize top-level 202 status strictly to running or paused', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-canvas-m03-'));
  let nextStatus = 'paused';
  const fakeStore = {
    validateCwd: (c) => c || dir,
    run: async ({ id, dryRun }) => ({ key: id, dryRun, status: nextStatus }),
    resume: async ({ id }) => ({ key: id, status: nextStatus }),
  };
  const handler = createCanvasRouteHandler({ store: fakeStore, allowedRoots: [dir], defaultCwd: dir });
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const sendJson = (r, st, body) => { r.writeHead(st, { 'content-type': 'application/json' }); r.end(JSON.stringify(body)); };
    const readBodyJson = async () => ({ cwd: dir });
    if (!await handler({ req, res, url, pathname: url.pathname, readBodyJson, sendJson, authUser: { login: 'alice', id: 'dev-a', isLocalOwner: true } })) sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  t.after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  for (const [cliStatus, expectedStatus] of [['paused', 'paused'], ['completed', 'running'], ['dry_run', 'running']]) {
    nextStatus = cliStatus;
    for (const action of ['run', 'resume']) {
      const res = await fetch(`${base}/api/canvas/wf-1/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(res.status, 202);
      const json = await res.json();
      assert.equal(json.ok, true);
      assert.equal(json.runKey, 'wf-1');
      assert.equal(json.status, expectedStatus);
      assert.equal(json.outcome, cliStatus);
    }
  }
});
