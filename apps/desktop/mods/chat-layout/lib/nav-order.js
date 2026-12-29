import { orderAgentsBySpaceOrder, resolveOrderedSpaces } from './agent-order.js';
import { makeRoomAddress } from './project-room.js';
import { describeUnassignedTerminal, isUnassignedAgentTerminal } from './unassigned-hc.js';

export const VISIBLE_AGENT_ORDER_KEY = 'chat-layout.visible-agent-order';
export const VISIBLE_WORKSPACE_ORDER_KEY = 'chat-layout.visible-workspace-order';
export const TOP_QUICK_ENTRIES_KEY = 'chat-layout.top-quick-entries';

export const collectVisibleWorkspaceOrder = ({ activeTab = 'spaces', spacesModel = null, agentsModel = null } = {}) => {
  const seen = new Set();
  const out = [];
  const pushSpace = (spaceId, cwd = '', primaryAddress = '') => {
    const sid = String(spaceId || '').trim();
    if (!sid || sid.startsWith('hc:')) return;
    const key = `space:${sid}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind: 'space', id: sid, spaceId: sid, cwd: String(cwd || ''), primaryAddress: String(primaryAddress || '') });
  };
  const pushUnassigned = (address, isAgent = true) => {
    const addr = String(address || '').trim();
    if (!addr) return;
    const key = `unassigned:${addr}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind: 'unassigned', id: `hc:${addr}`, address: addr, isAgent: Boolean(isAgent) });
  };

  if (activeTab === 'agents' && agentsModel?.groups) {
    for (const grp of agentsModel.groups) {
      for (const item of (grp.items || [])) {
        const sid = String(item?.spaceId || '').trim();
        if (sid && !sid.startsWith('hc:')) pushSpace(sid, '', item?.address || '');
        else if (item?.address) pushUnassigned(item.address, true);
      }
    }
    if (out.length > 0) return out;
  }

  if (spacesModel?.groups) {
    for (const grp of spacesModel.groups) {
      for (const sp of (grp.spaces || [])) {
        if (sp?.isUnassigned && sp.unassignedAddress) {
          pushUnassigned(sp.unassignedAddress, Boolean(sp.isUnassignedAgent));
        } else if (sp?.space?.id || sp?.id) {
          pushSpace(sp.space?.id || sp.id, sp.cwd || '', sp.primaryAgent?.address || '');
        }
      }
    }
  }
  return out;
};

export const serializeVisibleWorkspaceOrderKey = (list = []) =>
  (Array.isArray(list) ? list : [])
    .map((e) => (e?.kind === 'unassigned' ? `u:${e.address}:${e.isAgent ? 1 : 0}` : `s:${e?.spaceId || ''}:${e?.primaryAddress || ''}`))
    .join('\n');

export const orderItemsByVisibleAgentOrder = (items = [], visibleAgentOrder = []) => {
  const list = Array.isArray(items) ? items : [];
  const vis = Array.isArray(visibleAgentOrder) ? visibleAgentOrder : [];
  if (list.length <= 1 || vis.length === 0) return [...list];
  const byAddr = new Map(list.map((it) => [it?.address, it]));
  const ordered = [];
  const used = new Set();
  for (const addr of vis) {
    const hit = byAddr.get(addr);
    if (hit && !used.has(addr)) { used.add(addr); ordered.push(hit); }
  }
  for (const it of list) {
    if (it?.address && !used.has(it.address)) { used.add(it.address); ordered.push(it); }
  }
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
} = {}) => {
  const spacesArr = Array.isArray(spaceList) ? spaceList : [];
  const spaceById = new Map(spacesArr.filter((s) => s?.id).map((s) => [s.id, s]));
  const liveByAddr = new Map((Array.isArray(liveTerminals) ? liveTerminals : []).filter((t) => t?.address).map((t) => [t.address, t]));
  const out = [];
  const seen = new Set();
  const add = (entry) => {
    if (!entry) return;
    if (entry.kind === 'space') {
      const sid = String(entry.spaceId || '').trim();
      if (!sid || !spaceById.has(sid) || seen.has(`space:${sid}`)) return;
      seen.add(`space:${sid}`);
      out.push({ kind: 'space', id: sid, spaceId: sid, cwd: String(entry.cwd || ''), primaryAddress: String(entry.primaryAddress || '') });
    } else if (entry.kind === 'unassigned') {
      const addr = String(entry.address || '').trim();
      const tm = liveByAddr.get(addr);
      if (!addr || !tm || seen.has(`unassigned:${addr}`)) return;
      seen.add(`unassigned:${addr}`);
      out.push({ kind: 'unassigned', id: `hc:${addr}`, address: addr, isAgent: entry.isAgent !== undefined ? Boolean(entry.isAgent) : isUnassignedAgentTerminal(tm) });
    }
  };

  if (Array.isArray(visibleWorkspaceOrder) && visibleWorkspaceOrder.length > 0) {
    for (const entry of visibleWorkspaceOrder) add(entry);
    if (out.length > 0) return out;
  }

  const paneByTerm = new Map((Array.isArray(allPanes) ? allPanes : []).filter((p) => p?.terminal).map((p) => [p.terminal, p]));
  const agentByAddr = new Map((Array.isArray(allAgents) ? allAgents : []).filter((a) => a?.address).map((a) => [a.address, a]));
  for (const addr of (Array.isArray(visibleAgentOrder) ? visibleAgentOrder : [])) {
    const ag = agentByAddr.get(addr);
    const p = paneByTerm.get(addr);
    const sid = ag?.space || p?.space || '';
    if (sid && spaceById.has(sid)) add({ kind: 'space', spaceId: sid, primaryAddress: addr });
    else if (liveByAddr.has(addr)) add({ kind: 'unassigned', address: addr });
  }
  for (const sp of resolveOrderedSpaces(spacesArr, savedSpaceOrder)) {
    add({ kind: 'space', spaceId: sp.id });
  }
  return out;
};

export const pickNextWorkspaceTarget = (targets = [], { currentTarget = null, activeSpaceId = '' } = {}, delta = 1) => {
  const list = Array.isArray(targets) ? targets : [];
  if (list.length === 0) return null;
  const step = delta < 0 ? -1 : 1;
  let idx = -1;
  if (currentTarget && !currentTarget.isDori) {
    if (currentTarget.isUnassigned || !currentTarget.spaceId) {
      idx = list.findIndex((t) => t.kind === 'unassigned' && t.address === currentTarget.address);
    } else {
      idx = list.findIndex((t) => t.kind === 'space' && t.spaceId === currentTarget.spaceId);
    }
  }
  if (idx < 0 && activeSpaceId) {
    idx = list.findIndex((t) => t.kind === 'space' && t.spaceId === activeSpaceId);
  }
  if (idx < 0) return list[step < 0 ? list.length - 1 : 0];
  return list[(idx + step + list.length) % list.length];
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
  for (const addr of (Array.isArray(visibleAgentOrder) ? visibleAgentOrder : [])) {
    if (navAddrs.has(addr)) continue;
    const tm = liveByAddr.get(addr);
    if (tm && isUnassignedAgentTerminal(tm)) {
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
