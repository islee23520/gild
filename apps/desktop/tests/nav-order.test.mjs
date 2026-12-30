import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  buildRenderedWorkspaceOrder,
  collectVisibleWorkspaceOrder,
  orderItemsByVisibleAgentOrder,
  pickNextWorkspaceTarget,
  pickWorkspaceTargetByIndex,
  resolveOrderedWorkspaceTargets,
  resolveVisibleTopTabTargets,
  serializeVisibleWorkspaceOrderKey,
} from '../mods/chat-layout/lib/nav-order.js';
import { buildComposerBindings, defaultShortcutMap, extractChatShortcuts } from '../mods/chat-layout/lib/shortcuts.js';
import { buildScrubTargets, collectVisibleSidebarAgentOrder } from '../mods/chat-layout/lib/sidebar-scrub.js';

test('collectVisibleWorkspaceOrder follows Agents tab visible agent order and Spaces tab machine order including unassigned HC sessions', () => {
  const spacesModel = {
    groups: [
      {
        id: '__local__',
        spaces: [
          { id: 'sp-b', space: { id: 'sp-b' }, cwd: '/work/b', primaryAgent: { address: 't2' } },
          { id: 'hc:t9', isUnassigned: true, isUnassignedAgent: true, unassignedAddress: 't9' },
        ],
      },
      {
        id: 'mac',
        spaces: [
          { id: 'sp-a', space: { id: 'sp-a' }, cwd: '/work/a', primaryAgent: { address: 'mac/t1' } },
        ],
      },
    ],
  };
  const agentsModel = {
    groups: [
      {
        id: 'pinned',
        items: [
          { address: 'mac/t1', spaceId: 'sp-a' },
          { address: 't9', spaceId: 'hc:t9' },
        ],
      },
      {
        id: 'all',
        items: [
          { address: 'mac/t1b', spaceId: 'sp-a' }, // duplicate workspace should not repeat
          { address: 't2', spaceId: 'sp-b' },
        ],
      },
    ],
  };

  const inSpacesTab = collectVisibleWorkspaceOrder({ activeTab: 'spaces', spacesModel, agentsModel });
  assert.deepEqual(
    inSpacesTab.map((e) => (e.kind === 'unassigned' ? `u:${e.address}` : `s:${e.spaceId}`)),
    ['s:sp-b', 'u:t9', 's:sp-a'],
  );

  const inAgentsTab = collectVisibleWorkspaceOrder({ activeTab: 'agents', spacesModel, agentsModel });
  assert.deepEqual(
    inAgentsTab.map((e) => (e.kind === 'unassigned' ? `u:${e.address}` : `s:${e.spaceId}`)),
    ['s:sp-a', 'u:t9', 's:sp-b'],
  );
});

test('resolveOrderedWorkspaceTargets and pickNextWorkspaceTarget step across visible workspaces and unassigned agents in order', () => {
  const spaceList = [{ id: 'sp-1' }, { id: 'sp-2' }, { id: 'sp-3' }];
  const liveTerminals = [
    { address: 't1', state: 'live', agent: 'claude' },
    { address: 't2', state: 'live', agent: 'codex' },
    { address: 't9', state: 'live', agent: 'antigravity', program: { name: 'antigravity', agent: true } },
  ];
  const visibleWorkspaceOrder = [
    { kind: 'space', spaceId: 'sp-2' },
    { kind: 'unassigned', address: 't9', isAgent: true },
    { kind: 'space', spaceId: 'sp-1' },
    { kind: 'space', spaceId: 'sp-stale' }, // dropped because not in spaceList
  ];

  const targets = resolveOrderedWorkspaceTargets({ visibleWorkspaceOrder, spaceList, liveTerminals });
  assert.deepEqual(
    targets.map((e) => (e.kind === 'unassigned' ? `u:${e.address}` : `s:${e.spaceId}`)),
    ['s:sp-2', 'u:t9', 's:sp-1'],
  );

  const n1 = pickNextWorkspaceTarget(targets, { currentTarget: { spaceId: 'sp-2', address: 't2' }, activeSpaceId: 'sp-2' }, 1);
  assert.equal(n1.kind, 'unassigned');
  assert.equal(n1.address, 't9');

  const n2 = pickNextWorkspaceTarget(targets, { currentTarget: { isUnassigned: true, address: 't9', spaceId: '' }, activeSpaceId: 'sp-2' }, 1);
  assert.equal(n2.kind, 'space');
  assert.equal(n2.spaceId, 'sp-1');

  const prev = pickNextWorkspaceTarget(targets, { currentTarget: { spaceId: 'sp-2', address: 't2' }, activeSpaceId: 'sp-2' }, -1);
  assert.equal(prev.kind, 'space');
  assert.equal(prev.spaceId, 'sp-1');
});

