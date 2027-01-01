import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import {
  DEFAULT_VISIBLE_TURNS,
  TURN_WINDOW_STEP,
  resolveProgressiveTurnLimit,
  sliceVisibleTurns,
} from '../mods/chat-layout/lib/feed-window.js';
import { refreshRoomSessions } from '../mods/chat-layout/lib/room-actions.js';
import {
  RESOLVED_STATUS_KEY,
  hasExplicitReadyBadge,
  inspectScreenStatus,
  reconcileSessionStatus,
  syncReconciledStatus,
} from '../mods/chat-layout/lib/session-status.js';
import {
  ALL_VISIBLE_TURNS,
  NATIVE_HISTORY_STEP,
  applyNativeUpdate,
  evictIncompatibleNative,
  formatHistoryMoreLabel,
  formatProbeMaxTurns,
  mergeCompatibleNative,
  mergeNativeTurnsMonotonic,
  mergeTurnLists,
  reconcileNativeUpdate,
  resolveNextHistoryRequest,
  stampTargetIdentity,
  targetFgPid,
  turnAnchorKey,
} from '../mods/chat-layout/lib/turn-history.js';

const mkTurn = (label, role = 'agent', extra = {}) => ({
  role,
  at: extra.at ?? '',
  text: extra.text ?? `turn-${label}`,
  ...extra,
});

const texts = (state) => state.turns.map((t) => t.text);

test('F8: inspectScreenStatus & reconcileSessionStatus guard historical Codex Worked for, active WORKING, and OmO BLOCKED', () => {
  // Codex finished screens
  assert.equal(inspectScreenStatus('Implemented fix.\n─ Worked for 18s ─\n› Ask Codex to do anything', 'codex'), 'ready');
  assert.equal(inspectScreenStatus('Done.\nWorked for 2m 10s', 'codex'), 'ready');
  assert.equal(inspectScreenStatus('─ Worked for 18s ─\n• Fixed the bug.\n› Ask Codex to do anything\ngpt-5.4 · 95% left', 'codex'), 'ready');
  assert.equal(inspectScreenStatus('Output line\n› Ask Codex to do anything', 'codex'), 'ready');
  assert.equal(inspectScreenStatus('─ Worked for 12s ─\n────────────\n› ', 'codex'), 'ready');

  // Historical Codex Worked for followed by new prompt or activity line MUST NOT be ready
  assert.equal(inspectScreenStatus('─ Worked for 12s ─\n› fix bug', 'codex'), '');
  assert.equal(inspectScreenStatus('─ Worked for 12s ─\n› fix bug\n• Running tests', 'codex'), '');
  assert.equal(inspectScreenStatus('─ Worked for 12s ─\nRan npm test', 'codex'), '');
  assert.equal(inspectScreenStatus('─ Worked for 12s ─\nExplored 4 files', 'codex'), '');
  assert.equal(inspectScreenStatus('─ Worked for 5s ─\n• Working (12s • esc to interrupt)', 'codex'), 'working');
  assert.equal(inspectScreenStatus('• Working (3s)\n› Ask Codex to do anything', 'codex'), 'working');
  assert.equal(inspectScreenStatus('● BLOCKED │ approval required\n› Ask Codex to do anything', 'codex'), 'blocked');

  // AGY / Claude / OmO finished screens (prompt + shortcuts or Type a message)
  assert.equal(inspectScreenStatus('All tests pass.\n❯ \n? for shortcuts · accept-edits', 'claude'), 'ready');
  assert.equal(inspectScreenStatus('Task complete.\n> \n? for shortcuts', 'agy'), 'ready');
  assert.equal(inspectScreenStatus('Summary ready.\n❯ Type a message', 'omo'), 'ready');
  assert.equal(inspectScreenStatus('Done.\n│ Type a message │', 'claude'), 'ready');

  // Active or blocked AGY/Claude/OmO chrome beats prompt/shortcuts
  assert.equal(inspectScreenStatus('❯ \n? for shortcuts\n⠋ WORKING │ running build', 'agy'), 'working');
  assert.equal(inspectScreenStatus('❯ Type a message\n⠙ TOOL │ read_file', 'agy'), 'working');
  assert.equal(inspectScreenStatus('❯ \n? for shortcuts\n⠹ THINKING', 'claude'), 'working');
  assert.equal(inspectScreenStatus('❯ \n? for shortcuts\nesc to cancel', 'claude'), 'working');
  assert.equal(inspectScreenStatus('❯ Type a message\nesc to interrupt', 'omo'), 'working');
  assert.equal(inspectScreenStatus('❯ \n? for shortcuts\n● BLOCKED │ waiting', 'agy'), 'blocked');

  // F8 reconcileSessionStatus: Codex historical Worked for + new prompt + active WORKING stays working
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '─ Worked for 12s ─\n› fix bug',
      nativeState: { agentState: 'WORKING', turnSettled: false },
    }),
    'working',
  );
  // Active WORKING + turnSettled=false must NOT settle on weak Codex footer chrome, ONLY explicit READY_BADGE_RE
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '─ Worked for 12s ─\n› Ask Codex to do anything',
      nativeState: { agentState: 'WORKING', turnSettled: false },
    }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '● READY │ codex',
      nativeState: { agentState: 'WORKING', turnSettled: false },
    }),
    'done',
  );

  // F8 reconcileSessionStatus: OmO agentState=BLOCKED always resolves to blocked
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'omo',
      rawScreen: '',
      nativeState: { agentState: 'BLOCKED', turnSettled: false },
    }),
    'blocked',
  );
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'done',
      provider: 'omo',
      rawScreen: '❯ Type a message',
      nativeState: { agentState: 'BLOCKED' },
    }),
    'blocked',
  );

  // Standard settled transitions
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'codex', rawScreen: '─ Worked for 14s ─\n› Ask Codex to do anything' }), 'done');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'claude', rawScreen: '❯ \n? for shortcuts' }), 'done');
  assert.equal(reconcileSessionStatus({ rawStatus: 'working', provider: 'omo', rawScreen: '> Type a message' }), 'done');
  for (const st of ['READY', 'IDLE', 'DONE', 'COMPLETED']) {
    assert.equal(
      reconcileSessionStatus({ rawStatus: 'working', provider: 'codex', rawScreen: '', nativeState: { agentState: st } }),
      'done',
    );
    assert.equal(
      reconcileSessionStatus({ rawStatus: 'working', provider: 'codex', rawScreen: '', nativeState: { agentState: st, turnSettled: false } }),
      'working',
    );
  }
  assert.equal(
    reconcileSessionStatus({ rawStatus: 'working', provider: 'agy', rawScreen: '', nativeState: { agentState: 'COMPLETED', turnSettled: true, dbStatus: 'CASCADE_RUN_STATUS_RUNNING' } }),
    'working',
  );
});

test('F3 / R2-03: turnAnchorKey uses unified content-bearing key and distinguishes streaming mutations', () => {
  assert.equal(turnAnchorKey({ id: 'step-42', role: 'agent', text: 'a' }), 'step-42\x1fagent\x1f\x1fa\x1f\x1f0');
  assert.equal(turnAnchorKey({ stepIndex: 0, role: 'user', text: 'a' }), '0\x1fuser\x1f\x1fa\x1f\x1f0');
  assert.equal(turnAnchorKey({ uuid: 'u-1', role: 'agent', text: 'a', workSummary: 'ran', work: [1, 2] }), 'u-1\x1fagent\x1f\x1fa\x1fran\x1f2');
  assert.equal(turnAnchorKey({ invocationId: 'inv-9', role: 'agent', at: '10:00', text: 'a' }), 'inv-9\x1fagent\x1f10:00\x1fa\x1f\x1f0');
  assert.notEqual(
    turnAnchorKey({ id: 'step-42', role: 'agent', text: 'partial' }),
    turnAnchorKey({ id: 'step-42', role: 'agent', text: 'partial complete' }),
  );
  const prefix = 'x'.repeat(100);
  assert.notEqual(
    turnAnchorKey({ role: 'agent', at: '', text: `${prefix}-alpha` }),
    turnAnchorKey({ role: 'agent', at: '', text: `${prefix}-beta` }),
  );
});

test('F3: mergeNativeTurnsMonotonic is bidirectional, lossless, idempotent, and identity-isolated', () => {
  const A = mkTurn('A', 'user');
  const B = mkTurn('B', 'agent');
  const C = mkTurn('C', 'user');
  const D = mkTurn('D', 'agent');
  const E = mkTurn('E', 'user');
  const X = mkTurn('X', 'user');
  const Y = mkTurn('Y', 'agent');
  const wrap = (turns, extra = {}) => ({ convId: 'conv-1', provider: 'codex', turns, ...extra });

  // ABCD -> ABC = ABCD (preserves newer suffix)
  assert.deepEqual(texts(mergeNativeTurnsMonotonic(wrap([A, B, C, D]), wrap([A, B, C]))), ['turn-A', 'turn-B', 'turn-C', 'turn-D']);

  // ABCD -> BC = ABCD (preserves BOTH older prefix and newer suffix)
  assert.deepEqual(texts(mergeNativeTurnsMonotonic(wrap([A, B, C, D]), wrap([B, C]))), ['turn-A', 'turn-B', 'turn-C', 'turn-D']);

  // BCD -> ABC = ABCD (backward overlap prepends older prefix)
  assert.deepEqual(texts(mergeNativeTurnsMonotonic(wrap([B, C, D]), wrap([A, B, C]))), ['turn-A', 'turn-B', 'turn-C', 'turn-D']);

  // ABABAB repeated polls without timestamps MUST stay 6 turns across 5 consecutive polls (strictly idempotent!)
  const ababab = [A, B, A, B, A, B];
  let cur = wrap(ababab);
  for (let i = 0; i < 5; i += 1) {
    cur = mergeNativeTurnsMonotonic(cur, wrap(ababab.map((t) => ({ ...t }))));
    assert.equal(cur.turns.length, 6, `poll ${i + 1} must remain 6 turns`);
    assert.deepEqual(texts(cur), ['turn-A', 'turn-B', 'turn-A', 'turn-B', 'turn-A', 'turn-B']);
  }

  // ABCD -> ABCDEA = ABCDEA (prev is sub-window of next)
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C, D]), wrap([A, B, C, D, E, A]))),
    ['turn-A', 'turn-B', 'turn-C', 'turn-D', 'turn-E', 'turn-A'],
  );

  // ABCD -> BCDE = ABCDE (forward overlap)
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C, D]), wrap([B, C, D, E]))),
    ['turn-A', 'turn-B', 'turn-C', 'turn-D', 'turn-E'],
  );

  // ABCD -> XY = XY (disjoint)
  assert.deepEqual(texts(mergeNativeTurnsMonotonic(wrap([A, B, C, D]), wrap([X, Y]))), ['turn-X', 'turn-Y']);

  // Streaming final agent turn growth & stale-prefix regression protection (Case 5 / R2-03)
  const Dpartial = mkTurn('partial', 'agent', { text: 'partial' });
  const Dcomplete = mkTurn('complete', 'agent', { text: 'partial complete' });
  // Multi-turn streaming growth
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C, Dpartial]), wrap([C, Dcomplete]))),
    ['turn-A', 'turn-B', 'turn-C', 'partial complete'],
  );
  // Single-turn streaming growth
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C, Dpartial]), wrap([Dcomplete]))),
    ['turn-A', 'turn-B', 'turn-C', 'partial complete'],
  );
  // Multi-turn stale-prefix regression protection: keeps "partial complete"
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C, Dcomplete]), wrap([C, Dpartial]))),
    ['turn-A', 'turn-B', 'turn-C', 'partial complete'],
  );
  // Single-turn stale-prefix regression protection: keeps [A, B, C, "partial complete"]
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C, Dcomplete]), wrap([Dpartial]))),
    ['turn-A', 'turn-B', 'turn-C', 'partial complete'],
  );
  // Same-text work-item growth and stale regression protection
  const Dw1 = mkTurn('w1', 'agent', { id: 's4', text: 'working', work: [{ name: 'read' }] });
  const Dw2 = mkTurn('w2', 'agent', { id: 's4', text: 'working', work: [{ name: 'read' }, { name: 'edit' }] });
  assert.equal(mergeTurnLists([A, B, C, Dw1], [C, Dw2])[3].work.length, 2);
  assert.equal(mergeTurnLists([A, B, C, Dw2], [C, Dw1])[3].work.length, 2);
  assert.equal(mergeTurnLists([A, B, C, Dw1], [Dw2])[3].work.length, 2);
  assert.equal(mergeTurnLists([A, B, C, Dw2], [Dw1])[3].work.length, 2);

  // R2-06: next.hasMoreOlder === false clears hasMoreOlder when merged.length >= prevTurns.length
  const clearedByOverlap = mergeNativeTurnsMonotonic(
    wrap([A, B, C], { hasMoreOlder: true, totalTurns: 5 }),
    wrap([B, C, D], { hasMoreOlder: false, totalTurns: 4 }),
  );
  assert.equal(clearedByOverlap.turns.length, 4);
  assert.equal(clearedByOverlap.hasMoreOlder, false);

  // Metadata merge: never falsely clear hasMoreOlder when next.hasMoreOlder === true even if merged.length >= totalTurns
  const keptHasMore = mergeNativeTurnsMonotonic(
    wrap([A, B, C], { hasMoreOlder: false, totalTurns: 3 }),
    wrap([B, C, D], { hasMoreOlder: true, totalTurns: 3 }),
  );
  assert.equal(keptHasMore.turns.length, 4);
  assert.equal(keptHasMore.hasMoreOlder, true);
  assert.equal(keptHasMore.totalTurns, 4);

  // Explicit full load clears hasMoreOlder cleanly
  const fullLoad = mergeNativeTurnsMonotonic(
    wrap([C, D], { hasMoreOlder: true, totalTurns: 4 }),
    wrap([A, B, C, D], { hasMoreOlder: false, totalTurns: 4 }),
  );
  assert.equal(fullLoad.turns.length, 4);
  assert.equal(fullLoad.hasMoreOlder, false);

  // Cross-convId, cross-provider, empty nextConvId, and empty-turn identity isolation
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C]), { convId: 'conv-2', provider: 'codex', turns: [C] })),
    ['turn-C'],
  );
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C]), { convId: 'conv-2', provider: 'codex', turns: [] })),
    [],
  );
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C]), { convId: 'conv-1', provider: 'agy', turns: [C] })),
    ['turn-C'],
  );
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C]), { convId: '', provider: 'codex', turns: [C] })),
    ['turn-C'],
  );
  // Empty next turns with matching identity keeps prev.turns
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C]), { convId: 'conv-1', provider: 'codex', turns: [] })),
    ['turn-A', 'turn-B', 'turn-C'],
  );
  assert.deepEqual(
    texts(mergeNativeTurnsMonotonic(wrap([A, B, C]), { convId: '', provider: 'codex', turns: [] })),
    ['turn-A', 'turn-B', 'turn-C'],
  );
  // probeFailed: true preserves prev intact
  const failed = mergeNativeTurnsMonotonic(wrap([A, B, C], { hasMoreOlder: true, totalTurns: 10 }), {
    convId: '',
    provider: 'codex',
    turns: [],
    probeFailed: true,
  });
  assert.equal(failed.convId, 'conv-1');
  assert.equal(failed.turns.length, 3);
  assert.equal(failed.totalTurns, 10);
  assert.equal(failed.hasMoreOlder, true);
});

