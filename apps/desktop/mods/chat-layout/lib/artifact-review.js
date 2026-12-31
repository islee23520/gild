import { resolveTargetMachine } from './channels.js';
import { isDoriAddress } from './dori-state.js';
import { baseName } from './format.js';
import { isRoomAddress } from './room-scope.js';

export const ARTIFACT_COMMENTS_KEY = 'chat-layout.artifact-comments';
export const ARTIFACT_REVIEW_STATUS_KEY = 'chat-layout.artifact-review-status';
const MAX_COMMENTS_PER_SESSION = 20;

export const getArtifactReviewStatus = (sessionAddr, artPath, sharedFn, currentMtime = 0) => {
  const addr = String(sessionAddr || '').trim(), fp = String(artPath || '').trim();
  if (!addr || !fp || typeof sharedFn !== 'function') return null;
  const raw = sharedFn(ARTIFACT_REVIEW_STATUS_KEY);
  const entry = raw && typeof raw === 'object' ? raw[`${addr}|${fp}`] : null;
  if (!entry || !entry.status) return null;
  const curMt = Number(currentMtime) || 0, savedMt = Number(entry.mtime) || 0;
  if (curMt > 0 && savedMt > 0 && curMt > savedMt) return null;
  return entry.status;
};

export const getCachedArtifactReviewStatus = (view, sessionAddr, artPath, sharedFn, currentMtime = 0) => {
  const addr = String(sessionAddr || '').trim(), fp = String(artPath || '').trim();
  if (!addr || !fp || typeof sharedFn !== 'function') return null;
  const now = Date.now();
  const memo = view?._artRevStatusMemo;
  const raw = (memo && (now - memo.at) < 1500) ? memo.val : (() => {
    const val = sharedFn(ARTIFACT_REVIEW_STATUS_KEY);
    if (view) view._artRevStatusMemo = { at: now, val };
    return val;
  })();
  const entry = raw && typeof raw === 'object' ? raw[`${addr}|${fp}`] : null;
  if (!entry || !entry.status) return null;
  const curMt = Number(currentMtime) || 0, savedMt = Number(entry.mtime) || 0;
  if (curMt > 0 && savedMt > 0 && curMt > savedMt) return null;
  return entry.status;
};

export const setArtifactReviewStatus = (sessionAddr, artPath, status, { shared, setShared, mtime = 0 } = {}) => {
  const addr = String(sessionAddr || '').trim(), fp = String(artPath || '').trim();
  if (!addr || !fp || typeof setShared !== 'function') return;
  const raw = typeof shared === 'function' ? shared(ARTIFACT_REVIEW_STATUS_KEY) : null;
  const map = raw && typeof raw === 'object' ? { ...raw } : {};
  const key = `${addr}|${fp}`;
  if (!status) delete map[key];
  else map[key] = { status: String(status), mtime: Number(mtime) || 0, at: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > 120) {
    keys.sort((a, b) => (map[a]?.at || 0) - (map[b]?.at || 0));
    for (const k of keys.slice(0, keys.length - 120)) delete map[k];
  }
  setShared(ARTIFACT_REVIEW_STATUS_KEY, map);
};

export const isRealReviewSession = (addr) =>
  Boolean(typeof addr === 'string' && addr.trim() && !isRoomAddress(addr) && !isDoriAddress(addr));

export const resolveReviewSessionAddr = (art = null, listBundle = null, fallbackAddr = '') => {
  for (const cand of [art?.session, listBundle?.address, fallbackAddr]) {
    if (isRealReviewSession(cand)) return String(cand).trim();
  }
  return '';
};

const readCommentMap = (sharedFn) => {
  const raw = typeof sharedFn === 'function' ? sharedFn(ARTIFACT_COMMENTS_KEY) : null;
  return raw && typeof raw === 'object' ? raw : {};
};

