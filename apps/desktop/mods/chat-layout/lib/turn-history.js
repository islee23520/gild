import { DEFAULT_VISIBLE_TURNS, TURN_WINDOW_STEP } from './feed-window.js';

export const NATIVE_HISTORY_STEP = 60;
export const ALL_VISIBLE_TURNS = Number.POSITIVE_INFINITY;

export const formatProbeMaxTurns = (val) => {
  if (val === 0 || val === '0') return '0';
  const n = typeof val === 'number'
    ? val
    : (typeof val === 'string' && /^\d+$/.test(val.trim()) ? Number(val.trim()) : NaN);
  return Number.isFinite(n) && n > 0 ? String(Math.floor(n)) : '';
};

const turnSid = (t) => String(t?.id ?? t?.stepIndex ?? t?.uuid ?? t?.invocationId ?? '').trim();

export const turnAnchorKey = (t) => {
  if (!t || typeof t !== 'object') return '';
  return `${turnSid(t)}\x1f${String(t.role || '').trim().toLowerCase()}\x1f${t.at == null ? '' : String(t.at).trim()}\x1f${String(t.text || '').trim()}\x1f${String(t.workSummary || '').trim()}\x1f${Array.isArray(t.work) ? t.work.length : 0}`;
};

const sameAgentIdentity = (a, b, anchored = false) => {
  if (!a || !b) return false;
  if (String(a.role || '').trim().toLowerCase() !== 'agent' || String(b.role || '').trim().toLowerCase() !== 'agent') return false;
  const sidA = turnSid(a), sidB = turnSid(b);
  if (sidA && sidB) return sidA === sidB;
  const atA = a.at == null ? '' : String(a.at).trim();
  const atB = b.at == null ? '' : String(b.at).trim();
  return !(atA && atB) || atA === atB || anchored;
};

const isStreamingGrowth = (prevTurn, nextTurn, anchored = false) => {
  if (!sameAgentIdentity(prevTurn, nextTurn, anchored)) return false;
  const prevText = String(prevTurn.text || '').trim();
  const nextText = String(nextTurn.text || '').trim();
  const prevWorkLen = Array.isArray(prevTurn.work) ? prevTurn.work.length : 0;
  const nextWorkLen = Array.isArray(nextTurn.work) ? nextTurn.work.length : 0;
  return (nextText.length > prevText.length && (!prevText || nextText.startsWith(prevText)))
    || (nextText === prevText && nextWorkLen > prevWorkLen);
};

const isStreamingRegression = (prevTurn, nextTurn, anchored = false) => isStreamingGrowth(nextTurn, prevTurn, anchored);

const isWorkCapUpdate = (a, b, anchored = false) => {
  if (!sameAgentIdentity(a, b, anchored)) return false;
  const al = Array.isArray(a.work) ? a.work.length : 0, bl = Array.isArray(b.work) ? b.work.length : 0;
  return String(a.text || '').trim() === String(b.text || '').trim() && al > 0 && al === bl;
};

export const targetFgPid = (t) => {
  const s = String(t?.fgPid || t?.foreground?.pid || '').trim();
  return s === '0' ? '' : s;
};

const hasTargetPid = (t) => Boolean(t && ('fgPid' in t || t.foreground));

export const stampTargetIdentity = (next, target, provider = '') => {
  if (!next || typeof next !== 'object') return next;
  const prov = String(provider || '').trim().toLowerCase(), pid = targetFgPid(target);
  return { ...next, ...(prov ? { provider: prov } : {}), ...((pid || hasTargetPid(target)) ? { fgPid: pid } : {}) };
};

const isNativeIdentityMismatch = (prev, next) => {
  if (!prev || typeof prev !== 'object' || !next || typeof next !== 'object') return false;
  const pProv = String(prev.provider || '').trim().toLowerCase(), nProv = String(next.provider || '').trim().toLowerCase();
  if (pProv && nProv && pProv !== nProv) return true;
  const pConv = String(prev.convId || '').trim(), nConv = String(next.convId || '').trim();
  if (pConv && nConv && pConv !== nConv) return true;
  const pPid = targetFgPid(prev), nPid = targetFgPid(next);
  if (pPid && nPid && pPid !== nPid) return true;
  return Boolean(pPid && !nPid && (next._hasTargetPid || (next.probeFailed && 'fgPid' in next)));
};

