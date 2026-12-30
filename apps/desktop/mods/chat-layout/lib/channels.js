import { buildParentIndex, isSelfParent, resolveParentAddress } from './dori-visibility.js';
import { shortPath } from './format.js';
import {
  buildUniqueCwdRootMap, collectResolvedLiveChildren, describeUnassignedTerminal, hasExplicitPrimaryRole,
  hasLiveParentTerminal, isDetachedSubagentTerminal, isInternalHiddenTerminal, isNonAgentProgram,
  isUnassignedAgentTerminal, resolveAnchoredParent,
} from './unassigned-hc.js';

export const TARGET_KEY = 'chat-layout.target';
export const TARGET_SET_AT_KEY = 'chat-layout.target-set-at';
export const markExplicitTarget = (addr, setSharedFn) => {
  if (addr && typeof setSharedFn === 'function') setSharedFn(TARGET_SET_AT_KEY, { addr: String(addr), at: Date.now() });
};
export const isExplicitTargetFresh = (meta, addr, now = Date.now()) =>
  Boolean(addr && meta?.addr === addr && (now - (Number(meta.at) || 0)) < 2500);
export const APPEARANCE_KEY = 'chat-layout.appearance';
export const VIEW_MODE_KEY = 'chat-layout.view-mode';
export const ARTIFACT_KEY = 'chat-layout.artifact';
export const FEED_ARTIFACT_KEY = 'chat-layout:feed-artifact';
export const ARTIFACT_LIST_KEY = 'chat-layout.artifact-list';
export const SIDEBAR_PANEL_KEY = 'chat-layout:side-panel';
export const INSPECTOR_DATA_KEY = 'chat-layout:inspector-data';
export const REFRESH_PULSE_KEY = 'chat-layout:refresh-pulse';
export const DEFAULT_AGENT_KEY = 'chat-layout.default-agent', VERBOSE_KEY = 'chat-layout.verbose', NOTIFICATIONS_KEY = 'chat-layout.notifications', SOUNDS_KEY = 'chat-layout.sounds';
export const DORI_FEED_KEY = 'chat-layout.dori-feed', DORI_FEED_REV_KEY = 'chat-layout.dori-feed-rev', DORI_HC_KEY = 'chat-layout.dori-hc', DORI_ACTION_KEY = 'chat-layout.dori-action', DORI_HC_SENT_KEY = 'chat-layout.dori-hc-sent';
export const COMPOSER_INSERT_KEY = 'chat-layout.composer-insert', SIDEBAR_STATE_KEY = 'chat-layout.sidebar-state', SIDEBAR_STATE_REV_KEY = 'chat-layout.sidebar-state-rev', WORKSPACE_SYNC_KEY = 'chat-layout:workspace-sync';

const GUI_CONFIG_CMD_RE = /^\/(?:model|models|config|settings|approvals|permissions|effort|thinking)$/i;

export const isGuiConfigCommand = (rawCmd) => GUI_CONFIG_CMD_RE.test(String(rawCmd || '').trim());

export const resolveVerboseMode = (val) => (typeof val === 'boolean' ? val : true);

export const resolveViewMode = (val) => (val === 'terminal' ? 'terminal' : (val === 'split' ? 'split' : 'chat'));

export const resolveTargetMachine = (target) => {
  if (!target) return null;
  if (target.machine) return target.machine;
  const addr = String(target.address || '');
  if (addr.startsWith('dori://') || addr.startsWith('room://')) return null;
  return addr.includes('/') ? addr.split('/')[0] : null;
};

export const shouldTriggerTargetSync = ({ activeAddr, lastRenderedAddr, pulse, lastPulseSeq }) => {
  const switched = Boolean(activeAddr && activeAddr !== lastRenderedAddr);
  const pulsed = Boolean(pulse?.seq && pulse.seq !== lastPulseSeq && (!pulse.addr || pulse.addr === activeAddr));
  return {
    switched,
    pulsed,
    focus: Boolean(pulsed && pulse?.focus),
    nextPulseSeq: pulsed ? pulse.seq : (lastPulseSeq || 0),
  };
};

export const findNode = (node, id) => {
  if (!node || typeof node !== 'object') return null;
  if (node.id === id) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const hit = findNode(child, id);
      if (hit) return hit;
    }
  }
  return null;
};

export const isRealAgent = (a, tm = null) => Boolean(a && !isNonAgentProgram(a) && !(tm && isNonAgentProgram(tm)) && a?.program?.agent);

export const wantsTerminalView = (item, viewMode = 'chat') => {
  if (!item || item.isDori || item.isRoom || item.isSubAgent || item.paneId === null) return false;
  if (item.isAgent === false) return true;
  return resolveViewMode(viewMode) === 'terminal';
};

