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
  const canContentCache = workLen === 0 && partsLen === 0 && !previewFn?.isStateful;
  const cKey = canContentCache
    ? `${turn.role || ''}|${turn.at || ''}|${rawText.length}|${rawText.slice(0, 48)}|${rawText.slice(-48)}|${variant}`
    : '';
  if (cKey) {
    const cHit = turnContentCache.get(cKey);
    if (cHit && cHit._rawText === rawText) {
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
    _len: rawText.length, _workLen: workLen, _partsLen: partsLen, _tail: tailChar, _rawText: rawText,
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
  const inFlight = new Set();
  const pending = new Map();

  const tryBegin = (key, payload) => {
    if (inFlight.has(key)) {
      const prev = pending.get(key);
      pending.set(key, {
        ...payload,
        forceScroll: Boolean(prev?.forceScroll || payload?.forceScroll),
      });
      return false;
    }
    inFlight.add(key);
    return true;
  };

  const finish = (key) => {
    inFlight.delete(key);
    const next = pending.get(key) || null;
    if (next) pending.delete(key);
    return next;
  };

  return { tryBegin, finish, isBusy: (key) => inFlight.has(key) };
};
