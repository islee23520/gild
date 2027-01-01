import { createDemoCanvasDoc, demoOverlay } from './canvas-demo.js';
import { portsCompatible } from './canvas-layout.js';
export { createDemoCanvasDoc };

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const unesc = (s) => s.replace(/~1/g, '/').replace(/~0/g, '~');
const esc = (s) => String(s).replace(/~/g, '~0').replace(/\//g, '~1');
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const validIdx = (k, max) => /^(?:0|[1-9]\d*)$/.test(String(k)) && Number(k) <= max;
const parsePtr = (ptr) => (ptr === '' ? [] : (typeof ptr === 'string' && ptr.startsWith('/') && !ptr.slice(1).split('/').map(unesc).some((p) => FORBIDDEN.has(p)) ? ptr.slice(1).split('/').map(unesc) : null));
const resolveParent = (root, parts) => {
  let cur = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (cur == null || typeof cur !== 'object') return null;
    const k = parts[i];
    cur = Array.isArray(cur) ? (validIdx(k, cur.length - 1) ? cur[Number(k)] : null) : (Object.prototype.hasOwnProperty.call(cur, k) ? cur[k] : null);
  }
  return cur;
};
const getAt = (root, parts) => {
  if (!parts.length) return { found: true, value: root };
  const p = resolveParent(root, parts), k = parts[parts.length - 1];
  if (p == null || typeof p !== 'object') return { found: false };
  return Array.isArray(p) ? (validIdx(k, p.length - 1) ? { found: true, value: p[Number(k)] } : { found: false }) : (Object.prototype.hasOwnProperty.call(p, k) ? { found: true, value: p[k] } : { found: false });
};
const addAt = (root, parts, val) => {
  const p = resolveParent(root, parts), k = parts[parts.length - 1], path = '/' + parts.map(esc).join('/');
  if (p == null || typeof p !== 'object') return { ok: false };
  if (Array.isArray(p)) { const idx = k === '-' ? p.length : (validIdx(k, p.length) ? Number(k) : -1); if (idx < 0) return { ok: false }; p.splice(idx, 0, clone(val)); return { ok: true, inv: { op: 'remove', path: '/' + parts.slice(0, -1).concat(String(idx)).map(esc).join('/') } }; }
  const existed = Object.prototype.hasOwnProperty.call(p, k), prev = existed ? clone(p[k]) : undefined;
  p[k] = clone(val); return { ok: true, inv: existed ? { op: 'replace', path, value: prev } : { op: 'remove', path } };
};
const removeAt = (root, parts) => {
  const p = resolveParent(root, parts), k = parts[parts.length - 1], path = '/' + parts.map(esc).join('/');
  if (p == null || typeof p !== 'object') return { ok: false };
  if (Array.isArray(p)) { if (!validIdx(k, p.length - 1)) return { ok: false }; const [rm] = p.splice(Number(k), 1); return { ok: true, value: rm, inv: { op: 'add', path, value: clone(rm) } }; }
  if (!Object.prototype.hasOwnProperty.call(p, k)) return { ok: false };
  const rm = clone(p[k]); delete p[k]; return { ok: true, value: rm, inv: { op: 'add', path, value: rm } };
};
export function applyPatchLocal(doc, ops) {
  if (!Array.isArray(ops)) return { ok: false, code: 'PATCH_PATH_INVALID', error: 'ops must be array', opIndex: -1 };
  const next = clone(doc), inverse = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i], parts = parsePtr(op?.path), fail = (code, error) => ({ ok: false, code, error, opIndex: i });
    if (!parts || (!parts.length && op?.op !== 'test')) return fail('PATCH_PATH_INVALID', `Invalid path at ${i}`);
    if (op.op === 'test') { const cur = getAt(next, parts); if (!cur.found || !eq(cur.value, op.value)) return fail('PATCH_TEST_FAILED', `test failed at ${op.path}`); }
    else if (op.op === 'add' || op.op === 'replace') {
      const cur = op.op === 'replace' ? getAt(next, parts) : null;
      if (op.op === 'replace' && !cur.found) return fail('PATCH_PATH_INVALID', `replace missing ${op.path}`);
      const r = addAt(next, parts, op.value);
      if (!r.ok) return fail('PATCH_PATH_INVALID', `${op.op} failed at ${op.path}`);
      inverse.unshift(op.op === 'replace' ? { op: 'replace', path: op.path, value: clone(cur.value) } : r.inv);
    } else if (op.op === 'remove') { const r = removeAt(next, parts); if (!r.ok) return fail('PATCH_PATH_INVALID', `remove failed at ${op.path}`); inverse.unshift(r.inv); }
    else if (op.op === 'move' || op.op === 'copy') {
      const fp = parsePtr(op.from); if (!fp || !fp.length) return fail('PATCH_PATH_INVALID', `invalid from at ${i}`);
      const res = op.op === 'move' ? removeAt(next, fp) : getAt(next, fp);
      if (op.op === 'move' ? !res.ok : !res.found) return fail('PATCH_PATH_INVALID', `${op.op} missing ${op.from}`);
      if (op.op === 'move') inverse.unshift(res.inv);
      const ad = addAt(next, parts, res.value); if (!ad.ok) return fail('PATCH_PATH_INVALID', `${op.op} target failed ${op.path}`);
      inverse.unshift(ad.inv);
    } else return fail('PATCH_PATH_INVALID', `unknown op ${op?.op}`);
  }
  return { ok: true, doc: next, inversePatch: inverse };
}

