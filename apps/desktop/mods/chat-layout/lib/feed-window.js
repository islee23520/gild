export const DEFAULT_VISIBLE_TURNS = 4;
export const WARM_INITIAL_TURNS = 3;
export const TURN_WINDOW_STEP = 8;
export const MEGA_MSG_CHARS = 2400;
export const PREVIEW_MSG_CHARS = 1800;

export const sliceVisibleTurns = (turns, limit = DEFAULT_VISIBLE_TURNS) => {
  const list = Array.isArray(turns) ? turns : [];
  const cap = Math.max(1, Number(limit) || DEFAULT_VISIBLE_TURNS);
  if (list.length <= cap) {
    return { visible: list, startIndex: 0, hiddenCount: 0 };
  }
  const startIndex = list.length - cap;
  return { visible: list.slice(startIndex), startIndex, hiddenCount: startIndex };
};

export const nextTurnLimit = (currentLimit, totalTurns) => {
  const cur = Math.max(DEFAULT_VISIBLE_TURNS, Number(currentLimit) || DEFAULT_VISIBLE_TURNS);
  const total = Math.max(0, Number(totalTurns) || 0);
  if (total <= 0) return cur;
  return Math.min(total, cur + TURN_WINDOW_STEP);
};

export const resolveTurnLimit = (view, addr) => {
  const key = String(addr || '');
  if (!key || !view) return DEFAULT_VISIBLE_TURNS;
  const map = view.turnLimits instanceof Map ? view.turnLimits : null;
  const val = map ? map.get(key) : null;
  return Math.max(DEFAULT_VISIBLE_TURNS, Number(val) || DEFAULT_VISIBLE_TURNS);
};

export const resolveProgressiveTurnLimit = (view, addr, totalTurns, cx = null) => {
  const full = resolveTurnLimit(view, addr);
  const key = String(addr || '');
  if (!view || !key || totalTurns <= WARM_INITIAL_TURNS || view._warmedAddr === key || !Number.isFinite(full)) return full;
  if (!cx?.timer?.after) { view._warmedAddr = key; return full; }
  if (view._warmingAddr !== key) {
    view._warmingAddr = key;
    cx.timer.after(16, (ncx) => {
      if (view._warmingAddr === key) {
        view._warmedAddr = key;
        ncx.notify();
      }
    });
  }
  return Math.min(full, WARM_INITIAL_TURNS);
};

export const expandTurnLimit = (view, addr, totalTurns) => {
  if (!view) return DEFAULT_VISIBLE_TURNS;
  if (!(view.turnLimits instanceof Map)) view.turnLimits = new Map();
  const key = String(addr || '');
  const next = nextTurnLimit(view.turnLimits.get(key), totalTurns);
  view.turnLimits.set(key, next);
  return next;
};

export const isMsgExpanded = (view, key) =>
  Boolean(key && view?.expandedMsgs instanceof Set && view.expandedMsgs.has(key));

export const toggleMsgExpanded = (view, key) => {
  if (!view || !key) return false;
  if (!(view.expandedMsgs instanceof Set)) view.expandedMsgs = new Set();
  if (view.expandedMsgs.has(key)) {
    view.expandedMsgs.delete(key);
    return false;
  }
  view.expandedMsgs.add(key);
  return true;
};

const findOpenFence = (text) => {
  let openChar = '';
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trimStart();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      const ch = trimmed[0];
      if (!openChar) {
        openChar = ch;
      } else if (ch === openChar) {
        const rest = trimmed.replace(new RegExp(`^${openChar}+`), '').trim();
        if (!rest) openChar = '';
      }
    }
  }
  return openChar;
};

export const toggleBoundedMap = (map, key, val, cap = 200) => {
  if (!(map instanceof Map)) return;
  if (!map.has(key) && map.size >= cap) map.delete(map.keys().next().value);
  map.set(key, val);
};

export const resolveDoriFeedTurns = (view, turns, filterFn) => {
  const sf = view?.doriSourceFilter || 'direct', tk = view?.doriThreadKey || '';
  const m = view?._doriViewMemo;
  if (m && m.turns === turns && m.sf === sf && m.tk === tk) return m.val;
  const val = filterFn(turns, view);
  if (view) view._doriViewMemo = { turns, sf, tk, val };
  return val;
};