export const evictIncompatibleNative = (nativeData, addr, target, provider = '', turnLimits = null) => {
  if (!addr) return false;
  const map = nativeData instanceof Map ? nativeData : (nativeData?.nativeData instanceof Map ? nativeData.nativeData : null);
  const limits = turnLimits instanceof Map ? turnLimits : (nativeData?.nativeTurnLimits instanceof Map ? nativeData.nativeTurnLimits : null);
  const prev = map?.get?.(addr);
  if (!prev) return false;
  if (!isNativeIdentityMismatch(prev, { provider, fgPid: targetFgPid(target), _hasTargetPid: hasTargetPid(target) })) return false;
  map.delete(addr);
  limits?.delete?.(addr);
  return true;
};

export const mergeCompatibleNative = (nativeData, addr, target, provider, mergeFn, turnLimits = null) => {
  if (evictIncompatibleNative(nativeData, addr, target, provider, turnLimits)) return null;
  const map = nativeData instanceof Map ? nativeData : (nativeData?.nativeData instanceof Map ? nativeData.nativeData : null);
  const prev = map?.get?.(addr);
  if (!prev || typeof mergeFn !== 'function') return null;
  const merged = mergeFn(prev);
  if (merged) map.set(addr, merged); else map.delete(addr);
  return merged || null;
};

const makeEvictedFailedSnapshot = (next) => ({
  ...next, convId: String(next.convId || '').trim(), turns: [], totalTurns: 0, hasMoreOlder: false, probeFailed: true,
});

export const mergeTurnLists = (prevArg = [], nextArg = []) => {
  const prevTurns = Array.isArray(prevArg) ? prevArg : [], nextTurns = Array.isArray(nextArg) ? nextArg : [];
  const prevLen = prevTurns.length, nextLen = nextTurns.length;
  if (!prevLen) return nextTurns;
  if (!nextLen) return prevTurns;
  const prevKeys = prevTurns.map(turnAnchorKey), nextKeys = nextTurns.map(turnAnchorKey);

  let best = null;
  for (let offset = -(nextLen - 1); offset <= prevLen - 1; offset += 1) {
    const startJ = Math.max(0, -offset), endJ = Math.min(nextLen, prevLen - offset), overlapLen = endJ - startJ;
    let exactCount = 0, streamCount = 0, relaxedStreamCount = 0, valid = true;
    for (let j = startJ; j < endJ; j += 1) {
      const p = prevTurns[offset + j], n = nextTurns[j];
      if (prevKeys[offset + j] === nextKeys[j]) exactCount += 1;
      else if (isStreamingGrowth(p, n, false) || isStreamingRegression(p, n, false) || isWorkCapUpdate(p, n, false)) streamCount += 1;
      else if (isStreamingGrowth(p, n, true) || isStreamingRegression(p, n, true) || isWorkCapUpdate(p, n, true)) { streamCount += 1; relaxedStreamCount += 1; }
      else { valid = false; break; }
    }
    if (relaxedStreamCount > 0 && exactCount === 0) valid = false;
    if (!valid) continue;
    const isBetter = !best || exactCount > best.exactCount
      || (exactCount === best.exactCount && (overlapLen > best.overlapLen
        || (overlapLen === best.overlapLen && (streamCount < best.streamCount
          || (streamCount === best.streamCount && (relaxedStreamCount < best.relaxedStreamCount
            || (relaxedStreamCount === best.relaxedStreamCount && offset > best.offset)))))));
    if (isBetter) best = { offset, startJ, endJ, exactCount, overlapLen, streamCount, relaxedStreamCount };
  }
  if (!best) return nextTurns;
  const { offset, startJ, endJ, exactCount } = best;
  const prefix = offset > 0 ? prevTurns.slice(0, offset) : (offset < 0 ? nextTurns.slice(0, -offset) : []);
  const overlap = [];
  for (let j = startJ; j < endJ; j += 1) {
    const p = prevTurns[offset + j], n = nextTurns[j];
    overlap.push(isStreamingRegression(p, n, exactCount > 0) ? p : n);
  }
  const suffix = (offset + nextLen < prevLen)
    ? prevTurns.slice(offset + nextLen)
    : ((offset + nextLen > prevLen) ? nextTurns.slice(prevLen - offset) : []);
  return [...prefix, ...overlap, ...suffix];
};

