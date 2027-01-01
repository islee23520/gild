import path from 'node:path';
import { isTerminalPinned, resolveDesktopPersona } from './desktop-sync.mjs';

const DORI_ROLE_NAMES = new Set(['dori', 'duty', 'duty-loop', 'hourly-loop']);
const INFRA_BRIDGE_NAME_RE = /^(?:voice|relay|audio|mcp|gild|chat|host|bot)[-_]?bridge(?:[-_][a-z0-9]{2,12})?$|^(?:voice[-_]?host|voice[-_]?relay|chat[-_]?mod[-_]?host|gild[-_]?host|herdr[-_]?host|gild[-_]?relay|gonow[-_]?relay|gildd|gonowd)(?:[-_][a-z0-9]{2,12})?$/i;
const SUBAGENT_EXPLICIT_NAME_RE = /^(?:(?:codex|claude|omo)-[a-z][a-z0-9-]{0,15}-[a-f0-9]{6}|(?:codex-(?:revie(?:w(?:er)?)?|worke(?:r)?|astra|sol|quick|fast)|claude-(?:revi(?:e(?:w(?:er)?)?)?|work(?:e(?:r)?)?|arch(?:i(?:t(?:e(?:c(?:t)?)?)?)?)?)|(?:gate|plan|code)-review(?:er)?|omo-(?:worker|reviewer|lane|subagent))-[a-z0-9]{4,12}|(?:codex-(?:reviewer|worker)|claude-(?:reviewer|worker|architect)|(?:gate|plan|code)-reviewer|subagent|omo-(?:worker|reviewer|lane|subagent)))$/i;
const SUBAGENT_GENERATED_ROLE_RE = /^(?:hyperplan|skeptic|validator|researcher|architect|creative)-[a-z0-9]{4,12}$/i;
const INFRA_ROLE_SET = new Set(['host', 'bridge', 'daemon', 'infra']);
const PRIMARY_ROLE_SET = new Set(['primary', 'root', 'user']);
const SUBAGENT_ROLE_SET = new Set(['subagent', 'worker', 'reviewer', 'explorer', 'researcher']);
const normCwdKey = (raw) => {
  const s = String(raw || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!s) return '';
  return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s;
};
const isTrueFlag = (v) => v === true || String(v || '').trim().toLowerCase() === 'true';

const roleValues = (labels) => (labels && typeof labels === 'object'
  ? [labels['herdr-chat.role'], labels['gild.role'], labels['hc.role'], labels['omo.role']]
    .map((r) => String(r || '').trim().toLowerCase()).filter(Boolean)
  : []);

const hasTerminalSpace = (tm) => Boolean(parseWhereField(tm?.where).spaceName || tm?.paneId || tm?.pane);

export const isInternalInfraTerminal = (tm) => {
  if (!tm || typeof tm !== 'object') return false;
  const labels = tm.labels && typeof tm.labels === 'object' ? tm.labels : null;
  if (labels) {
    if (roleValues(labels).some((r) => INFRA_ROLE_SET.has(r))) return true;
    if (isTrueFlag(labels['herdr-chat.hidden']) || isTrueFlag(labels['dori.hidden']) || isTrueFlag(labels['herdr.hidden']) || isTrueFlag(labels['gild.hidden']) || isTrueFlag(labels['gild.internal'])) return true;
  }
  const hasSpace = hasTerminalSpace(tm);
  const name = String(tm.name || '').trim();
  return !hasSpace && Boolean(name && INFRA_BRIDGE_NAME_RE.test(name));
};

export const hasExplicitPrimaryRole = (tm) => {
  if (!tm || typeof tm !== 'object' || isInternalInfraTerminal(tm)) return false;
  if (tm.isPrimaryAgent === true) return true;
  const labels = tm.labels && typeof tm.labels === 'object' ? tm.labels : null;
  if (!labels) return false;
  return roleValues(labels).some((r) => PRIMARY_ROLE_SET.has(r));
};

export const isDetachedSubagentTerminal = (tm) => {
  if (!tm || typeof tm !== 'object' || isInternalInfraTerminal(tm)) return false;
  if (hasExplicitPrimaryRole(tm)) return false;
  const labels = tm.labels && typeof tm.labels === 'object' ? tm.labels : null;
  if (labels) {
    if (isTrueFlag(labels['omo.subagent']) || roleValues(labels).some((r) => SUBAGENT_ROLE_SET.has(r)) || String(labels['omo.category'] || '').trim()) return true;
  }
  const tpl = String(tm.template || '').trim();
  if (tpl && SUBAGENT_EXPLICIT_NAME_RE.test(tpl)) return true;
  const name = String(tm.name || '').trim();
  if (!name) return false;
  if (SUBAGENT_EXPLICIT_NAME_RE.test(name)) return true;
  return !hasTerminalSpace(tm) && SUBAGENT_GENERATED_ROLE_RE.test(name);
};

