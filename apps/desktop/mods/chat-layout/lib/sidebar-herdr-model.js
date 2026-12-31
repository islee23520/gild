import { normalizeMachine } from './launcher.js';
import { isRealAgent, mergeClassifyMeta } from './channels.js';
import { buildParentIndex, isSelfParent, resolveParentAddress } from './dori-visibility.js';
import { collectPinnedAddrs } from './pins.js';
import { buildAgentSubTrees } from './sidebar-scrub.js';
import { classifySpaceRole, formatSpaceRoleMeta } from './space-role.js';
import { appendUnassignedSpaceRows, buildUniqueCwdRootMap, consolidateMap, hasExplicitPrimaryRole, isDetachedSubagentTerminal, isInternalHiddenTerminal, mergeUnassignedAgents } from './unassigned-hc.js';

export const SPACE_MARK_COLORS = ['#22a99a', '#e3814f', '#5b8def', '#8b7cf6', '#3fae6a', '#d9649a'];
export const SPACE_COLOR_MAP = {
  ansi6: '#22a99a', ansi3: '#e3814f', ansi4: '#5b8def',
  ansi5: '#8b7cf6', ansi2: '#3fae6a', ansi1: '#d9649a',
};

const hashIdx = (str, len) => {
  let h = 2166136261;
  for (const ch of String(str || '')) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return Math.abs(h) % len;
};