export const wantsSplitChatTerminal = (item, viewMode = 'chat') => {
  if (!item || item.isDori || item.isRoom || item.isSubAgent || item.paneId === null || item.isAgent === false) return false;
  return resolveViewMode(viewMode) === 'split';
};

export const describeAgent = (a, paneMap) => {
  const p = paneMap.get(a.pane), name = a.pane_name || a.program?.name || 'Agent';
  const sameTab = a.tab_name && a.program?.name && a.tab_name.toLowerCase() === a.program.name.toLowerCase();
  const tabLabel = a.tab_name && !sameTab ? a.tab_name : `tab #${a.tab_index}`, rawTitle = (a.title || '').trim();
  const title = rawTitle && rawTitle.toLowerCase() !== (a.program?.name || '').toLowerCase() && rawTitle.toLowerCase() !== (a.tab_name || '').toLowerCase() ? rawTitle : null;
  return {
    address: a.address, machine: a.address?.includes('/') ? a.address.split('/')[0] : null,
    cwd: p?.cwd || null, spaceId: a.space, tabId: a.tab, paneId: a.pane, name, tabLabel,
    spaceName: a.space_name || '', folder: shortPath(p?.cwd), branch: p?.branch || null,
    title, status: a.status, seq: a.seq, app: a.app || null, program: a.program, isAgent: isRealAgent(a), isSubAgent: false,
  };
};

export const describePane = (p, channel, tb, agentByTerm) => {
  const a = p.terminal ? agentByTerm.get(p.terminal) : null;
  if (a) return describeAgent(a, new Map([[p.pane, p]]));
  const name = p.name || p.program?.name || 'Terminal';
  const sameTab = tb?.name && p.program?.name && tb.name.toLowerCase() === p.program.name.toLowerCase();
  const tabLabel = tb?.name && !sameTab ? shortPath(tb.name) : `tab #${tb?.index ?? 1}`, rawTitle = (p.title || '').trim();
  const title = rawTitle && rawTitle.toLowerCase() !== name.toLowerCase() ? rawTitle : null;
  return {
    address: p.terminal, machine: p.terminal?.includes('/') ? p.terminal.split('/')[0] : null,
    cwd: p.cwd || null, spaceId: channel?.id || '', tabId: tb?.id || p.tab, paneId: p.pane, name, tabLabel,
    spaceName: channel?.name || '', folder: shortPath(p.cwd), branch: p.branch || null,
    title, status: p.status, seq: 0, program: p.program, isAgent: isRealAgent(p), isSubAgent: false,
  };
};

export const describeSubTerminal = (tm, parentItem) => {
  const cwd = tm.foreground?.cwd || tm.cwd || parentItem?.cwd || null;
  return {
    address: tm.address,
    machine: tm.address?.includes('/') ? tm.address.split('/')[0] : null,
    cwd,
    fgPid: tm.foreground?.pid || null,
    fgArgv: Array.isArray(tm.foreground?.argv) ? tm.foreground.argv : (Array.isArray(tm.argv) ? tm.argv : null),
    createdMs: tm.created_ms || null,
    spaceId: parentItem?.spaceId || '',
    tabId: parentItem?.tabId || null,
    paneId: null,
    parentAddress: parentItem?.address || tm.parent || null,
    name: tm.name || tm.program?.name || 'Sub-agent',
    tabLabel: `sub of ${parentItem?.address || tm.parent || ''}`,
    spaceName: parentItem?.spaceName || '',
    folder: shortPath(cwd),
    branch: null,
    title: (tm.title || '').trim() || null,
    status: typeof tm.status === 'string' ? tm.status : (tm.status?.state || null),
    statusTitle: (typeof tm.status === 'object' ? tm.status?.title : null) || null,
    seq: tm.status_ms || 0,
    app: tm.report?.app || tm.status?.app || null,
    where: tm.where || null,
    tmAgent: tm.agent || null,
    tmTemplate: tm.template || null,
    program: tm.program || null,
    isAgent: isUnassignedAgentTerminal(tm),
    isSubAgent: true,
  };
};

export const hasLiveAnchoredParent = (address, termByAddr, paneTermSet, agentAddrSet, parentIdx = null) =>
  resolveAnchoredParent(address, termByAddr, paneTermSet, agentAddrSet, null, parentIdx);

