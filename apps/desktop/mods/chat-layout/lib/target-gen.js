import { evictIncompatibleNative, targetFgPid } from './turn-history.js';

const genByStore = new WeakMap();
const flightByStore = new WeakMap();
const readOwnerByStore = new WeakMap();
const seenLiveByStore = new WeakMap();
let nextReadOwnerId = 1;

const mapFor = (wm, store) => {
  if (!store || typeof store !== 'object') return null;
  let m = wm.get(store);
  if (!m) { m = new Map(); wm.set(store, m); }
  return m;
};

const setFor = (wm, store) => {
  if (!store || typeof store !== 'object') return null;
  let s = wm.get(store);
  if (!s) { s = new Set(); wm.set(store, s); }
  return s;
};

export const targetGenerationSig = (target, provider = '') =>
  `${String(provider || target?.provider || '').trim().toLowerCase()}|${targetFgPid(target)}`;

export const captureAddressGeneration = (nativeData, addr) => {
  const gm = mapFor(genByStore, nativeData);
  if (!gm || !addr) return { sig: '', seq: 1 };
  const cur = gm.get(addr);
  if (cur) return { sig: cur.sig, seq: cur.seq };
  const init = { sig: '', seq: 1 };
  gm.set(addr, init);
  return init;
};

export const syncTargetGeneration = (nativeData, addr, target, provider = '', turnLimits = null, transcripts = null) => {
  const sig = targetGenerationSig(target, provider);
  const gm = mapFor(genByStore, nativeData);
  if (!gm || !addr) return { sig, seq: 1, changed: false };
  const prev = gm.get(addr);
  if (!prev) {
    const rec = { sig, seq: 1, changed: false };
    gm.set(addr, rec);
    const evicted = evictIncompatibleNative(nativeData, addr, target, provider, turnLimits);
    if (evicted) transcripts?.delete?.(addr);
    return evicted ? { ...rec, changed: true } : rec;
  }
  if (prev.sig !== sig) {
    const rec = { sig, seq: prev.seq + 1, changed: true };
    gm.set(addr, rec);
    nativeData.delete?.(addr);
    turnLimits?.delete?.(addr);
    transcripts?.delete?.(addr);
    return rec;
  }
  const evicted = evictIncompatibleNative(nativeData, addr, target, provider, turnLimits);
  if (evicted) transcripts?.delete?.(addr);
  return evicted ? { ...prev, changed: true } : { ...prev, changed: false };
};

export const isTargetGenerationCurrent = (nativeData, addr, token) => {
  if (!addr || !token) return true;
  const cur = mapFor(genByStore, nativeData)?.get(addr);
  return Boolean(cur && cur.seq === token.seq && cur.sig === token.sig);
};

export const tryClaimProbeGeneration = (nativeData, probingSet, addr, token) => {
  const fm = mapFor(flightByStore, nativeData);
  if (fm && fm.get(addr) === token.seq) return false;
  if (!fm && probingSet?.has?.(addr)) return false;
  fm?.set(addr, token.seq);
  probingSet?.add?.(addr);
  return true;
};

export const releaseProbeGeneration = (nativeData, probingSet, addr, token) => {
  const fm = mapFor(flightByStore, nativeData);
  if (fm && fm.get(addr) === token.seq) {
    fm.delete(addr);
    probingSet?.delete?.(addr);
  } else if (!fm) {
    probingSet?.delete?.(addr);
  }
};

export const isReadBusyForGeneration = (_nativeData, readingSet, addr, token) => {
  if (!readingSet?.has?.(addr)) return false;
  const rec = mapFor(readOwnerByStore, readingSet)?.get(addr);
  return !rec || rec.genSeq === token?.seq;
};

export const claimReadOwner = (_nativeData, readingSet, addr, token = null) => {
  const id = nextReadOwnerId++;
  mapFor(readOwnerByStore, readingSet)?.set(addr, { id, genSeq: token?.seq ?? 0 });
  readingSet?.add?.(addr);
  return id;
};