export const cleanSpaceLabel = (raw) => String(raw || '').trim().replace(/^#+\s*/, '');

export const spaceMarkGlyph = (name) => {
  const clean = cleanSpaceLabel(name);
  if (!clean) return '?';
  const chars = [...clean];
  return chars[0].toUpperCase();
};

export const spaceMarkColor = (spaceId, spaceName, sharedColors = null) => {
  const stored = sharedColors && spaceId ? sharedColors[spaceId] : null;
  if (typeof stored === 'string' && stored) {
    if (stored.startsWith('#')) return stored;
    if (SPACE_COLOR_MAP[stored]) return SPACE_COLOR_MAP[stored];
  }
  return SPACE_MARK_COLORS[hashIdx(spaceId || spaceName, SPACE_MARK_COLORS.length)];
};

export const formatGitTail = (spaceName, branch) => {
  const b = String(branch || '').trim();
  if (!b || b === 'main' || b === 'master' || b === 'HEAD') return '';
  if (b.toLowerCase() === cleanSpaceLabel(spaceName).toLowerCase()) return '';
  return b;
};

export const formatElapsedShort = (sinceMs, now = Date.now()) => {
  if (!sinceMs || sinceMs <= 0 || sinceMs > now) return '';
  const m = Math.floor((now - sinceMs) / 60000);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
};

const normAddr = (v) => String(v || '').trim();
const isHiddenOrSubagentMeta = (agent, tm, pane = null) => { const m = mergeClassifyMeta(agent, tm, pane); return isInternalHiddenTerminal(m) || isDetachedSubagentTerminal(m); };

const GENERIC_TAB_RE = /^(?:\d+|tab\s*#\d+|sub\s+of\b.*|antigravity|agy|claude(?:-code)?|codex|omo|agent|session|terminal|shell|sh|bash|zsh|fish|pwsh|powershell|cmd)$/i;

const parseWhereTab = (where) => { const s = String(where || '').trim(), idx = s.indexOf(' / '); return idx >= 0 ? s.slice(idx + 3).trim() : ''; };

export const resolveCustomTabLabel = (agent, termByAddr = null, tabNameById = null) => {
  const tm = agent?.address && termByAddr ? termByAddr.get(agent.address) : null;
  const progLow = String(agent?.program?.name || agent?.app || tm?.agent || '').trim().toLowerCase();
  for (const raw of [agent?.tab ? tabNameById?.get(agent.tab) : '', agent?.tab_name, agent?.tabLabel, parseWhereTab(tm?.where || agent?.where)]) {
    const s = String(raw || '').trim();
    if (s && !GENERIC_TAB_RE.test(s) && (!progLow || s.toLowerCase() !== progLow)) return s;
  }
  return '';
};

export const resolveAgentDetail = (agent, paneMap, termByAddr, tabNameById = null) => {
  const cleanAgentTitle = (raw) => String(raw || '').replace(/^(?:\[ [!.] \] |[^\p{L}\p{N}\p{Ps}\p{Pi}]+)/u, '').trim();
  const p = agent.pane ? paneMap.get(agent.pane) : null;
  const tm = agent.address ? termByAddr.get(agent.address) : null;
  const progName = String(agent.program?.name || agent.app || tm?.agent || '').trim();
  const progLow = progName.toLowerCase();
  const customTab = resolveCustomTabLabel(agent, termByAddr, tabNameById);
  if (customTab) return customTab;
  const rawTitle = cleanAgentTitle(agent.title || p?.title || tm?.title || '');
  const isPath = /^[~/]|^[A-Za-z]:\\/.test(rawTitle);
  if (rawTitle && !isPath && rawTitle.toLowerCase() !== progLow && rawTitle !== agent.address) return rawTitle;
  if (agent.pane_name && String(agent.pane_name).toLowerCase() !== progLow) return String(agent.pane_name).trim();
  return progName || String(agent.tab_name || '').trim() || agent.address || 'Agent';
};

export const buildPriorityAgentGroups = (agentsModel, collapsedMap = null) => {
  const allItems = (agentsModel?.groups || []).flatMap((g) => g.items || []);
  return [
    ['pri-blocked', '승인 대기', 'blocked', false, allItems.filter((i) => i.status === 'blocked')],
    ['pri-working', '작업 중', 'working', false, allItems.filter((i) => i.status === 'working')],
    ['pri-done', '완료', 'done', false, allItems.filter((i) => i.status === 'done')],
    ['pri-idle', '대기 중', 'idle', true, allItems.filter((i) => i.status !== 'blocked' && i.status !== 'working' && i.status !== 'done')],
  ].filter((b) => b[4].length > 0).map(([id, label, status, defaultFolded, items]) => ({
    id, label, status, defaultFolded, items,
    folded: collapsedMap instanceof Map && collapsedMap.has(`herdr-ag:${id}`) ? Boolean(collapsedMap.get(`herdr-ag:${id}`)) : defaultFolded,
  }));
};

export const buildHerdrSpacesModel = ({
  machineList = [],
  spaceList = [],
  allPanes = [],
  liveTerminals = [],
  allAgents = [],
  hiddenAddrs = new Set(),
  pinnedAddrs = null,
  spaceOrder = [],
  archivedSet = new Set(),
  query = '',
}) => {
  const q = String(query || '').trim().toLowerCase();
  const normHidden = new Set([...(hiddenAddrs || [])].map(normAddr).filter(Boolean));
  const normPinned = pinnedAddrs instanceof Set ? new Set([...pinnedAddrs].map(normAddr).filter(Boolean)) : null;
  const termByAddr = consolidateMap(liveTerminals, (tm) => normAddr(tm?.address));
  const spaceParentIdx = buildParentIndex(liveTerminals, machineList);
  const spaceById = new Map((Array.isArray(spaceList) ? spaceList : []).filter((s) => s?.id).map((s) => [s.id, s]));
  const paneByTerminal = consolidateMap(allPanes, (p) => normAddr(p?.terminal)), panesBySpace = new Map();
  for (const p of allPanes) if (p?.space) (panesBySpace.get(p.space) || panesBySpace.set(p.space, []).get(p.space)).push(p);
  const agentByAddr = consolidateMap(allAgents, (a) => normAddr(a?.address)), allAgentAddrs = new Set(), agentsBySpace = new Map(), seenSpAg = new Set();
  for (const a of allAgents) {
    const addr = normAddr(a?.address), ag = agentByAddr.get(addr) || a, tm = termByAddr.get(addr), p = paneByTerminal.get(addr);
    if (!isRealAgent(ag, tm)) continue;
    if (addr) allAgentAddrs.add(addr);
    const spKey = `${a?.space || ''}::${addr}`;
    if (!a?.space || seenSpAg.has(spKey)) continue;
    const isPinnedAddr = normPinned ? normPinned.has(addr) : Boolean(ag.pinned || a.pinned);
    const pinnedOrphan = Boolean(tm?.parent && isPinnedAddr && !resolveParentAddress(tm.parent, addr, spaceParentIdx));
    if (!normHidden.has(addr) && (!tm?.parent || hasExplicitPrimaryRole(mergeClassifyMeta(ag, tm, p)) || isSelfParent(tm.parent, addr, spaceParentIdx) || pinnedOrphan) && !isHiddenOrSubagentMeta(ag, tm, p)) {
      seenSpAg.add(spKey);
      (agentsBySpace.get(a.space) || agentsBySpace.set(a.space, []).get(a.space)).push(a);
    }
  }

  const orderIdx = new Map((Array.isArray(spaceOrder) ? spaceOrder : []).map((id, i) => [id, i]));
  const sortedSpaces = [...spaceList].sort((a, b) => {
    const ai = orderIdx.has(a.id) ? orderIdx.get(a.id) : 99999;
    const bi = orderIdx.has(b.id) ? orderIdx.get(b.id) : 99999;
    return ai - bi;
  });

  const machineMap = new Map();
  const ensureMachine = (rawName, info = null) => {
    const norm = normalizeMachine(rawName);
    const id = norm || '__local__';
    if (!machineMap.has(id)) {
      const ready = !norm || info?.layout === 'ready' || info?.state === 'connected';
      machineMap.set(id, { id, name: norm, label: norm || 'This computer', ready, spaces: [] });
    }
    return machineMap.get(id);
  };
  ensureMachine(null, { layout: 'ready' });
  for (const m of machineList) ensureMachine(m?.name, m);

  let totalSpaces = 0;
  for (const s of sortedSpaces) {
    const mach = normalizeMachine(s?.machine);
    const spPanes = panesBySpace.get(s.id) || [];
    const spAgents = agentsBySpace.get(s.id) || [];
    const visPanes = spPanes.filter((p) => { const t = normAddr(p?.terminal); return !((t && normHidden.has(t)) || isHiddenOrSubagentMeta(agentByAddr.get(t), termByAddr.get(t), p)); });
    if ((spPanes.length > 0 && visPanes.length === 0) || (spAgents.length === 0 && isInternalHiddenTerminal({ name: s?.name || '', where: '' }))) continue;
    const cwd = visPanes.find((p) => p?.cwd)?.cwd
      || visPanes.map((p) => termByAddr.get(p.terminal)?.foreground?.cwd || termByAddr.get(p.terminal)?.cwd).find(Boolean)
      || '';
    const branch = visPanes.find((p) => p?.branch)?.branch || '';
    const name = cleanSpaceLabel(s.name || 'space');
    const gitTail = formatGitTail(name, branch);
    const role = classifySpaceRole({
      space: s, spacePanes: visPanes, spaceAgents: spAgents, allAgentAddrs,
      termByAddr, parentIdx: spaceParentIdx, spaceById, paneByTerminal, hiddenAddrs,
    });
    const roleMeta = formatSpaceRoleMeta(role);
    const archKey = `${mach || 'local'}::space::${s.id}`;
    if (archivedSet.has(archKey)) continue;
    const roleSearch = [roleMeta?.label, roleMeta?.parentHint, role.primaryParent?.spaceName].filter(Boolean).join(' ');
    if (q && !`${name} ${gitTail} ${cwd} ${mach || 'local'} ${roleSearch}`.toLowerCase().includes(q)) continue;
    const grp = ensureMachine(mach);
    const primaryAgent = spAgents.find((a) => a.status === 'blocked') || spAgents.find((a) => a.focused) || spAgents[0] || null;
    const isWorktree = Boolean(cwd && /(?:^|[\\/])[^\\/]+-(?:wt|worktree|v\d+|feat|fix)(?:$|[\\/])/i.test(cwd));
    const isShellOnly = role.roleKind === 'child-shell' || role.roleKind === 'shell';
    grp.spaces.push({
      space: s, id: s.id, machine: mach, name, cwd, branch, gitTail, isWorktree,
      active: Boolean(s.active), status: isShellOnly ? null : (role.activityStatus || s.status || null),
      agentCount: spAgents.length, agents: spAgents, primaryAgent, panes: visPanes, role, archiveKey: archKey,
    });
    totalSpaces += 1;
  }

  const spaceMergedLive = [...termByAddr.entries()].map(([addr, tm]) => ({ ...mergeClassifyMeta(agentByAddr.get(addr), tm, paneByTerminal.get(addr)), address: addr }));
  totalSpaces += appendUnassignedSpaceRows({
    liveTerminals: spaceMergedLive, allPanes, allAgents, spaceList, machineList, hiddenAddrs: normHidden, archivedSet, query: q, ensureMachine,
  });

  const groups = [...machineMap.values()]
    .filter((g) => g.spaces.length > 0 || !q)
    .sort((a, b) => {
      if (a.name === null && b.name !== null) return -1;
      if (b.name === null && a.name !== null) return 1;
      return a.label.localeCompare(b.label);
    });
  return { groups, totalSpaces, multiMachine: groups.length > 1 };
};

export const buildHerdrAgentsModel = ({
  chatAgents = [], allAgents = null, liveTerminals = [], paneMap = new Map(), pins = [], pinOverrides = null,
  spacesModel = null, spaceList = [], spaceRankMap = null, hiddenAddrs = new Set(), machineList = [], query = '', changedMap = {}, now = Date.now(),
}) => {
  const q = String(query || '').trim().toLowerCase(), termByAddr = consolidateMap(liveTerminals, (tm) => normAddr(tm?.address));
  const tabNameById = new Map();
  for (const sp of (Array.isArray(spaceList) ? spaceList : [])) {
    for (const tb of (Array.isArray(sp?.tabs) ? sp.tabs : [])) if (tb?.id && tb?.name) tabNameById.set(tb.id, String(tb.name).trim());
  }
  const parentIdx = buildParentIndex(liveTerminals, machineList);
  const spaceRank = spaceRankMap instanceof Map ? spaceRankMap : new Map();
  if (!(spaceRankMap instanceof Map) && spacesModel?.groups) {
    let idx = 0;
    for (const g of spacesModel.groups) {
      for (const sp of (g.spaces || [])) {
        if (sp?.id && !spaceRank.has(sp.id)) { spaceRank.set(sp.id, idx); idx += 1; }
      }
    }
  }

  const paneByTerm = consolidateMap([...paneMap.values()], (p) => normAddr(p?.terminal));
  const agentByAddr = consolidateMap([...(Array.isArray(allAgents) ? allAgents : []), ...(Array.isArray(chatAgents) ? chatAgents : [])], (a) => normAddr(a?.address));
  const mergedTermByAddr = new Map();
  for (const [addr, tm] of termByAddr) mergedTermByAddr.set(addr, { ...mergeClassifyMeta(agentByAddr.get(addr), tm, paneByTerm.get(addr)), address: addr });
  const mergedLive = [...mergedTermByAddr.values()];

  const normHidden = new Set([...(hiddenAddrs || [])].map(normAddr).filter(Boolean));
  const realChatAgents = (Array.isArray(chatAgents) ? chatAgents : [])
    .filter((a) => { const k = normAddr(a?.address), ag = agentByAddr.get(k) || a, tm = termByAddr.get(k), p = paneByTerm.get(k); return k && !normHidden.has(k) && isRealAgent(ag, tm) && !isHiddenOrSubagentMeta(ag, tm, p); })
    .map((a) => { const k = normAddr(a.address); return a.address === k ? a : { ...a, address: k }; });
  const mergedAgents = mergeUnassignedAgents({ chatAgents: realChatAgents, liveTerminals: mergedLive, paneMap, machineList, hiddenAddrs: normHidden });
  const pinnedAddrs = new Set([...collectPinnedAddrs({ pins, pinOverrides, allAgents: mergedAgents, now })].map(normAddr).filter(Boolean));

  const uniqueCwdRoots = buildUniqueCwdRootMap(mergedLive, [...paneMap.values()], allAgents || mergedAgents, parentIdx);
  const { nestedAddrs, subsByParent } = buildAgentSubTrees({
    chatAgents: mergedAgents, liveTerminals: mergedLive, termByAddr: mergedTermByAddr, paneMap, hiddenAddrs: normHidden, pinnedAddrs, parentIdx, resolveParentAddress, uniqueCwdRoots,
  });

  const rows = [], seenRow = new Set();
  for (let i = 0; i < mergedAgents.length; i += 1) {
    const a = mergedAgents[i], addr = normAddr(a?.address);
    if (!addr || seenRow.has(addr) || nestedAddrs.has(addr)) continue;
    seenRow.add(addr);
    const pinned = pinnedAddrs.has(addr);
    const spaceName = cleanSpaceLabel(a.space_name || '');
    const tabLabel = resolveCustomTabLabel(a, termByAddr, tabNameById);
    const detail = resolveAgentDetail(a, paneMap, termByAddr, tabNameById);
    const machine = addr.includes('/') ? addr.split('/')[0] : null;
    if (q && !`${spaceName} ${tabLabel} ${detail} ${addr} ${machine || ''}`.toLowerCase().includes(q)) continue;
    const subs = subsByParent.get(addr) || [];
    rows.push({
      agent: a.address === addr ? a : { ...a, address: addr }, address: addr, paneId: a.pane, spaceId: a.space,
      spaceName: spaceName || detail, tabLabel, detail, machine, status: a.status || 'idle', pinned,
      spRank: spaceRank.has(a.space) ? spaceRank.get(a.space) : 99999, origIdx: i,
      sinceMs: changedMap[addr]?.at || changedMap[a.address]?.at || 0, subs,
    });
  }

  const sortStable = (arr) => arr.sort((x, y) => (x.spRank - y.spRank) || (x.origIdx - y.origIdx));
  const pinnedRows = sortStable(rows.filter((r) => r.pinned));
  const rest = sortStable(rows.filter((r) => !r.pinned));

  const groups = [];
  if (pinnedRows.length) groups.push({ id: 'pinned', label: 'Pinned', status: null, items: pinnedRows });
  if (rest.length) groups.push({ id: 'all', label: 'Agents', status: null, items: rest });

  const needsCount = rows.filter((r) => r.status === 'blocked').length;
  return { groups, totalAgents: rows.length, needsCount };
};
