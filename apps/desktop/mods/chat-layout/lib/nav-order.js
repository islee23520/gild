import { orderAgentsBySpaceOrder, resolveOrderedSpaces } from './agent-order.js';
import { makeRoomAddress } from './project-room.js';
import { buildPriorityAgentGroups } from './sidebar-herdr-model.js';
import { describeUnassignedTerminal, isDetachedSubagentTerminal, isInternalHiddenTerminal, isUnassignedAgentTerminal } from './unassigned-hc.js';

export const VISIBLE_AGENT_ORDER_KEY = 'chat-layout.visible-agent-order';
export const VISIBLE_WORKSPACE_ORDER_KEY = 'chat-layout.visible-workspace-order';
export const TOP_QUICK_ENTRIES_KEY = 'chat-layout.top-quick-entries';

export const collectVisibleWorkspaceOrder = ({ activeTab = 'spaces', spacesModel = null, agentsModel = null, collapsedMap = null } = {}) => {
  const seen = new Set(), out = [];
  const pushSpace = (spaceId, cwd = '', primaryAddress = '') => {
    const sid = String(spaceId || '').trim();
    if (!sid || sid.startsWith('hc:') || seen.has(`space:${sid}`)) return;
    seen.add(`space:${sid}`);
    out.push({ kind: 'space', id: sid, spaceId: sid, cwd: String(cwd || ''), primaryAddress: String(primaryAddress || '') });
  };
  const pushUnassigned = (address, isAgent = true) => {
    const addr = String(address || '').trim();
    if (!addr || seen.has(`unassigned:${addr}`)) return;
    seen.add(`unassigned:${addr}`);
    out.push({ kind: 'unassigned', id: `hc:${addr}`, address: addr, isAgent: Boolean(isAgent) });
  };
  const pushAgentItem = (item) => {
    const sid = String(item?.spaceId || '').trim();
    if (sid && !sid.startsWith('hc:')) pushSpace(sid, '', item?.address || '');
    else if (item?.address) pushUnassigned(item.address, true);
  };
  if (activeTab === 'priority' && agentsModel?.groups) {
    for (const grp of buildPriorityAgentGroups(agentsModel, collapsedMap)) if (!grp.folded) for (const item of grp.items) pushAgentItem(item);
    return out;
  }
  if (activeTab === 'agents' && agentsModel?.groups) {
    for (const grp of agentsModel.groups) for (const item of (grp.items || [])) pushAgentItem(item);
    if (out.length > 0) return out;
  }
  if (spacesModel?.groups) {
    for (const grp of spacesModel.groups) {
      for (const sp of (grp.spaces || [])) {
        if (sp?.isUnassigned && sp.unassignedAddress) pushUnassigned(sp.unassignedAddress, Boolean(sp.isUnassignedAgent));
        else if (sp?.space?.id || sp?.id) pushSpace(sp.space?.id || sp.id, sp.cwd || '', sp.primaryAgent?.address || '');
      }
    }
  }
  return out;
};

export const buildRenderedWorkspaceOrder = (workspaces = [], unmatchedUnassigned = []) => {
  const out = [];
  const seen = new Set();
  for (const w of Array.isArray(workspaces) ? workspaces : []) {
    const sp = w?.primary;
    const sid = String(sp?.space?.id || sp?.id || '').trim();
    if (!sid || sid.startsWith('hc:') || seen.has(`space:${sid}`)) continue;
    seen.add(`space:${sid}`);
    const spaceIds = [...new Set((Array.isArray(w?.spaces) ? w.spaces : [sp]).map((x) => String(x?.space?.id || x?.id || '').trim()).filter((id) => id && !id.startsWith('hc:')))];
    out.push({ kind: 'space', id: sid, spaceId: sid, spaceIds, cwd: String(sp?.cwd || ''), primaryAddress: String(sp?.primaryAgent?.address || '') });
  }
  for (const u of Array.isArray(unmatchedUnassigned) ? unmatchedUnassigned : []) {
    const addr = String(u?.unassignedAddress || u?.address || '').trim();
    if (!addr || seen.has(`unassigned:${addr}`)) continue;
    seen.add(`unassigned:${addr}`);
    out.push({ kind: 'unassigned', id: `hc:${addr}`, address: addr, isAgent: Boolean(u?.isUnassignedAgent ?? u?.isAgent ?? true) });
  }
  return out;
};

