import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  getDoriSummonTurnsSWR,
  getSharedInspectorSWR,
  getTopBarSnapSWR,
  getTopQuickStripSWR,
  invalidateTopBarSnap,
  prepareInspectorMeta,
} from '../mods/chat-layout/lib/render-swr.js';
import { getCachedArtifactReviewStatus, ARTIFACT_REVIEW_STATUS_KEY } from '../mods/chat-layout/lib/artifact-review.js';
import { extractMagicKeywords, tokenizeRainbowLines } from '../mods/chat-layout/lib/keyword-highlight.js';
import { computeTopBarChrome } from '../mods/chat-layout/lib/overview-state.js';

const MOD_DIR = fileURLToPath(new URL('../mods/chat-layout/', import.meta.url));

const makeTimerCx = () => {
  const timers = [];
  let notifyCount = 0;
  const cx = {
    notify: () => { notifyCount += 1; },
    timer: { after: (_ms, fn) => { timers.push(fn); } },
  };
  return {
    cx,
    timers,
    get notifies() { return notifyCount; },
    flush: () => { while (timers.length) timers.shift()(cx); },
  };
};

test('getTopBarSnapSWR avoids sync IPC in live render, refreshes via timer, and computes sync in checking()', () => {
  let layoutCalls = 0, settingsCalls = 0, termCalls = 0;
  let sbHidden = false, errCount = 0;
  const sharedMap = {
    layout: 'chat',
    'chat-layout:errors': { errorCount: 0 },
  };
  const deps = {
    layout: () => { layoutCalls += 1; return { id: 'root', children: [{ id: 'sidebar', hidden: sbHidden }] }; },
    settings: () => { settingsCalls += 1; return { theme: 'tokyo-night', zoom: 1 }; },
    shared: (k) => (k === 'chat-layout:errors' ? { errorCount: errCount } : sharedMap[k]),
    terminals: () => { termCalls += 1; return []; },
    appWindow: () => ({ platform: 'linux', buttons: true, maximized: false }),
    findNode: (tree, id) => tree?.children?.find((c) => c.id === id) || null,
    isRightPanelOpen: () => false,
    computeTopBarChrome,
    buildDoriHcSessionsState: () => ({ counts: { blockedCount: 0, workingCount: 0 } }),
    keys: {
      APPEARANCE_KEY: 'ap', DORI_HC_KEY: 'dhc', INSPECTOR_DATA_KEY: 'insp',
      UPDATE_STATE_KEY: 'upd', WINDOW_WIDTH_KEY: 'ww', FEED_MAIN_VIEW_KEY: 'fmv',
      NOTIFICATIONS_KEY: 'ntf', SOUNDS_KEY: 'snd', ERRORS_SHARED_KEY: 'chat-layout:errors',
    },
    checking: () => false,
    ttlMs: 350,
  };

  const view = {};
  const tcx = makeTimerCx();
  const cold = getTopBarSnapSWR(view, tcx.cx, deps);
  assert.equal(layoutCalls, 0);
  assert.equal(settingsCalls, 0);
  assert.equal(termCalls, 0);
  assert.equal(cold.currentTheme, 'theme');
  assert.equal(tcx.timers.length, 1);

  tcx.flush();
  assert.equal(layoutCalls, 1);
  assert.equal(settingsCalls, 1);
  assert.equal(tcx.notifies, 1);
  const warm = getTopBarSnapSWR(view, tcx.cx, deps);
  assert.equal(warm.currentTheme, 'tokyo-night');
  assert.equal(warm.sidebarHidden, false);

  // Invalidate without state change -> refreshes in background, suppresses redundant notify.
  invalidateTopBarSnap(view);
  getTopBarSnapSWR(view, tcx.cx, deps);
  tcx.flush();
  assert.equal(layoutCalls, 2);
  assert.equal(tcx.notifies, 1);

  // Invalidate with state change -> notifies once.
  sbHidden = true; errCount = 2;
  invalidateTopBarSnap(view);
  getTopBarSnapSWR(view, tcx.cx, deps);
  tcx.flush();
  assert.equal(tcx.notifies, 2);
  const updated = getTopBarSnapSWR(view, tcx.cx, deps);
  assert.equal(updated.sidebarHidden, true);
  assert.equal(updated.errCount, 2);

  // checking() mode computes synchronously.
  const checkRes = getTopBarSnapSWR({}, tcx.cx, { ...deps, checking: () => true });
  assert.equal(checkRes.currentTheme, 'tokyo-night');
  assert.equal(checkRes.errCount, 2);
});

