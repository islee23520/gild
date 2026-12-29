import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { buildChannelItems, filterNavigableAgents } from '../mods/chat-layout/lib/channels.js';
import { buildHerdrSpacesModel } from '../mods/chat-layout/lib/sidebar-herdr-model.js';
import { resolveSidebarModelsMemo } from '../mods/chat-layout/lib/sidebar-render-cache.js';
import { isDetachedSubagentTerminal, isInternalHiddenTerminal } from '../mods/chat-layout/lib/unassigned-hc.js';

test('production sidebar models, channel folding, and taxonomy protect primary agents while hiding bridges and nested/pinned subagents', () => {
  const spaceList = [
    { id: 'sp-gild', name: 'gild', machine: null, active: true, tabs: [{ id: 'tb1', index: 1, active: true }] },
    { id: 'sp-win', name: 'project-x', machine: 'winbox', active: false, tabs: [{ id: 'tb2', index: 1, active: true }, { id: 'tb3', index: 2, active: false }] },
  ];
  const allPanes = [
    { pane: 'p1', space: 'sp-gild', tab: 'tb1', terminal: 't1m1', cwd: '/work/gild', program: { name: 'AGY', agent: true } },
    { pane: 'p2', space: 'sp-win', tab: 'tb2', terminal: 'winbox/t2mw', cwd: 'C:/work/project-x', program: { name: 'AGY', agent: true } },
    { pane: 'p3', space: 'sp-win', tab: 'tb3', terminal: 'winbox/t2nk', cwd: 'C:/work/project-x', program: { name: 'codex', agent: true } },
  ];
  const allAgents = [
    { address: 't1m1', space: 'sp-gild', space_name: 'gild', tab: 'tb1', pane: 'p1', status: 'working', program: { name: 'AGY', agent: true } },
    { address: 't2-sub', space: 'sp-gild', space_name: 'gild', tab: null, pane: null, status: 'working', program: { name: 'codex', agent: true } },
    { address: 't3-bridge', space: 'sp-gild', space_name: 'gild', tab: null, pane: null, status: 'idle', program: { name: 'AGY', agent: true } },
    { address: 't4-pinned-child', space: 'sp-gild', space_name: 'gild', tab: null, pane: null, status: 'working', pinned: true, program: { name: 'codex', agent: true } },
    { address: 'winbox/t2mw', space: 'sp-win', space_name: 'project-x', tab: 'tb2', pane: 'p2', status: 'working', program: { name: 'AGY', agent: true } },
    { address: 'winbox/t2nk', space: 'sp-win', space_name: 'project-x', tab: 'tb3', pane: 'p3', status: 'working', program: { name: 'codex', agent: true } },
  ];
  const liveTerminals = [
    { address: 't1m1', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/gild', where: 'gild / 1', labels: {} },
    { address: 't1m3', state: 'live', parent: null, name: 'codex-revie-eb26e3', agent: 'codex', status: 'working', cwd: '/work/gild', where: null, labels: {} },
    // Descendant of detached subagent t1m3 -> must fold recursively & NOT leak into navigable agents
    { address: 't1m3-child', state: 'live', parent: 't1m3', name: 'nested-job', agent: 'codex', status: 'working', cwd: '/work/gild', where: null, labels: {} },
    { address: 't2-sub', state: 'live', parent: null, name: 'helper-lane', agent: 'codex', status: 'working', cwd: '/tmp/other', where: null, labels: { 'omo.subagent': 'true' } },
    { address: 't3-bridge', state: 'live', parent: null, name: 'custom-svc', agent: 'antigravity', status: 'idle', cwd: '/work/gild', where: null, labels: { 'gild.role': 'bridge' } },
    { address: 't4-pinned-child', state: 'live', parent: 't1m1', name: 'pinned-worker', agent: 'codex', status: 'working', cwd: '/work/gild', where: null, labels: {} },
    { address: 'linuxbox/t9f', state: 'live', parent: null, name: 'voice-bridge', agent: 'antigravity', status: 'idle', cwd: '/work/gild', where: null, labels: {} },
    { address: 'winbox/t2mw', state: 'live', parent: null, agent: 'antigravity', cwd: 'C:/work/project-x', where: 'project-x / 1', labels: {} },
    { address: 'winbox/t2nk', state: 'live', parent: 't2mw', name: 'codex-revie-55615d', agent: 'codex', status: 'working', cwd: 'C:/work/project-x', where: 'project-x / 2', labels: {} },
    // Standalone generic-named primary agent with explicit hc.role='primary' MUST stay visible!
    { address: 't76', state: 'live', parent: null, name: 'architect', agent: 'codex', status: 'working', cwd: '/work/api', where: null, labels: { 'hc.role': 'primary', 'omo.category': 'architect' } },
  ];

  assert.equal(isInternalHiddenTerminal(liveTerminals[6]), true);
  assert.equal(isInternalHiddenTerminal(liveTerminals[4]), true);
  assert.equal(isDetachedSubagentTerminal(liveTerminals[1]), true);
  assert.equal(isDetachedSubagentTerminal(liveTerminals[9]), false, 'explicit hc.role=primary must not be hidden');

  // buildChannelItems folds detached t1m3 AND its descendant t1m3-child AND t4-pinned-child under t1m1
  const gildBuilt = buildChannelItems(spaceList[0], allPanes, allAgents, liveTerminals);
  assert.deepEqual(gildBuilt.tabItems.map((x) => x.address), ['t1m1']);
  assert.deepEqual(gildBuilt.subItems.map((x) => x.address).sort(), ['t1m3', 't1m3-child', 't4-pinned-child']);

  const winBuilt = buildChannelItems(spaceList[1], allPanes, allAgents, liveTerminals);
  assert.deepEqual(winBuilt.tabItems.map((x) => x.address), ['winbox/t2mw']);
  assert.deepEqual(winBuilt.subItems.map((x) => x.address), ['winbox/t2nk']);

  // Production resolveSidebarModelsMemo() directly with raw inputs (including pinned child, labeled subagent, labeled bridge)
  const prod = resolveSidebarModelsMemo(null, {
    activeTab: 'priority',
    machineList: [{ name: 'winbox', layout: 'ready' }, { name: 'linuxbox', layout: 'ready' }],
    spaceList,
    allPanes,
    liveTerminals,
    allAgents,
    paneMap: new Map(allPanes.map((p) => [p.pane, p])),
    hiddenAddrs: new Set(),
    spaceOrder: [],
    archivedSet: new Set(),
    pins: [{ id: 'item:t4-pinned-child', address: 't4-pinned-child' }],
    pinOverrides: null,
    query: '',
    changedMap: {},
  });
  const prodPriorityAddrs = prod.agentsModel.groups.flatMap((g) => g.items).map((i) => i.address);
  assert.deepEqual(prodPriorityAddrs.sort(), ['t1m1', 't76', 'winbox/t2mw']);
  assert.equal(prod.chatAgents.some((a) => ['t2-sub', 't3-bridge', 't4-pinned-child', 'winbox/t2nk'].includes(a.address)), false);

  // Unassigned spaces surface ONLY legitimate standalone primary 't76'
  const spacesModel = buildHerdrSpacesModel({
    machineList: [{ name: 'winbox', layout: 'ready' }, { name: 'linuxbox', layout: 'ready' }],
    spaceList, allPanes, liveTerminals, allAgents,
  });
  const unassignedAddrs = spacesModel.groups.flatMap((g) => g.spaces).filter((s) => s.isUnassigned).map((s) => s.unassignedAddress);
  assert.deepEqual(unassignedAddrs, ['t76']);

  // Descendant of detached subagent cannot leak into filterNavigableAgents
  const nav = filterNavigableAgents([...allAgents, { address: 't1m3-child', program: { name: 'codex', agent: true } }], allPanes, liveTerminals);
  assert.equal(nav.some((a) => a.address === 't1m3-child'), false);

  const spaceSessionsUi = fs.readFileSync(new URL('../mods/chat-layout/ui/sidebar-space-sessions.js', import.meta.url), 'utf8');
  assert.equal(spaceSessionsUi.includes('isInternalHiddenTerminal'), true);
  assert.equal(spaceSessionsUi.includes('isDetachedSubagentTerminal'), true);
});

test('desktop taxonomy handles local/remote bare parent collision, cross-space CWD uniqueness, cycles, internal children, and pinned live orphans', async () => {
  const { buildParentIndex, resolveParentAddress } = await import('../mods/chat-layout/lib/dori-visibility.js');
  const { collectResolvedLiveChildren } = await import('../mods/chat-layout/lib/unassigned-hc.js');

  // 1. Local 't1' vs remote 'm1/t1': remote 'm1/t2' (parent: 't1') resolves to 'm1/t1', NOT local 't1'
  const mixedLive = [
    { address: 't1', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/local', where: 'local / 1', labels: {} },
    { address: 'm1/t1', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/m1', where: 'm1 / 1', labels: {} },
    { address: 'm1/t2', state: 'live', parent: 't1', agent: 'codex', cwd: '/work/m1', where: null, labels: {} },
  ];
  const idx = buildParentIndex(mixedLive, [{ name: 'm1' }]);
  assert.equal(resolveParentAddress('t1', 'm1/t2', idx), 'm1/t1');

  // 2. 2-node parent cycle does NOT emit self-children
  const cycLive = [
    { address: 'cyc-x', state: 'live', parent: 'cyc-y', agent: 'antigravity', labels: {} },
    { address: 'cyc-y', state: 'live', parent: 'cyc-x', agent: 'antigravity', labels: {} },
  ];
  const cycKids = collectResolvedLiveChildren('cyc-x', cycLive);
  assert.equal(cycKids.some((k) => k.address === 'cyc-x'), false);

  // 3. Cross-space same-CWD uniqueness: 2 spaces sharing /work/shared -> NEITHER space fabricates ownership of detached lane
  const sharedSpaces = [
    { id: 'sp-1', name: 'shared-1', machine: null, active: true, tabs: [{ id: 'tb1', index: 1, active: true }] },
    { id: 'sp-2', name: 'shared-2', machine: null, active: false, tabs: [{ id: 'tb2', index: 1, active: true }] },
  ];
  const sharedPanes = [
    { pane: 'p1', space: 'sp-1', tab: 'tb1', terminal: 'r1', cwd: '/work/shared', program: { name: 'AGY', agent: true } },
    { pane: 'p2', space: 'sp-2', tab: 'tb2', terminal: 'r2', cwd: '/work/shared', program: { name: 'AGY', agent: true } },
  ];
  const sharedAgents = [
    { address: 'r1', space: 'sp-1', space_name: 'shared-1', tab: 'tb1', pane: 'p1', status: 'working', program: { name: 'AGY', agent: true } },
    { address: 'r2', space: 'sp-2', space_name: 'shared-2', tab: 'tb2', pane: 'p2', status: 'working', program: { name: 'AGY', agent: true } },
    // Live orphan whose parent 'dead-parent' no longer exists (and pinned!) -> MUST stay visible in Priority sidebar
    { address: 'orphan-1', space: 'sp-1', space_name: 'shared-1', tab: null, pane: null, status: 'working', pinned: true, program: { name: 'codex', agent: true } },
  ];
  const sharedLive = [
    { address: 'r1', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/shared', where: 'shared-1 / 1', labels: {} },
    { address: 'r2', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/shared', where: 'shared-2 / 1', labels: {} },
    { address: 'sub-ambig', state: 'live', parent: null, name: 'codex-revie-999999', agent: 'codex', cwd: '/work/shared', where: null, labels: {} },
    { address: 'bridge-child', state: 'live', parent: 'r1', name: 'svc-x', agent: 'antigravity', cwd: '/work/shared', where: null, labels: { 'gild.role': 'bridge' } },
    { address: 'orphan-1', state: 'live', parent: 'dead-parent', name: 'user-orphan', agent: 'codex', cwd: '/work/orphan', where: null, labels: {} },
  ];
  assert.deepEqual(buildChannelItems(sharedSpaces[0], sharedPanes, sharedAgents, sharedLive).subItems, []);
  assert.deepEqual(buildChannelItems(sharedSpaces[1], sharedPanes, sharedAgents, sharedLive).subItems, []);

  // 4. Priority sidebar excludes internal bridge child from r1.subs AND keeps pinned live orphan visible!
  const prod = resolveSidebarModelsMemo(null, {
    activeTab: 'priority',
    machineList: [],
    spaceList: sharedSpaces,
    allPanes: sharedPanes,
    liveTerminals: sharedLive,
    allAgents: sharedAgents,
    paneMap: new Map(sharedPanes.map((p) => [p.pane, p])),
    hiddenAddrs: new Set(),
    spaceOrder: [],
    archivedSet: new Set(),
    pins: [{ id: 'item:orphan-1', address: 'orphan-1' }],
    pinOverrides: null,
    query: '',
    changedMap: {},
  });
  const rows = prod.agentsModel.groups.flatMap((g) => g.items);
  const r1Row = rows.find((r) => r.address === 'r1');
  assert.ok(r1Row);
  assert.equal(r1Row.subs.some((s) => s.address === 'bridge-child'), false, 'internal bridge child must not leak into subs');
  assert.equal(rows.some((r) => r.address === 'orphan-1'), true, 'pinned live orphan with dead parent must stay visible');
});

test('desktop taxonomy covers same-machine managed-bot propagation, mixed pane/terminal CWD ambiguity, warm memo label invalidation, self-parent safety, and bridge space hiding', async () => {
  const { collectDoriManagedAddresses } = await import('../mods/chat-layout/lib/dori-visibility.js');
  const { buildUniqueCwdRootMap } = await import('../mods/chat-layout/lib/unassigned-hc.js');

  // 1. Local hidden 't1' + remote visible 'm1/t1' + remote 'm1/t2 (parent: t1)' -> m1/t2 resolves to visible m1/t1, NOT hidden t1
  const doriHidden = collectDoriManagedAddresses({
    liveTerminals: [
      { address: 't1', state: 'live', parent: null, labels: { 'dori.managed': 'true' } },
      { address: 'm1/t1', state: 'live', parent: null, labels: {} },
      { address: 'm1/t2', state: 'live', parent: 't1', labels: {} },
    ],
    machineList: [{ name: 'm1' }],
  });
  assert.equal(doriHidden.has('t1'), true);
  assert.equal(doriHidden.has('m1/t2'), false, 'same-machine visible m1/t1 must prevent hiding m1/t2');

  // 2. Mixed pane-only root + terminal-recognized root sharing same CWD -> ambiguous (null)
  const mixedRoots = buildUniqueCwdRootMap(
    [
      { address: 'r-pane', state: 'live', parent: null, cwd: '/work/mixed', labels: {} },
      { address: 'r-term', state: 'live', parent: null, agent: 'codex', cwd: '/work/mixed', labels: {} },
    ],
    [{ pane: 'p1', space: 'sp-1', terminal: 'r-pane', cwd: '/work/mixed', program: { name: 'AGY', agent: true } }],
    [],
  );
  assert.equal(mixedRoots.get('::/work/mixed'), null, 'pane-only + terminal-recognized roots on same CWD must be ambiguous');

  // 3. Stateful warm-cache invalidates when terminal labels change within TTL
  const view = {};
  const baseParams = {
    activeTab: 'priority',
    machineList: [],
    spaceList: [{ id: 'sp-1', name: 'proj', machine: null, active: true, tabs: [{ id: 'tb1', index: 1, active: true }] }],
    allPanes: [{ pane: 'p1', space: 'sp-1', tab: 'tb1', terminal: 't1', cwd: '/work/proj', program: { name: 'AGY', agent: true } }],
    allAgents: [{ address: 't1', space: 'sp-1', space_name: 'proj', tab: 'tb1', pane: 'p1', status: 'working', program: { name: 'AGY', agent: true } }],
    paneMap: new Map([['p1', { pane: 'p1', space: 'sp-1', tab: 'tb1', terminal: 't1', cwd: '/work/proj', program: { name: 'AGY', agent: true } }]]),
    hiddenAddrs: new Set(),
    spaceOrder: [],
    archivedSet: new Set(),
    pins: [],
    pinOverrides: null,
    query: '',
    changedMap: {},
    now: 10000,
  };
  const m1 = resolveSidebarModelsMemo(view, {
    ...baseParams,
    liveTerminals: [
      { address: 't1', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/proj', labels: {} },
      { address: 't2', state: 'live', parent: null, name: 'helper', agent: 'codex', cwd: '/work/proj', where: null, labels: {} },
    ],
  });
  assert.equal(m1.agentsModel.groups.flatMap((g) => g.items).some((r) => r.address === 't2'), true);
  const m2 = resolveSidebarModelsMemo(view, {
    ...baseParams,
    now: 10100, // well within 2500ms TTL
    liveTerminals: [
      { address: 't1', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/proj', labels: {} },
      { address: 't2', state: 'live', parent: null, name: 'helper', agent: 'codex', cwd: '/work/proj', where: null, labels: { 'omo.subagent': 'true' } },
    ],
  });
  assert.equal(m2.agentsModel.groups.flatMap((g) => g.items).some((r) => r.address === 't2'), false, 'label transition to subagent must bust warm memo');

  // 4. Self-parent ('t1' -> 't1', 'm1/t1' -> 't1') stays visible in Spaces & Agents, and voice-bridge space is hidden
  const selfLive = [
    { address: 't1', state: 'live', parent: 't1', agent: 'antigravity', cwd: '/work/proj', where: 'proj / 1', labels: {} },
    { address: 'm1/t1', state: 'live', parent: 't1', agent: 'antigravity', cwd: '/work/m1', where: 'm1 / 1', labels: {} },
    { address: 'vb1', state: 'live', parent: null, name: 'voice-bridge', agent: 'antigravity', cwd: '/work/gild', where: null, labels: {} },
  ];
  const selfSpaces = [
    { id: 'sp-1', name: 'proj', machine: null, active: true },
    { id: 'sp-m1', name: 'm1-proj', machine: 'm1', active: false },
    { id: 'sp-vb', name: 'voice-bridge', machine: null, active: false },
  ];
  const selfPanes = [
    { pane: 'p1', space: 'sp-1', terminal: 't1', cwd: '/work/proj', program: { name: 'AGY', agent: true } },
    { pane: 'p2', space: 'sp-m1', terminal: 'm1/t1', cwd: '/work/m1', program: { name: 'AGY', agent: true } },
    { pane: 'p3', space: 'sp-vb', terminal: 'vb1', cwd: '/work/gild', program: { name: 'AGY', agent: true } },
  ];
  const selfAgents = [
    { address: 't1', space: 'sp-1', space_name: 'proj', pane: 'p1', status: 'working', program: { name: 'AGY', agent: true } },
    { address: 'm1/t1', space: 'sp-m1', space_name: 'm1-proj', pane: 'p2', status: 'working', program: { name: 'AGY', agent: true } },
    { address: 'vb1', space: 'sp-vb', space_name: 'voice-bridge', pane: 'p3', status: 'idle', program: { name: 'AGY', agent: true } },
  ];
  const spModel = buildHerdrSpacesModel({ machineList: [{ name: 'm1', layout: 'ready' }], spaceList: selfSpaces, allPanes: selfPanes, liveTerminals: selfLive, allAgents: selfAgents });
  const visibleSpaceIds = spModel.groups.flatMap((g) => g.spaces).map((s) => s.id);
  assert.deepEqual(visibleSpaceIds.sort(), ['sp-1', 'sp-m1']);
  const agModel = resolveSidebarModelsMemo(null, {
    activeTab: 'priority', machineList: [{ name: 'm1', layout: 'ready' }], spaceList: selfSpaces, allPanes: selfPanes,
    liveTerminals: selfLive, allAgents: selfAgents, paneMap: new Map(selfPanes.map((p) => [p.pane, p])),
    hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {},
  });
  assert.deepEqual(agModel.agentsModel.groups.flatMap((g) => g.items).map((r) => r.address).sort(), ['m1/t1', 't1']);
});

test('desktop taxonomy protects explicit primary with live parent, blocks dead-parent tab escape, blocks machine-id local fallback, aligns Priority/Channels CWD folding, and enforces infra precedence + cache invalidation', async () => {
  const { buildParentIndex, resolveParentAddress } = await import('../mods/chat-layout/lib/dori-visibility.js');
  const { buildUniqueCwdRootMap, hasExplicitPrimaryRole } = await import('../mods/chat-layout/lib/unassigned-hc.js');

  // 1. Conflicting role namespaces: infra wins over primary
  const conflictTm = { address: 't-inf', state: 'live', name: 'worker', labels: { 'herdr-chat.role': 'primary', 'gild.role': 'bridge' } };
  assert.equal(isInternalHiddenTerminal(conflictTm), true);
  assert.equal(hasExplicitPrimaryRole(conflictTm), false);

  // 2. Machine-ID mapped remote parent missing -> MUST NOT cross to local bare ID 't1'
  const idx = buildParentIndex(
    [{ address: 't1', state: 'live' }, { address: 'remote-a/t9', state: 'live' }],
    [{ id: '2bd8912b3765d52159296713641ab30c', name: 'remote-a' }],
  );
  assert.equal(resolveParentAddress('2bd8912b3765d52159296713641ab30c/t1', 'remote-a/t9', idx), '', 'missing remote machine-id parent must not fall back to local t1');

  // 3. Explicit primary with live parent stays in tabItems/Spaces/Priority, while unpinned dead-parent pane folds into subItems (never top-level tabItems), AND detached CWD lane folds identically in Channels & Priority!
  const spaces = [{ id: 'sp-1', name: 'gild', machine: null, active: true, tabs: [{ id: 'tb1', index: 1, active: true }, { id: 'tb2', index: 2, active: false }, { id: 'tb3', index: 3, active: false }] }];
  const panes = [
    { pane: 'p1', space: 'sp-1', tab: 'tb1', terminal: 't-root', cwd: '/work/gild', program: { name: 'AGY', agent: true } },
    { pane: 'p2', space: 'sp-1', tab: 'tb2', terminal: 't-prim', cwd: '/work/prim', program: { name: 'codex', agent: true } },
    { pane: 'p3', space: 'sp-1', tab: 'tb3', terminal: 't-dead-child', cwd: '/work/gild', program: { name: 'codex', agent: true } },
  ];
  const agents = [
    { address: 't-root', space: 'sp-1', space_name: 'gild', tab: 'tb1', pane: 'p1', status: 'working', program: { name: 'AGY', agent: true } },
    { address: 't-prim', space: 'sp-1', space_name: 'gild', tab: 'tb2', pane: 'p2', status: 'working', program: { name: 'codex', agent: true } },
    { address: 't-dead-child', space: 'sp-1', space_name: 'gild', tab: 'tb3', pane: 'p3', status: 'idle', program: { name: 'codex', agent: true } },
  ];
  const live = [
    { address: 't-root', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/gild', where: 'gild / 1', labels: {} },
    { address: 't-prim', state: 'live', parent: 't-root', agent: 'codex', cwd: '/work/prim', where: 'gild / 2', labels: { 'hc.role': 'primary' } },
    { address: 't-dead-child', state: 'live', parent: 'dead/t0', agent: 'codex', cwd: '/work/gild', where: 'gild / 3', labels: {} },
    { address: 't-det', state: 'live', parent: null, name: 'codex-revie-123456', agent: 'codex', cwd: '/work/gild', where: null, labels: {} },
  ];

  const built = buildChannelItems(spaces[0], panes, agents, live);
  assert.deepEqual(built.tabItems.map((x) => x.address).sort(), ['t-prim', 't-root']);
  assert.deepEqual(built.subItems.map((x) => x.address).sort(), ['t-dead-child', 't-det']);

  const prod = resolveSidebarModelsMemo(null, {
    activeTab: 'priority', machineList: [], spaceList: spaces, allPanes: panes, liveTerminals: live, allAgents: agents,
    paneMap: new Map(panes.map((p) => [p.pane, p])), hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {},
  });
  const prioItems = prod.agentsModel.groups.flatMap((g) => g.items);
  assert.deepEqual(prioItems.map((x) => x.address).sort(), ['t-prim', 't-root']);
  const rootRow = prioItems.find((x) => x.address === 't-root');
  assert.deepEqual(rootRow.subs.map((s) => s.address).sort(), ['t-dead-child', 't-det'], 'Priority and Channels must fold detached CWD and dead-parent space children identically');

  // 4. buildUniqueCwdRootMap accounts for visible agent panes lacking liveTerminals rows (no false CWD uniqueness)
  const dupRoots = buildUniqueCwdRootMap(
    [{ address: 'live-1', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/dup', labels: {} }],
    [
      { pane: 'p1', space: 'sp-1', terminal: 'live-1', cwd: '/work/dup', program: { name: 'AGY', agent: true } },
      { pane: 'p2', space: 'sp-2', terminal: 'pane-only-2', cwd: '/work/dup', program: { name: 'AGY', agent: true } },
    ],
    [],
  );
  assert.equal(dupRoots.get('::/work/dup'), null, 'pane-only agent sharing CWD must invalidate uniqueness');

  // 5. Warm-cache invalidates on gild.internal, herdr.hidden, and cwd changes
  const view = {};
  const makeMemo = (tmOverride, now) => resolveSidebarModelsMemo(view, {
    activeTab: 'priority', machineList: [], spaceList: spaces, allPanes: [panes[0]], allAgents: [agents[0]],
    paneMap: new Map([['p1', panes[0]]]), hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {}, now,
    liveTerminals: [live[0], { address: 't-dyn', state: 'live', parent: null, name: 'helper', agent: 'codex', cwd: '/work/a', where: null, labels: {}, ...tmOverride }],
  });
  assert.equal(makeMemo({}, 20000).agentsModel.groups.flatMap((g) => g.items).some((r) => r.address === 't-dyn'), true);
  assert.equal(makeMemo({ labels: { 'gild.internal': 'true' } }, 20100).agentsModel.groups.flatMap((g) => g.items).some((r) => r.address === 't-dyn'), false);
  assert.equal(makeMemo({ labels: { 'herdr.hidden': 'true' } }, 20200).agentsModel.groups.flatMap((g) => g.items).some((r) => r.address === 't-dyn'), false);
});

test('desktop taxonomy covers gild.role precedence, primary immunity from hidden parent, resolved parentAddress, recursive orphan descendants, agent-only CWD parity, machineList threading, and plain-draft menu idle bypass', async () => {
  const { collectDoriManagedAddresses } = await import('../mods/chat-layout/lib/dori-visibility.js');
  const { isComposerMenuIdle } = await import('../mods/chat-layout/lib/sidebar-render-cache.js');
  const { hasExplicitPrimaryRole } = await import('../mods/chat-layout/lib/unassigned-hc.js');

  // 1. gild.role primary/worker + primary immunity from hidden managed parent
  assert.equal(hasExplicitPrimaryRole({ address: 'gp1', labels: { 'gild.role': 'primary' } }), true);
  assert.equal(isDetachedSubagentTerminal({ address: 'gw1', labels: { 'gild.role': 'worker' } }), true);
  const managedHidden = collectDoriManagedAddresses({
    liveTerminals: [
      { address: 'bot-parent', state: 'live', parent: null, labels: { 'dori.managed': 'true' } },
      { address: 'prim-child', state: 'live', parent: 'bot-parent', labels: { 'gild.role': 'primary' } },
    ],
  });
  assert.equal(managedHidden.has('bot-parent'), true);
  assert.equal(managedHidden.has('prim-child'), false, 'explicit primary must not inherit hidden status from managed parent');

  // 2. Resolved parentAddress ('m1/t1' not bare 't1') + recursive grandchildren of fallback-folded dead-parent orphan in BOTH Channels & Priority
  const sp = { id: 'sp-m1', name: 'proj', machine: 'm1', active: true, tabs: [{ id: 'tb1', index: 1, active: true }, { id: 'tb2', index: 2, active: false }] };
  const panes = [
    { pane: 'p1', space: 'sp-m1', tab: 'tb1', terminal: 'm1/t1', cwd: '/work/p', program: { name: 'AGY', agent: true } },
    { pane: 'p2', space: 'sp-m1', tab: 'tb2', terminal: 'm1/t-orph', cwd: '/work/p', program: { name: 'codex', agent: true } },
  ];
  const agents = [
    { address: 'm1/t1', space: 'sp-m1', space_name: 'proj', tab: 'tb1', pane: 'p1', status: 'working', program: { name: 'AGY', agent: true } },
    { address: 'm1/t-orph', space: 'sp-m1', space_name: 'proj', tab: 'tb2', pane: 'p2', status: 'idle', program: { name: 'codex', agent: true } },
  ];
  const live = [
    { address: 'm1/t1', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/p', where: 'proj / 1', labels: {} },
    { address: 'm1/t2', state: 'live', parent: 't1', agent: 'codex', cwd: '/work/p', where: null, labels: {} },
    { address: 'm1/t-orph', state: 'live', parent: 'dead/t0', agent: 'codex', cwd: '/work/p', where: 'proj / 2', labels: {} },
    { address: 'm1/t-orph-grand', state: 'live', parent: 'm1/t-orph', agent: 'codex', cwd: '/work/p', where: null, labels: {} },
  ];
  const built = buildChannelItems(sp, panes, agents, live, { machineList: [{ name: 'm1' }] });
  const subT2 = built.subItems.find((s) => s.address === 'm1/t2');
  assert.equal(subT2?.parentAddress, 'm1/t1', 'describeSubTerminal must prefer resolved parentItem.address over bare tm.parent');
  assert.equal(built.subItems.some((s) => s.address === 'm1/t-orph-grand'), true, 'Channels must include grandchildren of fallback-folded orphan');

  const prio = resolveSidebarModelsMemo(null, {
    activeTab: 'priority', machineList: [{ name: 'm1' }], spaceList: [sp], allPanes: panes, liveTerminals: live, allAgents: agents,
    paneMap: new Map(panes.map((p) => [p.pane, p])), hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {},
  });
  const m1Row = prio.agentsModel.groups.flatMap((g) => g.items).find((r) => r.address === 'm1/t1');
  assert.equal(m1Row?.subs.some((s) => s.address === 'm1/t-orph-grand'), true, 'Priority must include grandchildren of fallback-folded orphan');

  // 3. Agent-only root sharing CWD with live root produces identical CWD ambiguity in BOTH Channels and Priority
  const ambSp = { id: 'sp-a', name: 'amb', machine: null, active: true, tabs: [{ id: 'tba', index: 1, active: true }] };
  const ambPanes = [{ pane: 'pa', space: 'sp-a', tab: 'tba', terminal: 'live-r', cwd: '/work/amb', program: { name: 'AGY', agent: true } }];
  const ambAgents = [
    { address: 'live-r', space: 'sp-a', space_name: 'amb', tab: 'tba', pane: 'pa', status: 'working', program: { name: 'AGY', agent: true } },
    { address: 'agent-only-r', space: 'sp-a', space_name: 'amb', tab: null, pane: null, cwd: '/work/amb', status: 'idle', program: { name: 'AGY', agent: true } },
  ];
  const ambLive = [
    { address: 'live-r', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/amb', where: 'amb / 1', labels: {} },
    { address: 'det-w', state: 'live', parent: null, name: 'codex-revie-777777', agent: 'codex', cwd: '/work/amb', where: null, labels: {} },
  ];
  assert.deepEqual(buildChannelItems(ambSp, ambPanes, ambAgents, ambLive).subItems, []);
  const ambPrio = resolveSidebarModelsMemo(null, {
    activeTab: 'priority', machineList: [], spaceList: [ambSp], allPanes: ambPanes, liveTerminals: ambLive, allAgents: ambAgents,
    paneMap: new Map(ambPanes.map((p) => [p.pane, p])), hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {},
  });
  assert.deepEqual(ambPrio.agentsModel.groups.flatMap((g) => g.items).find((r) => r.address === 'live-r')?.subs || [], []);

  // 4. Plain-text draft without trigger chars stays composer-menu-idle (prevents 12-25ms QuickJS render stall)
  assert.equal(isComposerMenuIdle({ draft: 'normal plain text without triggers' }), true);
  assert.equal(isComposerMenuIdle({ draft: '/status' }), false);
  assert.equal(isComposerMenuIdle({ draft: 'check @file.js' }), false);

  // 5. Mixed space hides managed/hidden agent in buildChannelItems(tabsOnly + hiddenAddrs) & mergeSpacesByWorkspace, equal-sized hiddenAddrs & agent-only CWD bust warm sidebar memo, persona reroll busts subagent memo, and appendDoriSummonTurn busts _doriSumMemo
  const { getMainSubordinatesMemo } = await import('../mods/chat-layout/lib/subagent-feed.js');
  const { appendDoriSummonTurn } = await import('../mods/chat-layout/lib/dori-summon.js');
  const mixedSp = { id: 'sp-mix', name: 'mix', machine: null, active: true, tabs: [{ id: 'tm1', index: 1, active: true }, { id: 'tm2', index: 2, active: false }] };
  const mixedPanes = [
    { pane: 'pm1', space: 'sp-mix', tab: 'tm1', terminal: 'vis-1', cwd: '/work/mix', program: { name: 'AGY', agent: true } },
    { pane: 'pm2', space: 'sp-mix', tab: 'tm2', terminal: 'hid-1', cwd: '/work/mix', program: { name: 'AGY', agent: true } },
  ];
  const mixedAgents = [
    { address: 'vis-1', space: 'sp-mix', space_name: 'mix', tab: 'tm1', pane: 'pm1', status: 'working', program: { name: 'AGY', agent: true } },
    { address: 'hid-1', space: 'sp-mix', space_name: 'mix', tab: 'tm2', pane: 'pm2', status: 'idle', program: { name: 'AGY', agent: true } },
  ];
  const mixedLive = [
    { address: 'vis-1', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/mix', where: 'mix / 1', labels: {} },
    { address: 'hid-1', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/mix', where: 'mix / 2', labels: {} },
  ];
  const tabsOnlyMix = buildChannelItems(mixedSp, mixedPanes, mixedAgents, mixedLive, { tabsOnly: true, hiddenAddrs: new Set(['hid-1']) });
  assert.deepEqual(tabsOnlyMix.tabItems.map((s) => s.address), ['vis-1'], 'hiddenAddrs must exclude managed agent from tabsOnly channel items');
  const spaceSessSrc = fs.readFileSync(new URL('../mods/chat-layout/ui/sidebar-space-sessions.js', import.meta.url), 'utf8');
  assert.equal(spaceSessSrc.includes('hiddenAddrs'), true, 'sidebar-space-sessions.js must thread hiddenAddrs');

  // Equal-sized hiddenAddrs swap busts warm resolveSidebarModelsMemo
  const memoView = {};
  const mHideA = resolveSidebarModelsMemo(memoView, {
    activeTab: 'priority', machineList: [], spaceList: [mixedSp], allPanes: mixedPanes, liveTerminals: mixedLive, allAgents: mixedAgents,
    paneMap: new Map(mixedPanes.map((p) => [p.pane, p])), hiddenAddrs: new Set(['hid-1']), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {}, now: 30000,
  });
  assert.deepEqual(mHideA.agentsModel.groups.flatMap((g) => g.items).map((x) => x.address), ['vis-1']);
  const mHideB = resolveSidebarModelsMemo(memoView, {
    activeTab: 'priority', machineList: [], spaceList: [mixedSp], allPanes: mixedPanes, liveTerminals: mixedLive, allAgents: mixedAgents,
    paneMap: new Map(mixedPanes.map((p) => [p.pane, p])), hiddenAddrs: new Set(['vis-1']), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {}, now: 30100,
  });
  assert.deepEqual(mHideB.agentsModel.groups.flatMap((g) => g.items).map((x) => x.address), ['hid-1'], 'swapping equal-sized hiddenAddrs must bust warm sidebar memo');

  // Persona reroll & override update on same key count bust getMainSubordinatesMemo
  const { rerollPersona, upsertPersonaOverride } = await import('../mods/chat-layout/lib/personas.js');
  const subView = {};
  const subSess = { address: 'sub-1', parentAddress: 'vis-1', name: 'codex', status: 'working' };
  const subBase = { view: subView, target: { address: 'vis-1' }, nativeState: {}, subItems: [subSess], activePersona: { displayName: 'Lead' } };
  const st1 = rerollPersona({ version: 1, byAddress: {} }, subSess);
  const st2 = rerollPersona(st1, subSess);
  const s1 = getMainSubordinatesMemo(subBase, { personaStore: st1 });
  const s2 = getMainSubordinatesMemo(subBase, { personaStore: st2 });
  assert.notEqual(s1.roster[0].colorIdx, s2.roster[0].colorIdx, 'rerolling existing persona key must bust getMainSubordinatesMemo');
  const st3 = upsertPersonaOverride(st2, 'sub-1', { colorIdx: 4 });
  const st4 = upsertPersonaOverride(st3, 'sub-1', { colorIdx: 5 });
  assert.equal(getMainSubordinatesMemo(subBase, { personaStore: st3 }).roster[0].colorIdx, 4);
  assert.equal(getMainSubordinatesMemo(subBase, { personaStore: st4 }).roster[0].colorIdx, 5);

  // appendDoriSummonTurn invalidates view._doriSumMemo immediately
  const sumView = { _doriSumMemo: { addr: 'vis-1', len: 0, at: Date.now(), val: [] } };
  appendDoriSummonTurn(sumView, 'vis-1', { role: 'user', text: 'hello' });
  assert.equal(sumView._doriSumMemo, null, 'appendDoriSummonTurn must immediately invalidate _doriSumMemo');

  // 6. Mixed space filters hidden pane out of cwd/branch/panes; local bare parent prefers local t1 over remote doriMach; POSIX CWD preserves case; composer catalog completion clears _composerMenuMemo
  const mixShellSp = [{ id: 'sp-sh', name: 'shell-mix', machine: null, active: true }];
  const mixShellPanes = [
    { pane: 'ph', space: 'sp-sh', terminal: 'hid-bot', cwd: '/secret/bot', branch: 'bot-br' },
    { pane: 'pv', space: 'sp-sh', terminal: 'vis-sh', cwd: '/work/real', branch: 'feat-x' },
  ];
  const mixShellModel = buildHerdrSpacesModel({
    spaceList: mixShellSp, allPanes: mixShellPanes, liveTerminals: [{ address: 'hid-bot', state: 'live' }, { address: 'vis-sh', state: 'live' }],
    allAgents: [], hiddenAddrs: new Set(['hid-bot']),
  });
  const shRow = mixShellModel.groups[0].spaces[0];
  assert.equal(shRow.cwd, '/work/real', 'mixed space must derive cwd from visible panes only');
  assert.equal(shRow.branch, 'feat-x');
  assert.deepEqual(shRow.panes.map((p) => p.terminal), ['vis-sh'], 'mixed space panes must exclude hidden terminals');

  const { buildParentIndex, resolveParentAddress } = await import('../mods/chat-layout/lib/dori-visibility.js');
  const locIdx = buildParentIndex([{ address: 't1', state: 'live' }, { address: 'remote-a/t1', state: 'live' }, { address: 't2', state: 'live', parent: 't1' }], [{ name: 'remote-a' }]);
  assert.equal(resolveParentAddress('t1', 't2', locIdx, 'remote-a'), 't1', 'local bare parent must prefer local t1 over remote doriMach');

  const posixCaseBuilt = buildChannelItems(
    { id: 'sp-pc', name: 'Repo', machine: null, active: true, tabs: [{ id: 'tpc', index: 1, active: true }] },
    [{ pane: 'ppc', space: 'sp-pc', tab: 'tpc', terminal: 'r-cap', cwd: '/work/Repo', program: { name: 'AGY', agent: true } }],
    [{ address: 'r-cap', space: 'sp-pc', space_name: 'Repo', tab: 'tpc', pane: 'ppc', status: 'working', program: { name: 'AGY', agent: true } }],
    [
      { address: 'r-cap', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/Repo', where: 'Repo / 1', labels: {} },
      { address: 'sub-low', state: 'live', parent: null, name: 'codex-revie-333333', agent: 'codex', cwd: '/work/repo', where: null, labels: {} },
    ],
  );
  assert.deepEqual(posixCaseBuilt.subItems, [], 'POSIX /work/repo detached subagent must NOT attach to /work/Repo');

  const fmaSrc = fs.readFileSync(new URL('../mods/chat-layout/lib/file-mention-actions.js', import.meta.url), 'utf8');
  const slSrc = fs.readFileSync(new URL('../mods/chat-layout/lib/slash-actions.js', import.meta.url), 'utf8');
  assert.equal(fmaSrc.includes('view._composerMenuMemo = null;'), true);
  assert.equal(fmaSrc.includes('Array.isArray(fileFresh)'), true);
  assert.equal(slSrc.includes('view._composerMenuMemo = null;'), true);

  // 7. Self-parent with remote doriMach never hides local root; hiddenAddrs filters subItems & resolveActiveTarget; tabsOnly never promotes unpinned dead-parent orphans; pane/branch changes bust _sbModelsMemo
  const selfHidden = collectDoriManagedAddresses({
    doriInfo: { machine: 'm', managedRoles: [{ rawId: 'm/root' }] },
    liveTerminals: [{ address: 'root', state: 'live', parent: 'root', labels: {} }],
    machineList: [{ name: 'm' }],
  });
  assert.equal(selfHidden.has('root'), false, 'self-parent local root must NOT inherit hidden status from remote doriMach m/root');

  const { resolveActiveTarget } = await import('../mods/chat-layout/lib/channels.js');
  const hidChan = { id: 'sp-hc', name: 'hc', machine: null, active: true, tabs: [{ id: 'thc', index: 1, active: true }] };
  const hidPanes = [{ pane: 'phc', space: 'sp-hc', tab: 'thc', terminal: 'r-vis', cwd: '/work/hc', program: { name: 'AGY', agent: true } }];
  const hidAgents = [{ address: 'r-vis', space: 'sp-hc', space_name: 'hc', tab: 'thc', pane: 'phc', status: 'working', program: { name: 'AGY', agent: true } }];
  const hidLive = [
    { address: 'r-vis', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/hc', where: 'hc / 1', labels: {} },
    { address: 'sub-hid', state: 'live', parent: 'r-vis', agent: 'codex', cwd: '/work/hc', where: null, labels: {} },
  ];
  const hidBuilt = buildChannelItems(hidChan, hidPanes, hidAgents, hidLive, { hiddenAddrs: new Set(['sub-hid']) });
  assert.equal(hidBuilt.subItems.some((s) => s.address === 'sub-hid'), false, 'hiddenAddrs must filter subItems in buildChannelItems');
  const resolvedTgt = resolveActiveTarget(hidChan, hidBuilt.allItems, hidAgents, new Map([['phc', hidPanes[0]]]), 'sub-hid', null, null, null, hidLive, null, { hiddenAddrs: new Set(['sub-hid']) });
  assert.equal(resolvedTgt?.address, 'r-vis', 'resolveActiveTarget must not restore hiddenAddrs terminal via savedAddr');

  const orphanOnlySp = { id: 'sp-oo', name: 'oo', machine: null, active: true, tabs: [{ id: 'too', index: 1, active: true }] };
  const orphanTabsOnly = buildChannelItems(
    orphanOnlySp,
    [{ pane: 'poo', space: 'sp-oo', tab: 'too', terminal: 'dead-child', cwd: '/work/oo', program: { name: 'codex', agent: true } }],
    [{ address: 'dead-child', space: 'sp-oo', space_name: 'oo', tab: 'too', pane: 'poo', status: 'idle', program: { name: 'codex', agent: true } }],
    [{ address: 'dead-child', state: 'live', parent: 'dead/t0', agent: 'codex', cwd: '/work/oo', where: 'oo / 1', labels: {} }],
    { tabsOnly: true },
  );
  assert.deepEqual(orphanTabsOnly.tabItems, [], 'tabsOnly sidebar path must NOT promote unpinned dead-parent orphan');

  const brView = {};
  const brBase = {
    activeTab: 'spaces', machineList: [], spaceList: [{ id: 'sp-br', name: 'br', machine: null, active: true }],
    allAgents: [], liveTerminals: [{ address: 't-br', state: 'live' }],
    paneMap: new Map(), hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {},
  };
  const b1 = resolveSidebarModelsMemo(brView, { ...brBase, now: 40000, allPanes: [{ pane: 'p-1', tab: 'tb-1', space: 'sp-br', terminal: 't-br', cwd: '/work/br', branch: 'feat-a', program: { name: 'AGY', agent: true } }] });
  const b2 = resolveSidebarModelsMemo(brView, { ...brBase, now: 40100, allPanes: [{ pane: 'p-2', tab: 'tb-2', space: 'sp-br', terminal: 't-br', cwd: '/work/br', branch: 'feat-b', program: { name: 'AGY', agent: true } }] });
  assert.equal(b1.spacesModel.groups[0].spaces[0].branch, 'feat-a');
  assert.equal(b2.spacesModel.groups[0].spaces[0].branch, 'feat-b', 'pane/tab/branch replacement must bust _sbModelsMemo');

  // 8. Round 10 regressions: controller getCurrentTarget uses hiddenAddrs+machineList, cross-tab switch never leaks stale visibleOrder, pinned dead-parent orphan visible in BOTH Spaces & Priority, fastAgentSig busts on program swap, space-attached codex-revie-* stays hidden unless explicit primary
  const ctrlSrc = fs.readFileSync(new URL('../mods/chat-layout/lib/controller.js', import.meta.url), 'utf8');
  assert.equal(ctrlSrc.includes('collectDoriManagedAddresses(') && ctrlSrc.includes('{ machineList: mList, hiddenAddrs, pinnedAddrs }'), true, 'getCurrentTarget must pass machineList, hiddenAddrs, and pinnedAddrs');
  const sbSrc = fs.readFileSync(new URL('../mods/chat-layout/ui/sidebar.js', import.meta.url), 'utf8');
  assert.equal(sbSrc.includes('view._sbScrubMemo?.models === sbModels'), true, '_sbScrubMemo must invalidate whenever sbModels changes');

  const swView = {};
  const swSp = [{ id: 'sp-sw', name: 'sw', machine: null, active: true, tabs: [{ id: 'tsw', index: 1, active: true }] }];
  const swPanes = [{ pane: 'psw', space: 'sp-sw', tab: 'tsw', terminal: 'r-sw', cwd: '/work/sw', program: { name: 'AGY', agent: true } }];
  const swAgents = [{ address: 'r-sw', space: 'sp-sw', space_name: 'sw', tab: 'tsw', pane: 'psw', status: 'working', program: { name: 'AGY', agent: true } }];
  const swLive = [{ address: 'r-sw', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/sw', where: 'sw / 1', labels: {} }];
  const swSpaces = resolveSidebarModelsMemo(swView, {
    activeTab: 'spaces', machineList: [], spaceList: swSp, allPanes: swPanes, liveTerminals: swLive, allAgents: swAgents,
    paneMap: new Map([['psw', swPanes[0]]]), hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {}, now: 50000,
  });
  assert.deepEqual(swSpaces.visibleOrder, ['r-sw']);
  const swPrioHidden = resolveSidebarModelsMemo(swView, {
    activeTab: 'priority', machineList: [], spaceList: swSp, allPanes: swPanes, liveTerminals: swLive, allAgents: swAgents,
    paneMap: new Map([['psw', swPanes[0]]]), hiddenAddrs: new Set(['r-sw']), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {}, now: 54000,
  });
  assert.deepEqual(swPrioHidden.visibleOrder, [], 'switching spaces->priority after hiding root must NOT leak stale _lastSpacesModel entries into visibleOrder');

  // Program classification swap (codex -> bash) within TTL must invalidate _sbModelsMemo
  const progView = {};
  const pBase = {
    activeTab: 'priority', machineList: [], spaceList: swSp, allPanes: swPanes, liveTerminals: swLive,
    paneMap: new Map([['psw', swPanes[0]]]), hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {},
  };
  const pr1 = resolveSidebarModelsMemo(progView, { ...pBase, now: 60000, allAgents: [{ address: 'r-sw', space: 'sp-sw', space_name: 'sw', tab: 'tsw', pane: 'psw', status: 'idle', program: { key: 'codex', name: 'Codex', agent: true } }] });
  const pr2 = resolveSidebarModelsMemo(progView, { ...pBase, now: 60100, allAgents: [{ address: 'r-sw', space: 'sp-sw', space_name: 'sw', tab: 'tsw', pane: 'psw', status: 'idle', program: { key: 'bash', name: 'bash', agent: true } }] });
  assert.equal(pr1.chatAgents.length, 1);
  assert.equal(pr2.chatAgents.length, 0, 'replacing Codex with non-agent bash within TTL must bust _sbModelsMemo');

  // Pinned dead-parent orphan appears in BOTH Spaces (buildHerdrSpacesModel + buildChannelItems(tabsOnly) + pinnedAddrs wiring) AND Priority
  const pinSp = [{ id: 'sp-po', name: 'po', machine: null, active: true, tabs: [{ id: 'tpo', index: 1, active: true }] }];
  const pinPanes = [{ pane: 'ppo', space: 'sp-po', tab: 'tpo', terminal: 'dead-pin', cwd: '/work/po', program: { name: 'codex', agent: true } }];
  const pinAgents = [{ address: 'dead-pin', space: 'sp-po', space_name: 'po', tab: 'tpo', pane: 'ppo', status: 'idle', program: { name: 'codex', agent: true } }];
  const pinLive = [{ address: 'dead-pin', state: 'live', parent: 'dead/t0', agent: 'codex', cwd: '/work/po', where: 'po / 1', labels: {} }];
  const pinModels = resolveSidebarModelsMemo({}, {
    activeTab: 'spaces', machineList: [], spaceList: pinSp, allPanes: pinPanes, liveTerminals: pinLive, allAgents: pinAgents,
    paneMap: new Map([['ppo', pinPanes[0]]]), hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(),
    pins: [{ kind: 'item', id: 'dead-pin' }], pinOverrides: null, query: '', changedMap: {}, now: 70000,
  });
  assert.equal(pinModels.pinnedAddrs.has('dead-pin'), true);
  assert.equal(pinModels.spacesModel.groups[0].spaces[0].agents.some((a) => a.address === 'dead-pin'), true, 'pinned dead-parent orphan must remain visible in buildHerdrSpacesModel');
  const pinTabs = buildChannelItems(pinSp[0], pinPanes, pinAgents, pinLive, { tabsOnly: true, pinnedAddrs: pinModels.pinnedAddrs });
  assert.deepEqual(pinTabs.tabItems.map((s) => s.address), ['dead-pin'], 'pinned dead-parent orphan must remain visible in buildChannelItems(tabsOnly + pinnedAddrs)');
  const sbHerdrSpSrc = fs.readFileSync(new URL('../mods/chat-layout/ui/sidebar-herdr-spaces.js', import.meta.url), 'utf8');
  assert.equal(sbSrc.includes('pinnedAddrs,') && sbHerdrSpSrc.includes('pinnedKey') && spaceSessSrc.includes('pinnedAddrs'), true, 'sidebar -> spaces -> space-sessions must thread pinnedAddrs and include it in wsSig');

  // Space-attached codex-revie-* without parent stays hidden as detached subagent unless explicit primary; ordinary stems like claude-workspace/codex-reviewboard stay visible
  const spRev = { address: 'windows/t2nk', name: 'codex-revie-55615d', where: 'seoul-dengoku / Codex', parent: null, state: 'live', agent: 'codex', labels: {} };
  assert.equal(isDetachedSubagentTerminal(spRev), true, 'space-attached codex-revie-* without explicit primary must remain classified as subagent');
  assert.equal(isDetachedSubagentTerminal({ ...spRev, labels: { 'gild.role': 'primary' } }), false, 'explicit primary role overrides subagent name');
  assert.equal(isDetachedSubagentTerminal({ address: 't-ws', name: 'claude-workspace', where: 'ws / 1', state: 'live' }), false);
  assert.equal(isDetachedSubagentTerminal({ address: 't-ar', name: 'claude-archive', where: 'ar / 1', state: 'live' }), false);
  assert.equal(isDetachedSubagentTerminal({ address: 't-rb', name: 'codex-reviewboard', where: 'rb / 1', state: 'live' }), false);

  // 9. Round 11 regressions: optimistic unpin overrides stale a.pinned/isPinned; full buildChannelItems promotes pinned dead-parent orphan; foreground.argv & pinOverride expiry bust _sbModelsMemo; nav-controller threads hiddenAddrs
  const unpinModels = resolveSidebarModelsMemo({}, {
    activeTab: 'spaces', machineList: [], spaceList: pinSp, allPanes: pinPanes, liveTerminals: pinLive,
    allAgents: [{ ...pinAgents[0], pinned: true }],
    paneMap: new Map([['ppo', pinPanes[0]]]), hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(),
    pins: [{ kind: 'item', id: 'dead-pin' }], pinOverrides: { 'dead-pin': { pinned: false, at: 70000 } }, query: '', changedMap: {}, now: 70500,
  });
  assert.equal(unpinModels.pinnedAddrs.has('dead-pin'), false);
  assert.equal(unpinModels.spacesModel.groups[0].spaces[0].agents.some((a) => a.address === 'dead-pin'), false, 'optimistic unpin must override stale a.pinned in Spaces');
  const fullPinned = buildChannelItems(
    pinSp[0],
    [{ pane: 'p-root', space: 'sp-po', tab: 'tpo', terminal: 'root-po', cwd: '/work/po', program: { name: 'AGY', agent: true } }, pinPanes[0]],
    [{ address: 'root-po', space: 'sp-po', space_name: 'po', tab: 'tpo', pane: 'p-root', status: 'idle', program: { name: 'AGY', agent: true } }, pinAgents[0]],
    [{ address: 'root-po', state: 'live', parent: null, agent: 'antigravity', cwd: '/work/po', where: 'po / 1', labels: {} }, pinLive[0]],
    { pinnedAddrs: new Set(['dead-pin']) },
  );
  assert.equal(fullPinned.tabItems.some((s) => s.address === 'dead-pin'), true, 'full buildChannelItems must promote pinned dead-parent orphan alongside root');

  const argvView = {};
  const argvBase = {
    activeTab: 'priority', machineList: [], spaceList: swSp, allPanes: swPanes, allAgents: swAgents,
    paneMap: new Map([['psw', swPanes[0]]]), hiddenAddrs: new Set(), spaceOrder: [], archivedSet: new Set(), pins: [], pinOverrides: null, query: '', changedMap: {},
  };
  const av1 = resolveSidebarModelsMemo(argvView, { ...argvBase, now: 80000, liveTerminals: [{ address: 'r-sw', state: 'live', parent: null, cwd: '/work/sw', where: 'sw / 1', labels: {}, foreground: { argv: ['codex'] } }] });
  const av2 = resolveSidebarModelsMemo(argvView, { ...argvBase, now: 80100, liveTerminals: [{ address: 'r-sw', state: 'live', parent: null, cwd: '/work/sw', where: 'sw / 1', labels: {}, foreground: { argv: ['bash'] } }] });
  assert.equal(av1.chatAgents.length, 1);
  assert.equal(av2.chatAgents.length, 0, 'foreground.argv change codex->bash within TTL must bust _sbModelsMemo');

  const navCtrlSrc = fs.readFileSync(new URL('../mods/chat-layout/lib/nav-controller.js', import.meta.url), 'utf8');
  assert.equal(navCtrlSrc.includes('computeHiddenCtx(live)'), true);
  assert.equal((navCtrlSrc.match(/buildChannelItems\([^\n]*hiddenAddrs/g) || []).length >= 3, true, 'nav-controller must pass hiddenAddrs to all buildChannelItems call sites');
  assert.equal(navCtrlSrc.includes('pinnedAddrs'), true, 'nav-controller must thread pinnedAddrs into buildChannelItems');
  assert.equal(isDetachedSubagentTerminal({ address: 'windows/t2r9', name: 'blind-critic-b-untangled', template: 'codex-reviewer', where: 'seoul-dengoku / 캐릭터 만들기', state: 'live' }), true, 'subagent template must classify custom-named lane as subagent');
});
