import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  collectVisibleWorkspaceOrder,
  orderItemsByVisibleAgentOrder,
  pickNextWorkspaceTarget,
  resolveOrderedWorkspaceTargets,
  resolveVisibleTopTabTargets,
} from '../mods/chat-layout/lib/nav-order.js';
import { buildComposerBindings, defaultShortcutMap } from '../mods/chat-layout/lib/shortcuts.js';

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

  // 1) Multi-agent workspace -> [#room, a1, a2]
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
    ['room:room://sp-gild', 'item:t1', 'item:t2'],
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

test('keys.chat.json and buildComposerBindings map both Ctrl+1..9 and Alt+1..9 to top-tab actions', () => {
  const keysDoc = JSON.parse(fs.readFileSync(new URL('../keys.chat.json', import.meta.url), 'utf8'));
  const chatKeys = keysDoc['layout:chat'];
  const composerBindings = buildComposerBindings(defaultShortcutMap(), { isMac: false, gen: 1 });
  for (let n = 1; n <= 9; n += 1) {
    assert.equal(chatKeys[`ctrl-${n}`], `chat-layout.tab-${n}`);
    assert.equal(chatKeys[`alt-${n}`], `chat-layout.tab-${n}`);
    assert.ok(
      composerBindings.some((b) => b.keystroke === `ctrl-${n}` && b.action === `chat_layout_tab_${n}`),
      `missing composer binding for ctrl-${n}`,
    );
    assert.ok(
      composerBindings.some((b) => b.keystroke === `alt-${n}` && b.action === `chat_layout_tab_${n}`),
      `missing composer binding for alt-${n}`,
    );
  }
});
