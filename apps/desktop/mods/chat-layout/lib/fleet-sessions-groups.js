import { archiveKeyForFleetSession, folderLabelFromCwd } from './fleet-sessions-data.js';

export const FLEET_GROUP_MODES = Object.freeze(['machine', 'workspace', 'recent']);

export const normalizeFleetGroupBy = (raw) =>
  (FLEET_GROUP_MODES.includes(raw) ? raw : 'machine');

export const workspaceLabelForSession = (session) => {
  const folder = String(session?.folder || folderLabelFromCwd(session?.cwd) || '').trim();
  return folder || '기본 워크스페이스';
};

export const buildFleetSessionArchiveEntry = (session) => {
  const key = archiveKeyForFleetSession(session);
  if (!key) return null;
  return {
    key,
    kind: 'item',
    id: String(session?.id || ''),
    label: String(session?.title || session?.folder || session?.id || ''),
    folder: String(session?.cwd || ''),
  };
};

const latestTime = (items) => items.reduce((m, s) => Math.max(m, Number(s?.time) || 0), 0);
const countLive = (items) => items.reduce((n, s) => n + (s?.isLive ? 1 : 0), 0);

const sortWorkspaceBuckets = (list) => list.sort(
  (a, b) => b.liveCount - a.liveCount || b.latestTime - a.latestTime || a.workspaceLabel.localeCompare(b.workspaceLabel),
);

export const groupFleetSessionsByMachine = (sessions = []) => {
  const byMachine = new Map();
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const mLabel = String(s?.machineLabel || 'local').trim() || 'local';
    let mBucket = byMachine.get(mLabel);
    if (!mBucket) { mBucket = new Map(); byMachine.set(mLabel, mBucket); }
    const wsLabel = workspaceLabelForSession(s);
    const wsKey = wsLabel.toLowerCase();
    let wsArr = mBucket.get(wsKey);
    if (!wsArr) { wsArr = { key: `${mLabel}::${wsKey}`, workspaceLabel: wsLabel, items: [] }; mBucket.set(wsKey, wsArr); }
    wsArr.items.push(s);
  }
  const groups = [];
  for (const [machineLabel, wsMap] of byMachine.entries()) {
    const workspaces = sortWorkspaceBuckets([...wsMap.values()].map((w) => ({
      ...w,
      liveCount: countLive(w.items),
      totalCount: w.items.length,
      latestTime: latestTime(w.items),
    })));
    const allItems = workspaces.flatMap((w) => w.items);
    groups.push({
      key: machineLabel,
      machineLabel,
      isLocal: machineLabel === 'local',
      liveCount: countLive(allItems),
      totalCount: allItems.length,
      latestTime: latestTime(allItems),
      workspaces,
    });
  }
  return groups.sort(
    (a, b) => Number(b.isLocal) - Number(a.isLocal)
      || b.liveCount - a.liveCount
      || b.latestTime - a.latestTime
      || a.machineLabel.localeCompare(b.machineLabel),
  );
};

export const groupFleetSessionsByWorkspace = (sessions = []) => {
  const byWs = new Map();
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const wsLabel = workspaceLabelForSession(s);
    const wsKey = wsLabel.toLowerCase();
    let bucket = byWs.get(wsKey);
    if (!bucket) { bucket = { key: wsKey, workspaceLabel: wsLabel, machines: new Set(), items: [] }; byWs.set(wsKey, bucket); }
    bucket.machines.add(String(s?.machineLabel || 'local'));
    bucket.items.push(s);
  }
  return sortWorkspaceBuckets([...byWs.values()].map((b) => ({
    key: b.key,
    workspaceLabel: b.workspaceLabel,
    machineCount: b.machines.size,
    liveCount: countLive(b.items),
    totalCount: b.items.length,
    latestTime: latestTime(b.items),
    items: b.items,
  })));
};

export const toggleGroupSelection = (selectedSet, keys = []) => {
  const next = new Set(selectedSet instanceof Set ? selectedSet : []);
  const clean = (Array.isArray(keys) ? keys : []).filter(Boolean);
  if (!clean.length) return next;
  const allOn = clean.every((k) => next.has(k));
  for (const k of clean) {
    if (allOn) next.delete(k);
    else next.add(k);
  }
  return next;
};
