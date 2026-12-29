import { buildChannelItems } from './channels.js';
import { classifySpaceVisibility, collectDoriManagedAddresses } from './dori-visibility.js';
import { summarizeSpaceStatus } from './sidebar-groups.js';

const MENTION_RE = /#([^\s#]*)$/;
const MENTION_BEFORE_RE = /[\s(\[{]|[^\x00-\x7F]/;

export const detectSpaceMention = (draft, manualOpen = false, cursor = null, dismissedAt = null) => {
  const s = String(draft || '');
  if (!manualOpen && dismissedAt !== null && dismissedAt === s) {
    return { open: false, query: '', startIndex: -1, endIndex: -1 };
  }
  const end = Number.isInteger(cursor) && cursor >= 0 && cursor <= s.length ? cursor : s.length;
  const prefix = s.slice(0, end);
  const m = MENTION_RE.exec(prefix);
  if (m) {
    const query = m[1] || '';
    const startIndex = end - query.length - 1;
    const before = startIndex > 0 ? prefix[startIndex - 1] : '';
    if (!before || MENTION_BEFORE_RE.test(before)) {
      return { open: true, query, startIndex, endIndex: end };
    }
  }
  if (manualOpen) return { open: true, query: '', startIndex: end, endIndex: end };
  return { open: false, query: '', startIndex: -1, endIndex: -1 };
};

export const buildSessionMentionCandidates = ({
  liveTerminals = [], allAgents = [], spaceList = [], currentAddress = '',
  doriInfo = null, doriHcData = null, hiddenAddrs = null,
} = {}) => {
  const hidden = hiddenAddrs || collectDoriManagedAddresses({ doriInfo, hcData: doriHcData, liveTerminals });
  const spaceById = new Map();
  for (const sp of Array.isArray(spaceList) ? spaceList : []) {
    if (sp?.id && sp?.name) spaceById.set(String(sp.id), String(sp.name));
  }
  const seen = new Set();
  const out = [];
  const pushOne = (raw) => {
    const addr = String(raw?.address || '').trim();
    if (!addr || seen.has(addr) || hidden.has(addr)) return;
    if (raw?.state && String(raw.state).toLowerCase() !== 'live') return;
    seen.add(addr);
    const slash = addr.indexOf('/');
    const machineRaw = raw?.machine ? String(raw.machine).trim() : (slash > 0 ? addr.slice(0, slash) : '');
    const cwd = String(raw?.cwd || raw?.folder || '').trim();
    const folderBase = cwd ? cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd : '';
    const whereRaw = String(raw?.where || (raw?.spaceId ? spaceById.get(String(raw.spaceId)) : '') || raw?.spaceName || '').trim();
    const label = String(raw?.name || raw?.title || raw?.statusTitle || whereRaw || folderBase || addr).trim();
    const agent = String(raw?.agent || raw?.program?.name || raw?.program?.key || '').trim();
    const status = String(raw?.status || 'idle').trim().toLowerCase();
    out.push({
      id: `hc:${addr}`,
      kind: 'session',
      name: label,
      agent,
      where: whereRaw,
      machine: machineRaw || 'local',
      machineRaw,
      tag: `#${addr}`,
      folder: cwd,
      primaryAddr: addr,
      status,
      isCurrent: Boolean(currentAddress && addr === currentAddress),
    });
  };
  for (const ag of Array.isArray(allAgents) ? allAgents : []) pushOne(ag);
  for (const tm of Array.isArray(liveTerminals) ? liveTerminals : []) pushOne(tm);
  const rankStatus = (st) => (st === 'blocked' ? 0 : (st === 'working' ? 1 : 2));
  return out.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? 1 : -1;
    if (!a.machineRaw && b.machineRaw) return -1;
    if (!b.machineRaw && a.machineRaw) return 1;
    const sr = rankStatus(a.status) - rankStatus(b.status);
    if (sr !== 0) return sr;
    return a.tag < b.tag ? -1 : (a.tag > b.tag ? 1 : 0);
  });
};

export const buildSpaceMentionCandidates = ({
  spaceList = [], allPanes = [], allAgents = [], liveTerminals = [],
  doriInfo = null, doriHcData = null, hiddenAddrs = null,
} = {}) => {
  const hidden = hiddenAddrs || collectDoriManagedAddresses({ doriInfo, hcData: doriHcData, liveTerminals });
  const out = [];
  for (const sp of Array.isArray(spaceList) ? spaceList : []) {
    if (!sp?.name) continue;
    const machineRaw = sp.machine ? String(sp.machine).trim() : '';
    const rawItems = buildChannelItems(sp, allPanes, allAgents, liveTerminals);
    const vis = classifySpaceVisibility({ tabItems: rawItems.tabItems, subItems: rawItems.subItems, hiddenAddrs: hidden });
    if (vis.hidden) continue;
    const summary = summarizeSpaceStatus(sp, vis.tabItems, vis.subItems);
    out.push({
      id: sp.id || `${machineRaw}/${sp.name}`,
      name: String(sp.name),
      machine: machineRaw || 'local',
      machineRaw,
      tag: machineRaw ? `#${machineRaw}/${sp.name}` : `#${sp.name}`,
      folder: String(summary.primaryItem?.folder || sp.folder || ''),
      primaryAddr: String(summary.primaryItem?.address || ''),
      status: summary.aggStatus || sp.status || 'idle',
    });
  }
  return out.sort((a, b) => {
    if (!a.machineRaw && b.machineRaw) return -1;
    if (!b.machineRaw && a.machineRaw) return 1;
    return a.tag < b.tag ? -1 : (a.tag > b.tag ? 1 : 0);
  });
};

export const resolveSpaceMentionTag = (rawTag, opts = {}) => {
  const norm = String(rawTag || '').trim().replace(/^#+/, '').toLowerCase();
  if (!norm) return null;
  const cands = buildSpaceMentionCandidates(opts);
  return cands.find((c) => c.tag.slice(1).toLowerCase() === norm || c.name.toLowerCase() === norm) || null;
};

export const filterMentionCandidates = (candidates = [], query = '') => {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return candidates;
  const scored = [];
  for (const c of candidates) {
    const nameL = String(c.name || '').toLowerCase();
    const tagL = String(c.tag || '').toLowerCase();
    const machL = String(c.machine || '').toLowerCase();
    const foldL = String(c.folder || '').toLowerCase();
    const addrL = String(c.primaryAddr || '').toLowerCase();
    const whereL = String(c.where || '').toLowerCase();
    const agentL = String(c.agent || '').toLowerCase();
    let score = 0;
    if (nameL === q || tagL === `#${q}` || addrL === q) score = 100;
    else if (nameL.startsWith(q) || addrL.startsWith(q)) score = 80;
    else if (tagL.slice(1).startsWith(q) || whereL.startsWith(q)) score = 70;
    else if (nameL.includes(q) || tagL.includes(q) || addrL.includes(q)) score = 50;
    else if (machL.includes(q) || foldL.includes(q) || whereL.includes(q) || agentL.includes(q)) score = 30;
    if (score > 0) scored.push({ c, score });
  }
  return scored.sort((a, b) => b.score - a.score || (a.c.tag < b.c.tag ? -1 : (a.c.tag > b.c.tag ? 1 : 0))).map((x) => x.c);
};

export const spliceMention = (draft, det, candidate) => {
  const s = String(draft || '');
  const tag = candidate?.tag || '';
  if (!tag) return { text: s, cursor: s.length };
  if (det && det.startIndex >= 0 && det.endIndex >= det.startIndex && s[det.startIndex] === '#') {
    const before = s.slice(0, det.startIndex);
    const after = s.slice(det.endIndex);
    const trail = after.startsWith(' ') ? '' : ' ';
    return { text: `${before}${tag}${trail}${after}`, cursor: before.length + tag.length + 1 };
  }
  const at = det && det.startIndex >= 0 && det.startIndex <= s.length ? det.startIndex : s.length;
  const before = s.slice(0, at);
  const after = s.slice(at);
  const sep = before && !/[\s(\[{,:]$/.test(before) ? ' ' : '';
  const trail = after.startsWith(' ') ? '' : ' ';
  return { text: `${before}${sep}${tag}${trail}${after}`, cursor: before.length + sep.length + tag.length + 1 };
};

export const applyMentionInsert = (draft, det, candidate) => spliceMention(draft, det, candidate).text;

export const moveMentionSel = (view, items, delta, cx) => {
  if (!items?.length) return;
  const cur = Number.isInteger(view.mentionSel) ? view.mentionSel : 0;
  view.mentionSel = (cur + delta + items.length) % items.length;
  cx.notify();
};

export const insertMention = (view, det, candidate, cx, opts = {}) => {
  if (!candidate) return;
  const { text: next, cursor: nextCur } = spliceMention(view.draft, det, candidate);
  view.syncingDraft = true;
  try {
    view.draft = next;
    view.ta?.set_value?.(next);
    view.ta?.set_selected_range?.({ start: nextCur, end: nextCur });
  } finally {
    view.syncingDraft = false;
  }
  if (opts?.updateActiveDraft) opts.updateActiveDraft(view, view.lastAddr, next, { setShared: opts.setShared });
  view.mentionManualOpen = false;
  view.mentionDismissedAt = null;
  view.mentionSel = 0;
  view.mentionTop = 0;
  view.ta?.focus?.();
  cx.notify();
};