export const serializeVisibleWorkspaceOrderKey = (list = []) =>
  (Array.isArray(list) ? list : [])
    .map((e) => (e?.kind === 'unassigned'
      ? `u:${e.address}:${e.isAgent ? 1 : 0}`
      : `s:${e?.spaceId || ''}:${Array.isArray(e?.spaceIds) ? e.spaceIds.join(',') : ''}:${e?.cwd || ''}:${e?.primaryAddress || ''}`))
    .join('\n');

export const orderItemsByVisibleAgentOrder = (items = [], visibleAgentOrder = []) => {
  const list = Array.isArray(items) ? items : [];
  const strict = Boolean(visibleAgentOrder && !Array.isArray(visibleAgentOrder) && visibleAgentOrder.strict);
  const vis = Array.isArray(visibleAgentOrder) ? visibleAgentOrder : (Array.isArray(visibleAgentOrder?.items) ? visibleAgentOrder.items : []);
  if (strict) {
    const byAddr = new Map(list.map((it) => [it?.address, it]));
    const ordered = [], used = new Set();
    for (const addr of vis) { const hit = byAddr.get(addr); if (hit && !used.has(addr)) { used.add(addr); ordered.push(hit); } }
    return ordered;
  }
  if (list.length <= 1 || vis.length === 0) return [...list];
  const byAddr = new Map(list.map((it) => [it?.address, it]));
  const ordered = [], used = new Set();
  for (const addr of vis) { const hit = byAddr.get(addr); if (hit && !used.has(addr)) { used.add(addr); ordered.push(hit); } }
  for (const it of list) if (it?.address && !used.has(it.address)) { used.add(it.address); ordered.push(it); }
  return ordered;
};

