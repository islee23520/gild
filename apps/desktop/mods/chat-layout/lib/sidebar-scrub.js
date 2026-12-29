import { isSelfParent } from './dori-visibility.js';
import { buildPriorityAgentGroups } from './sidebar-herdr-model.js';
import { hasExplicitPrimaryRole, isDetachedSubagentTerminal, isInternalHiddenTerminal } from './unassigned-hc.js';

export const SIDEBAR_AUTO_HIDE_PX = 150;
export const SIDEBAR_DEFAULT_PX = 264;

export const shouldAutoHideSidebar = (width, view, now = Date.now()) => {
  const w = Number(width) || 0;
  if (w <= 0) return false;
  if (w >= SIDEBAR_AUTO_HIDE_PX) {
    if (view) view.sidebarSeenWide = true;
    return false;
  }
  if (!view?.sidebarSeenWide) return false;
  if (now - (view.lastAutoHideAt || 0) < 500) return false;
  view.lastAutoHideAt = now;
  view.sidebarSeenWide = false;
  return true;
};

export const collectVisibleSidebarAgentOrder = ({ activeTab = 'spaces', spacesModel = null, agentsModel = null, collapsedMap = null } = {}) => {
  const seen = new Set(), out = [];
  const push = (addr) => { if (addr && !seen.has(addr)) { seen.add(addr); out.push(addr); } };
  if (activeTab === 'priority' && agentsModel?.groups) {
    for (const grp of buildPriorityAgentGroups(agentsModel, collapsedMap)) if (!grp.folded) for (const item of grp.items) push(item?.address);
    return out;
  }
  if (activeTab === 'agents' && agentsModel?.groups) {
    for (const grp of agentsModel.groups) for (const item of (grp.items || [])) push(item?.address);
    return out;
  }
  if (spacesModel?.groups) {
    for (const grp of spacesModel.groups) {
      for (const sp of (grp.spaces || [])) {
        for (const a of (sp.agents || [])) push(a?.address);
        if (sp.primaryAgent?.address) push(sp.primaryAgent.address);
      }
    }
  }
  if (agentsModel?.groups) {
    for (const grp of agentsModel.groups) {
      for (const item of (grp.items || [])) push(item?.address);
    }
  }
  return out;
};

export const buildScrubTargets = ({ visibleOrder = [], doriTarget = null, chatAgents = [], agentsModel = null, paneMap = new Map() } = {}) => {
  const agentByAddr = new Map((Array.isArray(chatAgents) ? chatAgents : []).map((a) => [a?.address, a]));
  for (const grp of (agentsModel?.groups || [])) {
    for (const item of (grp.items || [])) {
      const a = item?.agent || item;
      if (a?.address && !agentByAddr.has(a.address)) agentByAddr.set(a.address, a);
    }
  }
  const out = [];
  if (doriTarget?.address) {
    out.push({
      address: doriTarget.address,
      label: doriTarget.name || 'Direct',
      status: doriTarget.status || 'idle',
      isDori: true,
      target: doriTarget,
    });
  }
  for (const addr of (Array.isArray(visibleOrder) ? visibleOrder : [])) {
    const a = agentByAddr.get(addr);
    if (!a) continue;
    const p = a.pane ? paneMap.get(a.pane) : null;
    const machine = addr.includes('/') ? addr.split('/')[0] : null;
    out.push({
      address: addr,
      label: a.space_name || a.title || a.program?.name || addr,
      status: a.status || 'idle',
      isDori: false,
      target: {
        address: addr,
        machine,
        cwd: p?.cwd || '',
        spaceId: a.space || '',
        tabId: a.tab || null,
        paneId: a.pane || null,
        name: a.pane_name || a.program?.name || addr,
        spaceName: a.space_name || '',
        program: a.program || null,
        status: a.status || 'idle',
        isAgent: true,
      },
    });
  }
  return out;
};

export const startFocusScrub = (view, address) => {
  if (!view || !address) return false;
  view.focusScrub = { active: true, lastAddr: address };
  return true;
};

export const stepFocusScrub = (view, address) => {
  const st = view?.focusScrub;
  if (!st?.active || !address || st.lastAddr === address) return false;
  st.lastAddr = address;
  return true;
};

