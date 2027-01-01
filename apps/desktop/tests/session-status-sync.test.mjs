import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { nativeSnapshotSig } from '../mods/chat-layout/lib/perf-memo.js';
import {
  RESOLVED_STATUS_KEY,
  RESOLVED_STATUS_REV_KEY,
  applyResolvedStatusToItem,
  applyResolvedStatusToSnap,
  inspectScreenStatus,
  reconcileSessionStatus,
  recordResolvedStatus,
  screenOutpacesNativeTurns,
  shouldRetryOutpacedNative,
  syncReconciledStatus,
} from '../mods/chat-layout/lib/session-status.js';

const PROBE = path.resolve(import.meta.dirname, '../mods/chat-layout/providers/agy_probe.py');
const DESKTOP_PROBES = path.resolve(import.meta.dirname, '../mods/chat-layout/providers');
const RELAY_PROBES = path.resolve(import.meta.dirname, '../../../services/relay/probes');

test('inspectScreenStatus classifies bottom chrome accurately and ignores historical scrollback', () => {
  assert.equal(inspectScreenStatus('\x1b[32m● READY\x1b[0m │ agy · G5h 98% · ctx 21%', 'agy'), 'ready');
  assert.equal(inspectScreenStatus('○ IDLE │ agy', 'agy'), 'ready');
  assert.equal(inspectScreenStatus('⠋ WORKING │ agy · ctx 35%', 'agy'), 'working');
  assert.equal(inspectScreenStatus('⠙ TOOL │ running tests', 'agy'), 'working');
  assert.equal(inspectScreenStatus('Running command...\nesc to cancel', 'agy'), 'working');
  assert.equal(inspectScreenStatus('• Working (12s • esc to interrupt)', 'codex'), 'working');
  assert.equal(inspectScreenStatus('• Working on refactor', 'codex'), 'working');
  assert.equal(inspectScreenStatus('• Working directory is clean\n● READY │ agy', 'agy'), 'ready');
  assert.equal(inspectScreenStatus('● BLOCKED │ waiting for user', 'agy'), 'blocked');
  assert.equal(inspectScreenStatus('⚑ 2 needs you │ agy', 'agy'), 'blocked');
  assert.equal(inspectScreenStatus('Question 1/2: Deploy now?\n1. Yes\n2. No\n↑/↓ Navigate · enter Select · esc to cancel', 'agy'), 'blocked');
  // Clipped/scrolled Question header without nav chrome MUST still return blocked and beat ● WORKING
  assert.equal(inspectScreenStatus('Question 1/2: Deploy to production?\n1. Yes\n● WORKING │ agy', 'agy'), 'blocked');

  // Historical scrollback (>16 lines above bottom) must NEVER poison current READY state
  const oldLines = ['● WORKING │ old turn', '● BLOCKED │ old prompt', ...Array.from({ length: 18 }, (_, i) => `Output line ${i + 1} completed successfully`)];
  assert.equal(inspectScreenStatus([...oldLines, '❯ ', '● READY │ agy · ctx 14%'].join('\n'), 'agy'), 'ready');
  assert.equal(inspectScreenStatus('Approve/reject plan.md\nesc to cancel', 'agy'), '');
});

test('reconcileSessionStatus resolves stale working/blocked states using screen, DB idle+settled, and agentState', () => {
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: '❯ \n● READY │ agy' }), 'done');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: '', nativeState: { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true } }), 'done');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: '', nativeState: { dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: false } }), 'working');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: '', nativeState: { agentState: 'READY', dbStatus: '' } }), 'done');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: '', nativeState: { agentState: 'READY', dbStatus: 'CASCADE_RUN_STATUS_RUNNING' } }), 'working');
  // Active DB RUNNING must take precedence over ● READY on rawScreen for AGY regardless of rawStatus
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: '❯ \n● READY │ agy', nativeState: { dbStatus: 'CASCADE_RUN_STATUS_RUNNING' } }), 'working');
  assert.equal(reconcileSessionStatus({ rawStatus: 'blocked', provider: 'agy', rawScreen: '❯ \n● READY │ agy', pendingPrompt: null, nativeState: { dbStatus: 'CASCADE_RUN_STATUS_RUNNING' } }), 'working');
  assert.equal(reconcileSessionStatus({ rawStatus: 'blocked', provider: 'agy', rawScreen: '● READY │ agy', pendingPrompt: null }), 'done');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: '● READY │ agy', pendingPrompt: { kind: 'questions' } }), 'blocked');
  assert.equal(reconcileSessionStatus({ rawStatus: 'done', provider: 'codex', rawScreen: '• Working (4s • esc to interrupt)' }), 'working');
  assert.equal(reconcileSessionStatus({ rawStatus: '', provider: 'agy', rawScreen: '● READY │ agy' }), 'done');
  assert.equal(reconcileSessionStatus({ rawStatus: '', provider: 'agy', rawScreen: '' }), 'idle');
});

