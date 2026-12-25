import test from 'node:test';
import assert from 'node:assert/strict';
import { createHcBridge } from '../server/hc-bridge.mjs';
import { createProbeCache } from '../server/probe-cache.mjs';

test('createProbeCache coalesces concurrent in-flight loads, serves TTL hits, and invalidates prefixes', async () => {
  const cache = createProbeCache({ maxEntries: 4 });
  let calls = 0;
  const load = () => new Promise((r) => setTimeout(() => { calls += 1; r({ n: calls }); }, 15));

  const [a, b] = await Promise.all([
    cache.getOrLoad('git:t1|all|1', 5000, load),
    cache.getOrLoad('git:t1|all|1', 5000, load),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);

  const c = await cache.getOrLoad('git:t1|all|1', 5000, load);
  assert.equal(calls, 1);
  assert.deepEqual(c, { n: 1 });

  cache.invalidatePrefix('git:t1');
  const d = await cache.getOrLoad('git:t1|all|1', 5000, load);
  assert.equal(calls, 2);
  assert.deepEqual(d, { n: 2 });
});

test('createHcBridge caches listMachines and invalidates config/dag probes on writes', async () => {
  const counts = { machines: 0, configRead: 0, configWrite: 0 };
  const fakeExec = async (cmd, args) => {
    if (args[0] === 'machine' && args[1] === 'ls') {
      counts.machines += 1;
      return { code: 0, stdout: JSON.stringify({ machines: [{ name: 'node-a', state: 'connected' }] }), stderr: '' };
    }
    if (args.includes('read')) {
      counts.configRead += 1;
      return { code: 0, stdout: JSON.stringify({ fields: [{ key: 'model', value: 'v1' }] }), stderr: '' };
    }
    if (args.includes('write')) {
      counts.configWrite += 1;
      return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: '' };
    }
    return { code: 0, stdout: '{}', stderr: '' };
  };

  const bridge = createHcBridge(fakeExec);
  const [m1, m2] = await Promise.all([bridge.listMachines(), bridge.listMachines()]);
  assert.equal(counts.machines, 1);
  assert.equal(m1.length, 2);
  assert.equal(m2.length, 2);

  const tm = { address: 't1', provider: 'agy', cwd: '/tmp' };
  await bridge.readConfig(tm);
  await bridge.readConfig(tm);
  assert.equal(counts.configRead, 1);

  await bridge.writeConfig(tm, 'model', 'v2');
  await bridge.readConfig(tm);
  assert.equal(counts.configWrite, 1);
  assert.equal(counts.configRead, 2);
});
