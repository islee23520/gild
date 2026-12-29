import { ANSI_RE } from './format.js';

export const DRAFTS_KEY = 'chat-layout.drafts';

const FOOTER_STOP_RE = /(\? for shortcuts|esc to cancel|●\s*(READY|WORKING|BLOCKED)|accept-edits|⚡\s*ultraworking|\bctx\s+\d+%)/i;
const PROMPT_DRAFT_RE = /^[>❯›]\s+(\S.*)$/;
const PLACEHOLDER_RE = /^(?:Type your message|Ask anything|Send a message|Enter a prompt|Message\.\.\.|Message…|메시지 입력)/i;

export const saveSessionDraft = (map, addr, text) => {
  if (!(map instanceof Map) || !addr) return;
  const val = String(text || '');
  if (val) map.set(addr, val);
  else map.delete(addr);
};

export const getSessionDraft = (map, addr) =>
  (map instanceof Map && addr ? String(map.get(addr) || '') : '');

export const saveSessionAttachments = (map, addr, list) => {
  if (!(map instanceof Map) || !addr) return;
  const arr = Array.isArray(list) ? list : [];
  if (arr.length > 0) map.set(addr, [...arr]);
  else map.delete(addr);
};

export const getSessionAttachments = (map, addr) =>
  (map instanceof Map && addr && Array.isArray(map.get(addr)) ? [...map.get(addr)] : []);

export const publishDraftMap = (map, setSharedFn) => {
  if (typeof setSharedFn !== 'function') return;
  const obj = {};
  if (map instanceof Map) {
    for (const [k, v] of map.entries()) {
      if (k && v) obj[k] = String(v);
    }
  }
  setSharedFn(DRAFTS_KEY, obj);
};

export const removeSharedDraft = (addr, { shared, setShared } = {}) => {
  if (!addr || typeof setShared !== 'function') return;
  const cur = shared?.(DRAFTS_KEY);
  const next = cur && typeof cur === 'object' && !Array.isArray(cur) ? { ...cur } : {};
  delete next[addr];
  setShared(DRAFTS_KEY, next);
};

export const updateActiveDraft = (view, addr, text, { setShared } = {}) => {
  if (!view) return;
  if (!(view.draftsByAddr instanceof Map)) view.draftsByAddr = new Map();
  const val = String(text || '');
  view.draft = val;
  if (addr) {
    view._draftDirty = false;
    saveSessionDraft(view.draftsByAddr, addr, val);
    publishDraftMap(view.draftsByAddr, setShared);
  } else if (!val) {
    view._draftDirty = false;
  }
};

export const updateActiveAttachments = (view, addr) => {
  if (!view) return;
  if (!(view.attachmentsByAddr instanceof Map)) view.attachmentsByAddr = new Map();
  if (addr) saveSessionAttachments(view.attachmentsByAddr, addr, view.attachments);
};

export const clearSessionDraft = (view, addr, { setShared } = {}) => {
  if (!view || !addr) return;
  view._draftDirty = false;
  if (view.draftsByAddr instanceof Map) view.draftsByAddr.delete(addr);
  if (view.attachmentsByAddr instanceof Map) view.attachmentsByAddr.delete(addr);
  publishDraftMap(view.draftsByAddr, setShared);
};

const applyTaValue = (view, expectedDraft, defer) => {
  if (!view?.ta?.set_value) return;
  const val = String(expectedDraft || '');
  const run = () => {
    if (String(view.draft || '') !== val) return;
    if (typeof view.ta.value === 'function' && view.ta.value() === val) return;
    view.syncingDraft = true;
    try { view.ta.set_value(val); } finally { view.syncingDraft = false; }
  };
  if (typeof defer === 'function') defer(run);
  else run();
};