export const filterNavigableAgents = (allAgents = [], allPanes = [], liveTerminals = [], machineList = []) => {
  const termByAddr = new Map((liveTerminals || []).map((tm) => [tm.address, tm]));
  const real = (allAgents || []).filter((a) => {
    const tm = termByAddr.get(a?.address);
    if (tm && (isInternalHiddenTerminal(tm) || isDetachedSubagentTerminal(tm))) return false;
    return isRealAgent(a, tm) && (termByAddr.size === 0 || termByAddr.has(a?.address));
  });
  const paneTermSet = new Set((allPanes || []).map((p) => p?.terminal).filter(Boolean));
  const agentAddrSet = new Set(real.map((a) => a?.address).filter(Boolean));
  const parentIdx = buildParentIndex(liveTerminals, machineList);
  return real.filter((a) => !hasLiveAnchoredParent(a?.address, termByAddr, paneTermSet, agentAddrSet, parentIdx));
};

export const collectLiveChildren = (parentAddr, liveTerminals, seen = new Set(), opts = null) =>
  collectResolvedLiveChildren(parentAddr, liveTerminals, seen, opts);

export const buildChannelItems = (channel, allPanes, allAgents, liveTerminals, opts = null) => {
  if (!channel) return { tabItems: [], subItems: [], allItems: [] };
  const sm = opts?.sharedMaps;
  const agentByTerm = sm?.agentByTerm || new Map(allAgents.map((a) => [a.address, a]));
  const termByAddr = sm?.termByAddr || new Map(liveTerminals.map((tm) => [tm.address, tm]));
  const paneTermSet = sm?.paneTermSet || new Set(allPanes.map((p) => p?.terminal).filter(Boolean));
  const agentAddrSet = sm?.agentAddrSet || new Set(allAgents.filter(isRealAgent).map((a) => a?.address).filter(Boolean));
  const tabItems = [], subItems = [], seenSub = new Set(), orphanedSubs = [];
  const parentIdx = sm?.parentIdx || opts?.parentIdx || buildParentIndex(liveTerminals, opts?.machineList || []);
  const toTabItem = (p, tb, pTm) => {
    const item = describePane(p, channel, tb, agentByTerm), liveCwd = pTm?.foreground?.cwd || item.cwd || pTm?.cwd || null;
    item.cwd = liveCwd; item.folder = shortPath(liveCwd);
    item.fgPid = pTm?.foreground?.pid || null;
    item.fgArgv = Array.isArray(pTm?.foreground?.argv) ? pTm.foreground.argv : (Array.isArray(pTm?.argv) ? pTm.argv : null);
    item.createdMs = pTm?.created_ms || null; item.tmAgent = pTm?.agent || null;
    if (pTm && isNonAgentProgram(pTm)) item.isAgent = false;
    item.tmTemplate = pTm?.template || null; item.statusApp = pTm?.status?.app || item.statusApp || null; item.statusTitle = (typeof pTm?.status === 'object' ? pTm.status?.title : null) || item.statusTitle || null; item.where = pTm?.where || item.where || null;
    return item;
  };

  for (const tb of channel.tabs || []) {
    const tPanes = sm?.panesByTab ? (sm.panesByTab.get(tb.id) || []) : allPanes.filter((x) => x.tab === tb.id && x.terminal);
    for (const p of tPanes) {
      const pTm = termByAddr.get(p.terminal);
      if (opts?.hiddenAddrs?.has?.(p.terminal)) continue;
      if (pTm && (isInternalHiddenTerminal(pTm) || isDetachedSubagentTerminal(pTm))) continue;
      if (hasLiveAnchoredParent(p.terminal, termByAddr, paneTermSet, agentAddrSet, parentIdx)) continue;
      if (pTm?.parent && !hasExplicitPrimaryRole(pTm) && !isSelfParent(pTm.parent, p.terminal, parentIdx)) {
        orphanedSubs.push({ p, tb, pTm }); continue;
      }
      tabItems.push(toTabItem(p, tb, pTm));
    }
  }
  const isPinnedDeadOrphan = (o) => (opts?.pinnedAddrs instanceof Set ? opts.pinnedAddrs.has(o.pTm.address) : Boolean(o.pTm.isPinned)) && !resolveParentAddress(o.pTm.parent, o.pTm.address, parentIdx);
  for (let i = orphanedSubs.length - 1; i >= 0; i -= 1) {
    if (isPinnedDeadOrphan(orphanedSubs[i])) { const [o] = orphanedSubs.splice(i, 1); tabItems.push(toTabItem(o.p, o.tb, o.pTm)); }
  }
  if (opts?.tabsOnly) return { tabItems, subItems, allItems: tabItems };
  if (tabItems.length === 0 && orphanedSubs.length > 0) {
    for (const o of orphanedSubs.splice(0)) tabItems.push(toTabItem(o.p, o.tb, o.pTm));
  }
  const uniqueCwdRoots = buildUniqueCwdRootMap(liveTerminals, allPanes, allAgents, parentIdx), hid = opts?.hiddenAddrs || null;
  for (const item of tabItems) {
    const children = collectLiveChildren(item.address, liveTerminals, seenSub, item.isAgent ? { attachDetachedCwd: item.cwd, uniqueCwdRoots, parentIdx, hiddenAddrs: hid } : { parentIdx, hiddenAddrs: hid });
    item.subCount = children.length;
    for (const ch of children) subItems.push(describeSubTerminal(ch, item));
  }
  const fallbackRoot = tabItems.find((x) => x.isAgent) || tabItems[0] || null;
  if (fallbackRoot) {
    for (const { pTm } of orphanedSubs) {
      if (seenSub.has(pTm.address) || hid?.has?.(pTm.address)) continue;
      seenSub.add(pTm.address);
      fallbackRoot.subCount = (fallbackRoot.subCount || 0) + 1;
      subItems.push(describeSubTerminal(pTm, fallbackRoot));
      for (const ch of collectLiveChildren(pTm.address, liveTerminals, seenSub, { parentIdx, hiddenAddrs: hid })) {
        fallbackRoot.subCount += 1;
        subItems.push(describeSubTerminal(ch, fallbackRoot));
      }
    }
  }
  return { tabItems, subItems, allItems: [...tabItems, ...subItems] };
};