test('screenOutpacesNativeTurns detects lagging/mismatched chat and throttles retries cleanly', () => {
  const inSyncScreen = [
    '• **배포 검증 완료** [report.md](file:///tmp/report.md) `verify-local.sh` 통과했습니다.',
    '──────────────────────────',
    '❯ ',
    '? for shortcuts · accept-edits',
    '● READY │ ctx 22%',
  ].join('\n');
  const turns = [
    { role: 'user', text: 'Verify release' },
    { role: 'agent', text: '- **배포 검증 완료** [report.md](file:///tmp/report.md) `verify-local.sh` 통과했습니다.' },
  ];
  assert.equal(screenOutpacesNativeTurns(inSyncScreen, turns), false);

  const outpacedScreen = [
    'All 42 regression tests passed and release artifacts are verified cleanly.',
    'Ready to merge pull request #128 into main branch.',
    '──────────────────────────',
    '❯ ',
    '● READY │ ctx 29%',
  ].join('\n');
  assert.equal(screenOutpacesNativeTurns(outpacedScreen, turns), true);

  const chromeOnlyScreen = [
    '• Agent(explore: scanning files)',
    '● Agent(deep-low: auditing tests)',
    '• Swarm(team: 3 workers running)',
    '• Used ExitPlanMode',
    'ExitPlanMode (Plan mode is off.)',
    '• Called 3 MCP tools in parallel',
    '• Thought for 3s',
    '• Ran (npm test --silent)',
    '• Used read_file on routes.mjs',
    '• Spawned 2 subagents for check',
    '❯ ',
    '● WORKING │ ctx 20%',
  ].join('\n');
  assert.equal(screenOutpacesNativeTurns(chromeOnlyScreen, turns), false);

  // Older matching line must NEVER suppress detection of a newer missing final reply
  const newerMissingScreen = [
    '• **배포 검증 완료** [report.md](file:///tmp/report.md) `verify-local.sh` 통과했습니다.',
    '• Agent(deep-low: finalizing release)',
    'Final summary posted: all six findings resolved and verified on disk.',
    '• Called 2 MCP tools',
    '──────────────────────────',
    '❯ ',
    '● READY │ ctx 31%',
  ].join('\n');
  assert.equal(screenOutpacesNativeTurns(newerMissingScreen, turns), true);

  // Bounded retries: max 2 attempts per unchanged (rawScreenSig, nativeSig) key, reset on change
  const view = {};
  assert.equal(shouldRetryOutpacedNative(view, 't1', outpacedScreen, { turns }, 10000), true);
  assert.equal(shouldRetryOutpacedNative(view, 't1', outpacedScreen, { turns }, 11500), false);
  assert.equal(shouldRetryOutpacedNative(view, 't1', outpacedScreen, { turns }, 13500), true);
  assert.equal(shouldRetryOutpacedNative(view, 't1', outpacedScreen, { turns }, 17000), false);
  assert.equal(shouldRetryOutpacedNative(view, 't1', outpacedScreen, { turns }, 25000), false);
  // Signature change on rawScreen resets retry count
  assert.equal(shouldRetryOutpacedNative(view, 't1', `${outpacedScreen}\nExtra update line`, { turns }, 26000), true);
  // Signature change on nativeTurns resets retry count
  const updatedTurns = [...turns, { role: 'agent', text: 'Intermediate progress update only.' }];
  assert.equal(shouldRetryOutpacedNative(view, 't1', `${outpacedScreen}\nExtra update line`, { turns: updatedTurns }, 30000), true);
});

