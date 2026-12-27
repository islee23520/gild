import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildFleetResumeHcArgs,
  collectOnlineFleetMachines,
  filterFleetSessions,
  folderLabelFromCwd,
  loadFleetSessions,
  matchLiveTerminalForSession,
  mergeFleetSessions,
  openOrResumeFleetSession,
  parseSpawnedTerminalAddress,
} from '../mods/chat-layout/lib/fleet-sessions.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';
const UUID_D = '44444444-4444-4444-8444-444444444444';

const makeFakeCx = () => {
  const pending = [];
  const cx = {
    notify() {},
    timer: { after(_ms, fn) { fn(); } },
    spawn(fn) { pending.push(Promise.resolve().then(() => fn(cx))); },
    async flush() { while (pending.length) await pending.shift(); },
  };
  return cx;
};

const countPureLoc = (src) => {
  let inBlock = false;
  let count = 0;
  for (const raw of src.split('\n')) {
    let s = raw.trim();
    if (!s) continue;
    if (inBlock) {
      const end = s.indexOf('*/');
      if (end === -1) continue;
      inBlock = false;
      s = s.slice(end + 2).trim();
      if (!s) continue;
    }
    if (s.startsWith('//')) continue;
    if (s.startsWith('/*')) {
      const end = s.indexOf('*/', 2);
      if (end === -1) { inBlock = true; continue; }
      s = s.slice(end + 2).trim();
      if (!s) continue;
    }
    count += 1;
  }
  return count;
};

test('collectOnlineFleetMachines keeps local and online remotes while skipping unavailable hosts', () => {
  const list = collectOnlineFleetMachines([
    { name: 'node-b', layout: 'unavailable' },
    { name: 'node-a', layout: 'ready' },
    { name: 'node-c', layout: 'ready' },
  ]);
  assert.deepEqual(list.map((m) => m.name), [null, 'node-a', 'node-c']);
});

test('mergeFleetSessions aggregates multi-machine sessions, matches live terminals accurately, and filters by provider & query', () => {
  const liveTerminals = [
    { address: 't1', state: 'live', status: 'working', argv: ['agy', '--resume', UUID_A], cwd: '/work/alpha' },
    { address: 'node-a/t7', machine: 'node-a', state: 'live', status: 'idle', program: { key: 'codex' }, cwd: '/srv/beta' },
    { address: 'node-a/t8', machine: 'node-a', state: 'live', status: 'idle', argv: ['claude', '--resume', UUID_D], cwd: '/srv/gamma' },
  ];
  const merged = mergeFleetSessions({
    perMachineResults: [
      {
        machine: null,
        items: [
          { id: UUID_A, provider: 'agy', title: 'Alpha UI polish', cwd: '/work/alpha', time: 1000 },
          { id: UUID_C, provider: 'claude', title: 'Old local task', cwd: '/work/old', time: 5000 },
        ],
      },
      {
        machine: 'node-a',
        items: [
          { id: UUID_B, provider: 'codex', title: 'Beta build fix', cwd: '/srv/beta', time: 2000 },
          { id: UUID_C, provider: 'claude', title: 'Closed gamma task', cwd: '/srv/gamma', time: 4000 },
        ],
      },
    ],
    liveTerminals,
  });

  assert.equal(merged.length, 4);
  const byKey = new Map(merged.map((s) => [s.key, s]));
  // Exact UUID match on local
  assert.equal(byKey.get(`local:agy:${UUID_A}`).isLive, true);
  assert.equal(byKey.get(`local:agy:${UUID_A}`).liveAddress, 't1');
  // Fallback provider+cwd match on remote node-a when live terminal has no explicit UUID
  assert.equal(byKey.get(`node-a:codex:${UUID_B}`).isLive, true);
  assert.equal(byKey.get(`node-a:codex:${UUID_B}`).liveAddress, 'node-a/t7');
  // Do NOT falsely match node-a/t8 because it has a DIFFERENT explicit UUID_D
  assert.equal(byKey.get(`node-a:claude:${UUID_C}`).isLive, false);
  assert.equal(folderLabelFromCwd('C:\\Users\\dev\\my-proj\\'), 'my-proj');

  // Live sessions sort before closed sessions
  assert.equal(merged[0].isLive, true);
  assert.equal(merged[1].isLive, true);
  assert.equal(merged[2].isLive, false);

  // Provider + search filtering
  assert.equal(filterFleetSessions(merged, { provider: 'codex' }).length, 1);
  assert.equal(filterFleetSessions(merged, { query: 'node-a' }).length, 2);
  assert.equal(filterFleetSessions(merged, { provider: 'agy', query: 'alpha' }).length, 1);
  assert.equal(matchLiveTerminalForSession({ id: UUID_C, provider: 'claude', cwd: '/srv/gamma', machine: 'node-a' }, liveTerminals), null);
});

