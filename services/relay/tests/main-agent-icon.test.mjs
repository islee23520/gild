import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRouter } from '../server/routes.mjs';

test('/api/prefs persists valid mainAgentIcon presets and ignores unknown values', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-icon-prefs-'));
  const bridge = {
    listMachines: async () => [],
    listTerminals: async () => [],
    getDori: async () => ({ detected: false }),
  };
  const router = createRouter({ bridge, dataDir: tmp, authToken: 'tok-icon' });
  const server = http.createServer((req, res) => router(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { Authorization: 'Bearer tok-icon', 'Content-Type': 'application/json' };
  try {
    const initial = await (await fetch(`${base}/api/prefs`, { headers: hdrs })).json();
    assert.equal(initial.mainAgentIcon, 'default');

    const updated = await (await fetch(`${base}/api/prefs`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ mainAgentIcon: '  AGY ' }),
    })).json();
    assert.equal(updated.mainAgentIcon, 'agy');

    const rejected = await (await fetch(`${base}/api/prefs`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ mainAgentIcon: 'unknown-icon' }),
    })).json();
    assert.equal(rejected.mainAgentIcon, 'agy');

    const state = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(state.prefs.mainAgentIcon, 'agy');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
