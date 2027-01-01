import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHcBridge, foldTerminalsAndWorkspaces } from '../server/hc-bridge.mjs';
import { startServer } from '../server/index.mjs';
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
