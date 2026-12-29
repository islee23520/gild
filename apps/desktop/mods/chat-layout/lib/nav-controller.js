import { agents, focused, layout, machines, panes, run, setShared, shared, spaces, terminals } from 'herdr';
import { orderAgentsBySpaceOrder } from './agent-order.js';
import {
  DORI_FEED_KEY, DORI_HC_KEY, SIDEBAR_STATE_KEY, TARGET_KEY, TARGET_SET_AT_KEY, buildChannelItems, describeAgent, filterNavigableAgents, findNode, isExplicitTargetFresh, markExplicitTarget,
} from './channels.js';
import { DORI_INFO_KEY, isDoriAddress, makeDoriTarget, pickNextAgentTarget } from './dori-state.js';
import { collectDoriManagedAddresses } from './dori-visibility.js';
import {
  TOP_QUICK_ENTRIES_KEY, VISIBLE_AGENT_ORDER_KEY, VISIBLE_WORKSPACE_ORDER_KEY,
  orderItemsByVisibleAgentOrder, pickNextWorkspaceTarget, resolveOrderedWorkspaceTargets, resolveVisibleTopTabTargets,
} from './nav-order.js';
import { collectProjectSessions, isRoomAddress, makeRoomAddress, roomSpaceIdFromAddress } from './project-room.js';
import { describeUnassignedTerminal, isUnassignedAgentTerminal } from './unassigned-hc.js';
import { selectWorkspaceTab, switchWorkspaceLayout } from './workspace-layout.js';

export const activeSpace = () => spaces().find((s) => s.active);

const collectNavigableAgents = (allP, live, doriInfo, doriHcData) => {
  const paneMap = new Map(allP.map((p) => [p.pane, p]));
  const hidden = collectDoriManagedAddresses({ doriInfo, hcData: doriHcData, liveTerminals: live, machineList: machines() });
  return filterNavigableAgents(agents(), allP, live).filter((a) => !hidden.has(a.address)).map((a) => describeAgent(a, paneMap));
};

const activateSessionItem = (view, cx, item, applyTargetView) => {
  if (!item?.address) return;
  setShared(TARGET_KEY, item.address);
  markExplicitTarget(item.address, setShared);
  if (!item.isDori && !item.isRoom) {
    if (item.spaceId) run('space.select', { id: item.spaceId });
    if (item.tabId) run('tab.select', { id: item.tabId });
    if (item.paneId) run('pane.focus', { pane: item.paneId });
  }
  applyTargetView(view, item, cx);
  cx.notify();
};

export const stepAgentTarget = (view, cx, delta, applyTargetView, getCurrentTarget) => {
  const allP = panes(), live = terminals().filter((tm) => tm.state === 'live');
  const doriInfo = shared(DORI_INFO_KEY);
  const doriHcData = shared(DORI_HC_KEY) || shared(DORI_FEED_KEY)?.hc || null;
  const rawItems = collectNavigableAgents(allP, live, doriInfo, doriHcData);
  const savedOrder = shared(SIDEBAR_STATE_KEY)?.spaceOrder || [];
  const visibleOrder = shared(VISIBLE_AGENT_ORDER_KEY) || [];
  const rawAddrs = new Set(rawItems.map((it) => it.address));
  const liveByAddr = new Map(live.map((tm) => [tm.address, tm]));
  for (const addr of visibleOrder) {
    if (rawAddrs.has(addr)) continue;
    const tm = liveByAddr.get(addr);
    if (tm && isUnassignedAgentTerminal(tm)) { rawAddrs.add(addr); rawItems.push(describeUnassignedTerminal(tm)); }
  }
  const fallbackItems = orderAgentsBySpaceOrder(rawItems, spaces(), allP, savedOrder);
  const agentItems = orderItemsByVisibleAgentOrder(fallbackItems, visibleOrder);
  const doriTarget = doriInfo?.detected ? makeDoriTarget(doriInfo) : null;
  const item = pickNextAgentTarget(agentItems, doriTarget, getCurrentTarget()?.address, delta);
  if (!item) return;
  activateSessionItem(view, cx, item, applyTargetView);
};

