import { parseScreenTranscript } from './transcript.js';

export const attachSummonRef = (bridgedText, refId) => {
  const src = String(bridgedText || '').trim();
  const ref = String(refId || '').trim();
  if (!src || !ref || src.includes(`ref:${ref}`)) return src;
  const nl = src.indexOf('\n');
  const first = nl >= 0 ? src.slice(0, nl) : src;
  const rest = nl >= 0 ? src.slice(nl) : '';
  if (first.startsWith('[') && first.endsWith(']')) {
    return `${first.slice(0, -1)} | ref:${ref}]${rest}`;
  }
  return `[ref:${ref}]\n${src}`;
};

export const extractAnchoredReply = ({
  turns = [], rawScreen = '', refId = '', baseCount = 0, baseText = '', fromConvId = '', probeConvId = '',
} = {}) => {
  const fc = String(fromConvId || '').trim();
  const pc = String(probeConvId || '').trim();
  const collision = Boolean(fc && pc && fc === pc);
  const safeTurns = collision ? [] : (Array.isArray(turns) ? turns : []);
  const refTag = refId ? `ref:${refId}` : '';

  if (safeTurns.length > 0) {
    if (refTag) {
      let anchorIdx = -1;
      for (let i = safeTurns.length - 1; i >= 0; i -= 1) {
        if (safeTurns[i]?.role === 'user' && String(safeTurns[i]?.text || '').includes(refTag)) {
          anchorIdx = i;
          break;
        }
      }
      if (anchorIdx >= 0) {
        for (let i = safeTurns.length - 1; i > anchorIdx; i -= 1) {
          const tn = safeTurns[i];
          if (!tn || tn.role === 'user') continue;
          const txt = String(tn.text || '').trim();
          if (txt) return { count: safeTurns.length, text: txt, isNew: true, anchored: true, collision: false };
        }
        return { count: safeTurns.length, text: '', isNew: false, anchored: true, collision: false };
      }
      if (safeTurns.some((t) => t?.role === 'user')) {
        return { count: safeTurns.length, text: '', isNew: false, anchored: false, collision: false };
      }
    }
    for (let i = safeTurns.length - 1; i >= 0; i -= 1) {
      const tn = safeTurns[i];
      if (!tn || tn.role === 'user') continue;
      const txt = String(tn.text || '').trim();
      if (txt) {
        const isNew = Boolean(safeTurns.length > baseCount || (baseText && txt !== baseText) || (!baseText && safeTurns.length > 0));
        return { count: safeTurns.length, text: txt, isNew, anchored: false, collision: false };
      }
    }
    return { count: safeTurns.length, text: '', isNew: false, anchored: false, collision: false };
  }

  let screenSlice = String(rawScreen || '');
  if (refTag) {
    const idx = screenSlice.lastIndexOf(refTag);
    if (idx >= 0) screenSlice = screenSlice.slice(idx + refTag.length);
    else if (collision) return { count: 0, text: '', isNew: false, anchored: false, collision: true };
  }
  const scrTurns = parseScreenTranscript(screenSlice);
  for (let i = scrTurns.length - 1; i >= 0; i -= 1) {
    const tn = scrTurns[i];
    if (!tn || tn.role === 'user') continue;
    const txt = String(tn.text || '').trim();
    if (txt) {
      const isNew = Boolean(refTag ? true : (scrTurns.length > baseCount || (baseText && txt !== baseText) || (!baseText && scrTurns.length > 0)));
      return { count: scrTurns.length, text: txt, isNew, anchored: Boolean(refTag && String(rawScreen || '').includes(refTag)), collision };
    }
  }
  return { count: scrTurns.length, text: '', isNew: false, anchored: false, collision };
};

const parseAtMs = (raw) => {
  const s = String(raw || '').trim();
  if (!s) return 0;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : 0;
};

export const mergeSummonTurnsChronologically = (feedTurns = [], summonTurns = []) => {
  const base = Array.isArray(feedTurns) ? feedTurns : [];
  const sums = Array.isArray(summonTurns) ? summonTurns : [];
  if (!sums.length) return base;
  if (!base.length) return sums.map((st) => ({ ...st, _isSummonTurn: true }));
  const items = [];
  let seq = 0;
  let lastTs = 0;
  for (const tn of base) {
    const ms = parseAtMs(tn?.at);
    const sortTs = ms > 0 ? ms : (lastTs > 0 ? lastTs + 1 : 1);
    lastTs = Math.max(lastTs, sortTs);
    items.push({ turn: tn, sortTs, seq: seq++ });
  }
  const maxBaseTs = lastTs || Date.now();
  for (const st of sums) {
    const ms = parseAtMs(st?.at);
    const sortTs = ms > 0 ? ms : (maxBaseTs + 1 + seq);
    items.push({ turn: { ...st, _isSummonTurn: true }, sortTs, seq: seq++ });
  }
  items.sort((a, b) => (a.sortTs - b.sortTs) || (a.seq - b.seq));
  return items.map((x) => x.turn);
};