export const endFocusScrub = (view) => {
  if (!view?.focusScrub?.active) return false;
  view.focusScrub = null;
  return true;
};

export const resolveScrubEntryAtY = (entries, localY, height) => {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const h = Number(height) || 0;
  const y = Number(localY);
  if (h <= 0 || !Number.isFinite(y)) return null;
  const ratio = Math.max(0, Math.min(0.9999, y / h));
  const idx = Math.floor(ratio * entries.length);
  return entries[Math.max(0, Math.min(entries.length - 1, idx))] || null;
};

export const resolveScrubEntryAtX = (entries, localX, width) => resolveScrubEntryAtY(entries, localX, width);

export const stepFocusByWheel = (
  view,
  deltaX,
  deltaY,
  entries,
  activeKey,
  now = Date.now(),
  opts = {},
) => {
  if (!view || !Array.isArray(entries) || entries.length < 2) return null;
  const dx = Number(deltaX) || 0;
  const dy = Number(deltaY) || 0;
  const raw = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
  if (raw === 0) return null;
  const threshold = Number(opts.threshold) > 0 ? Number(opts.threshold) : 28;
  const gestureGapMs = Number(opts.gestureGapMs) >= 0 ? Number(opts.gestureGapMs) : 260;
  const cooldownMs = Number(opts.cooldownMs) >= 0 ? Number(opts.cooldownMs) : 360;
  const reverseCooldownMs = Number(opts.reverseCooldownMs) >= 0 ? Number(opts.reverseCooldownMs) : 180;
  const keyOf = typeof opts.keyOf === 'function' ? opts.keyOf : ((e) => e?.address || e?.id || '');
  const st = view.focusWheel || (view.focusWheel = { acc: 0, lastAt: 0, steppedAt: 0, locked: false, lockedDir: 0 });
  const gap = now - st.lastAt;
  const curDir = raw < 0 ? 1 : -1;
  if (st.locked) {
    const reversed = st.lockedDir !== 0 && curDir !== st.lockedDir && (now - st.steppedAt) >= reverseCooldownMs;
    const paused = gap >= gestureGapMs && (now - st.steppedAt) >= cooldownMs;
    if (!reversed && !paused) {
      st.lastAt = now;
      st.acc = 0;
      return null;
    }
    st.locked = false;
    st.lockedDir = 0;
    st.acc = 0;
  } else if (gap > gestureGapMs || (st.acc !== 0 && st.acc * raw < 0)) {
    st.acc = 0;
  }
  st.lastAt = now;
  st.acc += raw;
  if (Math.abs(st.acc) < threshold) return null;
  const dir = st.acc < 0 ? 1 : -1;
  st.acc = 0;
  st.steppedAt = now;
  st.locked = true;
  st.lockedDir = dir;
  const curIdx = entries.findIndex((e) => keyOf(e) === activeKey || (activeKey === '' && e?.active));
  const baseIdx = curIdx >= 0 ? curIdx : 0;
  const nextIdx = opts.wrap
    ? (baseIdx + dir + entries.length) % entries.length
    : Math.max(0, Math.min(entries.length - 1, baseIdx + dir));
  if (nextIdx === baseIdx && curIdx >= 0) return null;
  return entries[nextIdx] || null;
};