export const getReviewComments = (sessionAddr, sharedFn, artPath = '') => {
  const addr = String(sessionAddr || '').trim();
  if (!addr) return [];
  const list = Array.isArray(readCommentMap(sharedFn)[addr]) ? readCommentMap(sharedFn)[addr] : [];
  if (!artPath) return list;
  const norm = String(artPath).trim();
  return list.filter((c) => !c.path || c.path === norm);
};

export const addReviewComment = (sessionAddr, { path = '', name = '', section = '', text = '' } = {}, { shared, setShared } = {}) => {
  const addr = String(sessionAddr || '').trim();
  const body = String(text || '').trim();
  if (!addr || !body || typeof setShared !== 'function') return null;
  const map = { ...readCommentMap(shared) };
  const prev = Array.isArray(map[addr]) ? map[addr] : [];
  const item = {
    id: `rc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    path: String(path || '').trim(),
    name: String(name || baseName(path || '') || 'artifact').trim() || 'artifact',
    section: String(section || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    text: body.slice(0, 1200),
    createdAt: Date.now(),
  };
  map[addr] = [...prev, item].slice(-MAX_COMMENTS_PER_SESSION);
  setShared(ARTIFACT_COMMENTS_KEY, map);
  return item;
};

export const removeReviewComment = (sessionAddr, commentId, { shared, setShared } = {}) => {
  const addr = String(sessionAddr || '').trim();
  if (!addr || !commentId || typeof setShared !== 'function') return;
  const map = { ...readCommentMap(shared) };
  const next = (Array.isArray(map[addr]) ? map[addr] : []).filter((c) => c.id !== commentId);
  if (next.length) map[addr] = next; else delete map[addr];
  setShared(ARTIFACT_COMMENTS_KEY, map);
};

export const removeReviewCommentsByIds = (sessionAddr, ids = [], { shared, setShared } = {}) => {
  const addr = String(sessionAddr || '').trim();
  const drop = new Set((Array.isArray(ids) ? ids : []).filter(Boolean));
  if (!addr || !drop.size || typeof setShared !== 'function') return;
  const map = { ...readCommentMap(shared) };
  const next = (Array.isArray(map[addr]) ? map[addr] : []).filter((c) => !drop.has(c.id));
  if (next.length) map[addr] = next; else delete map[addr];
  setShared(ARTIFACT_COMMENTS_KEY, map);
};

export const clearReviewComments = (sessionAddr, { shared, setShared } = {}, artPath = '') => {
  const addr = String(sessionAddr || '').trim();
  if (!addr || typeof setShared !== 'function') return;
  const map = { ...readCommentMap(shared) };
  if (!artPath) { delete map[addr]; }
  else {
    const next = (Array.isArray(map[addr]) ? map[addr] : []).filter((c) => c.path && c.path !== artPath);
    if (next.length) map[addr] = next; else delete map[addr];
  }
  setShared(ARTIFACT_COMMENTS_KEY, map);
};

export const restoreReviewComments = (sessionAddr, comments = [], { shared, setShared } = {}) => {
  const addr = String(sessionAddr || '').trim();
  if (!addr || !Array.isArray(comments) || !comments.length || typeof setShared !== 'function') return;
  const map = { ...readCommentMap(shared) };
  const prev = Array.isArray(map[addr]) ? map[addr] : [];
  const seen = new Set(prev.map((c) => c.id));
  map[addr] = [...comments.filter((c) => c && !seen.has(c.id)), ...prev].slice(-MAX_COMMENTS_PER_SESSION);
  setShared(ARTIFACT_COMMENTS_KEY, map);
};

export const formatQueuedCommentsBlock = (comments = []) => {
  const list = (Array.isArray(comments) ? comments : []).filter((c) => c && String(c.text || '').trim());
  if (!list.length) return '';
  return list.map((c, idx) => {
    const art = String(c.name || baseName(c.path || '') || 'artifact').trim();
    const sec = String(c.section || '').trim();
    const hdr = sec ? `[${art} · "${sec}"]` : `[${art}]`;
    return `${idx + 1}. ${hdr} ${String(c.text).trim()}`;
  }).join('\n');
};

export const consumeReviewCommentsForSend = (sessionAddr, rawText, { shared, setShared } = {}) => {
  const comments = getReviewComments(sessionAddr, shared);
  if (!comments.length) return { comments: [], text: rawText };
  clearReviewComments(sessionAddr, { shared, setShared });
  const block = formatQueuedCommentsBlock(comments);
  const head = `[Artifact Review Comments (${comments.length})]\n${block}`;
  const trimmed = String(rawText || '').trim();
  return { comments, text: trimmed ? `${head}\n\n${trimmed}` : head };
};

export const formatArtifactReviewMessage = (artName, decision = 'approve', { comment = '', comments = [], artPath = '' } = {}) => {
  const name = String(artName || baseName(artPath || '') || 'artifact').trim() || 'artifact';
  const note = String(comment || '').trim();
  const list = (Array.isArray(comments) ? comments : []).filter((c) => c && String(c.text || '').trim());
  const combined = [formatQueuedCommentsBlock(list), note].filter(Boolean).join('\n');
  if (decision === 'reject-all') return combined ? `[Rejected All] ${name}\n${combined}` : `[Rejected All] ${name}`;
  if (decision === 'reject') return combined ? `[Rejected] ${name}\n${combined}` : `[Rejected] ${name}`;
  if (decision === 'review' || (decision === 'feedback' && combined)) {
    const loc = artPath ? ` (${artPath})` : '';
    return combined ? `[Artifact Review: ${name}]${loc}\n${combined}` : `[Feedback] ${name}\n`;
  }
  if (decision === 'approve-all') return combined ? `[Approved All] ${name}\n${combined}` : `[Approved All] ${name}`;
  return combined ? `[Approved] ${name}\n${combined}` : `[Approved] ${name}`;
};

export const mergeTurnArtifacts = (turnArtifacts = [], textLinks = [], sessionAddr = '', targetMachine = null) => {
  const seen = new Set();
  const out = [];
  const push = (raw) => {
    const fp = String(raw?.path || '').trim();
    if (!fp || seen.has(fp)) return;
    seen.add(fp);
    out.push({
      path: fp,
      name: String(raw?.name || baseName(fp)).trim() || baseName(fp),
      summary: String(raw?.summary || '').trim(),
      kind: String(raw?.kind || ''),
      requestFeedback: Boolean(raw?.requestFeedback),
      session: isRealReviewSession(raw?.session) ? raw.session : (isRealReviewSession(sessionAddr) ? sessionAddr : ''),
      machine: raw?.machine ?? targetMachine ?? null,
    });
  };
  for (const a of Array.isArray(turnArtifacts) ? turnArtifacts : []) push(a);
  for (const a of Array.isArray(textLinks) ? textLinks : []) push(a);
  return out.slice(0, 8);
};

export const collectRoomArtifacts = ({ roomSessions = [], nativeDataMap = null, personaMap = null } = {}) => {
  const seen = new Set();
  const out = [];
  const mapGet = (m, k) => (m && typeof m.get === 'function' ? m.get(k) : m?.[k]);
  for (const s of Array.isArray(roomSessions) ? roomSessions : []) {
    if (!s?.address || !isRealReviewSession(s.address)) continue;
    const nat = mapGet(nativeDataMap, s.address);
    const arts = Array.isArray(nat?.artifacts) ? nat.artifacts : [];
    if (!arts.length) continue;
    const persona = mapGet(personaMap, s.address) || null;
    const ownerName = String(persona?.displayName || s.name || s.address);
    const machine = resolveTargetMachine(s);
    for (const a of arts) {
      const fp = String(a?.path || '').trim();
      if (!fp) continue;
      const key = `${s.address}|${fp}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        ...a,
        path: fp,
        name: String(a.name || baseName(fp)),
        session: s.address,
        machine: a.machine ?? machine ?? null,
        ownerName,
      });
    }
  }
  out.sort((a, b) => (Number(b.mtime) || 0) - (Number(a.mtime) || 0));
  return out.slice(0, 80);
};