export const stepSpaceTarget = (view, cx, delta, applyTargetView, getCurrentTarget) => {
  const allSp = spaces(), allP = panes(), allA = agents(), live = terminals().filter((tm) => tm.state === 'live');
  const savedSpaceOrder = shared(SIDEBAR_STATE_KEY)?.spaceOrder || [];
  const targets = resolveOrderedWorkspaceTargets({
    visibleWorkspaceOrder: shared(VISIBLE_WORKSPACE_ORDER_KEY),
    visibleAgentOrder: shared(VISIBLE_AGENT_ORDER_KEY),
    spaceList: allSp, allPanes: allP, allAgents: allA, liveTerminals: live, savedSpaceOrder,
  });
  const next = pickNextWorkspaceTarget(targets, { currentTarget: getCurrentTarget?.() || null, activeSpaceId: activeSpace()?.id || '' }, delta);
  if (!next) return;
  if (next.kind === 'unassigned') {
    const tm = live.find((t) => t.address === next.address);
    if (!tm) return;
    if (!isUnassignedAgentTerminal(tm)) { run('terminal.peek', { terminal: next.address }); cx.notify(); return; }
    activateSessionItem(view, cx, describeUnassignedTerminal(tm), applyTargetView);
    return;
  }
  const nextSpace = allSp.find((s) => s.id === next.spaceId);
  if (!nextSpace) return;
  const { tabItems, allItems } = buildChannelItems(nextSpace, allP, allA, live);
  const mainTabs = tabItems.filter((it) => !it.isSubAgent);
  const mainAgents = mainTabs.filter((it) => it.isAgent !== false);
  if (mainAgents.length === 0 && mainTabs.length > 0) {
    activateSessionItem(view, cx, mainTabs[0], applyTargetView);
    return;
  }
  const single = mainTabs.length === 1 && mainAgents.length === 1 ? mainAgents[0] : null;
  const fallback = mainAgents[0] || allItems[0] || null;
  const defaultAddr = single ? single.address : makeRoomAddress(nextSpace.id, next.cwd || '');
  switchWorkspaceLayout({
    spaceId: nextSpace.id, workspaceCwd: next.cwd || '', defaultRoomAddr: defaultAddr,
    fallbackAddr: fallback?.address || '', layout, run, shared, setShared, cx, view, spaceActive: Boolean(nextSpace.active),
  });
  const chosen = shared(TARGET_KEY) || defaultAddr;
  if (chosen) markExplicitTarget(chosen, setShared);
  if (single?.tabId) run('tab.select', { id: single.tabId });
  cx.notify();
};

const resolveTopTabList = (getCurrentTarget) => {
  const allSp = spaces(), allP = panes(), allA = agents(), live = terminals().filter((tm) => tm.state === 'live');
  const ch = activeSpace(), cur = getCurrentTarget?.() || null;
  const { tabItems, allItems } = buildChannelItems(ch, allP, allA, live);
  const doriInfo = shared(DORI_INFO_KEY);
  const doriHcData = shared(DORI_HC_KEY) || shared(DORI_FEED_KEY)?.hc || null;
  const roomSessions = cur?.isRoom && ch
    ? collectProjectSessions({ space: ch, workspaceCwd: cur.workspaceCwd || '', allSpaces: allSp, allPanes: allP, allAgents: allA, liveTerminals: live, doriHcData, doriInfo })
    : tabItems;
  const sidebarHidden = Boolean(findNode(layout(), 'sidebar')?.hidden);
  const navigableAgents = collectNavigableAgents(allP, live, doriInfo, doriHcData);
  const savedSpaceOrder = shared(SIDEBAR_STATE_KEY)?.spaceOrder || [];
  return resolveVisibleTopTabTargets({
    currentTarget: cur, activeSpaceObj: ch, sidebarHidden, roomSessions, tabItems, allItems,
    topQuickEntries: shared(TOP_QUICK_ENTRIES_KEY) || [],
    visibleAgentOrder: shared(VISIBLE_AGENT_ORDER_KEY) || [],
    navigableAgents, spaceList: allSp, allPanes: allP, liveTerminals: live, savedSpaceOrder,
  });
};

