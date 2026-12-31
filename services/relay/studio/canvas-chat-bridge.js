const MAX_SUMMARY_LEN = 240;

const toCount = (val) => {
  if (Array.isArray(val)) return val.length;
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

export const countDeltaOps = (delta) => {
  const d = delta && typeof delta === 'object' ? delta : {};
  return {
    addedNodes: toCount(d.addedNodes),
    modifiedNodes: toCount(d.modifiedNodes),
    removedNodes: toCount(d.removedNodes),
    addedEdges: toCount(d.addedEdges),
    removedEdges: toCount(d.removedEdges),
  };
};

export const formatDeltaCounts = (delta) => {
  if (!delta || typeof delta !== 'object') return '';
  const c = countDeltaOps(delta);
  const parts = [];
  if (c.addedNodes) parts.push(`+${c.addedNodes} nodes`);
  if (c.modifiedNodes) parts.push(`~${c.modifiedNodes} nodes`);
  if (c.removedNodes) parts.push(`-${c.removedNodes} nodes`);
  if (c.addedEdges) parts.push(`+${c.addedEdges} edges`);
  if (c.removedEdges) parts.push(`-${c.removedEdges} edges`);
  return parts.join(', ');
};

const cleanLine = (val) => String(val ?? '').replace(/[\r\n]+/g, ' ').trim();

const boundLine = (text, maxLen = MAX_SUMMARY_LEN) => {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(0, maxLen - 3))}...`;
};

export const summarizeCanvasDelta = ({
  canvasId = 'canvas',
  rev = null,
  delta = null,
  summary = '',
  doc = null,
} = {}) => {
  const id = cleanLine(canvasId || doc?.id || 'canvas') || 'canvas';
  const resolvedRev = rev ?? doc?.rev;
  const revToken = resolvedRev !== undefined && resolvedRev !== null && String(resolvedRev).trim() !== ''
    ? String(resolvedRev).trim()
    : '?';
  let line = `[Canvas Delta] ${id} rev=${revToken}`;
  const counts = formatDeltaCounts(delta);
  if (counts) {
    line += ` (${counts})`;
  } else if (!delta && doc && typeof doc === 'object') {
    const nCnt = Object.keys(doc.nodes || {}).length;
    const eCnt = Object.keys(doc.edges || {}).length;
    line += ` nodes=${nCnt} edges=${eCnt}`;
  }
  const cleanSummary = cleanLine(summary);
  if (cleanSummary) {
    if (cleanSummary.startsWith('[Canvas Delta]')) {
      line = cleanSummary;
    } else {
      line += ` — ${cleanSummary}`;
    }
  }
  return boundLine(line);
};

export const normalizeCanvasDeltaEvent = (raw = {}) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const canvasId = cleanLine(src.canvasId || src.id || 'canvas') || 'canvas';
  const rev = src.rev ?? src.canvas?.rev ?? null;
  const baseRev = src.baseRev ?? null;
  const patch = Array.isArray(src.patch)
    ? src.patch
    : (Array.isArray(src.ops) ? src.ops : null);
  const delta = src.delta && typeof src.delta === 'object' ? src.delta : null;
  const source = cleanLine(src.source || 'ui') || 'ui';
  const summary = cleanLine(src.summary || '');
  const rawFormatted = cleanLine(src.formatted || '');
  const formatted = rawFormatted.startsWith('[Canvas Delta]')
    ? boundLine(rawFormatted)
    : summarizeCanvasDelta({ canvasId, rev, delta, summary });
  let at = cleanLine(src.at || '');
  if (!at) {
    const tsNum = Number(src.ts);
    at = Number.isFinite(tsNum) && tsNum > 0
      ? new Date(tsNum).toISOString()
      : new Date().toISOString();
  }
  return {
    type: 'canvas.delta',
    canvasId,
    rev,
    baseRev,
    patch,
    delta,
    source,
    summary,
    formatted,
    at,
  };
};

export const sendCanvasDeltaToChat = async (
  store,
  { summary = '', delta = null, closeAfterSend = false } = {},
  envWin = typeof window !== 'undefined' ? window : null,
) => {
  const st = store?.getState?.() || {};
  const doc = st.doc && typeof st.doc === 'object' ? st.doc : {};
  const id = cleanLine(doc.id || 'canvas') || 'canvas';
  const rev = doc.rev ?? null;
  const formatted = summarizeCanvasDelta({ canvasId: id, rev, delta, summary, doc });

  if (st.transport && st.transport !== 'offline' && typeof store?.rpc === 'function') {
    try {
      await store.rpc('POST', `/canvas/${encodeURIComponent(id)}/send-to-chat`, {
        canvasId: id,
        rev,
        delta,
        summary: cleanLine(summary) || formatted,
        closeAfterSend: Boolean(closeAfterSend),
      });
      return { ok: true, delivered: 'rpc', formatted };
    } catch {
      // Fall through to local clipboard / CustomEvent handoff when RPC is unavailable.
    }
  }

  const clip = envWin?.navigator?.clipboard || (typeof navigator !== 'undefined' ? navigator.clipboard : null);
  if (clip && typeof clip.writeText === 'function') {
    try {
      await Promise.resolve(clip.writeText(formatted)).catch(() => {});
    } catch {}
  }

  const EventCtor = envWin?.CustomEvent || (typeof CustomEvent !== 'undefined' ? CustomEvent : null);
  if (envWin && typeof envWin.dispatchEvent === 'function' && typeof EventCtor === 'function') {
    envWin.dispatchEvent(new EventCtor('gild:canvas-delta', {
      detail: {
        canvasId: id,
        rev,
        delta,
        summary: cleanLine(summary),
        formatted,
        closeAfterSend: Boolean(closeAfterSend),
      },
    }));
  }

  return { ok: true, delivered: 'local', formatted };
};

if (typeof window !== 'undefined') {
  window.__gildCanvasChatBridge = {
    summarizeCanvasDelta,
    normalizeCanvasDeltaEvent,
    sendCanvasDeltaToChat,
  };
}
