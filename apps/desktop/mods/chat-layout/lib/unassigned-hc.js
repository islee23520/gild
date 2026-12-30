import { buildParentIndex, isSelfParent, resolveParentAddress } from './dori-visibility.js';
import { bareAddr, shortPath } from './format.js';
import { normalizeMachine } from './launcher.js';

const KNOWN_AGENT_RE = /^(?:antigravity|agy|claude(?:-code)?|codex|omo|pi|opencode|aider|gemini|cursor-agent)$/i;
const NON_AGENT_PROGRAM_RE = /^(?:mole|mo|bash|zsh|fish|sh|dash|ash|ksh|tcsh|csh|pwsh|powershell|cmd(?:\.exe)?|nvim|vim|vi|nano|tmux|screen|htop|btop|top|glances|lazygit|tig|yazi|ranger|lf|mc|fzf|watch|less|more|man|ssh|sftp|mosh)$/i;
const SHELL_WRAP_RE = /^(?:ba|z|fi|da|a|k|tc|c)?sh$|^env$/i;
const INFRA_BRIDGE_NAME_RE = /^(?:voice|relay|audio|mcp|gild|chat|host|bot)[-_]?bridge(?:[-_][a-z0-9]{2,12})?$|^(?:voice[-_]?host|voice[-_]?relay|chat[-_]?mod[-_]?host|gild[-_]?host|herdr[-_]?host|gild[-_]?relay|gonow[-_]?relay|gildd|gonowd)(?:[-_][a-z0-9]{2,12})?$/i;
const SUBAGENT_EXPLICIT_NAME_RE = /^(?:(?:codex|claude|omo)-[a-z][a-z0-9-]{0,15}-[a-f0-9]{6}|(?:codex-(?:revie(?:w(?:er)?)?|worke(?:r)?|astra|sol|quick|fast)|claude-(?:revi(?:e(?:w(?:er)?)?)?|work(?:e(?:r)?)?|arch(?:i(?:t(?:e(?:c(?:t)?)?)?)?)?)|(?:gate|plan|code)-review(?:er)?|omo-(?:worker|reviewer|lane|subagent))-[a-z0-9]{4,12}|(?:codex-(?:reviewer|worker)|claude-(?:reviewer|worker|architect)|(?:gate|plan|code)-reviewer|subagent|omo-(?:worker|reviewer|lane|subagent)))$/i;
const SUBAGENT_GENERATED_ROLE_RE = /^(?:hyperplan|skeptic|validator|researcher|architect|creative)-[a-z0-9]{4,12}$/i;
const INFRA_ROLE_SET = new Set(['host', 'bridge', 'daemon', 'infra']);
const PRIMARY_ROLE_SET = new Set(['primary', 'root', 'user']);
const SUBAGENT_ROLE_SET = new Set(['subagent', 'worker', 'reviewer', 'explorer', 'researcher']);
const normCwdKey = (raw) => { const s = String(raw || '').trim().replace(/\\/g, '/').replace(/\/+$/, ''); return s ? (/^[A-Za-z]:/.test(s) ? s.toLowerCase() : s) : ''; };
const machOfAddr = (addr) => (String(addr || '').includes('/') ? String(addr).split('/')[0] : '');

const cmdBase = (raw) => String(raw || '').trim().split(/[\\/]/).pop().toLowerCase();

export const isNonAgentProgram = (obj) => {
  if (!obj || typeof obj !== 'object') return false;
  const direct = [
    obj.program?.key, obj.program?.name, obj.app, obj.report?.app, obj.status?.app,
    obj.agent, obj.pane_name, obj.name,
  ].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean);
  if (direct.some((v) => KNOWN_AGENT_RE.test(v))) return false;
  if (direct.some((v) => NON_AGENT_PROGRAM_RE.test(v))) return true;
  const argv = Array.isArray(obj.foreground?.argv) ? obj.foreground.argv : (Array.isArray(obj.fgArgv) ? obj.fgArgv : null);
  if (argv?.length) {
    const b0 = cmdBase(argv[0]);
    const target = SHELL_WRAP_RE.test(b0) && argv[1] && !String(argv[1]).startsWith('-') ? cmdBase(argv[1]) : b0;
    if (target && KNOWN_AGENT_RE.test(target)) return false;
    if (target && NON_AGENT_PROGRAM_RE.test(target)) return true;
  }
  return false;
};

const roleValues = (lb) => (lb && typeof lb === 'object' ? [lb['herdr-chat.role'], lb['gild.role'], lb['hc.role'], lb['omo.role']].map((r) => String(r || '').trim().toLowerCase()).filter(Boolean) : []);