test('buildFleetResumeHcArgs generates exact hc run attach args for local & remote workspaces', () => {
  assert.deepEqual(
    buildFleetResumeHcArgs({ provider: 'agy', id: UUID_A, cwd: '/work/alpha', machine: null }),
    ['run', '--json', '--bg', '--keep', '--no-parent', '--cwd', '/work/alpha', '--', 'agy', '--resume', UUID_A],
  );
  assert.deepEqual(
    buildFleetResumeHcArgs({ provider: 'codex', id: UUID_B, cwd: '/srv/beta', machine: 'node-a' }),
    ['run', '--json', '--bg', '--keep', '--no-parent', '--on', 'node-a', '--cwd', '/srv/beta', '--', 'codex', 'resume', '--all', UUID_B, '-C', '/srv/beta'],
  );
  assert.deepEqual(
    buildFleetResumeHcArgs({ provider: 'claude', id: UUID_C, cwd: '/srv/gamma', machine: 'node-b' }),
    ['run', '--json', '--bg', '--keep', '--no-parent', '--on', 'node-b', '--cwd', '/srv/gamma', '--', 'claude', '--resume', UUID_C],
  );
  assert.equal(buildFleetResumeHcArgs({ provider: 'agy', id: 'not-a-uuid', cwd: '/work/alpha' }), null);
  assert.equal(parseSpawnedTerminalAddress('{"address":"t9"}', 'node-a'), 'node-a/t9');
  assert.equal(parseSpawnedTerminalAddress('{"address":"node-a/t9"}', 'node-a'), 'node-a/t9');
});