const normApiBase = (raw) => String(raw || '').replace(/\/+$/, '').replace(/\/canvas$/, '');

export function createCanvasStore(initialDoc, config = {}, envWin = (typeof window !== 'undefined' ? window : null)) {
  let cfg = config && typeof config === 'object' ? { ...config } : {};
  const bridge = envWin?.GildCanvasBridge && typeof envWin.GildCanvasBridge.postMessage === 'function' ? envWin.GildCanvasBridge : null;
  const pendingRpc = new Map();
  let rpcSeq = 0, es = null;
  if (bridge && envWin) {
    const prevRecv = typeof envWin.__gildCanvasReceive === 'function' ? envWin.__gildCanvasReceive : null;
    envWin.__gildCanvasReceive = (raw) => {
      let msg = raw; try { msg = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch {}
      const item = pendingRpc.get(msg?.reqId); if (!item) return prevRecv?.(raw);
      pendingRpc.delete(msg.reqId);
      if (msg.ok === false) item.reject(Object.assign(new Error(msg.error || 'RPC_ERROR'), { code: msg.code || 'RPC_ERROR', status: msg.status || 500 }));
      else item.resolve(msg.data ?? msg);
    };
  }
  const initTransport = bridge ? 'bridge' : (cfg.apiBase ? 'http' : 'offline'), useDemo = !initialDoc && initTransport === 'offline';
  let state = {
    doc: clone(initialDoc || (useDemo ? createDemoCanvasDoc() : { schema: 'gild-canvas-v1', id: '', title: 'Gild Factory Canvas', rev: 0, nodes: {}, edges: {} })), viewMode: 'hybrid', viewport: { x: 0, y: 0, zoom: 1 },
    selection: { nodeIds: useDemo ? ['owner'] : [], edgeIds: [] },
    runOverlay: useDemo ? demoOverlay() : { statuses: {}, boardTail: [], pendingApprovals: [], activePillIdx: 0, tryCount: 0, keptCount: 0, waffleDone: 0, waffleTotal: 0 },
    stagedPatch: null, undoStack: [], redoStack: [], toast: null,
    transport: initTransport, connected: false, ready: initTransport === 'offline' || Boolean(initialDoc),
  };
  const listeners = new Set(), emit = () => { for (const fn of listeners) fn(state); };
  const notifyRunUpdate = (ev) => { envWin?.__gildCanvasOnRunUpdate?.(ev); if (typeof CustomEvent === 'function') envWin?.dispatchEvent?.(new CustomEvent('gild:canvas-run-updated', { detail: ev })); };
  const setToast = (text, kind = 'info') => { state = { ...state, toast: text ? { text, kind, at: Date.now() } : null }; emit(); };
  const rpc = async (method, path, body) => {
    if (bridge) { const reqId = `c-${++rpcSeq}`; return new Promise((resolve, reject) => { pendingRpc.set(reqId, { resolve, reject }); bridge.postMessage(JSON.stringify({ reqId, type: 'canvas.rpc', method, path, body: body ?? null })); }); }
    const base = normApiBase(cfg.apiBase); if (!base) return null;
    const headers = { 'Content-Type': 'application/json', ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}) }, qs = cfg.cwd ? `${path.includes('?') ? '&' : '?'}cwd=${encodeURIComponent(cfg.cwd)}` : '';
    const res = await fetch(`${base}${path}${qs}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { code: data.code || 'HTTP_ERROR', status: res.status });
    return data;
  };
  let mutChain = Promise.resolve(), mutSeq = 0, abortedUpTo = 0, loadEpoch = 0, serverRev = Number(state.doc.rev) || 0;
  let authSnap = { doc: clone(state.doc), undoStack: [], redoStack: [] };
  const setAuthSnap = (doc, undoStack = authSnap.undoStack, redoStack = authSnap.redoStack) => { authSnap = { doc: clone(doc), undoStack: clone(undoStack), redoStack: clone(redoStack) }; serverRev = Math.max(serverRev, Number(doc?.rev) || 0); };
  const enqueueMut = (run, prevState, opts = {}) => {
    const seq = ++mutSeq, epoch = loadEpoch;
    mutChain = mutChain.catch(() => {}).then(async () => {
      if (epoch !== loadEpoch || seq <= abortedUpTo) return;
      try {
        const d = await run();
        if (epoch !== loadEpoch) return;
        if (d?.canvas) serverRev = Math.max(serverRev, Number(d.canvas.rev) || 0, Number(authSnap.doc?.rev) || 0);
        if (opts.onSuccess) { opts.onSuccess(d, seq === mutSeq); emit(); }
        else if (d?.canvas) {
          let u = authSnap.undoStack, r = authSnap.redoStack;
          if (opts.pushUndo) { u = [...u.slice(-49), opts.pushUndo]; r = []; }
          else if (opts.historyStep === 'undo' && u.length) { r = [...r, u[u.length - 1]]; u = u.slice(0, -1); }
          else if (opts.historyStep === 'redo' && r.length) { u = [...u, r[r.length - 1]]; r = r.slice(0, -1); }
          const authDoc = (Number(d.canvas.rev) || 0) >= (Number(authSnap.doc?.rev) || 0) ? d.canvas : authSnap.doc;
          setAuthSnap(authDoc, u, r);
          if (seq === mutSeq) { state = { ...state, doc: clone(authDoc), undoStack: clone(u), redoStack: clone(r) }; emit(); }
        }
      } catch (e) {
        if (epoch !== loadEpoch) return;
        abortedUpTo = Math.max(abortedUpTo, mutSeq);
        const toast = { text: e.message || e.code || '동기화 실패', kind: 'danger', at: Date.now() };
        const keepNew = opts.stagedId && state.stagedPatch && state.stagedPatch.stagedId !== opts.stagedId;
        state = { ...state, doc: clone(authSnap.doc), undoStack: clone(authSnap.undoStack), redoStack: clone(authSnap.redoStack), stagedPatch: opts.stagedId ? (keepNew ? state.stagedPatch : prevState.stagedPatch) : state.stagedPatch, toast };
        emit();
      }
    });
  };
  const syncHistory = (kind, prevState) => { if (state.transport !== 'offline') enqueueMut(() => rpc('POST', `/canvas/${encodeURIComponent(prevState.doc.id)}/${kind}`, {}), prevState, { historyStep: kind }); };
  const stepHistory = (kind) => {
    if (state.transport !== 'offline' && !state.ready) return { ok: false, code: 'NOT_READY' };
    const [src, dst, opKey] = kind === 'undo' ? ['undoStack', 'redoStack', 'inversePatch'] : ['redoStack', 'undoStack', 'ops'];
    const top = state[src][state[src].length - 1];
    if (!top) return { ok: false };
    const prevState = state, r = applyPatchLocal(state.doc, top[opKey]);
    if (!r.ok) return r;
    r.doc.rev = (Number(state.doc.rev) || 0) + 1;
    const nextUndo = kind === 'undo' ? state.undoStack.slice(0, -1) : [...state.undoStack, top], nextRedo = kind === 'undo' ? [...state.redoStack, top] : state.redoStack.slice(0, -1);
    state = { ...state, doc: r.doc, undoStack: nextUndo, redoStack: nextRedo };
    emit(); syncHistory(kind, prevState); return { ok: true, doc: state.doc };
  };
  const applyPatch = (ops, meta = {}) => {
    if (!meta.localOnly && state.transport !== 'offline' && !state.ready) { setToast('캔버스 동기화 중입니다', 'danger'); return { ok: false, code: 'NOT_READY' }; }
    if (meta.baseRev !== undefined && meta.baseRev !== state.doc.rev) { const err = { ok: false, code: 'REV_CONFLICT', error: `Expected rev ${state.doc.rev}, got ${meta.baseRev}` }; setToast(err.error, 'danger'); return err; }
    const prevState = state, res = applyPatchLocal(state.doc, ops);
    if (!res.ok) { setToast(res.error, 'danger'); return res; }
    res.doc.rev = (Number(state.doc.rev) || 0) + 1;
    const entry = { ops: clone(ops), inversePatch: res.inversePatch, summary: meta.summary || 'edit' };
    state = { ...state, doc: res.doc, undoStack: [...state.undoStack.slice(-49), entry], redoStack: [] };
    emit();
    if (!meta.localOnly && state.transport !== 'offline') {
      const cid = state.doc.id;
      enqueueMut(() => rpc('POST', `/canvas/${encodeURIComponent(cid)}/patch`, { baseRev: serverRev, patch: ops, source: meta.source || 'ui', summary: meta.summary || '' }), prevState, { pushUndo: clone(entry) });
    }
    return { ok: true, doc: state.doc, inversePatch: res.inversePatch };
  };
  const loadCanonical = async (canvasId = cfg.canvasId) => {
    if (state.transport === 'offline') return { ok: true, doc: state.doc };
    const epoch = ++loadEpoch, seq = ++mutSeq; abortedUpTo = seq; state = { ...state, ready: false }; emit();
    try {
      let id = String(canvasId || '').trim();
      if (!id) { const ls = await rpc('GET', '/canvas/list'); id = ls?.items?.[0]?.id || ''; }
      if (!id) { setToast('저장된 캔버스가 없습니다 (읽기 전용)', 'info'); return { ok: false, code: 'NO_CANVAS' }; }
      const res = await rpc('GET', `/canvas/${encodeURIComponent(id)}`);
      if (!res?.canvas) { setToast('캔버스 문서를 찾을 수 없습니다', 'danger'); return { ok: false, code: 'NOT_FOUND' }; }
      if (epoch !== loadEpoch || seq !== mutSeq) return { ok: false, code: 'SUPERSEDED' };
      serverRev = Number(res.canvas.rev) || 0; setAuthSnap(res.canvas, [], []);
      state = { ...state, doc: clone(res.canvas), stagedPatch: res.staged || res.stagedPatch || null, undoStack: [], redoStack: [], ready: true, runOverlay: res.pendingApprovals ? { ...state.runOverlay, pendingApprovals: res.pendingApprovals } : state.runOverlay };
      emit(); return { ok: true, doc: state.doc };
    } catch (e) { setToast(e.message || '캔버스 로드 실패', 'danger'); return { ok: false, error: e.message }; }
  };
  return {
    getState: () => state, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }, setToast, rpc, applyPatch, loadCanonical,
    updateConfig: (next = {}) => { cfg = { ...cfg, ...next }; if (next.mode && ['hybrid', 'dag', 'swarm'].includes(next.mode)) state = { ...state, viewMode: next.mode }; emit(); },
    replaceDoc: (doc, extra = {}) => { loadEpoch += 1; abortedUpTo = ++mutSeq; serverRev = Number(doc?.rev) || 0; setAuthSnap(doc, [], []); state = { ...state, doc: clone(doc), undoStack: [], redoStack: [], ready: true, ...extra }; emit(); },
    setViewMode: (viewMode) => { if (['hybrid', 'dag', 'swarm'].includes(viewMode)) { state = { ...state, viewMode }; emit(); } },
    setViewport: (vp) => { state = { ...state, viewport: { ...state.viewport, ...vp } }; emit(); },
    setSelection: (s) => {
      const nodeIds = Array.isArray(s?.nodeIds) ? s.nodeIds : [], edgeIds = Array.isArray(s?.edgeIds) ? s.edgeIds : [];
      state = { ...state, selection: { nodeIds, edgeIds } }; emit();
      const pub = { canvasId: state.doc?.id || '', selectedNodeIds: nodeIds, selectedEdgeIds: edgeIds, cwd: cfg.cwd || '' };
      cfg.onSelectionChange?.(pub);
      if (pub.canvasId && state.transport !== 'offline') rpc('POST', '/canvas/selection', pub).catch(() => {});
    },
    setRunOverlay: (patch) => { state = { ...state, runOverlay: { ...state.runOverlay, ...patch } }; emit(); },
    setStagedPatch: (stagedPatch) => { state = { ...state, stagedPatch }; emit(); },
    resolveStaged(action) {
      if (action !== 'confirm' && action !== 'cancel') return { ok: false, code: 'INVALID_ACTION' };
      const staged = state.stagedPatch;
      if (!staged) return { ok: false, code: 'NO_STAGED' };
      if (state.transport !== 'offline' && staged.stagedId) {
        if (!state.ready) { setToast('캔버스 동기화 중입니다', 'danger'); return { ok: false, code: 'NOT_READY' }; }
        const prevState = state, sid = staged.sessionId || cfg.sessionId || 'default';
        const loc = action === 'confirm' && Array.isArray(staged.ops) ? applyPatchLocal(prevState.doc, staged.ops) : null;
        const fallbackInv = [{ op: 'replace', path: '/nodes', value: clone(prevState.doc.nodes) }, { op: 'replace', path: '/edges', value: clone(prevState.doc.edges) }, { op: 'replace', path: '/title', value: prevState.doc.title }];
        state = { ...state, stagedPatch: null }; emit();
        enqueueMut(() => rpc('POST', `/canvas/${encodeURIComponent(prevState.doc.id)}/staged/resolve`, { stagedId: staged.stagedId, action, sessionId: sid }), prevState, {
          stagedId: staged.stagedId,
          onSuccess: (d, isLatest) => {
            const cEntry = action === 'confirm' ? { ops: clone(staged.ops || []), inversePatch: loc?.ok ? loc.inversePatch : fallbackInv, summary: staged.summary || 'staged confirm' } : null;
            const authDoc = d?.canvas && (Number(d.canvas.rev) || 0) >= (Number(authSnap.doc?.rev) || 0) ? clone(d.canvas) : authSnap.doc;
            const nextUndo = cEntry ? [...authSnap.undoStack.slice(-49), cEntry] : authSnap.undoStack, nextRedo = cEntry ? [] : authSnap.redoStack;
            setAuthSnap(authDoc, nextUndo, nextRedo);
            const visDoc = isLatest && (Number(authDoc.rev) || 0) >= (Number(state.doc?.rev) || 0) ? clone(authDoc) : state.doc;
            state = { ...state, doc: visDoc, undoStack: isLatest ? clone(nextUndo) : [...state.undoStack.slice(-49), ...(cEntry ? [cEntry] : [])], redoStack: isLatest ? clone(nextRedo) : state.redoStack };
          },
        });
        return { ok: true, pending: true, action, stagedId: staged.stagedId };
      }
      state = { ...state, stagedPatch: null };
      if (action === 'confirm' && Array.isArray(staged.ops)) return applyPatch(staged.ops, { summary: 'staged confirm', source: 'ui' });
      emit(); return { ok: true, cancelled: true };
    },
    undo: () => stepHistory('undo'), redo: () => stepHistory('redo'),
    async run(opts = {}) { const cid = state.doc?.id || '', out = await rpc('POST', `/canvas/${encodeURIComponent(cid)}/run`, opts); if (out) notifyRunUpdate({ type: 'canvas.run_update', canvasId: cid, run: out, overlay: out?.overlay || out }); return out; },
    async resume(opts = {}) { const cid = state.doc?.id || '', out = await rpc('POST', `/canvas/${encodeURIComponent(cid)}/resume`, opts); if (out) notifyRunUpdate({ type: 'canvas.run_update', canvasId: cid, run: out, overlay: out?.overlay || out }); return out; },
    connectEdge(fnId, fpId, tnId, tpId, kind = 'data') {
      const fn = state.doc.nodes[fnId], tn = state.doc.nodes[tnId];
      if (!fn || !tn || fnId === tnId) return { ok: false, code: 'INVALID_EDGE' };
      const fp = (fn.outputs || []).find((p) => p.id === fpId) || { id: fpId || 'out', dataType: 'any' };
      const tp = (tn.inputs || []).find((p) => p.id === tpId) || { id: tpId || 'in', dataType: 'any' };
      if (!portsCompatible(fp, tp)) { const error = `PORT_TYPE_MISMATCH: ${fp.dataType} -> ${tp.dataType}`; setToast(error, 'danger'); return { ok: false, code: 'PORT_TYPE_MISMATCH', error }; }
      const id = `e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      return applyPatch([{ op: 'add', path: `/edges/${id}`, value: { id, kind, from: { nodeId: fnId, portId: fp.id }, to: { nodeId: tnId, portId: tp.id } } }], { summary: `wire ${fnId}->${tnId}` });
    },
    applyServerDelta(ev) {
      if (ev?.canvasId && state.doc?.id && ev.canvasId !== state.doc.id) return { ok: true, ignored: true };
      if (ev?.type === 'canvas.delta' && Array.isArray(ev.patch)) {
        if (ev.baseRev === undefined || ev.baseRev === authSnap.doc.rev) {
          const ar = applyPatchLocal(authSnap.doc, ev.patch); if (ar.ok) { ar.doc.rev = (Number(authSnap.doc.rev) || 0) + 1; serverRev = ar.doc.rev; setAuthSnap(ar.doc, authSnap.undoStack, authSnap.redoStack); }
        }
        return applyPatch(ev.patch, { baseRev: ev.baseRev, localOnly: true, summary: 'remote delta' });
      }
      if (ev?.type === 'canvas.run_update') { state = { ...state, runOverlay: { ...state.runOverlay, ...ev.overlay } }; emit(); }
      if (ev?.type === 'canvas.staged') { state = { ...state, stagedPatch: ev.staged }; emit(); }
      if (ev?.type === 'canvas.approval_required' && ev.approval) { state = { ...state, runOverlay: { ...state.runOverlay, pendingApprovals: [...state.runOverlay.pendingApprovals, ev.approval] } }; emit(); }
      if (ev?.type === 'canvas.approval_resolved' && ev.challengeId) { state = { ...state, runOverlay: { ...state.runOverlay, pendingApprovals: state.runOverlay.pendingApprovals.filter((a) => a.challengeId !== ev.challengeId) } }; emit(); }
      if (['canvas.run_update', 'canvas.approval_required', 'canvas.approval_resolved'].includes(ev?.type)) notifyRunUpdate(ev);
      return { ok: true };
    },
    connectEvents() {
      const base = normApiBase(cfg.apiBase); if ((!cfg.eventsUrl && !base) || typeof EventSource === 'undefined' || bridge) return;
      es = new EventSource(cfg.eventsUrl || `${base}/events${cfg.token ? `?ticket=${encodeURIComponent(cfg.token)}` : ''}`); es.onopen = () => { state = { ...state, connected: true }; emit(); };
      ['canvas.delta', 'canvas.run_update', 'canvas.staged', 'canvas.approval_required', 'canvas.approval_resolved'].forEach((t) => es.addEventListener(t, (m) => { try { this.applyServerDelta({ type: t, ...JSON.parse(m.data) }); } catch {} }));
    },
    disconnect() { if (es) { es.close(); es = null; } },
  };
}
