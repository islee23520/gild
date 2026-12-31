import { agents, focused, layout, machines, panes, run, setShared, shared, spaces, terminals } from 'herdr';
import { orderAgentsBySpaceOrder } from './agent-order.js';
import {
  DORI_FEED_KEY, DORI_HC_KEY, SIDEBAR_STATE_KEY, TARGET_KEY, TARGET_SET_AT_KEY, buildChannelItems, describeAgent, filterNavigableAgents, findNode, isExplicitTargetFresh, markExplicitTarget,
} from './channels.js';
import { DORI_INFO_KEY, isDoriAddress, makeDoriTarget, pickNextAgentTarget } from './dori-state.js';
import { collectDoriManagedAddresses } from './dori-visibility.js';
import {
  TOP_QUICK_ENTRIES_KEY, VISIBLE_AGENT_ORDER_KEY, VISIBLE_WORKSPACE_ORDER_KEY,
  orderItemsByVisibleAgentOrder, pickNextWorkspaceTarget, pickWorkspaceTargetByIndex, resolveOrderedWorkspaceTargets, resolveVisibleTopTabTargets,
} from './nav-order.js';
import { PINNED_KEY, collectPinnedAddrs } from './pins.js';
import { collectProjectSessions, isRoomAddress, makeRoomAddress, roomSpaceIdFromAddress } from './project-room.js';
import { describeUnassignedTerminal, isDetachedSubagentTerminal, isInternalHiddenTerminal, isUnassignedAgentTerminal } from './unassigned-hc.js';
import { selectWorkspaceTab, switchWorkspaceLayout } from './workspace-layout.js';

export const activeSpace = () => spaces().find((s) => s.active);

const LAST_NAV_WS_KEY = 'chat-layout.last-nav-workspace';
const computeHiddenCtx = (live, mList = machines(), allA = null, view = null) => {
  const doriInfo = shared(DORI_INFO_KEY);
  const doriHcData = shared(DORI_HC_KEY) || shared(DORI_FEED_KEY)?.hc || null;
  const hiddenAddrs = collectDoriManagedAddresses({ doriInfo, hcData: doriHcData, liveTerminals: live, machineList: mList });
  const pinnedAddrs = collectPinnedAddrs({ pins: shared(PINNED_KEY) || [], pinOverrides: view?.pinOverrides || null, allAgents: allA || agents() });
  return { mList, doriInfo, doriHcData, hiddenAddrs, pinnedAddrs };
};

const collectNavigableAgents = (allP, live, doriInfo, doriHcData, mList = machines()) => {
  const paneMap = new Map(allP.map((p) => [p.pane, p]));
  const hidden = collectDoriManagedAddresses({ doriInfo, hcData: doriHcData, liveTerminals: live, machineList: mList });
  return filterNavigableAgents(agents(), allP, live, mList).filter((a) => !hidden.has(a.address)).map((a) => describeAgent(a, paneMap));
};

const activateSessionItem = (view, cx, item, applyTargetView, hiddenAddrs = null) => {
  if (!item?.address || hiddenAddrs?.has?.(item.address)) return;
  setShared(LAST_NAV_WS_KEY, null);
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
  const { mList, doriInfo, doriHcData, hiddenAddrs } = computeHiddenCtx(live);
  const rawItems = collectNavigableAgents(allP, live, doriInfo, doriHcData, mList);
  const savedOrder = shared(SIDEBAR_STATE_KEY)?.spaceOrder || [];
  const rawVis = shared(VISIBLE_AGENT_ORDER_KEY);
  const visList = Array.isArray(rawVis) ? rawVis : (Array.isArray(rawVis?.items) ? rawVis.items : []);
  const rawAddrs = new Set(rawItems.map((it) => it.address));
  const liveByAddr = new Map(live.map((tm) => [tm.address, tm]));
  for (const addr of visList) {
    if (rawAddrs.has(addr) || hiddenAddrs.has(addr)) continue;
    const tm = liveByAddr.get(addr);
    if (tm && !isInternalHiddenTerminal(tm) && !isDetachedSubagentTerminal(tm) && isUnassignedAgentTerminal(tm)) {
      rawAddrs.add(addr); rawItems.push(describeUnassignedTerminal(tm));
    }
  }
  const fallbackItems = orderAgentsBySpaceOrder(rawItems, spaces(), allP, savedOrder);
  const agentItems = orderItemsByVisibleAgentOrder(fallbackItems, rawVis);
  const doriTarget = doriInfo?.detected ? makeDoriTarget(doriInfo) : null;
  const item = pickNextAgentTarget(agentItems, doriTarget, getCurrentTarget()?.address, delta);
  if (!item) return;
  activateSessionItem(view, cx, item, applyTargetView, hiddenAddrs);
};