export const syncExternalDraftClear = (view, addr, sharedObj, { defer = null } = {}) => {
  if (!view || !addr || !view.draft || view._draftDirty) return false;
  if (!sharedObj || typeof sharedObj !== 'object' || Array.isArray(sharedObj)) return false;
  if (sharedObj[addr]) return false;
  view.draft = '';
  if (view.draftsByAddr instanceof Map) view.draftsByAddr.delete(addr);
  applyTaValue(view, '', defer);
  return true;
};

export const switchViewDraftState = (view, prevAddr, nextAddr, { setShared, shared, defer = null } = {}) => {
  if (!view) return;
  if (!(view.draftsByAddr instanceof Map)) view.draftsByAddr = new Map();
  if (!(view.attachmentsByAddr instanceof Map)) view.attachmentsByAddr = new Map();
  if (prevAddr && prevAddr !== nextAddr) {
    saveSessionDraft(view.draftsByAddr, prevAddr, view.draft);
    saveSessionAttachments(view.attachmentsByAddr, prevAddr, view.attachments);
  }
  if (nextAddr && nextAddr !== prevAddr) {
    const sharedObj = shared?.(DRAFTS_KEY);
    let nextDraft = getSessionDraft(view.draftsByAddr, nextAddr);
    if (nextDraft && sharedObj && typeof sharedObj === 'object' && !Array.isArray(sharedObj) && !(nextAddr in sharedObj)) {
      nextDraft = '';
      view.draftsByAddr.delete(nextAddr);
    }
    const nextAtts = getSessionAttachments(view.attachmentsByAddr, nextAddr);
    view.slashManualOpen = false;
    view.mentionManualOpen = false;
    view.fileManualOpen = false;
    view.fileDismissedAt = null;
    view.slashSel = 0;
    view.slashTop = 0;
    view.mentionSel = 0;
    view.fileSel = 0;
    view.fileTop = 0;
    view.draft = nextDraft;
    view._draftDirty = false;
    view.attachments = nextAtts;
    applyTaValue(view, nextDraft, defer);
    publishDraftMap(view.draftsByAddr, setShared);
  }
};

const RULE_LINE_RE = /^[─━═]{10,}(?:\s+ctx\s+\d+%\s*[─━═]*)?$/;
const normCmp = (s) => String(s || '').replace(/\s+/g, ' ').trim();

export const extractTerminalDraft = (rawScreen, lastUserText = '') => {
  if (!rawScreen) return '';
  const raw = String(rawScreen);
  const sliced = raw.length > 4096 ? raw.slice(-4096) : raw;
  const tail = sliced.replace(/\r\n/g, '\n').split('\n').slice(-20)
    .map((ln) => ln.replace(ANSI_RE, '').trim());
  let end = tail.length;
  while (end > 0 && (!tail[end - 1] || tail[end - 1].startsWith('[hc]'))) end -= 1;
  let lastRule = -1;
  for (let i = end - 1; i >= 0; i -= 1) {
    if (RULE_LINE_RE.test(tail[i])) { lastRule = i; break; }
  }
  if (lastRule <= 0) return '';
  let prevRule = -1;
  for (let i = lastRule - 1; i >= 0; i -= 1) {
    if (RULE_LINE_RE.test(tail[i])) { prevRule = i; break; }
  }
  const boxStart = prevRule >= 0 ? prevRule + 1 : Math.max(0, lastRule - 4);
  const lastNorm = normCmp(lastUserText);
  for (let i = lastRule - 1; i >= boxStart; i -= 1) {
    const clean = tail[i];
    if (!clean || FOOTER_STOP_RE.test(clean)) continue;
    const m = PROMPT_DRAFT_RE.exec(clean);
    if (!m) continue;
    const candidate = m[1].trim();
    if (!candidate || PLACEHOLDER_RE.test(candidate)) continue;
    const candNorm = normCmp(candidate);
    if (lastNorm && (lastNorm.startsWith(candNorm) || candNorm.startsWith(lastNorm.slice(0, 24)))) return '';
    return candidate.slice(0, 500);
  }
  return '';
};
