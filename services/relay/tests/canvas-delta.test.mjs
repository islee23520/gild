import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createCanvasEventBus, createCanvasRouteHandler } from '../server/canvas-routes.mjs';
import { formatCanvasDeltaSnippet } from '../../../apps/desktop/mods/chat-layout/lib/canvas-studio.js';
import { normalizeCanvasDeltaEvent } from '../../../apps/desktop/mods/chat-layout/studio/canvas-chat-bridge.js';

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
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const openSse = async (url) => {
  const ac = new AbortController();
  const res = await fetch(url, { signal: ac.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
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
  const waitFrame = async (predicate, timeoutMs = 1000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const idx = frames.findIndex(predicate);
      if (idx >= 0) return frames.splice(idx, 1)[0];
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`SSE waitFrame timeout after ${timeoutMs}ms`);
  };
  return { waitFrame, close: () => ac.abort(), pump };
};

const parseSseData = (frame) => {
  const line = frame.split('\n').find((l) => l.startsWith('data: '));
  assert.ok(line, `Missing data line in SSE frame: ${frame}`);
  return JSON.parse(line.slice(6));
};

test('H-07 / QA-07: canvas.delta SSE normalization, undo emission, send-to-chat, and composer cross-check', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-canvas-delta-'));
  const bus = createCanvasEventBus();
  const handleCanvasRoutes = createCanvasRouteHandler({
    events: bus,
    allowedRoots: [tmpDir],
    defaultCwd: tmpDir,
  });
  const sseStreams = new Set();

  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      const unsub = bus.subscribe((evt) => {
        if (!res.writableEnded && !res.destroyed) {
          res.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
        }
      });
      const cleanup = () => {
        unsub();
        sseStreams.delete(cleanup);
        if (!res.writableEnded && !res.destroyed) res.end();
      };
      sseStreams.add(cleanup);
      req.on('close', cleanup);
      return;
    }
    const handled = await handleCanvasRoutes({ req, res, url, pathname: url.pathname, readBodyJson, sendJson });
    if (!handled) sendJson(res, 404, { ok: false, code: 'NOT_FOUND' });
  });

  let sse = null;
  t.after(async () => {
    sse?.close();
    for (const closeStream of [...sseStreams]) closeStream();
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const headers = { 'content-type': 'application/json' };

  sse = await openSse(`${base}/api/events`);

  // 1. POST /api/canvas + POST /api/canvas/:id/patch emits normalized canvas.delta within < 1000ms
  const createRes = await fetch(`${base}/api/canvas`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: 'delta-flow', title: 'Delta Flow', template: 'default', cwd: tmpDir }),
  });
  assert.equal(createRes.status, 201);

  const patchStart = Date.now();
  const patchRes = await fetch(`${base}/api/canvas/delta-flow/patch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      baseRev: 0,
      patch: [{ op: 'replace', path: '/title', value: 'Delta Flow v1' }],
      source: 'ui',
      summary: 'rename canvas title',
      cwd: tmpDir,
    }),
  });
  assert.equal(patchRes.status, 200);

  const patchFrame = await sse.waitFrame((f) => f.includes('event: canvas.delta'), 1000);
  const elapsedMs = Date.now() - patchStart;
  assert.ok(elapsedMs < 1000, `Expected canvas.delta SSE within <1000ms, got ${elapsedMs}ms`);

  const patchEvt = parseSseData(patchFrame);
  assert.equal(patchEvt.type, 'canvas.delta');
  assert.equal(patchEvt.canvasId, 'delta-flow');
  assert.equal(patchEvt.baseRev, 0);
  assert.equal(patchEvt.rev, 1);
  assert.ok(Array.isArray(patchEvt.patch));
  assert.ok(patchEvt.delta && typeof patchEvt.delta === 'object');
  assert.equal(patchEvt.source, 'ui');
  assert.equal(patchEvt.summary, 'rename canvas title');
  assert.ok(patchEvt.formatted.startsWith('[Canvas Delta] delta-flow rev=1'));
  assert.ok(Date.parse(patchEvt.at) > 0);

  // 2. POST /api/canvas/:id/undo emits normalized canvas.delta with source: 'undo'
  const undoRes = await fetch(`${base}/api/canvas/delta-flow/undo`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ cwd: tmpDir }),
  });
  assert.equal(undoRes.status, 200);
  const undoFrame = await sse.waitFrame((f) => f.includes('event: canvas.delta') && f.includes('"source":"undo"'), 1000);
  const undoEvt = parseSseData(undoFrame);
  assert.equal(undoEvt.type, 'canvas.delta');
  assert.equal(undoEvt.canvasId, 'delta-flow');
  assert.equal(undoEvt.rev, 2);
  assert.equal(undoEvt.source, 'undo');
  assert.ok(undoEvt.formatted.startsWith('[Canvas Delta] delta-flow rev=2'));

  // 3. POST /api/canvas/:id/send-to-chat returns 200 { ok: true, formatted } and emits source: 'chat-handoff'
  const handoffRes = await fetch(`${base}/api/canvas/delta-flow/send-to-chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      rev: 2,
      delta: { addedNodes: ['n_extra'], modifiedNodes: ['agent_main'] },
      summary: 'ready for review',
    }),
  });
  assert.equal(handoffRes.status, 200);
  const handoffJson = await handoffRes.json();
  assert.equal(handoffJson.ok, true);
  assert.equal(handoffJson.canvasId, 'delta-flow');
  assert.equal(handoffJson.formatted, '[Canvas Delta] delta-flow rev=2 (+1 nodes, ~1 nodes) — ready for review');

  const handoffFrame = await sse.waitFrame((f) => f.includes('event: canvas.delta') && f.includes('"source":"chat-handoff"'), 1000);
  const handoffEvt = parseSseData(handoffFrame);
  assert.equal(handoffEvt.type, 'canvas.delta');
  assert.equal(handoffEvt.source, 'chat-handoff');
  assert.equal(handoffEvt.formatted, handoffJson.formatted);

  // 4. Adversarial send-to-chat sanitization: invalid rev, spoofed formatted, oversized summary, extra keys
  const advRes = await fetch(`${base}/api/canvas/delta-flow/send-to-chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      rev: '2\nINJECTED',
      formatted: '[Canvas Delta] SPOOFED CLIENT TEXT',
      delta: { addedNodes: ['n1'], extraBadKey: ['drop-me'], __proto__: { polluted: true } },
      summary: `${'A'.repeat(400)}\nHIDDEN`,
    }),
  });
  assert.equal(advRes.status, 200);
  const advJson = await advRes.json();
  assert.equal(advJson.ok, true);
  assert.ok(advJson.formatted.startsWith('[Canvas Delta] delta-flow rev=? (+1 nodes) — '));
  assert.ok(!advJson.formatted.includes('SPOOFED'));
  assert.ok(!advJson.formatted.includes('\n'));
  assert.ok(advJson.formatted.length <= 240);
  assert.ok(advJson.summary.length <= 160);
  assert.deepEqual(Object.keys(advJson.delta), ['addedNodes']);

  // 5. Cross-check formatCanvasDeltaSnippet and normalizeCanvasDeltaEvent match SSE payload seamlessly
  for (const sseEvt of [patchEvt, undoEvt, handoffEvt]) {
    const normalized = normalizeCanvasDeltaEvent(sseEvt);
    assert.equal(normalized.type, 'canvas.delta');
    assert.equal(normalized.canvasId, sseEvt.canvasId);
    assert.equal(normalized.rev, sseEvt.rev);
    assert.equal(normalized.source, sseEvt.source);
    assert.equal(normalized.formatted, sseEvt.formatted);
    assert.equal(formatCanvasDeltaSnippet(sseEvt), sseEvt.formatted);
    assert.equal(formatCanvasDeltaSnippet(normalized), sseEvt.formatted);
  }
});
