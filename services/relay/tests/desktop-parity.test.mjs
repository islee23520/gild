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

  const used = new Set();
  const autoA = resolveDesktopPersona({ address: 'mac-a/t150', workspace: 'proj-a', provider: 'agy' }, {}, used);
  const autoB = resolveDesktopPersona({ address: 'mac-a/t151', workspace: 'proj-a', provider: 'codex' }, {}, used);
  const autoC = resolveDesktopPersona({ address: 'mac-a/t152', workspace: 'proj-a', provider: 'agy' }, {}, used);
  assert.equal(autoA.displayName, 'proj-a');
  assert.equal(autoB.displayName, 'proj-a · Codex');
  assert.equal(autoC.displayName, 'proj-a · AGY');
  assert.equal(autoA.runtime, 'AGY');

  // Explicit Desktop tabLabel (e.g. renamed Herdr tab) takes precedence over workspace name & stale persona displayName.
  const tabWinsOverWs = resolveDesktopPersona(
    { address: 'mac-a/t1mr', workspace: 'cura-platform', tabLabel: '큐라', name: 'agy', provider: 'agy' },
    {},
    new Set(),
  );
  assert.equal(tabWinsOverWs.displayName, '큐라');
  const tabWinsOverOldOverride = resolveDesktopPersona(
    { address: 'win-a/t2mw', workspace: 'seoul-dengoku', tabLabel: '캐릭터 만들기', name: 'agy', provider: 'agy' },
    { 'win-a/t2mw': { displayName: '캐릭터작업', updatedAt: 1000 } },
    new Set(),
  );
  assert.equal(tabWinsOverOldOverride.displayName, '캐릭터 만들기');
  const genericTabUsesOverride = resolveDesktopPersona(
    { address: 'mac-a/t1jz', workspace: 'agy-omo-plugins', tabLabel: 'Antigravity', name: 'agy', provider: 'agy' },
    { 'mac-a/t1jz': { displayName: '플러그인 개선 작업', updatedAt: 1000 } },
    new Set(),
  );
  assert.equal(genericTabUsesOverride.displayName, '플러그인 개선 작업');

  // Generic tab labels aligned with Desktop session-duty must not override personas.json overrides.
  for (const genTab of ['Tab 2', 'Session 1', 'Agent', 'Sub-agent', 'claude-code', 'shell', 't17', 'C:\\Windows\\System32\\pwsh.exe', 'Resume conversation 12345678-1234-1234-1234-1234567890ab']) {
    const r = resolveDesktopPersona(
      { address: 'mac-a/t17', workspace: 'repo-z', tabLabel: genTab, name: 'agy', provider: 'agy' },
      { 'mac-a/t17': { displayName: '문서 작업', updatedAt: 1000 } },
      new Set(),
    );
    assert.equal(r.displayName, '문서 작업', `expected generic tab "${genTab}" not to override custom displayName`);
  }

  // Colliding explicit tabLabels disambiguate through usedNames.
  const tabUsed = new Set();
  const c1 = resolveDesktopPersona({ address: 'mac-a/t20', workspace: 'app', tabLabel: 'Build UI', provider: 'agy' }, {}, tabUsed);
  const c2 = resolveDesktopPersona({ address: 'mac-a/t21', workspace: 'app', tabLabel: 'Build UI', provider: 'codex' }, {}, tabUsed);
  const c3 = resolveDesktopPersona({ address: 'mac-a/t22', workspace: 'app', tabLabel: 'Build UI', provider: 'codex' }, {}, tabUsed);
  assert.equal(c1.displayName, 'Build UI');
  assert.equal(c2.displayName, 'Build UI · Codex');
  assert.equal(c3.displayName, 'Build UI #2');

  // >100 collisions on a 32-char base must terminate cleanly with reserved suffix space, and '#' prefixes normalize.
  const longBase = 'Refactor core infrastructure widgets';
  const bigUsed = new Set();
  const generated = new Set();
  for (let i = 0; i < 105; i += 1) {
    const res = resolveDesktopPersona({ address: `mac-a/x${i}`, workspace: 'app', tabLabel: `#${longBase}`, provider: 'agy' }, {}, bigUsed);
    assert.ok(res.displayName.length <= 36, `exceeded 36 chars: ${res.displayName}`);
    assert.equal(res.displayName.startsWith('#'), false);
    assert.equal(res.sessionTitle.startsWith('#'), false);
    generated.add(res.displayName.toLowerCase());
  }
  assert.equal(generated.size, 105);

  const hashCustom = resolveDesktopPersona(
    { address: 'mac-a/x200', workspace: 'app', tabLabel: 'Antigravity', provider: 'agy' },
    { 'mac-a/x200': { displayName: '#플러그인 작업', updatedAt: 1000 } },
    new Set(),
  );
  assert.equal(hashCustom.displayName, '플러그인 작업');

  // Trailing whitespace after 32-char slice must trim before usedNames lookup so colliding sessions disambiguate.
  const trimUsed = new Set();
  const tr1 = resolveDesktopPersona({ address: 'mac-a/x201', workspace: 'app', tabLabel: 'Build UI · API migration checks v2', provider: 'agy' }, {}, trimUsed);
  const tr2 = resolveDesktopPersona({ address: 'mac-a/x202', workspace: 'app', tabLabel: 'Build UI · API migration checks', provider: 'codex' }, {}, trimUsed);
  assert.equal(tr1.displayName, 'Build UI · API migration checks');
  assert.equal(tr2.displayName, 'Build UI · API migration che · Codex');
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
    assert.equal(pushed[0].theme, undefined);
    assert.equal(pushed[0].verbose, true);

    const titleRes = await (await fetch(`http://127.0.0.1:${port}/api/session/title`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: 'desk-a/t5s', title: '릴레이 안정화' }),
    })).json();
    assert.equal(titleRes.ok, true);
    assert.equal(titleRes.sessionTitle, '릴레이 안정화');

    const unpinRes = await (await fetch(`http://127.0.0.1:${port}/api/session/pin`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: 'desk-a/t5s', pinned: false, workspace: 'repo-x' }),
    })).json();
    assert.equal(unpinRes.ok, true);
    assert.equal(unpinRes.isPinned, false);
    const stAfterUnpin = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    assert.equal(stAfterUnpin.terminals[0].isPinned, false);

    const pinRes = await (await fetch(`http://127.0.0.1:${port}/api/session/pin`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: 'desk-a/t5s', pinned: true, label: 'repo-x', workspace: 'repo-x' }),
    })).json();
    assert.equal(pinRes.ok, true);
    assert.equal(pinRes.isPinned, true);
    const stAfterPin = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    assert.equal(stAfterPin.terminals[0].isPinned, true);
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

