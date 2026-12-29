import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EMPTY_COMPOSER_MENUS,
  ROOM_VISIBLE_INIT,
  ROOM_WARM_INITIAL,
  isComposerMenuIdle,
  resolveComposerMenuMemo,
  resolveRoomRenderLimit,
  resolveSidebarDoriFeedMemo,
  resolveSidebarDoriThreadsMemo,
  resolveSidebarModelsMemo,
  resolveSidebarStateMemo,
} from '../mods/chat-layout/lib/sidebar-render-cache.js';

test('resolveSidebarModelsMemo reuses cached spaces/agents models within TTL and invalidates on state change', () => {
  const view = {};
  const base = {
    activeTab: 'spaces',
    machineList: [],
    spaceList: [{ id: 's1', name: 'gild', active: true }],
    allPanes: [{ pane: 'p1', space: 's1', terminal: 't1' }],
    liveTerminals: [{ address: 't1', state: 'live', status: 'idle', agent: 'agy' }],
    allAgents: [{ address: 't1', space: 's1', pane: 'p1', status: 'idle', program: { name: 'agy', agent: true } }],
    paneMap: new Map([['p1', { pane: 'p1', space: 's1', terminal: 't1' }]]),
    hiddenAddrs: new Set(),
    spaceOrder: [],
    archivedSet: new Set(),
    pins: [],
    pinOverrides: null,
    query: '',
    changedMap: {},
    now: 1000,
  };
  const r1 = resolveSidebarModelsMemo(view, base);
  const r2 = resolveSidebarModelsMemo(view, { ...base, now: 1200 });
  assert.equal(r1, r2);

  // Status change invalidates immediately even within TTL
  const r3 = resolveSidebarModelsMemo(view, {
    ...base,
    allAgents: [{ address: 't1', space: 's1', pane: 'p1', status: 'working', program: { name: 'agy', agent: true } }],
    now: 1250,
  });
  assert.notEqual(r3, r2);
  assert.equal(r3.chatAgents[0].status, 'working');
});

test('resolveSidebarDoriThreadsMemo caches across deserialized shared() clones via value signature', () => {
  const view = {};
  const base = {
    updatedAt: '14:55',
    turns: [{ role: 'user', at: '2026-12-29T05:55:00Z', source: 'slack', channel: 'C1', thread: '1.1', external: true, text: 'hi' }],
    hc: { lanes: [{ key: 'lane-1', status: 'open', thread: 'slack:C1/1.1', updatedAt: '2026-12-29T05:55:00Z' }] },
  };
  let calls = 0;
  const collect = () => { calls += 1; return [{ key: 'slack|C1|1.1' }]; };
  const attach = (ths) => ths;
  const a = resolveSidebarDoriThreadsMemo(view, JSON.parse(JSON.stringify(base)), 'host-a', collect, attach, (x) => x);
  const b = resolveSidebarDoriThreadsMemo(view, JSON.parse(JSON.stringify(base)), 'host-a', collect, attach, (x) => x);
  assert.equal(a, b);
  assert.equal(calls, 1);

  const updated = { ...base, updatedAt: '14:56', turns: [...base.turns, { role: 'agent', at: '2026-12-29T05:56:00Z', text: 'done' }] };
  const c = resolveSidebarDoriThreadsMemo(view, updated, 'host-a', collect, attach, (x) => x);
  assert.notEqual(c, b);
  assert.equal(calls, 2);
});

test('resolveSidebarStateMemo and resolveSidebarDoriFeedMemo throttle shared() deserialization within TTL', () => {
  const view = {};
  let reads = 0;
  let normalizes = 0;
  let stateObj = { viewMode: 'projects', archived: [{ key: 'k1', kind: 'item', id: '1' }], spaceOrder: ['s1'] };
  const readState = () => { reads += 1; return JSON.parse(JSON.stringify(stateObj)); };
  const norm = (raw) => { normalizes += 1; return raw; };

  const s1 = resolveSidebarStateMemo(view, readState, norm, 1000);
  const s2 = resolveSidebarStateMemo(view, readState, norm, 1300);
  assert.equal(s1, s2);
  assert.equal(reads, 1);
  assert.equal(normalizes, 1);

  const s3 = resolveSidebarStateMemo(view, readState, norm, 1700);
  assert.equal(s3, s1);
  assert.equal(reads, 2);
  assert.equal(normalizes, 1);

  stateObj = { ...stateObj, spaceOrder: ['s2', 's1'] };
  const s4 = resolveSidebarStateMemo(view, readState, norm, 2400);
  assert.notEqual(s4, s1);
  assert.equal(normalizes, 2);

  let feedReads = 0;
  const f1 = resolveSidebarDoriFeedMemo(view, () => { feedReads += 1; return { updatedAt: '1' }; }, 5000);
  const f2 = resolveSidebarDoriFeedMemo(view, () => { feedReads += 1; return { updatedAt: '2' }; }, 5500);
  assert.equal(f1, f2);
  assert.equal(feedReads, 1);
  const f3 = resolveSidebarDoriFeedMemo(view, () => { feedReads += 1; return { updatedAt: '2' }; }, 6300);
  assert.equal(f3.updatedAt, '2');
  assert.equal(feedReads, 2);
});