test('recordResolvedStatus, freshness guards, applyResolvedStatusToSnap, and syncReconciledStatus stay flicker-free', () => {
  const store = new Map();
  const shared = (k) => store.get(k);
  const setShared = (k, v) => store.set(k, v);

  assert.equal(recordResolvedStatus('t1', { status: 'done', rawStatus: 'working', seq: 10 }, { shared, setShared }), true);
  assert.equal(shared(RESOLVED_STATUS_REV_KEY), 1);
  // Idempotent duplicate write does not bump rev
  assert.equal(recordResolvedStatus('t1', { status: 'done', rawStatus: 'working', seq: 10 }, { shared, setShared }), false);
  assert.equal(shared(RESOLVED_STATUS_REV_KEY), 1);

  const map = shared(RESOLVED_STATUS_KEY);
  const overridden = applyResolvedStatusToItem({ address: 't1', status: 'working', seq: 10 }, map);
  assert.equal(overridden.status, 'done');
  assert.equal(overridden._rawStatus, 'working');
  // Freshness guard: new seq or new rawStatus immediately invalidates old override
  assert.equal(applyResolvedStatusToItem({ address: 't1', status: 'working', seq: 11 }, map).status, 'working');
  assert.equal(applyResolvedStatusToItem({ address: 't1', status: 'blocked', seq: 10 }, map).status, 'blocked');

  // Calling syncReconciledStatus on already-overridden target must NOT oscillate or bump rev
  assert.equal(syncReconciledStatus(overridden, { provider: 'agy', rawScreen: '● READY │ agy', shared, setShared }), false);
  assert.equal(shared(RESOLVED_STATUS_REV_KEY), 1);
  // If screen turns back to WORKING before hc bumps seq, override reverts immediately
  assert.equal(syncReconciledStatus(overridden, { provider: 'agy', rawScreen: '● WORKING │ agy', shared, setShared }), true);
  assert.equal(shared(RESOLVED_STATUS_REV_KEY), 2);
  assert.equal(applyResolvedStatusToItem({ address: 't1', status: 'working', seq: 10 }, shared(RESOLVED_STATUS_KEY)).status, 'working');

  // Snapshot propagation across allAgents, liveTerminals (object + string), and allPanes
  recordResolvedStatus('t1', { status: 'done', rawStatus: 'working', seq: 10 }, { shared, setShared });
  recordResolvedStatus('t9', { status: 'done', rawStatus: 'working', seq: 9001 }, { shared, setShared });
  const snap = {
    allAgents: [
      { address: 't1', status: 'working', seq: 10 },
      { address: 't2', status: 'working', seq: 20 },
    ],
    liveTerminals: [
      { address: 't1', status: { state: 'working', title: 'Task' }, status_ms: 170000 },
      { address: 't9', status: 'working', status_ms: 9001 },
    ],
    allPanes: [
      { pane: 'p1', terminal: 't1', status: 'working' },
      { pane: 'p2', terminal: 't2', status: 'working' },
    ],
  };
  const applied = applyResolvedStatusToSnap(snap, shared(RESOLVED_STATUS_KEY));
  assert.equal(applied.allAgents[0].status, 'done');
  assert.equal(applied.liveTerminals[0].status.state, 'done');
  assert.equal(applied.liveTerminals[1].status, 'done');
  assert.equal(applied.allPanes[0].status, 'done');
  assert.equal(applied.allAgents[1].status, 'working');
  assert.equal(applied.allPanes[1].status, 'working');

  // Once t1 advances to seq 11 in allAgents, neither allAgents nor allPanes nor liveTerminals should keep stale override
  const nextTurnSnap = { ...snap, allAgents: [{ address: 't1', status: 'working', seq: 11 }, snap.allAgents[1]] };
  const afterNewTurn = applyResolvedStatusToSnap(nextTurnSnap, shared(RESOLVED_STATUS_KEY));
  assert.equal(afterNewTurn.allAgents[0].status, 'working');
  assert.equal(afterNewTurn.liveTerminals[0].status.state, 'working');
  assert.equal(afterNewTurn.allPanes[0].status, 'working');

  // Freshness guard in syncReconciledStatus: stale nativeState from seq 10 must NOT mark seq 11 working as done or blocked
  const freshStore = new Map();
  const fShared = (k) => freshStore.get(k);
  const fSetShared = (k, v) => freshStore.set(k, v);
  const staleNative = {
    provider: 'agy',
    dbStatus: 'CASCADE_RUN_STATUS_IDLE',
    turnSettled: true,
    pendingPrompt: { kind: 'questions' },
    _statusSeq: 10,
    _rawStatus: 'working',
  };
  assert.equal(syncReconciledStatus({ address: 't1', status: 'working', seq: 11 }, { provider: 'agy', rawScreen: '', nativeState: staleNative, shared: fShared, setShared: fSetShared }), false);
  assert.equal(fShared(RESOLVED_STATUS_KEY), undefined);
  // Matching generation (_statusSeq: 11, _rawStatus: 'working') IS accepted
  const currentNative = { provider: 'agy', dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true, _statusSeq: 11, _rawStatus: 'working' };
  assert.equal(syncReconciledStatus({ address: 't1', status: 'working', seq: 11 }, { provider: 'agy', rawScreen: '', nativeState: currentNative, shared: fShared, setShared: fSetShared }), true);
  assert.equal(fShared(RESOLVED_STATUS_KEY).t1.status, 'done');

  // Bounded cap at 64 entries
  for (let i = 0; i < 75; i += 1) {
    recordResolvedStatus(`cap-${i}`, { status: 'done', rawStatus: 'working', seq: i }, { shared, setShared });
  }
  assert.equal(Object.keys(shared(RESOLVED_STATUS_KEY)).length, 64);

  // perf-memo nativeSnapshotSig invalidates on dbStatus / turnSettled transitions
  const baseSig = nativeSnapshotSig({ provider: 'agy', convId: 'c1', dbStatus: 'CASCADE_RUN_STATUS_RUNNING', turnSettled: false });
  assert.notEqual(nativeSnapshotSig({ provider: 'agy', convId: 'c1', dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: false }), baseSig);
  assert.notEqual(nativeSnapshotSig({ provider: 'agy', convId: 'c1', dbStatus: 'CASCADE_RUN_STATUS_IDLE', turnSettled: true }), baseSig);
});

