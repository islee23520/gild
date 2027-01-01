import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHcBridge, foldTerminalsAndWorkspaces } from '../server/hc-bridge.mjs';
import { startServer } from '../server/index.mjs';
import { mergeTurnsMonotonic } from '../server/routes.mjs';
import {
  createResolvedStatusStore,
  inspectScreenStatus,
  reconcileSessionStatus,
  screenOutpacesNativeTurns,
} from '../server/session-status.mjs';

const PROBE = path.resolve(import.meta.dirname, '../probes/session_titles_probe.py');

test('inspectScreenStatus & reconcileSessionStatus reconcile stale working, active working, and blocked states', () => {
  // 1. Stale hc working + AGY READY footer (with old WORKING marker buried in scrollback > 16 lines above) -> done
  const scrollback = [
    '● WORKING │ older turn in scrollback',
    'esc to cancel',
    ...Array.from({ length: 18 }, (_, i) => `Scrollback output line number ${i + 1} completed.`),
    'All tasks completed and verified cleanly.',
    '────────────────────────────────────────────────────',
    '> ',
    '────────────────────────────────────────────────────',
    '? for shortcuts                         accept-edits',
    '\x1b[32m● READY\x1b[0m │ agy │ Gemini Neon (High) │ ctx 34%',
    'G5h 98% · G7d 100%',
  ].join('\n');
  assert.equal(inspectScreenStatus(scrollback, 'agy'), 'ready');
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: scrollback }),
    'done',
  );

  // 2. Stale hc working + AGY DB IDLE + turnSettled -> done; unsettled stays working
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'agy',
      rawScreen: '',
      nativeState: { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true },
    }),
    'done',
  );
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'agy',
      rawScreen: '',
      nativeState: { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: false },
    }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'agy',
      rawScreen: '',
      nativeState: { agentState: 'READY', dbStatus: 'CASCADE_RUN_STATUS_IDLE' },
    }),
    'done',
  );
  // Active AGY DB RUNNING must take precedence over ● READY on rawScreen
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'agy',
      rawScreen: '❯ \n● READY │ agy │ ctx 22%',
      nativeState: { dbStatus: 'CASCADE_RUN_STATUS_RUNNING' },
    }),
    'working',
  );

  // 3. Active WORKING / esc to cancel / Codex Working -> working (never falsely done)
  const activeWorkingScreen = [
    'Running test suite now...',
    '⠋ WORKING │ agy │ Running command',
    'esc to cancel',
  ].join('\n');
  assert.equal(inspectScreenStatus(activeWorkingScreen, 'agy'), 'working');
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'agy',
      rawScreen: activeWorkingScreen,
      nativeState: { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true },
    }),
    'working',
  );
  assert.equal(inspectScreenStatus('• Working (14s • esc to interrupt)', 'codex'), 'working');
  assert.equal(inspectScreenStatus('• Working on compilation', 'codex'), 'working');
  // Markdown bullet "• Working..." in an AGY reply above ● READY must NOT falsely override ready
  const agyBulletReady = [
    '• Working tree is completely clean after verification.',
    '────────────────────────────────────────────────────',
    '>',
    '● READY │ agy │ ctx 22%',
  ].join('\n');
  assert.equal(inspectScreenStatus(agyBulletReady, 'agy'), 'ready');

  // 4. Blocked states: Question 1/1 + nav, needs-you flag, BLOCKED badge, or pendingPrompt -> blocked
  const questionScreen = [
    'Question 1/1: Which deployment target should be used?',
    '❯ 1. Staging (Recommended)',
    '  2. Production',
    '↑/↓ Navigate · enter Select',
  ].join('\n');
  assert.equal(inspectScreenStatus(questionScreen, 'agy'), 'blocked');
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: questionScreen }),
    'blocked',
  );
  // Clipped/scrolled Question header without nav chrome MUST still return blocked and beat ● WORKING
  const clippedQuestion = [
    'Question 1/2: Continue deployment to staging?',
    '❯ 1. Yes',
    '⠋ WORKING │ agy',
  ].join('\n');
  assert.equal(inspectScreenStatus(clippedQuestion, 'agy'), 'blocked');
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: clippedQuestion }),
    'blocked',
  );
  assert.equal(inspectScreenStatus('⚑ 1 needs you │ agy', 'agy'), 'blocked');
  assert.equal(inspectScreenStatus('● BLOCKED │ waiting on user approval', 'agy'), 'blocked');
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'agy',
      rawScreen: '● READY │ agy',
      pendingPrompt: { kind: 'questions', title: 'Proceed?' },
    }),
    'blocked',
  );

  // 5. Stale blocked cleared when screen is READY and no pendingPrompt, UNLESS AGY DB is actively RUNNING
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'blocked',
      provider: 'agy',
      rawScreen: '● READY │ agy │ ctx 10%',
      pendingPrompt: null,
    }),
    'done',
  );
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'blocked',
      provider: 'agy',
      rawScreen: '● READY │ agy │ ctx 10%',
      pendingPrompt: null,
      nativeState: { dbStatus: 'CASCADE_RUN_STATUS_RUNNING' },
    }),
    'working',
  );
});

test('createResolvedStatusStore enforces rawStatus and seq freshness guard', () => {
  const store = createResolvedStatusStore(4);
  store.record('host-a/t1mr', { status: 'done', rawStatus: 'working', seq: 100 });

  // Exact rawStatus + seq match -> applies override
  const matched = store.apply({ address: 'host-a/t1mr', status: 'working', statusMs: 100 });
  assert.equal(matched.status, 'done');

  // Newer turn bumps statusMs (seq=200) -> stale override must NOT mask new working turn
  const newerTurn = store.apply({ address: 'host-a/t1mr', status: 'working', statusMs: 200 });
  assert.equal(newerTurn.status, 'working');

  // Different rawStatus -> stale override does NOT apply
  const changedRaw = store.apply({ address: 'host-a/t1mr', status: 'blocked', statusMs: 100 });
  assert.equal(changedRaw.status, 'blocked');

  // statusMs binding + getFresh exposes screen-confirmed working entries cleanly
  store.record('host-a/t2work', { status: 'working', rawStatus: 'working', statusMs: 555 });
  assert.equal(store.getFresh({ address: 'host-a/t2work', status: 'working', statusMs: 555 })?.status, 'working');
  assert.equal(store.getFresh({ address: 'host-a/t2work', status: 'working', statusMs: 556 }), null);
});

test('screenOutpacesNativeTurns detects stale native turns lagging behind terminal screen', () => {
  const screen = [
    'Thought for 4s',
    'Ran 2 commands',
    'Agent(deep-low)',
    'Updated `services/relay/server/routes.mjs` with status reconciliation.',
    '• All 38 relay test suites passed without regressions.',
    '────────────────────────────────────────────────────────────',
    '> ',
    '────────────────────────────────────────────────────────────',
    '? for shortcuts                                 accept-edits',
    '● READY │ agy │ ctx 41%',
    'mem: gild (2m)',
  ].join('\n');

  const staleTurns = [
    { role: 'user', text: 'Please fix the status sync bug.' },
    { role: 'agent', text: 'Inspecting the relay router and probe files now.', work: [{ name: 'read_file', summary: 'routes.mjs' }] },
  ];
  assert.equal(screenOutpacesNativeTurns(screen, staleTurns), true);

  // Markdown marks and [text](url) links normalize cleanly to match live terminal output
  const freshTurns = [
    { role: 'user', text: 'Please fix the status sync bug.' },
    {
      role: 'agent',
      text: 'Updated **[routes.mjs](file:///repo/routes.mjs)** and `services/relay/server/routes.mjs` with status reconciliation.\n- All 38 relay test suites passed without regressions.',
      work: [],
    },
  ];
  assert.equal(screenOutpacesNativeTurns(screen, freshTurns), false);

  // "Used ExitPlanMode (Plan mode is off.)" above the final reply must NOT truncate the reply below it
  const exitPlanScreen = [
    '> proceed',
    '● Used ExitPlanMode (Plan mode is off.)',
    '',
    '  Summary posted to Slack channel with all 6 merged PRs and dev deploy status.',
    '────────────────────────────────────────────────────────────',
    '>',
    '─────────────────────────────────────────────── ctx 63% ──',
    '? for shortcuts                                 accept-edits',
    '● READY │ agy │ G7d 36%',
  ].join('\n');
  assert.equal(screenOutpacesNativeTurns(exitPlanScreen, [
    { role: 'agent', text: 'Summary posted to Slack channel with all 6 merged PRs and dev deploy status.' },
  ]), false);

  // Chrome-only / short-line screen returns false (including bullet-prefixed Agent/Swarm/ExitPlanMode/MCP/Ran/Thought/Used/Spawned)
  const chromeOnly = [
    '• Agent(explore: checking routes)',
    '● Agent(deep-low: running patch)',
    '• Swarm(team: 2 workers)',
    '• Used ExitPlanMode',
    'ExitPlanMode (Plan mode is off.)',
    '• Called 2 MCP tools',
    '• Thought for 2s',
    '• Ran (npm test)',
    '• Used read_file on session-status.mjs',
    '• Spawned 3 subagents',
    'OK',
    '──────────────',
    '>',
    '? for shortcuts',
    '● READY │ agy',
  ].join('\n');
  assert.equal(screenOutpacesNativeTurns(chromeOnly, staleTurns), false);

  // Older matching line must NEVER suppress detection of a newer missing bottom-most reply
  const newerMissing = [
    'Updated `services/relay/server/routes.mjs` with status reconciliation.',
    '• Agent(deep-low: running final tests)',
    'Final summary posted: all six findings resolved and verified on disk.',
    '• Called 2 MCP tools',
    '────────────────────────────────────────────────────────────',
    '> ',
    '● READY │ agy │ ctx 44%',
  ].join('\n');
  assert.equal(screenOutpacesNativeTurns(newerMissing, freshTurns), true);
});