test('resolveRoomRenderLimit progressively warms large project rooms from 4 to 12 and respects manual expansion', () => {
  const view = {};
  let scheduledFn = null;
  let notified = 0;
  const cx = { timer: { after: (_ms, fn) => { scheduledFn = fn; } }, notify: () => { notified += 1; } };
  assert.equal(resolveRoomRenderLimit(view, 'room://sp-1', 40, cx), ROOM_WARM_INITIAL);
  assert.ok(typeof scheduledFn === 'function');
  scheduledFn(cx);
  assert.equal(notified, 1);
  assert.equal(resolveRoomRenderLimit(view, 'room://sp-1', 40, cx), ROOM_VISIBLE_INIT);

  view.turnLimits = new Map([['room://sp-1', 28]]);
  assert.equal(resolveRoomRenderLimit(view, 'room://sp-1', 40, cx), 28);
});

import {
  ARTIFACT_PREVIEW_INIT,
  expandArtifactBody,
  sliceArtifactBody,
} from '../mods/chat-layout/lib/feed-window.js';
import { parseRenderedBlocks } from '../mods/chat-layout/lib/markdown-blocks.js';

test('sliceArtifactBody progressively clips huge documents with balanced fences and expands cleanly', () => {
  const view = {};
  const huge = '```md\n' + 'line of artifact content\n'.repeat(800);
  const s1 = sliceArtifactBody(view, 'art-1', huge);
  assert.equal(s1.truncated, true);
  assert.ok(s1.shownChars <= ARTIFACT_PREVIEW_INIT + 8);
  assert.ok(s1.text.endsWith('```'));

  const nextCap = expandArtifactBody(view, 'art-1', huge.length);
  assert.ok(nextCap > ARTIFACT_PREVIEW_INIT);
  const s2 = sliceArtifactBody(view, 'art-1', huge);
  assert.equal(s2.truncated, false);
});

test('parseRenderedBlocks degrades overflow tables to lightweight code blocks after 6 tables once cell budget is exhausted', () => {
  const makeTbl = (n) => `| A | B | C | D |\n| --- | --- | --- | --- |\n` + Array.from({ length: 12 }, (_, i) => `| r${n}-${i} | v1 | v2 | v3 |`).join('\n');
  const md = Array.from({ length: 8 }, (_, i) => makeTbl(i + 1)).join('\n\n');
  const blocks = parseRenderedBlocks(md);
  assert.equal(blocks.filter((b) => b.type === 'table').length, 6);
  assert.equal(blocks.filter((b) => b.type === 'code' && b.lang === 'table').length, 2);
});

test('isComposerMenuIdle fast-paths empty drafts and resolveComposerMenuMemo caches open menu results', () => {
  assert.equal(isComposerMenuIdle({ draft: '' }), true);
  assert.equal(isComposerMenuIdle({ draft: '@' }), false);
  assert.equal(isComposerMenuIdle({ draft: '', slashManualOpen: true }), false);
  assert.equal(EMPTY_COMPOSER_MENUS.slashOpen, false);

  const view = {};
  let runs = 0;
  const v1 = resolveComposerMenuMemo(view, 'sig-a', () => ({ n: ++runs }), 2000);
  const v2 = resolveComposerMenuMemo(view, 'sig-a', () => ({ n: ++runs }), 2100);
  const v3 = resolveComposerMenuMemo(view, 'sig-b', () => ({ n: ++runs }), 2120);
  assert.equal(v1, v2);
  assert.equal(runs, 2);
  assert.equal(v3.n, 2);
});