test('agy_probe prioritizes live screen over stale title/pin/pid/statusline and reports dbStatus + turnSettled', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-status-sync-'));
  try {
    const home = path.join(tmp, 'home');
    const repo = path.join(tmp, 'repo');
    const surface = path.join(tmp, 'surface');
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(surface, { recursive: true });
    fs.mkdirSync(agyDir, { recursive: true });

    const convStale = '11111111-aaaa-4aaa-8aaa-111111111111';
    const convLive = '22222222-bbbb-4bbb-8bbb-222222222222';
    const convTool = '33333333-cccc-4ccc-8ccc-333333333333';
    const nowIso = new Date().toISOString();

    const writeLines = (cid, recs, fullRecs = []) => {
      const logs = path.join(agyDir, 'brain', cid, '.system_generated', 'logs');
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
      if (fullRecs.length) {
        fs.writeFileSync(path.join(logs, 'transcript_full.jsonl'), fullRecs.map((r) => JSON.stringify(r)).join('\n') + '\n');
      }
    };

    writeLines(convStale, [
      { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: nowIso, content: 'Old session task' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: nowIso, content: 'Old session completed earlier.' },
    ]);
    writeLines(
      convLive,
      [
        { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: nowIso, content: 'Run full desktop verification' },
        { step_index: 2, type: 'PLANNER_RESPONSE', created_at: nowIso, content: 'truncated...', truncated_fields: ['content'] },
        { step_index: 3, type: 'SYSTEM_MESSAGE', created_at: nowIso, content: '<SYSTEM_MESSAGE>Post hook note</SYSTEM_MESSAGE>' },
      ],
      [{ step_index: 2, content: 'Live terminal verification completed with zero regressions across all suites.' }],
    );
    writeLines(convTool, [
      { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: nowIso, content: 'Check files' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: nowIso, content: 'Settled answer before rewind' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: nowIso, content: 'Running tool...', tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] },
    ]);

    execFileSync('python3', ['-B', '-c', `
import json, sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.execute("""CREATE TABLE conversation_summaries (
  conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, status TEXT,
  last_modified_time TEXT, app_data_dir TEXT, killed INTEGER DEFAULT 0, non_top_level INTEGER DEFAULT 0, parent_conversation_id TEXT DEFAULT ''
)""")
for r in json.loads(sys.argv[2]):
  con.execute("INSERT INTO conversation_summaries VALUES (?,?,?,?,?,'antigravity-cli',0,0,'')", (r['id'], r['title'], r['uris'], r['status'], r['mod']))
con.commit(); con.close()
`, path.join(agyDir, 'conversation_summaries.db'), JSON.stringify([
      { id: convStale, title: 'Stale Old Session Title', uris: JSON.stringify([`file://${repo}`]), status: 'CASCADE_RUN_STATUS_RUNNING', mod: nowIso },
      { id: convLive, title: 'Brand New Verification Run', uris: JSON.stringify([`file://${repo}`]), status: 'CASCADE_RUN_STATUS_IDLE', mod: nowIso },
      { id: convTool, title: 'Rewound Tool Session', uris: JSON.stringify([`file://${repo}`]), status: 'CASCADE_RUN_STATUS_IDLE', mod: nowIso },
    ])]);

    // Wire stale PID + statusline pointing to convStale in same repo
    const sdirStale = path.join(surface, crypto.createHash('sha256').update(convStale).digest('hex').slice(0, 24));
    fs.mkdirSync(sdirStale, { recursive: true });
    fs.writeFileSync(path.join(sdirStale, 'resume_state.json'), JSON.stringify({ lastParentPid: 5555 }));
    fs.writeFileSync(path.join(sdirStale, 'active_keyword.json'), JSON.stringify({ convId: convStale, cwd: repo, ts: Date.now() / 1000 }));
    fs.writeFileSync(path.join(agyDir, 'statusline-last.json'), JSON.stringify({ conversation_id: convStale, cwd: repo, ts: Date.now() / 1000, agent_state: 'WORKING' }));

    const env = { ...process.env, HOME: home, USERPROFILE: home, OMO_SURFACE_BASE: surface, PYTHONDONTWRITEBYTECODE: '1' };
    const liveNeedle = 'Run full desktop verification';

    // Even with stale pin + stale PID + stale statusline + stale title_hint all pointing to convStale,
    // live screen text matching convLive MUST win as db_screen and report IDLE + turnSettled=true -> agentState=READY!
    const outLive = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repo, 't1', '5555', '0', 'repo', liveNeedle, `pin:${convStale}`, 'Antigravity CLI · Stale Old Session Title',
    ], { env, encoding: 'utf8' }));
    assert.equal(outLive.convId, convLive);
    assert.equal(outLive.convSource, 'db_screen');
    assert.equal(outLive.dbStatus, 'CASCADE_RUN_STATUS_IDLE');
    assert.equal(outLive.turnSettled, true);
    assert.equal(outLive.agentState, 'READY');

    // Rewound step_index with pending tool_calls must NOT be marked turnSettled=true
    const outTool = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repo, 't2', '0', '0', 'repo', '', '', 'Antigravity CLI · Rewound Tool Session',
    ], { env, encoding: 'utf8' }));
    assert.equal(outTool.convId, convTool);
    assert.equal(outTool.dbStatus, 'CASCADE_RUN_STATUS_IDLE');
    assert.equal(outTool.turnSettled, false);
    assert.equal(outTool.agentState, '');

    // Soft-pin isolation: reject pin:<cid> owned by another live PID OR belonging to a foreign DB workspace
    const repoOther = path.join(tmp, 'repo-other');
    fs.mkdirSync(repoOther, { recursive: true });
    const convForeignWs = '44444444-dddd-4ddd-8ddd-444444444444';
    const convOtherPid = '55555555-eeee-4eee-8eee-555555555555';
    writeLines(convForeignWs, [
      { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: nowIso, content: 'Foreign repo work' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: nowIso, content: 'Foreign repo response' },
    ]);
    writeLines(convOtherPid, [
      { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: nowIso, content: 'Owned by live sibling PID' },
      { step_index: 2, type: 'PLANNER_RESPONSE', created_at: nowIso, content: 'Live sibling PID response' },
    ]);
    execFileSync('python3', ['-B', '-c', `
import json, sqlite3, sys
con = sqlite3.connect(sys.argv[1])
for r in json.loads(sys.argv[2]):
  con.execute("INSERT INTO conversation_summaries VALUES (?,?,?,?,?,'antigravity-cli',0,0,'')", (r['id'], r['title'], r['uris'], r['status'], r['mod']))
con.commit(); con.close()
`, path.join(agyDir, 'conversation_summaries.db'), JSON.stringify([
      { id: convForeignWs, title: 'Foreign Workspace Conv', uris: JSON.stringify([`file://${repoOther}`]), status: 'CASCADE_RUN_STATUS_IDLE', mod: nowIso },
      { id: convOtherPid, title: 'Live Other PID Conv', uris: JSON.stringify([`file://${repo}`]), status: 'CASCADE_RUN_STATUS_RUNNING', mod: nowIso },
    ])]);
    const sdirOtherPid = path.join(surface, crypto.createHash('sha256').update(convOtherPid).digest('hex').slice(0, 24));
    fs.mkdirSync(sdirOtherPid, { recursive: true });
    fs.writeFileSync(path.join(sdirOtherPid, 'resume_state.json'), JSON.stringify({ lastParentPid: process.pid }));
    fs.writeFileSync(path.join(sdirOtherPid, 'active_keyword.json'), JSON.stringify({ convId: convOtherPid, cwd: repo, ts: Date.now() / 1000 }));

    // 1) Soft-pin to foreign workspace MUST be rejected when cwd is scoped to repo
    const outRejectWs = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repo, 't3', '0', '0', 'repo', '', `pin:${convForeignWs}`, '',
    ], { env, encoding: 'utf8' }));
    assert.notEqual(outRejectWs.convId, convForeignWs);
    assert.notEqual(outRejectWs.convSource, 'pin');

    // 2) Soft-pin owned by another live PID (process.pid) MUST be rejected for fg_pid != process.pid
    const otherFgPid = String(process.pid + 12345);
    const outRejectPid = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repo, 't4', otherFgPid, '0', 'repo', '', `pin:${convOtherPid}`, '',
    ], { env, encoding: 'utf8' }));
    assert.notEqual(outRejectPid.convId, convOtherPid);
    assert.notEqual(outRejectPid.convSource, 'pin');

    // Byte-for-byte parity between desktop providers and relay probes
    for (const f of ['agy_discover.py', 'agy_transcript.py', 'agy_probe.py']) {
      assert.equal(
        fs.readFileSync(path.join(DESKTOP_PROBES, f), 'utf8'),
        fs.readFileSync(path.join(RELAY_PROBES, f), 'utf8'),
        `Desktop & Relay probe parity mismatch for ${f}`,
      );
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('desktop reconcileSessionStatus keeps session working while subagents, hcLanes, swarm workers, or live footer agents run', () => {
  const readyScreen = '● READY │ agy\n❯ Type a message\n? for shortcuts';
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'done', provider: 'agy', rawScreen: readyScreen, nativeState: { turnSettled: true, liveSubagents: [{ name: 'w1', status: 'working' }] } }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'done', provider: 'agy', rawScreen: readyScreen, nativeState: { turnSettled: true, hcLanes: [{ address: 't9', status: 'running' }] } }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'done', provider: 'agy', rawScreen: '● Agent(explore: scan) working\n● READY │ agy\n❯ Type a message' }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'done', provider: 'agy', rawScreen: readyScreen, nativeState: { agentState: 'BLOCKED', liveSubagents: [{ status: 'working' }] } }),
    'blocked',
  );
});