export const resolveLiveActivityMemo = (view, turns, rawScr, extractFn) => {
  let lastAgentText = '';
  for (let i = (turns?.length || 0) - 1; i >= 0; i -= 1) {
    if (turns[i]?.role === 'agent') { lastAgentText = turns[i].text || ''; break; }
  }
  const raw = String(rawScr || ''), key = `${raw.length}|${raw.slice(-256)}|${lastAgentText.length}`;
  const cache = view ? (view._liveActCache instanceof Map ? view._liveActCache : (view._liveActCache = new Map())) : null;
  const hit = cache?.get(key);
  if (hit && hit.raw === rawScr && hit.last === lastAgentText) return hit.val;
  const val = extractFn(rawScr, lastAgentText);
  if (cache) { if (cache.size >= 8) cache.delete(cache.keys().next().value); cache.set(key, { raw: rawScr, last: lastAgentText, val }); }
  return val;
};

export const ARTIFACT_PREVIEW_INIT = 12000;
export const ARTIFACT_PREVIEW_WARM = 36000;
export const ARTIFACT_PREVIEW_STEP = 24000;

export const sliceArtifactBody = (view, key, bodyText, initCap = ARTIFACT_PREVIEW_INIT) => {
  const src = String(bodyText || '');
  const map = view?.artBodyLimits instanceof Map ? view.artBodyLimits : null;
  const cap = Math.max(initCap, Number(key && map ? map.get(key) : 0) || initCap);
  if (src.length <= cap) return { text: src, truncated: false, shownChars: src.length, totalChars: src.length };
  const minCut = Math.floor(cap * 0.75);
  const nlIdx = src.lastIndexOf('\n', cap);
  const cutAt = nlIdx >= minCut ? nlIdx : cap;
  let preview = src.slice(0, cutAt).trimEnd();
  const openChar = findOpenFence(preview);
  if (openChar) preview = `${preview}\n${openChar.repeat(3)}`;
  return { text: preview, truncated: true, shownChars: preview.length, totalChars: src.length };
};

export const resolveProgressiveArtifactSlice = (view, key, bodyText, cx = null, initCap = ARTIFACT_PREVIEW_INIT, warmCap = ARTIFACT_PREVIEW_WARM) => {
  const src = String(bodyText || '');
  const k = String(key || '');
  if (!view || !k || src.length <= initCap) return sliceArtifactBody(view, k, src, initCap);
  if (view._warmedArtKey === k) return sliceArtifactBody(view, k, src, warmCap);
  if (!cx?.timer?.after) { view._warmedArtKey = k; return sliceArtifactBody(view, k, src, warmCap); }
  if (view._warmingArtKey !== k) {
    view._warmingArtKey = k;
    cx.timer.after(32, (ncx) => {
      if (view._warmingArtKey === k) {
        view._warmedArtKey = k;
        ncx.notify();
      }
    });
  }
  return sliceArtifactBody(view, k, src, initCap);
};

export const expandArtifactBody = (view, key, totalChars, step = ARTIFACT_PREVIEW_STEP, initCap = ARTIFACT_PREVIEW_WARM) => {
  if (!view || !key) return initCap;
  if (!(view.artBodyLimits instanceof Map)) view.artBodyLimits = new Map();
  const cur = Math.max(initCap, Number(view.artBodyLimits.get(key)) || initCap);
  const next = Math.min(Math.max(totalChars || cur, cur), cur + step);
  view.artBodyLimits.set(key, next);
  return next;
};

export const prepareMessageDisplay = (text, expanded = false) => {
  const src = String(text || '');
  if (expanded || src.length <= MEGA_MSG_CHARS) {
    return { text: src, truncated: false, totalChars: src.length, shownChars: src.length };
  }
  const minCut = Math.floor(PREVIEW_MSG_CHARS * 0.6);
  const nlIdx = src.lastIndexOf('\n', PREVIEW_MSG_CHARS);
  const cutAt = nlIdx >= minCut ? nlIdx : PREVIEW_MSG_CHARS;
  let preview = src.slice(0, cutAt).trimEnd();
  const openChar = findOpenFence(preview);
  if (openChar) preview = `${preview}\n${openChar.repeat(3)}`;
  return {
    text: preview,
    truncated: true,
    totalChars: src.length,
    shownChars: preview.length,
  };
};