const bareIdOf = (addr) => {
  const s = String(addr || '').trim();
  const idx = s.indexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : s;
};

const machineOf = (addr) => {
  const s = String(addr || '').trim();
  const idx = s.indexOf('/');
  return idx >= 0 ? s.slice(0, idx) : null;
};

export const parseWhereField = (rawWhere) => {
  const s = String(rawWhere || '').trim();
  if (!s) return { spaceName: '', tabLabel: '' };
  const idx = s.indexOf(' / ');
  if (idx >= 0) return { spaceName: s.slice(0, idx).trim(), tabLabel: s.slice(idx + 3).trim() };
  return { spaceName: s, tabLabel: '' };
};

export const resolveTerminalWorkspace = (tm) => {
  const { spaceName, tabLabel } = parseWhereField(tm?.where);
  if (spaceName) return { workspace: spaceName, tabLabel };
  const base = path.basename(String(tm?.cwd || '').replace(/[\\/]+$/, ''));
  return { workspace: base || tm?.name || tm?.address || '', tabLabel };
};

const buildMachineLookup = (byAddr, machines = []) => {
  const knownMachines = new Set();
  const machineIdToName = new Map();
  for (const m of Array.isArray(machines) ? machines : []) {
    const name = String(m?.name || '').trim();
    const id = String(m?.id || m?.machine_id || '').trim();
    if (name) knownMachines.add(name);
    if (id) machineIdToName.set(id, name);
  }
  for (const addr of byAddr.keys()) {
    const m = machineOf(addr);
    if (m) knownMachines.add(m);
  }
  return { knownMachines, machineIdToName };
};

const isSelfParentAddr = (parentRaw, selfAddr, machineCtx = null) => {
  const p = String(parentRaw || '').trim();
  const s = String(selfAddr || '').trim();
  if (!p || !s) return false;
  if (p === s) return true;
  const slash = p.indexOf('/');
  const prefix = slash > 0 ? p.slice(0, slash) : '';
  const pBare = slash > 0 ? p.slice(slash + 1) : p;
  if (!pBare || pBare !== bareIdOf(s)) return false;
  if (!prefix) return true;
  const selfMach = machineOf(s);
  if (machineCtx?.machineIdToName?.has(prefix)) return (machineCtx.machineIdToName.get(prefix) || null) === selfMach;
  const knownMachines = machineCtx?.knownMachines || machineCtx;
  return prefix === selfMach || (!selfMach && (!knownMachines || !knownMachines.has?.(prefix)));
};

const resolveParentAddr = (parentRaw, selfAddr, byAddr, byBare, machineCtx = null) => {
  const p = String(parentRaw || '').trim();
  if (!p || p === selfAddr) return null;
  const ctx = machineCtx || buildMachineLookup(byAddr);
  const { knownMachines, machineIdToName } = ctx;
  if (isSelfParentAddr(p, selfAddr, ctx)) return null;
  const selfMach = machineOf(selfAddr);
  const slash = p.indexOf('/');
  const prefix = slash > 0 ? p.slice(0, slash) : '';
  const bare = bareIdOf(p);
  if (prefix) {
    if (byAddr.has(p)) return p;
    if (machineIdToName.has(prefix)) {
      const mappedMach = machineIdToName.get(prefix);
      const mapped = mappedMach ? `${mappedMach}/${bare}` : bare;
      if (mapped !== selfAddr && byAddr.has(mapped)) return mapped;
      if (!mappedMach && bare !== selfAddr && byAddr.has(bare)) return bare;
      return null;
    }
    if (knownMachines.has(prefix)) return null;
  } else if (selfMach) {
    const sameMachQual = `${selfMach}/${p}`;
    if (sameMachQual !== selfAddr && byAddr.has(sameMachQual)) return sameMachQual;
    if (byAddr.has(p)) return p;
  } else if (byAddr.has(p)) {
    return p;
  }
  const cands = (byBare.get(bare) || []).filter((c) => c.address !== selfAddr);
  if (cands.length === 1) return cands[0].address;
  const sameMachCands = cands.filter((c) => machineOf(c.address) === selfMach);
  if (sameMachCands.length === 1) return sameMachCands[0].address;
  const selfWhere = parseWhereField(byAddr.get(selfAddr)?.where).spaceName;
  if (selfWhere) {
    const matched = cands.filter((c) => parseWhereField(c.where).spaceName === selfWhere);
    if (matched.length === 1) return matched[0].address;
  }
  return null;
};

