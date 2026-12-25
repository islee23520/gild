import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mergeDesktopSnapshots, resolveDesktopPersona } from '../server/desktop-sync.mjs';
import { createRouter } from '../server/routes.mjs';
import { foldTerminalsAndWorkspaces, parseWhereField } from '../server/terminal-rules.mjs';
import { extractTurnAttachments } from '../server/turn-artifacts.mjs';

test('terminal-rules matches desktop space where, hides Dori dedicated roles/children/headless lanes, and folds cross-machine parent aliases', () => {
  assert.deepEqual(parseWhereField('demo-space / Antigravity'), { spaceName: 'demo-space', tabLabel: 'Antigravity' });

  const doriInfo = {
    detected: true,
    machine: null,
    roles: { lead: 't9p', duty: 't9q', 'duty-loop': 't9r' },
    laneIds: ['t100'],
    laneKeys: ['bg-audit'],
  };
  const pins = [{ key: 'item:linux-a/t5s', kind: 'item', id: 'linux-a/t5s', label: 'demo-space', machine: 'linux-a', spaceName: 'demo-space' }];
  const personas = { 'linux-a/t5s': { displayName: 'Cora', role: 'Architect', updatedAt: 1000 } };

  const raw = [
    { address: 't9p', machine: null, name: 'dori', cwd: '/srv/ws', where: '', parent: null, provider: 'omo', status: 'working', isAgent: true },
    { address: 't9q', machine: null, name: 'duty', cwd: '/srv/ws', where: '', parent: null, provider: 'omo', status: 'idle', isAgent: true },
    { address: 't10g', machine: null, name: 'review-log', cwd: '/srv/ws', where: '', parent: 't9p', provider: 'generic', status: null, isAgent: false },
    { address: 't100', machine: null, name: 'bg-audit', cwd: '/srv/ws/audit', where: '', parent: null, provider: 'agy', status: 'working', isAgent: true },
    { address: 'linux-a/t5s', machine: 'linux-a', name: 'antigravity', cwd: '/home/dev', where: 'demo-space / Antigravity', parent: null, provider: 'agy', status: 'working', isAgent: true },
    { address: 'mac-a/t150', machine: 'mac-a', name: 'antigravity', cwd: '/work/proj-a', where: 'proj-a / Antigravity', parent: null, provider: 'agy', status: 'working', isAgent: true },
    { address: 't9n', machine: null, name: 'codex-sub', cwd: '/work/proj-a', where: 'proj-a / Antigravity', parent: 'mac-alias/t150', provider: 'codex', status: 'working', isAgent: true },
  ];

  const folded = foldTerminalsAndWorkspaces(raw, { doriInfo, personas, pins });
  const byAddr = new Map(folded.map((t) => [t.address, t]));

  assert.equal(byAddr.get('t9p').isDoriInternal, true);
  assert.equal(byAddr.get('t9q').isDoriInternal, true);
  assert.equal(byAddr.get('t10g').isDoriInternal, true);
  assert.equal(byAddr.get('t100').isDoriInternal, true);

  const linuxRoot = byAddr.get('linux-a/t5s');
  assert.equal(linuxRoot.isDoriInternal, false);
  assert.equal(linuxRoot.workspace, 'demo-space');
  assert.equal(linuxRoot.tabLabel, 'Antigravity');
  assert.equal(linuxRoot.displayName, 'Cora');
  assert.equal(linuxRoot.role, 'Architect');
  assert.equal(linuxRoot.isPinned, true);

  const macRoot = byAddr.get('mac-a/t150');
  assert.equal(macRoot.isSubAgent, false);
  assert.equal(macRoot.children.length, 1);
  assert.equal(macRoot.children[0].address, 't9n');
  assert.equal(byAddr.get('t9n').isSubAgent, true);

  const autoPersona = resolveDesktopPersona({ address: 'mac-a/t150', provider: 'agy' }, {});
  assert.ok(autoPersona.displayName.length > 0);
  assert.equal(autoPersona.runtime, 'AGY');
});

