import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeHerdrSession } from '../server/artifact-review.mjs';
import { createRouter } from '../server/routes.mjs';

test('closeHerdrSession matches Desktop closeTabItem (tab.close / pane.close / hc-kill) and /api/session/close rejects dori://', async () => {
  const calls = [];
  const lsSingle = JSON.stringify({
    spaces: [{ id: 'sp1', machine: null, tabs: [{ id: 'tb1', terminals: [{ terminal: 't5s', pane: 'p1' }] }] }],
  });
  const lsMulti = JSON.stringify({
    spaces: [{ id: 'sp1', machine: null, tabs: [{ id: 'tb2', terminals: [{ terminal: 't6a', pane: 'p2' }, { terminal: 't6b', pane: 'p3' }] }] }],
  });
  const rTab = await closeHerdrSession({
    address: 't5s', mode: 'tab',
    execFn: async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'herdr-app' && args[0] === 'ls') return { code: 0, stdout: lsSingle, stderr: '' };
      return { code: 0, stdout: 'ok', stderr: '' };
    },
  });
  assert.equal(rTab.ok, true);
  assert.equal(rTab.via, 'tab.close');
  assert.deepEqual(calls.at(-1), ['herdr-app', 'do', 'tab.close', '--id', 'tb1', '--confirmed', 'true']);

  const rPane = await closeHerdrSession({
    address: 't6b', mode: 'tab',
    execFn: async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'herdr-app' && args[0] === 'ls') return { code: 0, stdout: lsMulti, stderr: '' };
      return { code: 0, stdout: 'ok', stderr: '' };
    },
  });
  assert.equal(rPane.ok, true);
  assert.equal(rPane.via, 'pane.close');
  assert.deepEqual(calls.at(-1), ['herdr-app', 'do', 'pane.close', '--pane', 'p3']);

  const rKill = await closeHerdrSession({
    address: 'box/t9', mode: 'kill',
    execFn: async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(rKill.ok, true);
  assert.equal(rKill.via, 'hc-kill');
  assert.deepEqual(calls.at(-1), ['hc', 'kill', 'box/t9']);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hcm-close-'));
  const closed = [];
  const bridge = {
    listMachines: async () => [],
    listTerminals: async () => [],
    getDori: async () => null,
    closeSession: async (req) => { closed.push(req); return { ok: true, via: 'tab.close', address: req.address }; },
  };
  const server = http.createServer(createRouter({ bridge, dataDir: tmp }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const bad = await fetch(`http://127.0.0.1:${port}/api/session/close`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: 'dori://local', mode: 'tab' }),
    });
    assert.equal(bad.status, 400);

    const ok = await (await fetch(`http://127.0.0.1:${port}/api/session/close`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: 't5s', mode: 'tab' }),
    })).json();
    assert.equal(ok.ok, true);
    assert.deepEqual(closed[0], { address: 't5s', mode: 'tab' });
  } finally {
    server.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