export const resolveOrderedWorkspaceTargets = ({
  visibleWorkspaceOrder = [],
  visibleAgentOrder = [],
  spaceList = [],
  allPanes = [],
  allAgents = [],
  liveTerminals = [],
  savedSpaceOrder = [],
  hiddenAddrs = null,
} = {}) => {
  const spacesArr = Array.isArray(spaceList) ? spaceList : [];
  const spaceById = new Map(spacesArr.filter((s) => s?.id).map((s) => [s.id, s]));
  const liveByAddr = new Map((Array.isArray(liveTerminals) ? liveTerminals : []).filter((t) => t?.address).map((t) => [t.address, t]));
  const panesBySpace = new Map();
  for (const p of Array.isArray(allPanes) ? allPanes : []) if (p?.space) (panesBySpace.get(p.space) || panesBySpace.set(p.space, []).get(p.space)).push(p);
  const isHiddenOnlySpace = (sp) => {
    const spPanes = panesBySpace.get(sp?.id) || [];
    if (spPanes.length === 0) return isInternalHiddenTerminal({ name: sp?.name || '', where: '' });
    return spPanes.every((p) => { const tm = liveByAddr.get(p?.terminal); return Boolean((p?.terminal && hiddenAddrs?.has?.(p.terminal)) || (tm && (isInternalHiddenTerminal(tm) || isDetachedSubagentTerminal(tm)))); });
  };
  const out = [], seen = new Set();
  const add = (entry) => {
    if (!entry) return;
    if (entry.kind === 'space') {
      const sid = String(entry.spaceId || '').trim();
      const rawIds = Array.isArray(entry.spaceIds) ? entry.spaceIds.map((x) => String(x || '').trim()).filter((x) => spaceById.has(x)) : [];
      const primaryId = spaceById.has(sid) ? sid : (rawIds[0] || '');
      if (!primaryId || seen.has(`space:${primaryId}`)) return;
      const spaceIds = rawIds.length ? [...new Set([primaryId, ...rawIds])] : [primaryId];
      for (const id of spaceIds) seen.add(`space:${id}`);
      out.push({ kind: 'space', id: primaryId, spaceId: primaryId, spaceIds, cwd: String(entry.cwd || ''), primaryAddress: String(entry.primaryAddress || '') });
    } else if (entry.kind === 'unassigned') {
      const addr = String(entry.address || '').trim();
      const tm = liveByAddr.get(addr);
      if (!addr || !tm || seen.has(`unassigned:${addr}`) || hiddenAddrs?.has?.(addr) || isInternalHiddenTerminal(tm) || isDetachedSubagentTerminal(tm)) return;
      seen.add(`unassigned:${addr}`);
      out.push({ kind: 'unassigned', id: `hc:${addr}`, address: addr, isAgent: entry.isAgent !== undefined ? Boolean(entry.isAgent) : isUnassignedAgentTerminal(tm) });
    }
  };

  const isEnvelope = Boolean(visibleWorkspaceOrder && !Array.isArray(visibleWorkspaceOrder) && Array.isArray(visibleWorkspaceOrder.items));
  if (isEnvelope) {
    const known = new Set(Array.isArray(visibleWorkspaceOrder.knownSpaceIds) ? visibleWorkspaceOrder.knownSpaceIds : []);
    for (const entry of visibleWorkspaceOrder.items) add(entry);
    if (!visibleWorkspaceOrder.filtered) {
      for (const sp of resolveOrderedSpaces(spacesArr, savedSpaceOrder)) {
        if (!known.has(sp.id) && !isHiddenOnlySpace(sp)) add({ kind: 'space', spaceId: sp.id });
      }
    }
    return out;
  }
  if (Array.isArray(visibleWorkspaceOrder) && visibleWorkspaceOrder.length > 0) {
    for (const entry of visibleWorkspaceOrder) add(entry);
    if (out.length > 0) return out;
  }

  const paneByTerm = new Map((Array.isArray(allPanes) ? allPanes : []).filter((p) => p?.terminal).map((p) => [p.terminal, p]));
  const agentByAddr = new Map((Array.isArray(allAgents) ? allAgents : []).filter((a) => a?.address).map((a) => [a.address, a]));
  const visAgentList = Array.isArray(visibleAgentOrder) ? visibleAgentOrder : (Array.isArray(visibleAgentOrder?.items) ? visibleAgentOrder.items : []);
  for (const addr of visAgentList) {
    const ag = agentByAddr.get(addr), p = paneByTerm.get(addr), sid = ag?.space || p?.space || '';
    if (sid && spaceById.has(sid) && !isHiddenOnlySpace(spaceById.get(sid))) add({ kind: 'space', spaceId: sid, primaryAddress: addr });
    else if (liveByAddr.has(addr)) add({ kind: 'unassigned', address: addr });
  }
  for (const sp of resolveOrderedSpaces(spacesArr, savedSpaceOrder)) if (!isHiddenOnlySpace(sp)) add({ kind: 'space', spaceId: sp.id });
  return out;
};

const matchSpaceEntry = (t, sid) => Boolean(t?.kind === 'space' && sid && (t.spaceId === sid || (Array.isArray(t.spaceIds) && t.spaceIds.includes(sid))));

export const pickNextWorkspaceTarget = (targets = [], { currentTarget = null, activeSpaceId = '' } = {}, delta = 1) => {
  const list = Array.isArray(targets) ? targets : [];
  if (list.length === 0) return null;
  const step = delta < 0 ? -1 : 1;
  let idx = -1;
  if (currentTarget && !currentTarget.isDori) {
    if (currentTarget.isUnassigned || !currentTarget.spaceId) {
      idx = list.findIndex((t) => t.kind === 'unassigned' && t.address === currentTarget.address);
    } else {
      idx = list.findIndex((t) => matchSpaceEntry(t, currentTarget.spaceId));
    }
  }
  if (idx < 0 && activeSpaceId) {
    idx = list.findIndex((t) => matchSpaceEntry(t, activeSpaceId));
  }
  if (idx < 0) return list[step < 0 ? list.length - 1 : 0];
  return list[(idx + step + list.length) % list.length];
};

