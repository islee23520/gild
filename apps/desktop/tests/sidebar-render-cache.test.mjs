import assert from 'node:assert/strict';
import test from 'node:test';
import { describeAgent } from '../mods/chat-layout/lib/channels.js';
import { resolveSessionPersona } from '../mods/chat-layout/lib/personas.js';
import { formatSessionDisplayLabel } from '../mods/chat-layout/lib/session-title.js';
import {
  EMPTY_COMPOSER_MENUS,
  ROOM_VISIBLE_INIT,
  ROOM_WARM_INITIAL,
  ROOM_WARM_MID,
  isComposerMenuIdle,
  resolveAgentPersonaMemo,
  resolveComposerMenuMemo,
  resolveRoomRenderLimit,
  resolveSharedRevMemo,
  resolveSidebarDoriFeedMemo,
  resolveSidebarDoriThreadsMemo,
  resolveSidebarMachinesMemo,
  resolveSidebarModelsMemo,
  resolveSidebarStateMemo,
} from '../mods/chat-layout/lib/sidebar-render-cache.js';
import { slimDoriAgentRoomForShared, slimDoriTurnsForShared } from '../mods/chat-layout/lib/shared-slim.js';
import { setRightSidebarToolTerminal } from '../mods/chat-layout/lib/workspace-tools.js';
import { buildProjectRoomFeed } from '../mods/chat-layout/lib/project-room.js';
import { prunePendingSentEntries } from '../mods/chat-layout/lib/transcript.js';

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

test('resolveSidebarStateMemo and resolveSidebarDoriFeedMemo invalidate immediately on rev bump (0ms lag) while skipping reads when rev unchanged', () => {
  const view = {};
  let reads = 0;
  let normalizes = 0;
  let stateObj = { viewMode: 'projects', archived: [{ key: 'k1', kind: 'item', id: '1' }], spaceOrder: ['s1'] };
  const readState = () => { reads += 1; return JSON.parse(JSON.stringify(stateObj)); };
  const norm = (raw) => { normalizes += 1; return raw; };

  const s1 = resolveSidebarStateMemo(view, readState, norm, 1000, 101);
  const s2 = resolveSidebarStateMemo(view, readState, norm, 9999, 101);
  assert.equal(s1, s2);
  assert.equal(reads, 1);

  // Even 5ms later, a rev bump forces immediate refresh (zero UX lag on archive/reorder)
  stateObj = { ...stateObj, spaceOrder: ['s2', 's1'] };
  const s3 = resolveSidebarStateMemo(view, readState, norm, 1005, 102);
  assert.notEqual(s3, s1);
  assert.deepEqual(s3.sidebarState.spaceOrder, ['s2', 's1']);
  assert.equal(reads, 2);
  assert.equal(normalizes, 2);

  let feedReads = 0;
  let feedVal = { updatedAt: '1' };
  const f1 = resolveSidebarDoriFeedMemo(view, () => { feedReads += 1; return feedVal; }, 5000, 201);
  const f2 = resolveSidebarDoriFeedMemo(view, () => { feedReads += 1; return feedVal; }, 9999, 201);
  assert.equal(f1, f2);
  assert.equal(feedReads, 1);
  feedVal = { updatedAt: '2' };
  const f3 = resolveSidebarDoriFeedMemo(view, () => { feedReads += 1; return feedVal; }, 5010, 202);
  assert.equal(f3.updatedAt, '2');
  assert.equal(feedReads, 2);
});

test('resolveRoomRenderLimit auto-warms 4 -> 10 -> 16 across two ticks and respects manual expansion', () => {
  const view = {};
  const scheduled = [];
  let notified = 0;
  const cx = { timer: { after: (ms, fn) => { scheduled.push({ ms, fn }); } }, notify: () => { notified += 1; } };
  assert.equal(resolveRoomRenderLimit(view, 'room://sp-1', 40, cx), ROOM_WARM_INITIAL);
  assert.equal(scheduled.length, 1);
  scheduled.shift().fn(cx);
  assert.equal(notified, 1);
  assert.equal(resolveRoomRenderLimit(view, 'room://sp-1', 40, cx), ROOM_WARM_MID);
  assert.equal(scheduled.length, 1);
  scheduled.shift().fn(cx);
  assert.equal(notified, 2);
  assert.equal(resolveRoomRenderLimit(view, 'room://sp-1', 40, cx), ROOM_VISIBLE_INIT);

  view.turnLimits = new Map([['room://sp-1', 40]]);
  assert.equal(resolveRoomRenderLimit(view, 'room://sp-1', 40, cx), 40);
});

import {
  ARTIFACT_PREVIEW_INIT,
  ARTIFACT_PREVIEW_WARM,
  expandArtifactBody,
  resolveProgressiveArtifactSlice,
  sliceArtifactBody,
} from '../mods/chat-layout/lib/feed-window.js';
import { parseRenderedBlocks } from '../mods/chat-layout/lib/markdown-blocks.js';