test('F6: probeProvider marks transport failure with probeFailed=true and applyNativeUpdate preserves loaded history', async () => {
  let execMode = 'fail';
  globalThis.__f6TestHerdr = {
    exec: async () => {
      if (execMode === 'throw') throw new Error('transport down');
      return { code: 1, stdout: '', stderr: 'timeout' };
    },
    hc: async () => ({ code: 1, stdout: '' }),
  };
  const hooks = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier === 'herdr') {
        return { url: 'data:text/javascript,//f6-herdr-stub', shortCircuit: true };
      }
      return next(specifier, ctx);
    },
    load(url, ctx, next) {
      if (url === 'data:text/javascript,//f6-herdr-stub') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            export const appHome = () => '/tmp/gild-test-home';
            export const checking = () => false;
            export const exec = (...a) => globalThis.__f6TestHerdr.exec(...a);
            export const hc = (...a) => globalThis.__f6TestHerdr.hc(...a);
            export const readTextFile = async () => '';
          `,
        };
      }
      return next(url, ctx);
    },
  });

  try {
    const { probeProvider } = await import(`../mods/chat-layout/providers/index.js?f6=${Date.now()}`);
    const target = { address: 't1', cwd: '/tmp', program: { key: 'codex' } };

    // 1) Non-zero / empty probe output -> probeFailed: true
    execMode = 'fail';
    const resFail = await probeProvider(target, '● BLOCKED │ approval', []);
    assert.equal(resFail.probeFailed, true);
    assert.equal(resFail.convId, '');

    // 2) Thrown transport error -> probeFailed: true (does not reject)
    execMode = 'throw';
    const resThrow = await probeProvider(target, '● READY │ codex', []);
    assert.equal(resThrow.probeFailed, true);

    // 3) applyNativeUpdate preserves loaded native history and updates safe live screen metadata only
    const nativeData = new Map();
    const limits = new Map([['t1', 120]]);
    const loaded = {
      provider: 'codex',
      convId: 'conv-live',
      turns: [mkTurn('1', 'user'), mkTurn('2', 'agent'), mkTurn('3', 'user')],
      totalTurns: 12,
      hasMoreOlder: true,
    };
    nativeData.set('t1', loaded);

    const preserved = applyNativeUpdate(nativeData, 't1', {
      ...resFail,
      pendingPrompt: { kind: 'approval', title: 'Run test?' },
    }, limits);
    assert.equal(preserved.convId, 'conv-live');
    assert.equal(preserved.turns.length, 3);
    assert.equal(preserved.totalTurns, 12);
    assert.equal(preserved.hasMoreOlder, true);
    assert.deepEqual(preserved.pendingPrompt, { kind: 'approval', title: 'Run test?' });
    assert.equal(nativeData.get('t1').convId, 'conv-live');
    assert.equal(limits.get('t1'), 120);

    // 4) Null update preserves loaded history via reconcileNativeUpdate and clears stale completion flags
    const nullMerged = reconcileNativeUpdate({ ...loaded, agentState: 'READY', turnSettled: true, dbStatus: 'CASCADE_RUN_STATUS_IDLE' }, null);
    assert.equal(nullMerged.convId, 'conv-live');
    assert.equal(nullMerged.turns.length, 3);
    assert.equal(nullMerged.probeFailed, true);
    assert.equal(nullMerged.agentState, '');
    assert.equal(nullMerged.turnSettled, undefined);
    assert.equal(nullMerged.dbStatus, '');

    // 4b) R2-04: Seq 10 READY/turnSettled=true -> Seq 11 working + probeFailed preserves history and resolves 'working' (NOT 'done')
    const statusStore = new Map();
    const shared = (k) => statusStore.get(k);
    const setShared = (k, v) => statusStore.set(k, v);
    const r2NativeData = new Map();
    const seq10Target = { address: 'r2t1', status: 'working', seq: 10 };
    const seq10Merged = applyNativeUpdate(r2NativeData, 'r2t1', {
      provider: 'agy',
      convId: 'conv-r2',
      turns: [mkTurn('u1', 'user'), mkTurn('a1', 'agent')],
      totalTurns: 2,
      hasMoreOlder: false,
      agentState: 'READY',
      turnSettled: true,
      dbStatus: 'CASCADE_RUN_STATUS_IDLE',
    });
    seq10Merged._statusSeq = 10;
    seq10Merged._rawStatus = 'working';
    assert.equal(syncReconciledStatus(seq10Target, { provider: 'agy', rawScreen: '', nativeState: seq10Merged, shared, setShared }), true);
    assert.equal(shared(RESOLVED_STATUS_KEY).r2t1.status, 'done');

    const seq11Target = { address: 'r2t1', status: 'working', seq: 11 };
    const seq11Merged = applyNativeUpdate(r2NativeData, 'r2t1', {
      provider: 'agy',
      convId: '',
      turns: [],
      probeFailed: true,
    });
    assert.equal(seq11Merged.convId, 'conv-r2');
    assert.equal(seq11Merged.turns.length, 2);
    assert.equal(seq11Merged.probeFailed, true);
    assert.equal(seq11Merged.agentState, '');
    assert.equal(seq11Merged.turnSettled, undefined);
    assert.equal(seq11Merged.dbStatus, '');
    assert.equal(
      syncReconciledStatus(seq11Target, { provider: 'agy', rawScreen: '', nativeState: seq11Merged?.probeFailed ? null : seq11Merged, shared, setShared }),
      true,
    );
    assert.deepEqual(
      {
        status: shared(RESOLVED_STATUS_KEY).r2t1.status,
        rawStatus: shared(RESOLVED_STATUS_KEY).r2t1.rawStatus,
        seq: shared(RESOLVED_STATUS_KEY).r2t1.seq,
      },
      { status: 'working', rawStatus: 'working', seq: 11 },
    );
    // Even if a caller passes the failed merged object directly, syncReconciledStatus must never promote stale READY
    assert.equal(
      syncReconciledStatus(seq11Target, { provider: 'agy', rawScreen: '', nativeState: seq11Merged, shared, setShared }),
      false,
    );
    assert.equal(shared(RESOLVED_STATUS_KEY).r2t1.status, 'working');

    // 4c) R2-05: mergeProviderState preserves authoritative BLOCKED / unsettled WORKING against screen READY
    const { mergeProviderState } = await import(`../mods/chat-layout/providers/index.js?r205=${Date.now()}`);
    const blockedMerged = mergeProviderState('omo', { agentState: 'BLOCKED', turnSettled: false }, '● READY │ omo', []);
    assert.equal(blockedMerged.agentState, 'BLOCKED');
    assert.equal(
      reconcileSessionStatus({ rawStatus: 'done', provider: 'omo', rawScreen: '● READY │ omo', nativeState: blockedMerged }),
      'blocked',
    );
    const workingMerged = mergeProviderState('omo', { agentState: 'WORKING', turnSettled: false }, '● READY\n> run new task', []);
    assert.equal(workingMerged.agentState, 'WORKING');
    assert.equal(
      reconcileSessionStatus({ rawStatus: 'done', provider: 'omo', rawScreen: '● READY\n> run new task', nativeState: workingMerged }),
      'working',
    );
    assert.equal(
      reconcileSessionStatus({ rawStatus: 'done', nativeState: { agentState: 'WORKING', turnSettled: false } }),
      'working',
    );
    assert.equal(
      reconcileSessionStatus({ rawStatus: 'working', rawScreen: '● READY\n> run new task', nativeState: { turnSettled: false } }),
      'working',
    );
    assert.equal(hasExplicitReadyBadge('● READY\n> run new task'), false);
    assert.equal(hasExplicitReadyBadge('● READY │ agy\n• Running tests'), false);
    assert.equal(hasExplicitReadyBadge('● READY │ agy\n❯ \n? for shortcuts'), true);

    // 5) Conversation switch clears stale nativeTurnLimits for addr
    const switched = applyNativeUpdate(nativeData, 't1', {
      provider: 'codex',
      convId: 'conv-new',
      turns: [mkTurn('new-1', 'user')],
      totalTurns: 1,
      hasMoreOlder: false,
    }, limits);
    assert.equal(switched.convId, 'conv-new');
    assert.equal(switched.turns.length, 1);
    assert.equal(limits.has('t1'), false);
  } finally {
    hooks.deregister();
    delete globalThis.__f6TestHerdr;
  }
});

test('F6: refreshRoomSessions forwards nativeTurnLimits, merges monotonically, and resists probe failure', async () => {
  const A = mkTurn('A', 'user');
  const B = mkTurn('B', 'agent');
  const C = mkTurn('C', 'user');
  const D = mkTurn('D', 'agent');

  const view = {
    nativeTurnLimits: new Map([['m/s1', 120]]),
    nativeData: new Map([
      ['m/s1', { provider: 'codex', convId: 'conv-room', turns: [A, B, C], totalTurns: 3, hasMoreOlder: false }],
    ]),
  };
  const sessions = [{ address: 'm/s1', status: 'working', program: { key: 'codex' } }];
  const seenOpts = [];
  let probeReply = { provider: 'codex', convId: 'conv-room', turns: [B, C, D], totalTurns: 4, hasMoreOlder: false };

  const runPass = async () => {
    const tasks = [];
    const cx = { notify: () => {}, spawn: (fn) => { tasks.push(fn(cx)); } };
    refreshRoomSessions(view, cx, sessions, {
      hc: async () => ({ code: 0, stdout: 'screen line' }),
      detectProvider: () => 'codex',
      probeProvider: async (_s, _raw, _kids, opts) => {
        seenOpts.push(opts);
        return probeReply;
      },
      nowHHMM: () => '10:00',
    }, true);
    await Promise.all(tasks);
  };

  // Pass 1: forwards maxTurns=120 and monotonically merges [A,B,C] + [B,C,D] => [A,B,C,D]
  await runPass();
  assert.deepEqual(seenOpts[0], { maxTurns: 120 });
  assert.deepEqual(texts(view.nativeData.get('m/s1')), ['turn-A', 'turn-B', 'turn-C', 'turn-D']);

  // Pass 2: transient probeFailed=true preserves [A,B,C,D] and convId instead of wiping
  probeReply = { provider: 'codex', convId: '', turns: [], probeFailed: true };
  await runPass();
  assert.equal(view.nativeData.get('m/s1').convId, 'conv-room');
  assert.deepEqual(texts(view.nativeData.get('m/s1')), ['turn-A', 'turn-B', 'turn-C', 'turn-D']);
  assert.equal(view.nativeTurnLimits.get('m/s1'), 120);

  // Pass 3: authoritative new convId replaces history and resets nativeTurnLimits
  probeReply = { provider: 'codex', convId: 'conv-room-2', turns: [mkTurn('Fresh', 'user')], totalTurns: 1, hasMoreOlder: false };
  await runPass();
  assert.equal(view.nativeData.get('m/s1').convId, 'conv-room-2');
  assert.deepEqual(texts(view.nativeData.get('m/s1')), ['turn-Fresh']);
  assert.equal(view.nativeTurnLimits.has('m/s1'), false);
});

test('resolveNextHistoryRequest expands local window first, then bumps nativeTurnLimits by +60, and loadAll sets 0 + Infinity', () => {
  const view = {};
  const addr = 'mac/t1';

  const r1 = resolveNextHistoryRequest(view, addr, { visibleCount: DEFAULT_VISIBLE_TURNS, loadedCount: 20, hasMoreOlder: true, loadAll: false });
  assert.equal(r1.needProbe, false);
  assert.equal(r1.action, 'local');
  assert.equal(r1.nextVisibleLimit, DEFAULT_VISIBLE_TURNS + TURN_WINDOW_STEP);
  assert.equal(view.turnLimits.get(addr), DEFAULT_VISIBLE_TURNS + TURN_WINDOW_STEP);
  assert.equal(view.nativeTurnLimits, undefined);

  const r2 = resolveNextHistoryRequest(view, addr, { visibleCount: 20, loadedCount: 20, hasMoreOlder: true, loadAll: false });
  assert.equal(r2.needProbe, true);
  assert.equal(r2.action, 'probe');
  assert.equal(r2.nextNativeLimit, 20 + NATIVE_HISTORY_STEP);
  assert.equal(view.nativeTurnLimits.get(addr), 20 + NATIVE_HISTORY_STEP);
  assert.equal(view.turnLimits.get(addr), 20 + TURN_WINDOW_STEP);

  const r3 = resolveNextHistoryRequest(view, addr, { visibleCount: 28, loadedCount: 80, hasMoreOlder: true, loadAll: true });
  assert.equal(r3.needProbe, true);
  assert.equal(r3.nextNativeLimit, 0);
  assert.equal(r3.nextVisibleLimit, ALL_VISIBLE_TURNS);
  assert.equal(view.nativeTurnLimits.get(addr), 0);
  assert.equal(view.turnLimits.get(addr), Infinity);

  const turns = Array.from({ length: 120 }, (_, i) => ({ id: i }));
  assert.equal(resolveProgressiveTurnLimit(view, addr, turns.length, { timer: { after: () => {} } }), Infinity);
  const sliced = sliceVisibleTurns(turns, Infinity);
  assert.equal(sliced.visible.length, 120);
  assert.equal(sliced.hiddenCount, 0);

  const viewLocal = {};
  const r4 = resolveNextHistoryRequest(viewLocal, 'mac/t2', { visibleCount: 4, loadedCount: 15, hasMoreOlder: false, loadAll: true });
  assert.equal(r4.needProbe, false);
  assert.equal(viewLocal.turnLimits.get('mac/t2'), Infinity);
  assert.equal(viewLocal.nativeTurnLimits.get('mac/t2'), 0);

  assert.equal(formatProbeMaxTurns(''), '');
  assert.equal(formatProbeMaxTurns(undefined), '');
  assert.equal(formatProbeMaxTurns(0), '0');
  assert.equal(formatProbeMaxTurns('0'), '0');
  assert.equal(formatProbeMaxTurns(80), '80');
  assert.equal(formatProbeMaxTurns('140'), '140');
  assert.equal(formatProbeMaxTurns(-5), '');
  assert.match(formatHistoryMoreLabel({ hiddenCount: 12, hasMoreOlder: false }), /이전 대화 8개 더 보기 \(12개 숨김\)/);
  assert.match(formatHistoryMoreLabel({ hiddenCount: 12, hasMoreOlder: true }), /이전 대화 8개 더 보기 \(12\+개 숨김\)/);
  assert.match(formatHistoryMoreLabel({ hiddenCount: 0, hasMoreOlder: true, totalTurns: 95, loadedCount: 30 }), /이전 대화 더 보기 \(65개 더 있음\)/);
});

test('R3-01: general offset-alignment merge handles backward/interior/prefix streaming regressions losslessly', () => {
  const A = mkTurn('A', 'user');
  const B = mkTurn('B', 'agent');
  const C = mkTurn('C', 'user');
  const Dpartial = mkTurn('partial', 'agent', { text: 'partial' });
  const Dcomplete = mkTurn('complete', 'agent', { text: 'partial complete' });
  const E = mkTurn('E', 'user');
  const F = mkTurn('F', 'agent');

  // Backward overlap with stale-prefix regression at tail: [C, "partial complete"] + [A, B, C, "partial"]
  assert.deepEqual(
    mergeTurnLists([C, Dcomplete], [A, B, C, Dpartial]).map((t) => t.text),
    ['turn-A', 'turn-B', 'turn-C', 'partial complete'],
  );

  // Interior sub-window with stale-prefix regression: [A, B, C, "partial complete", E, F] + [C, "partial"]
  assert.deepEqual(
    mergeTurnLists([A, B, C, Dcomplete, E, F], [C, Dpartial]).map((t) => t.text),
    ['turn-A', 'turn-B', 'turn-C', 'partial complete', 'turn-E', 'turn-F'],
  );

  // Prefix sub-window with stale-prefix regression: [A, B, C, "partial complete", E, F] + [A, B, C, "partial"]
  assert.deepEqual(
    mergeTurnLists([A, B, C, Dcomplete, E, F], [A, B, C, Dpartial]).map((t) => t.text),
    ['turn-A', 'turn-B', 'turn-C', 'partial complete', 'turn-E', 'turn-F'],
  );
});

test('R3-02: provider/convId/fgPid mismatch evicts prior history and turnLimits even when probeFailed=true', () => {
  const addr = 'mac/t-r302';
  const agyTurns = [mkTurn('agy-1', 'user'), mkTurn('agy-2', 'agent')];
  const nativeData = new Map([
    [addr, { provider: 'agy', convId: 'conv-a', fgPid: '1001', turns: agyTurns, totalTurns: 2, hasMoreOlder: false }],
  ]);
  const nativeTurnLimits = new Map([[addr, 0]]);

  // Cross-provider failed probe MUST evict AGY history and clear nativeTurnLimits
  const afterProviderSwitch = applyNativeUpdate(
    nativeData,
    addr,
    { provider: 'codex', probeFailed: true, turns: [] },
    nativeTurnLimits,
  );
  assert.equal(afterProviderSwitch.provider, 'codex');
  assert.equal(afterProviderSwitch.convId, '');
  assert.deepEqual(afterProviderSwitch.turns, []);
  assert.equal(afterProviderSwitch.totalTurns, 0);
  assert.equal(afterProviderSwitch.hasMoreOlder, false);
  assert.equal(afterProviderSwitch.probeFailed, true);
  assert.equal(nativeTurnLimits.has(addr), false);
  assert.deepEqual(nativeData.get(addr).turns, []);

  // Same-provider PID change with failed probe MUST also evict old history and clear nativeTurnLimits
  const codexTurns = [mkTurn('c-1', 'user'), mkTurn('c-2', 'agent')];
  nativeData.set(addr, { provider: 'codex', convId: 'conv-c1', fgPid: '2001', turns: codexTurns, totalTurns: 2, hasMoreOlder: false });
  nativeTurnLimits.set(addr, 120);

  const afterPidChange = applyNativeUpdate(
    nativeData,
    addr,
    { provider: 'codex', fgPid: '2002', probeFailed: true, turns: [] },
    nativeTurnLimits,
  );
  assert.equal(afterPidChange.provider, 'codex');
  assert.equal(afterPidChange.fgPid, '2002');
  assert.equal(afterPidChange.convId, '');
  assert.deepEqual(afterPidChange.turns, []);
  assert.equal(afterPidChange.totalTurns, 0);
  assert.equal(afterPidChange.hasMoreOlder, false);
  assert.equal(afterPidChange.probeFailed, true);
  assert.equal(nativeTurnLimits.has(addr), false);

  // Same-provider, same-PID failed probe still preserves loaded history and turnLimits
  nativeData.set(addr, { provider: 'codex', convId: 'conv-c2', fgPid: '3001', turns: codexTurns, totalTurns: 10, hasMoreOlder: true });
  nativeTurnLimits.set(addr, 60);
  const samePidFail = applyNativeUpdate(
    nativeData,
    addr,
    { provider: 'codex', fgPid: '3001', probeFailed: true, turns: [] },
    nativeTurnLimits,
  );
  assert.equal(samePidFail.convId, 'conv-c2');
  assert.equal(samePidFail.turns.length, 2);
  assert.equal(nativeTurnLimits.get(addr), 60);
});

test('R3-04: explicit user-input prompt lines beat footer chrome and invalidate stale ready/idle prompts', () => {
  // User prompt containing footer keywords ("plan mode") after ● READY must NOT count as live READY
  assert.equal(hasExplicitReadyBadge('● READY │ codex\n› enable plan mode'), false);
  assert.equal(inspectScreenStatus('● READY │ codex\n› enable plan mode', 'codex'), '');
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '● READY │ codex\n› enable plan mode',
      nativeState: { agentState: 'WORKING', turnSettled: false },
    }),
    'working',
  );

  // Historical "› Ask Codex to do anything" followed by new user prompt "› run tests" must NOT settle to done
  assert.equal(inspectScreenStatus('› Ask Codex to do anything\n› run tests', 'codex'), '');
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '› Ask Codex to do anything\n› run tests',
      nativeState: null,
    }),
    'working',
  );
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: '',
      rawScreen: '› Ask Codex to do anything\n› run tests',
      nativeState: null,
    }),
    'working',
  );
});

test('R4-01: context-anchored timestamp transitions merge losslessly without unanchored false merges', () => {
  const A = mkTurn('A', 'user', { at: 't1' });
  const B = mkTurn('B', 'agent', { at: 't2' });
  const C = mkTurn('C', 'user', { at: 't3' });
  const toolT3 = mkTurn('tool', 'agent', { at: 't3', text: '', work: [{ name: 'bash', summary: 'npm test' }] });
  const replyT5 = mkTurn('reply', 'agent', { at: 't5', text: 'All tests passed.', work: [{ name: 'bash', summary: 'npm test' }] });

  // Anchored forward growth: [A, B, C, tool@t3] + [C, reply@t5] -> [A, B, C, reply@t5]
  const grown = mergeTurnLists([A, B, C, toolT3], [C, replyT5]);
  assert.equal(grown.length, 4);
  assert.deepEqual(grown.map((t) => [t.text, t.at]), [
    ['turn-A', 't1'],
    ['turn-B', 't2'],
    ['turn-C', 't3'],
    ['All tests passed.', 't5'],
  ]);

  // Anchored stale regression protection: [A, B, C, reply@t5] + [C, tool@t3] -> [A, B, C, reply@t5]
  const protectedReg = mergeTurnLists([A, B, C, replyT5], [C, toolT3]);
  assert.equal(protectedReg.length, 4);
  assert.deepEqual(protectedReg.map((t) => [t.text, t.at]), [
    ['turn-A', 't1'],
    ['turn-B', 't2'],
    ['turn-C', 't3'],
    ['All tests passed.', 't5'],
  ]);

  // Unanchored timestamp transition (zero exact anchor matches) MUST NOT falsely merge
  const unanchored = mergeTurnLists([A, B, toolT3], [replyT5]);
  assert.deepEqual(unanchored.map((t) => [t.text, t.at]), [['All tests passed.', 't5']]);
});

test('R4-02: target identity validation evicts stale PID/provider state across refreshRoomSessions, mergeProviderState, and failed probes', async () => {
  const A = mkTurn('A', 'user');
  const B = mkTurn('B', 'agent');

  // 1) Real refreshRoomSessions with PID 1001 -> PID 1002 + failed Codex probe evicts conv, turns, PID 1001, and limit 0
  const view = {
    nativeTurnLimits: new Map([['m/s1', 0]]),
    nativeData: new Map([
      ['m/s1', { provider: 'codex', convId: 'conv-1001', fgPid: '1001', turns: [A, B], totalTurns: 25, hasMoreOlder: true }],
    ]),
  };
  const seenOpts = [];
  const tasks = [];
  const cx = { notify: () => {}, spawn: (fn) => { tasks.push(fn(cx)); } };
  refreshRoomSessions(
    view,
    cx,
    [{ address: 'm/s1', fgPid: 1002, status: 'working', program: { key: 'codex' } }],
    {
      hc: async () => ({ code: 0, stdout: 'codex screen' }),
      detectProvider: () => 'codex',
      probeProvider: async (_s, _raw, _kids, opts) => {
        seenOpts.push(opts);
        return { provider: 'codex', convId: '', turns: [], probeFailed: true };
      },
      nowHHMM: () => '10:05',
    },
    true,
  );
  await Promise.all(tasks);
  assert.deepEqual(seenOpts, [{ maxTurns: '' }]);
  assert.equal(view.nativeTurnLimits.has('m/s1'), false);
  const afterPidSwap = view.nativeData.get('m/s1');
  assert.equal(afterPidSwap.convId, '');
  assert.deepEqual(afterPidSwap.turns, []);
  assert.equal(afterPidSwap.fgPid, '1002');
  assert.equal(afterPidSwap.probeFailed, true);

  // 1b) PID dropped to 0 also evicts previous PID 1002 cleanly
  assert.equal(targetFgPid({ fgPid: 0 }), '');
  assert.equal(targetFgPid({ foreground: { pid: 1002 } }), '1002');
  const dropData = new Map([
    ['m/drop', { provider: 'codex', convId: 'conv-1002', fgPid: '1002', turns: [A, B], totalTurns: 2 }],
  ]);
  const dropLimits = new Map([['m/drop', 0]]);
  assert.equal(evictIncompatibleNative(dropData, 'm/drop', { fgPid: 0 }, 'codex', dropLimits), true);
  assert.equal(dropData.has('m/drop'), false);
  assert.equal(dropLimits.has('m/drop'), false);

  const dropStamped = stampTargetIdentity({ provider: 'codex', turns: [], probeFailed: true }, { fgPid: 0 }, 'codex');
  assert.equal('fgPid' in dropStamped, true);
  assert.equal(dropStamped.fgPid, '');

  // 2) Real mergeProviderState('codex', prevAgyData, ...) + evictIncompatibleNative + failed Codex probe
  globalThis.__r402TestHerdr = {
    exec: async () => ({ code: 1, stdout: '', stderr: 'probe failed' }),
    hc: async () => ({ code: 1, stdout: '' }),
  };
  const hooks = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier === 'herdr') {
        return { url: 'data:text/javascript,//r402-herdr-stub', shortCircuit: true };
      }
      return next(specifier, ctx);
    },
    load(url, ctx, next) {
      if (url === 'data:text/javascript,//r402-herdr-stub') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            export const appHome = () => '/tmp/gild-r402-home';
            export const checking = () => false;
            export const exec = (...a) => globalThis.__r402TestHerdr.exec(...a);
            export const hc = (...a) => globalThis.__r402TestHerdr.hc(...a);
            export const readTextFile = async () => '';
          `,
        };
      }
      return next(url, ctx);
    },
  });

  try {
    const { mergeProviderState, probeProvider } = await import(`../mods/chat-layout/providers/index.js?r402=${Date.now()}`);
    const prevAgyData = {
      provider: 'agy',
      convId: 'conv-agy-1',
      fgPid: '4100',
      turns: [mkTurn('agy-u', 'user'), mkTurn('agy-a', 'agent')],
      totalTurns: 2,
      hasMoreOlder: false,
    };

    // Direct mergeProviderState MUST return null and NEVER relabel AGY turns under 'codex'
    assert.equal(mergeProviderState('codex', prevAgyData, '› Ask Codex to do anything', []), null);

    // Compatible merge preserves fgPid
    const sameProvMerged = mergeProviderState(
      'codex',
      { provider: 'codex', convId: 'c1', fgPid: '5200', turns: [A] },
      '› Ask Codex to do anything',
      [],
    );
    assert.equal(sameProvMerged.provider, 'codex');
    assert.equal(sameProvMerged.fgPid, '5200');

    // Screen-only refresh (AGY -> Codex) followed by failed Codex probe evicts AGY conversation/turns cleanly
    const nativeData = new Map([['m/t-switch', prevAgyData]]);
    const turnLimits = new Map([['m/t-switch', 0]]);
    const codexTarget = { address: 'm/t-switch', cwd: '/tmp', fgPid: 4200, program: { key: 'codex' } };

    const screenMerged = mergeCompatibleNative(
      nativeData,
      'm/t-switch',
      codexTarget,
      'codex',
      (p) => mergeProviderState('codex', p, '› Ask Codex to do anything', []),
      turnLimits,
    );
    assert.equal(screenMerged, null);
    assert.equal(nativeData.has('m/t-switch'), false);
    assert.equal(turnLimits.has('m/t-switch'), false);

    // Subsequent failed Codex probe still cannot resurrect AGY turns
    const failedProbe = await probeProvider(codexTarget, '› Ask Codex to do anything', []);
    assert.equal(failedProbe.probeFailed, true);
    const applied = applyNativeUpdate(
      nativeData,
      'm/t-switch',
      stampTargetIdentity(failedProbe, codexTarget, 'codex'),
      turnLimits,
    );
    assert.equal(applied.provider, 'codex');
    assert.equal(applied.convId, '');
    assert.deepEqual(applied.turns, []);
    assert.equal(applied.fgPid, '4200');
    assert.equal(applied.probeFailed, true);
  } finally {
    hooks.deregister();
    delete globalThis.__r402TestHerdr;
  }
});