export const collectDoriInternalAddresses = (terminals, doriInfo = null, machines = []) => {
  const internal = new Set();
  if (!Array.isArray(terminals) || terminals.length === 0) return internal;
  const doriMach = doriInfo?.machine ?? null;
  const roleRefs = new Set(Object.values(doriInfo?.roles || {}).map((v) => String(v || '').trim()).filter(Boolean));
  const laneIds = new Set((doriInfo?.laneIds || []).map((v) => String(v || '').trim()).filter(Boolean));
  const laneKeys = new Set((doriInfo?.laneKeys || []).map((v) => String(v || '').trim().toLowerCase()).filter(Boolean));
  const onDoriMachine = (tm) => (machineOf(tm.address) ?? null) === doriMach;

  const byAddr = new Map(terminals.map((t) => [t.address, t]));
  const byBare = new Map();
  for (const t of terminals) {
    const b = bareIdOf(t.address);
    if (!byBare.has(b)) byBare.set(b, []);
    byBare.get(b).push(t);
  }
  const machineCtx = buildMachineLookup(byAddr, machines);

  const rolesMtimeMs = Number(doriInfo?.rolesMtimeMs || 0);
  const REUSE_GRACE_MS = 60000;
  for (const tm of terminals) {
    const bare = bareIdOf(tm.address);
    const hasSpace = hasTerminalSpace(tm);
    const nameLow = String(tm.name || '').trim().toLowerCase();
    const createdMs = Number(tm.createdMs || tm.created_ms || 0);
    const isReusedAddr = Boolean(rolesMtimeMs > 0 && createdMs > rolesMtimeMs + REUSE_GRACE_MS);
    const isRoleAddr = !isReusedAddr && (roleRefs.has(tm.address) || (onDoriMachine(tm) && roleRefs.has(bare)));
    const isDoriLabeled = Boolean(tm.doriRole || tm.doriLane);
    const isHeadlessRoleName = !hasSpace && onDoriMachine(tm) && DORI_ROLE_NAMES.has(nameLow);
    const isDoriLane = (!isReusedAddr && (laneIds.has(tm.address) || (onDoriMachine(tm) && laneIds.has(bare))))
      || (!hasSpace && onDoriMachine(tm) && nameLow && laneKeys.has(nameLow));
    const isInfra = isInternalInfraTerminal(tm) || tm.isDoriInternal === true;
    if (isRoleAddr || isDoriLabeled || isHeadlessRoleName || isDoriLane || isInfra) internal.add(tm.address);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const tm of terminals) {
      if (internal.has(tm.address) || hasExplicitPrimaryRole(tm)) continue;
      const pAddr = resolveParentAddr(tm.parent, tm.address, byAddr, byBare, machineCtx);
      if (pAddr && internal.has(pAddr)) {
        internal.add(tm.address);
        changed = true;
      }
    }
  }
  return internal;
};