export const mergeNativeTurnsMonotonic = (prev, next) => {
  if (!next || typeof next !== 'object' || !prev || typeof prev !== 'object') return next;
  if (isNativeIdentityMismatch(prev, next)) return next.probeFailed === true ? makeEvictedFailedSnapshot(next) : next;
  if (next.probeFailed === true) return prev;
  const prevConvId = String(prev.convId || '').trim(), nextConvId = String(next.convId || '').trim();
  const prevProv = String(prev.provider || '').trim().toLowerCase(), nextProv = String(next.provider || '').trim().toLowerCase();
  const prevPid = targetFgPid(prev), nextPid = targetFgPid(next);
  const pidCarry = prevPid && !nextPid ? { fgPid: prevPid } : {};
  const prevTurns = Array.isArray(prev.turns) ? prev.turns : [], nextTurns = Array.isArray(next.turns) ? next.turns : [];
  if (prevConvId && !nextConvId && nextTurns.length > 0) return { ...next, ...pidCarry };
  if (!prevTurns.length) return { ...next, ...pidCarry };
  if (!nextTurns.length) {
    const idMatch = nextConvId ? (nextConvId === prevConvId) : (nextProv === prevProv);
    if (!idMatch) return next;
    return {
      ...next, ...pidCarry,
      ...(prevConvId && !nextConvId ? { convId: prevConvId } : {}),
      turns: prevTurns,
      ...(prev.hasMoreOlder !== undefined ? { hasMoreOlder: Boolean(prev.hasMoreOlder) } : {}),
      ...(prev.totalTurns != null ? { totalTurns: Math.max(Number(next.totalTurns) || 0, Number(prev.totalTurns) || 0, prevTurns.length) } : {}),
    };
  }
  const merged = mergeTurnLists(prevTurns, nextTurns);
  const totalTurns = Math.max(Number(next.totalTurns) || 0, Number(prev.totalTurns) || 0, merged.length);
  const hasMoreOlder = next.hasMoreOlder === true
    ? true
    : (next.hasMoreOlder === false
      ? (merged.length >= prevTurns.length ? false : Boolean(prev.hasMoreOlder))
      : (prev.hasMoreOlder !== undefined ? Boolean(prev.hasMoreOlder) : totalTurns > merged.length));
  return { ...next, ...pidCarry, turns: merged, hasMoreOlder, ...(next.totalTurns != null || prev.totalTurns != null ? { totalTurns } : {}) };
};

export const reconcileNativeUpdate = (prev, next) => {
  if (isNativeIdentityMismatch(prev, next)) return next.probeFailed === true ? makeEvictedFailedSnapshot(next) : next;
  if (!next || typeof next !== 'object' || next.probeFailed === true) {
    if (prev && Array.isArray(prev.turns) && prev.turns.length) {
      const base = {
        ...prev, probeFailed: true, agentState: '', turnSettled: undefined, dbStatus: '',
        _statusSeq: undefined, _rawStatus: '', pendingPrompt: next?.pendingPrompt || null,
      };
      if (next && typeof next === 'object') {
        if (next.screen && typeof next.screen === 'object') base.screen = next.screen;
        if (Array.isArray(next.liveSubagents)) base.liveSubagents = next.liveSubagents;
        if (Array.isArray(next.hcLanes) && next.hcLanes.length) base.hcLanes = next.hcLanes;
        if (next.screen?.ctxPct != null) base.ctxPct = next.screen.ctxPct;
      }
      return base;
    }
    return next || prev || null;
  }
  return mergeNativeTurnsMonotonic(prev, next);
};