test('resolveProgressiveArtifactSlice renders 12KB on frame 1 and auto-expands up to 36KB without manual clicks', () => {
  const view = {};
  const mediumDoc = '```md\n' + 'line of artifact content\n'.repeat(1000) + '```'; // ~25KB (< 36KB)
  let timerFn = null;
  const cx = { timer: { after: (_ms, fn) => { timerFn = fn; } }, notify: () => {} };
  const s1 = resolveProgressiveArtifactSlice(view, 'art-med', mediumDoc, cx);
  assert.equal(s1.truncated, true);
  assert.ok(s1.shownChars <= ARTIFACT_PREVIEW_INIT + 8);
  assert.ok(s1.text.endsWith('```'));

  timerFn(cx);
  const s2 = resolveProgressiveArtifactSlice(view, 'art-med', mediumDoc, cx);
  assert.equal(s2.truncated, false, '25KB doc should auto-expand completely without requiring user click');

  const hugeDoc = 'x'.repeat(50000);
  const view2 = {};
  const h1 = resolveProgressiveArtifactSlice(view2, 'art-huge', hugeDoc, null);
  assert.equal(h1.truncated, true);
  assert.equal(h1.shownChars, ARTIFACT_PREVIEW_WARM);
  expandArtifactBody(view2, 'art-huge', hugeDoc.length);
  assert.equal(sliceArtifactBody(view2, 'art-huge', hugeDoc, ARTIFACT_PREVIEW_WARM).truncated, false);
});

