import { COMPOSER_INSERT_KEY, TARGET_KEY } from './channels.js';

export const COMPOSER_INSERT_TTL_MS = 15000;

export const emitComposerInsert = (
  setSharedFn,
  addr,
  text,
  { sharedFn = null, insertKey = COMPOSER_INSERT_KEY, now = Date.now() } = {},
) => {
  const targetAddr = String(addr || sharedFn?.(TARGET_KEY) || '').trim();
  const body = String(text || '');
  if (!targetAddr || !body || typeof setSharedFn !== 'function') return false;
  setSharedFn(insertKey, {
    seq: now + Math.random(),
    addr: targetAddr,
    text: body,
    createdAt: now,
  });
  return true;
};

export const consumeComposerInsert = (
  view,
  cx,
  activeTarget,
  req,
  {
    setSharedFn = null,
    updateDraftFn = null,
    insertKey = COMPOSER_INSERT_KEY,
    now = Date.now(),
    ttlMs = COMPOSER_INSERT_TTL_MS,
  } = {},
) => {
  if (!req || typeof req !== 'object') return false;
  const addr = String(req.addr || '').trim();
  const text = String(req.text || '');
  const createdAt = Number(req.createdAt || req.seq || 0);
  if (!req.seq || !addr || !text) {
    setSharedFn?.(insertKey, null);
    return false;
  }
  if (createdAt > 0 && (now - createdAt) > ttlMs) {
    setSharedFn?.(insertKey, null);
    return false;
  }
  if (req.seq === view?.lastComposerInsertSeq) {
    setSharedFn?.(insertKey, null);
    return false;
  }
  const activeAddr = String(activeTarget?.address || '').trim();
  if (!activeAddr || addr !== activeAddr) return false;

  view.lastComposerInsertSeq = req.seq;
  setSharedFn?.(insertKey, null);
  const cur = String(view.draft || '');
  const next = cur.trim() ? `${cur.trimEnd()} ${text} ` : `${text} `;
  updateDraftFn?.(view, activeAddr, next, { setShared: setSharedFn });
  const apply = (cx2) => {
    if (String(view.draft || '') === next && view.ta?.set_value) {
      view.syncingDraft = true;
      try { view.ta.set_value(next); } finally { view.syncingDraft = false; }
    }
    view.focusComposer?.(cx2, true);
  };
  if (cx?.timer?.after) cx.timer.after(0, apply);
  else apply(cx);
  return true;
};