const collectWorkspaceNavState = (view = null) => {
  const allSp = spaces(), allP = panes(), allA = agents(), live = terminals().filter((tm) => tm.state === 'live');
  const savedSpaceOrder = shared(SIDEBAR_STATE_KEY)?.spaceOrder || [];
  const hiddenCtx = computeHiddenCtx(live, machines(), allA, view);
  const targets = resolveOrderedWorkspaceTargets({
    visibleWorkspaceOrder: shared(VISIBLE_WORKSPACE_ORDER_KEY),
    visibleAgentOrder: shared(VISIBLE_AGENT_ORDER_KEY),
    spaceList: allSp, allPanes: allP, allAgents: allA, liveTerminals: live, savedSpaceOrder, hiddenAddrs: hiddenCtx.hiddenAddrs,
  });
  return { allSp, allP, allA, live, targets, hiddenCtx };
};

const activateWorkspaceTarget = (view, cx, next, { allSp, allP, allA, live, hiddenCtx }, applyTargetView, hadPending = false) => {
  if (!next) return;
  const { mList, hiddenAddrs, pinnedAddrs } = hiddenCtx || computeHiddenCtx(live, machines(), allA, view);
  if (next.kind === 'unassigned') {
    const tm = live.find((t) => t.address === next.address);
    if (!tm || hiddenAddrs.has(tm.address) || isInternalHiddenTerminal(tm) || isDetachedSubagentTerminal(tm)) return;
    if (!isUnassignedAgentTerminal(tm)) { setShared(LAST_NAV_WS_KEY, { kind: 'unassigned', spaceId: '', address: next.address, at: Date.now() }); run('terminal.peek', { terminal: next.address }); cx.notify(); return; }
    activateSessionItem(view, cx, describeUnassignedTerminal(tm), applyTargetView, hiddenAddrs);
    setShared(LAST_NAV_WS_KEY, { kind: 'unassigned', spaceId: '', address: next.address, at: Date.now() });
    return;
  }
  const nextSpace = allSp.find((s) => s.id === next.spaceId);
  if (!nextSpace) return;
  const { tabItems, allItems } = buildChannelItems(nextSpace, allP, allA, live, { machineList: mList, hiddenAddrs, pinnedAddrs });
  const mainTabs = tabItems.filter((it) => !it.isSubAgent);
  const mainAgents = mainTabs.filter((it) => it.isAgent !== false);
  if (mainAgents.length === 0 && mainTabs.length > 0) {
    activateSessionItem(view, cx, mainTabs[0], applyTargetView, hiddenAddrs);
    setShared(LAST_NAV_WS_KEY, { kind: 'space', spaceId: nextSpace.id, address: mainTabs[0].address || '', at: Date.now() });
    return;
  }
  const activeTabId = (nextSpace.tabs || []).find((tb) => tb.active)?.id || '';
  const preferred = (next.primaryAddress && mainAgents.find((it) => it.address === next.primaryAddress))
    || (activeTabId && mainAgents.find((it) => it.tabId === activeTabId))
    || mainAgents[0] || mainTabs[0] || allItems[0] || null;
  const defaultAddr = preferred?.address || '';
  setShared(LAST_NAV_WS_KEY, { kind: 'space', spaceId: nextSpace.id, address: defaultAddr, at: Date.now() });
  switchWorkspaceLayout({
    spaceId: nextSpace.id, workspaceCwd: next.cwd || '', defaultRoomAddr: defaultAddr,
    fallbackAddr: defaultAddr, layout, run, shared, setShared, cx, view, spaceActive: !hadPending && Boolean(nextSpace.active),
  });
  const chosen = shared(TARGET_KEY) || defaultAddr;
  if (chosen) markExplicitTarget(chosen, setShared);
  if (preferred?.tabId) run('tab.select', { id: preferred.tabId });
  cx.notify();
};

