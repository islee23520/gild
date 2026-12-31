import { formatArtifactReviewMessage, formatQueuedCommentsBlock } from './artifact-review.js';
import { baseName, stripAnsi } from './format.js';

export const BANNER_LINE_RE = /^\s*(?:(\d+)\s+artifacts?\s*[·•|\-]\s*)?\/artifact\s+to\s+review\s*$/i;
export const PICKER_HDR_RE = /Action\s+required\s*\((\d+)\s+left\)/i;
export const PICKER_KEYS_RE = /y\/n\s+Approve\/reject|shift\+a\s+Approve\s+all|\bp\s+Preview\b[\s\S]{0,40}\besc\s+Done\b/i;
export const PICKER_ACTIONS_RE = /\s+open\s+approve\s+reject\s*$/i;
export const DETAIL_HINT_RE = /(?:c\s+comment|d\s+delete|m\s+mermaid|t\s+outline)[\s\S]{0,160}esc(?:\s+(?:back|close))?/i;
export const PICKER_ROW_RE = /^\s*([›❯▸>])?\s*(?:\[([ xX✓✗✔✘])\]|([□☐☑✓✗✔✘]))\s+(?:(?:new|mod|modified|updated|del|deleted|approved|rejected)\s+)?(.+?)\s*$/;
export const BARE_PROMPT_RE = /^\s*[>❯]\s*$/;
const HC_META_LINE_RE = /^\[hc\]\s/i;

export const cleanTailLines = (rawScreen, maxLines = 44) => {
  const raw = String(rawScreen || '');
  const tail = raw.length > 6144 ? raw.slice(-6144) : raw;
  return stripAnsi(tail).split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim().length > 0 && !HC_META_LINE_RE.test(l.trim())).slice(-maxLines);
};

export const normArtBase = (s) => String(s || '').trim().split(/[\\/]/).pop().toLowerCase();

export const detectAgyArtifactTui = (rawScreen) => {
  const lines = cleanTailLines(rawScreen, 44);
  if (!lines.length) return null;
  const endsWithBarePrompt = BARE_PROMPT_RE.test(lines[lines.length - 1] || '');
  const tailSlice = lines.slice(-6);
  const tailFooter = tailSlice.join('\n');
  const hasPickerKeys = !endsWithBarePrompt && PICKER_KEYS_RE.test(tailFooter);
  let lastHdrIdx = -1, hdrMatch = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = PICKER_HDR_RE.exec(lines[i]);
    if (m) { lastHdrIdx = i; hdrMatch = m; break; }
  }
  const footerRel = hasPickerKeys ? tailSlice.findIndex((l) => PICKER_KEYS_RE.test(l)) : -1;
  const footerIdx = hasPickerKeys && footerRel >= 0 ? Math.max(0, lines.length - tailSlice.length + footerRel) : lines.length;
  let blockLines = [];
  if (hasPickerKeys && lastHdrIdx >= 0 && lastHdrIdx < footerIdx) {
    blockLines = lines.slice(lastHdrIdx, footerIdx);
  } else if (hasPickerKeys) {
    for (let i = footerIdx - 1; i >= 0 && blockLines.length < 18; i -= 1) {
      if (!PICKER_ROW_RE.test(lines[i]) && !/^\s{2,}\S/.test(lines[i])) break;
      blockLines.unshift(lines[i]);
    }
  }
  const items = [];
  let cursorIndex = -1;
  for (const ln of blockLines) {
    const m = PICKER_ROW_RE.exec(ln);
    if (!m) continue;
    const focused = Boolean(m[1]);
    const mark = String(m[2] || m[3] || '').trim().toLowerCase();
    const name = m[4].replace(PICKER_ACTIONS_RE, '').replace(/\s+(?:approved|rejected)\s*$/i, '').trim();
    if (!name) continue;
    const status = (mark === '✓' || mark === '✔' || mark === '☑' || (mark === 'x' && /\bapproved\b/i.test(ln)))
      ? 'approved'
      : ((mark === '✗' || mark === '✘' || /\brejected\b/i.test(ln)) ? 'rejected' : 'pending');
    if (focused) cursorIndex = items.length;
    items.push({ index: items.length, name, path: '', status, focused });
  }
  const hasCursor = cursorIndex >= 0;
  const hasLivePicker = hasPickerKeys && (hasCursor || items.length <= 1);
  if (hasLivePicker) {
    const pendingCount = hdrMatch ? Number(hdrMatch[1]) : (items.filter((i) => i.status === 'pending').length || items.length);
    return { mode: 'picker', pendingCount: Math.max(1, pendingCount || 1), cursorIndex: hasCursor ? cursorIndex : 0, hasCursor, items, screenTail: lines.slice(-6) };
  }
  if (!endsWithBarePrompt && DETAIL_HINT_RE.test(tailFooter)) {
    return { mode: 'detail', pendingCount: 1, cursorIndex: 0, hasCursor: false, items: [], screenTail: lines.slice(-6) };
  }
  for (const ln of lines.slice(-12)) {
    const bm = BANNER_LINE_RE.exec(ln);
    if (bm) {
      const cnt = bm[1] ? Number(bm[1]) : 1;
      return { mode: 'banner', pendingCount: Math.max(1, cnt || 1), cursorIndex: 0, hasCursor: false, items: [], screenTail: lines.slice(-6) };
    }
  }
  return null;
};