export const releaseReadOwner = (_nativeData, readingSet, addr, ownerId) => {
  const rm = mapFor(readOwnerByStore, readingSet);
  if (!rm || rm.get(addr)?.id === ownerId) {
    rm?.delete(addr);
    readingSet?.delete?.(addr);
    return true;
  }
  return false;
};

const matchProv = (s) => (/\b(?:agy|antigravity)\b|antigravity/.test(s) ? 'agy' : /\bcodex\b/.test(s) ? 'codex' : /\b(?:omo|omp|senpi)\b|omo-ai/.test(s) ? 'omo' : /\bclaude\b|claude-code/.test(s) ? 'claude' : '');

const normalizeRawTerminal = (obj) => {
  if (!obj || typeof obj !== 'object') return obj;
  const repApp = typeof obj.report === 'object' ? obj.report?.app : null;
  const repTitle = typeof obj.report === 'object' ? obj.report?.title : null;
  const stApp = typeof obj.status === 'object' ? obj.status?.app : null;
  const stTitle = typeof obj.status === 'object' ? obj.status?.title : null;
  if (!obj.agent && !obj.template && !repApp && !repTitle && !stApp && !stTitle) return obj;
  return {
    ...obj,
    app: obj.app || repApp || stApp || null,
    tmAgent: obj.tmAgent || obj.agent || null,
    tmTemplate: obj.tmTemplate || obj.template || null,
    statusApp: obj.statusApp || repApp || stApp || null,
    statusTitle: obj.statusTitle || repTitle || stTitle || null,
  };
};

export const resolveStructuredProvider = (obj) => {
  const norm = normalizeRawTerminal(obj);
  for (const raw of [norm?.program?.key, norm?.app, norm?.statusApp, norm?.tmAgent, norm?.tmTemplate]) {
    const v = String(raw || '').trim().toLowerCase();
    if (!v) continue;
    if (v === 'agy' || v === 'antigravity' || v.startsWith('agy') || v.startsWith('antigravity')) return 'agy';
    if (v === 'codex' || v.startsWith('codex')) return 'codex';
    if (v === 'omo' || v === 'omp' || v === 'senpi' || v === 'pi' || v.startsWith('omo') || v.startsWith('omp') || v.startsWith('senpi')) return 'omo';
    if (v === 'claude' || v === 'claude-code' || v.startsWith('claude')) return 'claude';
  }
  return '';
};

const resolveProviderHint = (obj, detectFn = null) => {
  const norm = normalizeRawTerminal(obj);
  const direct = String(norm?.provider || '').trim().toLowerCase();
  if (direct && direct !== 'generic') return direct;
  const structured = resolveStructuredProvider(norm);
  if (structured) return structured;
  if (typeof detectFn === 'function') {
    const det = String(detectFn(norm) || '').trim().toLowerCase();
    if (det && det !== 'generic') return det;
  }
  return matchProv([norm?.program?.name, norm?.name, norm?.title, norm?.statusTitle, norm?.where].filter(Boolean).join(' ').toLowerCase());
};

export const isLiveIdentityCurrent = (liveTm, expectedTarget, expectedProvider = '', detectFn = null) => {
  if (!liveTm || (liveTm.state && liveTm.state !== 'live')) return false;
  if (targetFgPid(liveTm) !== targetFgPid(expectedTarget)) return false;
  const expProv = String(expectedProvider || resolveProviderHint(expectedTarget, detectFn)).trim().toLowerCase();
  if (expProv && expProv !== 'generic') {
    const explicitDirect = String(liveTm?.provider || '').trim().toLowerCase();
    if (explicitDirect === 'generic') return false;
    const liveProv = resolveProviderHint(liveTm, detectFn);
    if (liveProv && liveProv !== expProv) return false;
  }
  return true;
};