export const isInternalHiddenTerminal = (tm) => {
  if (!tm || typeof tm !== 'object') return false;
  const lb = tm.labels && typeof tm.labels === 'object' ? tm.labels : null;
  const isTrue = (v) => v === true || String(v || '').trim().toLowerCase() === 'true';
  if (lb) {
    if (roleValues(lb).some((r) => INFRA_ROLE_SET.has(r))) return true;
    if (isTrue(lb['herdr-chat.hidden']) || isTrue(lb['dori.hidden']) || isTrue(lb['herdr.hidden']) || isTrue(lb['gild.hidden']) || isTrue(lb['gild.internal'])) return true;
  }
  const hasSpace = Boolean(String(tm.where || '').trim() || tm.paneId || tm.pane);
  const name = String(tm.name || tm.pane_name || '').trim();
  return !hasSpace && Boolean(name && INFRA_BRIDGE_NAME_RE.test(name));
};

export const hasExplicitPrimaryRole = (tm) => {
  if (!tm || typeof tm !== 'object' || isInternalHiddenTerminal(tm)) return false;
  if (tm.isPrimaryAgent === true) return true;
  const lb = tm.labels && typeof tm.labels === 'object' ? tm.labels : null;
  return Boolean(lb && roleValues(lb).some((r) => PRIMARY_ROLE_SET.has(r)));
};

export const isDetachedSubagentTerminal = (tm) => {
  if (!tm || typeof tm !== 'object' || isInternalHiddenTerminal(tm) || hasExplicitPrimaryRole(tm)) return false;
  const lb = tm.labels && typeof tm.labels === 'object' ? tm.labels : null;
  const isTrue = (v) => v === true || String(v || '').trim().toLowerCase() === 'true';
  if (lb && (isTrue(lb['omo.subagent']) || roleValues(lb).some((r) => SUBAGENT_ROLE_SET.has(r)) || String(lb['omo.category'] || '').trim())) return true;
  const tpl = String(tm.template || '').trim();
  if (tpl && SUBAGENT_EXPLICIT_NAME_RE.test(tpl)) return true;
  const name = String(tm.name || tm.pane_name || '').trim();
  if (!name) return false;
  if (SUBAGENT_EXPLICIT_NAME_RE.test(name)) return true;
  const hasSpace = Boolean(String(tm.where || '').trim() || tm.paneId || tm.pane);
  return !hasSpace && SUBAGENT_GENERATED_ROLE_RE.test(name);
};

export const resolveAnchoredParent = (address, termByAddr, paneTermSet, agentAddrSet, liveTerminals = null, parentIdx = null) => {
  if (!address || !termByAddr) return false;
  const selfTm = termByAddr.get(address);
  if (selfTm && hasExplicitPrimaryRole(selfTm)) return false;
  const idx = parentIdx || buildParentIndex(Array.isArray(liveTerminals) ? liveTerminals : [...termByAddr.values()]);
  const seen = new Set([address]);
  let cur = resolveParentAddress(selfTm?.parent, address, idx);
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const anc = termByAddr.get(cur);
    if (!anc) return false;
    if (paneTermSet?.has(cur) || agentAddrSet?.has(cur) || isDetachedSubagentTerminal(anc) || isInternalHiddenTerminal(anc)) return true;
    if (hasExplicitPrimaryRole(anc)) return false;
    cur = resolveParentAddress(anc.parent, cur, idx);
  }
  return false;
};

const mergeRec = (p, ag, tm = null, stripPane = false) => {
  const f = (...v) => { for (const x of v) if (typeof x === 'string' && x.trim()) return x.trim(); return ''; };
  const lb = {}; for (const o of [p?.labels, ag?.labels, tm?.labels]) if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && String(v).trim() !== '') lb[k] = v;
  const base = { ...(p || {}), ...(ag || {}), ...(tm || {}) }; if (stripPane) { base.pane = null; base.paneId = null; }
  return { ...base, name: f(tm?.name, ag?.pane_name, ag?.name, p?.pane_name, p?.name), pane_name: f(tm?.pane_name, ag?.pane_name, p?.pane_name), template: f(tm?.template, ag?.template, p?.template), isPrimaryAgent: tm?.isPrimaryAgent === true || p?.isPrimaryAgent === true || ag?.isPrimaryAgent === true, labels: lb };
};
export const consolidateMap = (list, keyFn) => {
  const map = new Map();
  for (const item of (list || [])) { const k = keyFn(item); if (k) map.set(k, map.has(k) ? mergeRec(map.get(k), item) : item); }
  return map;
};