test('prunePendingSentEntries drops reflected messages from sentMap while preserving errors and active sends', () => {
  const sentMap = new Map([[
    't1',
    [
      { id: 1, status: 'sent', text: 'already reflected prompt', sentAt: 1000 },
      { id: 2, status: 'sending', text: 'in flight', sentAt: 5000 },
      { id: 3, status: 'error', text: 'failed send', sentAt: 1000 },
    ],
  ]]);
  const turns = [{ role: 'user', text: 'already   reflected\nprompt' }];
  const pending = prunePendingSentEntries(sentMap, 't1', turns, '', 6000);
  assert.deepEqual(pending.map((x) => x.id), [2, 3]);
  assert.deepEqual(sentMap.get('t1').map((x) => x.id), [2, 3]);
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

test('resolveSharedRevMemo, resolveAgentPersonaMemo, and resolveSidebarMachinesMemo skip redundant work with 0ms rev invalidation', () => {
  const view = {};
  let reads = 0;
  let val = { byAddress: { t1: { displayName: 'Nova' } } };
  const p1 = resolveSharedRevMemo(view, 'personas', () => { reads += 1; return val; }, 10, 1500, 1000);
  const p2 = resolveSharedRevMemo(view, 'personas', () => { reads += 1; return val; }, 10, 1500, 9999);
  assert.equal(p1, p2);
  assert.equal(reads, 1);
  val = { byAddress: { t1: { displayName: 'Sora' } } };
  const p3 = resolveSharedRevMemo(view, 'personas', () => { reads += 1; return val; }, 11, 1500, 1005);
  assert.equal(p3, val);
  assert.equal(reads, 2);

  let resolved = 0;
  const resolveFn = (s, store) => { resolved += 1; return { name: store.byAddress[s.address]?.displayName || s.name }; };
  const item = { address: 't1', spaceName: 'gild', detail: 'dev', agent: { program: { key: 'agy' } } };
  const dMap = {};
  const a1 = resolveAgentPersonaMemo(view, item, p1, dMap, resolveFn);
  const a2 = resolveAgentPersonaMemo(view, item, p1, dMap, resolveFn);
  assert.equal(a1, a2);
  assert.equal(resolved, 1);
  const a3 = resolveAgentPersonaMemo(view, item, p3, dMap, resolveFn);
  assert.equal(a3.name, 'Sora');
  assert.equal(resolved, 2);

  // Priority model items store tab name on item.agent.tab_name; ensure resolveAgentPersonaMemo forwards it as tabLabel.
  let seenTabLabel = '';
  resolveAgentPersonaMemo(
    view,
    { address: 't2', spaceName: 'gild', detail: 'agy', agent: { tab_name: '우측 리사이즈', program: { key: 'agy' } } },
    p1,
    dMap,
    (s) => { seenTabLabel = s.tabLabel; return { displayName: s.tabLabel || s.name }; },
  );
  assert.equal(seenTabLabel, '우측 리사이즈');

  // Cross-tab naming parity: custom pane_name + runtime title produce identical display labels in Spaces vs Priority,
  // and tab_name renames invalidate resolveSidebarModelsMemo immediately within TTL.
  const space = { id: 'sp-1', name: 'gild', active: true };
  const pane = { pane: 'p-1', space: 'sp-1', tab: 'tab-1', terminal: 't5', cwd: '/repo/gild' };
  const agent = {
    address: 't5', space: 'sp-1', space_name: 'gild', pane: 'p-1', tab: 'tab-1', tab_index: 1,
    pane_name: 'QA Review', tab_name: '', title: 'Running checks', status: 'working',
    program: { key: 'agy', name: 'Antigravity', agent: true },
  };
  const live = [{ address: 't5', state: 'live', status: 'working', title: 'Running checks', program: agent.program }];
  const sbView = {};
  const sbModel1 = resolveSidebarModelsMemo(sbView, {
    allAgents: [agent], allPanes: [pane], liveTerminals: live, spaceList: [space], machineList: [],
    pins: [], activeTab: 'priority', now: 1000,
  });
  const priItem = sbModel1.agentsModel.groups.flatMap((g) => g.items)[0];
  const spSess = describeAgent(agent, new Map([['p-1', pane]]));
  const spPersona = resolveAgentPersonaMemo({}, {
    address: spSess.address, spaceName: spSess.spaceName, detail: spSess.name, tabLabel: spSess.tabLabel, title: spSess.title, agent: spSess,
  }, { byAddress: {} }, {}, resolveSessionPersona);
  const priPersona = resolveAgentPersonaMemo({}, priItem, { byAddress: {} }, {}, resolveSessionPersona);
  assert.equal(formatSessionDisplayLabel(spSess, spPersona), formatSessionDisplayLabel({ ...agent, name: agent.pane_name, tabLabel: '' }, priPersona));
  assert.equal(priPersona.displayName, 'QA Review');

  const renamed = { ...agent, tab_name: 'Renamed Tab' };
  const sbModel2 = resolveSidebarModelsMemo(sbView, {
    allAgents: [renamed], allPanes: [pane], liveTerminals: live, spaceList: [space], machineList: [],
    pins: [], activeTab: 'priority', now: 1200,
  });
  assert.notEqual(sbModel2, sbModel1);
  const priItem2 = sbModel2.agentsModel.groups.flatMap((g) => g.items)[0];
  const priPersona2 = resolveAgentPersonaMemo({}, priItem2, { byAddress: {} }, {}, resolveSessionPersona);
  assert.equal(priPersona2.displayName, 'Renamed Tab');

  // Missing tab_name AND missing tab_index still match across Spaces and Priority (never 'tab #undefined').
  const noIdxAgent = { ...agent, tab_index: undefined };
  const spNoIdx = describeAgent(noIdxAgent, new Map([['p-1', pane]]));
  assert.equal(spNoIdx.tabLabel, 'tab #1');
  const spNoIdxPersona = resolveAgentPersonaMemo({}, {
    address: spNoIdx.address, spaceName: spNoIdx.spaceName, detail: spNoIdx.name, tabLabel: spNoIdx.tabLabel, title: spNoIdx.title, agent: spNoIdx,
  }, { byAddress: {} }, {}, resolveSessionPersona);
  assert.equal(formatSessionDisplayLabel(spNoIdx, spNoIdxPersona), 'QA Review');

  let mReads = 0;
  const m1 = resolveSidebarMachinesMemo(view, () => { mReads += 1; return [{ name: 'host-a' }]; }, 2000, 1500);
  const m2 = resolveSidebarMachinesMemo(view, () => { mReads += 1; return [{ name: 'host-b' }]; }, 3000, 1500);
  assert.equal(m1, m2);
  assert.equal(mReads, 1);
});

test('setRightSidebarToolTerminal short-circuits without cloning when unchanged, and slimDori helpers cap payloads', () => {
  const tree = {
    type: 'row',
    children: [{ id: 'artifact-pane', type: 'block', content: { mod: 'chat-layout', props: { role: 'artifact-sidebar' } } }],
  };
  assert.equal(setRightSidebarToolTerminal(tree, ''), null);
  const withTerm = setRightSidebarToolTerminal(tree, 't9');
  assert.equal(withTerm.children[0].type, 'column');
  assert.equal(setRightSidebarToolTerminal(withTerm, 't9'), null);

  const turns = slimDoriTurnsForShared([{ source: 'slack', external: true, text: 'ok', threadRootText: 'a'.repeat(500), replyRef: { preview: 'b'.repeat(300) } }]);
  assert.ok(turns[0].threadRootText.length <= 160);
  assert.ok(turns[0].replyRef.preview.length <= 120);

  const ar = slimDoriAgentRoomForShared({ hasConfig: true, messages: Array.from({ length: 30 }, (_, i) => ({ id: i, text: 'm'.repeat(400) })) });
  assert.equal(ar.messages.length, 16);
  assert.ok(ar.messages[0].text.length <= 240);
});

test('buildProjectRoomFeed turn meta cache stays accurate when a turn mutates', () => {
  const turn = { role: 'agent', text: 'short hello', at: '2026-12-29T06:00:00Z' };
  const sessions = [{ address: 't1', status: 'idle' }];
  const nativeDataMap = new Map([['t1', { turns: [turn] }]]);
  const f1 = buildProjectRoomFeed({ sessions, nativeDataMap });
  assert.equal(f1.items[0].kind, 'chat');
  turn.text = '# Final Report\n- item 1\n- item 2\n- item 3';
  const f2 = buildProjectRoomFeed({ sessions, nativeDataMap });
  assert.equal(f2.items[0].kind, 'report');
  assert.equal(f2.items[0].title, 'Final Report');
});