export const createLiveIdentityGuard = (nativeData, addr, terminalsFn, expectedTarget, expectedProvider = '', detectFn = null) => {
  const findTm = () => {
    if (!addr || typeof terminalsFn !== 'function') return null;
    const list = terminalsFn();
    return Array.isArray(list) ? (list.find((tm) => tm?.address === addr) || null) : null;
  };
  const seen = setFor(seenLiveByStore, nativeData);
  const startHit = findTm();
  if (startHit && addr) seen?.add(addr);
  const requirePresent = Boolean(startHit || (addr && seen?.has(addr)));
  const startOk = startHit ? isLiveIdentityCurrent(startHit, expectedTarget, expectedProvider, detectFn) : !requirePresent;
  const isCurrent = (gen = null) => {
    if (gen && !isTargetGenerationCurrent(nativeData, addr, gen)) return false;
    const hit = findTm();
    if (!hit) return !requirePresent;
    return isLiveIdentityCurrent(hit, expectedTarget, expectedProvider, detectFn);
  };
  const hasLive = () => {
    const hit = findTm();
    return hit ? (!hit.state || hit.state === 'live') : !requirePresent;
  };
  return { startOk, isCurrent, hasLive };
};

export const createDelayedRefreshGuard = (view, targetOrAddr, { resolveLiveTarget = null, detectProvider = null } = {}) => {
  const addr = typeof targetOrAddr === 'string' ? targetOrAddr : String(targetOrAddr?.address || '');
  const nd = view?.nativeData instanceof Map ? view.nativeData : null;
  const capGen = (nd && addr) ? captureAddressGeneration(nd, addr) : null;
  const capTarget = targetOrAddr && typeof targetOrAddr === 'object' ? targetOrAddr : null;
  const capProv = String(resolveProviderHint(capTarget, detectProvider) || (capGen?.sig ? capGen.sig.split('|')[0] : '') || '').trim().toLowerCase();
  const capSig = capTarget ? targetGenerationSig(capTarget, capProv) : (capGen?.sig || '');
  const expected = capTarget || (capSig ? { fgPid: capSig.split('|')[1] || '', provider: capProv } : null);
  const hadLiveAtCap = typeof resolveLiveTarget === 'function' && Boolean(addr && resolveLiveTarget(addr));
  const stillCurrent = () => !capGen || isTargetGenerationCurrent(nd, addr, capGen);
  const resolveValidTarget = () => {
    const live = view?.ownTarget?.();
    if (live?.address === addr) {
      if (expected && !isLiveIdentityCurrent(live, expected, capProv, detectProvider)) return { ok: false, target: null };
      if (typeof resolveLiveTarget === 'function') {
        const reg = resolveLiveTarget(addr);
        if (!reg) { if (hadLiveAtCap) return { ok: false, target: null }; }
        else if (!isLiveIdentityCurrent(reg, expected || live, capProv, detectProvider)) return { ok: false, target: null };
      }
      return { ok: true, target: live };
    }
    if (typeof resolveLiveTarget === 'function') {
      const tm = resolveLiveTarget(addr);
      if (!tm) return { ok: false, target: null };
      if (expected && !isLiveIdentityCurrent(tm, expected, capProv, detectProvider)) return { ok: false, target: null };
      if (!capTarget) return { ok: true, target: tm };
      const merged = { ...capTarget, ...tm };
      if (!('fgPid' in tm)) delete merged.fgPid;
      if (!tm.provider && capProv) merged.provider = capProv;
      return { ok: true, target: merged };
    }
    if (typeof view?.ownTarget === 'function') return { ok: false, target: null };
    return { ok: true, target: capTarget };
  };
  return (rcx, { transcript = true, native = true, room = false, transcriptScroll = true, nativeScroll = true, onCurrent = null } = {}) => {
    if (!addr || !stillCurrent()) return false;
    const pre = resolveValidTarget();
    const focusedOnAddr = view?.ownTarget?.()?.address === addr;
    if (transcript && (pre.ok || focusedOnAddr)) view?.refreshTranscript?.(rcx, addr, transcriptScroll);
    if (!stillCurrent()) return false;
    const post = resolveValidTarget();
    if (!post.ok) return false;
    if (native && post.target) view?.refreshNative?.(rcx, post.target, nativeScroll, true);
    if (room) view?.refreshRoom?.(rcx, true);
    onCurrent?.(rcx);
    return true;
  };
};
