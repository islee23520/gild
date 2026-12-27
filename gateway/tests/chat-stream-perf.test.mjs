import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import zlib from 'node:zlib';
import { sendJsonWithEtag } from '../server/auth-routes.mjs';
import { normalizeChatTurns } from '../server/transcript.mjs';

test('normalizeChatTurns merges consecutive work-only agent turns into following reply and drops ghosts', () => {
  const raw = [
    { role: 'user', text: 'Run checks', work: [], media: [], artifacts: [] },
    { role: 'agent', text: '', work: [{ name: 'read', summary: 'a.js', category: 'read' }], media: [], artifacts: [] },
    { role: 'agent', text: '', work: [{ name: 'bash', summary: 'npm test', category: 'command' }], media: [], artifacts: [] },
    { role: 'agent', text: '   ', work: [], media: [], artifacts: [] },
    { role: 'agent', text: 'All tests passed.', work: [{ name: 'edit', summary: 'b.js', category: 'edit' }], media: [], artifacts: [] },
  ];
  const out = normalizeChatTurns(raw);
  assert.equal(out.length, 2);
  assert.equal(out[0].role, 'user');
  assert.equal(out[1].role, 'agent');
  assert.equal(out[1].text, 'All tests passed.');
  assert.equal(out[1].work.length, 3);
  assert.match(out[1].workSummary, /1 read/);
  assert.match(out[1].workSummary, /1 edit/);
  assert.match(out[1].workSummary, /1 command/);
});

test('sendJsonWithEtag supports gzip compression and 304 Not Modified on matching If-None-Match', async () => {
  const payload = { ok: true, items: Array.from({ length: 120 }, (_, i) => `turn-line-${i}-payload`) };
  const server = http.createServer((req, res) => {
    sendJsonWithEtag(req, res, 200, { ...payload, ts: Date.now() }, payload);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const reqRaw = (headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/chat', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  try {
    const r1 = await reqRaw({ 'accept-encoding': 'gzip' });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers['content-encoding'], 'gzip');
    assert.ok(r1.headers.etag);
    const decoded = JSON.parse(zlib.gunzipSync(r1.body).toString('utf8'));
    assert.equal(decoded.ok, true);
    assert.equal(decoded.items.length, 120);

    const r2 = await reqRaw({ 'accept-encoding': 'gzip', 'if-none-match': r1.headers.etag });
    assert.equal(r2.status, 304);
    assert.equal(r2.body.length, 0);
  } finally {
    server.close();
  }
});