export const buildUniqueCwdRootMap = (liveTerminals = [], allPanes = [], allAgents = [], parentIdx = null) => {
  const tr = (v) => String(v || '').trim();
  const live = (Array.isArray(liveTerminals) ? liveTerminals : []).filter((t) => tr(t?.address) && t.state === 'live');
  const idx = parentIdx || buildParentIndex(live);
  const paneByTerm = consolidateMap(allPanes, (p) => tr(p?.terminal)), agentByAddr = consolidateMap(allAgents, (a) => tr(a?.address));
  const roots = new Map(), seenAddr = new Set(), liveSeen = new Set();
  const mark = (addr, cwd) => {
    const a = tr(addr), ck = normCwdKey(cwd);
    if (!a || !ck || seenAddr.has(a)) return;
    seenAddr.add(a);
    const k = `${machOfAddr(a)}::${ck}`;
    if (!roots.has(k)) roots.set(k, a);
    else if (roots.get(k) !== a) roots.set(k, null);
  };
  for (const tm of live) {
    const addr = tr(tm.address); liveSeen.add(addr);
    const primary = hasExplicitPrimaryRole(tm);
    if (isInternalHiddenTerminal(tm) || isDetachedSubagentTerminal(tm) || (!primary && tm.parent && !isSelfParent(tm.parent, addr, idx))) continue;
    const p = paneByTerm.get(addr), ag = agentByAddr.get(addr);
    const isAg = !isNonAgentProgram(tm) && (isUnassignedAgentTerminal(tm) || Boolean(p?.program?.agent && !isNonAgentProgram(p)) || Boolean(ag?.program?.agent && !isNonAgentProgram(ag)));
    if (isAg) mark(addr, tm.foreground?.cwd || p?.cwd || tm.cwd);
  }
  for (const p of (allPanes || [])) {
    const addr = tr(p?.terminal);
    if (!addr || liveSeen.has(addr) || seenAddr.has(addr)) continue;
    const ag = agentByAddr.get(addr), m = mergeRec(p, ag);
    if (isInternalHiddenTerminal(m) || isDetachedSubagentTerminal(m)) { seenAddr.add(addr); continue; }
    if ((p.program?.agent && !isNonAgentProgram(p)) || (ag?.program?.agent && !isNonAgentProgram(ag))) mark(addr, p.cwd);
  }
  for (const ag of (allAgents || [])) {
    const addr = tr(ag?.address), p = paneByTerm.get(addr), m = mergeRec(p, ag);
    if (!addr || liveSeen.has(addr) || seenAddr.has(addr) || isInternalHiddenTerminal(m) || isDetachedSubagentTerminal(m) || !ag.program?.agent || isNonAgentProgram(ag)) continue;
    mark(addr, ag.cwd || p?.cwd);
  }
  return roots;
};

export const collectResolvedLiveChildren = (parentAddr, liveTerminals, seen = new Set(), opts = null) => {
  const tr = (v) => String(v || '').trim(), pAddr = tr(parentAddr);
  if (pAddr) seen.add(pAddr);
  const live = (Array.isArray(liveTerminals) ? liveTerminals : []).filter((t) => tr(t?.address));
  const idx = opts?.parentIdx || buildParentIndex(live), hid = opts?.hiddenAddrs || null, out = [];
  for (const tm of live) {
    const tAddr = tr(tm.address);
    if (seen.has(tAddr) || hid?.has?.(tAddr) || isInternalHiddenTerminal(tm) || hasExplicitPrimaryRole(tm)) continue;
    if (resolveParentAddress(tm.parent, tAddr, idx) === pAddr) {
      seen.add(tAddr); out.push(tm);
      for (const g of collectResolvedLiveChildren(tAddr, live, seen, { parentIdx: idx, hiddenAddrs: hid })) out.push(g);
    }
  }
  const wantCwd = opts?.attachDetachedCwd ? normCwdKey(opts.attachDetachedCwd) : '', wantMach = machOfAddr(pAddr);
  const uniqueOk = opts?.uniqueCwdRoots ? opts.uniqueCwdRoots.get(`${wantMach}::${wantCwd}`) === pAddr : opts?.isUniqueCwdRoot !== false;
  if (wantCwd && uniqueOk) {
    for (const tm of live) {
      const tAddr = tr(tm.address);
      if (seen.has(tAddr) || hid?.has?.(tAddr) || !isDetachedSubagentTerminal(tm) || resolveParentAddress(tm.parent, tAddr, idx)) continue;
      if (machOfAddr(tAddr) === wantMach && normCwdKey(tm.foreground?.cwd || tm.cwd) === wantCwd) {
        seen.add(tAddr); out.push(tm);
        for (const g of collectResolvedLiveChildren(tAddr, live, seen, { parentIdx: idx, hiddenAddrs: hid })) out.push(g);
      }
    }
  }
  return out;
};