export const resolveTargetItem = (channel, allItems, savedAddr, focusedTerm, opts = {}) => {
  if (!channel || allItems.length === 0) return null;
  const activeTab = (channel.tabs || []).find((tb) => tb.active);
  if (typeof savedAddr === 'string') {
    const picked = allItems.find((it) => it.address === savedAddr);
    if (picked && (opts?.preferSaved || picked.isSubAgent || !activeTab || picked.tabId === activeTab.id)) return picked;
  }
  if (focusedTerm) {
    const focusedItem = allItems.find((it) => it.address === focusedTerm);
    if (focusedItem && (!activeTab || focusedItem.isSubAgent || focusedItem.tabId === activeTab.id)) return focusedItem;
  }
  if (activeTab) {
    const tabItem = allItems.find((it) => !it.isSubAgent && it.tabId === activeTab.id);
    if (tabItem) return tabItem;
  }
  return allItems.find((it) => it.status === 'blocked')
    || allItems.find((it) => it.isAgent)
    || allItems[0];
};

export const resolveActiveTarget = (channel, allItems, allAgents, paneMap, savedAddr, doriInfo, focusedTerm, makeDoriFn, liveTerminals = [], roomResolver = null, opts = {}) => {
  if (typeof savedAddr === 'string' && savedAddr.startsWith('dori://') && doriInfo?.detected && makeDoriFn) return makeDoriFn(doriInfo);
  if (typeof savedAddr === 'string' && savedAddr.startsWith('room://') && typeof roomResolver === 'function') { const rm = roomResolver(savedAddr); if (rm) return rm; }
  if (typeof savedAddr === 'string' && savedAddr && !allItems.some((it) => it.address === savedAddr)) {
    const liveTm = (liveTerminals || []).find((tm) => tm?.address === savedAddr && tm.state === 'live') || null;
    if (opts?.hiddenAddrs?.has?.(savedAddr) || (liveTm && isInternalHiddenTerminal(liveTm))) return resolveTargetItem(channel, allItems, null, focusedTerm, opts);
    const matchedAgent = (allAgents || []).filter((a) => isRealAgent(a, liveTm)).find((a) => a.address === savedAddr);
    if (matchedAgent && (opts?.preferSaved || (!matchedAgent.space && (!matchedAgent.pane || !paneMap?.has(matchedAgent.pane))))) {
      const base = describeAgent(matchedAgent, paneMap || new Map()), cwd = liveTm?.foreground?.cwd || base.cwd || liveTm?.cwd || null;
      return { ...base, paneId: paneMap?.has(matchedAgent.pane) ? base.paneId : null, cwd, folder: shortPath(cwd) || base.folder, fgPid: liveTm?.foreground?.pid || null, fgArgv: Array.isArray(liveTm?.foreground?.argv) ? liveTm.foreground.argv : (Array.isArray(liveTm?.argv) ? liveTm.argv : null), createdMs: liveTm?.created_ms || null, tmAgent: liveTm?.agent || null, tmTemplate: liveTm?.template || null, statusTitle: (typeof liveTm?.status === 'object' ? liveTm.status?.title : null) || null };
    }
    if (liveTm) return hasLiveParentTerminal(liveTm, liveTerminals) ? describeSubTerminal(liveTm, null) : describeUnassignedTerminal(liveTm);
  }
  return resolveTargetItem(channel, allItems, savedAddr, focusedTerm, opts);
};