test('resolveOrderedWorkspaceTargets derives order from visibleAgentOrder when sidebar workspace order is not yet published', () => {
  const spaceList = [{ id: 'sp-1' }, { id: 'sp-2' }, { id: 'sp-3' }];
  const allAgents = [
    { address: 't1', space: 'sp-1' },
    { address: 't2', space: 'sp-2' },
  ];
  const liveTerminals = [
    { address: 't1', state: 'live' },
    { address: 't2', state: 'live' },
    { address: 't9', state: 'live', program: { name: 'codex', agent: true } },
  ];
  const targets = resolveOrderedWorkspaceTargets({
    visibleWorkspaceOrder: [],
    visibleAgentOrder: ['t9', 't2', 't1'],
    spaceList,
    allAgents,
    liveTerminals,
  });
  assert.deepEqual(
    targets.map((e) => (e.kind === 'unassigned' ? `u:${e.address}` : `s:${e.spaceId}`)),
    ['u:t9', 's:sp-2', 's:sp-1', 's:sp-3'],
  );
});

test('resolveVisibleTopTabTargets prioritizes multi-agent header tabs, then top-quick-strip when sidebar hidden, then visible agent order', () => {
  const sp = { id: 'sp-gild', name: 'gild' };
  const a1 = { address: 't1', spaceId: 'sp-gild', tabId: 'tb1', isAgent: true };
  const a2 = { address: 't2', spaceId: 'sp-gild', tabId: 'tb2', isAgent: true };
  const a3 = { address: 't3', spaceId: 'sp-other', tabId: 'tb3', isAgent: true };
  const unassignedTm = { address: 't9', state: 'live', name: 'solo', program: { name: 'antigravity', agent: true } };

  // 1) Multi-agent workspace -> [a1, a2] (no workspace-wide room:// timeline entry)
  const multi = resolveVisibleTopTabTargets({
    currentTarget: a1,
    activeSpaceObj: sp,
    sidebarHidden: false,
    roomSessions: [a1, a2],
    tabItems: [a1, a2],
    visibleAgentOrder: ['t3', 't9', 't1', 't2'],
    navigableAgents: [a1, a2, a3],
    liveTerminals: [unassignedTm],
  });
  assert.equal(multi.source, 'header-tabs');
  assert.deepEqual(
    multi.entries.map((e) => `${e.kind}:${e.address}`),
    ['item:t1', 'item:t2'],
  );

  // 2) Single-agent workspace + sidebar hidden -> top-quick-strip
  const quick = resolveVisibleTopTabTargets({
    currentTarget: a1,
    activeSpaceObj: sp,
    sidebarHidden: true,
    roomSessions: [a1],
    tabItems: [a1],
    topQuickEntries: [
      { id: 'top-quick-dori', kind: 'dori', target: { address: 'dori://local', isDori: true } },
      { id: 'top-quick-sp-gild', kind: 'space', live: sp, primaryItem: a1 },
    ],
    visibleAgentOrder: ['t3', 't1'],
    navigableAgents: [a1, a3],
  });
  assert.equal(quick.source, 'top-quick-strip');
  assert.deepEqual(quick.entries.map((e) => e.entry.id), ['top-quick-dori', 'top-quick-sp-gild']);

  // 3) Single-agent workspace or Direct Bot + sidebar visible -> visible-agents fallback (including unassigned HC agent)
  const fallback = resolveVisibleTopTabTargets({
    currentTarget: { address: 'dori://local', isDori: true },
    activeSpaceObj: sp,
    sidebarHidden: false,
    roomSessions: [a1, a2],
    tabItems: [a1, a2],
    visibleAgentOrder: ['t3', 't9', 't1'],
    navigableAgents: [a1, a3],
    liveTerminals: [unassignedTm],
  });
  assert.equal(fallback.source, 'visible-agents');
  assert.deepEqual(fallback.entries.map((e) => e.address), ['t3', 't9', 't1']);

  assert.deepEqual(
    orderItemsByVisibleAgentOrder([a1, a3], ['t3', 't1']).map((x) => x.address),
    ['t3', 't1'],
  );
});

