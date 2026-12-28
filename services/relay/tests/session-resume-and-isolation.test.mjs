import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { createHcBridge } from '../server/hc-bridge.mjs';
import { createRouter } from '../server/routes.mjs';
import { buildResumeArgv, extractResumeIdFromArgv, extractScreenHint, parseLaunchedAddress, wrapHcDirectArgv } from '../server/session-history.mjs';

const reqJson = (port, method, p, body = null) =>
  new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1', port, path: p, method,
      headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });

test('session-history helpers extract resume UUIDs, detect blank screens, and build resume argv', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  assert.equal(extractResumeIdFromArgv(['agy', '--resume', id]), id);
  assert.equal(extractResumeIdFromArgv(['agy', `--conversation=${id}`]), id);
  assert.equal(extractResumeIdFromArgv(['codex', 'resume', '--all', id]), id);
  assert.equal(extractResumeIdFromArgv(['agy']), '');

  assert.equal(extractScreenHint('Antigravity CLI\nGemini Carbon (High)\nType a message...\nCtx 12.0%'), '__BLANK__');
  assert.equal(extractScreenHint(''), '');
  assert.match(extractScreenHint('Please inspect the login route handler carefully'), /login route handler/);

  assert.deepEqual(buildResumeArgv('agy', id, '/work'), ['agy', '--resume', id]);
  assert.deepEqual(buildResumeArgv('codex', id, '/work'), ['codex', 'resume', '--all', id, '-C', '/work']);
  assert.deepEqual(buildResumeArgv('claude', id, '/work'), ['claude', '--resume', id]);
  assert.equal(buildResumeArgv('agy', 'not-a-uuid', '/work'), null);

  assert.deepEqual(wrapHcDirectArgv(['agy', '--resume', id], { cwd: '/work' }), ['sh', '-lc', 'exec "$@"', '_', 'agy', '--resume', id]);
  assert.deepEqual(wrapHcDirectArgv(['agy', '--resume', id], { cwd: 'E:\\git\\app' }), ['cmd.exe', '/c', 'agy', '--resume', id]);
  assert.equal(extractResumeIdFromArgv(['sh', '-lc', 'exec "$@"', '_', 'agy', '--resume', id]), id);

  assert.equal(parseLaunchedAddress('{"address":"t9k","state":"live"}'), 't9k');
  assert.equal(parseLaunchedAddress('started macbook/t4a'), 'macbook/t4a');
});

test('gateway /api/sessions/history and /api/sessions/resume launch AGY resume and enrich hc get metadata', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hcl-resume-gw-'));
  const calls = [];
  const sampleId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const execMock = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === 'get' && args[1] === '--json') {
      return {
        code: 0,
        stdout: JSON.stringify({
          address: args[2],
          created_ms: 1798240000000,
          cwd: '/home/user',
          foreground: { pid: 44556, cwd: '/home/user/workspace/app', argv: ['agy', '--resume', sampleId], name: 'agy' },
        }),
        stderr: '',
      };
    }
    if (args[0] === 'run' && args[1] === '--json') {
      return { code: 0, stdout: JSON.stringify({ address: 'macbook/t7z', state: 'live' }), stderr: '' };
    }
    if (args.includes('recent')) {
      return { code: 0, stdout: JSON.stringify([{ id: sampleId, provider: 'agy', title: 'Previous AGY work', cwd: '/work/app', time: 1798240000000 }]), stderr: '' };
    }
    return { code: 0, stdout: '[]', stderr: '' };
  };

  const bridge = createHcBridge(execMock);
  const enriched = await bridge.enrichTerminal({ address: 't5s', cwd: '/home/user', fgPid: 0, createdMs: 0, provider: 'agy' });
  assert.equal(enriched.fgPid, 44556);
  assert.equal(enriched.cwd, '/home/user/workspace/app');
  assert.equal(enriched.createdMs, 1798240000000);
  assert.equal(enriched.resumeId, sampleId);
  assert.equal('fgArgv' in enriched, false);

  const server = http.createServer(createRouter({ bridge, dataDir: tmpDir }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const hist = await reqJson(port, 'GET', '/api/sessions/history?machine=macbook&provider=agy');
    assert.equal(hist.status, 200);
    assert.equal(hist.body.items.length, 1);
    assert.equal(hist.body.items[0].id, sampleId);

    const bad = await reqJson(port, 'POST', '/api/sessions/resume', { provider: 'agy', id: 'bad-id' });
    assert.equal(bad.status, 400);

    const ok = await reqJson(port, 'POST', '/api/sessions/resume', { provider: 'agy', id: sampleId, machine: 'macbook', cwd: '/work/app' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    assert.equal(ok.body.address, 'macbook/t7z');
    assert.ok(calls.some((c) => c.includes('exec "$@"') && c.includes('--resume') && c.includes(sampleId) && c.includes('--on') && c.includes('macbook')));
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
