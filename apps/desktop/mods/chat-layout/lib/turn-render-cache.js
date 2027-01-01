import { parseDoriReplyPrefix } from './dori-state.js';
import { MEGA_MSG_CHARS, prepareMessageDisplay } from './feed-window.js';
import { shortTimeHHMM } from './format.js';
import { extractArtifactLinks } from './media.js';
import { memoExtractArtifactLinks } from './perf-memo.js';
import { groupTurnParts, summarizeWorkBlock } from './transcript.js';

const turnModelCache = new WeakMap();
const turnContentCache = new Map();
const TURN_CONTENT_CACHE_MAX = 96;
const EMPTY_MODEL = Object.freeze({
  work: [], text: '', workSummary: '', turnTime: '', rp: null, showText: '',
  disp: { text: '', truncated: false, totalChars: 0, shownChars: 0 }, showFold: false, artLinks: [], previews: [],
});

const turnWorkSig = (work) => {
  const n = Array.isArray(work) ? work.length : 0;
  if (!n) return '0';
  const f = work[0], l = work[n - 1];
  return `${n}:${f?.kind || ''}:${String(f?.title || f?.text || '').length}:${l?.kind || ''}:${String(l?.title || l?.text || '').length}:${String(l?.detail || '').length}`;
};

const turnPartsSig = (parts) => {
  const n = Array.isArray(parts) ? parts.length : 0;
  if (!n) return '0';
  const f = parts[0], l = parts[n - 1];
  return `${n}:${f?.type || ''}:${String(f?.text || f?.title || '').length}:${l?.type || ''}:${String(l?.text || l?.title || '').length}`;
};

export const prepareTurnRenderModel = (turn, { isDori = false, expanded = false, targetMachine = null, previewCwd = '', previewFn = null } = {}) => {
  if (!turn || typeof turn !== 'object') return EMPTY_MODEL;
  const rawText = String(turn.text || '');
  const workLen = Array.isArray(turn.work) ? turn.work.length : 0;
  const partsLen = Array.isArray(turn.parts) ? turn.parts.length : 0;
  const tailChar = rawText.length > 0 ? rawText.charCodeAt(rawText.length - 1) : -1;
  const variant = `${isDori ? 1 : 0}${expanded ? 1 : 0}${targetMachine || ''}|${previewFn ? previewCwd : ''}`;
  let byVariant = turnModelCache.get(turn);
  if (byVariant) {
    const hit = byVariant.get(variant);
    if (hit && hit._len === rawText.length && hit._workLen === workLen && hit._partsLen === partsLen && hit._tail === tailChar) {
      return hit;
    }
  } else {
    byVariant = new Map();
    turnModelCache.set(turn, byVariant);
  }
  const canContentCache = !previewFn?.isStateful;
  const wSig = canContentCache ? turnWorkSig(turn.work) : '';
  const pSig = canContentCache ? turnPartsSig(turn.parts) : '';
  const cKey = canContentCache
    ? `${turn.role || ''}|${turn.at || ''}|${rawText.length}|${rawText.slice(0, 48)}|${rawText.slice(-48)}|${wSig}|${pSig}|${variant}`
    : '';
  if (cKey) {
    const cHit = turnContentCache.get(cKey);
    if (cHit && cHit._rawText === rawText && cHit._workLen === workLen && cHit._partsLen === partsLen && cHit._wSig === wSig && cHit._pSig === pSig) {
      byVariant.set(variant, cHit);
      return cHit;
    }
  }
  const { work, text } = groupTurnParts(turn);
  const turnTime = shortTimeHHMM(turn.at);
  const rp = (turn.role === 'user' && isDori) ? parseDoriReplyPrefix(text) : null;
  const showText = rp ? rp.body : text;
  const disp = turn.role === 'user'
    ? { text: showText, truncated: false, totalChars: showText.length, shownChars: showText.length }
    : prepareMessageDisplay(text, expanded);
  const showFold = turn.role !== 'user' && Boolean(text && (disp.truncated || (text.length > MEGA_MSG_CHARS && expanded)));
  const workSummary = work.length > 0 ? summarizeWorkBlock(work) : '';
  const artLinks = (turn.role !== 'user' && text) ? memoExtractArtifactLinks(text, targetMachine, extractArtifactLinks) : [];
  const previews = (previewFn && text) ? previewFn(text, targetMachine, previewCwd) : [];
  const model = {
    _len: rawText.length, _workLen: workLen, _partsLen: partsLen, _tail: tailChar, _rawText: rawText, _wSig: wSig, _pSig: pSig,
    work, text, workSummary, turnTime, rp, showText, disp, showFold, artLinks, previews,
  };
  byVariant.set(variant, model);
  if (cKey) {
    if (turnContentCache.size >= TURN_CONTENT_CACHE_MAX) turnContentCache.delete(turnContentCache.keys().next().value);
    turnContentCache.set(cKey, model);
  }
  return model;
};

export const shouldForcePostTurnProbe = (prevStatus, nextStatus) =>
  prevStatus === 'working' && nextStatus !== 'working';

export const createTrailingProbeCoalescer = () => {
  const inFlight = new Map();
  const pending = new Map();

  const tryBegin = (key, payload) => {
    const seq = Number(payload?.gen?.seq || 0);
    if (inFlight.has(key)) {
      if (seq > 0 && inFlight.get(key) !== seq) {
        pending.delete(key);
        inFlight.set(key, seq);
        return true;
      }
      const prev = pending.get(key);
      pending.set(key, {
        ...payload,
        forceScroll: Boolean(prev?.forceScroll || payload?.forceScroll),
      });
      return false;
    }
    inFlight.set(key, seq);
    return true;
  };

  const finish = (key, completedSeq = null) => {
    if (completedSeq != null && inFlight.has(key) && inFlight.get(key) !== completedSeq) return null;
    inFlight.delete(key);
    const next = pending.get(key) || null;
    if (next) pending.delete(key);
    return next;
  };

  const isBusy = (key, genSeq = null) => (
    genSeq != null ? (inFlight.has(key) && inFlight.get(key) === genSeq) : inFlight.has(key)
  );

  return { tryBegin, finish, isBusy };
};