test('keys.chat.json and buildComposerBindings map Ctrl+Shift+Up/Down & Ctrl+1..9 to visible space navigation and Alt+1..9 to tabs', () => {
  const keysDoc = JSON.parse(fs.readFileSync(new URL('../keys.chat.json', import.meta.url), 'utf8'));
  const chatKeys = keysDoc['layout:chat'];
  const composerBindings = buildComposerBindings(defaultShortcutMap(), { isMac: false, gen: 1 });
  assert.equal(chatKeys['ctrl-shift-up'], 'chat-layout.space-prev');
  assert.equal(chatKeys['ctrl-shift-down'], 'chat-layout.space-next');
  assert.ok(composerBindings.some((b) => b.keystroke === 'ctrl-shift-up' && b.action === 'chat_layout_space_prev'));
  assert.ok(composerBindings.some((b) => b.keystroke === 'ctrl-shift-down' && b.action === 'chat_layout_space_next'));
  assert.equal(composerBindings.some((b) => b.keystroke === 'ctrl-shift-down' && b.action === 'chat_layout_latest'), false);
  for (let n = 1; n <= 9; n += 1) {
    assert.equal(chatKeys[`ctrl-${n}`], `chat-layout.space-${n}`);
    assert.equal(chatKeys[`alt-${n}`], `chat-layout.tab-${n}`);
    assert.ok(
      composerBindings.some((b) => b.keystroke === `ctrl-${n}` && b.action === `chat_layout_space_${n}`),
      `missing composer binding for ctrl-${n}`,
    );
    assert.ok(
      composerBindings.some((b) => b.keystroke === `alt-${n}` && b.action === `chat_layout_tab_${n}`),
      `missing composer binding for alt-${n}`,
    );
  }

  // Visible merged workspace order: Ctrl+1..9 & Ctrl+Shift+Up/Down follow exact rendered sidebar order
  const rendered = buildRenderedWorkspaceOrder(
    [
      { primary: { id: 'sp-loc-gild', cwd: '/work/gild', primaryAgent: { address: 't1' } }, spaces: [{ id: 'sp-loc-gild' }, { id: 'sp-rem-gild' }] },
      { primary: { id: 'sp-alpha', cwd: '/work/alpha', primaryAgent: { address: 't2' } }, spaces: [{ id: 'sp-alpha' }] },
    ],
    [{ id: 'hc:t9', unassignedAddress: 't9', isUnassignedAgent: true }],
  );
  const resolved = resolveOrderedWorkspaceTargets({
    visibleWorkspaceOrder: rendered,
    spaceList: [{ id: 'sp-loc-gild' }, { id: 'sp-rem-gild' }, { id: 'sp-alpha' }],
    liveTerminals: [{ address: 't9', state: 'live', agent: 'codex' }],
  });
  assert.deepEqual(resolved.map((t) => t.id), ['sp-loc-gild', 'sp-alpha', 'hc:t9']);
  assert.equal(pickWorkspaceTargetByIndex(resolved, 1)?.spaceId, 'sp-loc-gild');
  assert.equal(pickWorkspaceTargetByIndex(resolved, 2)?.spaceId, 'sp-alpha');
  assert.equal(pickWorkspaceTargetByIndex(resolved, 3)?.address, 't9');
  assert.equal(pickWorkspaceTargetByIndex(resolved, 4), null);
  // Stepping from secondary machine space of merged workspace #1 advances to #2 (never stalls on #1)
  assert.equal(pickNextWorkspaceTarget(resolved, { currentTarget: { spaceId: 'sp-rem-gild' }, activeSpaceId: 'sp-rem-gild' }, 1)?.spaceId, 'sp-alpha');

  // Envelope handling: newly created unfiltered space appends, intentionally empty filtered search stays empty, and CWD changes bust serialized key
  const envAdded = resolveOrderedWorkspaceTargets({
    visibleWorkspaceOrder: { items: [{ kind: 'space', spaceId: 'sp-a' }], filtered: false, knownSpaceIds: ['sp-a'] },
    spaceList: [{ id: 'sp-a' }, { id: 'sp-b' }],
  });
  assert.deepEqual(envAdded.map((t) => t.spaceId), ['sp-a', 'sp-b'], 'newly created space must be appended before sidebar re-renders');
  const envEmptyFiltered = resolveOrderedWorkspaceTargets({
    visibleWorkspaceOrder: { items: [], filtered: true, knownSpaceIds: ['sp-a'] },
    spaceList: [{ id: 'sp-a' }],
  });
  assert.deepEqual(envEmptyFiltered, [], 'intentionally empty filtered search must NOT fall back to all spaces');
  assert.notEqual(
    serializeVisibleWorkspaceOrderKey([{ kind: 'space', spaceId: 'sp-a', cwd: '/work/one' }]),
    serializeVisibleWorkspaceOrderKey([{ kind: 'space', spaceId: 'sp-a', cwd: '/work/two' }]),
    'serializeVisibleWorkspaceOrderKey must include cwd',
  );

  // Priority tab navigation/scrub order matches blocked -> working -> done -> idle (excluding default-folded pri-idle)
  const priModel = {
    groups: [{ id: 'all', items: [{ address: 't-idle', spaceId: 'sp-idle', status: 'idle' }, { address: 't-blk', spaceId: 'sp-blk', status: 'blocked' }] }],
  };
  assert.deepEqual(collectVisibleSidebarAgentOrder({ activeTab: 'priority', agentsModel: priModel }), ['t-blk']);
  assert.deepEqual(collectVisibleWorkspaceOrder({ activeTab: 'priority', agentsModel: priModel }).map((e) => e.spaceId), ['sp-blk']);
  assert.deepEqual(collectVisibleSidebarAgentOrder({ activeTab: 'priority', agentsModel: priModel, collapsedMap: new Map([['herdr-ag:pri-idle', false]]) }), ['t-blk', 't-idle']);

  // Legacy composer-keys.json chat-layout.latest=['ctrl-shift-down'] auto-migrates so space-next owns ctrl-shift-down without collision
  const migrated = extractChatShortcuts(keysDoc, { 'chat-layout.latest': ['ctrl-shift-down'] });
  assert.deepEqual(migrated['chat-layout.latest'], ['ctrl-alt-down']);
  const migrBindings = buildComposerBindings(migrated, { isMac: false, gen: 1 });
  assert.equal(migrBindings.filter((b) => b.keystroke === 'ctrl-shift-down' && b.context === 'ChatLayoutComposer_1').length, 1);
  assert.equal(migrBindings.find((b) => b.keystroke === 'ctrl-shift-down')?.action, 'chat_layout_space_next');

  // Round 12 regressions: strict Priority order excludes collapsed items; buildScrubTargets resolves merged unassigned HC agents; hidden-only newly created space excluded; fixed vs custom chord uniqueness
  assert.deepEqual(orderItemsByVisibleAgentOrder([{ address: 'a' }, { address: 'b' }], { items: ['b'], strict: true }).map((x) => x.address), ['b']);
  assert.deepEqual(orderItemsByVisibleAgentOrder([{ address: 'a' }], { items: [], strict: true }), []);
  const scrub = buildScrubTargets({
    visibleOrder: ['t-unass'],
    chatAgents: [],
    agentsModel: { groups: [{ id: 'all', items: [{ address: 't-unass', agent: { address: 't-unass', space_name: 'HC', status: 'working' } }] }] },
  });
  assert.deepEqual(scrub.map((e) => e.address), ['t-unass']);
  const envHidNew = resolveOrderedWorkspaceTargets({
    visibleWorkspaceOrder: { items: [{ kind: 'space', spaceId: 'sp-a' }], filtered: false, knownSpaceIds: ['sp-a'] },
    spaceList: [{ id: 'sp-a', name: 'a' }, { id: 'sp-hid', name: 'wrap' }, { id: 'sp-empty', name: 'fresh' }],
    allPanes: [{ pane: 'p-h', space: 'sp-hid', terminal: 't-hid' }],
    liveTerminals: [{ address: 't-hid', state: 'live', name: 'codex-revie-123456' }],
    hiddenAddrs: new Set(['t-hid']),
  });
  assert.deepEqual(envHidNew.map((t) => t.spaceId), ['sp-a', 'sp-empty'], 'hidden-only new space excluded while genuinely empty space kept');
  const clashBindings = buildComposerBindings({ ...defaultShortcutMap(), 'chat-layout.resume': ['ctrl-1'] }, { isMac: false, gen: 1 });
  assert.equal(clashBindings.filter((b) => b.keystroke === 'ctrl-1' && b.context === 'ChatLayoutComposer_1').length, 1);
  assert.equal(clashBindings.find((b) => b.keystroke === 'ctrl-1')?.action, 'chat_layout_space_1');
});