export const applyNativeUpdate = (nativeData, addr, next, nativeTurnLimits = null) => {
  if (!addr) return null;
  const map = nativeData instanceof Map ? nativeData : (nativeData?.nativeData instanceof Map ? nativeData.nativeData : null);
  const limits = nativeTurnLimits instanceof Map ? nativeTurnLimits : (nativeData?.nativeTurnLimits instanceof Map ? nativeData.nativeTurnLimits : null);
  const prev = map?.get(addr) || null;
  const mismatch = isNativeIdentityMismatch(prev, next);
  const merged = reconcileNativeUpdate(prev, next);
  if (!merged) return null;
  const prevId = String(prev?.convId || '').trim();
  const nextId = String(merged.convId || '').trim();
  if (mismatch || (prevId && nextId && prevId !== nextId)) limits?.delete(addr);
  map?.set(addr, merged);
  return merged;
};

const ensureViewMap = (view, prop) => {
  if (!view) return null;
  if (!(view[prop] instanceof Map)) view[prop] = new Map();
  return view[prop];
};

export const resolveNextHistoryRequest = (
  view,
  addr,
  { visibleCount = 0, loadedCount = 0, hasMoreOlder = false, loadAll = false } = {},
) => {
  const key = String(addr || '');
  const visible = Math.max(0, Number(visibleCount) || 0);
  const loaded = Math.max(0, Number(loadedCount) || 0);
  const hidden = Math.max(0, loaded - visible);
  const more = Boolean(hasMoreOlder);
  const existingNative = (view?.nativeTurnLimits instanceof Map && key) ? view.nativeTurnLimits.get(key) : undefined;
  if (loadAll) {
    if (key) {
      ensureViewMap(view, 'turnLimits')?.set(key, ALL_VISIBLE_TURNS);
      ensureViewMap(view, 'nativeTurnLimits')?.set(key, 0);
    }
    return { action: more ? 'probe' : 'local', needProbe: more, nextVisibleLimit: ALL_VISIBLE_TURNS, nextNativeLimit: 0 };
  }
  if (hidden > 0) {
    const turnMap = key ? ensureViewMap(view, 'turnLimits') : null;
    const cur = Math.max(DEFAULT_VISIBLE_TURNS, visible, Number(turnMap?.get(key)) || 0);
    const nextVisibleLimit = Math.min(loaded, cur + TURN_WINDOW_STEP);
    turnMap?.set(key, nextVisibleLimit);
    return { action: 'local', needProbe: false, nextVisibleLimit, nextNativeLimit: existingNative ?? null };
  }
  if (more) {
    const nextNativeLimit = existingNative === 0
      ? 0
      : Math.max(Number(existingNative) || 0, loaded) + NATIVE_HISTORY_STEP;
    const nextVisibleLimit = Math.max(DEFAULT_VISIBLE_TURNS, loaded) + TURN_WINDOW_STEP;
    if (key) {
      ensureViewMap(view, 'turnLimits')?.set(key, nextVisibleLimit);
      ensureViewMap(view, 'nativeTurnLimits')?.set(key, nextNativeLimit);
    }
    return { action: 'probe', needProbe: true, nextVisibleLimit, nextNativeLimit };
  }
  return { action: 'noop', needProbe: false, nextVisibleLimit: visible, nextNativeLimit: existingNative ?? null };
};

export const formatHistoryMoreLabel = ({ hiddenCount = 0, hasMoreOlder = false, totalTurns = 0, loadedCount = 0 } = {}) => {
  const hidden = Math.max(0, Number(hiddenCount) || 0);
  if (hidden > 0) {
    const step = Math.min(TURN_WINDOW_STEP, hidden);
    return `이전 대화 ${step}개 더 보기 (${hidden}${hasMoreOlder ? '+' : ''}개 숨김)`;
  }
  const rem = Math.max(0, Number(totalTurns || 0) - Math.max(0, Number(loadedCount || 0)));
  return rem > 0 ? `이전 대화 더 보기 (${rem}개 더 있음)` : '이전 대화 더 보기';
};