export const stepSpaceTarget = (view, cx, delta, applyTargetView, getCurrentTarget) => {
  const st = collectWorkspaceNavState(view);
  const cur = getCurrentTarget?.() || null, curSpId = activeSpace()?.id || '';
  const pending = shared(LAST_NAV_WS_KEY);
  const settled = Boolean(pending?.spaceId && curSpId === pending.spaceId);
  if (settled) setShared(LAST_NAV_WS_KEY, null);
  const usePending = Boolean(!settled && pending && (Date.now() - (Number(pending.at) || 0)) < 1500);
  const navCur = usePending
    ? (pending.kind === 'unassigned' ? { isUnassigned: true, address: pending.address, spaceId: '' } : { spaceId: pending.spaceId, address: pending.address || cur?.address || '' })
    : cur;
  const next = pickNextWorkspaceTarget(st.targets, { currentTarget: navCur, activeSpaceId: (usePending && pending.spaceId) || curSpId }, delta);
  activateWorkspaceTarget(view, cx, next, st, applyTargetView, usePending);
};

export const selectSpaceByIndex = (view, cx, index1Based, applyTargetView) => {
  const st = collectWorkspaceNavState(view);
  const pending = shared(LAST_NAV_WS_KEY);
  const hadPending = Boolean(pending && (Date.now() - (Number(pending.at) || 0)) < 1500);
  const next = pickWorkspaceTargetByIndex(st.targets, index1Based);
  activateWorkspaceTarget(view, cx, next, st, applyTargetView, hadPending);
};

const resolveTopTabList = (getCurrentTarget, view = null) => {
  const allSp = spaces(), allP = panes(), allA = agents(), live = terminals().filter((tm) => tm.state === 'live');
  const ch = activeSpace(), cur = getCurrentTarget?.() || null;
  const { mList, doriInfo, doriHcData, hiddenAddrs, pinnedAddrs } = computeHiddenCtx(live, machines(), allA, view);
  const { tabItems, allItems } = buildChannelItems(ch, allP, allA, live, { machineList: mList, hiddenAddrs, pinnedAddrs });
  const roomSessions = cur?.isRoom && ch
    ? collectProjectSessions({ space: ch, workspaceCwd: cur.workspaceCwd || '', allSpaces: allSp, allPanes: allP, allAgents: allA, liveTerminals: live, doriHcData, doriInfo })
    : tabItems;
  const sidebarHidden = Boolean(findNode(layout(), 'sidebar')?.hidden);
  const navigableAgents = collectNavigableAgents(allP, live, doriInfo, doriHcData, mList);
  const savedSpaceOrder = shared(SIDEBAR_STATE_KEY)?.spaceOrder || [];
  const res = resolveVisibleTopTabTargets({
    currentTarget: cur, activeSpaceObj: ch, sidebarHidden, roomSessions, tabItems, allItems,
    topQuickEntries: shared(TOP_QUICK_ENTRIES_KEY) || [],
    visibleAgentOrder: shared(VISIBLE_AGENT_ORDER_KEY) || [],
    navigableAgents, spaceList: allSp, allPanes: allP, liveTerminals: live, savedSpaceOrder,
  });
  return { ...res, entries: res.entries.filter((e) => !hiddenAddrs.has(e?.address)), hiddenAddrs };
};

const activateTopTabEntry = (view, cx, entry, applyTargetView, hiddenAddrs = null) => {
  if (!entry || hiddenAddrs?.has?.(entry.address)) return;
  setShared(LAST_NAV_WS_KEY, null);
  if (entry.kind === 'room') {
    selectWorkspaceTab({ roomAddr: entry.address, spaceId: entry.spaceId, workspaceCwd: entry.workspaceCwd || '', layout, run, shared, setShared, cx, view });
    markExplicitTarget(entry.address, setShared);
    cx.notify();
    return;
  }
  if (entry.kind === 'quick') {
    const qe = entry.entry;
    if (qe?.kind === 'dori' && qe.target) { activateSessionItem(view, cx, qe.target, applyTargetView, hiddenAddrs); return; }
    if (qe?.kind === 'space') {
      if (qe.primaryItem) { activateSessionItem(view, cx, qe.primaryItem, applyTargetView, hiddenAddrs); return; }
      if (qe.live?.id) { setShared(TARGET_KEY, null); run('space.select', { id: qe.live.id }); run('chat-layout.refresh'); cx.notify(); }
      return;
    }
    if (qe?.live) activateSessionItem(view, cx, qe.live, applyTargetView, hiddenAddrs);
    return;
  }
  if (entry.item) activateSessionItem(view, cx, entry.item, applyTargetView, hiddenAddrs);
};

