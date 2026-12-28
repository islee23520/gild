import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  archiveKeyForFleetSession,
  buildFleetResumeHcArgs,
  collectOnlineFleetMachines,
  detectTerminalProvider,
  extractTerminalSessionId,
  filterFleetSessions,
  folderLabelFromCwd,
  loadFleetSessions,
  matchLiveTerminalForSession,
  mergeFleetSessions,
  openOrResumeFleetSession,
  parseSpawnedTerminalAddress,
  partitionFleetSessions,
} from '../mods/chat-layout/lib/fleet-sessions.js';
import { RESUME_PROVIDERS, buildResumeArgv, validId } from '../mods/chat-layout/lib/session-history.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PROBE = path.join(ROOT, 'mods', 'chat-layout', 'providers', 'history_probe.py');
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

const countPureLoc = (src, rel = '') => {
  const isPy = rel.endsWith('.py');
  let inBlock = false;
  let count = 0;
  for (const raw of src.split('\n')) {
    let s = raw.trim();
    if (!s) continue;
    if (isPy) {
      if (s.startsWith('#')) continue;
      count += 1;
      continue;
    }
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

test('mergeFleetSessions aggregates multi-machine sessions, matches live terminals accurately, and supports all installed providers', () => {
  const liveTerminals = [
    { address: 't1', state: 'live', status: 'working', argv: ['agy', '--resume', UUID_A], cwd: '/work/alpha' },
    { address: 'node-a/t7', machine: 'node-a', state: 'live', status: 'idle', program: { key: 'codex' }, cwd: '/srv/beta' },
    { address: 'node-a/t8', machine: 'node-a', state: 'live', status: 'idle', argv: ['claude', '--resume', UUID_D], cwd: '/srv/gamma' },
    { address: 't9', state: 'live', status: 'working', argv: ['omo', '--session', 'omo_sess-01'], cwd: '/work/omo-repo' },
    { address: 't10', state: 'live', status: 'idle', argv: ['opencode', '--session', 'ses_oc99.v1'], cwd: '/work/oc-repo' },
  ];
  const merged = mergeFleetSessions({
    perMachineResults: [
      {
        machine: null,
        items: [
          { id: UUID_A, provider: 'agy', title: 'Alpha UI polish', cwd: '/work/alpha', time: 1000 },
          { id: UUID_C, provider: 'claude', title: 'Old local task', cwd: '/work/old', time: 5000 },
          { id: 'omo_sess-01', provider: 'omo', title: 'OmO pipeline', cwd: '/work/omo-repo', time: 2500, sessionFile: '/home/u/.omo/agent/sessions/s1.jsonl' },
          { id: 'ses_oc99.v1', provider: 'opencode', title: 'OpenCode audit', cwd: '/work/oc-repo', time: 2400 },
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

  assert.equal(merged.length, 6);
  const byKey = new Map(merged.map((s) => [s.key, s]));
  assert.equal(byKey.get(`local:agy:${UUID_A}`).isLive, true);
  assert.equal(byKey.get(`local:agy:${UUID_A}`).liveAddress, 't1');
  assert.equal(byKey.get(`node-a:codex:${UUID_B}`).isLive, true);
  assert.equal(byKey.get(`node-a:codex:${UUID_B}`).liveAddress, 'node-a/t7');
  assert.equal(byKey.get(`node-a:claude:${UUID_C}`).isLive, false);
  assert.equal(byKey.get('local:omo:omo_sess-01').isLive, true);
  assert.equal(byKey.get('local:omo:omo_sess-01').liveAddress, 't9');
  assert.equal(byKey.get('local:omo:omo_sess-01').sessionFile, '/home/u/.omo/agent/sessions/s1.jsonl');
  assert.equal(byKey.get('local:opencode:ses_oc99.v1').isLive, true);
  assert.equal(byKey.get('local:opencode:ses_oc99.v1').liveAddress, 't10');
  assert.equal(folderLabelFromCwd('C:\\Users\\dev\\my-proj\\'), 'my-proj');

  // Live sessions sort before closed sessions
  assert.equal(merged[0].isLive, true);
  assert.equal(merged[3].isLive, true);
  assert.equal(merged[4].isLive, false);

  // Unified query filtering across all providers
  assert.equal(filterFleetSessions(merged, { query: 'node-a' }).length, 2);
  assert.equal(filterFleetSessions(merged, { query: 'opencode' }).length, 1);
  assert.equal(filterFleetSessions(merged, { provider: 'codex' }).length, 1);
  assert.equal(matchLiveTerminalForSession({ id: UUID_C, provider: 'claude', cwd: '/srv/gamma', machine: 'node-a' }, liveTerminals), null);
});

test('buildResumeArgv & buildFleetResumeHcArgs support agy, codex, claude, omo, and opencode', () => {
  assert.deepEqual(RESUME_PROVIDERS, ['claude', 'codex', 'agy', 'omo', 'opencode']);
  assert.equal(validId('omo_sess-01', 'omo'), true);
  assert.equal(validId('ses_01abc.xyz', 'opencode'), true);
  assert.equal(validId('omo_sess-01', 'agy'), false);
  assert.equal(validId('--inject', 'omo'), false);
  assert.equal(validId('../escape', 'opencode'), false);

  assert.deepEqual(buildResumeArgv('omo', 'omo_sess-01', '/work/alpha', '/tmp/s1.jsonl'), ['omo', '--session', '/tmp/s1.jsonl']);
  assert.deepEqual(buildResumeArgv('omo', 'omo_sess-01', '/work/alpha'), ['omo', '--session', 'omo_sess-01']);
  assert.deepEqual(buildResumeArgv('opencode', 'ses_01abc.xyz', '/work/alpha'), ['opencode', '--session', 'ses_01abc.xyz']);
  assert.equal(buildResumeArgv('opencode', '../bad', '/work/alpha'), null);

  assert.deepEqual(
    buildFleetResumeHcArgs({ provider: 'agy', id: UUID_A, cwd: '/work/alpha', machine: null }),
    ['run', '--json', '--bg', '--keep', '--no-parent', '--cwd', '/work/alpha', '--', 'sh', '-lc', 'exec "$@"', '_', 'agy', '--resume', UUID_A],
  );
  assert.deepEqual(
    buildFleetResumeHcArgs({ provider: 'agy', id: UUID_A, cwd: 'E:\\git\\alpha', machine: 'win-box' }),
    ['run', '--json', '--bg', '--keep', '--no-parent', '--on', 'win-box', '--cwd', 'E:\\git\\alpha', '--', 'cmd.exe', '/c', 'agy', '--resume', UUID_A],
  );
  assert.deepEqual(
    buildFleetResumeHcArgs({ provider: 'codex', id: UUID_B, cwd: '/srv/beta', machine: 'node-a' }),
    ['run', '--json', '--bg', '--keep', '--no-parent', '--on', 'node-a', '--cwd', '/srv/beta', '--', 'sh', '-lc', 'exec "$@"', '_', 'codex', 'resume', '--all', UUID_B, '-C', '/srv/beta'],
  );
  assert.deepEqual(
    buildFleetResumeHcArgs({ provider: 'claude', id: UUID_C, cwd: '/srv/gamma', machine: 'node-b' }),
    ['run', '--json', '--bg', '--keep', '--no-parent', '--on', 'node-b', '--cwd', '/srv/gamma', '--', 'sh', '-lc', 'exec "$@"', '_', 'claude', '--resume', UUID_C],
  );
  assert.deepEqual(
    buildFleetResumeHcArgs({ provider: 'omo', id: 'omo_sess-01', cwd: '/work/omo', sessionFile: '/data/s1.jsonl', machine: null }),
    ['run', '--json', '--bg', '--keep', '--no-parent', '--cwd', '/work/omo', '--', 'sh', '-lc', 'exec "$@"', '_', 'omo', '--session', '/data/s1.jsonl'],
  );
  assert.deepEqual(
    buildFleetResumeHcArgs({ provider: 'opencode', id: 'ses_oc1', cwd: '/work/oc', machine: 'node-a' }),
    ['run', '--json', '--bg', '--keep', '--no-parent', '--on', 'node-a', '--cwd', '/work/oc', '--', 'sh', '-lc', 'exec "$@"', '_', 'opencode', '--session', 'ses_oc1'],
  );
  assert.equal(detectTerminalProvider({ argv: ['sh', '-lc', 'exec "$@"', '_', 'agy', '--resume', UUID_A] }), 'agy');
  assert.equal(extractTerminalSessionId({ argv: ['sh', '-lc', 'exec "$@"', '_', 'agy', '--resume', UUID_A] }), UUID_A);
  assert.equal(buildFleetResumeHcArgs({ provider: 'agy', id: 'not-a-uuid', cwd: '/work/alpha' }), null);
  assert.equal(parseSpawnedTerminalAddress('{"address":"t9"}', 'node-a'), 'node-a/t9');
  assert.equal(parseSpawnedTerminalAddress('{"address":"node-a/t9"}', 'node-a'), 'node-a/t9');
});

test('archiveKeyForFleetSession & partitionFleetSessions archive normal sessions while keeping live blocked sessions visible', () => {
  const sClosed = { machineLabel: 'local', provider: 'agy', id: UUID_A.toUpperCase(), isLive: false, liveStatus: '' };
  const sIdleLive = { machine: 'node-a', provider: 'omo', id: 'Omo_Sess-1', isLive: true, liveStatus: 'idle' };
  const sBlockedLive = { machineLabel: 'node-a', provider: 'codex', id: UUID_B, isLive: true, liveStatus: 'blocked' };
  const sActive = { machineLabel: 'local', provider: 'opencode', id: 'ses_open1', isLive: false, liveStatus: '' };

  assert.equal(archiveKeyForFleetSession(sClosed), `session:local:agy:${UUID_A}`);
  assert.equal(archiveKeyForFleetSession(sIdleLive), 'session:node-a:omo:omo_sess-1');
  assert.equal(archiveKeyForFleetSession(sBlockedLive), `session:node-a:codex:${UUID_B}`);
  assert.equal(archiveKeyForFleetSession({}), '');

  const archivedSet = new Set([
    archiveKeyForFleetSession(sClosed),
    archiveKeyForFleetSession(sIdleLive),
    archiveKeyForFleetSession(sBlockedLive),
  ]);
  const { active, archived } = partitionFleetSessions([sClosed, sIdleLive, sBlockedLive, sActive], archivedSet);
  assert.deepEqual(active.map((s) => s.id), [UUID_B, 'ses_open1']);
  assert.deepEqual(archived.map((s) => s.id), [UUID_A.toUpperCase(), 'Omo_Sess-1']);
});

test('history_probe.py detects installed providers and returns unified sessions for omo, opencode, agy, and codex', () => {
  const tmp = fsSync.mkdtempSync(path.join(os.tmpdir(), 'hcl-hist-all-'));
  try {
    const ws = path.join(tmp, 'proj-demo');
    const omoHome = path.join(tmp, '.omo');
    const omoDir = path.join(omoHome, 'agent', 'sessions', 'proj');
    const xdgData = path.join(tmp, 'xdg');
    const ocDir = path.join(xdgData, 'opencode');
    const codexHome = path.join(tmp, '.codex');
    const codexDir = path.join(codexHome, 'sessions', '2026', '12', '27');
    const agyDir = path.join(tmp, 'agy');
    fsSync.mkdirSync(ws, { recursive: true });
    fsSync.mkdirSync(omoDir, { recursive: true });
    fsSync.mkdirSync(ocDir, { recursive: true });
    fsSync.mkdirSync(codexDir, { recursive: true });
    fsSync.mkdirSync(agyDir, { recursive: true });

    const omoFile = path.join(omoDir, 'sess.jsonl');
    fsSync.writeFileSync(omoFile, [
      JSON.stringify({ type: 'session', id: 'omo_sess-42', cwd: ws }),
      JSON.stringify({ role: 'user', text: 'Ship OmO unified sessions' }),
    ].join('\n') + '\n');

    fsSync.writeFileSync(
      path.join(codexDir, `rollout-2026-12-27T01-00-00-${UUID_B}.jsonl`),
      JSON.stringify({ type: 'session_meta', timestamp: '2026-12-27T01:00:00Z', payload: { id: UUID_B, cwd: ws, originator: 'codex-tui' } }) + '\n',
    );

    // Seed opencode.db & agy conversation_summaries.db using stdlib sqlite3
    execFileSync('python3', ['-B', '-c', `
import json, sqlite3, sys
oc_db, agy_db, ws, cid = sys.argv[1:5]
c1 = sqlite3.connect(oc_db)
c1.execute("CREATE TABLE session (id TEXT, parent_id TEXT, title TEXT, directory TEXT, time_updated INTEGER, time_created INTEGER, time_archived INTEGER)")
c1.execute("INSERT INTO session VALUES ('ses_oc42', NULL, 'OpenCode Sync', ?, 1766800000, 1766800000, NULL)", (ws,))
c1.commit(); c1.close()
c2 = sqlite3.connect(agy_db)
c2.execute("CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT, killed INTEGER, non_top_level INTEGER, parent_conversation_id TEXT)")
c2.execute("INSERT INTO conversation_summaries VALUES (?, 'AGY Unified Tab', ?, '2026-12-27T02:00:00Z', 0, 0, '')", (cid, json.dumps([f'file://{ws}'])))
c2.commit(); c2.close()
`, path.join(ocDir, 'opencode.db'), path.join(agyDir, 'conversation_summaries.db'), ws, UUID_A]);

    const env = {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: '1',
      AGY_DATA_DIR: agyDir,
      CODEX_HOME: codexHome,
      OMO_HOME: omoHome,
      XDG_DATA_HOME: xdgData,
    };
    const omoItems = JSON.parse(execFileSync('python3', ['-B', PROBE, 'omo', ws], { env, encoding: 'utf8' }));
    assert.equal(omoItems.length, 1);
    assert.equal(omoItems[0].id, 'omo_sess-42');
    assert.equal(omoItems[0].title, 'Ship OmO unified sessions');
    assert.equal(omoItems[0].sessionFile, omoFile);

    const ocItems = JSON.parse(execFileSync('python3', ['-B', PROBE, 'opencode', ws], { env, encoding: 'utf8' }));
    assert.equal(ocItems.length, 1);
    assert.equal(ocItems[0].id, 'ses_oc42');
    assert.equal(ocItems[0].title, 'OpenCode Sync');

    const agyItems = JSON.parse(execFileSync('python3', ['-B', PROBE, 'agy', ws], { env, encoding: 'utf8' }));
    assert.equal(agyItems.length, 1);
    assert.equal(agyItems[0].id, UUID_A);

    const codexItems = JSON.parse(execFileSync('python3', ['-B', PROBE, 'codex', ws], { env, encoding: 'utf8' }));
    assert.equal(codexItems.length, 1);
    assert.equal(codexItems[0].id, UUID_B);

    const installed = JSON.parse(execFileSync('python3', ['-B', PROBE, 'installed'], { env, encoding: 'utf8' }));
    assert.ok(Array.isArray(installed));
  } finally {
    fsSync.rmSync(tmp, { recursive: true, force: true });
  }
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
  assert.equal(loadFleetSessions(view, cx, deps, { force: false }), false);
  assert.equal(loadFleetSessions(view, cx, deps, { force: true }), true);
  await cx.flush();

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
  assert.deepEqual(hcCalls[0], ['run', '--json', '--bg', '--keep', '--no-parent', '--on', 'node-a', '--cwd', '/srv/beta', '--', 'sh', '-lc', 'exec "$@"', '_', 'codex', 'resume', '--all', UUID_B, '-C', '/srv/beta']);
  assert.deepEqual(runs, [['terminal.keep', { terminal: 'node-a/t42' }]]);
});

test('all touched and newly added chat-layout files stay <= 250 pure LOC and expose unified sessions UI without provider sub-tabs', async () => {
  const files = [
    'main.js',
    'providers/history_probe.py',
    'lib/session-history.js',
    'lib/voice-call.js',
    'lib/voice-call-actions.js',
    'lib/fleet-sessions.js',
    'lib/fleet-sessions-data.js',
    'lib/fleet-sessions-groups.js',
    'lib/error-logger.js',
    'ui/error-log-card.js',
    'ui/voice-call-bar.js',
    'ui/composer.js',
    'ui/sidebar.js',
    'ui/sidebar-sessions-tab.js',
    'ui/sidebar-sessions-rows.js',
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
    const loc = countPureLoc(src, rel);
    assert.ok(loc <= 250, `${rel} exceeded 250 pure LOC (${loc})`);
  }
  const sessionsTabSrc = await fs.readFile(path.join(ROOT, 'mods', 'chat-layout', 'ui', 'sidebar-sessions-tab.js'), 'utf8');
  const sessionsRowsSrc = await fs.readFile(path.join(ROOT, 'mods', 'chat-layout', 'ui', 'sidebar-sessions-rows.js'), 'utf8');
  const combinedSessionsSrc = `${sessionsTabSrc}\n${sessionsRowsSrc}`;
  assert.doesNotMatch(combinedSessionsSrc, /PROV_TABS|sb-sess-filters/);
  assert.match(combinedSessionsSrc, /sb-sess-arch-/);
  assert.match(combinedSessionsSrc, /sb-sess-restore-/);
  assert.match(combinedSessionsSrc, /sb-sess-batch-archive/);
  assert.match(combinedSessionsSrc, /sb-sess-grp-/);
  assert.match(combinedSessionsSrc, /id: 'workspace'/);
  assert.match(combinedSessionsSrc, /보관함 \(/);
  const sidebarSrc = await fs.readFile(path.join(ROOT, 'mods', 'chat-layout', 'ui', 'sidebar.js'), 'utf8');
  assert.match(sidebarSrc, /sb-tab-sessions/);
});
