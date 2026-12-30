import { COMPOSER_INSERT_KEY, TARGET_KEY } from './channels.js';

export const COMPOSER_INSERT_TTL_MS = 15000;
export const COMPOSER_INSERT_MAX_QUEUE = 8;

let _insertCounter = 0;
const _queueMirror = new WeakMap();

const toQueue = (raw) => {
  if (Array.isArray(raw)) return raw.filter((r) => r && typeof r === 'object');
  if (raw && typeof raw === 'object') return [raw];
  return [];
};

const getMirrorBucket = (setSharedFn) => {
  if (typeof setSharedFn !== 'function') return null;
  let map = _queueMirror.get(setSharedFn);
  if (!map) {
    map = new Map();
    _queueMirror.set(setSharedFn, map);
  }
  return map;
};

const writeQueue = (setSharedFn, insertKey, queue) => {
  if (typeof setSharedFn !== 'function') return;
  const bucket = getMirrorBucket(setSharedFn);
  if (!queue.length) {
    bucket?.delete(insertKey);
    setSharedFn(insertKey, null);
    return;
  }
  bucket?.set(insertKey, queue);
  setSharedFn(insertKey, queue.length === 1 ? queue[0] : queue);
};

export const emitComposerInsert = (
  setSharedFn,
  addr,
  text,
  { sharedFn = null, insertKey = COMPOSER_INSERT_KEY, now = Date.now(), attachments = null } = {},
) => {
  const targetAddr = String(addr || sharedFn?.(TARGET_KEY) || '').trim();
  const body = String(text || '');
  const atts = Array.isArray(attachments) ? attachments.filter(Boolean) : [];
  if (!targetAddr || (!body && atts.length === 0) || typeof setSharedFn !== 'function') return false;
  _insertCounter += 1;
  const entry = {
    seq: `${now}-${_insertCounter}`,
    addr: targetAddr,
    text: body,
    ...(atts.length > 0 ? { attachments: atts } : {}),
    createdAt: now,
  };
  const existingRaw = typeof sharedFn === 'function'
    ? sharedFn(insertKey)
    : getMirrorBucket(setSharedFn)?.get(insertKey);
  const prev = toQueue(existingRaw);
  const next = [
    ...prev.filter((r) => {
      const ts = Number(r.createdAt || 0);
      return ts <= 0 || (now - ts) <= COMPOSER_INSERT_TTL_MS;
    }),
    entry,
  ];
  if (next.length > COMPOSER_INSERT_MAX_QUEUE) return false;
  writeQueue(setSharedFn, insertKey, next);
  return true;
};

const pruneLiveQueue = (sharedFn, setSharedFn, insertKey, fallbackQueue, dropSeqs, dropInvalid = false) => {
  if (typeof setSharedFn !== 'function') return;
  const liveRaw = typeof sharedFn === 'function'
    ? sharedFn(insertKey)
    : getMirrorBucket(setSharedFn)?.get(insertKey);
  const base = liveRaw !== undefined ? toQueue(liveRaw) : fallbackQueue;
  const next = base.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    if (!item.seq) return !dropInvalid;
    return !dropSeqs.has(item.seq);
  });
  writeQueue(setSharedFn, insertKey, next);
};

export const consumeComposerInsert = (
  view,
  cx,
  activeTarget,
  rawReq,
  {
    sharedFn = null,
    setSharedFn = null,
    updateDraftFn = null,
    appendAttachmentsFn = null,
    maxAttachments = 8,
    notifyFn = null,
    insertKey = COMPOSER_INSERT_KEY,
    now = Date.now(),
    ttlMs = COMPOSER_INSERT_TTL_MS,
  } = {},
) => {
  const queue = toQueue(rawReq);
  if (!queue.length || !view || typeof view !== 'object') return false;
  const activeAddr = String(activeTarget?.address || '').trim();
  const seen = view._consumedInsertSeqs instanceof Set ? view._consumedInsertSeqs : (view._consumedInsertSeqs = new Set());
  const dropSeqs = new Set();
  const claimed = [];
  let dropInvalid = false;

  // Pass 1 (atomic claim): partition invalid/expired/duplicate and matching activeAddr entries
  // and prune the ENTIRE claimed batch from the live queue BEFORE invoking any user callbacks,
  // so neither reentrant emitComposerInsert nor nested consumeComposerInsert can drop or duplicate items.
  for (const req of queue) {
    const addr = String(req.addr || '').trim();
    const text = String(req.text || '');
    const atts = Array.isArray(req.attachments) ? req.attachments.filter(Boolean) : [];
    const createdAt = Number(req.createdAt || 0);
    if (!req.seq || !addr || (!text && atts.length === 0)) {
      if (req.seq) dropSeqs.add(req.seq); else dropInvalid = true;
      continue;
    }
    if (createdAt > 0 && (now - createdAt) > ttlMs) { dropSeqs.add(req.seq); continue; }
    if (req.seq === view.lastComposerInsertSeq || seen.has(req.seq)) { dropSeqs.add(req.seq); continue; }
    if (!activeAddr || addr !== activeAddr) continue;

    dropSeqs.add(req.seq);
    seen.add(req.seq);
    if (seen.size > 64) seen.delete(seen.values().next().value);
    claimed.push({ req, text, atts });
  }

  if (dropSeqs.size > 0 || dropInvalid) {
    pruneLiveQueue(sharedFn, setSharedFn, insertKey, queue, dropSeqs, dropInvalid);
  }

  let appliedAny = false;
  for (const { req, text, atts } of claimed) {
    try {
      if (atts.length > 0) {
        const curLen = Array.isArray(view.attachments) ? view.attachments.length : 0;
        if (curLen + atts.length > maxAttachments || typeof appendAttachmentsFn !== 'function') {
          try { notifyFn?.({ level: 'warning', title: '리뷰가 드래프트 밖에 저장됨', body: atts.join('\n') }); } catch {}
          continue;
        }
        try {
          appendAttachmentsFn(view, atts, cx);
        } catch {
          try { notifyFn?.({ level: 'warning', title: '리뷰가 드래프트 밖에 저장됨', body: atts.join('\n') }); } catch {}
          continue;
        }
      }

      view.lastComposerInsertSeq = req.seq;
      if (text) {
        const cur = String(view.draft || '');
        const next = cur.trim() ? `${cur.trimEnd()} ${text} ` : `${text} `;
        updateDraftFn?.(view, activeAddr, next, { setShared: setSharedFn });
        appliedAny = true;
        const apply = (cx2) => {
          if (!view?.ta) return;
          // Strict target & draft equality check so switching or clearing view.lastAddr
          // before cx.defer fires cannot clobber the active composer.
          if (view.lastAddr !== activeAddr) return;
          if (view.draft !== next) return;
          view.syncingDraft = true;
          try { view.ta.set_value(next); } finally { view.syncingDraft = false; }
          view.focusComposer?.(cx2);
          cx2?.notify?.();
        };
        if (cx?.timer?.after) cx.timer.after(0, apply);
        else if (typeof cx?.defer === 'function') cx.defer((cx2) => apply(cx2));
        else apply(cx);
      } else {
        appliedAny = true;
      }
    } catch {
      // Isolate per-entry callback failures so remaining claimed items still apply cleanly.
    }
  }

  return appliedAny;
};
