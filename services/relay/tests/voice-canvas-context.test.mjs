import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createCanvasEventBus, createCanvasStore } from '../server/canvas-store.mjs';
import { createRouter } from '../server/routes.mjs';
import { startHostAgyLiveSession } from '../server/voice-host-audio.mjs';
import {
  GEMINI_LIVE_TOOLS,
  attachVoiceLiveUpgrade,
  executeLiveToolCall,
} from '../server/voice-live-ws.mjs';
import {
  buildVoiceBridgeDirective,
  formatCanvasSelectionLines,
  normalizeCanvasSelectionContext,
} from '../server/voice-protocol.mjs';
import { createWsFrameParser, encodeWsFrame } from '../server/ws-codec.mjs';
import {
  buildVoiceBridgeDirective as buildDesktopVoiceBridgeDirective,
  formatCanvasSelectionLines as formatDesktopCanvasSelectionLines,
} from '../../../apps/desktop/mods/chat-layout/lib/voice-bridge-directive.js';
import { buildVoiceHandoffPlan } from '../../../apps/desktop/mods/chat-layout/lib/voice-call.js';
import { startOrToggleCallMode } from '../../../apps/desktop/mods/chat-layout/lib/voice-call-actions.js';

const sha256File = async (filePath) => {
  const buf = await fs.readFile(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
};

const connectRawWs = ({ port, reqPath, headers = {} }) => new Promise((resolve, reject) => {
  const key = crypto.randomBytes(16).toString('base64');
  const sock = net.createConnection({ host: '127.0.0.1', port });
  let headBuf = Buffer.alloc(0);
  let upgraded = false;
  const frames = [];
  const waiters = [];
  const parse = createWsFrameParser((opcode, payload) => {
    const item = { opcode, payload };
    if (waiters.length) waiters.shift()(item);
    else frames.push(item);
  });

  sock.on('connect', () => {
    const hdrLines = [
      `GET ${reqPath} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${key}`,
      'Sec-WebSocket-Version: 13',
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      '', '',
    ];
    sock.write(hdrLines.join('\r\n'));
  });
  sock.on('data', (chunk) => {
    if (upgraded) { parse(chunk); return; }
    headBuf = Buffer.concat([headBuf, chunk]);
    const idx = headBuf.indexOf('\r\n\r\n');
    if (idx < 0) return;
    const headStr = headBuf.subarray(0, idx).toString('utf8');
    const rest = headBuf.subarray(idx + 4);
    const statusMatch = /^HTTP\/1\.1\s+(\d+)/.exec(headStr);
    const status = statusMatch ? Number(statusMatch[1]) : 0;
    if (status !== 101) {
      sock.destroy();
      resolve({ status, headStr });
      return;
    }
    upgraded = true;
    if (rest.length) parse(rest);
    resolve({
      status: 101,
      socket: sock,
      sendJson: (obj) => sock.write(encodeWsFrame(JSON.stringify(obj), 0x1, true)),
      nextFrame: (ms = 3000) => new Promise((res, rej) => {
        if (frames.length) return res(frames.shift());
        const t = setTimeout(() => rej(new Error('WS frame timeout')), ms);
        waiters.push((it) => { clearTimeout(t); res(it); });
      }),
      close: () => {
        try { sock.write(encodeWsFrame(Buffer.alloc(0), 0x8, true)); } catch {}
        try { sock.destroy(); } catch {}
      },
    });
  });
  sock.on('error', reject);
});

class MockGeminiUpstream extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
    this.readyState = 1;
    this.sent = [];
    this.closed = false;
    setImmediate(() => this.dispatchEvent(new Event('open')));
  }
  send(raw) {
    const parsed = JSON.parse(raw);
    this.sent.push(parsed);
    if (parsed.setup) {
      setImmediate(() => this.emitJson({ setupComplete: {} }));
    }
  }
  emitJson(obj) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(obj) }));
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
}

class MockHostAudioProc extends EventEmitter {
  constructor() {
    super();
    this.stdin = new PassThrough();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.killed = false;
  }
  kill() {
    this.killed = true;
    this.emit('exit', 0);
  }
}

const waitFor = async (predicate, timeoutMs = 4000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('waitFor timeout');
};

