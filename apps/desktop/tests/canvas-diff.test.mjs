import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { avatarUrlFor, resolveCharacterForNode } from '../mods/chat-layout/studio/canvas-avatars.js';
import { computeStagedGhostDiff, renderStagedDiffOverlay } from '../mods/chat-layout/studio/canvas-diff.js';
import { getPortCoords, nodeDimensions, orthogonalPath } from '../mods/chat-layout/studio/canvas-layout.js';
import { createCanvasStore } from '../mods/chat-layout/studio/canvas-state.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = path.resolve(__dirname, '../mods/chat-layout/studio');
const DESIGN_TOKENS = new Set([
  '#090A0D', '#101217', '#15181F', '#222732', '#313847',
  '#F1F4F8', '#B6C0CE', '#929DAD', '#34D399', '#047857',
  '#065F46', '#FFFFFF', '#0C261E', '#6EE7B7', '#FBBF24',
  '#2A200B', '#B91C1C',
]);

function relativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const rgb = [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(hexA, hexB) {
  const la = relativeLuminance(hexA), lb = relativeLuminance(hexB);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

function parseRootVars(css) {
  const m = /:root\s*\{([\s\S]*?)\}/.exec(css);
  const vars = {};
  if (!m) return vars;
  for (const [, name, val] of m[1].matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})/g)) {
    vars[name] = val.toUpperCase();
  }
  return vars;
}