export const pickWorkspaceTargetByIndex = (targets = [], index1Based = 1) => {
  const list = Array.isArray(targets) ? targets : [];
  const n = Number(index1Based);
  if (!Number.isInteger(n) || n < 1 || n > list.length) return null;
  return list[n - 1] || null;
};

export const resolveVisibleTopTabTargets = ({
  currentTarget = null,
  activeSpaceObj = null,
  sidebarHidden = false,
  roomSessions = [],
  tabItems = [],
  allItems = [],
  topQuickEntries = [],
  visibleAgentOrder = [],
  navigableAgents = [],
  spaceList = [],
  allPanes = [],
  liveTerminals = [],
  savedSpaceOrder = [],
} = {}) => {
  const isDori = Boolean(currentTarget?.isDori);
  if (!isDori && activeSpaceObj?.id) {
    const baseSessions = Array.isArray(roomSessions) && roomSessions.length > 0 ? roomSessions : (Array.isArray(tabItems) ? tabItems : []);
    const mainSessions = baseSessions.filter((s) => s && !s.isSubAgent);
    if (mainSessions.length >= 2) {
      const wsCwd = currentTarget?.workspaceCwd || '';
      return {
        source: 'header-tabs',
        entries: [
          { kind: 'room', spaceId: activeSpaceObj.id, workspaceCwd: wsCwd, address: makeRoomAddress(activeSpaceObj.id, wsCwd) },
          ...mainSessions.slice(0, 12).map((item) => ({ kind: 'item', item, address: item.address })),
        ],
      };
    }
  }

  if (sidebarHidden && Array.isArray(topQuickEntries) && topQuickEntries.length > 0) {
    return {
      source: 'top-quick-strip',
      entries: topQuickEntries.map((entry) => ({
        kind: 'quick',
        entry,
        address: entry?.target?.address || entry?.primaryItem?.address || entry?.live?.address || '',
        spaceId: entry?.kind === 'space' ? (entry?.live?.id || entry?.spaceId || '') : '',
      })),
    };
  }

  const navArr = Array.isArray(navigableAgents) ? navigableAgents : [];
  const navAddrs = new Set(navArr.map((a) => a?.address).filter(Boolean));
  const liveByAddr = new Map((Array.isArray(liveTerminals) ? liveTerminals : []).filter((t) => t?.address).map((t) => [t.address, t]));
  const combined = [...navArr];
  const visAgentArr = Array.isArray(visibleAgentOrder) ? visibleAgentOrder : (Array.isArray(visibleAgentOrder?.items) ? visibleAgentOrder.items : []);
  for (const addr of visAgentArr) {
    if (navAddrs.has(addr)) continue;
    const tm = liveByAddr.get(addr);
    if (tm && !isInternalHiddenTerminal(tm) && !isDetachedSubagentTerminal(tm) && isUnassignedAgentTerminal(tm)) {
      navAddrs.add(addr);
      combined.push(describeUnassignedTerminal(tm));
    }
  }
  const fallbackOrdered = orderAgentsBySpaceOrder(combined, spaceList, allPanes, savedSpaceOrder);
  const visibleAgents = orderItemsByVisibleAgentOrder(fallbackOrdered, visibleAgentOrder);
  if (visibleAgents.length > 0) {
    return {
      source: 'visible-agents',
      entries: visibleAgents.map((item) => ({ kind: 'item', item, address: item.address })),
    };
  }

  const channelList = (Array.isArray(tabItems) && tabItems.length > 0) ? tabItems : (Array.isArray(allItems) ? allItems : []);
  return {
    source: 'channel-tabs',
    entries: channelList.map((item) => ({ kind: 'item', item, address: item.address })),
  };
};