test('session_titles_probe.py --with-status resolves AGY dbStatus and turnSettled safely', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-status-probe-'));
  try {
    const agyDir = path.join(tmp, 'antigravity-cli');
    const surfaceBase = path.join(tmp, 'surface');
    const wsCwd = path.join(tmp, 'ws-unique');
    fs.mkdirSync(agyDir, { recursive: true });
    fs.mkdirSync(surfaceBase, { recursive: true });
    fs.mkdirSync(wsCwd, { recursive: true });

    const cidSettled = '11111111-1111-1111-1111-111111111111';
    const cidAsk = '22222222-2222-2222-2222-222222222222';
    const cidRunning = '33333333-3333-3333-3333-333333333333';
    const cidCwd = '44444444-4444-4444-4444-444444444444';

    // Write transcripts for each conversation
    const writeTranscript = (cid, records) => {
      const logsDir = path.join(agyDir, 'brain', cid, '.system_generated', 'logs');
      fs.mkdirSync(logsDir, { recursive: true });
      fs.writeFileSync(
        path.join(logsDir, 'transcript.jsonl'),
        records.map((r) => JSON.stringify(r)).join('\n') + '\n',
      );
    };

    // Settled: final non-SYSTEM_MESSAGE is PLANNER_RESPONSE with empty tool_calls and non-empty content
    writeTranscript(cidSettled, [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Fix relay sync' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'Done fixing relay sync.', tool_calls: [] },
      { step_index: 3, type: 'SYSTEM_MESSAGE', content: 'Hook reminder' },
    ]);

    // Unresolved ask_question -> NOT settled even when dbStatus is IDLE
    writeTranscript(cidAsk, [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Deploy release' },
      {
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        content: 'Need your confirmation.',
        tool_calls: [{ name: 'ask_question', args: { questions: [{ question: 'Proceed?' }] } }],
      },
      { step_index: 3, type: 'SYSTEM_MESSAGE', content: 'Post-tool notice' },
    ]);

    // Running conversation
    writeTranscript(cidRunning, [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Run full build' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'Building now...', tool_calls: [] },
    ]);

    // Settled after an answered ask_question (resolved by unique cwd)
    writeTranscript(cidCwd, [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Choose theme' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'ask_question', args: {} }] },
      { step_index: 3, type: 'GENERIC', content: 'Created At: 2027-01-01\nA1: Dark mode' },
      { step_index: 4, type: 'PLANNER_RESPONSE', content: 'Applied dark mode theme.', tool_calls: [] },
    ]);

    // Surface PID mapping for cidAsk (fgPid = 4242)
    const surfDir = path.join(surfaceBase, 'sess-ask');
    fs.mkdirSync(surfDir, { recursive: true });
    fs.writeFileSync(path.join(surfDir, 'resume_state.json'), JSON.stringify({ lastParentPid: 4242 }));
    fs.writeFileSync(path.join(surfDir, 'active_keyword.json'), JSON.stringify({ convId: cidAsk }));

    // Build synthetic conversation_summaries.db using python3 -B sqlite3
    const dbPath = path.join(agyDir, 'conversation_summaries.db');
    const setupSql = `
import json, sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.execute("""
CREATE TABLE conversation_summaries (
  conversation_id TEXT PRIMARY KEY,
  title TEXT,
  workspace_uris TEXT,
  status TEXT,
  last_modified_time TEXT,
  killed INTEGER DEFAULT 0,
  non_top_level INTEGER DEFAULT 0,
  parent_conversation_id TEXT DEFAULT ''
)
""")
rows = [
  (sys.argv[2], "Settled Relay Sync", "[]", "CASCADE_RUN_STATUS_IDLE", "2027-01-01T01:05:00Z"),
  (sys.argv[3], "Pending Question Session", "[]", "CASCADE_RUN_STATUS_IDLE", "2027-01-01T01:04:00Z"),
  (sys.argv[4], "Active Build Session", "[]", "CASCADE_RUN_STATUS_RUNNING", "2027-01-01T01:03:00Z"),
  (sys.argv[5], "Unique CWD Session", json.dumps(["file://" + sys.argv[6]]), "CASCADE_RUN_STATUS_IDLE", "2027-01-01T01:02:00Z"),
]
conn.executemany("INSERT INTO conversation_summaries (conversation_id, title, workspace_uris, status, last_modified_time) VALUES (?, ?, ?, ?, ?)", rows)
conn.commit()
conn.close()
`;
    execFileSync('python3', ['-B', '-c', setupSql, dbPath, cidSettled, cidAsk, cidRunning, cidCwd, wsCwd], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });

    const items = [
      { address: 'host-a/t1mr', provider: 'agy', resumeId: cidSettled, cwd: '/tmp/other1' },
      { address: 'win-host/t2mw', provider: 'agy', fgPid: 4242, cwd: '/tmp/other2' },
      { address: 'host-a/t3run', provider: 'agy', statusTitle: 'Antigravity CLI · Active Build Session', cwd: '/tmp/other3' },
      { address: 'host-a/t4cwd', provider: 'agy', cwd: wsCwd },
    ];
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', AGY_DATA_DIR: agyDir, OMO_SURFACE_BASE: surfaceBase };

    // Backward-compatible 1-arg mode returns plain { [addr]: title }
    const compatOut = JSON.parse(execFileSync('python3', ['-B', PROBE, JSON.stringify(items)], { env, encoding: 'utf8' }));
    assert.equal(compatOut['host-a/t1mr'], 'Settled Relay Sync');
    assert.equal(compatOut['win-host/t2mw'], 'Pending Question Session');
    assert.equal(compatOut['host-a/t4cwd'], 'Unique CWD Session');
    assert.equal('statuses' in compatOut, false);

    // 2-arg --with-status mode returns { titles, statuses } including updatedMs for freshness gating
    const metaOut = JSON.parse(execFileSync('python3', ['-B', PROBE, JSON.stringify(items), '--with-status'], { env, encoding: 'utf8' }));
    assert.equal(metaOut.titles['host-a/t1mr'], 'Settled Relay Sync');
    const stripUpdated = (s) => ({ dbStatus: s?.dbStatus, turnSettled: s?.turnSettled });
    assert.deepEqual(stripUpdated(metaOut.statuses['host-a/t1mr']), { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true });
    assert.ok(Number(metaOut.statuses['host-a/t1mr']?.updatedMs) > 0);
    assert.deepEqual(stripUpdated(metaOut.statuses['win-host/t2mw']), { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: false });
    assert.deepEqual(stripUpdated(metaOut.statuses['host-a/t3run']), { dbStatus: 'CASCADE_RUN_STATUS_RUNNING', turnSettled: false });
    assert.deepEqual(stripUpdated(metaOut.statuses['host-a/t4cwd']), { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true });
    assert.ok(Number(metaOut.statuses['host-a/t4cwd']?.updatedMs) > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createHcBridge exposes statusMs and collectNativeMeta passes --with-status', async () => {
  const seenCalls = [];
  const execFn = async (cmd, args) => {
    seenCalls.push({ cmd, args });
    if (args[0] === 'ls' && args[1] === '--json') {
      return {
        code: 0,
        stdout: JSON.stringify([
          {
            address: 't1mr',
            name: 'agy',
            foreground: { name: 'agy', pid: 1001, cwd: '/work/app' },
            created_ms: 1700000000000,
            status_ms: 1700000000555,
            status: 'working',
          },
        ]),
        stderr: '',
      };
    }
    if (args.includes('--with-status')) {
      return {
        code: 0,
        stdout: JSON.stringify({
          titles: { t1mr: 'Relay Sync Fix' },
          statuses: { t1mr: { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true } },
        }),
        stderr: '',
      };
    }
    return { code: 0, stdout: JSON.stringify({ t1mr: 'Relay Sync Fix' }), stderr: '' };
  };

  const bridge = createHcBridge(execFn);
  const terms = await bridge.listTerminals(true);
  assert.equal(terms.length, 1);
  assert.equal(terms[0].statusMs, 1700000000555);

  const meta = await bridge.collectNativeMeta(terms, true);
  assert.equal(meta.titles.t1mr, 'Relay Sync Fix');
  assert.deepEqual(meta.statuses.t1mr, { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true });

  const titlesOnly = await bridge.collectNativeTitles(terms, true);
  assert.deepEqual(titlesOnly, { t1mr: 'Relay Sync Fix' });
});

test('Relay /api/chat and /api/state reconcile completed status, force fresh native re-probe on screen lag, and honor seq freshness', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-status-routes-'));
  let t1Seq = 100;
  let t1DbMeta = null;
  const probeCalls = [];

  const settledScreen = [
    'All status sync edits are applied and verified cleanly.',
    '───────────────────────────────────────────────────────',
    '> ',
    '───────────────────────────────────────────────────────',
    '? for shortcuts                            accept-edits',
    '● READY │ agy │ Gemini Neon (High) │ ctx 28%',
  ].join('\n');

  const questionScreen = [
    'Question 1/1: Confirm rollout to fleet hosts?',
    '❯ 1. Yes (Recommended)',
    '  2. No',
    '↑/↓ Navigate · enter Select',
  ].join('\n');

  const fakeBridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => foldTerminalsAndWorkspaces([
      { address: 'host-a/t1mr', machine: 'host-a', name: 'agy', cwd: '/work/proj-a', provider: 'agy', status: 'working', statusMs: t1Seq, isAgent: true, parent: null },
      { address: 'host-a/t2db', machine: 'host-a', name: 'agy', cwd: '/work/proj-b', provider: 'agy', status: 'working', statusMs: 50, isAgent: true, parent: null },
      { address: 'win-host/t2mw', machine: 'win-host', name: 'agy', cwd: '/work/proj-c', provider: 'agy', status: 'working', statusMs: 60, isAgent: true, parent: null },
    ]),
    getDori: async () => null,
    collectNativeMeta: async () => ({
      titles: { 'host-a/t1mr': 'T1 Session', 'host-a/t2db': 'T2 DB Done', 'win-host/t2mw': 'T2 Blocked' },
      statuses: {
        ...(t1DbMeta ? { 'host-a/t1mr': t1DbMeta } : {}),
        'host-a/t2db': { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true },
        'win-host/t2mw': { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: false },
      },
    }),
    readScreen: async (addr) => {
      if (addr === 'host-a/t1mr') return settledScreen;
      if (addr === 'win-host/t2mw') return questionScreen;
      return '';
    },
    probeNative: async (tm, force) => {
      probeCalls.push({ address: tm.address, force: Boolean(force) });
      if (tm.address === 'host-a/t1mr') {
        if (!force) {
          // Cached stale turn lagging behind live terminal screen
          return {
            provider: 'agy',
            convTitle: 'T1 Session',
            turns: [
              { role: 'user', text: 'Fix completed status sync', work: [] },
              { role: 'agent', text: 'Reading routes.mjs first.', work: [] },
            ],
          };
        }
        // Fresh probe bypassing cache returns the settled final reply
        return {
          provider: 'agy',
          convTitle: 'T1 Session',
          dbStatus: 'CASCADE_RUN_STATUS_IDLE',
          turnSettled: true,
          turns: [
            { role: 'user', text: 'Fix completed status sync', work: [] },
            { role: 'agent', text: 'All status sync edits are applied and verified cleanly.', work: [] },
          ],
        };
      }
      return {
        provider: 'agy',
        convTitle: 'T2 Blocked',
        turns: [{ role: 'user', text: 'Deploy', work: [] }],
      };
    },
  };

  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmp, authToken: 'tok-sync' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { authorization: 'Bearer tok-sync' };
  try {
    // 1. Before opening any chat, /api/state immediately marks t2db as done via collectNativeMeta DB status!
    const stateBefore = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    const findStatus = (st, key, addr) => st[key].find((x) => x.address === addr)?.status;
    assert.equal(findStatus(stateBefore, 'terminals', 'host-a/t2db'), 'done');
    assert.equal(findStatus(stateBefore, 'agents', 'host-a/t2db'), 'done');
    assert.equal(findStatus(stateBefore, 'rootAgents', 'host-a/t2db'), 'done');
    assert.equal(findStatus(stateBefore, 'rootAgents', 'host-a/t1mr'), 'working');

    // 2. Opening /api/chat for t1mr detects screenOutpacesNativeTurns -> triggers ONE fresh probeNative(tm, true) -> reconciles status to done
    const chatT1 = await (await fetch(`${base}/api/chat?address=host-a/t1mr`, { headers: hdrs })).json();
    assert.equal(chatT1.terminal.status, 'done');
    assert.deepEqual(probeCalls, [
      { address: 'host-a/t1mr', force: false },
      { address: 'host-a/t1mr', force: true },
    ]);
    assert.match(chatT1.turns[chatT1.turns.length - 1].text, /All status sync edits are applied/);

    // 3. Opening /api/chat for win-host/t2mw reconciles Question 1/1 screen -> blocked
    const chatT2 = await (await fetch(`${base}/api/chat?address=win-host/t2mw`, { headers: hdrs })).json();
    assert.equal(chatT2.terminal.status, 'blocked');

    // 4. Subsequent /api/state reflects resolvedStatusStore entries across terminals, agents, rootAgents, and blocked
    const stateAfter = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(findStatus(stateAfter, 'terminals', 'host-a/t1mr'), 'done');
    assert.equal(findStatus(stateAfter, 'agents', 'host-a/t1mr'), 'done');
    assert.equal(findStatus(stateAfter, 'rootAgents', 'host-a/t1mr'), 'done');
    assert.equal(findStatus(stateAfter, 'rootAgents', 'win-host/t2mw'), 'blocked');
    assert.equal(stateAfter.blocked.some((x) => x.address === 'win-host/t2mw'), true);

    // 5. Freshness guard: when hc starts a new turn on t1mr (statusMs 100 -> 200), stale done override does NOT mask working
    t1Seq = 200;
    const stateNextTurn = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(findStatus(stateNextTurn, 'rootAgents', 'host-a/t1mr'), 'working');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Relay /api/state respects screen-confirmed working over stale DB meta and /api/chat caps repeated forced outpaced re-probes', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-status-guard-'));
  let seq = 300;
  let dbUpdatedMs = 290;
  let screenText = [
    'Compiling release bundle right now...',
    '⠋ WORKING │ agy │ Running build',
  ].join('\n');
  const probeCalls = [];

  const fakeBridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => foldTerminalsAndWorkspaces([
      { address: 'host-a/t9', machine: 'host-a', name: 'agy', cwd: '/work/proj', provider: 'agy', status: 'working', statusMs: seq, isAgent: true, parent: null },
    ]),
    getDori: async () => null,
    collectNativeMeta: async () => ({
      titles: { 'host-a/t9': 'Build Session' },
      statuses: { 'host-a/t9': { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true, ...(dbUpdatedMs != null ? { updatedMs: dbUpdatedMs } : {}) } },
    }),
    readScreen: async () => screenText,
    probeNative: async (tm, force) => {
      probeCalls.push({ address: tm.address, force: Boolean(force) });
      // Always returns lagging turns to test bounded catch-up retry cap
      return {
        provider: 'agy',
        convTitle: 'Build Session',
        turns: [
          { role: 'user', text: 'Run build', work: [] },
          { role: 'agent', text: 'Starting build pipeline now.', work: [] },
        ],
      };
    },
  };

  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmp, authToken: 'tok-guard' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { authorization: 'Bearer tok-guard' };
  try {
    // 1. /api/chat screen-confirms working (● WORKING) at statusMs=300 and triggers 1 forced re-probe for outpaced turns
    const chat1 = await (await fetch(`${base}/api/chat?address=host-a/t9`, { headers: hdrs })).json();
    assert.equal(chat1.terminal.status, 'working');
    assert.deepEqual(probeCalls, [
      { address: 'host-a/t9', force: false },
      { address: 'host-a/t9', force: true },
    ]);

    // 2. Subsequent /api/state at SAME statusMs=300 MUST NOT let stale DB meta override screen-confirmed working to done!
    const stateConfirmed = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(stateConfirmed.rootAgents.find((x) => x.address === 'host-a/t9')?.status, 'working');

    // 3. Repeated /api/chat with UNCHANGED screen & native turns within 15s MUST NOT loop forced probes (max 1 forced attempt)
    probeCalls.length = 0;
    await (await fetch(`${base}/api/chat?address=host-a/t9`, { headers: hdrs })).json();
    assert.deepEqual(probeCalls, [{ address: 'host-a/t9', force: false }]);

    // 4. Once rawScreen changes, a new mismatch key allows 1 forced re-probe again
    probeCalls.length = 0;
    screenText = [
      'Build finished cleanly and generated all release checksums.',
      '⠋ WORKING │ agy │ Packaging',
    ].join('\n');
    await (await fetch(`${base}/api/chat?address=host-a/t9`, { headers: hdrs })).json();
    assert.deepEqual(probeCalls, [
      { address: 'host-a/t9', force: false },
      { address: 'host-a/t9', force: true },
    ]);

    // 5. Once statusMs advances (300 -> 301), stale DB meta (missing or older updatedMs) MUST NOT mask the new working generation
    seq = 301;
    dbUpdatedMs = null;
    const stateNewGenNoTs = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(stateNewGenNoTs.rootAgents.find((x) => x.address === 'host-a/t9')?.status, 'working');

    dbUpdatedMs = 300;
    const stateNewGenOldTs = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(stateNewGenOldTs.rootAgents.find((x) => x.address === 'host-a/t9')?.status, 'working');

    // Only once DB updatedMs >= statusMs (proving DB settled for the new turn) does /api/state reconcile to done
    dbUpdatedMs = 305;
    const stateNewGenSettled = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(stateNewGenSettled.rootAgents.find((x) => x.address === 'host-a/t9')?.status, 'done');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Relay /api/chat ignores superseded in-flight responses when recording resolved status', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-status-order-'));
  let releaseFirstProbe;
  const firstProbeGate = new Promise((resolve) => { releaseFirstProbe = resolve; });
  let reqNum = 0;

  const fakeBridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => foldTerminalsAndWorkspaces([
      { address: 'host-a/t10', machine: 'host-a', name: 'agy', cwd: '/work/proj', provider: 'agy', status: 'working', statusMs: 500, isAgent: true, parent: null },
    ]),
    getDori: async () => null,
    collectNativeMeta: async () => ({ titles: {}, statuses: {} }),
    readScreen: async () => {
      reqNum += 1;
      return reqNum === 1
        ? 'Old settled answer ready.\n❯ \n● READY │ agy │ ctx 10%'
        : 'New active turn streaming right now...\n⠋ WORKING │ agy │ ctx 12%';
    },
    probeNative: async (_tm, _force, rawScreen) => {
      if (rawScreen.includes('● READY')) {
        await firstProbeGate;
        return { provider: 'agy', dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true, turns: [{ role: 'agent', text: 'Old settled answer ready.' }] };
      }
      return { provider: 'agy', dbStatus: 'CASCADE_RUN_STATUS_RUNNING', turnSettled: false, turns: [{ role: 'agent', text: 'New active turn streaming right now...' }] };
    },
  };

  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmp, authToken: 'tok-order' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { authorization: 'Bearer tok-order' };
  try {
    // Start slow req1 (stale READY screen), then complete newer req2 (active WORKING screen) first
    const req1Promise = fetch(`${base}/api/chat?address=host-a/t10`, { headers: hdrs });
    await new Promise((r) => setTimeout(r, 25));
    const req2 = await (await fetch(`${base}/api/chat?address=host-a/t10`, { headers: hdrs })).json();
    assert.equal(req2.terminal.status, 'working');

    // Now let superseded req1 finish — it MUST NOT overwrite resolvedStatusStore with stale 'done'
    releaseFirstProbe();
    await (await req1Promise).json();

    const stateAfter = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(stateAfter.rootAgents.find((x) => x.address === 'host-a/t10')?.status, 'working');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Relay /api/chat protects status ordering without native turns and isolates staleFallback across statusMs generations', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-status-fallback-'));
  let seq = 500;
  let mode = 'settled';
  let releaseSlow;
  const slowGate = new Promise((resolve) => { releaseSlow = resolve; });

  const fakeBridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => foldTerminalsAndWorkspaces([
      { address: 'host-a/t11', machine: 'host-a', name: 'agy', cwd: '/work/proj', provider: 'agy', status: 'working', statusMs: seq, isAgent: true, parent: null },
    ]),
    getDori: async () => null,
    collectNativeMeta: async () => ({ titles: {}, statuses: {} }),
    readScreen: async () => {
      if (mode === 'settled') return 'Old settled answer ready.\n❯ \n● READY │ agy │ ctx 10%';
      if (mode === 'slow-ready') return 'Slow old settled answer ready.\n❯ \n● READY │ agy │ ctx 10%';
      if (mode === 'screen-only-working') return 'Streaming live work without native turns...\n⠋ WORKING │ agy │ ctx 12%';
      return 'New turn started without status badge yet.';
    },
    probeNative: async (_tm, _force, rawScreen) => {
      if (rawScreen.includes('Slow old settled')) {
        await slowGate;
        return { provider: 'agy', dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true, turns: [{ role: 'agent', text: 'Slow old settled answer ready.' }] };
      }
      if (rawScreen.includes('Old settled answer ready')) {
        return { provider: 'agy', dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true, turns: [{ role: 'agent', text: 'Old settled answer ready.' }] };
      }
      // Missing native turns (e.g. transient probe miss)
      return null;
    },
  };

  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmp, authToken: 'tok-fb' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { authorization: 'Bearer tok-fb' };
  try {
    // 1. Seed lastGoodNativeMap with settled IDLE/turnSettled response at statusMs=500
    const first = await (await fetch(`${base}/api/chat?address=host-a/t11`, { headers: hdrs })).json();
    assert.equal(first.terminal.status, 'done');

    // 2. Advance generation (500 -> 501) with transient null native probe -> staleFallback supplies turns,
    //    but MUST NOT let old-generation IDLE/turnSettled mark /api/chat or /api/state as 'done'
    seq = 501;
    mode = 'new-turn-no-badge';
    const nextGen = await (await fetch(`${base}/api/chat?address=host-a/t11`, { headers: hdrs })).json();
    assert.equal(nextGen.staleFallback, true);
    assert.equal(nextGen.terminal.status, 'working');
    const stateNextGen = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(stateNextGen.rootAgents.find((x) => x.address === 'host-a/t11')?.status, 'working');

    // 3. Concurrent race: slow older READY request vs newer WORKING request that returns NO native turns
    mode = 'slow-ready';
    const slowPromise = fetch(`${base}/api/chat?address=host-a/t11`, { headers: hdrs });
    await new Promise((r) => setTimeout(r, 25));
    mode = 'screen-only-working';
    const fastWorking = await (await fetch(`${base}/api/chat?address=host-a/t11`, { headers: hdrs })).json();
    assert.equal(fastWorking.terminal.status, 'working');

    releaseSlow();
    await (await slowPromise).json();
    const stateAfterRace = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(stateAfterRace.rootAgents.find((x) => x.address === 'host-a/t11')?.status, 'working');

    // 4. Subsequent badge-less null-probe request at same statusMs=501 MUST NOT inherit superseded slow READY from lastGoodNativeMap
    mode = 'new-turn-no-badge';
    const afterRaceChat = await (await fetch(`${base}/api/chat?address=host-a/t11`, { headers: hdrs })).json();
    assert.equal(afterRaceChat.terminal.status, 'working');
    const stateAfterFollowup = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(stateAfterFollowup.rootAgents.find((x) => x.address === 'host-a/t11')?.status, 'working');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('inspectScreenStatus & reconcileSessionStatus recognize settled Codex/AGY/Claude/OmO prompts and native turnSettled', () => {
  // Codex settled screens
  const codexWorked = 'Implemented full pagination cleanly.\n• Worked for 1m 35s ────────────────────\n› Ask Codex to do anything';
  assert.equal(inspectScreenStatus(codexWorked, 'codex'), 'ready');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'codex', rawScreen: codexWorked }), 'done');
  assert.equal(inspectScreenStatus('› Ask Codex to do anything', 'codex'), 'ready');
  assert.equal(inspectScreenStatus('Worked for 1m 35s\n• Working (3s • esc to interrupt)', 'codex'), 'working');
  assert.equal(inspectScreenStatus('Worked for 1m 35s\n● BLOCKED │ approval needed', 'codex'), 'blocked');

  // AGY/Claude/OmO settled screens without ● READY badge
  const claudeBareReady = 'Summary of changes complete.\n────────────────────────\n❯\n────────────────────────\n? for shortcuts';
  assert.equal(inspectScreenStatus(claudeBareReady, 'claude'), 'ready');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'claude', rawScreen: claudeBareReady }), 'done');
  const agyHintReady = 'All done.\n> Type a message\n';
  assert.equal(inspectScreenStatus(agyHintReady, 'agy'), 'ready');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: agyHintReady }), 'done');
  const omoShortcutReady = 'Completed verification.\n❯ \n? for shortcuts';
  assert.equal(inspectScreenStatus(omoShortcutReady, 'omo'), 'ready');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'omo', rawScreen: omoShortcutReady }), 'done');
  // Active cancel/working markers still win over prompt hints
  assert.equal(inspectScreenStatus('❯ \n? for shortcuts\nesc to cancel', 'agy'), 'working');
  assert.equal(inspectScreenStatus('❯ \n? for shortcuts\n⠋ WORKING │ omo', 'omo'), 'working');

  // Native agentState and turnSettled reconciliation
  for (const st of ['READY', 'IDLE', 'DONE', 'COMPLETED']) {
    assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'codex', nativeState: { agentState: st } }), 'done');
  }
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'codex', nativeState: { turnSettled: true } }), 'done');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'omo', nativeState: { turnSettled: true } }), 'done');
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'agy',
      nativeState: { agentState: 'READY', turnSettled: true, dbStatus: 'CASCADE_RUN_STATUS_RUNNING' },
    }),
    'working',
  );
});