export const buildAgyPickerKeys = (tuiState, { decision = 'approve', artifactName = '', approveAll = false } = {}) => {
  if (approveAll && decision !== 'approve' && decision !== 'approve-all') return null;
  const mode = (decision === 'approve-all' || (approveAll && decision === 'approve')) ? 'approve-all' : (decision === 'reject-all' ? 'reject-all' : decision);
  if (mode === 'approve-all') return ['shift+a', 'esc'];
  if (mode === 'reject-all') return ['shift+r', 'esc'];
  if (mode === 'review' || mode === 'feedback') return ['esc'];
  const items = Array.isArray(tuiState?.items) ? tuiState.items : [];
  if (!items.length || (items.length > 1 && tuiState?.hasCursor === false)) return null;
  const cur = Number.isInteger(tuiState?.cursorIndex) ? tuiState.cursorIndex : 0;
  const want = normArtBase(artifactName);
  let targetIdx = -1;
  if (want) {
    const matches = items.map((it, idx) => ({ it, idx })).filter(({ it }) => normArtBase(it.name) === want);
    if (matches.length !== 1 || matches[0].it.status !== 'pending') return null;
    targetIdx = matches[0].idx;
  } else {
    const pending = items.map((it, idx) => ({ it, idx })).filter(({ it }) => it.status === 'pending');
    if (pending.length !== 1 || (Number(tuiState?.pendingCount) || 1) !== 1) return null;
    targetIdx = pending[0].idx;
  }
  const delta = targetIdx - cur;
  const nav = delta > 0 ? Array.from({ length: delta }, () => 'down') : (delta < 0 ? Array.from({ length: -delta }, () => 'up') : []);
  return [...nav, mode === 'reject' ? 'n' : 'y', 'esc'];
};

export const buildArtifactApprovalPlan = (prompt, decision = 'approve', { comments = [], approveAll = false } = {}) => {
  if (approveAll && decision !== 'approve' && decision !== 'approve-all') return null;
  const rawName = String(prompt?.artifact?.name || prompt?.name || '').trim();
  const displayName = rawName || 'artifact';
  const artPath = String(prompt?.artifact?.path || '').trim();
  const hasNotes = Array.isArray(comments) && comments.length > 0;
  if (prompt?.tuiMode === 'picker' && !hasNotes) {
    const keys = buildAgyPickerKeys({ cursorIndex: prompt.tuiCursor || 0, hasCursor: prompt.tuiHasCursor !== false, items: prompt.tuiItems || [] }, { decision, artifactName: rawName, approveAll });
    if (keys) return { mode: 'keys-seq', steps: [keys] };
  }
  if (decision === 'approve' && prompt?.hasScreenMenu && !hasNotes && prompt?.tuiMode !== 'picker') {
    return { mode: 'keys-seq', steps: [['enter']] };
  }
  if (decision === 'reject') return { mode: 'text', text: formatArtifactReviewMessage(displayName, 'reject', { artPath, comments }) };
  if (decision === 'approve-all' || (approveAll && decision === 'approve')) return { mode: 'text', text: formatArtifactReviewMessage(displayName, 'approve-all', { artPath, comments }) };
  return { mode: 'text', text: formatArtifactReviewMessage(displayName, 'approve', { artPath, comments }) };
};

export const formatBatchArtifactReviewMessage = (decisions = [], { comments = [] } = {}) => {
  const list = (Array.isArray(decisions) ? decisions : []).filter((d) => d && (d.name || d.path) && d.decision);
  if (!list.length) return '';
  if (list.length === 1) {
    const one = list[0];
    const mode = one.decision === 'rejected' || one.decision === 'reject' ? 'reject' : 'approve';
    return formatArtifactReviewMessage(one.name || baseName(one.path || ''), mode, { comments, artPath: one.path || '' });
  }
  const allApproved = list.every((d) => d.decision === 'approved' || d.decision === 'approve');
  const allRejected = list.every((d) => d.decision === 'rejected' || d.decision === 'reject');
  const commentBlock = formatQueuedCommentsBlock(comments);
  if (allApproved) {
    const head = `[Approved All] ${list.map((d) => d.name || baseName(d.path || '')).join(', ')}`;
    return commentBlock ? `${head}\n${commentBlock}` : head;
  }
  if (allRejected) {
    const head = `[Rejected All] ${list.map((d) => d.name || baseName(d.path || '')).join(', ')}`;
    return commentBlock ? `${head}\n${commentBlock}` : head;
  }
  const lines = list.map((d) => `- [${(d.decision === 'rejected' || d.decision === 'reject') ? 'Rejected' : 'Approved'}] ${d.name || baseName(d.path || '')}`);
  const head = `[Artifact Review Summary (${list.length})]\n${lines.join('\n')}`;
  return commentBlock ? `${head}\n\n[Artifact Review Comments]\n${commentBlock}` : head;
};