export const stepTabTarget = (view, cx, delta, applyTargetView, getCurrentTarget) => {
  const { entries, hiddenAddrs } = resolveTopTabList(getCurrentTarget, view);
  if (!entries.length) return;
  const cur = getCurrentTarget?.() || null;
  const idx = entries.findIndex((e) => {
    if (cur?.isRoom) return e.kind === 'room' && e.address === cur.address;
    if (cur?.isDori) return e.kind === 'quick' && e.entry?.kind === 'dori';
    return Boolean((cur?.address && (e.address === cur.address || (cur.parentAddress && e.address === cur.parentAddress)))
      || (e.kind === 'quick' && e.entry?.active));
  });
  const next = entries[idx === -1 ? (delta < 0 ? entries.length - 1 : 0) : (idx + delta + entries.length) % entries.length];
  activateTopTabEntry(view, cx, next, applyTargetView, hiddenAddrs);
};

export const selectTabByIndex = (view, cx, index1Based, applyTargetView, getCurrentTarget) => {
  const n = Number(index1Based);
  if (!Number.isInteger(n) || n < 1) return;
  const { entries, hiddenAddrs } = resolveTopTabList(getCurrentTarget, view);
  const entry = entries[n - 1] || null;
  if (entry) activateTopTabEntry(view, cx, entry, applyTargetView, hiddenAddrs);
};

export const syncExternalSpaceTab = (view, cx, applyTargetView) => {
  const ch = activeSpace();
  const spaceId = ch?.id || '';
  const activeTabId = (ch?.tabs || []).find((tb) => tb.active)?.id || '';
  const focTerm = focused()?.terminal || '';
  const key = `${spaceId}|${activeTabId}|${focTerm}`;
  if (!view.lastSpaceTabKey) { view.lastSpaceTabKey = key; return; }
  if (view.lastSpaceTabKey === key) return;
  const prevParts = String(view.lastSpaceTabKey).split('|');
  const spaceOrTabChanged = prevParts[0] !== spaceId || prevParts[1] !== activeTabId;
  const pending = shared(LAST_NAV_WS_KEY);
  if (pending && (!pending.spaceId || pending.spaceId === spaceId || spaceId !== pending.spaceId)) setShared(LAST_NAV_WS_KEY, null);
  const curSaved = shared(TARGET_KEY), allA = agents(), live = terminals().filter((tm) => tm.state === 'live');
  const { mList, hiddenAddrs, pinnedAddrs } = computeHiddenCtx(live, machines(), allA, view);
  const { tabItems, allItems } = buildChannelItems(ch, panes(), allA, live, { machineList: mList, hiddenAddrs, pinnedAddrs });
  const savedBelongsToSpace = Boolean(curSaved && (isDoriAddress(curSaved) || allItems.some((it) => it.address === curSaved)));
  if (isExplicitTargetFresh(shared(TARGET_SET_AT_KEY), curSaved) && savedBelongsToSpace) return;
  view.lastSpaceTabKey = key;
  if (isRoomAddress(curSaved) && roomSpaceIdFromAddress(curSaved) === spaceId && !spaceOrTabChanged) return;
  if (!spaceOrTabChanged) {
    if (isDoriAddress(curSaved) || isRoomAddress(curSaved) || !focTerm || hiddenAddrs.has(focTerm) || focTerm === curSaved) return;
    const focItem = allItems.find((it) => it.address === focTerm);
    if (focItem) {
      setShared(TARGET_KEY, focItem.address);
      setShared(TARGET_SET_AT_KEY, null);
      applyTargetView(view, focItem, cx);
    }
    return;
  }
  if (isRoomAddress(curSaved) && roomSpaceIdFromAddress(curSaved) === spaceId) return;
  if (curSaved && activeTabId && allItems.some((it) => it.address === curSaved && (it.tabId === activeTabId || it.isSubAgent))) return;
  const item = (activeTabId && focTerm && !hiddenAddrs.has(focTerm) && tabItems.find((it) => it.tabId === activeTabId && it.address === focTerm))
    || (activeTabId && tabItems.find((it) => it.tabId === activeTabId))
    || tabItems[0] || allItems[0];
  if (item && !hiddenAddrs.has(item.address) && shared(TARGET_KEY) !== item.address) {
    setShared(TARGET_KEY, item.address);
    setShared(TARGET_SET_AT_KEY, null);
    applyTargetView(view, item, cx);
  }
};
