import path from 'node:path';
import { isTerminalPinned, resolveDesktopPersona } from './desktop-sync.mjs';

const DORI_ROLE_NAMES = new Set(['dori', 'duty', 'duty-loop', 'hourly-loop']);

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

const resolveParentAddr = (parentRaw, selfAddr, byAddr, byBare) => {
  const p = String(parentRaw || '').trim();
  if (!p || p === selfAddr) return null;
  if (byAddr.has(p)) return p;
  const bare = bareIdOf(p);
  const cands = byBare.get(bare) || [];
  if (cands.length === 1 && cands[0].address !== selfAddr) return cands[0].address;
  const selfWhere = parseWhereField(byAddr.get(selfAddr)?.where).spaceName;
  if (selfWhere) {
    const matched = cands.find((c) => c.address !== selfAddr && parseWhereField(c.where).spaceName === selfWhere);
    if (matched) return matched.address;
  }
  return null;
};

export const collectDoriInternalAddresses = (terminals, doriInfo = null) => {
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

  const rolesMtimeMs = Number(doriInfo?.rolesMtimeMs || 0);
  const REUSE_GRACE_MS = 60000;
  for (const tm of terminals) {
    const bare = bareIdOf(tm.address);
    const hasSpace = Boolean(parseWhereField(tm.where).spaceName);
    const nameLow = String(tm.name || '').trim().toLowerCase();
    const createdMs = Number(tm.createdMs || tm.created_ms || 0);
    const isReusedAddr = Boolean(rolesMtimeMs > 0 && createdMs > rolesMtimeMs + REUSE_GRACE_MS);
    const isRoleAddr = !isReusedAddr && (roleRefs.has(tm.address) || (onDoriMachine(tm) && roleRefs.has(bare)));
    const isDoriLabeled = Boolean(tm.doriRole || tm.doriLane);
    const isHeadlessRoleName = !hasSpace && onDoriMachine(tm) && DORI_ROLE_NAMES.has(nameLow);
    const isDoriLane = (!isReusedAddr && (laneIds.has(tm.address) || (onDoriMachine(tm) && laneIds.has(bare))))
      || (!hasSpace && onDoriMachine(tm) && nameLow && laneKeys.has(nameLow));
    if (isRoleAddr || isDoriLabeled || isHeadlessRoleName || isDoriLane) internal.add(tm.address);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const tm of terminals) {
      if (internal.has(tm.address)) continue;
      const pAddr = resolveParentAddr(tm.parent, tm.address, byAddr, byBare);
      if (pAddr && internal.has(pAddr)) {
        internal.add(tm.address);
        changed = true;
      }
    }
  }
  return internal;
};

export const foldTerminalsAndWorkspaces = (terminals, opts = {}) => {
  const { doriInfo = null, personas = {}, pins = [], nativeTitles = null } = opts || {};
  const list = Array.isArray(terminals) ? terminals : [];
  const byAddr = new Map(list.map((t) => [t.address, t]));
  const byBare = new Map();
  for (const t of list) {
    const b = bareIdOf(t.address);
    if (!byBare.has(b)) byBare.set(b, []);
    byBare.get(b).push(t);
  }
  const internalSet = collectDoriInternalAddresses(list, doriInfo);

  const parentOf = new Map();
  for (const tm of list) {
    const p = resolveParentAddr(tm.parent, tm.address, byAddr, byBare);
    if (p) parentOf.set(tm.address, p);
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
    if (!parentOf.has(tm.address)) continue;
    let root = parentOf.get(tm.address);
    const seen = new Set([tm.address]);
    while (root && parentOf.has(root) && !seen.has(root)) {
      seen.add(root);
      root = parentOf.get(root);
    }
    if (!childrenMap.has(root)) childrenMap.set(root, []);
    const { workspace, tabLabel } = resolveTerminalWorkspace(tm);
    const persona = resolveDesktopPersona({ ...tm, workspace, tabLabel }, personas, usedNames, nativeTitles);
    childPersonaByAddr.set(tm.address, persona);
    const { fgArgv: _dropChildArgv, ...safeTm } = tm;
    childrenMap.get(root).push({
      ...safeTm,
      workspace,
      tabLabel,
      displayName: persona.displayName,
      role: persona.role,
      sessionTitle: persona.sessionTitle,
      isCustomTitle: persona.isCustomTitle,
      isSubAgent: true,
      isDoriInternal: internalSet.has(tm.address),
      isPinned: isTerminalPinned({ ...tm, workspace }, pins),
      rootParent: root,
    });
  }

  return list.map((tm) => {
    const { workspace, tabLabel } = resolveTerminalWorkspace(tm);
    const persona = rootPersonaByAddr.get(tm.address) || childPersonaByAddr.get(tm.address) || resolveDesktopPersona({ ...tm, workspace, tabLabel }, personas, usedNames, nativeTitles);
    const { fgArgv: _dropRootArgv, ...safeTm } = tm;
    const enriched = {
      ...safeTm,
      workspace,
      tabLabel,
      displayName: persona.displayName,
      role: persona.role,
      sessionTitle: persona.sessionTitle,
      isCustomTitle: persona.isCustomTitle,
      isSubAgent: parentOf.has(tm.address),
      isDoriInternal: internalSet.has(tm.address),
      children: childrenMap.get(tm.address) || [],
    };
    return { ...enriched, isPinned: isTerminalPinned(enriched, pins) };
  });
};