export const buildAgentSubTrees = ({
  chatAgents = [],
  liveTerminals = [],
  termByAddr = new Map(),
  paneMap = new Map(),
  hiddenAddrs = new Set(),
  pinnedAddrs = new Set(),
  parentIdx = null,
  resolveParentAddress = null,
  uniqueCwdRoots = null,
} = {}) => {
  const listed = new Map(chatAgents.map((a) => [a.address, a.status || 'idle']));
  const childrenByParent = new Map();
  const normCk = (v) => { const s = String(v || '').trim().replace(/\\/g, '/').replace(/\/+$/, ''); return s ? (/^[A-Za-z]:/.test(s) ? s.toLowerCase() : s) : ''; };
  const machOf = (a) => (String(a || '').includes('/') ? String(a).split('/')[0] : '');
  for (const k of liveTerminals) {
    if (!k?.address || k.state !== 'live' || !k.parent || hiddenAddrs.has(k.address) || isInternalHiddenTerminal(k) || hasExplicitPrimaryRole(k) || isSelfParent(k.parent, k.address, parentIdx)) continue;
    const pAddr = (resolveParentAddress && parentIdx ? resolveParentAddress(k.parent, k.address, parentIdx) : '') || String(k.parent).trim();
    if (!pAddr || pAddr === k.address) continue;
    if (!childrenByParent.has(pAddr)) childrenByParent.set(pAddr, []);
    childrenByParent.get(pAddr).push(k);
  }
  if (uniqueCwdRoots instanceof Map) {
    for (const k of liveTerminals) {
      if (!k?.address || k.state !== 'live' || hiddenAddrs.has(k.address) || !isDetachedSubagentTerminal(k)) continue;
      if (k.parent && !isSelfParent(k.parent, k.address, parentIdx) && resolveParentAddress && parentIdx && resolveParentAddress(k.parent, k.address, parentIdx)) continue;
      const ck = normCk(k.foreground?.cwd || k.cwd);
      const owner = ck ? uniqueCwdRoots.get(`${machOf(k.address)}::${ck}`) : null;
      if (!owner || owner === k.address) continue;
      const list = childrenByParent.get(owner) || (childrenByParent.set(owner, []), childrenByParent.get(owner));
      if (!list.some((x) => x.address === k.address)) list.push(k);
    }
  }
  const buildTree = (parentAddr, depth = 0, seen = new Set([parentAddr])) => {
    if (depth > 3) return [];
    const kids = (childrenByParent.get(parentAddr) || []).filter((k) => !seen.has(k.address));
    return kids.flatMap((k, i) => {
      seen.add(k.address);
      const last = i === kids.length - 1;
      const rawSt = listed.has(k.address) ? listed.get(k.address) : (k.status === 'error' ? 'blocked' : (k.status === 'done' ? 'idle' : (k.status || 'idle')));
      return [
        { terminal: k, address: k.address, name: k.name || k.template || k.program?.name || k.address, status: rawSt, isLast: last, depth, hasPane: listed.has(k.address) },
        ...buildTree(k.address, depth + 1, seen),
      ];
    });
  };
  const rootBySpace = new Map();
  for (const a of chatAgents) {
    const tm = termByAddr.get(a.address);
    if (a?.space && (!tm?.parent || hasExplicitPrimaryRole(tm) || isSelfParent(tm.parent, a.address, parentIdx)) && !rootBySpace.has(a.space)) rootBySpace.set(a.space, a.address);
  }
  const nestedAddrs = new Set();
  const subsByParent = new Map();
  for (const a of chatAgents) {
    const subs = buildTree(a.address);
    subsByParent.set(a.address, subs);
    for (const s of subs) nestedAddrs.add(s.address);
  }
  for (const a of chatAgents) {
    const tm = termByAddr.get(a.address);
    if (!tm?.parent || nestedAddrs.has(a.address) || hasExplicitPrimaryRole(tm) || isSelfParent(tm.parent, a.address, parentIdx)) continue;
    const pRes = resolveParentAddress && parentIdx ? resolveParentAddress(tm.parent, a.address, parentIdx) : '';
    const hasLiveParent = Boolean(pRes && termByAddr.has(pRes));
    if (!hasLiveParent && pinnedAddrs?.has?.(a.address)) continue;
    nestedAddrs.add(a.address);
    const parentHidden = Boolean((pRes && hiddenAddrs.has(pRes)) || hiddenAddrs.has(String(tm.parent).trim()));
    const fallbackRoot = !parentHidden && a.space ? rootBySpace.get(a.space) : null;
    if (fallbackRoot && fallbackRoot !== a.address && !hiddenAddrs.has(a.address)) {
      const list = subsByParent.get(fallbackRoot) || [];
      if (!list.some((s) => s.address === a.address)) {
        list.push({ terminal: tm, address: a.address, name: tm.name || a.title || a.program?.name || a.address, status: a.status || 'idle', isLast: true, depth: 0, hasPane: true });
        for (const desc of buildTree(a.address, 1, new Set([fallbackRoot, a.address]))) {
          if (!list.some((s) => s.address === desc.address)) { list.push(desc); nestedAddrs.add(desc.address); }
        }
        subsByParent.set(fallbackRoot, list);
      }
    }
  }
  return { nestedAddrs, subsByParent };
};