export const isUnassignedAgentTerminal = (tm) => {
  if (!tm || typeof tm !== 'object') return false;
  if (isNonAgentProgram(tm)) return false;
  if (tm.program && typeof tm.program.agent === 'boolean') return tm.program.agent;
  const app = String(tm.report?.app || tm.status?.app || '').trim();
  if (app && KNOWN_AGENT_RE.test(app)) return true;
  const ag = String(tm.agent || '').trim();
  if (ag && KNOWN_AGENT_RE.test(ag)) return true;
  const fg = String(tm.foreground?.name || '').trim();
  if (fg && KNOWN_AGENT_RE.test(fg)) return true;
  const tpl = String(tm.template || '').trim();
  if (tpl && KNOWN_AGENT_RE.test(tpl.split('-')[0])) return true;
  return false;
};

export const describeUnassignedTerminal = (tm) => {
  const addr = String(tm?.address || '').trim();
  const machine = addr.includes('/') ? normalizeMachine(addr.split('/')[0]) : null;
  const cwd = tm?.foreground?.cwd || tm?.cwd || null;
  const rawName = String(tm?.name || '').trim();
  const rawTitle = String(tm?.title || '').trim();
  const progName = String(tm?.program?.name || tm?.agent || tm?.template || '').trim();
  const displayName = rawName || (rawTitle && !/^[~/]|^[A-Za-z]:\\/.test(rawTitle) ? rawTitle : '') || progName || bareAddr(addr) || 'HC';
  const status = typeof tm?.status === 'string' ? tm.status : (tm?.status?.state || null);
  const isAgent = isUnassignedAgentTerminal(tm);
  return {
    address: addr, machine, cwd,
    fgPid: tm?.foreground?.pid || null,
    fgArgv: Array.isArray(tm?.foreground?.argv) ? tm.foreground.argv : (Array.isArray(tm?.argv) ? tm.argv : null),
    createdMs: tm?.created_ms || null, spaceId: '', tabId: null, paneId: null, parentAddress: null,
    name: displayName, tabLabel: `hc ${bareAddr(addr)}`, spaceName: displayName, folder: shortPath(cwd), branch: null,
    title: rawTitle || rawName || null, status: status || 'idle', statusTitle: (typeof tm?.status === 'object' ? tm.status?.title : null) || null, seq: tm?.status_ms || 0,
    app: tm?.report?.app || tm?.status?.app || null, where: tm?.where || null,
    tmAgent: tm?.agent || null, tmTemplate: tm?.template || null,
    program: tm?.program || (progName ? { name: progName, agent: isAgent } : null),
    isAgent, isSubAgent: true, isUnassigned: true,
  };
};

export const hasLiveParentTerminal = (tm, liveTerminals = [], parentIdx = null) => {
  if (!tm?.parent || hasExplicitPrimaryRole(tm)) return false;
  const idx = parentIdx || buildParentIndex((Array.isArray(liveTerminals) ? liveTerminals : []).filter((t) => t?.address && t.state === 'live'));
  return Boolean(resolveParentAddress(tm.parent, tm.address, idx));
};

