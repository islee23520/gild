import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  OWNER_CAST,
  TEAMMATE_CAST,
  avatarUrlFor,
  fnv1a32,
  resolveCharacterForNode,
} from '../mods/chat-layout/studio/canvas-avatars.js';
import {
  autoLayoutCanvas,
  mentionArcPath,
  orthogonalPath,
  portsCompatible,
} from '../mods/chat-layout/studio/canvas-layout.js';
import {
  applyPatchLocal,
  createCanvasStore,
  createDemoCanvasDoc,
} from '../mods/chat-layout/studio/canvas-state.js';
import {
  countDeltaOps,
  formatDeltaCounts,
  normalizeCanvasDeltaEvent,
  sendCanvasDeltaToChat,
  summarizeCanvasDelta,
} from '../mods/chat-layout/studio/canvas-chat-bridge.js';
import { formatCanvasDeltaSnippet } from '../mods/chat-layout/lib/canvas-studio.js';
import { fnv1a32 as desktopFnv1a32 } from '../mods/chat-layout/lib/teammate-avatars.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = path.resolve(__dirname, '../mods/chat-layout/studio');
const DESIGN_TOKENS = new Set([
  '#090A0D', '#101217', '#15181F', '#222732', '#313847',
  '#F1F4F8', '#B6C0CE', '#929DAD', '#34D399', '#047857',
  '#065F46', '#FFFFFF', '#0C261E', '#6EE7B7', '#FBBF24',
  '#2A200B', '#B91C1C',
]);

test('canvas-avatars matches desktop TEAMMATE_CAST and fnv1a32', () => {
  const ids = TEAMMATE_CAST.map((tm) => tm.id);
  assert.deepEqual(ids, ['sora', 'mina', 'yuna', 'haeun', 'taemin', 'sion', 'juno', 'leo']);
  assert.equal(OWNER_CAST.id, 'owner');
  for (const seed of ['', 'sora', 'node-42', 'approval_gate', 'workspace-alpha']) {
    assert.equal(fnv1a32(seed), desktopFnv1a32(seed));
  }
  assert.equal(resolveCharacterForNode({ id: 'n1', teammateId: 'yuna' }).id, 'yuna');
  assert.equal(resolveCharacterForNode({ id: 'n2', kind: 'approval_gate' }).id, 'owner');
  assert.equal(resolveCharacterForNode({ id: 'n3', kind: 'trigger' }).id, 'owner');
  assert.equal(resolveCharacterForNode({ id: 'n4', role: 'Deep Debugger' }).id, 'yuna');
  assert.equal(resolveCharacterForNode({ id: 'n5', category: 'ops' }).id, 'leo');
  const d1 = resolveCharacterForNode({ id: 'det-node-7' });
  const d2 = resolveCharacterForNode({ id: 'det-node-7' });
  assert.equal(d1.id, d2.id);
  assert.equal(avatarUrlFor('sora'), '../avatars/teammate-sora.png');
  assert.equal(avatarUrlFor('owner', '/api/studio/avatars/'), '/api/studio/avatars/user-avatar.png');
  assert.equal(avatarUrlFor('unknown', '/static/avatars'), '/static/avatars/gild-default-avatar.png');
});