test('R4-03: structural idle placeholder/footer recognition excludes explicit user input', () => {
  // 1) User typing "Type a message" after ● READY with active WORKING + turnSettled=false MUST stay working
  assert.equal(hasExplicitReadyBadge('● READY │ codex\n› fix the Type a message placeholder'), false);
  assert.equal(inspectScreenStatus('● READY │ codex\n› fix the Type a message placeholder', 'codex'), '');
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '● READY │ codex\n› fix the Type a message placeholder',
      nativeState: { agentState: 'WORKING', turnSettled: false },
    }),
    'working',
  );

  // 2) User typing "Worked for 5s" MUST NOT trigger Codex worked-ready status
  assert.equal(inspectScreenStatus('› explain Worked for 5s', 'codex'), '');
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '› explain Worked for 5s',
    }),
    'working',
  );

  // 3) Bare prompt + shortcuts hint followed by explicit user prompt input MUST stay working
  assert.equal(inspectScreenStatus('❯\n? for shortcuts\n❯ run tests', 'agy'), '');
  assert.equal(inspectScreenStatus('❯\n? for shortcuts\n❯ run tests', 'claude'), '');
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'agy',
      rawScreen: '❯\n? for shortcuts\n❯ run tests',
    }),
    'working',
  );

  // 4) Legitimate idle screens still resolve cleanly to 'done'
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'codex',
      rawScreen: '• Worked for 5s\n› Ask Codex to do anything',
    }),
    'done',
  );
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'agy',
      rawScreen: '❯ Type a message\n? for shortcuts',
    }),
    'done',
  );
  assert.equal(
    reconcileSessionStatus({
      rawStatus: 'working',
      provider: 'claude',
      rawScreen: '❯\n? for shortcuts',
    }),
    'done',
  );
});