test('getTopQuickStripSWR defers buildChannelItems, groupSessionsByMachine, and setShared out of render', () => {
  let buildChanCalls = 0, groupCalls = 0, setSharedCalls = 0;
  const view = {};
  const tcx = makeTimerCx();
  const entriesOut = [{ id: 'e1', kind: 'session', label: 'Session A', status: 'idle', active: true, live: { address: 't1' } }];
  const deps = {
    getHerdrSnapSWR: () => ({ snap: { allSpaces: [], allPanes: [], allAgents: [], liveTerminals: [], machineList: [], channel: null }, doriInfo: null, doriHcData: null }),
    herdrSnapCache: {},
    agents: () => [], panes: () => [], spaces: () => [], terminals: () => [], machines: () => [],
    shared: () => null,
    setShared: () => { setSharedCalls += 1; },
    focused: () => ({ terminal: 't1' }),
    doriInfoKey: 'di', doriHcKey: 'dhc', doriFeedKey: 'df', targetKey: 'tk', pinnedKey: 'pk', topQuickEntriesKey: 'tq',
    collectHidden: () => new Set(),
    buildChannelItems: () => { buildChanCalls += 1; return { allItems: [] }; },
    makeDoriTarget: () => null,
    isDoriAddress: () => false,
    resolveTargetItem: () => null,
    groupSessionsByMachine: () => { groupCalls += 1; return []; },
    resolvePinnedRows: () => [],
    buildTopQuickEntries: () => entriesOut,
    checking: () => false,
    ttlMs: 600,
  };

  const cold = getTopQuickStripSWR(view, tcx.cx, deps);
  assert.deepEqual(cold, []);
  assert.equal(buildChanCalls, 0);
  assert.equal(groupCalls, 0);
  assert.equal(setSharedCalls, 0);
  assert.equal(tcx.timers.length, 1);

  tcx.flush();
  assert.equal(buildChanCalls, 1);
  assert.equal(groupCalls, 1);
  assert.equal(setSharedCalls, 1);
  assert.equal(tcx.notifies, 1);
  const warm = getTopQuickStripSWR(view, tcx.cx, deps);
  assert.equal(warm.length, 1);
  assert.equal(warm[0].id, 'e1');
});

test('getSharedInspectorSWR, prepareInspectorMeta, and getDoriSummonTurnsSWR avoid sync render reads and no-op notifies', () => {
  const view = {};
  const tcx = makeTimerCx();
  let readCount = 0;
  let curInsp = { address: 't1', provider: 'agy', model: 'Gemini Neon', ctxPct: 35, quotas: [] };

  const r0 = getSharedInspectorSWR(view, 't1', tcx.cx, () => { readCount += 1; return curInsp; }, { checking: () => false, ttlMs: 1200 });
  assert.equal(r0, null);
  assert.equal(readCount, 0);
  tcx.flush();
  assert.equal(readCount, 1);
  assert.equal(tcx.notifies, 1);
  assert.equal(getSharedInspectorSWR(view, 't1', tcx.cx, () => { readCount += 1; return curInsp; }, { checking: () => false, ttlMs: 1200 })?.model, 'Gemini Neon');

  // Force TTL expiry with identical payload -> no extra notify.
  view._inspSwr.at = 0;
  getSharedInspectorSWR(view, 't1', tcx.cx, () => { readCount += 1; return { ...curInsp }; }, { checking: () => false, ttlMs: 1200 });
  tcx.flush();
  assert.equal(readCount, 2);
  assert.equal(tcx.notifies, 1);

  // prepareInspectorMeta memoizes per st reference.
  let prefCalls = 0;
  const st = { model: 'Gemini Neon', cycleMode: 'direct', quotas: [] };
  const m1 = prepareInspectorMeta(view, st, { isTerminalBar: false, overrideDedupe: null, resolvePrefs: () => { prefCalls += 1; return { show_ctx: true }; }, filterQuotas: (q) => q, sanitizeText: (s) => s });
  const m2 = prepareInspectorMeta(view, st, { isTerminalBar: false, overrideDedupe: null, resolvePrefs: () => { prefCalls += 1; return { show_ctx: true }; }, filterQuotas: (q) => q, sanitizeText: (s) => s });
  assert.strictEqual(m1, m2);
  assert.equal(prefCalls, 1);

  // getDoriSummonTurnsSWR defers reads out of bf-turns.
  let sumReads = 0;
  const s0 = getDoriSummonTurnsSWR(view, 't1', 0, tcx.cx, () => { sumReads += 1; return [{ id: 's1', text: 'hi' }]; }, { checking: () => false });
  assert.deepEqual(s0, []);
  assert.equal(sumReads, 0);
  tcx.flush();
  assert.equal(sumReads, 1);
  assert.equal(tcx.notifies, 2);
  assert.equal(getDoriSummonTurnsSWR(view, 't1', 0, tcx.cx, () => { sumReads += 1; return []; }, { checking: () => false }).length, 1);
});