function ruleBody(css, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`).exec(css);
  return m ? m[1] : '';
}

function resolveColorExpr(expr, vars) {
  const v = /var\((--[a-z0-9-]+)\)/.exec(expr || '');
  if (v) return vars[v[1]] || null;
  const h = /#[0-9a-fA-F]{6}/.exec(expr || '');
  return h ? h[0].toUpperCase() : null;
}

function makeMockEl(tag, attrs = {}, text = '') {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  const el = {
    tag,
    attrs: attrMap,
    textContent: text,
    children: [],
    style: {},
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    getAttribute(k) { return attrMap.get(k) ?? null; },
    appendChild(child) { el.children.push(child); return child; },
    append(...kids) { kids.forEach((k) => el.children.push(k)); },
    addEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
  };
  return el;
}

test('computeStagedGhostDiff handles add/mod/del nodes & edges, RFC 6901 unescaping, __proto__ safety, and zero mutation', () => {
  const doc = {
    id: 'flow-diff',
    rev: 2,
    nodes: {
      'a/b': { id: 'a/b', kind: 'agent', label: 'Slash', position: { x: 40, y: 80 }, inputs: [], outputs: [{ id: 'out', dataType: 'any' }] },
      'x~y': { id: 'x~y', kind: 'agent', label: 'Tilde', position: { x: 260, y: 80 }, inputs: [{ id: 'in', dataType: 'any' }], outputs: [{ id: 'out', dataType: 'any' }] },
      'p~1q': { id: 'p~1q', kind: 'note', label: 'Keep', position: { x: 480, y: 80 }, inputs: [], outputs: [] },
    },
    edges: {
      e1: { id: 'e1', kind: 'data', from: { nodeId: 'a/b', portId: 'out' }, to: { nodeId: 'x~y', portId: 'in' } },
    },
  };
  const snap = JSON.stringify(doc);
  const staged = {
    stagedId: 'stg-1',
    ops: [
      { op: 'add', path: '/nodes/new-1', value: { label: 'Ghost One', kind: 'agent' } },
      { op: 'replace', path: '/nodes/new-1/label', value: 'Ghost One v2' },
      { op: 'replace', path: '/nodes/a~1b/label', value: 'Slash Updated' },
      { op: 'add', path: '/nodes/x~0y/subtitle', value: 'edited' },
      { op: 'remove', path: '/nodes/p~01q' },
      { op: 'add', path: '/edges/e2', value: { id: 'e2', kind: 'data', from: { nodeId: 'x~y', portId: 'out' }, to: { nodeId: 'new-1', portId: 'in' } } },
      { op: 'remove', path: '/edges/e1' },
      { op: 'add', path: '/__proto__/polluted', value: true },
      { op: 'add', path: '/nodes/constructor/bad', value: 1 },
      { op: 'add', path: '/nodes/prototype/bad', value: 1 },
    ],
  };
  const stagedSnap = JSON.stringify(staged);
  const diff = computeStagedGhostDiff(doc, staged);

  assert.equal(JSON.stringify(doc), snap);
  assert.equal(JSON.stringify(staged), stagedSnap);
  assert.equal(({}).polluted, undefined);
  assert.deepEqual(diff.counts, { add: 1, mod: 2, del: 1, addEdges: 1, modEdges: 0, delEdges: 1 });
  assert.equal(diff.nodeStatus.get('new-1'), 'diff-add');
  assert.equal(diff.nodeStatus.get('a/b'), 'diff-mod');
  assert.equal(diff.nodeStatus.get('x~y'), 'diff-mod');
  assert.equal(diff.nodeStatus.get('p~1q'), 'diff-del');
  assert.equal(diff.addedNodes[0].label, 'Ghost One v2');
  assert.equal(Number.isFinite(diff.addedNodes[0].position.x), true);
  assert.equal(Number.isFinite(diff.addedNodes[0].position.y), true);
  assert.deepEqual(diff.removedNodes, ['p~1q']);
  assert.deepEqual(diff.modifiedNodes, [
    { id: 'a/b', fields: ['label'] },
    { id: 'x~y', fields: ['subtitle'] },
  ]);
  assert.equal(diff.addedEdges[0].id, 'e2');
  assert.deepEqual(diff.removedEdges, ['e1']);

  // Also works with explicit stagedPatch.preview without mutating preview
  const preview = JSON.parse(snap);
  preview.nodes['pv-1'] = { id: 'pv-1', kind: 'agent', label: 'Preview Node', position: { x: 700, y: 80 } };
  const pvDiff = computeStagedGhostDiff(doc, { ops: [], preview });
  assert.equal(pvDiff.counts.add, 1);
  assert.equal(pvDiff.addedNodes[0].id, 'pv-1');

  // Renders SVG ghost edges, ghost nodes, and +ADD / ~MOD / -DEL pills cleanly
  const defs = makeMockEl('defs');
  const ownerSvg = makeMockEl('svg', { viewBox: '0 0 800 320' });
  ownerSvg.querySelector = (sel) => (sel === 'defs' ? defs : null);
  const lDag = makeMockEl('g');
  const lNodes = makeMockEl('g');
  lDag.ownerSVGElement = ownerSvg;
  lNodes.ownerSVGElement = ownerSvg;
  for (const n of Object.values(doc.nodes)) {
    lNodes.appendChild(makeMockEl('g', { class: 'node-card', 'data-node-id': n.id }));
  }
  renderStagedDiffOverlay({
    svgEl: makeMockEl,
    lNodes,
    lDag,
    doc,
    stagedPatch: staged,
    diff,
    nodeDimensions,
    getPortCoords,
    orthogonalPath,
    resolveCharacterForNode,
    avatarUrlFor,
    avatarBase: '/static/avatars',
  });
  assert.equal(lDag.children.length, 2);
  assert.equal(lDag.children[0].getAttribute('class'), 'ghost-edge-add');
  assert.equal(lDag.children[1].getAttribute('class'), 'ghost-edge-del');
  const ghostNode = lNodes.children.find((c) => c.getAttribute('data-ghost-node-id') === 'new-1');
  assert.ok(ghostNode);
  assert.equal(ghostNode.getAttribute('class'), 'node-card ghost-node-add diff-add');
  assert.equal(ghostNode.children.some((c) => c.getAttribute('class') === 'ghost-pill ghost-pill-add'), true);
  const modCard = lNodes.children.find((c) => c.getAttribute('data-node-id') === 'a/b');
  const delCard = lNodes.children.find((c) => c.getAttribute('data-node-id') === 'p~1q');
  assert.equal(modCard.children[0].getAttribute('class'), 'ghost-pill ghost-pill-mod');
  assert.equal(delCard.children[0].getAttribute('class'), 'ghost-pill ghost-pill-del');
});

test('online resolveStaged posts confirm/cancel to /staged/resolve and rolls back on 409/403', async () => {
  const baseDoc = { id: 'c-1', rev: 3, title: 'Base', nodes: { a: { id: 'a', label: 'A', position: { x: 0, y: 0 } } }, edges: {} };
  const staged = { stagedId: 'stg-42', sessionId: 'sess-7', ops: [{ op: 'replace', path: '/nodes/a/label', value: 'A2' }] };
  const calls = [];
  let responder = null;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, req) => {
    const body = req.body ? JSON.parse(req.body) : null;
    calls.push({ method: req.method, url, body });
    return responder(url, body);
  };
  try {
    const store = createCanvasStore(baseDoc, { apiBase: '/api', sessionId: 'fallback-sess' });

    // Invalid action does not clear stagedPatch or call network
    store.setStagedPatch(staged);
    assert.equal(store.resolveStaged('bogus').code, 'INVALID_ACTION');
    assert.equal(store.getState().stagedPatch.stagedId, 'stg-42');
    assert.equal(calls.length, 0);

    // Online cancel keeps canonical doc untouched
    responder = async () => ({ ok: true, json: async () => ({ canvas: baseDoc, resolved: { stagedId: 'stg-42', action: 'cancel' } }) });
    const cRes = store.resolveStaged('cancel');
    assert.equal(cRes.ok, true);
    assert.equal(store.getState().stagedPatch, null);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, '/api/canvas/c-1/staged/resolve');
    assert.deepEqual(calls[0].body, { stagedId: 'stg-42', action: 'cancel', sessionId: 'sess-7' });
    assert.equal(store.getState().doc.rev, 3);
    assert.equal(store.getState().doc.nodes.a.label, 'A');

    // Online confirm reconciles server rev+1 doc
    store.setStagedPatch(staged);
    const updatedDoc = { ...baseDoc, rev: 4, nodes: { a: { id: 'a', label: 'A2', position: { x: 0, y: 0 } } } };
    responder = async () => ({ ok: true, json: async () => ({ canvas: updatedDoc, resolved: { stagedId: 'stg-42', action: 'confirm' } }) });
    const okRes = store.resolveStaged('confirm');
    assert.equal(okRes.ok, true);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls[1].url, '/api/canvas/c-1/staged/resolve');
    assert.deepEqual(calls[1].body, { stagedId: 'stg-42', action: 'confirm', sessionId: 'sess-7' });
    assert.equal(store.getState().doc.rev, 4);
    assert.equal(store.getState().doc.nodes.a.label, 'A2');

    // 409 STALE_STAGED_PATCH rollback restores stagedPatch and shows danger toast
    store.setStagedPatch(staged);
    responder = async () => ({ ok: false, status: 409, json: async () => ({ code: 'STALE_STAGED_PATCH', error: 'stale staged patch' }) });
    store.resolveStaged('confirm');
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(store.getState().stagedPatch, staged);
    assert.equal(store.getState().doc.rev, 4);
    assert.equal(store.getState().toast.kind, 'danger');
    assert.match(store.getState().toast.text, /stale staged patch/i);

    // 403 SESSION_MISMATCH rollback restores stagedPatch and shows danger toast
    responder = async () => ({ ok: false, status: 403, json: async () => ({ code: 'SESSION_MISMATCH', error: 'session mismatch' }) });
    store.resolveStaged('confirm');
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(store.getState().stagedPatch, staged);
    assert.equal(store.getState().toast.kind, 'danger');
    assert.match(store.getState().toast.text, /session mismatch/i);

    // NOT_READY guard blocks online resolve
    const unreadyWin = { GildCanvasBridge: { postMessage() {} } };
    const unreadyStore = createCanvasStore(null, { canvasId: 'c-1' }, unreadyWin);
    unreadyStore.setStagedPatch(staged);
    assert.equal(unreadyStore.resolveStaged('confirm').code, 'NOT_READY');
    assert.deepEqual(unreadyStore.getState().stagedPatch, staged);

    // Regression 1: setSelection publishes POST /canvas/selection and onSelectionChange callback
    const selEvents = [];
    const pubStore = createCanvasStore(baseDoc, { apiBase: '/api', cwd: '/work/p', onSelectionChange: (s) => selEvents.push(s) });
    responder = async () => ({ ok: true, json: async () => ({ ok: true }) });
    pubStore.setSelection({ nodeIds: ['a'], edgeIds: ['e1'] });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(selEvents[0], { canvasId: 'c-1', selectedNodeIds: ['a'], selectedEdgeIds: ['e1'], cwd: '/work/p' });
    const selCall = calls.find((c) => c.url.startsWith('/api/canvas/selection'));
    assert.ok(selCall);
    assert.deepEqual(selCall.body, { canvasId: 'c-1', selectedNodeIds: ['a'], selectedEdgeIds: ['e1'], cwd: '/work/p' });

    // Regression 2: cross-canvas canvas.staged event is ignored (zero cross-canvas contamination)
    pubStore.applyServerDelta({ type: 'canvas.staged', canvasId: 'other-canvas', staged: { stagedId: 'stg-other', ops: [] } });
    assert.equal(pubStore.getState().stagedPatch, null);
    pubStore.applyServerDelta({ type: 'canvas.staged', canvasId: 'c-1', staged: { stagedId: 'stg-mine', ops: [] } });
    assert.equal(pubStore.getState().stagedPatch?.stagedId, 'stg-mine');

    // Regression 3: concurrent rollback on Confirm 409 and Cancel 403 preserves newer SSE preview s2
    // AND rolls back aborted optimistic local edits queued behind the failed resolution
    const s1 = { stagedId: 's1', sessionId: 'sess-1', ops: [{ op: 'replace', path: '/nodes/a/label', value: 'S1' }] };
    const s2 = { stagedId: 's2', sessionId: 'sess-2', ops: [{ op: 'replace', path: '/nodes/a/label', value: 'S2' }] };
    for (const [action, status] of [['confirm', 409], ['cancel', 403]]) {
      const rStore = createCanvasStore(baseDoc, { apiBase: '/api' });
      rStore.setStagedPatch(s1);
      let rejectReq;
      const reqStarted = new Promise((res) => {
        responder = () => {
          res();
          return new Promise((resolve) => { rejectReq = () => resolve({ ok: false, status, json: async () => ({ code: 'CONFLICT', error: 'err' }) }); });
        };
      });
      rStore.resolveStaged(action);
      await reqStarted;
      // Authoritative SSE delta advances rev 3 -> 4, THEN an unsent local optimistic edit advances 4 -> 5
      rStore.applyServerDelta({ type: 'canvas.delta', canvasId: 'c-1', baseRev: 3, patch: [{ op: 'replace', path: '/title', value: 'Server Rev 4' }] });
      rStore.applyPatch([{ op: 'replace', path: '/nodes/a/label', value: 'Unsaved Optimistic' }]);
      assert.equal(rStore.getState().doc.rev, 5);
      rStore.applyServerDelta({ type: 'canvas.staged', canvasId: 'c-1', staged: s2 });
      assert.equal(rStore.getState().stagedPatch?.stagedId, 's2');
      rejectReq();
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(rStore.getState().stagedPatch?.stagedId, 's2', `${action} ${status} must not clobber newer s2`);
      assert.equal(rStore.getState().doc.rev, 4, `${action} ${status} must restore authoritative SSE rev 4 (not aborted optimistic rev 5)`);
      assert.equal(rStore.getState().doc.title, 'Server Rev 4');
      assert.equal(rStore.getState().doc.nodes.a.label, 'A', `${action} ${status} must roll back aborted optimistic label`);
      assert.equal(rStore.getState().undoStack.length, 0, `${action} ${status} must drop aborted optimistic undo entry`);
    }

    // Regression 4: online confirm preserves undo history so undo() immediately succeeds
    const uStore = createCanvasStore(baseDoc, { apiBase: '/api' });
    uStore.setStagedPatch(staged);
    responder = async (url) => {
      if (url.includes('/undo')) return { ok: true, json: async () => ({ canvas: { ...baseDoc, rev: 5 } }) };
      return { ok: true, json: async () => ({ canvas: { ...baseDoc, rev: 4, nodes: { a: { id: 'a', label: 'A2', position: { x: 0, y: 0 } } } } }) };
    };
    uStore.resolveStaged('confirm');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(uStore.getState().doc.rev, 4);
    assert.equal(uStore.getState().doc.nodes.a.label, 'A2');
    const undoRes = uStore.undo();
    assert.equal(undoRes.ok, true);
    assert.equal(uStore.getState().doc.nodes.a.label, 'A');
    await new Promise((r) => setTimeout(r, 15));

    // Regression 5: duplicate delayed SSE echo of acknowledged rev must NOT corrupt authSnap,
    // and earlier successful RPC must NOT capture later unsent optimistic undo entries on Cancel 403
    const eStore = createCanvasStore(baseDoc, { apiBase: '/api' });
    eStore.setStagedPatch(staged);
    let resolvePatch1;
    let rejectCancel;
    let onPatch1Started;
    let onCancelStarted;
    const patch1Started = new Promise((r) => { onPatch1Started = r; });
    const cancelStarted = new Promise((r) => { onCancelStarted = r; });
    responder = (url) => {
      if (url.includes('/patch')) {
        onPatch1Started();
        return new Promise((res) => { resolvePatch1 = () => res({ ok: true, json: async () => ({ canvas: { ...baseDoc, rev: 4, title: 'Ack' } }) }); });
      }
      if (url.includes('/staged/resolve')) {
        onCancelStarted();
        return new Promise((res) => { rejectCancel = () => res({ ok: false, status: 403, json: async () => ({ code: 'SESSION_MISMATCH', error: 'mismatch' }) }); });
      }
      return { ok: true, json: async () => ({ ok: true }) };
    };
    eStore.applyPatch([{ op: 'replace', path: '/title', value: 'Ack' }]);
    eStore.resolveStaged('cancel');
    eStore.applyPatch([{ op: 'replace', path: '/nodes/a/label', value: 'Unsent Later Edit' }]);
    await patch1Started;
    resolvePatch1();
    await cancelStarted;
    // Delayed echo of already-acknowledged baseRev=3 must be rejected and NOT bump authSnap to rev 5
    const echoRes = eStore.applyServerDelta({ type: 'canvas.delta', canvasId: 'c-1', baseRev: 3, patch: [{ op: 'replace', path: '/title', value: 'Ack' }] });
    assert.equal(echoRes.ok, false);
    rejectCancel();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(eStore.getState().doc.rev, 4);
    assert.equal(eStore.getState().doc.title, 'Ack');
    assert.equal(eStore.getState().doc.nodes.a.label, 'A');
    assert.equal(eStore.getState().undoStack.length, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('computeStagedGhostDiff and renderStagedDiffOverlay detect and render modified edge endpoints', () => {
  const doc = {
    id: 'edge-mod',
    rev: 0,
    nodes: {
      a: { id: 'a', kind: 'agent', label: 'A', position: { x: 0, y: 0 }, inputs: [{ id: 'in' }], outputs: [{ id: 'out' }] },
      b: { id: 'b', kind: 'agent', label: 'B', position: { x: 240, y: 0 }, inputs: [{ id: 'in' }], outputs: [{ id: 'out' }] },
      c: { id: 'c', kind: 'agent', label: 'C', position: { x: 240, y: 160 }, inputs: [{ id: 'in' }], outputs: [{ id: 'out' }] },
    },
    edges: {
      e1: { id: 'e1', from: { nodeId: 'a', portId: 'out' }, to: { nodeId: 'b', portId: 'in' } },
    },
  };
  const staged = { stagedId: 'stg-edge', ops: [{ op: 'replace', path: '/edges/e1/to/nodeId', value: 'c' }] };
  const diff = computeStagedGhostDiff(doc, staged);
  assert.equal(diff.counts.modEdges, 1);
  assert.equal(diff.modifiedEdges.length, 1);
  assert.equal(diff.modifiedEdges[0].before.to.nodeId, 'b');
  assert.equal(diff.modifiedEdges[0].after.to.nodeId, 'c');

  const mkEl = (tag, attrs = {}) => {
    const map = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
    return { tag, children: [], getAttribute: (k) => map.get(k) ?? null, setAttribute: (k, v) => map.set(k, String(v)), appendChild(ch) { this.children.push(ch); return ch; }, append(...xs) { xs.forEach((x) => this.appendChild(x)); } };
  };
  const lDag = mkEl('g');
  const lNodes = mkEl('g');
  renderStagedDiffOverlay({
    svgEl: (t, a) => mkEl(t, a),
    lNodes,
    lDag,
    doc,
    stagedPatch: staged,
    nodeDimensions: () => ({ w: 180, h: 72 }),
    getPortCoords: (n, side) => ({ x: n.position.x + (side === 'out' ? 180 : 0), y: n.position.y + 36 }),
    orthogonalPath: (x1, y1, x2, y2) => `M${x1},${y1} L${x2},${y2}`,
    resolveCharacterForNode: () => ({ id: 'sora', initial: 'S' }),
  });
  assert.equal(lDag.children.length, 2);
  assert.equal(lDag.children[0].getAttribute('class'), 'ghost-edge-del');
  assert.equal(lDag.children[1].getAttribute('class'), 'ghost-edge-add');
  assert.notEqual(lDag.children[0].getAttribute('d'), lDag.children[1].getAttribute('d'));

  // Regression 4: port-only rewire (yes -> no) renders two distinct SVG paths using resolved port indices
  const portDoc = {
    id: 'port-rewire',
    rev: 0,
    nodes: {
      br: { id: 'br', kind: 'branch', label: 'Branch', position: { x: 0, y: 0 }, inputs: [{ id: 'in' }], outputs: [{ id: 'yes' }, { id: 'no' }] },
      dst: { id: 'dst', kind: 'agent', label: 'Dst', position: { x: 260, y: 0 }, inputs: [{ id: 'in' }], outputs: [{ id: 'out' }] },
    },
    edges: {
      e1: { id: 'e1', from: { nodeId: 'br', portId: 'yes' }, to: { nodeId: 'dst', portId: 'in' } },
    },
  };
  const portStaged = { stagedId: 'stg-port', ops: [{ op: 'replace', path: '/edges/e1/from/portId', value: 'no' }] };
  const lDagPort = mkEl('g');
  const lNodesPort = mkEl('g');
  const portDiff = renderStagedDiffOverlay({
    svgEl: (t, a) => mkEl(t, a),
    lNodes: lNodesPort,
    lDag: lDagPort,
    doc: portDoc,
    stagedPatch: portStaged,
    nodeDimensions: () => ({ w: 180, h: 72 }),
    getPortCoords: (n, side, idx, total) => ({ x: n.position.x + (side === 'out' ? 180 : 0), y: n.position.y + ((idx + 1) / (total + 1)) * 72 }),
    orthogonalPath: (x1, y1, x2, y2) => `M${x1},${y1} L${x2},${y2}`,
    resolveCharacterForNode: () => ({ id: 'sora', initial: 'S' }),
  });
  assert.equal(portDiff.counts.modEdges, 1);
  assert.equal(lDagPort.children.length, 2);
  assert.notEqual(lDagPort.children[0].getAttribute('d'), lDagPort.children[1].getAttribute('d'));
});

test('canvas.css and canvas-diff.js pass OpenGestalt 17-token palette, WCAG AA contrast, zero external URLs, and <=240 LOC', () => {
  const css = fs.readFileSync(path.join(STUDIO_DIR, 'canvas.css'), 'utf8');
  const diffJs = fs.readFileSync(path.join(STUDIO_DIR, 'canvas-diff.js'), 'utf8');
  const vars = parseRootVars(css);

  for (const [label, src] of [['canvas.css', css], ['canvas-diff.js', diffJs]]) {
    const urls = src.match(/https?:\/\/[^\s"'<>]+/g) || [];
    assert.deepEqual(urls, [], `${label} contains external URL(s): ${urls.join(', ')}`);
    assert.equal(/\/\/cdn\./i.test(src), false, `${label} references a CDN`);
    const badHex = (src.match(/#[0-9a-fA-F]{3,8}\b/g) || []).map((h) => h.toUpperCase()).filter((h) => !DESIGN_TOKENS.has(h));
    assert.deepEqual(badHex, [], `${label} contains off-palette hex token(s): ${badHex.join(', ')}`);
  }

  const pure = diffJs.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('//') && !l.startsWith('#') && !l.startsWith('/*') && !l.startsWith('*'));
  assert.ok(pure.length <= 240, `canvas-diff.js pure LOC ${pure.length} > 240`);

  const diffDelBody = ruleBody(css, '.diff-del');
  const diffDelBg = resolveColorExpr(/background\s*:\s*([^;]+)/.exec(diffDelBody)?.[1], vars);
  const diffDelFg = resolveColorExpr(/color\s*:\s*([^;]+)/.exec(diffDelBody)?.[1], vars);
  assert.equal(diffDelBg, '#B91C1C');
  assert.equal(diffDelFg, '#FFFFFF');
  assert.ok(contrastRatio(diffDelBg, diffDelFg) >= 6.0);
  assert.equal(contrastRatio(diffDelBg, diffDelFg).toFixed(2), '6.47');

  const pillDelBgBody = ruleBody(css, '.ghost-pill-del .ghost-pill-bg');
  const pillDelTxtBody = ruleBody(css, '.ghost-pill-del .ghost-pill-txt');
  const pillDelBg = resolveColorExpr(/fill\s*:\s*([^;]+)/.exec(pillDelBgBody)?.[1], vars);
  const pillDelFg = resolveColorExpr(/fill\s*:\s*([^;]+)/.exec(pillDelTxtBody)?.[1], vars);
  assert.equal(pillDelBg, '#B91C1C');
  assert.equal(pillDelFg, '#FFFFFF');
  assert.equal(contrastRatio(pillDelBg, pillDelFg).toFixed(2), '6.47');

  const pillAddBg = resolveColorExpr(/fill\s*:\s*([^;]+)/.exec(ruleBody(css, '.ghost-pill-add .ghost-pill-bg'))?.[1], vars);
  const pillAddFg = resolveColorExpr(/fill\s*:\s*([^;]+)/.exec(ruleBody(css, '.ghost-pill-add .ghost-pill-txt'))?.[1], vars);
  const pillModBg = resolveColorExpr(/fill\s*:\s*([^;]+)/.exec(ruleBody(css, '.ghost-pill-mod .ghost-pill-bg'))?.[1], vars);
  const pillModFg = resolveColorExpr(/fill\s*:\s*([^;]+)/.exec(ruleBody(css, '.ghost-pill-mod .ghost-pill-txt'))?.[1], vars);
  assert.ok(contrastRatio(pillAddBg, pillAddFg) >= 4.5);
  assert.ok(contrastRatio(pillModBg, pillModFg) >= 4.5);
});