export const collectUnassignedHcTerminals = ({ liveTerminals = [], allPanes = [], allAgents = [], spaceList = null, machineList = [], hiddenAddrs = new Set() } = {}) => {
  const liveOnly = (Array.isArray(liveTerminals) ? liveTerminals : []).filter((t) => t?.address && t.state === 'live');
  const parentIdx = buildParentIndex(liveOnly, machineList);
  const validSpaces = Array.isArray(spaceList) ? new Set(spaceList.map((s) => s?.id).filter(Boolean)) : null;
  const validPanes = (allPanes || []).filter((p) => p && (!validSpaces || !p.space || validSpaces.has(p.space)));
  const paneTerms = new Set(validPanes.map((p) => String(p?.terminal || '').trim()).filter(Boolean));
  const validPaneIds = new Set(validPanes.map((p) => p?.pane).filter(Boolean));
  const normHid = new Set([...(hiddenAddrs || [])].map((h) => String(h || '').trim()).filter(Boolean));
  const placedAgents = new Set((allAgents || []).filter((a) => String(a?.address || '').trim() && (
    (a.pane && (validSpaces ? validPaneIds.has(a.pane) : true)) || (a.space && (!validSpaces || validSpaces.has(a.space)))
  )).map((a) => String(a.address).trim()));
  const paneByTerm = consolidateMap(allPanes, (p) => String(p?.terminal || '').trim()), agentByAddr = consolidateMap(allAgents, (a) => String(a?.address || '').trim());
  const seen = new Set(), out = [];
  for (const tm of liveOnly) {
    const addr = String(tm?.address || '').trim(), unplaced = !paneTerms.has(addr) && !placedAgents.has(addr), m = mergeRec(paneByTerm.get(addr), agentByAddr.get(addr), tm, unplaced);
    if (!addr || seen.has(addr) || !unplaced || hasLiveParentTerminal(m, liveOnly, parentIdx)) continue;
    if (normHid.has(addr) || isInternalHiddenTerminal(m) || isDetachedSubagentTerminal(m)) continue;
    seen.add(addr);
    const info = describeUnassignedTerminal({ ...m, address: addr }), mach = info.machine;
    out.push({ terminal: { ...m, address: addr }, info, address: addr, machine: mach, name: info.name, cwd: info.cwd || '', status: info.status, isAgent: info.isAgent, archiveKey: `${mach || 'local'}::unassigned::${addr}` });
  }
  return out;
};

export const appendUnassignedSpaceRows = ({ liveTerminals = [], allPanes = [], allAgents = [], spaceList = null, machineList = [], hiddenAddrs = new Set(), archivedSet = new Set(), query = '', ensureMachine }) => {
  const q = String(query || '').trim().toLowerCase(); let added = 0;
  for (const u of collectUnassignedHcTerminals({ liveTerminals, allPanes, allAgents, spaceList, machineList, hiddenAddrs })) {
    if (archivedSet.has(u.archiveKey)) continue;
    const whereWs = String(u.terminal?.where || '').split(' / ')[0].trim(), cwdWs = String(u.cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
    const workspaceHint = (whereWs || cwdWs).replace(/^#+\s*/, '');
    if (q && !`${u.name} ${u.address} ${u.cwd} ${workspaceHint} ${u.terminal?.agent || ''} ${u.machine || 'local'}`.toLowerCase().includes(q)) continue;
    const grp = ensureMachine(u.machine);
    grp.spaces.push({ space: null, id: `hc:${u.address}`, machine: u.machine, name: u.name, cwd: u.cwd, branch: '', gitTail: '', workspaceHint, isWorktree: false, isUnassigned: true, isUnassignedAgent: u.isAgent, unassignedAddress: u.address, unassignedTerminal: u.terminal, active: false, status: u.status, agentCount: u.isAgent ? 1 : 0, agents: u.isAgent ? [u.info] : [], primaryAgent: u.info, panes: [], archiveKey: u.archiveKey });
    added += 1;
  }
  return added;
};

export const mergeUnassignedAgents = ({ chatAgents = [], liveTerminals = [], paneMap = new Map(), spaceList = null, machineList = [], hiddenAddrs = new Set() }) => {
  const listed = new Set(chatAgents.map((a) => String(a?.address || '').trim()).filter(Boolean));
  const extra = collectUnassignedHcTerminals({ liveTerminals, allPanes: [...paneMap.values()], allAgents: chatAgents, spaceList, machineList, hiddenAddrs })
    .filter((u) => u.isAgent && !listed.has(u.address))
    .map((u) => ({ ...u.info, space: `hc:${u.address}`, space_name: u.name, pane: null, pinned: false }));
  return extra.length ? [...chatAgents, ...extra] : chatAgents;
};

export const appendUnassignedOrphanAgents = ({ liveTerminals = [], allPanes = [], allAgents = [], spaceList = null, machineList = [], hiddenAddrs = new Set(), coveredAddrs = new Set(), ensureGroup }) => {
  for (const u of collectUnassignedHcTerminals({ liveTerminals, allPanes, allAgents, spaceList, machineList, hiddenAddrs })) {
    if (!u.isAgent || coveredAddrs.has(u.address)) continue;
    coveredAddrs.add(u.address);
    const mg = ensureGroup(u.machine);
    mg.orphanAgents.push({ info: u.info, children: [] });
    mg.sessionCount += 1;
    if (u.info.status === 'blocked') mg.blockedCount += 1;
  }
};