test('getCachedArtifactReviewStatus caches shared reads across multiple artifacts in a render', () => {
  const view = {};
  let reads = 0;
  const fakeShared = (key) => {
    if (key === ARTIFACT_REVIEW_STATUS_KEY) {
      reads += 1;
      return { 't1|/tmp/a.md': { status: 'approved', mtime: 10 }, 't1|/tmp/b.md': { status: 'rejected', mtime: 20 } };
    }
    return null;
  };
  assert.equal(getCachedArtifactReviewStatus(view, 't1', '/tmp/a.md', fakeShared, 10), 'approved');
  assert.equal(getCachedArtifactReviewStatus(view, 't1', '/tmp/b.md', fakeShared, 20), 'rejected');
  assert.equal(reads, 1);
});

test('keyword-highlight fast-paths plain prose and caches repeated lookups', () => {
  assert.deepEqual(extractMagicKeywords('plain sentence with no triggers at all'), []);
  assert.equal(tokenizeRainbowLines('plain sentence with no triggers at all'), null);
  const h1 = extractMagicKeywords('run ulw $frontend now');
  const h2 = extractMagicKeywords('run ulw $frontend now');
  assert.strictEqual(h1, h2);
  assert.equal(h1.length, 2);
  const l1 = tokenizeRainbowLines('run ulw now\nsecond plain line');
  const l2 = tokenizeRainbowLines('run ulw now\nsecond plain line');
  assert.strictEqual(l1, l2);
  assert.equal(l1.length, 2);
  assert.deepEqual(l1[1], [{ type: 'plain', text: 'second plain line' }]);
});

test('render-stage and topbar source guards prevent regression to sync IPC in render(top)', async () => {
  const mainJs = await fs.readFile(`${MOD_DIR}main.js`, 'utf8');
  assert.match(mainJs, /if \(role === 'top'\) \{ markRenderStage\(role, 'render-top'\); return renderTopBar/);

  const topbarJs = await fs.readFile(`${MOD_DIR}ui/topbar.js`, 'utf8');
  const renderTopBody = topbarJs.slice(topbarJs.indexOf('export const renderTopBar'), topbarJs.indexOf('export const renderSwitcher'));
  assert.match(renderTopBody, /getTopBarSnapSWR\(/);
  assert.doesNotMatch(renderTopBody, /getSessionTitle\(/);
  assert.doesNotMatch(renderTopBody, /terminals\(\)/);

  const stripJs = await fs.readFile(`${MOD_DIR}ui/topbar-strip.js`, 'utf8');
  const stripBody = stripJs.slice(stripJs.indexOf('export const renderTopQuickStrip'));
  assert.match(stripBody, /getTopQuickStripSWR\(/);
  assert.doesNotMatch(stripBody, /setShared\(TOP_QUICK_ENTRIES_KEY/);
});