test('agy_transcript.is_transcript_settled ignores trailing GENERIC metadata and rejects ask/tool GENERIC records', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-agy-settled-'));
  try {
    const probesDir = path.resolve(import.meta.dirname, '../probes');
    const writeBrain = (name, recs) => {
      const bdir = path.join(tmp, name);
      const logs = path.join(bdir, '.system_generated', 'logs');
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
      return bdir;
    };
    const metaDir = writeBrain('meta', [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Run check' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'All checks passed.', tool_calls: [] },
      { step_index: 3, type: 'GENERIC', content: 'Created At: 2027-01-01T00:00:00Z\nHook metadata persisted' },
    ]);
    const askDir = writeBrain('ask', [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Pick option' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'Waiting on choice.', tool_calls: [] },
      { step_index: 3, type: 'GENERIC', content: 'Created At: 2027-01-01T00:00:00Z\nA1: Production' },
    ]);
    const toolDir = writeBrain('tool', [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Run ls' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'Checking.', tool_calls: [] },
      { step_index: 3, type: 'GENERIC', content: 'Command exited with code 0\nok' },
    ]);
    const toolIdDir = writeBrain('tool-id', [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Run tool' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'Checking.', tool_calls: [] },
      { step_index: 3, type: 'GENERIC', tool_call_id: 'call-1', content: 'ok' },
    ]);

    const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
from agy_transcript import is_transcript_settled
print(json.dumps({k: is_transcript_settled(p) for k, p in json.loads(sys.argv[2]).items()}))
`;
    const out = JSON.parse(execFileSync('python3', ['-B', '-c', py, probesDir, JSON.stringify({
      meta: metaDir,
      ask: askDir,
      tool: toolDir,
      toolId: toolIdDir,
    })], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8' }));
    assert.deepEqual(out, { meta: true, ask: false, tool: false, toolId: false });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agy_probe, codex_probe, and omo_probe paginate 50 turns via max_turns and recover full content beyond 12MB tail', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-probe-page-'));
  try {
    const probesDir = path.resolve(import.meta.dirname, '../probes');
    const home = path.join(tmp, 'home');
    const cwd = path.join(tmp, 'repo');
    const surface = path.join(tmp, 'surface');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(surface, { recursive: true });

    // 1. AGY probe with 50 turns (25 user + 25 agent) + >12MB transcript_full.jsonl byte-0 fallback
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    const convId = 'agy-page-50';
    const logs = path.join(agyDir, 'brain', convId, '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(agyDir, 'statusline-last.json'), JSON.stringify({
      ts: Date.now() / 1000,
      conversation_id: convId,
      cwd,
      model: { display_name: 'Gemini Neon' },
    }));
    const agyRecs = [];
    for (let i = 0; i < 25; i += 1) {
      agyRecs.push({
        step_index: i * 2 + 1,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: `2027-01-01T00:${String(i).padStart(2, '0')}:00Z`,
        content: `AGY user ${i + 1}`,
      });
      agyRecs.push({
        step_index: i * 2 + 2,
        type: 'PLANNER_RESPONSE',
        created_at: `2027-01-01T00:${String(i).padStart(2, '0')}:30Z`,
        content: i === 0 ? 'trunc...' : `AGY agent ${i + 1}`,
        ...(i === 0 ? { truncated_fields: ['content'] } : {}),
        tool_calls: [],
      });
    }
    fs.writeFileSync(path.join(logs, 'transcript.jsonl'), agyRecs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const fullPath = path.join(logs, 'transcript_full.jsonl');
    const padChunk = 'x'.repeat(1024 * 1024);
    const fullLines = [JSON.stringify({ step_index: 2, content: 'RECOVERED_FROM_BYTE_ZERO' })];
    for (let k = 0; k < 13; k += 1) {
      fullLines.push(JSON.stringify({ step_index: 9000 + k, content: padChunk }));
    }
    fs.writeFileSync(fullPath, fullLines.join('\n') + '\n');

    const agyEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', HOME: home, USERPROFILE: home, OMO_SURFACE_BASE: surface };
    const agyProbe = path.join(probesDir, 'agy_probe.py');
    const agyDef = JSON.parse(execFileSync('python3', ['-B', agyProbe, cwd, 't1', '', '', '', '', '', '', ''], { env: agyEnv, encoding: 'utf8' }));
    assert.equal(agyDef.turns.length, 32);
    assert.equal(agyDef.totalTurns, 50);
    assert.equal(agyDef.hasMoreOlder, true);
    assert.equal(agyDef.turns[agyDef.turns.length - 1].text, 'AGY agent 25');

    const agyAll = JSON.parse(execFileSync('python3', ['-B', agyProbe, cwd, 't1', '', '', '', '', '', '', '', '0'], { env: agyEnv, encoding: 'utf8' }));
    assert.equal(agyAll.turns.length, 50);
    assert.equal(agyAll.totalTurns, 50);
    assert.equal(agyAll.hasMoreOlder, false);
    assert.equal(agyAll.turns[0].text, 'AGY user 1');
    assert.equal(agyAll.turns[1].text, 'RECOVERED_FROM_BYTE_ZERO');

    const agyAllWord = JSON.parse(execFileSync('python3', ['-B', agyProbe, cwd, 't1', '', '', '', '', '', '', '', 'all'], { env: agyEnv, encoding: 'utf8' }));
    assert.equal(agyAllWord.turns.length, 50);
    assert.equal(agyAllWord.hasMoreOlder, false);

    // 2. Codex probe with 50 turns
    const codexHome = path.join(tmp, 'codex');
    const codexDir = path.join(codexHome, 'sessions', '2027', '01', '01');
    fs.mkdirSync(codexDir, { recursive: true });
    const codexRows = [{ type: 'session_meta', payload: { session_id: 'cdx-50', cwd, model: 'gpt-6.3-astra' } }];
    for (let i = 0; i < 25; i += 1) {
      codexRows.push({ type: 'response_item', timestamp: `2027-01-01T01:${String(i).padStart(2, '0')}:00Z`, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `CDX user ${i + 1}` }] } });
      codexRows.push({ type: 'response_item', timestamp: `2027-01-01T01:${String(i).padStart(2, '0')}:30Z`, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `CDX agent ${i + 1}` }] } });
    }
    codexRows.push({ type: 'event_msg', payload: { type: 'task_complete' } });
    const codexFp = path.join(codexDir, 'rollout-50.jsonl');
    fs.writeFileSync(codexFp, codexRows.map((r) => JSON.stringify(r)).join('\n') + '\n');

    const codexEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', HOME: home, USERPROFILE: home, CODEX_HOME: codexHome };
    const codexProbe = path.join(probesDir, 'codex_probe.py');
    const cdxDef = JSON.parse(execFileSync('python3', ['-B', codexProbe, cwd, 't2'], { env: codexEnv, encoding: 'utf8' }));
    assert.equal(cdxDef.turns.length, 40);
    assert.equal(cdxDef.totalTurns, 50);
    assert.equal(cdxDef.hasMoreOlder, true);
    assert.equal(cdxDef.turnSettled, true);

    const cdxAll = JSON.parse(execFileSync('python3', ['-B', codexProbe, cwd, 't2', '', '', '', '', '', '', '', '0'], { env: codexEnv, encoding: 'utf8' }));
    assert.equal(cdxAll.turns.length, 50);
    assert.equal(cdxAll.totalTurns, 50);
    assert.equal(cdxAll.hasMoreOlder, false);
    assert.equal(cdxAll.turnSettled, true);

    // Pending tool call marks Codex turnSettled=false
    fs.appendFileSync(codexFp, JSON.stringify({ type: 'response_item', payload: { type: 'function_call', call_id: 'fc-open', name: 'shell', arguments: '{"command":"sleep 1"}' } }) + '\n');
    const cdxPending = JSON.parse(execFileSync('python3', ['-B', codexProbe, cwd, 't2'], { env: codexEnv, encoding: 'utf8' }));
    assert.equal(cdxPending.turnSettled, false);

    // 3. OmO probe with 50 turns
    const omoAgentDir = path.join(home, '.omo', 'agent');
    const omoSessDir = path.join(omoAgentDir, 'sessions', '--repo--');
    fs.mkdirSync(omoSessDir, { recursive: true });
    const omoRows = [{ type: 'session', id: 'omo-50', cwd }];
    for (let i = 0; i < 25; i += 1) {
      omoRows.push({ type: 'message', timestamp: `2027-01-01T02:${String(i).padStart(2, '0')}:00Z`, message: { role: 'user', content: [{ type: 'text', text: `OMO user ${i + 1}` }] } });
      omoRows.push({ type: 'message', timestamp: `2027-01-01T02:${String(i).padStart(2, '0')}:30Z`, message: { role: 'assistant', model: 'gpt-6.2-sol', content: [{ type: 'text', text: `OMO agent ${i + 1}` }] } });
    }
    fs.writeFileSync(path.join(omoSessDir, 's50.jsonl'), omoRows.map((r) => JSON.stringify(r)).join('\n') + '\n');

    const omoEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', HOME: home, USERPROFILE: home, OMO_CODING_AGENT_DIR: omoAgentDir };
    const omoProbe = path.join(probesDir, 'omo_probe.py');
    const omoDef = JSON.parse(execFileSync('python3', ['-B', omoProbe, cwd, 't3'], { env: omoEnv, encoding: 'utf8' }));
    assert.equal(omoDef.turns.length, 40);
    assert.equal(omoDef.totalTurns, 50);
    assert.equal(omoDef.hasMoreOlder, true);
    assert.equal(omoDef.turnSettled, true);

    const omoAll = JSON.parse(execFileSync('python3', ['-B', omoProbe, cwd, 't3', '', '', '', '', '', '', '', 'all'], { env: omoEnv, encoding: 'utf8' }));
    assert.equal(omoAll.turns.length, 50);
    assert.equal(omoAll.totalTurns, 50);
    assert.equal(omoAll.hasMoreOlder, false);
    assert.equal(omoAll.turnSettled, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createHcBridge.probeNative and /api/chat forward maxTurns, return pagination meta, and guard monotonic turns', async () => {
  // 1. Bridge forwards normalized maxTurns as sys.argv[10] and isolates cache keys
  const pyArgsSeen = [];
  const bridge = createHcBridge(async (_cmd, args) => {
    const idx = args.indexOf('-c');
    if (idx >= 0) pyArgsSeen.push(args.slice(idx + 2));
    return { code: 0, stdout: JSON.stringify({ provider: 'agy', convId: 'c1', turns: [], totalTurns: 50, hasMoreOlder: args[args.length - 1] !== '0' }), stderr: '' };
  });
  const tm = { address: 't-page', provider: 'agy', cwd: '/work/p', fgPid: 11, createdMs: 1 };
  const rDef = await bridge.probeNative(tm, false, '');
  const rAll = await bridge.probeNative(tm, false, '', { maxTurns: 'all' });
  const rCap = await bridge.probeNative(tm, false, '', { maxTurns: 99999 });
  assert.equal(pyArgsSeen.length, 3);
  assert.equal(pyArgsSeen[0][9], '');
  assert.equal(pyArgsSeen[1][9], '0');
  assert.equal(pyArgsSeen[2][9], '5000');
  assert.equal(rDef.hasMoreOlder, true);
  assert.equal(rAll.hasMoreOlder, false);
  assert.equal(rCap.hasMoreOlder, true);

  // 2. /api/chat?maxTurns=0 forwards maxTurns, returns totalTurns/hasMoreOlder, and preserves monotonic turns
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-chat-page-'));
  const probeOpts = [];
  const mkTurns = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({
    role: (from + i) % 2 === 1 ? 'user' : 'agent',
    text: `Turn ${from + i}`,
    at: `2027-01-01T00:${String(Math.floor((from + i) / 60)).padStart(2, '0')}:${String((from + i) % 60).padStart(2, '0')}Z`,
    work: [],
  }));
  let mode = 'full';
  const fakeBridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => foldTerminalsAndWorkspaces([
      { address: 'host-a/tpage', machine: 'host-a', name: 'agy', cwd: '/work/proj', provider: 'agy', status: 'done', statusMs: 100, isAgent: true, parent: null },
    ]),
    getDori: async () => null,
    collectNativeMeta: async () => ({ titles: {}, statuses: {} }),
    readScreen: async () => 'Completed turn 50 verification cleanly.\n❯\n● READY │ agy',
    probeNative: async (_tm, _force, _raw, opts = {}) => {
      probeOpts.push(opts.maxTurns ?? '');
      if (mode === 'full') return { provider: 'agy', convId: 'conv-mono', turns: mkTurns(1, 50), totalTurns: 50, hasMoreOlder: false };
      if (mode === 'lag-drop') return { provider: 'agy', convId: 'conv-mono', turns: mkTurns(19, 49), totalTurns: 49, hasMoreOlder: true };
      return { provider: 'agy', convId: 'conv-mono', turns: mkTurns(20, 51), totalTurns: 51, hasMoreOlder: true };
    },
  };

  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmp, authToken: 'tok-page' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { authorization: 'Bearer tok-page' };
  try {
    const full = await (await fetch(`${base}/api/chat?address=host-a/tpage&maxTurns=0`, { headers: hdrs })).json();
    assert.equal(full.turns.length, 50);
    assert.equal(full.totalTurns, 50);
    assert.equal(full.hasMoreOlder, false);
    assert.equal(probeOpts[0], '0');

    // Transient tail lag drops turn 50 and shrinks to 31 turns -> monotonic guard keeps full 1..50
    mode = 'lag-drop';
    const lagged = await (await fetch(`${base}/api/chat?address=host-a/tpage`, { headers: hdrs })).json();
    assert.equal(lagged.turns.length, 50);
    assert.equal(lagged.turns[49].text, 'Turn 50');
    assert.equal(lagged.totalTurns, 50);
    assert.equal(lagged.hasMoreOlder, false);

    // Default window advances with brand-new turn 51 -> monotonic guard stitches 1..19 + 20..51
    mode = 'advance';
    const advanced = await (await fetch(`${base}/api/chat?address=host-a/tpage`, { headers: hdrs })).json();
    assert.equal(advanced.turns.length, 51);
    assert.equal(advanced.turns[0].text, 'Turn 1');
    assert.equal(advanced.turns[50].text, 'Turn 51');
    assert.equal(advanced.totalTurns, 51);
    assert.equal(advanced.hasMoreOlder, false);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('F1 + F4: /api/chat isolates conversation fallback, preserves retained history across shorter maxTurns, and merges monotonically on all polls', async () => {
  const mkTurn = (label, role = 'agent', at = '', extra = {}) => ({ role, text: label, at, work: [], ...extra });

  // Unit assertions on mergeTurnsMonotonic covering every rule
  const tA = mkTurn('A', 'user', '2027-01-01T00:00:01Z');
  const tB = mkTurn('B', 'agent', '2027-01-01T00:00:02Z');
  const tC = mkTurn('C', 'user', '2027-01-01T00:00:03Z');
  const tD = mkTurn('D', 'agent', '2027-01-01T00:00:04Z');
  const tE = mkTurn('E', 'user', '2027-01-01T00:00:05Z');
  const tAp = mkTurn('A', 'agent', '2027-01-01T00:00:06Z');
  const tx = (arr) => arr.map((t) => t.text).join('');

  assert.equal(tx(mergeTurnsMonotonic([tA, tB, tC, tD], [tA, tB, tC])), 'ABCD');
  assert.equal(tx(mergeTurnsMonotonic([tA, tB, tC, tD], [tB, tC])), 'ABCD');
  assert.equal(tx(mergeTurnsMonotonic([tA, tB, tC, tD], [tA, tB, tC, tD, tE, tAp])), 'ABCDEA');
  assert.equal(tx(mergeTurnsMonotonic([tB, tC, tD], [tA, tB, tC])), 'ABCD');
  const rep6 = [tA, tB, tA, tB, tA, tB];
  assert.equal(mergeTurnsMonotonic(rep6, rep6).length, 6);
  // Streaming last-agent-turn growth
  const streamMerged = mergeTurnsMonotonic(
    [mkTurn('u1', 'user', 't1'), mkTurn('partial', 'agent', 't2')],
    [mkTurn('u1', 'user', 't1'), mkTurn('partial complete reply', 'agent', 't2')],
  );
  assert.equal(streamMerged.length, 2);
  assert.equal(streamMerged[1].text, 'partial complete reply');

  // HTTP /api/chat integration checks for F1 + F4
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-f1-f4-'));
  let liveTerm = { address: 'host-a/tiso', machine: 'host-a', name: 'agy', cwd: '/work/proj', provider: 'agy', status: 'done', statusMs: 100, resumeId: 'res-a', createdMs: 1000, isAgent: true, parent: null };
  let nextResp = null;
  const fakeBridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => foldTerminalsAndWorkspaces([liveTerm]),
    getDori: async () => null,
    collectNativeMeta: async () => ({ titles: {}, statuses: {} }),
    readScreen: async () => 'Completed conversation verification cleanly.\n❯\n● READY │ agy',
    probeNative: async () => nextResp,
  };
  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmp, authToken: 'tok-f1f4' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { authorization: 'Bearer tok-f1f4' };
  try {
    // 1. Seed Conv A with ABCD via maxTurns=all
    nextResp = { provider: 'agy', convId: 'conv-A', resumeId: 'res-a', turns: [tA, tB, tC, tD], totalTurns: 4, hasMoreOlder: false };
    const rA1 = await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(tx(rA1.turns), 'ABCD');
    assert.equal(rA1.hasMoreOlder, false);

    // 2. F4: explicit ?maxTurns=all returning ABC preserves D
    nextResp = { provider: 'agy', convId: 'conv-A', resumeId: 'res-a', turns: [tA, tB, tC], totalTurns: 3, hasMoreOlder: false };
    const rA2 = await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(tx(rA2.turns), 'ABCD');
    assert.equal(rA2.totalTurns, 4);

    // 3. F1: explicit shorter ?maxTurns=2 projects CD with hasMoreOlder=true WITHOUT shrinking retained ABCD
    nextResp = { provider: 'agy', convId: 'conv-A', resumeId: 'res-a', turns: [tC, tD], totalTurns: 4, hasMoreOlder: true };
    const rAshort = await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=2`, { headers: hdrs })).json();
    assert.equal(tx(rAshort.turns), 'CD');
    assert.equal(rAshort.totalTurns, 4);
    assert.equal(rAshort.hasMoreOlder, true);
    nextResp = null;
    const rAafterShort = await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(rAafterShort.staleFallback, true);
    assert.equal(tx(rAafterShort.turns), 'ABCD');
    assert.equal(rAafterShort.hasMoreOlder, false);

    // 4. F4: default poll extending ABCD -> ABCDEA returns ABCDEA
    nextResp = { provider: 'agy', convId: 'conv-A', resumeId: 'res-a', turns: [tA, tB, tC, tD, tE, tAp], totalTurns: 6, hasMoreOlder: false };
    const rAext = await (await fetch(`${base}/api/chat?address=host-a/tiso`, { headers: hdrs })).json();
    assert.equal(tx(rAext.turns), 'ABCDEA');

    // 5. F1: Conv B on same terminal returning empty MUST NOT leak Conv A's turns
    nextResp = { provider: 'agy', convId: 'conv-B', resumeId: 'res-a', turns: [], totalTurns: 0, hasMoreOlder: false };
    const rBempty = await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(rBempty.staleFallback, false);
    assert.equal(rBempty.usingNative, false);
    assert.equal(rBempty.native?.convId, 'conv-B');

    // 6. F1: Re-seed Conv A, then change live resumeId -> null probe MUST NOT fall back to Conv A
    nextResp = { provider: 'agy', convId: 'conv-A', resumeId: 'res-a', turns: [tA, tB], totalTurns: 2, hasMoreOlder: false };
    await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    liveTerm = { ...liveTerm, resumeId: 'res-other' };
    nextResp = null;
    const rResumeMismatch = await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(rResumeMismatch.staleFallback, false);
    assert.equal(rResumeMismatch.usingNative, false);

    // 7. F1: Re-seed Conv A with convId, then receive non-empty turns with missing convId -> MUST NOT merge A + unrelated turns
    liveTerm = { ...liveTerm, resumeId: 'res-a' };
    nextResp = { provider: 'agy', convId: 'conv-A', resumeId: 'res-a', turns: [tA, tB], totalTurns: 2, hasMoreOlder: false };
    await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    nextResp = { provider: 'agy', convId: '', resumeId: 'res-a', turns: [mkTurn('OTHER', 'user', 't9')], totalTurns: 1, hasMoreOlder: false };
    const rNoConv = await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(rNoConv.turns.length, 1);
    assert.equal(rNoConv.turns[0].text, 'OTHER');

    // 8. F4: Backward overlap BCD -> ABC via HTTP returns ABCD; repeated ABABAB stays 6 turns
    nextResp = { provider: 'agy', convId: 'conv-C', resumeId: 'res-a', turns: [tB, tC, tD], totalTurns: 3, hasMoreOlder: true };
    await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    nextResp = { provider: 'agy', convId: 'conv-C', resumeId: 'res-a', turns: [tA, tB, tC], totalTurns: 3, hasMoreOlder: false };
    const rBwd = await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(tx(rBwd.turns), 'ABCD');

    nextResp = { provider: 'agy', convId: 'conv-R', resumeId: 'res-a', turns: rep6, totalTurns: 6, hasMoreOlder: false };
    await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    const rRep = await (await fetch(`${base}/api/chat?address=host-a/tiso&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(rRep.turns.length, 6);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('F7 + P2: AGY recovers truncated Turn #1 USER_INPUT + PLANNER_RESPONSE beyond 12MB and session_titles_probe matches settlement across GENERIC metadata & >64KB tail', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-f7-p2-'));
  try {
    const probesDir = path.resolve(import.meta.dirname, '../probes');
    const home = path.join(tmp, 'home');
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    const cid = 'agy-f7-trunc';
    const logs = path.join(agyDir, 'brain', cid, '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(agyDir, 'statusline-last.json'), JSON.stringify({ ts: Date.now() / 1000, conversation_id: cid, cwd: tmp, model: { display_name: 'Gemini Neon' } }));

    // Truncated Turn #1 USER_INPUT AND PLANNER_RESPONSE, plus trailing non-tool GENERIC metadata and >70KB padding
    const recs = [
      { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2027-01-01T00:00:00Z', content: 'trunc user...', truncated_fields: ['content'] },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2027-01-01T00:00:05Z', content: 'trunc agent...', truncated_fields: ['content'], tool_calls: [] },
      { step_index: 3, type: 'GENERIC', content: `Created At: 2027-01-01T00:00:06Z\nMeta note ${'m'.repeat(72000)}` },
    ];
    fs.writeFileSync(path.join(logs, 'transcript.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const padChunk = 'p'.repeat(1024 * 1024);
    const fullLines = [
      JSON.stringify({ step_index: 1, content: '<USER_REQUEST>\nRECOVERED_USER_TURN_ONE\n</USER_REQUEST>' }),
      JSON.stringify({ step_index: 2, content: 'RECOVERED_AGENT_TURN_ONE' }),
      ...Array.from({ length: 13 }, (_, k) => JSON.stringify({ step_index: 900 + k, content: padChunk })),
    ];
    fs.writeFileSync(path.join(logs, 'transcript_full.jsonl'), fullLines.join('\n') + '\n');

    const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
from agy_transcript import is_transcript_settled, reduce_transcript_window
from session_titles_probe import is_agy_turn_settled
wins = reduce_transcript_window(sys.argv[2], "Gemini Neon", 32)[0]
print(json.dumps({
  "user": wins[0]["text"],
  "agent": wins[1]["text"],
  "agySettled": is_transcript_settled(sys.argv[2]),
  "titlesSettled": is_agy_turn_settled(sys.argv[3], sys.argv[4]),
}))
`;
    const brainDir = path.join(agyDir, 'brain', cid);
    const res = JSON.parse(execFileSync('python3', ['-B', '-c', py, probesDir, brainDir, agyDir, cid], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      encoding: 'utf8',
    }));
    assert.equal(res.user, 'RECOVERED_USER_TURN_ONE');
    assert.equal(res.agent, 'RECOVERED_AGENT_TURN_ONE');
    assert.equal(res.agySettled, true);
    assert.equal(res.titlesSettled, true);

    // Ensure session_titles_probe rejects trailing ask/tool/tool_call_id/media GENERIC records just like agy_transcript
    const cases = {
      ask: [{ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Done.', tool_calls: [] }, { step_index: 2, type: 'GENERIC', content: 'Created At: 2027-01-01\nA1: Yes' }],
      tool: [{ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Done.', tool_calls: [] }, { step_index: 2, type: 'GENERIC', content: 'Command exited with code 0' }],
      toolId: [{ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Done.', tool_calls: [] }, { step_index: 2, type: 'GENERIC', tool_call_id: 'c1', content: 'meta' }],
      media: [{ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Done.', tool_calls: [] }, { step_index: 2, type: 'GENERIC', media: [{ uri: '/tmp/a.png', mime_type: 'image/png' }], content: 'meta' }],
    };
    const agyCases = {};
    for (const [k, rows] of Object.entries(cases)) {
      const ld = path.join(agyDir, 'brain', k, '.system_generated', 'logs');
      fs.mkdirSync(ld, { recursive: true });
      fs.writeFileSync(path.join(ld, 'transcript.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      agyCases[k] = path.join(agyDir, 'brain', k);
    }
    const cmpPy = `
import json, sys
sys.path.insert(0, sys.argv[1])
from agy_transcript import is_transcript_settled
from session_titles_probe import is_agy_turn_settled
cases = json.loads(sys.argv[3])
print(json.dumps({k: [is_transcript_settled(p), is_agy_turn_settled(sys.argv[2], k)] for k, p in cases.items()}))
`;
    const cmp = JSON.parse(execFileSync('python3', ['-B', '-c', cmpPy, probesDir, agyDir, JSON.stringify(agyCases)], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      encoding: 'utf8',
    }));
    assert.deepEqual(cmp, { ask: [false, false], tool: [false, false], toolId: [false, false], media: [false, false] });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('F8: OmO/Codex settlement never emits false READY or BLOCKED+settled and relay ignores stale Codex Worked-for chrome', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-f8-'));
  try {
    const probesDir = path.resolve(import.meta.dirname, '../probes');
    const writeJsonl = (name, rows) => {
      const fp = path.join(tmp, name);
      fs.writeFileSync(fp, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      return fp;
    };
    const omoBlockedFp = writeJsonl('omo-blocked.jsonl', [
      { type: 'session', id: 'omo-b', cwd: tmp },
      { type: 'message', timestamp: '2027-01-01T00:00:00Z', message: { role: 'user', content: [{ type: 'text', text: 'Ship?' }] } },
      { type: 'message', timestamp: '2027-01-01T00:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Need confirmation.' }, { type: 'toolCall', id: 'q1', name: 'ask_user_question', arguments: { questions: [{ question: 'Proceed?' }] } }] } },
      { type: 'custom', customType: 'session-lifecycle', data: { state: 'idle' } },
    ]);
    const omoWaitingFp = writeJsonl('omo-waiting.jsonl', [
      { type: 'session', id: 'omo-w', cwd: tmp },
      { type: 'message', timestamp: '2027-01-01T00:00:00Z', message: { role: 'user', content: [{ type: 'text', text: 'Hi' }] } },
      { type: 'message', timestamp: '2027-01-01T00:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Waiting.' }] } },
      { type: 'custom', customType: 'session-lifecycle', data: { state: 'idle', waitingOn: { human: ['approval'] } } },
    ]);
    const omoReopenToolFp = writeJsonl('omo-reopen.jsonl', [
      { type: 'session', id: 'omo-r', cwd: tmp },
      { type: 'message', timestamp: '2027-01-01T00:00:00Z', message: { role: 'user', content: [{ type: 'text', text: 'Step 1' }] } },
      { type: 'message', timestamp: '2027-01-01T00:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Done 1.' }] } },
      { type: 'custom', customType: 'session-lifecycle', data: { state: 'idle' } },
      { type: 'message', timestamp: '2027-01-01T00:00:02Z', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc-2', name: 'bash', arguments: { command: 'sleep 1' } }] } },
    ]);
    const cdxReopenToolFp = writeJsonl('cdx-reopen.jsonl', [
      { type: 'session_meta', payload: { session_id: 'cdx-r', cwd: tmp } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'First task' }] } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:01Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } },
      { type: 'event_msg', payload: { type: 'task_complete' } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:02Z', payload: { type: 'function_call', call_id: 'fc-2', name: 'shell', arguments: '{"command":"ls"}' } },
    ]);
    const cdxEmptyCompleteFp = writeJsonl('cdx-empty.jsonl', [
      { type: 'session_meta', payload: { session_id: 'cdx-e', cwd: tmp } },
      { type: 'event_msg', payload: { type: 'task_complete' } },
    ]);
    const cdxReopenUserFp = writeJsonl('cdx-user.jsonl', [
      { type: 'session_meta', payload: { session_id: 'cdx-u', cwd: tmp } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'One' }] } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:01Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done one.' }] } },
      { type: 'event_msg', payload: { type: 'task_complete' } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:02Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Two' }] } },
    ]);

    const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
from probe_common import is_turns_settled
from omo_transcript import reduce_omo_session
from codex_transcript import reduce_codex_rollout
p = json.loads(sys.argv[2])
sample = [{"role": "agent", "text": "ok"}]
print(json.dumps({
  "settledStates": {s: is_turns_settled(sample, agent_state=s) for s in ("BLOCKED", "WORKING", "RUNNING", "THINKING", "TOOL", "STREAMING", "READY")},
  "omoBlocked": reduce_omo_session(p["omoBlocked"]),
  "omoWaiting": reduce_omo_session(p["omoWaiting"]),
  "omoReopen": reduce_omo_session(p["omoReopen"]),
  "cdxReopen": reduce_codex_rollout(p["cdxReopen"], 1700000000.0),
  "cdxEmpty": reduce_codex_rollout(p["cdxEmpty"], 1700000000.0),
  "cdxUser": reduce_codex_rollout(p["cdxUser"], 1700000000.0),
}))
`;
    const out = JSON.parse(execFileSync('python3', ['-B', '-c', py, probesDir, JSON.stringify({
      omoBlocked: omoBlockedFp,
      omoWaiting: omoWaitingFp,
      omoReopen: omoReopenToolFp,
      cdxReopen: cdxReopenToolFp,
      cdxEmpty: cdxEmptyCompleteFp,
      cdxUser: cdxReopenUserFp,
    })], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8' }));

    assert.deepEqual(out.settledStates, { BLOCKED: false, WORKING: false, RUNNING: false, THINKING: false, TOOL: false, STREAMING: false, READY: true });
    assert.equal(out.omoBlocked.agent_state, 'BLOCKED');
    assert.equal(out.omoBlocked.turn_settled, false);
    assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'omo', nativeState: { agentState: out.omoBlocked.agent_state, turnSettled: out.omoBlocked.turn_settled }, pendingPrompt: out.omoBlocked.pending_prompt }), 'blocked');
    assert.equal(out.omoWaiting.agent_state, 'BLOCKED');
    assert.equal(out.omoWaiting.turn_settled, false);
    assert.equal(reconcileSessionStatus({ rawStatus: 'done', provider: 'omo', rawScreen: '● READY │ omo', nativeState: { agentState: out.omoWaiting.agent_state, turnSettled: out.omoWaiting.turn_settled } }), 'blocked');
    assert.equal(out.omoReopen.agent_state, 'WORKING');
    assert.equal(out.omoReopen.turn_settled, false);
    assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'omo', nativeState: { agentState: out.omoReopen.agent_state, turnSettled: out.omoReopen.turn_settled } }), 'working');
    assert.equal(out.cdxReopen.agent_state, 'WORKING');
    assert.equal(out.cdxReopen.turn_settled, false);
    assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'codex', nativeState: { agentState: out.cdxReopen.agent_state, turnSettled: out.cdxReopen.turn_settled } }), 'working');
    assert.equal(out.cdxEmpty.agent_state, '');
    assert.equal(out.cdxEmpty.turn_settled, false);
    assert.equal(out.cdxUser.agent_state, 'WORKING');
    assert.equal(out.cdxUser.turn_settled, false);

    // Historical Codex "Worked for 12s" followed by new user prompt MUST NOT be treated as ready
    const workedThenPrompt = '• Worked for 12s ────────────────\n› Run full integration checks';
    assert.equal(inspectScreenStatus(workedThenPrompt, 'codex'), '');
    assert.equal(
      reconcileSessionStatus({
        rawStatus: 'working',
        provider: 'codex',
        rawScreen: workedThenPrompt,
        nativeState: { agentState: 'WORKING', turnSettled: false },
      }),
      'working',
    );
    // Weak Codex footer chrome ("Worked for" + idle prompt) must NOT override native WORKING + turnSettled=false
    const workedWithIdle = '• Worked for 12s ────────────────\n› Ask Codex to do anything';
    assert.equal(
      reconcileSessionStatus({
        rawStatus: 'working',
        provider: 'codex',
        rawScreen: workedWithIdle,
        nativeState: { agentState: 'WORKING', turnSettled: false },
      }),
      'working',
    );
    // Explicit ● READY badge still overrides weak/stale native WORKING
    assert.equal(
      reconcileSessionStatus({
        rawStatus: 'working',
        provider: 'codex',
        rawScreen: '● READY │ codex │ ctx 10%',
        nativeState: { agentState: 'WORKING', turnSettled: false },
      }),
      'done',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R2-01 + R2-06: /api/chat invalidates retained turns across fgPid changes and clears obsolete hasMoreOlder on complete stepped reads', async () => {
  const mkTurn = (label, role = 'agent', at = '') => ({ role, text: label, at, work: [] });
  const tA = mkTurn('A', 'user', '2027-01-01T00:00:01Z');
  const tB = mkTurn('B', 'agent', '2027-01-01T00:00:02Z');
  const tC = mkTurn('C', 'user', '2027-01-01T00:00:03Z');
  const tD = mkTurn('D', 'agent', '2027-01-01T00:00:04Z');
  const tx = (arr) => arr.map((t) => t.text).join('');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-r2-01-06-'));
  let liveTerm = {
    address: 'host-a/tpid',
    machine: 'host-a',
    name: 'agy',
    cwd: '/work/proj',
    provider: 'agy',
    status: 'done',
    statusMs: 100,
    fgPid: 2,
    createdMs: 1000,
    isAgent: true,
    parent: null,
  };
  let nextResp = null;
  const fakeBridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => foldTerminalsAndWorkspaces([liveTerm]),
    getDori: async () => null,
    collectNativeMeta: async () => ({ titles: {}, statuses: {} }),
    readScreen: async () => 'Fresh terminal screen.\n❯\n● READY │ agy',
    probeNative: async () => nextResp,
  };

  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmp, authToken: 'tok-r2' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { authorization: 'Bearer tok-r2' };
  try {
    // R2-01: Seed PID 2 with conversation D (ABCD), then change PID to 3 on same address/provider/createdMs
    nextResp = { provider: 'agy', convId: 'conv-D', turns: [tA, tB, tC, tD], totalTurns: 4, hasMoreOlder: false };
    const seeded = await (await fetch(`${base}/api/chat?address=host-a/tpid&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(tx(seeded.turns), 'ABCD');
    assert.equal(seeded.native?.convId, 'conv-D');

    liveTerm = { ...liveTerm, fgPid: 3 };
    nextResp = null;
    const afterPidChange = await (await fetch(`${base}/api/chat?address=host-a/tpid&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(afterPidChange.staleFallback, false);
    assert.equal(afterPidChange.usingNative, false);
    assert.notEqual(afterPidChange.native?.convId, 'conv-D');
    assert.equal(tx(afterPidChange.turns).includes('ABCD'), false);

    // Retained entry must have been deleted (not merely bypassed)
    liveTerm = { ...liveTerm, fgPid: 2 };
    const afterPidRevert = await (await fetch(`${base}/api/chat?address=host-a/tpid&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(afterPidRevert.staleFallback, false);
    assert.equal(afterPidRevert.usingNative, false);

    // R2-01: Also handle nested foreground.pid when top-level fgPid is absent
    liveTerm = { address: 'host-a/tpid', machine: 'host-a', name: 'agy', cwd: '/work/proj', provider: 'agy', status: 'done', statusMs: 101, createdMs: 1000, foreground: { pid: 2 }, isAgent: true, parent: null };
    nextResp = { provider: 'agy', convId: 'conv-D', turns: [tA, tB, tC, tD], totalTurns: 4, hasMoreOlder: false };
    await (await fetch(`${base}/api/chat?address=host-a/tpid&maxTurns=all`, { headers: hdrs })).json();
    liveTerm = { ...liveTerm, foreground: { pid: 3 } };
    nextResp = null;
    const afterNestedPidChange = await (await fetch(`${base}/api/chat?address=host-a/tpid&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(afterNestedPidChange.staleFallback, false);
    assert.equal(afterNestedPidChange.usingNative, false);

    // R2-06: Seed CD / total=4 / hasMoreOlder=true, then stepped ?maxTurns=90 returning ABCD / total=4 / hasMoreOlder=false
    liveTerm = { ...liveTerm, fgPid: 10, statusMs: 200 };
    nextResp = { provider: 'agy', convId: 'conv-step', turns: [tC, tD], totalTurns: 4, hasMoreOlder: true };
    const rPartial = await (await fetch(`${base}/api/chat?address=host-a/tpid&maxTurns=2`, { headers: hdrs })).json();
    assert.equal(tx(rPartial.turns), 'CD');
    assert.equal(rPartial.hasMoreOlder, true);

    nextResp = { provider: 'agy', convId: 'conv-step', turns: [tA, tB, tC, tD], totalTurns: 4, hasMoreOlder: false };
    const rSteppedComplete = await (await fetch(`${base}/api/chat?address=host-a/tpid&maxTurns=90`, { headers: hdrs })).json();
    assert.equal(tx(rSteppedComplete.turns), 'ABCD');
    assert.equal(rSteppedComplete.totalTurns, 4);
    assert.equal(rSteppedComplete.hasMoreOlder, false);

    // Subsequent stale fallback must keep hasMoreOlder=false (not resurrect obsolete true)
    nextResp = null;
    const rFallbackAfterComplete = await (await fetch(`${base}/api/chat?address=host-a/tpid&maxTurns=90`, { headers: hdrs })).json();
    assert.equal(rFallbackAfterComplete.staleFallback, true);
    assert.equal(tx(rFallbackAfterComplete.turns), 'ABCD');
    assert.equal(rFallbackAfterComplete.hasMoreOlder, false);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R2-03: mergeTurnsMonotonic handles streaming growth and stale-prefix regression with content-bearing anchor keys', () => {
  const mk = (text, role = 'agent', at = '', extra = {}) => ({ role, text, at, work: [], ...extra });
  const A = mk('A', 'user', 't1');
  const B = mk('B', 'agent', 't2');
  const C = mk('C', 'user', 't3');
  const partial = mk('partial', 'agent', 't4', { id: 's4' });
  const full = mk('partial complete', 'agent', 't4', { id: 's4' });
  const tx = (arr) => arr.map((t) => t.text).join('|');

  // Regression: multi-turn and single-turn stale-prefix snapshots preserve complete reply + full history
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, full], [C, partial])), 'A|B|C|partial complete');
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, full], [partial])), 'A|B|C|partial complete');

  // Growth: multi-turn and single-turn snapshots upgrade partial reply to complete reply
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, partial], [C, full])), 'A|B|C|partial complete');
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, partial], [full])), 'A|B|C|partial complete');

  // Regression with trailing new turn preserves complete reply AND appends new turn
  const D = mk('next', 'user', 't5');
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, full], [C, partial, D])), 'A|B|C|partial complete|next');
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, full], [partial, D])), 'A|B|C|partial complete|next');

  // Work-only growth and regression with identical text
  const w1 = mk('working', 'agent', 't4', { id: 's4', work: [{ name: 'read_file' }] });
  const w2 = mk('working', 'agent', 't4', { id: 's4', work: [{ name: 'read_file' }, { name: 'edit_file' }] });
  assert.equal(mergeTurnsMonotonic([A, w1], [A, w2])[1].work.length, 2);
  assert.equal(mergeTurnsMonotonic([A, w2], [A, w1])[1].work.length, 2);
  assert.equal(mergeTurnsMonotonic([A, w2], [w1])[1].work.length, 2);

  // Different stable IDs must NOT merge as streaming growth/regression
  const otherId = mk('partial complete', 'agent', 't4', { id: 's99' });
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, partial], [otherId])), 'partial complete');

  // Multi-turn anchor specificity beats head-matches-last on repeated agent messages
  const r1 = mk('a', 'agent');
  const r2 = mk('ab', 'agent');
  const r3 = mk('abc', 'agent');
  assert.equal(tx(mergeTurnsMonotonic([r1, r1, r2], [r1, r3])), 'a|a|abc');
});

test('R2-05: reconcileSessionStatus enforces precedence independent of rawStatus and rejects stale READY badges', () => {
  // raw='done' or 'idle' with active native state + unsettled turn -> 'working'
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'done', provider: 'codex', nativeState: { agentState: 'WORKING', turnSettled: false } }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'idle', provider: 'omo', nativeState: { agentState: 'WORKING', turnSettled: false } }),
    'working',
  );

  // Historical ● READY followed by new prompt / activity line is rejected as stale
  const staleReadyPrompt = '● READY │ omo │ ctx 20%\n> run tests';
  assert.equal(inspectScreenStatus(staleReadyPrompt, 'omo'), '');
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'working', provider: 'omo', rawScreen: staleReadyPrompt, nativeState: { turnSettled: false } }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'working', provider: 'codex', rawScreen: '● READY │ codex\n› run tests', nativeState: { turnSettled: false } }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'working', provider: 'omo', rawScreen: '● READY │ omo\n• Ran npm test', nativeState: { turnSettled: false } }),
    'working',
  );

  // BLOCKED native state always beats ● READY badge regardless of rawStatus
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'done', provider: 'omo', rawScreen: '● READY │ omo', nativeState: { agentState: 'BLOCKED', turnSettled: false } }),
    'blocked',
  );

  // Live ● READY followed only by footer chrome or after an older prompt remains valid
  const liveAfterOld = '● READY │ omo\n> run tests\n● READY │ omo │ ctx 22%\nG5h 98% · G7d 100%';
  assert.equal(inspectScreenStatus(liveAfterOld, 'omo'), 'ready');
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'working', provider: 'omo', rawScreen: liveAfterOld, nativeState: { turnSettled: false } }),
    'done',
  );
});

test('R2-07: agy_transcript and session_titles_probe both reject settlement on truncated tool_calls recovery and missing full transcript', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-r2-07-'));
  try {
    const probesDir = path.resolve(import.meta.dirname, '../probes');
    const agyDir = path.join(tmp, 'agy');
    const writeCase = (cid, recs, fullLines = null) => {
      const logs = path.join(agyDir, 'brain', cid, '.system_generated', 'logs');
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
      if (fullLines !== null) {
        fs.writeFileSync(path.join(logs, 'transcript_full.jsonl'), fullLines.join('\n') + '\n');
      }
      return path.join(agyDir, 'brain', cid);
    };

    const truncStep = [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Run tests' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'Running checks.', tool_calls: [], truncated_fields: ['tool_calls'] },
    ];
    const tailBrain = writeCase('tail-tc', truncStep, [
      JSON.stringify({ step_index: 2, tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] }),
    ]);
    const pad = 'p'.repeat(1024 * 1024);
    const farBrain = writeCase('far-tc', truncStep, [
      JSON.stringify({ step_index: 2, tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] }),
      ...Array.from({ length: 13 }, (_, k) => JSON.stringify({ step_index: 800 + k, content: pad })),
    ]);
    const missingBrain = writeCase('missing-full', truncStep, null);
    const emptyFullBrain = writeCase('empty-tc', truncStep, [
      JSON.stringify({ step_index: 2, tool_calls: [] }),
    ]);

    const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
from agy_transcript import is_transcript_settled
from session_titles_probe import is_agy_turn_settled
cases = json.loads(sys.argv[3])
print(json.dumps({k: [is_transcript_settled(p), is_agy_turn_settled(sys.argv[2], k)] for k, p in cases.items()}))
`;
    const out = JSON.parse(execFileSync('python3', ['-B', '-c', py, probesDir, agyDir, JSON.stringify({
      'tail-tc': tailBrain,
      'far-tc': farBrain,
      'missing-full': missingBrain,
      'empty-tc': emptyFullBrain,
    })], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8' }));

    assert.deepEqual(out['tail-tc'], [false, false]);
    assert.deepEqual(out['far-tc'], [false, false]);
    assert.deepEqual(out['missing-full'], [false, false]);
    assert.deepEqual(out['empty-tc'], [true, true]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R3-01, R3-03, R3-04, R3-05: general offset merge, missing PID/startedAt guard, prompt-after-footer status, and fail-closed AGY settlement', async () => {
  const mk = (text, role = 'agent', at = '', extra = {}) => ({ role, text, at, work: [], ...extra });
  const tx = (arr) => arr.map((t) => t.text).join('|');
  const A = mk('A', 'user', 't1');
  const B = mk('B', 'agent', 't2');
  const C = mk('C', 'user', 't3');
  const D = mk('D', 'agent', 't4');
  const E = mk('E', 'user', 't5');
  const F = mk('F', 'agent', 't6');
  const X = mk('X', 'user', 't7');
  const Y = mk('Y', 'agent', 't8');
  const Ap = mk('A', 'agent', 't9');
  const partial = mk('partial', 'agent', 't4', { id: 's4' });
  const full = mk('partial complete', 'agent', 't4', { id: 's4' });

  // R3-01 unit matrix
  assert.equal(tx(mergeTurnsMonotonic([C, full], [A, B, C, partial])), 'A|B|C|partial complete');
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, full, E, F], [C, partial])), 'A|B|C|partial complete|E|F');
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, full, E, F], [A, B, C, partial])), 'A|B|C|partial complete|E|F');
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, D], [A, B, C])), 'A|B|C|D');
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, D], [B, C])), 'A|B|C|D');
  assert.equal(tx(mergeTurnsMonotonic([B, C, D], [A, B, C])), 'A|B|C|D');
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, D], [A, B, C, D, E, Ap])), 'A|B|C|D|E|A');
  assert.equal(mergeTurnsMonotonic([A, B, A, B, A, B], [A, B, A, B, A, B]).length, 6);
  assert.equal(tx(mergeTurnsMonotonic([A, B, A, B], [A, B])), 'A|B|A|B');
  assert.equal(tx(mergeTurnsMonotonic([A, B, A, B], [A, B, A, B])), 'A|B|A|B');
  assert.equal(tx(mergeTurnsMonotonic([A, B, C, D], [X, Y])), 'X|Y');

  // R3-01 + R3-03 HTTP /api/chat checks
  const tmpHttp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-r3-http-'));
  let liveTerm = {
    address: 'host-a/tr3',
    machine: 'host-a',
    name: 'agy',
    cwd: '/work/proj',
    provider: 'agy',
    status: 'done',
    statusMs: 100,
    fgPid: 12,
    createdMs: 1000,
    isAgent: true,
    parent: null,
  };
  let nextResp = null;
  const fakeBridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => foldTerminalsAndWorkspaces([liveTerm]),
    getDori: async () => null,
    collectNativeMeta: async () => ({ titles: {}, statuses: {} }),
    readScreen: async () => 'Fresh terminal screen.\n❯\n● READY │ agy',
    probeNative: async () => nextResp,
  };
  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmpHttp, authToken: 'tok-r3' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { authorization: 'Bearer tok-r3' };
  try {
    // R3-01: maxTurns=2 seeds [C, "partial complete"] -> maxTurns=90 returns [A, B, C, "partial"] with hasMoreOlder=false
    nextResp = { provider: 'agy', convId: 'conv-r3', turns: [C, full], totalTurns: 4, hasMoreOlder: true };
    const r2 = await (await fetch(`${base}/api/chat?address=host-a/tr3&maxTurns=2`, { headers: hdrs })).json();
    assert.equal(tx(r2.turns), 'C|partial complete');
    assert.equal(r2.hasMoreOlder, true);

    nextResp = { provider: 'agy', convId: 'conv-r3', turns: [A, B, C, partial], totalTurns: 4, hasMoreOlder: false };
    const r90 = await (await fetch(`${base}/api/chat?address=host-a/tr3&maxTurns=90`, { headers: hdrs })).json();
    assert.equal(tx(r90.turns), 'A|B|C|partial complete');
    assert.equal(r90.totalTurns, 4);
    assert.equal(r90.hasMoreOlder, false);

    // R3-03: PID 12 retained conversation D -> PID 0 + null probe MUST NOT return conversation D or staleFallback: true
    nextResp = { provider: 'agy', convId: 'conv-D', turns: [A, B, C, D], totalTurns: 4, hasMoreOlder: false };
    const seeded = await (await fetch(`${base}/api/chat?address=host-a/tr3&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(seeded.native?.convId, 'conv-D');

    liveTerm = { ...liveTerm, fgPid: 0 };
    nextResp = null;
    const afterPidZero = await (await fetch(`${base}/api/chat?address=host-a/tr3&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(afterPidZero.staleFallback, false);
    assert.equal(afterPidZero.usingNative, false);
    assert.notEqual(afterPidZero.native?.convId, 'conv-D');

    // R3-03: Missing startedAt when previously bound must also fail continuity
    liveTerm = { ...liveTerm, fgPid: 12, createdMs: 1000, statusMs: 101 };
    nextResp = { provider: 'agy', convId: 'conv-D', turns: [A, B, C, D], totalTurns: 4, hasMoreOlder: false };
    await (await fetch(`${base}/api/chat?address=host-a/tr3&maxTurns=all`, { headers: hdrs })).json();
    liveTerm = { ...liveTerm, createdMs: 0 };
    nextResp = null;
    const afterMissingStart = await (await fetch(`${base}/api/chat?address=host-a/tr3&maxTurns=all`, { headers: hdrs })).json();
    assert.equal(afterMissingStart.staleFallback, false);
    assert.equal(afterMissingStart.usingNative, false);
    assert.notEqual(afterMissingStart.native?.convId, 'conv-D');
  } finally {
    server.close();
    fs.rmSync(tmpHttp, { recursive: true, force: true });
  }

  // R3-04: User prompt containing footer keywords ("plan mode") and prompt after Codex idle line
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '● READY │ codex\n› enable plan mode',
      nativeState: { agentState: 'WORKING', turnSettled: false },
    }),
    'working',
  );
  assert.equal(
    inspectScreenStatus('› Ask Codex to do anything\n› run tests', 'codex'),
    '',
  );
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '› Ask Codex to do anything\n› run tests',
    }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '• Worked for 1m 35s\n› Ask Codex to do anything\n› run tests',
    }),
    'working',
  );

  // R3-05: Fail-closed AGY settlement when transcript_full.jsonl is missing, lacks step_index, or step_index is non-int
  const tmpPy = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-r3-05-'));
  try {
    const probesDir = path.resolve(import.meta.dirname, '../probes');
    const agyDir = path.join(tmpPy, 'agy');
    const writeCase = (cid, recs, fullLines = null) => {
      const logs = path.join(agyDir, 'brain', cid, '.system_generated', 'logs');
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
      if (fullLines !== null) {
        fs.writeFileSync(path.join(logs, 'transcript_full.jsonl'), fullLines.join('\n') + '\n');
      }
      return path.join(agyDir, 'brain', cid);
    };
    const truncStep = [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Run tests' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'Done.', tool_calls: [], truncated_fields: ['tool_calls'] },
    ];
    const missingFull = writeCase('missing-full', truncStep, null);
    const missingStep = writeCase('missing-step', truncStep, [
      JSON.stringify({ step_index: 1, content: 'Run tests' }),
    ]);
    const badStepIdx = writeCase('bad-step-idx', [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Run tests' },
      { step_index: 'two', type: 'PLANNER_RESPONSE', content: 'Done.', tool_calls: [], truncated_fields: ['tool_calls'] },
    ], [JSON.stringify({ step_index: 'two', tool_calls: [] })]);
    const recoveredEmpty = writeCase('recovered-empty', truncStep, [
      JSON.stringify({ step_index: 2, tool_calls: [] }),
    ]);
    const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
from agy_transcript import is_transcript_settled
from session_titles_probe import is_agy_turn_settled
cases = json.loads(sys.argv[3])
print(json.dumps({k: [is_transcript_settled(p), is_agy_turn_settled(sys.argv[2], k)] for k, p in cases.items()}))
`;
    const out = JSON.parse(execFileSync('python3', ['-B', '-c', py, probesDir, agyDir, JSON.stringify({
      'missing-full': missingFull,
      'missing-step': missingStep,
      'bad-step-idx': badStepIdx,
      'recovered-empty': recoveredEmpty,
    })], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8' }));
    assert.deepEqual(out['missing-full'], [false, false]);
    assert.deepEqual(out['missing-step'], [false, false]);
    assert.deepEqual(out['bad-step-idx'], [false, false]);
    assert.deepEqual(out['recovered-empty'], [true, true]);
  } finally {
    fs.rmSync(tmpPy, { recursive: true, force: true });
  }
});

test('R4-01 + R4-03: immutable reducer agent-turn timestamps, context-anchored Relay merge, and structural screen status checks', async () => {
  const tx = (arr) => arr.map((t) => `${t.text}@${t.at}`).join('|');
  const tA = { role: 'user', text: 'A', at: 't1', work: [] };
  const tB = { role: 'agent', text: 'B', at: 't2', work: [] };
  const tC = { role: 'user', text: 'C', at: 't3', work: [] };
  const toolT3 = { role: 'agent', text: '', at: 't3', work: [{ name: 'shell', summary: 'echo hi', status: 'done' }] };
  const replyT5 = { role: 'agent', text: 'Completed reply.', at: 't5', work: [{ name: 'shell', summary: 'echo hi', status: 'done' }] };

  // 1. R4-01 Python reducers keep initial non-empty agent-turn `at` when text/ask arrives later on the same turn
  const tmpPy = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-r4-01-py-'));
  try {
    const probesDir = path.resolve(import.meta.dirname, '../probes');
    const cdxEarly = path.join(tmpPy, 'cdx-early.jsonl');
    const cdxFull = path.join(tmpPy, 'cdx-full.jsonl');
    const cdxRows = [
      { type: 'session_meta', payload: { session_id: 'cdx-r4', cwd: tmpPy } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:01Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'A' }] } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:02Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'B' }] } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:03Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'C' }] } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:03Z', payload: { type: 'function_call', call_id: 'fc-1', name: 'shell', arguments: '{"command":"echo hi"}' } },
    ];
    fs.writeFileSync(cdxEarly, cdxRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const cdxFullRows = [
      ...cdxRows,
      { type: 'response_item', timestamp: '2027-01-01T00:00:04Z', payload: { type: 'function_call_output', call_id: 'fc-1', output: 'hi' } },
      { type: 'response_item', timestamp: '2027-01-01T00:00:05Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Completed reply.' }] } },
      { type: 'event_msg', payload: { type: 'task_complete' } },
    ];
    fs.writeFileSync(cdxFull, cdxFullRows.map((r) => JSON.stringify(r)).join('\n') + '\n');

    const agyBrain = path.join(tmpPy, 'agy-brain');
    const agyLogs = path.join(agyBrain, '.system_generated', 'logs');
    fs.mkdirSync(agyLogs, { recursive: true });
    fs.writeFileSync(path.join(agyLogs, 'transcript.jsonl'), [
      { step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: '2027-01-01T00:00:01Z', content: 'A' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2027-01-01T00:00:03Z', content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls' } }] },
      { step_index: 3, type: 'PLANNER_RESPONSE', created_at: '2027-01-01T00:00:05Z', content: 'AGY reply.', tool_calls: [] },
      { step_index: 4, type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: '2027-01-01T00:00:06Z', content: 'Pick one' },
      { step_index: 5, type: 'PLANNER_RESPONSE', created_at: '2027-01-01T00:00:07Z', content: '', tool_calls: [{ name: 'read_file', args: { Path: '/a.txt' } }] },
      { step_index: 6, type: 'PLANNER_RESPONSE', created_at: '2027-01-01T00:00:09Z', content: '', tool_calls: [{ name: 'ask_question', args: { questions: [{ question: 'Proceed?' }] } }] },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');

    const omoFile = path.join(tmpPy, 'omo-r4.jsonl');
    fs.writeFileSync(omoFile, [
      { type: 'session', id: 'omo-r4', cwd: tmpPy },
      { type: 'message', timestamp: '2027-01-01T00:00:01Z', message: { role: 'user', content: [{ type: 'text', text: 'A' }] } },
      { type: 'message', timestamp: '2027-01-01T00:00:03Z', message: { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'ls' } }] } },
      { type: 'message', timestamp: '2027-01-01T00:00:05Z', message: { role: 'assistant', content: [{ type: 'text', text: 'OmO reply.' }] } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');

    const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
from codex_transcript import reduce_codex_rollout
from agy_transcript import reduce_transcript_window
from omo_transcript import reduce_omo_session
cfg = json.loads(sys.argv[2])
print(json.dumps({
  "cdxEarly": reduce_codex_rollout(cfg["cdxEarly"], 1700000000.0)["turns"],
  "cdxFull": reduce_codex_rollout(cfg["cdxFull"], 1700000000.0)["turns"],
  "agy": reduce_transcript_window(cfg["agyBrain"], "Gemini Neon", 32)[0],
  "omo": reduce_omo_session(cfg["omoFile"])["turns"],
}))
`;
    const pyOut = JSON.parse(execFileSync('python3', ['-B', '-c', py, probesDir, JSON.stringify({ cdxEarly, cdxFull, agyBrain, omoFile })], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      encoding: 'utf8',
    }));
    assert.equal(pyOut.cdxEarly[3].at, '2027-01-01T00:00:03Z');
    assert.equal(pyOut.cdxFull[3].at, '2027-01-01T00:00:03Z');
    assert.equal(pyOut.cdxFull[3].text, 'Completed reply.');
    assert.equal(pyOut.agy[1].at, '2027-01-01T00:00:03Z');
    assert.equal(pyOut.agy[1].text, 'AGY reply.');
    assert.equal(pyOut.agy[3].at, '2027-01-01T00:00:07Z');
    assert.match(pyOut.agy[3].text, /Proceed\?/);
    assert.equal(pyOut.omo[1].at, '2027-01-01T00:00:03Z');
    assert.equal(pyOut.omo[1].text, 'OmO reply.');

    // Both directions with real reducer snapshots preserve full history and completed reply
    const fwdReducer = mergeTurnsMonotonic(pyOut.cdxEarly, pyOut.cdxFull.slice(-2));
    assert.equal(fwdReducer.length, 4);
    assert.equal(fwdReducer[0].text, 'A');
    assert.equal(fwdReducer[1].text, 'B');
    assert.equal(fwdReducer[3].text, 'Completed reply.');
    assert.equal(fwdReducer[3].at, '2027-01-01T00:00:03Z');

    const bwdReducer = mergeTurnsMonotonic(pyOut.cdxFull, pyOut.cdxEarly.slice(-2));
    assert.equal(bwdReducer.length, 4);
    assert.equal(bwdReducer[0].text, 'A');
    assert.equal(bwdReducer[1].text, 'B');
    assert.equal(bwdReducer[3].text, 'Completed reply.');
    assert.equal(bwdReducer[3].at, '2027-01-01T00:00:03Z');
  } finally {
    fs.rmSync(tmpPy, { recursive: true, force: true });
  }

  // 2. R4-01 unit checks for explicit cross-timestamp transitions and anchor guard
  assert.equal(tx(mergeTurnsMonotonic([tA, tB, tC, toolT3], [tC, replyT5])), 'A@t1|B@t2|C@t3|Completed reply.@t5');
  assert.equal(tx(mergeTurnsMonotonic([tA, tB, tC, replyT5], [tC, toolT3])), 'A@t1|B@t2|C@t3|Completed reply.@t5');
  // Unanchored cross-timestamp agent turn must NOT merge as streaming growth/regression
  assert.equal(tx(mergeTurnsMonotonic([tA, tB, tC, toolT3], [replyT5])), 'Completed reply.@t5');
  assert.equal(tx(mergeTurnsMonotonic([tA, tB, tC, replyT5], [toolT3])), '@t3');
  // Mismatched stable IDs must still be rejected even when anchored
  const sidA = { ...toolT3, id: 'step-1' };
  const sidB = { ...replyT5, id: 'step-2' };
  assert.equal(tx(mergeTurnsMonotonic([tA, tB, tC, sidA], [tC, sidB])), 'C@t3|Completed reply.@t5');

  // 3. R4-01 HTTP /api/chat checks in BOTH directions + failed maxTurns=0 fallback
  const tmpHttp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-r4-01-http-'));
  let liveTerm = {
    address: 'host-a/tr4',
    machine: 'host-a',
    name: 'codex',
    cwd: '/work/proj',
    provider: 'codex',
    status: 'done',
    statusMs: 100,
    fgPid: 44,
    createdMs: 1000,
    isAgent: true,
    parent: null,
  };
  let nextResp = null;
  const fakeBridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => foldTerminalsAndWorkspaces([liveTerm]),
    getDori: async () => null,
    collectNativeMeta: async () => ({ titles: {}, statuses: {} }),
    readScreen: async () => '• Worked for 5s\n› Ask Codex to do anything',
    probeNative: async () => nextResp,
  };
  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmpHttp, authToken: 'tok-r4' });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { authorization: 'Bearer tok-r4' };
  try {
    // Direction 1: [A, B, C, tool@t3] + [C, reply@t5] -> [A, B, C, reply@t5]
    nextResp = { provider: 'codex', convId: 'cdx-fwd', turns: [tA, tB, tC, toolT3], totalTurns: 4, hasMoreOlder: false };
    await (await fetch(`${base}/api/chat?address=host-a/tr4&maxTurns=all`, { headers: hdrs })).json();
    nextResp = { provider: 'codex', convId: 'cdx-fwd', turns: [tC, replyT5], totalTurns: 4, hasMoreOlder: true };
    const fwdHttp = await (await fetch(`${base}/api/chat?address=host-a/tr4&maxTurns=2`, { headers: hdrs })).json();
    assert.equal(tx(fwdHttp.turns), 'C@t3|Completed reply.@t5');
    nextResp = null;
    const fwdFb = await (await fetch(`${base}/api/chat?address=host-a/tr4&maxTurns=0`, { headers: hdrs })).json();
    assert.equal(fwdFb.staleFallback, true);
    assert.equal(tx(fwdFb.turns), 'A@t1|B@t2|C@t3|Completed reply.@t5');

    // Direction 2: [A, B, C, reply@t5] + [C, tool@t3] -> [A, B, C, reply@t5] + failed maxTurns=0 fallback
    liveTerm = { ...liveTerm, statusMs: 200 };
    nextResp = { provider: 'codex', convId: 'cdx-bwd', turns: [tA, tB, tC, replyT5], totalTurns: 4, hasMoreOlder: false };
    await (await fetch(`${base}/api/chat?address=host-a/tr4&maxTurns=all`, { headers: hdrs })).json();
    nextResp = { provider: 'codex', convId: 'cdx-bwd', turns: [tC, toolT3], totalTurns: 4, hasMoreOlder: true };
    const bwdHttp = await (await fetch(`${base}/api/chat?address=host-a/tr4&maxTurns=2`, { headers: hdrs })).json();
    assert.equal(tx(bwdHttp.turns), 'C@t3|Completed reply.@t5');
    nextResp = null;
    const bwdFb = await (await fetch(`${base}/api/chat?address=host-a/tr4&maxTurns=0`, { headers: hdrs })).json();
    assert.equal(bwdFb.staleFallback, true);
    assert.equal(tx(bwdFb.turns), 'A@t1|B@t2|C@t3|Completed reply.@t5');
  } finally {
    server.close();
    fs.rmSync(tmpHttp, { recursive: true, force: true });
  }

  // 4. R4-03 structural idle placeholder/footer recognition & user input exclusion
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '● READY │ codex\n› fix the Type a message placeholder',
      nativeState: { agentState: 'WORKING', turnSettled: false },
    }),
    'working',
  );
  assert.equal(inspectScreenStatus('› explain Worked for 5s', 'codex'), '');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'codex', rawScreen: '› explain Worked for 5s' }), 'working');
  assert.equal(inspectScreenStatus('❯\n? for shortcuts\n❯ run tests', 'agy'), '');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: '❯\n? for shortcuts\n❯ run tests' }), 'working');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'claude', rawScreen: '❯\n? for shortcuts\n❯ run tests' }), 'working');

  // Legitimate idle screens still resolve to ready/done
  assert.equal(inspectScreenStatus('• Worked for 5s\n› Ask Codex to do anything', 'codex'), 'ready');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'codex', rawScreen: '• Worked for 5s\n› Ask Codex to do anything' }), 'done');
  assert.equal(inspectScreenStatus('❯\n? for shortcuts', 'claude'), 'ready');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'claude', rawScreen: '❯\n? for shortcuts' }), 'done');
  assert.equal(inspectScreenStatus('❯ Type a message\n? for shortcuts', 'agy'), 'ready');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: '❯ Type a message\n? for shortcuts' }), 'done');
});