test('canvas-layout computes topological 8px grid layout, SVG paths, and port compatibility', () => {
  const doc = createDemoCanvasDoc();
  const ops = autoLayoutCanvas(doc);
  assert.ok(ops.length >= Object.keys(doc.nodes).length);
  const pos = {};
  for (const op of ops) {
    assert.equal(op.op, 'replace');
    assert.equal(op.value.x % 8, 0);
    assert.equal(op.value.y % 8, 0);
    const id = op.path.split('/')[2];
    pos[id] = op.value;
  }
  assert.ok(pos.owner.x < pos.sora.x);
  assert.ok(pos.sora.x < pos.taemin.x);
  assert.ok(pos.taemin.x < pos.mina.x);
  assert.ok(pos.mina.x < pos.sion.x);
  assert.ok(pos.sion.x < pos.gate.x);

  const cycleDoc = {
    nodes: {
      a: { id: 'a', kind: 'agent', position: { x: 0, y: 0 } },
      b: { id: 'b', kind: 'agent', position: { x: 0, y: 0 } },
    },
    edges: {
      e1: { id: 'e1', kind: 'data', from: { nodeId: 'a' }, to: { nodeId: 'b' } },
      e2: { id: 'e2', kind: 'data', from: { nodeId: 'b' }, to: { nodeId: 'a' } },
    },
  };
  assert.equal(autoLayoutCanvas(cycleDoc).length, 2);

  assert.match(orthogonalPath(0, 100, 200, 100), /^M 0 100 L 200 100$/);
  assert.match(orthogonalPath(0, 100, 200, 220), /^M 0 100 .* Q .* L 200 220$/);
  assert.match(orthogonalPath(300, 100, 50, 100), /^M 300 100 .* L 50 100$/);
  assert.match(mentionArcPath(100, 50, 100, 200), /^M 100 50 C /);

  assert.equal(portsCompatible({ dataType: 'spec' }, { dataType: 'spec' }), true);
  assert.equal(portsCompatible({ dataType: 'spec' }, { dataType: 'any' }), true);
  assert.equal(portsCompatible({ dataType: 'any' }, { dataType: 'diff' }), true);
  assert.equal(portsCompatible({ dataType: 'spec' }, { dataType: 'diff' }), false);
});

test('canvas-state RFC 6902 patch, inverse round-trip, test failure, and prototype safety', () => {
  const doc = {
    rev: 1,
    nodes: { a: { id: 'a', label: 'Alpha', tags: ['one'] } },
    edges: {},
  };
  const res = applyPatchLocal(doc, [
    { op: 'test', path: '/nodes/a/label', value: 'Alpha' },
    { op: 'replace', path: '/nodes/a/label', value: 'Beta' },
    { op: 'add', path: '/nodes/a/tags/-', value: 'two' },
    { op: 'copy', from: '/nodes/a/label', path: '/nodes/a/copiedLabel' },
    { op: 'move', from: '/nodes/a/copiedLabel', path: '/nodes/a/movedLabel' },
    { op: 'remove', path: '/nodes/a/movedLabel' },
  ]);
  assert.equal(res.ok, true);
  assert.equal(doc.nodes.a.label, 'Alpha');
  assert.equal(res.doc.nodes.a.label, 'Beta');
  assert.deepEqual(res.doc.nodes.a.tags, ['one', 'two']);

  const back = applyPatchLocal(res.doc, res.inversePatch);
  assert.equal(back.ok, true);
  assert.deepEqual(back.doc, doc);

  const badTest = applyPatchLocal(doc, [{ op: 'test', path: '/nodes/a/label', value: 'Nope' }]);
  assert.equal(badTest.ok, false);
  assert.equal(badTest.code, 'PATCH_TEST_FAILED');

  const badProto = applyPatchLocal(doc, [{ op: 'add', path: '/__proto__/polluted', value: true }]);
  assert.equal(badProto.ok, false);
  assert.equal(badProto.code, 'PATCH_PATH_INVALID');

  const badArr = applyPatchLocal(doc, [{ op: 'add', path: '/nodes/a/tags/', value: 'x' }]);
  assert.equal(badArr.ok, false);
});