const activateTopTabEntry = (view, cx, entry, applyTargetView) => {
  if (!entry) return;
  if (entry.kind === 'room') {
    selectWorkspaceTab({ roomAddr: entry.address, spaceId: entry.spaceId, workspaceCwd: entry.workspaceCwd || '', layout, run, shared, setShared, cx, view });
    markExplicitTarget(entry.address, setShared);
    cx.notify();
    return;
  }
  if (entry.kind === 'quick') {
    const qe = entry.entry;
    if (qe?.kind === 'dori' && qe.target) { activateSessionItem(view, cx, qe.target, applyTargetView); return; }
    if (qe?.kind === 'space') {
      if (qe.primaryItem) { activateSessionItem(view, cx, qe.primaryItem, applyTargetView); return; }
      if (qe.live?.id) { setShared(TARGET_KEY, null); run('space.select', { id: qe.live.id }); run('chat-layout.refresh'); cx.notify(); }
      return;
    }
    if (qe?.live) activateSessionItem(view, cx, qe.live, applyTargetView);
    return;
  }
  if (entry.item) activateSessionItem(view, cx, entry.item, applyTargetView);
};

export const stepTabTarget = (view, cx, delta, applyTargetView, getCurrentTarget) => {
  const { entries } = resolveTopTabList(getCurrentTarget);
  if (!entries.length) return;
  const cur = getCurrentTarget?.() || null;
  const idx = entries.findIndex((e) => {
    if (cur?.isRoom) return e.kind === 'room' && e.address === cur.address;
    if (cur?.isDori) return e.kind === 'quick' && e.entry?.kind === 'dori';
    return Boolean((cur?.address && (e.address === cur.address || (cur.parentAddress && e.address === cur.parentAddress)))
      || (e.kind === 'quick' && e.entry?.active));
  });
  const next = entries[idx === -1 ? (delta < 0 ? entries.length - 1 : 0) : (idx + delta + entries.length) % entries.length];
  activateTopTabEntry(view, cx, next, applyTargetView);
};

export const selectTabByIndex = (view, cx, index1Based, applyTargetView, getCurrentTarget) => {
  const n = Number(index1Based);
  if (!Number.isInteger(n) || n < 1) return;
  const { entries } = resolveTopTabList(getCurrentTarget);
  const entry = entries[n - 1] || null;
  if (entry) { activateTopTabEntry(view, cx, entry, applyTargetView); return; }
  const targetTab = (activeSpace()?.tabs || [])[n - 1] || null;
  if (targetTab?.id) run('tab.select', { id: targetTab.id });
};

export const syncExternalSpaceTab = (view, cx, applyTargetView) => {
  const ch = activeSpace();
  const spaceId = ch?.id || '';
  const activeTabId = (ch?.tabs || []).find((tb) => tb.active)?.id || '';
  const key = `${spaceId}|${activeTabId}`;
  if (!view.lastSpaceTabKey) { view.lastSpaceTabKey = key; return; }
  if (view.lastSpaceTabKey === key) return;
  const curSaved = shared(TARGET_KEY);
  const { tabItems, allItems } = buildChannelItems(ch, panes(), agents(), terminals().filter((tm) => tm.state === 'live'));
  const savedBelongsToSpace = Boolean(curSaved && (isDoriAddress(curSaved) || allItems.some((it) => it.address === curSaved)));
  if (isExplicitTargetFresh(shared(TARGET_SET_AT_KEY), curSaved) && savedBelongsToSpace) return;
  view.lastSpaceTabKey = key;
  if (isRoomAddress(curSaved) && roomSpaceIdFromAddress(curSaved) === spaceId) return;
  if (curSaved && activeTabId && allItems.some((it) => it.address === curSaved && (it.tabId === activeTabId || it.isSubAgent))) return;
  const focTerm = focused()?.terminal || '';
  const item = (activeTabId && focTerm && tabItems.find((it) => it.tabId === activeTabId && it.address === focTerm))
    || (activeTabId && tabItems.find((it) => it.tabId === activeTabId))
    || tabItems[0] || allItems[0];
  if (item && shared(TARGET_KEY) !== item.address) {
    setShared(TARGET_KEY, item.address);
    setShared(TARGET_SET_AT_KEY, null);
    applyTargetView(view, item, cx);
  }
};