test('R5-02, R5-03, R5-04: rolling 32->33 work cap preservation, relaxed tie-breaker parity, and exact Codex idle placeholder', async () => {
  // 1. R5-02: Real Codex reducer 32 -> 33 tool-call rolling window + /api/chat retention
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-r502-'));
  try {
    const rolloutPath = path.join(tmpDir, 'rollout-r502.jsonl');
    const lines = [
      JSON.stringify({ timestamp: '2027-01-01T00:00:01Z', type: 'session_meta', payload: { id: 'cdx-cap', cwd: tmpDir } }),
      JSON.stringify({ timestamp: '2027-01-01T00:00:02Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'turn-1' }] } }),
      JSON.stringify({ timestamp: '2027-01-01T00:00:03Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'reply-1' }] } }),
      JSON.stringify({ timestamp: '2027-01-01T00:00:04Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'turn-2' }] } }),
    ];
    for (let i = 1; i <= 32; i += 1) {
      lines.push(JSON.stringify({
        timestamp: `2027-01-01T00:01:${String(i).padStart(2, '0')}Z`,
        type: 'response_item',
        payload: { type: 'function_call', name: 'exec_command', call_id: `c-${i}`, arguments: JSON.stringify({ cmd: `echo ${i}` }) },
      }));
      lines.push(JSON.stringify({
        timestamp: `2027-01-01T00:01:${String(i).padStart(2, '0')}Z`,
        type: 'response_item',
        payload: { type: 'function_call_output', call_id: `c-${i}`, output: 'ok' },
      }));
    }
    fs.writeFileSync(rolloutPath, `${lines.join('\n')}\n`, 'utf8');
    const pyScript = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(path.dirname(PROBE))})`,
      'import codex_transcript as ct',
      'fp = sys.argv[1]; mt = int(sys.argv[2])',
      'res = ct.reduce_codex_rollout(fp, 1798761700.0, {}, max_turns=mt)',
      'print(json.dumps({"turns": res["turns"], "totalTurns": res["total_turns"], "hasMoreOlder": res["has_more_older"]}))',
    ].join('\n');
    const before33 = JSON.parse(execFileSync('python3', ['-B', '-c', pyScript, rolloutPath, '0'], { encoding: 'utf8' }));
    assert.equal(before33.turns.length, 4);
    assert.equal(before33.turns[3].work.length, 32);

    fs.appendFileSync(rolloutPath, `${[
      JSON.stringify({
        timestamp: '2027-01-01T00:02:01Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c-33', input: '*** Begin Patch\n*** End Patch' },
      }),
      JSON.stringify({
        timestamp: '2027-01-01T00:02:02Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call_output', call_id: 'c-33', output: 'ok' },
      }),
    ].join('\n')}\n`, 'utf8');
    const after33Win2 = JSON.parse(execFileSync('python3', ['-B', '-c', pyScript, rolloutPath, '2'], { encoding: 'utf8' }));
    assert.equal(after33Win2.turns.length, 2);
    assert.equal(after33Win2.turns[1].work.length, 32);

    let nextResp = { provider: 'codex', convId: 'cdx-cap', turns: before33.turns, totalTurns: 4, hasMoreOlder: false };
    const liveTerm = {
      address: 'host-a/tr5',
      machine: 'host-a',
      name: 'codex',
      cwd: tmpDir,
      provider: 'codex',
      status: 'working',
      statusMs: 100,
      fgPid: 501,
      createdMs: 1798761600000,
      isAgent: true,
      parent: null,
    };
    const fakeBridge = {
      listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
      listTerminals: async () => foldTerminalsAndWorkspaces([liveTerm]),
      getDori: async () => null,
      collectNativeMeta: async () => ({ titles: {}, statuses: {} }),
      readScreen: async () => 'Running build steps...\n• Working (12s • esc to interrupt)',
      probeNative: async () => nextResp,
    };
    const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmpDir, authToken: 'tok-r5' });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const hdrs = { authorization: 'Bearer tok-r5' };
      const r1 = await (await fetch(`${base}/api/chat?address=host-a/tr5&maxTurns=all`, { headers: hdrs })).json();
      assert.equal(r1.turns.length, 4);

      nextResp = { provider: 'codex', convId: 'cdx-cap', turns: after33Win2.turns, totalTurns: 4, hasMoreOlder: true };
      const r2 = await (await fetch(`${base}/api/chat?address=host-a/tr5&maxTurns=2`, { headers: hdrs })).json();
      assert.equal(r2.turns.length, 2);

      nextResp = null;
      const r3 = await (await fetch(`${base}/api/chat?address=host-a/tr5&maxTurns=0`, { headers: hdrs })).json();
      assert.equal(r3.staleFallback, true);
      assert.equal(r3.turns.length, 4);
      assert.equal(r3.turns[0].text, 'turn-1');
      assert.notEqual(r3.turns[3].workSummary, r1.turns[3].workSummary);
      assert.match(r3.turns[3].workSummary, /edit/i);
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. R5-03: Relay alignment ranking prefers fewer relaxedStreamCount before rightmost offset
  const prevDup = [
    { role: 'user', text: 'same', at: '' },
    { role: 'agent', text: 'Partial', at: 't2', work: [] },
    { role: 'user', text: 'same', at: '' },
    { role: 'agent', text: 'Partial', at: 't4', work: [] },
  ];
  const nextDup = [
    { role: 'user', text: 'same', at: '' },
    { role: 'agent', text: 'Partial complete', at: 't2', work: [] },
  ];
  const mergedDup = mergeTurnsMonotonic(prevDup, nextDup);
  assert.deepEqual(
    mergedDup.filter((t) => t.role === 'agent').map((t) => `${t.text}@${t.at}`),
    ['Partial complete@t2', 'Partial@t4'],
  );

  // 3. R5-04: Codex idle placeholder must match exact line, rejecting extra user-entered text
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '● READY │ codex\n› Ask Codex to do anything except commit changes',
      nativeState: { agentState: 'WORKING', turnSettled: false },
    }),
    'working',
  );
  assert.equal(inspectScreenStatus('› Ask Codex to do anything except commit changes', 'codex'), '');
});

test('reconcileSessionStatus keeps session working while subagents, hcLanes, swarm workers, or live footer agents run', () => {
  const readyScreen = '● READY │ agy\n❯ Type a message\n? for shortcuts';
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'done', provider: 'agy', rawScreen: readyScreen, nativeState: { turnSettled: true, liveSubagents: [{ name: 'worker-1', status: 'working' }] } }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'done', provider: 'agy', rawScreen: readyScreen, nativeState: { turnSettled: true, hcLanes: [{ address: 't9', status: 'running' }] } }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'idle', provider: 'agy', rawScreen: readyScreen, nativeState: { turnSettled: true, swarm: { counts: { working: 2, live: 3 } } } }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'done', provider: 'agy', rawScreen: '● Agent(explore: repo-scan) scanning\n● READY │ agy\n❯ Type a message' }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'done', provider: 'agy', rawScreen: '1 subagent running\n❯ Type a message' }),
    'working',
  );
  // Blocked still wins over working subagent
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: readyScreen, nativeState: { agentState: 'BLOCKED', liveSubagents: [{ status: 'working' }] } }),
    'blocked',
  );
  // Done/idle subagents allow session to settle to done
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: readyScreen, nativeState: { turnSettled: true, recentSubagents: [{ status: 'done' }], hcLanes: [{ status: 'idle' }] } }),
    'done',
  );
});