test('desktop-sync merges settings across machines and /api/state excludes Dori dedicated sessions while syncing prefs bi-directionally', async () => {
  const merged = mergeDesktopSnapshots([
    { host: 'desk-a', present: true, prefs: { verbose: false, viewMode: 'chat' }, prefsMtime: 5000, appearance: 'dark', settingsMtime: 6000, pins: [{ key: 'item:desk-a/t5s', kind: 'item', id: 'desk-a/t5s', label: 'repo-x' }], pinsMtime: 4000, personas: { byAddress: { 'desk-a/t5s': { displayName: 'Milo', updatedAt: 200 } } }, personasMtime: 4000 },
    { host: 'desk-b', present: true, prefs: { verbose: true }, prefsMtime: 3000, pins: [{ key: 'space:sp1', kind: 'space', id: 'sp1', label: 'repo-y', spaceName: 'repo-y' }], pinsMtime: 4500, personas: { byAddress: { 'desk-a/t5s': { displayName: 'Old', updatedAt: 100 } } }, personasMtime: 3000 },
  ], { theme: 'system', verbose: true, updatedAt: 1000 });

  assert.equal(merged.verbose, false);
  assert.equal(merged.theme, 'dark');
  assert.equal(merged.pins.length, 2);
  assert.equal(merged.personas['desk-a/t5s'].displayName, 'Milo');
  assert.deepEqual(merged.sources, ['desk-a', 'desk-b']);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hcm-parity-'));
  const pushed = [];
  const bridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }, { name: 'desk-a', label: 'desk-a', status: 'ready' }],
    listTerminals: async () => [
      { address: 't9p', machine: null, name: 'dori', cwd: '/ws', where: '', parent: null, provider: 'omo', status: 'working', isAgent: true },
      { address: 'desk-a/t5s', machine: 'desk-a', name: 'antigravity', cwd: '/home/u', where: 'repo-x / Antigravity', parent: null, provider: 'agy', status: 'working', isAgent: true },
    ],
    getDori: async () => ({ detected: true, label: 'Direct Bot', machine: null, address: 'dori://local', roles: { lead: 't9p' }, laneIds: [], laneKeys: [] }),
    collectDesktopSnapshots: async () => [
      { host: 'desk-a', present: true, prefs: { verbose: false }, prefsMtime: 9000, appearance: 'dark', settingsMtime: 9000, pins: [{ key: 'item:desk-a/t5s', kind: 'item', id: 'desk-a/t5s', label: 'repo-x' }], pinsMtime: 9000, personas: { byAddress: {} }, personasMtime: 0 },
    ],
    pushPrefsToDesktop: async (_m, patch) => { pushed.push(patch); },
  };

  const server = http.createServer(createRouter({ bridge, dataDir: tmp }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const st = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    assert.equal(st.terminals.length, 1);
    assert.equal(st.terminals[0].address, 'desk-a/t5s');
    assert.equal(st.terminals[0].workspace, 'repo-x');
    assert.equal(st.terminals[0].isPinned, true);
    assert.equal(st.doriHcSessions.length, 1);
    assert.equal(st.doriHcSessions[0].address, 't9p');
    assert.equal(st.syncedSettings.theme, 'dark');
    assert.equal(st.syncedSettings.verbose, false);

    const postRes = await (await fetch(`http://127.0.0.1:${port}/api/prefs`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ theme: 'light', verbose: true }),
    })).json();
    assert.equal(postRes.theme, 'light');
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].theme, 'light');

    const titleRes = await (await fetch(`http://127.0.0.1:${port}/api/session/title`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: 'desk-a/t5s', title: '릴레이 안정화' }),
    })).json();
    assert.equal(titleRes.ok, true);
    assert.equal(titleRes.sessionTitle, '릴레이 안정화');
    assert.equal(titleRes.isCustomTitle, true);
    const st2 = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    assert.equal(st2.terminals[0].sessionTitle, '릴레이 안정화');
    assert.equal(st2.terminals[0].isCustomTitle, true);
  } finally {
    server.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('extractTurnAttachments follows HCL-DIRECT-ARTIFACT contract: inline image/doc dedup and traversal blocking', () => {
  const res = extractTurnAttachments({
    text: 'Check /tmp/demo/shot.png and /tmp/demo/report.md and /tmp/../etc/passwd',
    artifacts: [
      { id: 'a1', name: 'shot.png', path: '/tmp/demo/shot.png', kind: 'image', machine: 'host-a' },
      { id: 'a1', name: 'dup.png', path: '/tmp/demo/shot.png', kind: 'image', machine: 'host-a' },
      { name: 'evil.md', path: '/tmp/a/../../secret.md', kind: 'doc' },
      { name: 'report.md', path: '/tmp/demo/report.md', kind: 'doc', machine: 'host-a', originSender: 'bot' },
    ],
    media: [{ path: '/tmp/demo/shot.png', label: 'shot.png', machine: 'host-a' }],
  }, 'host-a');

  assert.equal(res.media.length, 1);
  assert.equal(res.media[0].path, '/tmp/demo/shot.png');
  assert.equal(res.artifacts.length, 2);
  assert.equal(res.artifacts.some((a) => a.path.includes('..')), false);
  const doc = res.artifacts.find((a) => a.kind === 'doc');
  assert.equal(doc.name, 'report.md');
  assert.equal(doc.originSender, 'bot');
});
