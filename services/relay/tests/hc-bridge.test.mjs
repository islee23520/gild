import assert from 'node:assert/strict';
import test from 'node:test';
import { createHcBridge, foldTerminalsAndWorkspaces, isAgentTerminal, splitAddress } from '../server/hc-bridge.mjs';

test('foldTerminalsAndWorkspaces folds live child sub-lanes under root parent and excludes non-agents', () => {
  assert.equal(isAgentTerminal({ foreground: { name: 'mole' }, status: 'idle' }), false);
  assert.equal(isAgentTerminal({ agent: 'mole', program: { key: 'mole', name: 'mole', agent: true }, status: { app: 'mole', state: 'working' }, foreground: { argv: ['/bin/bash', '/opt/homebrew/bin/mo'], name: 'bash' } }), false);
  assert.equal(isAgentTerminal({ name: 'mo', agent: 'mo', status: 'working' }), false);
  assert.equal(isAgentTerminal({ name: 'shell', status: 'idle' }), false);
  assert.equal(isAgentTerminal({ foreground: { name: 'agy' }, status: 'working' }), true);
  assert.deepEqual(splitAddress('dori://host-a'), { machine: 'host-a', bare: 'dori://host-a', isDori: true });

  const folded = foldTerminalsAndWorkspaces([
    { address: 'host-a/t1', cwd: '/work/app-one', name: 'agy', isAgent: true, parent: null },
    { address: 'host-a/t2', cwd: '/work/app-one-wt', name: 'codex', isAgent: true, parent: 'host-a/t1' },
    { address: 'host-a/t3', cwd: '/work/app-two', name: 'agy', isAgent: true, parent: null },
  ]);
  const roots = folded.filter((t) => !t.isSubAgent);
  assert.deepEqual(roots.map((t) => [t.address, t.workspace, t.children.length]), [
    ['host-a/t1', 'app-one', 1],
    ['host-a/t3', 'app-two', 0],
  ]);
});

test('createHcBridge.listMachines includes dynamic local hostName alongside remote machines', async () => {
  const prev = process.env.HERDR_HOST_LABEL;
  process.env.HERDR_HOST_LABEL = 'relay-hub.local';
  try {
    const bridge = createHcBridge(async () => ({ code: 0, stdout: JSON.stringify([{ name: 'host-a', state: 'ready' }]), stderr: '' }));
    const list = await bridge.listMachines();
    assert.equal(list[0].name, null);
    assert.equal(list[0].hostName, 'relay-hub');
    assert.equal(list[1].name, 'host-a');
  } finally {
    if (prev === undefined) delete process.env.HERDR_HOST_LABEL;
    else process.env.HERDR_HOST_LABEL = prev;
  }
});