test('HCL-HIDE-DORI address-reuse guard preserves newer user session and /api/sidebar/archive + /api/artifact/review work end-to-end', async () => {
  const doriInfo = {
    detected: true,
    machine: null,
    roles: { lead: 't9p' },
    rolesMtimeMs: 100000,
    laneIds: [],
    laneKeys: ['bg-audit'],
  };
  const raw = [
    { address: 't9p', machine: null, name: 'antigravity', cwd: '/work/user-proj', where: 'user-proj / Antigravity', createdMs: 250000, provider: 'agy', status: 'idle', isAgent: true },
    { address: 't10', machine: null, name: 'bg-audit', cwd: '/work/user-proj', where: 'user-proj / bg-audit', createdMs: 100050, provider: 'agy', status: 'idle', isAgent: true },
    { address: 't11', machine: null, name: 'dori', cwd: '/srv/dori', where: '', createdMs: 100050, provider: 'omo', status: 'working', isAgent: true },
  ];
  const folded = foldTerminalsAndWorkspaces(raw, { doriInfo });
  const byAddr = new Map(folded.map((t) => [t.address, t]));
  assert.equal(byAddr.get('t9p').isDoriInternal, false, 'reused address created well after roles.json is preserved');
  assert.equal(byAddr.get('t10').isDoriInternal, false, 'user space session matching laneKey name is preserved');
  assert.equal(byAddr.get('t11').isDoriInternal, true, 'headless dori role session stays hidden');

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hcm-v020-'));
  const pushed = [];
  const sent = [];
  const keys = [];
  let screen = 'Review plan.md\n1. Approve\n2. Reject\nEnter to confirm';
  const bridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => [{ address: 't1', machine: null, name: 'agy', cwd: '/work/proj', where: 'proj / agy', provider: 'agy', status: 'blocked', isAgent: true }],
    getDori: async () => null,
    collectDesktopSnapshots: async () => [{
      host: 'local', present: true, sidebarMtime: 5000,
      sidebarState: { viewMode: 'projects', archived: [{ key: 'item:old-1', kind: 'item', id: 'old-1', label: 'old' }] },
    }],
    pushPrefsToDesktop: async (_m, patch) => { pushed.push(patch); },
    readScreen: async () => screen,
    sendKeys: async (addr, k) => { keys.push({ addr, k }); return { code: 0, stdout: '', stderr: '' }; },
    sendText: async (addr, text) => { sent.push({ addr, text }); return { code: 0, stdout: '', stderr: '' }; },
  };
  const server = http.createServer(createRouter({ bridge, dataDir: tmp }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const st = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    assert.equal(st.sidebarState.viewMode, 'projects');
    assert.equal(st.sidebarState.archived.length, 1);

    const arch = await (await fetch(`http://127.0.0.1:${port}/api/sidebar/archive`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'toggle', entry: { key: 'item:t1', kind: 'item', id: 't1', label: 'proj' } }),
    })).json();
    assert.equal(arch.ok, true);
    assert.equal(arch.sidebarState.archived.some((e) => e.key === 'item:t1'), true);
    assert.equal(pushed.some((p) => p.sidebarState), true);

    const batchArch = await (await fetch(`http://127.0.0.1:${port}/api/sidebar/archive`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'archiveBatch',
        entries: [
          { key: 'session:local:agy:s1', kind: 'item', id: 's1', label: 'Session 1', folder: '/work/a' },
          { key: 'session:macbook:codex:s2', kind: 'item', id: 's2', label: 'Session 2', folder: '/work/b' },
        ],
      }),
    })).json();
    assert.equal(batchArch.ok, true);
    assert.equal(batchArch.sidebarState.archived.some((e) => e.key === 'session:local:agy:s1'), true);
    assert.equal(batchArch.sidebarState.archived.some((e) => e.key === 'session:macbook:codex:s2'), true);

    const batchUnarch = await (await fetch(`http://127.0.0.1:${port}/api/sidebar/archive`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'unarchiveBatch',
        keys: ['session:local:agy:s1', 'session:macbook:codex:s2'],
      }),
    })).json();
    assert.equal(batchUnarch.ok, true);
    assert.equal(batchUnarch.sidebarState.archived.some((e) => e.key === 'session:local:agy:s1'), false);
    assert.equal(batchUnarch.sidebarState.archived.some((e) => e.key === 'session:macbook:codex:s2'), false);

    const appMenu = await (await fetch(`http://127.0.0.1:${port}/api/artifact/review`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: 't1', action: 'approve', artifactName: 'plan.md' }),
    })).json();
    assert.equal(appMenu.ok, true);
    assert.equal(appMenu.via, 'tui-menu');
    assert.deepEqual(keys[0], { addr: 't1', k: ['1', 'enter'] });

    screen = 'idle prompt >';
    const rev = await (await fetch(`http://127.0.0.1:${port}/api/artifact/review`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: 't1', action: 'comment', artifactName: 'plan.md', comment: 'Add rollback step' }),
    })).json();
    assert.equal(rev.ok, true);
    assert.equal(rev.via, 'chat');
    assert.match(sent[0].text, /Review feedback on plan\.md: Add rollback step/);
  } finally {
    server.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