test('createCanvasStore handles undo/redo, REV_CONFLICT, modes, port mismatch, and GildCanvasBridge RPC', async () => {
  const store = createCanvasStore(null, {});
  assert.equal(store.getState().transport, 'offline');
  assert.equal(store.getState().viewMode, 'hybrid');
  assert.ok(Object.keys(store.getState().doc.nodes).length >= 8);

  store.setViewMode('dag');
  assert.equal(store.getState().viewMode, 'dag');
  store.setViewMode('swarm');
  assert.equal(store.getState().viewMode, 'swarm');
  store.setViewMode('invalid');
  assert.equal(store.getState().viewMode, 'swarm');

  const revErr = store.applyPatch([{ op: 'replace', path: '/nodes/sora/label', value: 'X' }], { baseRev: 99 });
  assert.equal(revErr.ok, false);
  assert.equal(revErr.code, 'REV_CONFLICT');

  const ok = store.applyPatch([{ op: 'replace', path: '/nodes/sora/label', value: 'Sora v2' }], { baseRev: 1 });
  assert.equal(ok.ok, true);
  assert.equal(store.getState().doc.nodes.sora.label, 'Sora v2');
  assert.equal(store.getState().doc.rev, 2);

  store.undo();
  assert.equal(store.getState().doc.nodes.sora.label, '소라 · 설계');
  store.redo();
  assert.equal(store.getState().doc.nodes.sora.label, 'Sora v2');

  const mismatch = store.connectEdge('sora', 'out', 'mina', 'in');
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'PORT_TYPE_MISMATCH');

  const wired = store.connectEdge('haeun', 'out', 'mina', 'in');
  assert.equal(wired.ok, true);

  store.setStagedPatch({ summary: 'preview', ops: [{ op: 'replace', path: '/nodes/juno/label', value: 'Juno Ghost' }] });
  assert.equal(store.getState().doc.nodes.juno.label, '핫픽스 대기');
  store.resolveStaged('cancel');
  assert.equal(store.getState().doc.nodes.juno.label, '핫픽스 대기');

  const posted = [];
  const fakeWin = {
    GildCanvasBridge: {
      postMessage(raw) {
        const msg = JSON.parse(raw);
        posted.push(msg);
        if (msg.path === '/canvas/abc') {
          fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: msg.reqId, ok: true, data: { canvas: { id: 'abc', rev: 5, title: 'Canonical', nodes: {}, edges: {} } } }));
        } else {
          fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: msg.reqId, ok: true, data: { echoed: msg.path } }));
        }
      },
    },
  };
  const bridgeStore = createCanvasStore(null, { canvasId: 'abc' }, fakeWin);
  assert.equal(bridgeStore.getState().transport, 'bridge');
  assert.equal(bridgeStore.getState().ready, false);
  await bridgeStore.loadCanonical('abc');
  assert.equal(bridgeStore.getState().ready, true);
  assert.equal(bridgeStore.getState().doc.id, 'abc');
  assert.equal(bridgeStore.getState().doc.rev, 5);
  assert.equal(posted[0].path, '/canvas/abc');

  const emptyWin = {
    GildCanvasBridge: {
      postMessage(raw) {
        const msg = JSON.parse(raw);
        queueMicrotask(() => emptyWin.__gildCanvasReceive({ reqId: msg.reqId, ok: true, data: { items: [] } }));
      },
    },
  };
  const emptyMobile = createCanvasStore(null, {}, emptyWin);
  const emptyRes = await emptyMobile.loadCanonical();
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyMobile.getState().ready, false);
  assert.equal(emptyMobile.applyPatch([{ op: 'replace', path: '/title', value: 'blocked' }]).code, 'NOT_READY');

  const httpCalls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, req) => {
    const body = req.body ? JSON.parse(req.body) : {};
    httpCalls.push({ url, baseRev: body.baseRev });
    if (url.endsWith('/patch') && body.baseRev === 1) await new Promise((r) => setTimeout(r, 25));
    if (url.endsWith('/undo')) return { ok: true, json: async () => ({ canvas: { id: 'abc', rev: 3, title: 'a', nodes: {}, edges: {} } }) };
    return { ok: true, json: async () => ({ canvas: { id: 'abc', rev: (body.baseRev ?? 0) + 1, title: body.patch?.[0]?.value || 'x', nodes: {}, edges: {} } }) };
  };
  try {
    const httpStore = createCanvasStore({ id: 'abc', rev: 1, title: 'a', nodes: {}, edges: {} }, { apiBase: '/api/canvas' });
    httpStore.applyPatch([{ op: 'replace', path: '/title', value: 'b' }]);
    httpStore.undo();
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(httpStore.getState().doc.rev, 3);
    assert.equal(httpStore.getState().doc.title, 'a');
    httpStore.applyPatch([{ op: 'replace', path: '/title', value: 'c' }]);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(httpCalls[0].url, '/api/canvas/abc/patch');
    assert.equal(httpCalls[0].baseRev, 1);
    assert.equal(httpCalls[1].url, '/api/canvas/abc/undo');
    assert.equal(httpCalls[2].url, '/api/canvas/abc/patch');
    assert.equal(httpCalls[2].baseRev, 3);
    assert.equal(httpStore.getState().doc.rev, 4);

    let rejectSlow;
    globalThis.fetch = async (url) => {
      if (url.endsWith('/list')) return { ok: true, json: async () => ({ items: [] }) };
      return new Promise((_, reject) => { rejectSlow = () => reject(new Error('delayed fail')); });
    };
    httpStore.applyPatch([{ op: 'replace', path: '/title', value: 'will-fail' }]);
    await new Promise((r) => setTimeout(r, 5));
    const emptyReload = await httpStore.loadCanonical('');
    assert.equal(emptyReload.code, 'NO_CANVAS');
    assert.equal(httpStore.getState().ready, false);
    assert.equal(typeof rejectSlow, 'function');
    rejectSlow();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(httpStore.getState().ready, false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('studio canvas files obey <=250 pure LOC, zero external URLs, and strict DESIGN.md palette', () => {
  const files = ['canvas.html', 'canvas.css', 'canvas-avatars.js', 'canvas-demo.js', 'canvas-layout.js', 'canvas-state.js', 'canvas-diff.js', 'canvas-render.js', 'canvas-interact.js', 'canvas-chat-bridge.js'];
  for (const name of files) {
    const txt = fs.readFileSync(path.join(STUDIO_DIR, name), 'utf8');
    if (name.endsWith('.js')) {
      const pure = txt.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('//') && !l.startsWith('#') && !l.startsWith('/*') && !l.startsWith('*'));
      assert.ok(pure.length <= 250, `${name} pure LOC ${pure.length} > 250`);
      if (name === 'canvas-chat-bridge.js') {
        assert.ok(pure.length <= 180, `${name} pure LOC ${pure.length} > 180`);
      }
    }
    const urls = (txt.match(/https?:\/\/[^\s"'<>]+/g) || []).filter((u) => u !== 'http://www.w3.org/2000/svg');
    assert.deepEqual(urls, [], `${name} contains external URL(s): ${urls.join(', ')}`);
    assert.equal(/\/\/cdn\./i.test(txt), false, `${name} references a CDN`);
    const badHex = (txt.match(/#[0-9a-fA-F]{3,8}\b/g) || []).map((h) => h.toUpperCase()).filter((h) => !DESIGN_TOKENS.has(h));
    assert.deepEqual(badHex, [], `${name} contains off-palette hex token(s): ${badHex.join(', ')}`);
  }
});

test('canvas-chat-bridge delta formatting, normalization, handoff, and formatCanvasDeltaSnippet', async () => {
  assert.deepEqual(countDeltaOps(null), { addedNodes: 0, modifiedNodes: 0, removedNodes: 0, addedEdges: 0, removedEdges: 0 });
  const sampleDelta = { addedNodes: ['n1'], modifiedNodes: ['n2', 'n3'], removedNodes: [], addedEdges: ['e1'], removedEdges: [] };
  assert.equal(formatDeltaCounts(sampleDelta), '+1 nodes, ~2 nodes, +1 edges');
  assert.equal(formatDeltaCounts({}), '');

  const line1 = summarizeCanvasDelta({
    canvasId: 'flow-1',
    rev: 4,
    delta: sampleDelta,
    summary: 'added worker\nwith details',
  });
  assert.equal(line1, '[Canvas Delta] flow-1 rev=4 (+1 nodes, ~2 nodes, +1 edges) — added worker with details');

  const lineLong = summarizeCanvasDelta({
    canvasId: 'flow-1',
    rev: 5,
    summary: 'x'.repeat(300),
  });
  assert.ok(lineLong.length <= 240);
  assert.ok(lineLong.startsWith('[Canvas Delta] flow-1 rev=5 — '));

  const lineDoc = summarizeCanvasDelta({
    canvasId: 'demo',
    rev: 2,
    doc: { id: 'demo', rev: 2, nodes: { a: {}, b: {} }, edges: { e1: {} } },
  });
  assert.equal(lineDoc, '[Canvas Delta] demo rev=2 nodes=2 edges=1');

  const norm = normalizeCanvasDeltaEvent({
    canvasId: 'flow-1',
    baseRev: 3,
    rev: 4,
    delta: sampleDelta,
    source: 'ui',
    summary: 'updated graph',
  });
  assert.equal(norm.type, 'canvas.delta');
  assert.equal(norm.canvasId, 'flow-1');
  assert.equal(norm.baseRev, 3);
  assert.equal(norm.rev, 4);
  assert.equal(norm.source, 'ui');
  assert.equal(norm.formatted, '[Canvas Delta] flow-1 rev=4 (+1 nodes, ~2 nodes, +1 edges) — updated graph');
  assert.ok(Date.parse(norm.at) > 0);

  // Offline local handoff copies clipboard & dispatches CustomEvent
  const copied = [];
  const events = [];
  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  const fakeEnv = {
    CustomEvent: FakeCustomEvent,
    navigator: { clipboard: { writeText: async (t) => { copied.push(t); } } },
    dispatchEvent: (ev) => { events.push(ev); return true; },
  };
  const offlineStore = createCanvasStore({ id: 'flow-local', rev: 7, nodes: { a: {} }, edges: {} }, {});
  const localRes = await sendCanvasDeltaToChat(offlineStore, { summary: 'local check', closeAfterSend: true }, fakeEnv);
  assert.equal(localRes.ok, true);
  assert.equal(localRes.delivered, 'local');
  assert.equal(localRes.formatted, '[Canvas Delta] flow-local rev=7 nodes=1 edges=0 — local check');
  assert.deepEqual(copied, [localRes.formatted]);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'gild:canvas-delta');
  assert.equal(events[0].detail.closeAfterSend, true);

  // Online RPC handoff
  const rpcCalls = [];
  const onlineStore = {
    getState: () => ({ transport: 'http', doc: { id: 'flow-rpc', rev: 9, nodes: {}, edges: {} } }),
    rpc: async (method, reqPath, body) => { rpcCalls.push({ method, reqPath, body }); return { ok: true }; },
  };
  const rpcRes = await sendCanvasDeltaToChat(onlineStore, { delta: sampleDelta, summary: 'rpc push', closeAfterSend: true }, fakeEnv);
  assert.equal(rpcRes.ok, true);
  assert.equal(rpcRes.delivered, 'rpc');
  assert.equal(rpcCalls[0].method, 'POST');
  assert.equal(rpcCalls[0].reqPath, '/canvas/flow-rpc/send-to-chat');
  assert.equal(rpcCalls[0].body.summary, 'rpc push');
  assert.equal(rpcCalls[0].body.closeAfterSend, true);
  assert.equal(rpcCalls[0].body.formatted, undefined);

  // RPC error falls back cleanly to local delivery
  const errStore = {
    getState: () => ({ transport: 'http', doc: { id: 'flow-err', rev: 2, nodes: {}, edges: {} } }),
    rpc: async () => { throw new Error('network down'); },
  };
  const fbRes = await sendCanvasDeltaToChat(errStore, { summary: 'fallback' }, fakeEnv);
  assert.equal(fbRes.ok, true);
  assert.equal(fbRes.delivered, 'local');

  // formatCanvasDeltaSnippet handles normalized events & raw studio results without prefix duplication
  assert.equal(formatCanvasDeltaSnippet(norm), norm.formatted);
  assert.equal(
    formatCanvasDeltaSnippet({ canvasId: 'demo', summary: 'updated agent_main', delta: { modifiedNodes: ['agent_main'] } }),
    '[Canvas Delta] demo (~1 nodes) — updated agent_main',
  );
  assert.equal(
    formatCanvasDeltaSnippet({ canvasId: 'demo', rev: 3, summary: '[Canvas Delta] demo rev=3', delta: { addedNodes: ['n1'] } }),
    '[Canvas Delta] demo rev=3 (+1 nodes)',
  );
});