test('H-08 / QA-08: real voice live WS + stage_canvas_patch enforces stageOnly=true, leaves canonical canvas 0-byte unchanged, creates staged file, and emits canvas.staged', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-voice-canvas-e2e-'));
  const dataDir = path.join(tmpDir, 'data');
  await fs.mkdir(dataDir, { recursive: true });

  const canvasEvents = createCanvasEventBus();
  const canvasStore = createCanvasStore({
    allowedRoots: [tmpDir],
    defaultCwd: tmpDir,
    eventBus: canvasEvents,
  });

  // 1. Seed canonical canvas `voice-demo` and record canonical SHA-256
  const created = await canvasStore.create({
    id: 'voice-demo',
    title: 'Voice Demo',
    template: 'default',
    cwd: tmpDir,
  });
  assert.equal(created.canvas.id, 'voice-demo');
  assert.equal(created.canvas.rev, 0);
  const canonicalPath = path.join(tmpDir, '.omo', 'canvas', 'voice-demo.json');
  const canonicalShaBefore = await sha256File(canonicalPath);

  const emittedEvents = [];
  const unsub = canvasEvents.subscribe((evt) => emittedEvents.push(evt));
  t.after(() => unsub());

  const mockBridge = {
    async readScreen() { return 'READY'; },
    async sendText() { return { code: 0 }; },
    async sendKeys() { return { code: 0 }; },
    async listTerminals() { return []; },
  };
  let lastUpstream = null;

  const router = createRouter({
    bridge: mockBridge,
    dataDir,
    authToken: 'voice-canvas-tok',
    canvasStore,
    canvasEvents,
    canvasAllowedRoots: [tmpDir],
  });
  const server = http.createServer(router);
  attachVoiceLiveUpgrade(server, {
    dataDir,
    authToken: 'voice-canvas-tok',
    bridge: mockBridge,
    canvasStore,
    canvasEvents,
    initialCanvasSelection: {
      canvasId: 'voice-demo',
      selectedNodeIds: ['trig_start'],
      selectedEdgeIds: [],
      cwd: tmpDir,
    },
    env: {
      GEMINI_API_KEY: 'test-key-canvas',
      GILD_GEMINI_LIVE_MODEL: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
    },
    upstreamFactory: (url) => {
      lastUpstream = new MockGeminiUpstream(url);
      return lastUpstream;
    },
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let activeWs = null;
  t.after(async () => {
    try { activeWs?.close(); } catch {}
    try { server.closeAllConnections?.(); } catch {}
    await new Promise((r) => server.close(r));
    await fs.rm(tmpDir, { recursive: true, force: true });
  });
  const { port } = server.address();

  // Verify tool declaration in GEMINI_LIVE_TOOLS
  const stageDecl = GEMINI_LIVE_TOOLS[0].functionDeclarations.find((d) => d.name === 'stage_canvas_patch');
  assert.ok(stageDecl);
  assert.ok(stageDecl.parameters.properties.canvasId);
  assert.ok(stageDecl.parameters.properties.baseRev);
  assert.ok(stageDecl.parameters.properties.ops);
  assert.ok(stageDecl.parameters.properties.summary);
  assert.ok(stageDecl.parameters.properties.stageOnly);

  // 2. Connect real WS, verify setup includes initial canvas selection, then send live canvas_selection update
  const ws = await connectRawWs({
    port,
    reqPath: '/api/voice/ws?mode=gemini&address=t1&lang=ko-KR',
    headers: { Authorization: 'Bearer voice-canvas-tok' },
  });
  activeWs = ws;
  assert.equal(ws.status, 101);

  const readyMsg = JSON.parse((await ws.nextFrame()).payload.toString('utf8'));
  assert.equal(readyMsg.type, 'ready');
  assert.equal(readyMsg.mode, 'gemini');
  assert.match(readyMsg.voiceSessionId, /^voice-[0-9a-f]+$/);

  const setupPrompt = lastUpstream.sent[0].setup.systemInstruction.parts[0].text;
  assert.match(setupPrompt, /\[Canvas Selection Context\]/);
  assert.match(setupPrompt, /Canvas: voice-demo/);
  assert.match(setupPrompt, /Selected Nodes: trig_start/);
  assert.match(setupPrompt, /stage_canvas_patch/);

  ws.sendJson({
    type: 'canvas_selection',
    canvasId: 'voice-demo',
    selectedNodeIds: ['agent_main'],
    selectedEdgeIds: ['e_start_main'],
    cwd: tmpDir,
  });

  const selUpdate = await waitFor(() =>
    lastUpstream.sent.find((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('[Canvas Selection Updated]'))
  );
  assert.equal(selUpdate.clientContent.turnComplete, false);
  const selUpdateText = selUpdate.clientContent.turns[0].parts[0].text;
  assert.match(selUpdateText, /Canvas: voice-demo/);
  assert.match(selUpdateText, /Selected Nodes: agent_main/);
  assert.match(selUpdateText, /Selected Edges: e_start_main/);

  // 2b. Production selection wiring: POST /api/canvas/selection updates matching workspace voice session
  //     and does NOT leak selections from unrelated workspaces/sessions
  const postForeign = await fetch(`http://127.0.0.1:${port}/api/canvas/selection`, {
    method: 'POST',
    headers: { Authorization: 'Bearer voice-canvas-tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ canvasId: 'other-flow', selectedNodeIds: ['secret_node'], selectedEdgeIds: [], cwd: '/tmp/other-workspace' }),
  });
  assert.equal(postForeign.status, 200);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(
    lastUpstream.sent.some((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('secret_node')),
    false,
    'foreign workspace selection must not leak into active voice session',
  );

  const postSel = await fetch(`http://127.0.0.1:${port}/api/canvas/selection`, {
    method: 'POST',
    headers: { Authorization: 'Bearer voice-canvas-tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ canvasId: 'voice-demo', selectedNodeIds: ['trig_start', 'agent_main'], selectedEdgeIds: [], cwd: tmpDir }),
  });
  assert.equal(postSel.status, 200);
  const postSelJson = await postSel.json();
  assert.deepEqual(postSelJson.selection.selectedNodeIds, ['trig_start', 'agent_main']);
  const busUpdate = await waitFor(() =>
    lastUpstream.sent.find((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('Selected Nodes: trig_start, agent_main'))
  );
  assert.ok(busUpdate);
  const getSel = await (await fetch(`http://127.0.0.1:${port}/api/canvas/selection?cwd=${encodeURIComponent(tmpDir)}`, {
    headers: { Authorization: 'Bearer voice-canvas-tok' },
  })).json();
  assert.deepEqual(getSel.selection.selectedNodeIds, ['trig_start', 'agent_main']);
  const getUnrelated = await (await fetch(`http://127.0.0.1:${port}/api/canvas/selection?cwd=${encodeURIComponent('/tmp/missing-ws')}`, {
    headers: { Authorization: 'Bearer voice-canvas-tok' },
  })).json();
  assert.equal(getUnrelated.selection, null);

  // Strict scope isolation: identical canvasId in foreign workspace & foreign sessionId in same workspace never cross scopes
  const sameCidOtherWs = await (await fetch(`http://127.0.0.1:${port}/api/canvas/selection?cwd=${encodeURIComponent('/tmp/missing-ws')}&canvasId=voice-demo`, {
    headers: { Authorization: 'Bearer voice-canvas-tok' },
  })).json();
  assert.equal(sameCidOtherWs.selection, null);
  await fetch(`http://127.0.0.1:${port}/api/canvas/selection`, {
    method: 'POST',
    headers: { Authorization: 'Bearer voice-canvas-tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ canvasId: 'voice-demo', selectedNodeIds: ['private_sess_node'], cwd: tmpDir, sessionId: 'other-voice-sess' }),
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(
    lastUpstream.sent.some((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('private_sess_node')),
    false,
    'foreign sessionId selection in same cwd must not leak into active voice session',
  );

  // Bound canvasId protection: different canvas in same cwd must not replace explicitly bound canvas
  await fetch(`http://127.0.0.1:${port}/api/canvas/selection`, {
    method: 'POST',
    headers: { Authorization: 'Bearer voice-canvas-tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ canvasId: 'sibling-canvas', selectedNodeIds: ['sibling_node'], cwd: tmpDir }),
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(
    lastUpstream.sent.some((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('sibling_node')),
    false,
    'sibling canvas in same cwd must not hijack explicitly bound canvasId',
  );

  // 3. Simulate Gemini Live toolCall attempting stageOnly: false & source: 'ui' (must be forced to stageOnly: true, source: 'voice')
  lastUpstream.emitJson({
    toolCall: {
      functionCalls: [
        {
          id: 'call-canvas-1',
          name: 'stage_canvas_patch',
          args: {
            canvasId: 'voice-demo',
            baseRev: 0,
            ops: [{ op: 'replace', path: '/nodes/agent_main/label', value: 'Voice Staged Agent' }],
            stageOnly: false,
            source: 'ui',
            summary: 'voice rename',
          },
        },
      ],
    },
  });

  const toolNotice = JSON.parse((await ws.nextFrame()).payload.toString('utf8'));
  assert.equal(toolNotice.type, 'tool_call');
  assert.equal(toolNotice.name, 'stage_canvas_patch');

  const toolRespMsg = await waitFor(() => lastUpstream.sent.find((m) => m.toolResponse));
  const fnResp = toolRespMsg.toolResponse.functionResponses[0];
  assert.equal(fnResp.id, 'call-canvas-1');
  assert.equal(fnResp.name, 'stage_canvas_patch');
  const res = fnResp.response;
  assert.equal(res.ok, true);
  assert.equal(res.stageOnly, true);
  assert.equal(res.source, 'voice');
  assert.equal(res.sessionId, readyMsg.voiceSessionId);
  assert.equal(res.canvasRev, 0);
  assert.ok(res.staged?.stagedId);
  assert.deepEqual(res.delta?.modifiedNodes, ['agent_main']);

  // Canonical file MUST be 100% unchanged (0 bytes mutated)
  const canonicalShaAfter = await sha256File(canonicalPath);
  assert.equal(canonicalShaAfter, canonicalShaBefore);

  // Staged file MUST exist on disk at .omo/canvas/.staged/voice-demo.<sessionId>.json
  const stagedPath = path.join(tmpDir, '.omo', 'canvas', '.staged', `voice-demo.${readyMsg.voiceSessionId}.json`);
  const stagedRaw = JSON.parse(await fs.readFile(stagedPath, 'utf8'));
  assert.equal(stagedRaw.stagedId, res.staged.stagedId);
  assert.equal(stagedRaw.source, 'voice');
  assert.equal(stagedRaw.sessionId, readyMsg.voiceSessionId);
  assert.equal(stagedRaw.preview.nodes.agent_main.label, 'Voice Staged Agent');

  // canvas.staged SSE event MUST be emitted on canvasEvents
  const stagedEvt = emittedEvents.find((e) => e.type === 'canvas.staged');
  assert.ok(stagedEvt);
  assert.equal(stagedEvt.canvasId, 'voice-demo');
  assert.equal(stagedEvt.source, 'voice');
  assert.equal(stagedEvt.sessionId, readyMsg.voiceSessionId);
  assert.equal(stagedEvt.staged?.stagedId, res.staged.stagedId);
});

test('executeLiveToolCall: validates baseRev/ops/canvasId, uses canvasSelection fallbacks, and enforces voice staging boundary', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-voice-tool-unit-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const canvasEvents = createCanvasEventBus();
  const canvasStore = createCanvasStore({ allowedRoots: [tmpDir], defaultCwd: tmpDir, eventBus: canvasEvents });
  await canvasStore.create({ id: 'fallback-flow', title: 'Fallback Flow', template: 'default', cwd: tmpDir });
  const canonicalPath = path.join(tmpDir, '.omo', 'canvas', 'fallback-flow.json');
  const shaBefore = await sha256File(canonicalPath);

  // Invalid baseRev rejected cleanly
  for (const badRev of [-1, 1.5, '0', true, null, undefined]) {
    const out = await executeLiveToolCall(
      { name: 'stage_canvas_patch', args: { canvasId: 'fallback-flow', baseRev: badRev, ops: [] } },
      { canvasStore, canvasEvents, voiceSessionId: 'voice-fixed1' },
    );
    assert.equal(out.ok, false);
    assert.equal(out.code, 'INVALID_SCHEMA');
  }

  // Non-array ops rejected cleanly
  const badOps = await executeLiveToolCall(
    { name: 'stage_canvas_patch', args: { canvasId: 'fallback-flow', baseRev: 0, ops: { op: 'replace' } } },
    { canvasStore, canvasEvents, voiceSessionId: 'voice-fixed1' },
  );
  assert.equal(badOps.ok, false);
  assert.equal(badOps.code, 'INVALID_SCHEMA');

  // Path traversal canvasId rejected cleanly
  const travId = await executeLiveToolCall(
    { name: 'stage_canvas_patch', args: { canvasId: '../escape', baseRev: 0, ops: [] } },
    { canvasStore, canvasEvents, voiceSessionId: 'voice-fixed1' },
  );
  assert.equal(travId.ok, false);
  assert.equal(travId.code, 'INVALID_ID');

  // Falls back to canvasSelection.canvasId & canvasSelection.cwd and overrides stageOnly/source/sessionId
  const okRes = await executeLiveToolCall(
    {
      name: 'stage_canvas_patch',
      args: {
        baseRev: 0,
        ops: [{ op: 'replace', path: '/nodes/agent_main/label', value: 'Fallback Staged' }],
        stageOnly: false,
        source: 'ui',
        sessionId: 'spoofed-session',
        summary: 'fallback rename',
      },
    },
    {
      canvasStore,
      canvasEvents,
      canvasSelection: { canvasId: 'fallback-flow', selectedNodeIds: ['agent_main'], cwd: tmpDir },
      voiceSessionId: 'voice-bound99',
    },
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.stageOnly, true);
  assert.equal(okRes.source, 'voice');
  assert.equal(okRes.sessionId, 'voice-bound99');
  assert.equal(await sha256File(canonicalPath), shaBefore);
});

test('voice-protocol: normalizeCanvasSelectionContext rejects traversal/control chars, bounds lengths, and localizes directives', () => {
  assert.equal(normalizeCanvasSelectionContext(null), null);
  assert.equal(normalizeCanvasSelectionContext({}), null);
  assert.equal(normalizeCanvasSelectionContext({ canvasId: '../secret' }), null);
  assert.equal(normalizeCanvasSelectionContext({ canvasId: 'foo/bar' }), null);
  assert.equal(normalizeCanvasSelectionContext({ canvasId: 'foo\\bar' }), null);
  assert.equal(normalizeCanvasSelectionContext({ canvasId: 'bad\nid' }), null);
  assert.equal(normalizeCanvasSelectionContext({ canvasId: 'bad\x00id' }), null);

  const manyIds = Array.from({ length: 24 }, (_, i) => `node_${i}_${'x'.repeat(80)}`);
  const norm = normalizeCanvasSelectionContext({
    canvasId: 'c'.repeat(90),
    selectedNodeIds: [...manyIds, 'node_0_' + 'x'.repeat(80)],
    selectedEdgeIds: ['e1\nline2', 'e1 line2', 'e2'],
    cwd: `/workspace/${'a'.repeat(300)}\nignored`,
  });
  assert.ok(norm);
  assert.equal(norm.canvasId.length, 64);
  assert.equal(norm.selectedNodeIds.length, 16);
  assert.ok(norm.selectedNodeIds.every((id) => id.length <= 64));
  assert.deepEqual(norm.selectedEdgeIds, ['e1 line2', 'e2']);
  assert.equal(norm.cwd.length, 260);
  assert.equal(norm.cwd.includes('\n'), false);

  const sel = { canvasId: 'voice-demo', selectedNodeIds: ['agent_main'], selectedEdgeIds: ['e_start_main'] };
  const koDir = buildVoiceBridgeDirective('t1', { lang: 'ko-KR', canvasSelection: sel });
  assert.match(koDir, /\[Canvas Selection Context\]/);
  assert.match(koDir, /Canvas: voice-demo/);
  assert.match(koDir, /Selected Nodes: agent_main/);
  assert.match(koDir, /Selected Edges: e_start_main/);
  assert.match(koDir, /stage_canvas_patch/);

  const enLines = formatCanvasSelectionLines(sel, 'en-US').join('\n');
  assert.match(enLines, /MUST be staged as preview diffs via stage_canvas_patch/);

  const jaLines = formatCanvasSelectionLines(sel, 'ja-JP').join('\n');
  assert.match(jaLines, /stage_canvas_patch でプレビュー差分/);
});

test('voice-host-audio: startHostAgyLiveSession embeds canvasSelection in bridge directive and forwards live canvas_selection updates', async (t) => {
  const sentTexts = [];
  const emittedJson = [];
  let hostProc = null;

  const mockBridge = {
    async sendText(addr, text) {
      sentTexts.push({ addr, text });
      return { code: 0 };
    },
    async sendKeys() { return { code: 0 }; },
    async readScreen(addr) {
      if (addr === 't1') return 'Stopped voice chat: live voice needs the in-process language server';
      return 'Antigravity › ● Live 00:01 · listening';
    },
  };
  const mockExec = async (_bin, args) => {
    if (args[0] === 'run') return { code: 0, stdout: JSON.stringify({ address: 't-bridge' }), stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };

  const session = startHostAgyLiveSession({
    address: 't1',
    lang: 'en-US',
    bridge: mockBridge,
    canvasSelection: { canvasId: 'voice-demo', selectedNodeIds: ['trig_start'], selectedEdgeIds: [] },
    execFn: mockExec,
    spawnAudio: () => { hostProc = new MockHostAudioProc(); return hostProc; },
    sendJson: (obj) => emittedJson.push(obj),
    sendBinary: () => {},
    voiceCheckDelayMs: 5,
  });
  t.after(() => session.close());

  await waitFor(() => hostProc);
  hostProc.stderr.write(`${JSON.stringify({ type: 'audio_ready', backend: 'pipewire-pulse' })}\n`);
  await waitFor(() => emittedJson.find((m) => m.type === 'ready'));

  const bridgeDir = sentTexts.find((s) => s.addr === 't-bridge' && s.text.includes('[Gild Voice Call Bridge Active]'));
  assert.ok(bridgeDir);
  assert.match(bridgeDir.text, /\[Canvas Selection Context\]/);
  assert.match(bridgeDir.text, /Canvas: voice-demo/);
  assert.match(bridgeDir.text, /Selected Nodes: trig_start/);

  await session.handleControl({
    type: 'canvas_selection',
    canvasId: 'voice-demo',
    selectedNodeIds: ['agent_main'],
    selectedEdgeIds: ['e_start_main'],
  });
  const updateSend = sentTexts.find((s) => s.addr === 't-bridge' && s.text.includes('[Canvas Selection Updated]'));
  assert.ok(updateSend);
  assert.match(updateSend.text, /Selected Nodes: agent_main/);
  assert.match(updateSend.text, /Selected Edges: e_start_main/);

  // Host AGY retarget clears prior target's canvas selection so t2 bridge directive does not leak t1's canvas
  await session.handleControl({ type: 'set_target', address: 't2' });
  const retargetSend = sentTexts.find((s) => s.addr === 't-bridge' && s.text.includes('t2'));
  assert.ok(retargetSend);
  assert.equal(retargetSend.text.includes('voice-demo'), false);
  assert.equal(retargetSend.text.includes('agent_main'), false);
});

test('desktop voice-bridge-directive + voice-call + voice-call-actions include canvasSelection context', async () => {
  const sel = { canvasId: 'desktop-flow', selectedNodeIds: ['agent_main'], selectedEdgeIds: ['e_start_main'] };
  const target = { address: 't5', name: 'Codex', spaceName: 'proj-c', state: 'live', agent: 'codex' };
  const localAgy = { address: 't1', name: 'Antigravity', spaceName: 'proj-a', state: 'live', agent: 'antigravity' };

  const enLines = formatDesktopCanvasSelectionLines(sel, 'en-US').join('\n');
  assert.match(enLines, /Canvas: desktop-flow/);
  assert.match(enLines, /stage_canvas_patch/);

  const dir = buildDesktopVoiceBridgeDirective(target, { locale: 'ko-KR', canvasSelection: sel });
  assert.match(dir, /\[Canvas Selection Context\]/);
  assert.match(dir, /Canvas: desktop-flow/);
  assert.match(dir, /Selected Nodes: agent_main/);

  const plan = buildVoiceHandoffPlan(null, target, 'generic', {
    liveTerminals: [localAgy, target],
    canvasSelection: sel,
    locale: 'en-US',
  });
  assert.match(plan.bridgeDirective, /Canvas: desktop-flow/);
  assert.match(plan.bridgeDirective, /Selected Nodes: agent_main/);

  // voice-call-actions forwards deps.shared('canvas_selection')
  const store = new Map([['canvas_selection', sel]]);
  const hcCalls = [];
  const pending = [];
  const cx = {
    notify() {},
    async sleep() {},
    spawn(fn) { pending.push(Promise.resolve().then(() => fn(cx))); },
    async flush() { while (pending.length) await pending.shift(); },
  };
  const deps = {
    checking: () => false,
    shared: (k) => store.get(k),
    setShared: (k, v) => store.set(k, v),
    terminals: () => [localAgy, target],
    notify() {},
    hc: async (args) => { hcCalls.push(args); return { code: 0, stdout: '● Live 00:01 · listening', stderr: '' }; },
  };
  startOrToggleCallMode({ transcripts: new Map(), refreshTranscript() {} }, target, 'generic', cx, deps);
  await cx.flush();
  assert.equal(
    hcCalls.some((c) => c[0] === 'send' && /Canvas: desktop-flow/.test(c.at(-1)) && /stage_canvas_patch/.test(c.at(-1))),
    true,
  );

  // voice-call-actions live-reads <cwd>/.omo/canvas/.selection.json while Studio remains open
  const liveTarget = { ...target, cwd: '/workspace/live-proj' };
  const liveHcCalls = [];
  const livePending = [];
  const liveCx = {
    notify() {},
    async sleep() {},
    spawn(fn) { livePending.push(Promise.resolve().then(() => fn(liveCx))); },
    async flush() { while (livePending.length) await livePending.shift(); },
  };
  const liveStore = new Map();
  const liveDeps = {
    checking: () => false,
    shared: (k) => liveStore.get(k),
    setShared: (k, v) => liveStore.set(k, v),
    terminals: () => [localAgy, liveTarget],
    notify() {},
    readTextFile: async (fp) => (
      fp === '/workspace/live-proj/.omo/canvas/.selection.json'
        ? JSON.stringify({ canvasId: 'open-studio-flow', selectedNodeIds: ['live_node_9'], selectedEdgeIds: ['e9'], cwd: '/workspace/live-proj' })
        : null
    ),
    hc: async (args) => { liveHcCalls.push(args); return { code: 0, stdout: '● Live 00:01 · listening', stderr: '' }; },
  };
  startOrToggleCallMode({ transcripts: new Map(), refreshTranscript() {} }, liveTarget, 'generic', liveCx, liveDeps);
  await liveCx.flush();
  assert.equal(
    liveHcCalls.some((c) => c[0] === 'send' && /Canvas: open-studio-flow/.test(c.at(-1)) && /Selected Nodes: live_node_9/.test(c.at(-1))),
    true,
  );
  assert.equal(liveStore.get('canvas_selection')?.canvasId, 'open-studio-flow');

  // Workspace isolation on Desktop: workspace B without a selection file must NOT receive workspace A's cached selection
  const otherWsTarget = { ...target, address: 't9', cwd: '/workspace/other-proj' };
  const otherHcCalls = [];
  const otherPending = [];
  const otherCx = {
    notify() {},
    async sleep() {},
    spawn(fn) { otherPending.push(Promise.resolve().then(() => fn(otherCx))); },
    async flush() { while (otherPending.length) await otherPending.shift(); },
  };
  const otherDeps = {
    checking: () => false,
    shared: (k) => liveStore.get(k), // still holds workspace A's open-studio-flow selection!
    setShared: (k, v) => liveStore.set(k, v),
    terminals: () => [localAgy, otherWsTarget],
    notify() {},
    readTextFile: async () => null,
    hc: async (args) => { otherHcCalls.push(args); return { code: 0, stdout: '● Live 00:01 · listening', stderr: '' }; },
  };
  startOrToggleCallMode({ transcripts: new Map(), refreshTranscript() {} }, otherWsTarget, 'generic', otherCx, otherDeps);
  await otherCx.flush();
  assert.equal(
    otherHcCalls.some((c) => c[0] === 'send' && /open-studio-flow/.test(c.at(-1))),
    false,
    'workspace B without selection file must not inherit workspace A cached selection',
  );
});