test('loadFleetSessions queries online machines in parallel and openOrResumeFleetSession focuses live or resumes closed sessions', async () => {
  const view = {};
  const cx = makeFakeCx();
  const probedMachines = [];
  const deps = {
    checking: () => false,
    appHome: () => '/app',
    readTextFile: async () => 'print("[]")',
    machines: () => [{ name: 'node-a', layout: 'ready' }, { name: 'node-off', layout: 'unavailable' }],
    exec: async (_cmd, _args, opts) => {
      probedMachines.push(opts?.on || 'local');
      if (opts?.on === 'node-a') {
        return { code: 0, stdout: JSON.stringify([{ id: UUID_B, provider: 'codex', title: 'Remote Fix', cwd: '/srv/beta', time: 2000 }]) };
      }
      return { code: 0, stdout: JSON.stringify([{ id: UUID_A, provider: 'agy', title: 'Local Task', cwd: '/work/alpha', time: 3000 }]) };
    },
  };

  assert.equal(loadFleetSessions(view, cx, deps, { force: false }), true);
  await cx.flush();
  assert.deepEqual(probedMachines.sort(), ['local', 'node-a']);
  assert.equal(view.fleetSessions.rawPerMachine.length, 2);
  // Cached within TTL unless force: true
  assert.equal(loadFleetSessions(view, cx, deps, { force: false }), false);
  assert.equal(loadFleetSessions(view, cx, deps, { force: true }), true);
  await cx.flush();

  // Clicking live session focuses directly without spawning hc
  const runs = [];
  const hcCalls = [];
  const sharedMap = new Map();
  const liveSess = { key: `local:agy:${UUID_A}`, id: UUID_A, provider: 'agy', machine: null, machineLabel: 'local', cwd: '/work/alpha', folder: 'alpha', title: 'Local Task', isLive: true, liveAddress: 't1' };
  openOrResumeFleetSession(view, liveSess, cx, {
    checking: () => false,
    panes: () => [{ terminal: 't1' }],
    run: (cmd, args) => runs.push([cmd, args]),
    hc: async (args) => { hcCalls.push(args); return { code: 0, stdout: '{}' }; },
    setShared: (k, v) => sharedMap.set(k, v),
  });
  assert.equal(hcCalls.length, 0);
  assert.deepEqual(runs, [['agent.focus', { terminal: 't1' }]]);

  // Clicking closed remote session runs hc run and focuses spawned terminal
  runs.length = 0;
  const closedSess = { key: `node-a:codex:${UUID_B}`, id: UUID_B, provider: 'codex', machine: 'node-a', machineLabel: 'node-a', cwd: '/srv/beta', folder: 'beta', title: 'Remote Fix', isLive: false, liveAddress: '' };
  openOrResumeFleetSession(view, closedSess, cx, {
    checking: () => false,
    panes: () => [],
    terminals: () => [{ address: 'node-a/t42', state: 'live' }],
    run: (cmd, args) => runs.push([cmd, args]),
    hc: async (args) => { hcCalls.push(args); return { code: 0, stdout: '{"address":"t42"}' }; },
    setShared: (k, v) => sharedMap.set(k, v),
    notify: () => {},
  });
  await cx.flush();
  assert.deepEqual(hcCalls[0], ['run', '--json', '--bg', '--keep', '--no-parent', '--on', 'node-a', '--cwd', '/srv/beta', '--', 'codex', 'resume', '--all', UUID_B, '-C', '/srv/beta']);
  assert.deepEqual(runs, [['terminal.keep', { terminal: 'node-a/t42' }]]);
});

test('all touched and newly added chat-layout files stay <= 250 pure LOC and expose required UI controls', async () => {
  const files = [
    'main.js',
    'lib/voice-call.js',
    'lib/voice-call-actions.js',
    'lib/fleet-sessions.js',
    'ui/voice-call-bar.js',
    'ui/composer.js',
    'ui/sidebar.js',
    'ui/sidebar-sessions-tab.js',
    'ui/members-panel.js',
    'ui/persona-editor.js',
    'ui/persona-mention-menu.js',
    'ui/project-room-feed.js',
    'ui/messages.js',
    'ui/sidebar-machines.js',
    'ui/sidebar-projects.js',
    'ui/right-sidebar.js',
    'ui/dag-graph-view.js',
    'ui/dori-summon-card.js',
  ];
  for (const rel of files) {
    const src = await fs.readFile(path.join(ROOT, 'mods', 'chat-layout', rel), 'utf8');
    const loc = countPureLoc(src);
    assert.ok(loc <= 250, `${rel} exceeded 250 pure LOC (${loc})`);
  }
  const composerSrc = await fs.readFile(path.join(ROOT, 'mods', 'chat-layout', 'ui', 'composer.js'), 'utf8');
  assert.match(composerSrc, /stop-agent-btn/);
  assert.match(composerSrc, /에이전트 실행 중단 \(Esc\)/);
  const sidebarSrc = await fs.readFile(path.join(ROOT, 'mods', 'chat-layout', 'ui', 'sidebar.js'), 'utf8');
  assert.match(sidebarSrc, /sb-tab-sessions/);
  const voiceBarSrc = await fs.readFile(path.join(ROOT, 'mods', 'chat-layout', 'ui', 'voice-call-bar.js'), 'utf8');
  assert.match(voiceBarSrc, /voice-call-mute-btn/);
});