test('R5-01, R5-02, R5-04: delayed room probe cannot restore evicted PID, 32->33 work cap preserved, and exact Codex idle placeholder', async () => {
  // 1. R5-01: Deferred PID 1001 probe released after PID 1002 completes MUST NOT restore PID 1001 / c-1001
  const A = { role: 'user', text: 'old-u1', at: 't1' };
  const B = { role: 'agent', text: 'old-a1', at: 't2' };
  const N = { role: 'user', text: 'new-u1', at: 't3' };
  let releasePid1001;
  const pid1001Gate = new Promise((r) => { releasePid1001 = r; });
  const probeCalls = [];
  const published = [];
  const view = {
    nativeTurnLimits: new Map([['m/s1', 0]]),
    nativeData: new Map([
      ['m/s1', { provider: 'codex', convId: 'c-1001', fgPid: '1001', turns: [A, B], totalTurns: 2, hasMoreOlder: false }],
    ]),
  };
  const tasks1 = [];
  const cx1 = { notify: () => {}, spawn: (fn) => { tasks1.push(fn(cx1)); } };
  refreshRoomSessions(
    view,
    cx1,
    [{ address: 'm/s1', fgPid: 1001, status: 'working', program: { key: 'codex' } }],
    {
      hc: async () => ({ code: 0, stdout: 'pid 1001 screen' }),
      detectProvider: () => 'codex',
      probeProvider: async (s) => {
        probeCalls.push(s.fgPid);
        await pid1001Gate;
        return { provider: 'codex', convId: 'c-1001', turns: [A, B], totalTurns: 2, hasMoreOlder: false };
      },
      onRoomNativeUpdated: (_s, next) => published.push(next.convId),
      nowHHMM: () => '10:01',
    },
    true,
  );
  // Wait for PID 1001 to finish hc read and enter deferred probeProvider
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(probeCalls, [1001]);

  // Replacement PID 1002 refresh arrives while PID 1001 probe is still in flight
  const tasks2 = [];
  const cx2 = { notify: () => {}, spawn: (fn) => { tasks2.push(fn(cx2)); } };
  refreshRoomSessions(
    view,
    cx2,
    [{ address: 'm/s1', fgPid: 1002, status: 'working', program: { key: 'codex' } }],
    {
      hc: async () => ({ code: 0, stdout: 'pid 1002 screen' }),
      detectProvider: () => 'codex',
      probeProvider: async (s) => {
        probeCalls.push(s.fgPid);
        return { provider: 'codex', convId: 'c-1002', turns: [N], totalTurns: 1, hasMoreOlder: false };
      },
      onRoomNativeUpdated: (_s, next) => published.push(next.convId),
      nowHHMM: () => '10:02',
    },
    false,
  );
  await Promise.all(tasks2);
  assert.deepEqual(probeCalls, [1001, 1002]);
  assert.equal(view.nativeData.get('m/s1')?.convId, 'c-1002');
  assert.equal(view.nativeTurnLimits.has('m/s1'), false);

  // Release delayed PID 1001 probe -> MUST be discarded, never restoring c-1001 or firing callbacks
  releasePid1001();
  await Promise.all(tasks1);
  assert.equal(view.nativeData.get('m/s1')?.convId, 'c-1002');
  assert.equal(view.nativeData.get('m/s1')?.fgPid, '1002');
  assert.deepEqual(view.nativeData.get('m/s1')?.turns.map((t) => t.text), ['new-u1']);
  assert.deepEqual(published, ['c-1002']);

  // 2. R5-02: Rolling 32-tool cap mutation preserves surrounding history
  const mkWork = (n, kind) => Array.from({ length: n }, (_, i) => ({ name: kind, summary: `${kind}-${i}`, status: 'done' }));
  const prevCap = [
    { role: 'user', text: 'u1', at: 't1' },
    { role: 'agent', text: 'a1', at: 't2' },
    { role: 'user', text: 'u2', at: 't3' },
    { role: 'agent', text: '', at: 't4', workSummary: '32 commands', work: mkWork(32, 'exec') },
  ];
  const nextCap = [
    { role: 'user', text: 'u2', at: 't3' },
    { role: 'agent', text: '', at: 't4', workSummary: '1 edit · 31 commands', work: [...mkWork(31, 'exec'), { name: 'edit', summary: 'a.js', status: 'done' }] },
  ];
  const mergedCap = mergeTurnLists(prevCap, nextCap);
  assert.equal(mergedCap.length, 4);
  assert.equal(mergedCap[0].text, 'u1');
  assert.equal(mergedCap[3].workSummary, '1 edit · 31 commands');

  // 3. R5-04: Codex idle placeholder rejects extra user-entered text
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

test('R6-01, R6-02, R6-03: controller dispatch protects warm room polling, queued native coalescer, and delayed screen reads across PID replacement', async () => {
  const sharedMap = new Map();
  let currentTarget = null;
  let hcReadImpl = async () => ({ code: 0, stdout: 'screen' });
  let probeExecImpl = async () => ({ code: 0, stdout: 'null' });

  globalThis.__r6TestHerdr = {
    shared: (k) => sharedMap.get(k),
    setShared: (k, v) => sharedMap.set(k, v),
    hc: async (args) => hcReadImpl(args),
    exec: async (cmd, args, opts) => probeExecImpl(cmd, args, opts),
    checking: () => false,
    terminals: () => [],
    agents: () => [],
    panes: () => [],
    spaces: () => [],
    machines: () => [],
    focused: () => null,
    layout: () => ({}),
    appHome: () => '/tmp/gild-r6-test',
    home: () => '/tmp/gild-r6-home',
    readTextFile: () => '',
    run: () => {},
    window: () => ({ visible: true, platform: 'macos' }),
  };

  const hooks = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier === 'herdr') return { url: 'data:text/javascript,//r6-herdr', shortCircuit: true };
      if (specifier === 'gpui-kit') return { url: 'data:text/javascript,//r6-gpui-kit', shortCircuit: true };
      if (specifier === 'gpui-base') return { url: 'data:text/javascript,//r6-gpui-base', shortCircuit: true };
      if (specifier.endsWith('/providers/index.js') || specifier === '../providers/index.js') {
        return { url: 'data:text/javascript,//r6-providers', shortCircuit: true };
      }
      return next(specifier, ctx);
    },
    load(url, ctx, next) {
      if (url === 'data:text/javascript,//r6-herdr') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `const g = globalThis.__r6TestHerdr;
const noop = () => {};
export const shared = (...a) => g.shared(...a);
export const setShared = (...a) => g.setShared(...a);
export const hc = (...a) => g.hc(...a);
export const exec = (...a) => g.exec(...a);
export const checking = (...a) => g.checking(...a);
export const terminals = (...a) => g.terminals(...a);
export const agents = (...a) => g.agents(...a);
export const panes = (...a) => g.panes(...a);
export const spaces = (...a) => g.spaces(...a);
export const machines = (...a) => g.machines(...a);
export const focused = (...a) => g.focused(...a);
export const layout = (...a) => g.layout(...a);
export const layouts = () => [];
export const appHome = (...a) => g.appHome(...a);
export const home = (...a) => g.home(...a);
export const readTextFile = (...a) => g.readTextFile(...a);
export const writeTextFile = noop;
export const watchFolder = () => ({ close: noop });
export const run = (...a) => g.run(...a);
export const window = (...a) => g.window(...a);
export const notify = noop, closeOverlay = noop, openOverlay = noop, pickFiles = noop, pickFolder = noop, props = () => ({}), knownAgents = () => [], nextCommand = noop, setAgentOrder = noop, settings = () => ({}), theme = () => ({}), themes = () => [];`,
        };
      }
      if (url === 'data:text/javascript,//r6-gpui-kit') {
        return {
          format: 'module',
          shortCircuit: true,
          source: 'const n = () => (globalThis.__r6MakeEl ? globalThis.__r6MakeEl() : {}); export const View = class {}, PathBuilder = class {}, div = n, image = n, svg = n;',
        };
      }
      if (url === 'data:text/javascript,//r6-gpui-base') {
        return {
          format: 'module',
          shortCircuit: true,
          source: 'const n = () => (globalThis.__r6MakeEl ? globalThis.__r6MakeEl() : {}); export const Input = n, InputState = class {}, ScrollHandle = class {}, Scrollbar = n, TextView = n, Textarea = n, TextareaState = class {}, h_flex = n, v_flex = n;',
        };
      }
      if (url === 'data:text/javascript,//r6-providers') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `export const detectProvider = (t) => (globalThis.__r6DetectProvider ? globalThis.__r6DetectProvider(t) : String(t?.provider || t?.program?.key || 'generic').toLowerCase());
export const mergeProviderState = (_p, prev) => prev;
export const probeProvider = (...a) => globalThis.__r6ProbeFn(...a);
export const probeSlashCommands = async () => [];`,
        };
      }
      return next(url, ctx);
    },
  });

  try {
    const ctrl = await import(`../mods/chat-layout/lib/controller.js?r6=${Date.now()}`);
    const mkTarget = (fgPid, seq = fgPid) => ({
      address: 'm/a',
      fgPid,
      seq,
      status_ms: seq,
      status: 'working',
      provider: 'codex',
      program: { key: 'codex' },
      cwd: '/repo',
    });
    const mkView = () => ({
      nativeData: new Map(),
      nativeTurnLimits: new Map(),
      transcripts: new Map(),
      lastProbeAt: new Map(),
      imgCache: { ensure: () => {} },
      _isSidePanel: true,
      ownTarget: () => currentTarget,
      scrollToBottom: () => {},
      refreshNative: () => {},
    });

    // 1. R6-01: Normal non-forced runRoomRefresh (warmWorkspaceSessionDuties) with PID 1001 deferred -> PID 1002 replacement
    {
      const view = mkView();
      const pendingTasks = [];
      const cx = { notify: () => {}, spawn: (fn) => { pendingTasks.push(fn(cx)); } };
      let release1001;
      const gate1001 = new Promise((r) => { release1001 = r; });
      const calls = [];
      globalThis.__r6ProbeFn = async (t) => {
        calls.push(t.fgPid);
        if (t.fgPid === 1001) {
          await gate1001;
          return { provider: 'codex', convId: 'c-1001', turns: [{ role: 'user', text: 'old', at: 't1' }], totalTurns: 1, hasMoreOlder: false };
        }
        return { provider: 'codex', convId: 'c-1002', turns: [{ role: 'user', text: 'new', at: 't2' }], totalTurns: 1, hasMoreOlder: false };
      };
      ctrl.runRoomRefresh(view, cx, [mkTarget(1001)], false);
      await new Promise((r) => setTimeout(r, 15));
      assert.deepEqual(calls, [1001]);

      // Normal non-forced poll with replacement PID 1002 while PID 1001 probe is still in flight
      ctrl.runRoomRefresh(view, cx, [mkTarget(1002)], false);
      await new Promise((r) => setTimeout(r, 15));
      assert.deepEqual(calls, [1001, 1002]);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');

      release1001();
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.equal(view.nativeData.get('m/a')?.fgPid, '1002');
    }

    // 2. R6-02: Deferred PID 1001 native probe + queued forced PID 1001 refresh -> PID 1002 completes -> release PID 1001
    {
      sharedMap.clear();
      const view = mkView();
      const pendingTasks = [];
      const cx = { notify: () => {}, spawn: (fn) => { pendingTasks.push(fn(cx)); } };
      let release1001;
      const gate1001 = new Promise((r) => { release1001 = r; });
      const calls = [];
      globalThis.__r6ProbeFn = async (t) => {
        calls.push(t.fgPid);
        if (t.fgPid === 1001) {
          await gate1001;
          return { provider: 'codex', convId: 'c-1001', turns: [{ role: 'user', text: 'old-1001', at: 't1' }], totalTurns: 1, hasMoreOlder: false };
        }
        return { provider: 'codex', convId: 'c-1002', turns: [{ role: 'user', text: 'fresh-1002', at: 't2' }], totalTurns: 1, hasMoreOlder: false };
      };
      currentTarget = mkTarget(1001);
      ctrl.runNativeRefresh(view, cx, mkTarget(1001), false, true);
      await new Promise((r) => setTimeout(r, 10));
      // Queue another forced PID 1001 refresh behind the in-flight PID 1001 probe
      ctrl.runNativeRefresh(view, cx, mkTarget(1001), false, true);

      // PID 1002 completes via room refresh on the same view & address
      currentTarget = mkTarget(1002);
      ctrl.runRoomRefresh(view, cx, [mkTarget(1002)], false);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');

      // Release original PID 1001 probe -> queued PID 1001 MUST be discarded, NOT re-dispatched!
      release1001();
      await Promise.all(pendingTasks);
      await new Promise((r) => setTimeout(r, 15));
      assert.deepEqual(calls, [1001, 1002]);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
    }

    // 3. R6-03: Delayed PID 1001 screen read (● READY │ codex) released after PID 1002 WORKING native refresh MUST NOT mark done
    {
      sharedMap.clear();
      const view = mkView();
      const pendingTasks = [];
      const cx = { notify: () => {}, spawn: (fn) => { pendingTasks.push(fn(cx)); } };
      let releaseRead1001;
      const readGate1001 = new Promise((r) => { releaseRead1001 = r; });
      hcReadImpl = async () => {
        await readGate1001;
        return { code: 0, stdout: 'Old PID 1001 finished\n● READY │ codex' };
      };
      globalThis.__r6ProbeFn = async (t) => ({
        provider: 'codex',
        convId: `c-${t.fgPid}`,
        agentState: 'WORKING',
        turnSettled: false,
        turns: [{ role: 'user', text: `task-${t.fgPid}`, at: 't2' }],
        totalTurns: 1,
        hasMoreOlder: false,
      });

      // Start PID 1001 screen read
      currentTarget = mkTarget(1001, 1001);
      ctrl.runTranscriptRefresh(view, cx, 'm/a', false);
      await new Promise((r) => setTimeout(r, 10));

      // Replacement PID 1002 native refresh completes with WORKING + turnSettled: false
      currentTarget = mkTarget(1002, 1002);
      ctrl.runNativeRefresh(view, cx, mkTarget(1002, 1002), false, true);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.notEqual(sharedMap.get('chat-layout.resolved-status')?.['m/a']?.status, 'done');

      // Release delayed PID 1001 screen read with stale ● READY │ codex -> MUST be ignored!
      releaseRead1001();
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.notEqual(sharedMap.get('chat-layout.resolved-status')?.['m/a']?.status, 'done');
      assert.equal((view.transcripts.get('m/a')?.raw || '').includes('Old PID 1001 finished'), false);
    }

    // 4. R7-01: Forced transcript refresh during in-flight read MUST release lock and execute pending refresh cleanly
    {
      sharedMap.clear();
      const view = mkView();
      const pendingTasks = [];
      const cx = { notify: () => {}, spawn: (fn) => { pendingTasks.push(fn(cx)); } };
      let readCount = 0;
      let releaseFirst;
      const firstGate = new Promise((r) => { releaseFirst = r; });
      hcReadImpl = async () => {
        readCount += 1;
        if (readCount === 1) {
          await firstGate;
          return { code: 0, stdout: 'first-stale-read' };
        }
        return { code: 0, stdout: `fresh-read-${readCount}` };
      };
      currentTarget = mkTarget(1001, 1001);
      ctrl.runTranscriptRefresh(view, cx, 'm/a', false);
      await new Promise((r) => setTimeout(r, 10));
      // Forced refresh during existing read
      ctrl.runTranscriptRefresh(view, cx, 'm/a', true);
      releaseFirst();
      await Promise.all(pendingTasks);
      await new Promise((r) => setTimeout(r, 15));
      await Promise.all(pendingTasks);
      assert.equal(readCount >= 2, true);
      assert.equal(view._readingAddrs.has('m/a'), false);
      assert.equal(view._pendingReadForce.has('m/a'), false);
      assert.match(view.transcripts.get('m/a')?.raw || '', /^fresh-read-/);
      // Additional refresh still works cleanly (no permanent lock)
      const beforeExtra = readCount;
      ctrl.runTranscriptRefresh(view, cx, 'm/a', false);
      await new Promise((r) => setTimeout(r, 15));
      await Promise.all(pendingTasks);
      assert.equal(readCount, beforeExtra + 1);
    }

    // 5. R7-02: Delayed 1800ms warm-up timer capturing obsolete PID 1001 MUST NOT resurrect c-1001 after PID 1002 replaces it
    {
      sharedMap.clear();
      const view = mkView();
      const pendingTasks = [];
      const timers = [];
      const cx = {
        notify: () => {},
        spawn: (fn) => { pendingTasks.push(fn(cx)); },
        timer: { after: (_ms, cb) => timers.push(cb) },
      };
      const calls = [];
      hcReadImpl = async () => ({ code: 0, stdout: 'ok screen' });
      globalThis.__r6ProbeFn = async (t) => {
        calls.push(t.fgPid);
        return { provider: 'codex', convId: `c-${t.fgPid}`, turns: [{ role: 'user', text: `u-${t.fgPid}`, at: 't1' }], totalTurns: 1, hasMoreOlder: false };
      };
      const fourSessions = [
        { ...mkTarget(1001), address: 'm/a' },
        { ...mkTarget(3), address: 'm/b' },
        { ...mkTarget(4), address: 'm/c' },
        { ...mkTarget(5), address: 'm/d' },
      ];
      ctrl.runRoomRefresh(view, cx, fourSessions, false);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1001');
      assert.equal(timers.length, 1);

      // Normal replacement refresh updates m/a to PID 1002
      ctrl.runRoomRefresh(view, cx, [{ ...mkTarget(1002), address: 'm/a' }], false);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');

      // Fire delayed 1800ms warm-up timer captured with PID 1001 -> MUST NOT resurrect c-1001!
      timers[0](cx);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.equal(calls.filter((p) => p === 1001).length, 1);
    }

    // 6. R7-03: Cached ● READY │ codex screen from PID 1001 MUST be invalidated on PID 1002 replacement so WORKING stays working
    {
      sharedMap.clear();
      const view = mkView();
      const pendingTasks = [];
      const cx = { notify: () => {}, spawn: (fn) => { pendingTasks.push(fn(cx)); } };
      hcReadImpl = async () => ({ code: 0, stdout: 'Done earlier\n● READY │ codex' });
      let seenRawScreen = null;
      globalThis.__r6ProbeFn = async (t, rawScreen) => {
        seenRawScreen = rawScreen;
        return {
          provider: 'codex',
          convId: `c-${t.fgPid}`,
          agentState: 'WORKING',
          turnSettled: false,
          turns: [{ role: 'user', text: `u-${t.fgPid}`, at: 't2' }],
          totalTurns: 1,
          hasMoreOlder: false,
        };
      };
      // Complete PID 1001 transcript refresh caching ● READY │ codex
      currentTarget = mkTarget(1001, 1001);
      ctrl.runTranscriptRefresh(view, cx, 'm/a', false);
      await Promise.all(pendingTasks);
      assert.match(view.transcripts.get('m/a')?.raw || '', /READY/);

      // Replace with PID 1002 and complete native refresh BEFORE any new screen read
      currentTarget = mkTarget(1002, 1002);
      ctrl.runNativeRefresh(view, cx, mkTarget(1002, 1002), false, true);
      await Promise.all(pendingTasks);
      assert.equal(seenRawScreen, '');
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.notEqual(sharedMap.get('chat-layout.resolved-status')?.['m/a']?.status, 'done');
    }

    // 7. R7-04: Cross-controller generation advance (runNativeRefresh during deferred room read) MUST NOT permanently lock _roomReading
    {
      sharedMap.clear();
      const view = mkView();
      const pendingTasks = [];
      const cx = { notify: () => {}, spawn: (fn) => { pendingTasks.push(fn(cx)); } };
      let roomReads = 0;
      let releaseRoomRead;
      const roomReadGate = new Promise((r) => { releaseRoomRead = r; });
      hcReadImpl = async () => {
        roomReads += 1;
        if (roomReads === 1) {
          await roomReadGate;
          return { code: 0, stdout: 'old-room-1001' };
        }
        return { code: 0, stdout: 'fresh-room-1002' };
      };
      globalThis.__r6ProbeFn = async (t) => ({
        provider: 'codex',
        convId: `c-${t.fgPid}`,
        turns: [{ role: 'user', text: `u-${t.fgPid}`, at: 't2' }],
        totalTurns: 1,
        hasMoreOlder: false,
      });
      // Start deferred room read for PID 1001
      ctrl.runRoomRefresh(view, cx, [mkTarget(1001)], true);
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(roomReads, 1);

      // Cross-controller runNativeRefresh advances generation to PID 1002
      currentTarget = mkTarget(1002, 1002);
      ctrl.runNativeRefresh(view, cx, mkTarget(1002, 1002), false, true);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');

      // Release obsolete PID 1001 room read -> MUST release _roomReading lock cleanly
      releaseRoomRead();
      await Promise.all(pendingTasks);
      assert.equal(view._roomReading.has('m/a'), false);

      // Subsequent forced room refresh for PID 1002 MUST execute (no orphaned lock!)
      ctrl.runRoomRefresh(view, cx, [mkTarget(1002)], true);
      await Promise.all(pendingTasks);
      assert.equal(roomReads, 2);
      assert.equal(view.transcripts.get('m/a')?.raw, 'fresh-room-1002');
    }

    // 8. R8-01: Delayed sendLiveKey 120ms callback with captured PID 1001 MUST NOT evict PID 1002 or restore PID 1001
    {
      sharedMap.clear();
      const { sendLiveKey } = await import(`../mods/chat-layout/lib/answer-dispatch.js?r8=${Date.now()}`);
      const view = mkView();
      const pendingTasks = [];
      const timers = [];
      const cx = {
        notify: () => {},
        spawn: (fn) => { pendingTasks.push(fn(cx)); },
        sleep: async () => {},
        timer: { after: (_ms, cb) => timers.push(cb) },
      };
      view.refreshTranscript = (rcx, addr, fs) => ctrl.runTranscriptRefresh(view, rcx, addr, fs);
      view.refreshNative = (rcx, tgt, fs, force) => ctrl.runNativeRefresh(view, rcx, tgt, fs, force);
      hcReadImpl = async () => ({ code: 0, stdout: 'ok' });
      globalThis.__r6ProbeFn = async (t) => (
        t.fgPid === 1001
          ? { provider: 'codex', convId: '', turns: [], probeFailed: true }
          : { provider: 'codex', convId: 'c-1002', turns: [{ role: 'user', text: 'u-1002', at: 't2' }], totalTurns: 1, hasMoreOlder: false }
      );

      // Establish PID 1001 and schedule delayed sendLiveKey callback
      currentTarget = mkTarget(1001, 1001);
      ctrl.runNativeRefresh(view, cx, mkTarget(1001, 1001), false, true);
      await Promise.all(pendingTasks);
      sendLiveKey(mkTarget(1001, 1001), ['Enter'], view, cx, { hc: async () => ({ code: 0, stdout: '' }), run: async () => ({ code: 0 }), notify: () => {} });
      await Promise.all(pendingTasks);
      assert.equal(timers.length, 1);

      // Replace with PID 1002 -> c-1002 loaded
      currentTarget = mkTarget(1002, 1002);
      ctrl.runNativeRefresh(view, cx, mkTarget(1002, 1002), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');

      // Fire delayed 120ms callback captured for PID 1001 -> c-1002 MUST remain intact!
      timers[0](cx);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.equal(view.nativeData.get('m/a')?.fgPid, '1002');
    }

    // 9. R8-02: Background (unfocused) PID 1001 transcript read MUST NOT overwrite PID 1002 room transcript or falsely mark done
    {
      sharedMap.clear();
      const view = mkView();
      const pendingTasks = [];
      const cx = { notify: () => {}, spawn: (fn) => { pendingTasks.push(fn(cx)); } };
      let readNum = 0;
      let releaseBg1001;
      const bg1001Gate = new Promise((r) => { releaseBg1001 = r; });
      hcReadImpl = async () => {
        readNum += 1;
        if (readNum === 1) {
          await bg1001Gate;
          return { code: 0, stdout: 'PID 1001 old\n● READY │ codex' };
        }
        return { code: 0, stdout: 'PID 1002 fresh running output' };
      };
      globalThis.__r6ProbeFn = async (t) => ({
        provider: 'codex',
        convId: `c-${t.fgPid}`,
        agentState: 'WORKING',
        turnSettled: false,
        turns: [{ role: 'user', text: `u-${t.fgPid}`, at: 't2' }],
        totalTurns: 1,
        hasMoreOlder: false,
      });

      // Focus is on DIFFERENT address 'm/other' while background transcript read starts for 'm/a' (PID 1001)
      currentTarget = { ...mkTarget(999, 999), address: 'm/other' };
      ctrl.runTranscriptRefresh(view, cx, 'm/a', false);
      await new Promise((r) => setTimeout(r, 10));

      // PID 1002 replaces 'm/a' via room refresh -> fresh transcript + c-1002 stored
      ctrl.runRoomRefresh(view, cx, [mkTarget(1002, 1002)], true);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.equal(view.transcripts.get('m/a')?.raw, 'PID 1002 fresh running output');

      // Release deferred unfocused PID 1001 background read -> MUST be discarded!
      releaseBg1001();
      await Promise.all(pendingTasks);
      assert.equal(view.transcripts.get('m/a')?.raw, 'PID 1002 fresh running output');

      // Subsequent PID 1002 native refresh MUST NOT see stale READY screen or publish 'done'
      currentTarget = mkTarget(1002, 1002);
      ctrl.runNativeRefresh(view, cx, mkTarget(1002, 1002), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.notEqual(sharedMap.get('chat-layout.resolved-status')?.['m/a']?.status, 'done');
    }

    // 10. R9-01: Legitimate foreground PID returns (1001 -> 0 -> 1001 and 1001 -> 1002 -> 1001) MUST resume polling cleanly
    {
      sharedMap.clear();
      const view = mkView();
      const pendingTasks = [];
      const cx = { notify: () => {}, spawn: (fn) => { pendingTasks.push(fn(cx)); } };
      const polledPids = [];
      globalThis.__r6ProbeFn = async (t) => {
        polledPids.push(t.fgPid);
        return {
          provider: 'codex',
          convId: `c-${t.fgPid}`,
          turns: [{ role: 'user', text: `u-${t.fgPid}`, at: `t${t.seq}` }],
          totalTurns: 1,
          hasMoreOlder: false,
        };
      };
      // 1001 -> 0 -> 1001
      ctrl.runNativeRefresh(view, cx, mkTarget(1001, 1), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1001');
      ctrl.runNativeRefresh(view, cx, mkTarget(0, 2), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-0');
      ctrl.runNativeRefresh(view, cx, mkTarget(1001, 3), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1001');
      // 1001 -> 1002 -> 1001
      ctrl.runNativeRefresh(view, cx, mkTarget(1002, 4), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      ctrl.runNativeRefresh(view, cx, mkTarget(1001, 5), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1001');
      assert.deepEqual(polledPids, [1001, 0, 1001, 1002, 1001]);
    }

    // 11. R9-02: sendRoomMessage 500ms callback with captured PID 1001 sessions MUST NOT overwrite PID 1002
    {
      sharedMap.clear();
      const { sendRoomMessage } = await import(`../mods/chat-layout/lib/room-actions.js?r9=${Date.now()}`);
      const view = mkView();
      view.draft = 'hi team';
      view.roomDefaultTargetAddr = 'm/a';
      const pendingTasks = [];
      const timers = [];
      const cx = {
        notify: () => {},
        spawn: (fn) => { pendingTasks.push(fn(cx)); },
        timer: { after: (ms, cb) => { if (ms === 500) timers.push(cb); } },
      };
      const capturedSessions = [{ ...mkTarget(1001, 1001), name: 'codex', displayName: 'codex' }];
      hcReadImpl = async () => ({ code: 0, stdout: 'room screen' });
      globalThis.__r6ProbeFn = async (t) => (
        t.fgPid === 1001
          ? { provider: 'codex', convId: '', turns: [], probeFailed: true }
          : { provider: 'codex', convId: 'c-1002', turns: [{ role: 'user', text: 'u-1002', at: 't2' }], totalTurns: 1, hasMoreOlder: false }
      );
      // Seed PID 1001 and send room message (arms 500ms callback closing over capturedSessions)
      ctrl.runNativeRefresh(view, cx, mkTarget(1001, 1001), false, true);
      await Promise.all(pendingTasks);
      sendRoomMessage(
        view,
        { address: 'room://sp1', spaceId: 'sp1', isRoom: true },
        capturedSessions,
        new Map(),
        cx,
        {
          hc: async () => ({ code: 0, stdout: '' }),
          uploadAndSend: async () => ({ ok: true }),
          notify: () => {},
          nowHHMM: () => '10:10',
          refreshRoom: (tCx, force) => ctrl.runRoomRefresh(view, tCx, capturedSessions, force),
        },
      );
      await Promise.all(pendingTasks);
      assert.equal(timers.length, 1);

      // Replace with PID 1002 -> c-1002 loaded
      ctrl.runNativeRefresh(view, cx, mkTarget(1002, 1002), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');

      // Fire delayed 500ms room-send callback -> MUST NOT overwrite c-1002 with failed PID 1001!
      timers[0](cx);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.equal(view.nativeData.get('m/a')?.fgPid, '1002');
    }

    // 12. R9-03: dispatchPlan captures generation BEFORE first await so PID 1002 arriving mid-submit is NOT evicted by 140ms callback
    {
      sharedMap.clear();
      const { dispatchPlan } = await import(`../mods/chat-layout/lib/answer-dispatch.js?r9d=${Date.now()}`);
      const view = mkView();
      const pendingTasks = [];
      const timers = [];
      const cx = {
        notify: () => {},
        spawn: (fn) => { pendingTasks.push(fn(cx)); },
        sleep: async () => {},
        timer: { after: (_ms, cb) => timers.push(cb) },
      };
      view.refreshTranscript = (rcx, addr, fs) => ctrl.runTranscriptRefresh(view, rcx, addr, fs);
      view.refreshNative = (rcx, tgt, fs, force) => ctrl.runNativeRefresh(view, rcx, tgt, fs, force);
      let releaseSubmit;
      const submitGate = new Promise((r) => { releaseSubmit = r; });
      globalThis.__r6ProbeFn = async (t) => ({
        provider: 'codex',
        convId: `c-${t.fgPid || 0}`,
        turns: [{ role: 'user', text: `u-${t.fgPid || 0}`, at: 't2' }],
        totalTurns: 1,
        hasMoreOlder: false,
      });

      // Start dispatchPlan with initially missing PID (0)
      const initTarget = mkTarget(0, 1);
      dispatchPlan(
        initTarget,
        { mode: 'text', text: 'yes' },
        null,
        view,
        cx,
        {
          hc: async () => { await submitGate; return { code: 0, stdout: '' }; },
          run: async () => ({ code: 0 }),
          notify: () => {},
        },
      );
      await new Promise((r) => setTimeout(r, 10));

      // Replacement PID 1002 arrives and loads c-1002 while dispatchPlan is still awaiting
      const beforeReplace = pendingTasks.length;
      currentTarget = mkTarget(1002, 2);
      ctrl.runNativeRefresh(view, cx, mkTarget(1002, 2), false, true);
      await Promise.all(pendingTasks.slice(beforeReplace));
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');

      // Finish dispatchPlan and fire its 140ms & 750ms callbacks -> MUST NOT evict c-1002!
      releaseSubmit();
      await Promise.all(pendingTasks);
      assert.equal(timers.length, 2);
      for (const cb of timers) cb(cx);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.equal(view.nativeData.get('m/a')?.fgPid, '1002');

      // Subsequent forced PID 1002 refresh still works cleanly
      ctrl.runNativeRefresh(view, cx, mkTarget(1002, 3), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
    }

    // 13. R10-01: Delayed 450ms message-send, 400ms slash-command, and 650ms inspector callbacks MUST NOT roll back PID 1002 -> PID 1001
    {
      sharedMap.clear();
      const { runSendMessage } = await import(`../mods/chat-layout/lib/composer-actions.js?r10=${Date.now()}`);
      const { runSlashSend } = await import(`../mods/chat-layout/lib/slash-actions.js?r10=${Date.now()}`);
      const { createDelayedRefreshGuard } = await import(`../mods/chat-layout/lib/target-gen.js?r10=${Date.now()}`);
      const view = mkView();
      view.sent = new Map();
      view.attachments = [];
      view.nextMsgId = 1;
      view.ta = { value: () => 'hello world', set_value: () => {} };
      view.draft = 'hello world';
      const pendingTasks = [];
      const timers = [];
      const cx = {
        notify: () => {},
        spawn: (fn) => { pendingTasks.push(fn(cx)); },
        sleep: async () => {},
        timer: { after: (ms, cb) => timers.push({ ms, cb }) },
      };
      view.refreshTranscript = (rcx, addr, fs) => ctrl.runTranscriptRefresh(view, rcx, addr, fs);
      view.refreshNative = (rcx, tgt, fs, force) => ctrl.runNativeRefresh(view, rcx, tgt, fs, force);
      hcReadImpl = async () => ({ code: 0, stdout: 'ok' });
      const calls = [];
      globalThis.__r6ProbeFn = async (t) => {
        calls.push(t.fgPid);
        return { provider: 'codex', convId: `c-${t.fgPid}`, turns: [{ role: 'user', text: `u-${t.fgPid}`, at: 't1' }], totalTurns: 1, hasMoreOlder: false };
      };

      // Seed PID 1001 and arm 450ms send + 400ms slash + 650ms inspector timers
      currentTarget = mkTarget(1001, 1);
      ctrl.runNativeRefresh(view, cx, mkTarget(1001, 1), false, true);
      await Promise.all(pendingTasks);
      runSendMessage(view, mkTarget(1001, 1), cx, {});
      runSlashSend(view, 'status', mkTarget(1001, 1), cx);
      const inspGuard = createDelayedRefreshGuard(view, mkTarget(1001, 1));
      timers.push({ ms: 650, cb: (rcx) => inspGuard(rcx, { transcript: false, native: true, nativeScroll: false }) });
      await Promise.all(pendingTasks);

      // Replace with PID 1002 -> c-1002 active
      currentTarget = mkTarget(1002, 2);
      ctrl.runNativeRefresh(view, cx, mkTarget(1002, 2), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      const callsBefore = calls.length;

      // Fire all delayed 450ms/400ms/650ms timers -> MUST NOT roll back to PID 1001!
      for (const { ms, cb } of timers) {
        if (ms <= 1000) cb(cx);
      }
      await Promise.all(pendingTasks);
      assert.equal(calls.length, callsBefore);
      assert.equal(view.nativeData.get('m/a')?.convId, 'c-1002');
      assert.equal(view.nativeData.get('m/a')?.fgPid, '1002');
    }

    // 14. R10-02: refreshTranscript itself discovering PID 1002 inside dispatchPlan/sendLiveKey MUST block subsequent captured-PID-1001 refreshNative
    {
      sharedMap.clear();
      const { sendLiveKey } = await import(`../mods/chat-layout/lib/answer-dispatch.js?r10b=${Date.now()}`);
      const view = mkView();
      const pendingTasks = [];
      const timers = [];
      const cx = {
        notify: () => {},
        spawn: (fn) => { pendingTasks.push(fn(cx)); },
        sleep: async () => {},
        timer: { after: (_ms, cb) => timers.push(cb) },
      };
      view.refreshTranscript = (rcx, addr, fs) => ctrl.runTranscriptRefresh(view, rcx, addr, fs);
      view.refreshNative = (rcx, tgt, fs, force) => ctrl.runNativeRefresh(view, rcx, tgt, fs, force);
      hcReadImpl = async () => ({ code: 0, stdout: 'pid 1002 live screen' });
      const calls = [];
      globalThis.__r6ProbeFn = async (t) => {
        calls.push(t.fgPid);
        return { provider: 'codex', convId: `c-${t.fgPid}`, turns: [{ role: 'user', text: `u-${t.fgPid}`, at: 't1' }], totalTurns: 1, hasMoreOlder: false };
      };

      // Seed PID 1001, schedule sendLiveKey 120ms timer
      currentTarget = mkTarget(1001, 1);
      ctrl.runNativeRefresh(view, cx, mkTarget(1001, 1), false, true);
      await Promise.all(pendingTasks);
      sendLiveKey(mkTarget(1001, 1), ['Enter'], view, cx, { hc: async () => ({ code: 0, stdout: '' }), run: async () => ({ code: 0 }), notify: () => {} });
      await Promise.all(pendingTasks);
      assert.equal(timers.length, 1);

      // Process switches to PID 1002 silently (no prior refresh yet; refreshTranscript inside timer will be the FIRST to discover PID 1002!)
      currentTarget = mkTarget(1002, 2);
      timers[0](cx);
      await Promise.all(pendingTasks);

      // Captured PID 1001 MUST NOT have been re-probed after refreshTranscript discovered PID 1002!
      assert.equal(calls.filter((p) => p === 1001).length, 1);
      assert.equal(view.nativeData.get('m/a')?.fgPid === '1002' || !view.nativeData.has('m/a'), true);
    }

    // 15. R11-01: Two-view actual inspector insp-mode-btn click + focus away + PID 1002 in view2 MUST NOT re-probe PID 1001 or roll back shared title
    {
      sharedMap.clear();
      const clicks = new Map();
      globalThis.__r6MakeEl = () => {
        let curId = '';
        const el = new Proxy({}, {
          get: (_t, prop) => (...args) => {
            if (prop === 'id') curId = String(args[0] || '');
            if (prop === 'on_click' && curId) clicks.set(curId, args[0]);
            if (prop === 'when' && args[0] && typeof args[1] === 'function') args[1](el);
            return el;
          },
        });
        return el;
      };
      let liveTermList = [{ address: 'm/a', state: 'live', fgPid: 1001, foreground: { pid: 1001 }, provider: 'codex', status: 'working' }];
      globalThis.__r6TestHerdr.terminals = () => liveTermList;
      globalThis.__r6TestHerdr.hc = async () => ({ code: 0, stdout: 'screen' });
      const { renderStatusInspector } = await import(`../mods/chat-layout/ui/inspector.js?r11=${Date.now()}`);
      const view1 = mkView();
      const view2 = mkView();
      let focus1 = mkTarget(1001, 1);
      let focus2 = mkTarget(1002, 2);
      view1.ownTarget = () => focus1;
      view2.ownTarget = () => focus2;
      view1.refreshTranscript = (rcx, addr, fs) => ctrl.runTranscriptRefresh(view1, rcx, addr, fs);
      view1.refreshNative = (rcx, tgt, fs, force) => ctrl.runNativeRefresh(view1, rcx, tgt, fs, force);
      view2.refreshTranscript = (rcx, addr, fs) => ctrl.runTranscriptRefresh(view2, rcx, addr, fs);
      view2.refreshNative = (rcx, tgt, fs, force) => ctrl.runNativeRefresh(view2, rcx, tgt, fs, force);
      const pendingTasks = [];
      const timers = [];
      const cx = {
        notify: () => {},
        stop_propagation: () => {},
        spawn: (fn) => { pendingTasks.push(fn(cx)); },
        sleep: async () => {},
        timer: { after: (ms, cb) => timers.push({ ms, cb }) },
      };
      const calls = [];
      globalThis.__r6ProbeFn = async (t) => {
        calls.push(t.fgPid);
        return {
          provider: 'codex',
          convId: `c-${t.fgPid}`,
          convTitle: t.fgPid === 1001 ? 'Previous project discussion' : 'New project discussion',
          model: 'gpt-6.3-astra',
          cycleMode: 'accept-edits',
          turns: [{ role: 'user', text: `u-${t.fgPid}`, at: 't1' }],
          totalTurns: 1,
          hasMoreOlder: false,
        };
      };

      // Seed view1 with PID 1001 and render real inspector to capture insp-mode-btn click handler
      ctrl.runNativeRefresh(view1, cx, mkTarget(1001, 1), false, true);
      await Promise.all(pendingTasks);
      view1.statusBarWidth = 900;
      renderStatusInspector({
        view: view1,
        cx,
        target: mkTarget(1001, 1),
        provider: 'codex',
        nativeState: view1.nativeData.get('m/a'),
        t: {
          foreground: '#ffffff', muted: '#888888', dim: '#666666', raised: '#222222',
          hover: '#333333', border: '#333333', surface: '#111111', chrome: '#111111',
          accent: '#4488ff', green: '#22c55e', yellow: '#eab308', red: '#ef4444',
        },
      });
      assert.equal(typeof clicks.get('insp-mode-btn'), 'function');
      // Click actual insp-mode-btn on view1 -> arms 120ms sendLiveKey + 650ms inspector timers
      clicks.get('insp-mode-btn')({}, cx);
      await Promise.all(pendingTasks);
      assert.equal(timers.some((x) => x.ms === 650), true);

      // Switch focus away in view1, replace live terminal with PID 1002, and refresh PID 1002 in view2
      focus1 = { ...mkTarget(999, 999), address: 'm/other' };
      liveTermList = [{ address: 'm/a', state: 'live', fgPid: 1002, foreground: { pid: 1002 }, provider: 'codex', status: 'working' }];
      ctrl.runNativeRefresh(view2, cx, mkTarget(1002, 2), false, true);
      await Promise.all(pendingTasks);
      assert.equal(view2.nativeData.get('m/a')?.convId, 'c-1002');
      assert.equal(sharedMap.get('chat-layout.session-titles')?.['m/a'], 'New project discussion');
      const callsBefore = calls.length;

      // Fire view1's delayed 120ms & 650ms timers -> MUST NOT re-probe PID 1001 or overwrite shared title!
      for (const { cb } of timers) cb(cx);
      await Promise.all(pendingTasks);
      assert.equal(calls.length, callsBefore);
      assert.equal(view2.nativeData.get('m/a')?.convId, 'c-1002');
      assert.equal(sharedMap.get('chat-layout.session-titles')?.['m/a'], 'New project discussion');

      // 16. R12-02: Dropped PID (foreground.pid: 0 with no fgPid) and same-PID provider change MUST fail closed on insp-mode-btn & runNativeRefresh
      {
        const runModeCase = async (mutatedLiveTerm) => {
          clicks.clear();
          timers.length = 0;
          pendingTasks.length = 0;
          const v = mkView();
          let foc = mkTarget(1001, 1);
          v.ownTarget = () => foc;
          v.refreshTranscript = (rcx, addr, fs) => ctrl.runTranscriptRefresh(v, rcx, addr, fs);
          v.refreshNative = (rcx, tgt, fs, force) => ctrl.runNativeRefresh(v, rcx, tgt, fs, force);
          liveTermList = [{ address: 'm/a', state: 'live', fgPid: 1001, foreground: { pid: 1001 }, provider: 'codex', status: 'working' }];
          ctrl.runNativeRefresh(v, cx, mkTarget(1001, 1), false, true);
          await Promise.all(pendingTasks);
          v.statusBarWidth = 900;
          renderStatusInspector({
            view: v, cx, target: mkTarget(1001, 1), provider: 'codex', nativeState: v.nativeData.get('m/a'),
            t: { foreground: '#ffffff', muted: '#888888', dim: '#666666', raised: '#222222', hover: '#333333', border: '#333333', surface: '#111111', chrome: '#111111', accent: '#4488ff', green: '#22c55e', yellow: '#eab308', red: '#ef4444' },
          });
          clicks.get('insp-mode-btn')({}, cx);
          await Promise.all(pendingTasks);
          foc = { ...mkTarget(999, 999), address: 'm/other' };
          liveTermList = [mutatedLiveTerm];
          const before = calls.length;
          for (const { cb } of timers) cb(cx);
          await Promise.all(pendingTasks);
          assert.equal(calls.length, before);
          // Direct runNativeRefresh with stale target against dropped-PID or provider-changed live terminal MUST also abort!
          ctrl.runNativeRefresh(v, cx, mkTarget(1001, 1), false, true);
          await Promise.all(pendingTasks);
          assert.equal(calls.length, before);
        };
        // Dropped PID: live terminal reports only foreground.pid: 0 (no fgPid)
        await runModeCase({ address: 'm/a', state: 'live', foreground: { pid: 0 }, provider: 'codex', status: 'idle' });
        // Same-PID explicit provider change: codex -> claude
        await runModeCase({ address: 'm/a', state: 'live', fgPid: 1001, foreground: { pid: 1001 }, provider: 'claude', status: 'working' });
        // R13-02: Raw herdr terminal record with agent + status.app (no .provider / .tmAgent / .statusApp)
        await runModeCase({ address: 'm/a', state: 'live', fgPid: 1001, foreground: { pid: 1001 }, agent: 'claude', status: { app: 'claude', state: 'working' } });
      }

      // 17. R12-01 + R13-01: Deferred in-flight PID 1001 probe (including queued native + forced transcript refreshes after terminal disappears!) MUST NOT resurrect or roll back PID 1002
      {
        sharedMap.clear();
        pendingTasks.length = 0;
        const v1 = mkView();
        const v2 = mkView();
        v1.ownTarget = () => mkTarget(1001, 1);
        v2.ownTarget = () => mkTarget(1002, 2);
        liveTermList = [{ address: 'm/a', state: 'live', fgPid: 1001, foreground: { pid: 1001 }, provider: 'codex', status: 'working' }];
        let releaseNative1001;
        const gateNative1001 = new Promise((r) => { releaseNative1001 = r; });
        const origProbe = globalThis.__r6ProbeFn;
        const probeSeq = [];
        globalThis.__r6ProbeFn = async (t) => {
          probeSeq.push(t.fgPid);
          if (t.fgPid === 1001) await gateNative1001;
          return {
            provider: 'codex',
            convId: `c-${t.fgPid}`,
            convTitle: t.fgPid === 1001 ? 'Previous project discussion' : 'New project discussion',
            model: 'gpt-6.3-astra',
            cycleMode: 'accept-edits',
            turns: [{ role: 'user', text: t.fgPid === 1001 ? 'Old duty task' : 'New duty task', at: 't1' }],
            totalTurns: 1,
            hasMoreOlder: false,
          };
        };
        // Start deferred PID 1001 native probe in view1 AND queue a trailing forced refresh on view1
        ctrl.runNativeRefresh(v1, cx, mkTarget(1001, 1), false, true);
        ctrl.runNativeRefresh(v1, cx, mkTarget(1001, 1), true, true);
        // Replace live terminal with PID 1002, refresh in view2, then make terminal disappear completely ([])
        liveTermList = [{ address: 'm/a', state: 'live', fgPid: 1002, foreground: { pid: 1002 }, provider: 'codex', status: 'working' }];
        ctrl.runNativeRefresh(v2, cx, mkTarget(1002, 2), false, true);
        await Promise.all(pendingTasks.slice(1));
        assert.equal(v2.nativeData.get('m/a')?.convId, 'c-1002');
        assert.equal(sharedMap.get('chat-layout.session-titles')?.['m/a'], 'New project discussion');
        liveTermList = [];
        // Release view1's stale in-flight PID 1001 probe -> queued refresh MUST be discarded (no resurrection!)
        releaseNative1001();
        await Promise.all(pendingTasks);
        assert.deepEqual(probeSeq, [1001, 1002]);
        assert.equal(v1.nativeData.get('m/a'), undefined);
        assert.equal(sharedMap.get('chat-layout.session-titles')?.['m/a'], 'New project discussion');

        // R13-01 transcript path: queued pendingForce transcript read MUST NOT resurrect after terminal disappears
        pendingTasks.length = 0;
        const tv1 = mkView();
        tv1.ownTarget = () => mkTarget(1001, 1);
        tv1.refreshNative = (rcx, tgt, fs, force) => ctrl.runNativeRefresh(tv1, rcx, tgt, fs, force);
        liveTermList = [{ address: 'm/a', state: 'live', fgPid: 1001, foreground: { pid: 1001 }, provider: 'codex', status: 'working' }];
        let releaseRead1001;
        const gateRead1001 = new Promise((r) => { releaseRead1001 = r; });
        const origHcRead = globalThis.__r6TestHerdr.hc;
        let readCalls = 0;
        globalThis.__r6TestHerdr.hc = async () => {
          readCalls += 1;
          if (readCalls === 1) await gateRead1001;
          return { code: 0, stdout: 'stale screen 1001' };
        };
        ctrl.runTranscriptRefresh(tv1, cx, 'm/a', false);
        ctrl.runTranscriptRefresh(tv1, cx, 'm/a', true); // queues pendingForce
        liveTermList = []; // terminal disappears!
        releaseRead1001();
        await Promise.all(pendingTasks);
        assert.equal(readCalls, 1);
        assert.deepEqual(probeSeq, [1001, 1002]);
        assert.equal(sharedMap.get('chat-layout.session-titles')?.['m/a'], 'New project discussion');
        globalThis.__r6TestHerdr.hc = origHcRead;

        // Same deferred in-flight replacement test on room refresh path (shared session duty protection)
        sharedMap.clear();
        pendingTasks.length = 0;
        const r1 = mkView();
        const r2 = mkView();
        liveTermList = [{ address: 'm/a', state: 'live', fgPid: 1001, foreground: { pid: 1001 }, provider: 'codex', status: 'working' }];
        let releaseRoom1001;
        const gateRoom1001 = new Promise((r) => { releaseRoom1001 = r; });
        globalThis.__r6ProbeFn = async (t) => {
          if (t.fgPid === 1001) await gateRoom1001;
          return {
            provider: 'codex',
            convId: `c-${t.fgPid}`,
            convTitle: t.fgPid === 1001 ? 'Old room duty' : 'New room duty',
            turns: [{ role: 'user', text: t.fgPid === 1001 ? 'Old room work' : 'New room work', at: 't1' }],
            totalTurns: 1,
            hasMoreOlder: false,
          };
        };
        ctrl.runRoomRefresh(r1, cx, [mkTarget(1001, 1)], true);
        // Yield once so r1 completes hc read and enters deferred probeProvider
        await new Promise((r) => setTimeout(r, 15));
        liveTermList = [{ address: 'm/a', state: 'live', fgPid: 1002, foreground: { pid: 1002 }, provider: 'codex', status: 'working' }];
        ctrl.runRoomRefresh(r2, cx, [mkTarget(1002, 2)], true);
        await Promise.all(pendingTasks.slice(1));
        const dutyBefore = sharedMap.get('chat-layout.session-duties')?.['m/a'];
        assert.ok(dutyBefore);
        assert.equal(r2.nativeData.get('m/a')?.convId, 'c-1002');
        releaseRoom1001();
        await Promise.all(pendingTasks);
        assert.equal(r1.nativeData.get('m/a'), undefined);
        assert.deepEqual(sharedMap.get('chat-layout.session-duties')?.['m/a'], dutyBefore);
        globalThis.__r6ProbeFn = origProbe;
      }

      // 18. R14-01: Production detectProvider prioritizes structured provider identity (agent/status.app) over free-text titles mentioning other providers
      {
        const { detectProvider: realDetectProvider } = await import(`../mods/chat-layout/providers/index.js?real=${Date.now()}`);
        assert.equal(realDetectProvider({ agent: 'omo', status: { app: 'omo', state: 'working' }, title: 'Review Codex integration' }), 'omo');
        assert.equal(realDetectProvider({ program: { key: 'claude' }, title: 'Compare Antigravity and Codex' }), 'claude');
        assert.equal(realDetectProvider({ title: 'Review Codex integration' }), 'codex');

        sharedMap.clear();
        pendingTasks.length = 0;
        globalThis.__r6DetectProvider = realDetectProvider;
        const origProbe = globalThis.__r6ProbeFn;
        try {
          const v1 = mkView();
          const v2 = mkView();
          const codexTarget = { address: 'm/a', fgPid: 1001, foreground: { pid: 1001 }, agent: 'codex', status: { app: 'codex', state: 'working' }, title: 'Codex session', seq: 1 };
          const omoTarget = { address: 'm/a', fgPid: 1001, foreground: { pid: 1001 }, agent: 'omo', status: { app: 'omo', state: 'working' }, title: 'Review Codex integration', seq: 2 };
          v1.ownTarget = () => codexTarget;
          v2.ownTarget = () => omoTarget;
          liveTermList = [{ ...codexTarget, state: 'live' }];
          let releaseCodex;
          const gateCodex = new Promise((r) => { releaseCodex = r; });
          globalThis.__r6ProbeFn = async (t) => {
            const p = realDetectProvider(t);
            if (p === 'codex') await gateCodex;
            return {
              provider: p,
              convId: `c-${p}`,
              convTitle: p === 'codex' ? 'Previous project discussion' : 'New project discussion',
              turns: [{ role: 'user', text: p === 'codex' ? 'Old Codex task' : 'New OmO task', at: 't1' }],
              totalTurns: 1,
              hasMoreOlder: false,
            };
          };
          ctrl.runNativeRefresh(v1, cx, codexTarget, false, true);
          liveTermList = [{ ...omoTarget, state: 'live' }];
          ctrl.runNativeRefresh(v2, cx, omoTarget, false, true);
          await Promise.all(pendingTasks.slice(1));
          const dutyAfterOmo = sharedMap.get('chat-layout.session-duties')?.['m/a'];
          assert.equal(v2.nativeData.get('m/a')?.convId, 'c-omo');
          assert.equal(sharedMap.get('chat-layout.session-titles')?.['m/a'], 'New project discussion');
          assert.ok(dutyAfterOmo);
          releaseCodex();
          await Promise.all(pendingTasks);
          assert.equal(v1.nativeData.get('m/a'), undefined);
          assert.equal(sharedMap.get('chat-layout.session-titles')?.['m/a'], 'New project discussion');
          assert.deepEqual(sharedMap.get('chat-layout.session-duties')?.['m/a'], dutyAfterOmo);

          // 19. R15-01: Positive controller-level parity tests across production describeSubTerminal + detectProvider + live identity validation
          const { describeSubTerminal } = await import(`../mods/chat-layout/lib/channels.js?r15=${Date.now()}`);
          const origHc = globalThis.__r6TestHerdr.hc;
          const positiveCases = [
            { tm: { address: 'm/p1', state: 'live', foreground: { pid: 2001 }, template: 'antigravity', title: 'Review Codex integration' }, want: 'agy' },
            { tm: { address: 'm/p2', state: 'live', foreground: { pid: 2002 }, template: 'agy', title: 'Review Codex integration' }, want: 'agy' },
            { tm: { address: 'm/p3', state: 'live', foreground: { pid: 2003 }, agent: 'omo', status: { app: 'omo', state: 'working' }, template: 'codex', title: 'Review Codex integration' }, want: 'omo' },
            { tm: { address: 'm/p4', state: 'live', foreground: { pid: 2004 }, agent: 'omo', status: { app: 'omo', state: 'working' }, title: 'Review Codex integration' }, want: 'omo' },
            // R16-01: Documented terminals() contract with report.app, plain-string status, and generic program.key='agent'
            { tm: { address: 'm/p5', state: 'live', foreground: { pid: 2005 }, report: { app: 'omo' }, status: 'working', program: { key: 'agent' }, title: 'Review Codex integration' }, want: 'omo' },
          ];
          for (const { tm, want } of positiveCases) {
            const described = describeSubTerminal(tm, { spaceName: 'ws', spaceId: 'sp-1', cwd: '/tmp' });
            assert.equal(realDetectProvider(described), want);
            assert.equal(realDetectProvider(tm), want);
            let probeCount = 0, readCount = 0;
            pendingTasks.length = 0;
            const pv = mkView();
            pv.ownTarget = () => described;
            pv.refreshNative = (rcx, tgt, fs, force) => ctrl.runNativeRefresh(pv, rcx, tgt, fs, force);
            liveTermList = [tm];
            globalThis.__r6TestHerdr.hc = async () => { readCount += 1; return { code: 0, stdout: `screen-${tm.address}` }; };
            globalThis.__r6ProbeFn = async () => {
              probeCount += 1;
              return { provider: want, convId: `conv-${tm.address}`, convTitle: `Title ${want}`, turns: [{ role: 'user', text: 'hi', at: 't1' }], totalTurns: 1, hasMoreOlder: false };
            };
            ctrl.runTranscriptRefresh(pv, cx, tm.address, true);
            await Promise.all(pendingTasks);
            assert.equal(readCount, 1, `${tm.address} should dispatch transcript read`);
            assert.equal(probeCount, 1, `${tm.address} should dispatch native probe`);
            assert.equal(pv.nativeData.get(tm.address)?.convId, `conv-${tm.address}`);
          }

          // R16-01 deferred cross-view replacement: Codex -> documented report.app='omo' terminal MUST discard stale Codex probe
          sharedMap.clear();
          pendingTasks.length = 0;
          const rv1 = mkView();
          const rv2 = mkView();
          const rawCodexTm = { address: 'm/r16', state: 'live', foreground: { pid: 3001 }, report: { app: 'codex' }, status: 'working', program: { key: 'agent' }, title: 'Codex session' };
          const rawOmoTm = { address: 'm/r16', state: 'live', foreground: { pid: 3001 }, report: { app: 'omo' }, status: 'working', program: { key: 'agent' }, title: 'Review Codex integration' };
          const descCodex = describeSubTerminal(rawCodexTm, { spaceName: 'ws', spaceId: 'sp-1', cwd: '/tmp' });
          const descOmo = describeSubTerminal(rawOmoTm, { spaceName: 'ws', spaceId: 'sp-1', cwd: '/tmp' });
          rv1.ownTarget = () => descCodex;
          rv2.ownTarget = () => descOmo;
          rv2.refreshNative = (rcx, tgt, fs, force) => ctrl.runNativeRefresh(rv2, rcx, tgt, fs, force);
          liveTermList = [rawCodexTm];
          let releaseR16Codex;
          const gateR16Codex = new Promise((r) => { releaseR16Codex = r; });
          const r16Probes = [];
          globalThis.__r6TestHerdr.hc = async () => ({ code: 0, stdout: 'omo screen r16' });
          globalThis.__r6ProbeFn = async (t) => {
            const p = realDetectProvider(t);
            r16Probes.push(p);
            if (p === 'codex') await gateR16Codex;
            return {
              provider: p,
              convId: `c-r16-${p}`,
              convTitle: p === 'codex' ? 'Previous conversation' : 'New conversation',
              turns: [{ role: 'user', text: p === 'codex' ? 'Previous work' : 'New work', at: 't1' }],
              totalTurns: 1,
              hasMoreOlder: false,
            };
          };
          ctrl.runNativeRefresh(rv1, cx, descCodex, false, true);
          liveTermList = [rawOmoTm];
          ctrl.runTranscriptRefresh(rv2, cx, 'm/r16', true);
          await Promise.all(pendingTasks.slice(1));
          const r16DutyBefore = sharedMap.get('chat-layout.session-duties')?.['m/r16'];
          assert.equal(rv2.nativeData.get('m/r16')?.convId, 'c-r16-omo');
          assert.equal(sharedMap.get('chat-layout.session-titles')?.['m/r16'], 'New conversation');
          assert.ok(r16DutyBefore);
          releaseR16Codex();
          await Promise.all(pendingTasks);
          assert.deepEqual(r16Probes, ['codex', 'omo']);
          assert.equal(rv1.nativeData.get('m/r16'), undefined);
          assert.equal(sharedMap.get('chat-layout.session-titles')?.['m/r16'], 'New conversation');
          assert.deepEqual(sharedMap.get('chat-layout.session-duties')?.['m/r16'], r16DutyBefore);
          globalThis.__r6TestHerdr.hc = origHc;
        } finally {
          delete globalThis.__r6DetectProvider;
          globalThis.__r6ProbeFn = origProbe;
        }
      }
      delete globalThis.__r6MakeEl;
      globalThis.__r6TestHerdr.terminals = () => [];
    }
  } finally {
    hooks.deregister();
    delete globalThis.__r6TestHerdr;
    delete globalThis.__r6ProbeFn;
    delete globalThis.__r6DetectProvider;
  }
});