export const foldTerminalsAndWorkspaces = (terminals, opts = {}) => {
  const { doriInfo = null, personas = {}, pins = [], nativeTitles = null, machines = [] } = opts || {};
  const list = Array.isArray(terminals) ? terminals : [];
  const byAddr = new Map(list.map((t) => [t.address, t]));
  const byBare = new Map();
  for (const t of list) {
    const b = bareIdOf(t.address);
    if (!byBare.has(b)) byBare.set(b, []);
    byBare.get(b).push(t);
  }
  const machineCtx = buildMachineLookup(byAddr, machines);
  const internalSet = collectDoriInternalAddresses(list, doriInfo, machines);

  const parentOf = new Map();
  const detachedSubSet = new Set();
  const unresolvedParentSet = new Set();
  for (const tm of list) {
    if (!internalSet.has(tm.address) && hasExplicitPrimaryRole(tm)) continue;
    const p = resolveParentAddr(tm.parent, tm.address, byAddr, byBare, machineCtx);
    if (p) {
      parentOf.set(tm.address, p);
    } else if (tm.parent && !internalSet.has(tm.address) && !isSelfParentAddr(tm.parent, tm.address, machineCtx)) {
      unresolvedParentSet.add(tm.address);
    }
  }
  const rootsByMachCwd = new Map();
  for (const tm of list) {
    const preSub = tm.isDetachedSubagent === true || isDetachedSubagentTerminal(tm) || unresolvedParentSet.has(tm.address);
    if (parentOf.has(tm.address) || internalSet.has(tm.address) || preSub || tm.isAgent === false) continue;
    const cKey = normCwdKey(tm.cwd);
    if (!cKey) continue;
    const mk = `${machineOf(tm.address) || ''}::${cKey}`;
    if (!rootsByMachCwd.has(mk)) rootsByMachCwd.set(mk, []);
    rootsByMachCwd.get(mk).push(tm.address);
  }
  for (const tm of list) {
    if (parentOf.has(tm.address) || internalSet.has(tm.address)) continue;
    if (tm.isDetachedSubagent !== true && !isDetachedSubagentTerminal(tm)) continue;
    detachedSubSet.add(tm.address);
    const cKey = normCwdKey(tm.cwd);
    if (!cKey) continue;
    const cands = rootsByMachCwd.get(`${machineOf(tm.address) || ''}::${cKey}`) || [];
    if (cands.length === 1 && cands[0] !== tm.address) parentOf.set(tm.address, cands[0]);
  }
  // Propagate subagent status recursively to descendants of any detached/subagent terminal
  let subChanged = true;
  while (subChanged) {
    subChanged = false;
    for (const tm of list) {
      if (detachedSubSet.has(tm.address) || internalSet.has(tm.address)) continue;
      const p = parentOf.get(tm.address);
      if (p && detachedSubSet.has(p)) {
        detachedSubSet.add(tm.address);
        subChanged = true;
      }
    }
  }

  const usedNames = new Set();
  const rootPersonaByAddr = new Map();
  for (const tm of list) {
    if (parentOf.has(tm.address)) continue;
    const { workspace, tabLabel } = resolveTerminalWorkspace(tm);
    rootPersonaByAddr.set(tm.address, resolveDesktopPersona({ ...tm, workspace, tabLabel }, personas, usedNames, nativeTitles));
  }

  const childrenMap = new Map();
  const childPersonaByAddr = new Map();
  for (const tm of list) {
    if (!parentOf.has(tm.address) || internalSet.has(tm.address)) continue;
    let root = parentOf.get(tm.address);
    const seen = new Set([tm.address]);
    let cyclic = false;
    while (root && parentOf.has(root)) {
      if (seen.has(root)) { cyclic = true; break; }
      seen.add(root);
      root = parentOf.get(root);
    }
    if (cyclic || !root || root === tm.address || seen.has(root) || internalSet.has(root)) continue;
    if (!childrenMap.has(root)) childrenMap.set(root, []);
    const { workspace, tabLabel } = resolveTerminalWorkspace(tm);
    const persona = resolveDesktopPersona({ ...tm, workspace, tabLabel }, personas, usedNames, nativeTitles);
    childPersonaByAddr.set(tm.address, persona);
    const { fgArgv: _dropChildArgv, labels: _dropChildLabels, ...safeTm } = tm;
    childrenMap.get(root).push({
      ...safeTm,
      workspace,
      tabLabel,
      displayName: persona.displayName,
      role: persona.role,
      sessionTitle: persona.sessionTitle,
      isCustomTitle: persona.isCustomTitle,
      isSubAgent: true,
      isDoriInternal: false,
      isPinned: isTerminalPinned({ ...tm, workspace }, pins),
      rootParent: root,
    });
  }

  return list.map((tm) => {
    const { workspace, tabLabel } = resolveTerminalWorkspace(tm);
    const persona = rootPersonaByAddr.get(tm.address) || childPersonaByAddr.get(tm.address) || resolveDesktopPersona({ ...tm, workspace, tabLabel }, personas, usedNames, nativeTitles);
    const { fgArgv: _dropRootArgv, labels: _dropRootLabels, ...safeTm } = tm;
    const isInfra = isInternalInfraTerminal(tm) || tm.isDoriInternal === true;
    const isPrimary = !isInfra && hasExplicitPrimaryRole(tm);
    const pinned = isTerminalPinned({ ...safeTm, workspace }, pins);
    const isUnresolvedSub = unresolvedParentSet.has(tm.address) && !pinned;
    const kids = internalSet.has(tm.address) ? [] : (childrenMap.get(tm.address) || []);
    const workingKids = kids.filter((c) => String(c?.status || '').trim().toLowerCase() === 'working').length;
    const baseStatus = String(safeTm.status || '').trim().toLowerCase();
    const effectiveStatus = (workingKids > 0 && baseStatus !== 'blocked') ? 'working' : safeTm.status;
    const enriched = {
      ...safeTm,
      status: effectiveStatus,
      ...(workingKids > 0 ? { workingChildCount: workingKids } : {}),
      workspace,
      tabLabel,
      displayName: persona.displayName,
      role: persona.role,
      sessionTitle: persona.sessionTitle,
      isCustomTitle: persona.isCustomTitle,
      isAgent: isInfra ? false : safeTm.isAgent,
      ...(isPrimary ? { isPrimaryAgent: true } : {}),
      ...(detachedSubSet.has(tm.address) && !isPrimary ? { isDetachedSubagent: true } : {}),
      isSubAgent: !isPrimary && (parentOf.has(tm.address) || detachedSubSet.has(tm.address) || isUnresolvedSub),
      isDoriInternal: internalSet.has(tm.address),
      children: kids,
    };
    return { ...enriched, isPinned: pinned };
  });
};
