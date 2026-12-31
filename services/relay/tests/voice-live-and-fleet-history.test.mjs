import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createRouter } from '../server/routes.mjs';
import { buildResumeArgv, createSessionHistoryHelper } from '../server/session-history.mjs';
import { attachVoiceLiveUpgrade } from '../server/voice-live-ws.mjs';
import { createWsFrameParser, encodeWsFrame } from '../server/ws-codec.mjs';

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
      sendBinary: (buf) => sock.write(encodeWsFrame(buf, 0x2, true)),
      nextFrame: (ms = 2500) => new Promise((res, rej) => {
        if (frames.length) return res(frames.shift());
        const t = setTimeout(() => rej(new Error('WS frame timeout')), ms);
        waiters.push((it) => { clearTimeout(t); res(it); });
      }),
      close: () => { try { sock.write(encodeWsFrame(Buffer.alloc(0), 0x8, true)); sock.end(); } catch {} },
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
    this.written = [];
    this.stdin.on('data', (chunk) => this.written.push(chunk));
  }
  kill() {
    this.killed = true;
    this.emit('exit', 0);
  }
}

test('voice-live-ws: rejects unauthorized, runs Gemini Live duplex + barge-in + tool bridge, and Host AGY F6/Escape duplex', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-voice-ws-'));
  const sentKeys = [];
  const sentTexts = [];
  const mockBridge = {
    async readScreen(addr) {
      if (sentTexts.some((x) => x.addr === addr && x.text === '/voice live')) return '● Live 00:01 · listening';
      return `Working on ${addr}\nTests green 12/12`;
    },
    async sendText(addr, text) { sentTexts.push({ addr, text }); return { code: 0 }; },
    async sendKeys(addr, keys) { sentKeys.push({ addr, keys }); return { code: 0 }; },
  };
  let lastUpstream = null;
  let lastHostProc = null;

  const router = createRouter({ bridge: mockBridge, dataDir: tmpDir, authToken: 'secret-tok' });
  const server = http.createServer(router);
  attachVoiceLiveUpgrade(server, {
    dataDir: tmpDir,
    authToken: 'secret-tok',
    bridge: mockBridge,
    env: { GEMINI_API_KEY: 'test-key-123', GILD_GEMINI_LIVE_MODEL: 'models/gemini-2.5-flash-native-audio-preview-12-2025' },
    upstreamFactory: (url) => { lastUpstream = new MockGeminiUpstream(url); return lastUpstream; },
    spawnHostAudio: () => { lastHostProc = new MockHostAudioProc(); return lastHostProc; },
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    // 1. Unauthorized rejected with 401
    const unauth = await connectRawWs({ port, reqPath: '/api/voice/ws?mode=gemini&address=t1' });
    assert.equal(unauth.status, 401);

    // 2. Mode A: Gemini Live full-duplex + barge-in + tools + session context grounding
    const ws = await connectRawWs({
      port,
      reqPath: '/api/voice/ws?mode=gemini&address=workstation-a/t7&lang=ko-KR',
      headers: { Authorization: 'Bearer secret-tok' },
    });
    assert.equal(ws.status, 101);
    const readyFrame = await ws.nextFrame();
    const readyMsg = JSON.parse(readyFrame.payload.toString('utf8'));
    assert.equal(readyMsg.type, 'ready');
    assert.equal(readyMsg.mode, 'gemini');
    assert.ok(lastUpstream.url.includes('/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?'));
    const sysPrompt = lastUpstream.sent[0].setup.systemInstruction.parts[0].text;
    assert.match(sysPrompt, /SESSION GROUNDING/);
    assert.match(sysPrompt, /CONTINUOUS Q&A RESPONSE/);
    assert.match(sysPrompt, /Tests green 12\/12/);
    const readStatusTool = lastUpstream.sent[0].setup.tools[0].functionDeclarations.find((d) => d.name === 'read_session_status');
    assert.ok(readStatusTool);
    assert.equal(readStatusTool.parameters, undefined);
    assert.equal(lastUpstream.sent[0].setup.realtimeInputConfig.activityHandling, 'START_OF_ACTIVITY_INTERRUPTS');

    // Client context_update: silent background sync (turnComplete=false) AND proactive Q&A reply notify (turnComplete=true)
    ws.sendJson({ type: 'context_update', context: 'Agent finished build #42 successfully' });
    ws.sendJson({ type: 'context_update', context: 'Pending Prompt: 배포 진행할까요?', notify: true });
    await new Promise((r) => setTimeout(r, 40));
    const ctxMsg = lastUpstream.sent.find((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('Agent finished build #42'));
    assert.ok(ctxMsg);
    assert.equal(ctxMsg.clientContent.turnComplete, false);
    const notifyMsg = lastUpstream.sent.find((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('배포 진행할까요?'));
    assert.ok(notifyMsg);
    assert.equal(notifyMsg.clientContent.turnComplete, true);

    // Client PCM16 -> Gemini realtimeInput.audio
    const micPcm = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    ws.sendBinary(micPcm);
    await new Promise((r) => setTimeout(r, 40));
    const audioMsg = lastUpstream.sent.find((m) => m.realtimeInput?.audio);
    assert.ok(audioMsg);
    assert.equal(audioMsg.realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
    assert.equal(audioMsg.realtimeInput.audio.data, micPcm.toString('base64'));

    // Gemini PCM24 audio -> client binary frame
    const spkPcm = Buffer.from([9, 10, 11, 12]);
    lastUpstream.emitJson({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: spkPcm.toString('base64') } }] },
      },
    });
    const spkFrame = await ws.nextFrame();
    assert.equal(spkFrame.opcode, 0x2);
    assert.deepEqual(spkFrame.payload, spkPcm);

    // Gemini server-side barge-in -> immediate interrupted event
    lastUpstream.emitJson({ serverContent: { interrupted: true } });
    const intFrame = await ws.nextFrame();
    assert.equal(JSON.parse(intFrame.payload.toString('utf8')).type, 'interrupted');

    // Gemini tool call -> executes against bridge & returns toolResponse
    lastUpstream.emitJson({
      toolCall: {
        functionCalls: [
          { id: 'call-1', name: 'send_to_session', args: { message: '테스트 돌려줘' } },
        ],
      },
    });
    const toolFrame = await ws.nextFrame();
    assert.equal(JSON.parse(toolFrame.payload.toString('utf8')).type, 'tool_call');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(sentTexts.length, 1);
    assert.equal(sentTexts[0].addr, 'workstation-a/t7');
    assert.equal(sentTexts[0].text, '테스트 돌려줘');
    const toolResp = lastUpstream.sent.find((m) => m.toolResponse);
    assert.ok(toolResp);
    assert.equal(toolResp.toolResponse.functionResponses[0].response.ok, true);

    ws.close();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(lastUpstream.closed, true);

    // 3. Mode B: Host AGY Live duplex + virtual mic ready -> /voice live -> F6 mute -> /voice stop + esc hangup
    const prevTexts = sentTexts.length;
    const prevKeys = sentKeys.length;
    const wsHost = await connectRawWs({
      port,
      reqPath: '/api/voice/ws?mode=host_agy&address=workstation-a/t9',
      headers: { Authorization: 'Bearer secret-tok' },
    });
    assert.equal(wsHost.status, 101);
    await new Promise((r) => setTimeout(r, 25));
    lastHostProc.stderr.write(`${JSON.stringify({ type: 'audio_ready', backend: 'pipewire-pulse', virtualSink: 'gild_live_mic_1' })}\n`);
    const audioReadyMsg = JSON.parse((await wsHost.nextFrame()).payload.toString('utf8'));
    assert.equal(audioReadyMsg.type, 'host_audio_ready');
    const hostReady = JSON.parse((await wsHost.nextFrame()).payload.toString('utf8'));
    assert.equal(hostReady.type, 'ready');
    assert.equal(hostReady.mode, 'host_agy');
    assert.deepEqual(sentTexts[prevTexts], { addr: 'workstation-a/t9', text: '/voice live' });

    // Upstream mic PCM -> host audio proc stdin
    const micChunk = Buffer.from([21, 22, 23, 24]);
    wsHost.sendBinary(micChunk);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(Buffer.concat(lastHostProc.written), micChunk);

    // Downstream host audio proc stdout -> client binary WS frame
    const downChunk = Buffer.from([31, 32, 33, 34]);
    lastHostProc.stdout.write(downChunk);
    const downFrame = await wsHost.nextFrame();
    assert.equal(downFrame.opcode, 0x2);
    assert.deepEqual(downFrame.payload, downChunk);

    // Mute sends F6; close sends /voice stop ONLY (never esc, so in-flight turns are never aborted)
    wsHost.sendJson({ type: 'mute', muted: true });
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(sentKeys[prevKeys], { addr: 'workstation-a/t9', keys: ['f6'] });

    wsHost.close();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(lastHostProc.killed, true);
    assert.deepEqual(sentTexts[prevTexts + 1], { addr: 'workstation-a/t9', text: '/voice stop' });
    assert.equal(sentKeys.slice(prevKeys).some((k) => k.keys?.includes('esc') || k.keys?.includes('escape')), false);
  } finally {
    await new Promise((r) => server.close(r));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('voice-live-ws: Korean lock + locale override, real-signature dori:// tools, error propagation & host_agy Korean bridge directive', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-voice-dori-'));
  const feedCalls = [];
  const doriSendCalls = [];
  const sentTexts = [];
  const sentKeys = [];
  const execCalls = [];
  let doriMode = 'ok';
  const doriInfoObj = {
    detected: true,
    machine: 'host-b',
    address: 'dori://host-b',
    label: 'Direct Bot',
    inbox: '~/.dori/state/gemini-mcp-inbound.jsonl',
    outbox: '~/.dori/state/gemini-mcp-outbox.jsonl',
  };
  const mockBridge = {
    async listMachines() { return [{ name: 'host-b' }]; },
    async getDori() { return doriMode === 'missing' ? null : doriInfoObj; },
    async fetchDoriFeed(info) {
      feedCalls.push(info);
      if (!info?.detected) return { turns: [], threads: [], waiting: false };
      return { turns: [{ role: 'agent', text: '최신 상태 정상입니다.' }], waiting: false };
    },
    async sendDori(info, text, replyTarget) {
      doriSendCalls.push({ info, text, replyTarget });
      if (!info?.detected) return { ok: false, error: 'Direct bot unavailable' };
      if (doriMode === 'send_fail') return { ok: false, error: 'disk full' };
      return { ok: true, id: 'mob-1' };
    },
    async readScreen(addr) {
      if (addr === 'workstation-a/t10') return 'Stopped voice chat: live voice needs the in-process language server';
      if (sentTexts.some((x) => x.addr === addr && x.text === '/voice live')) return '● READY Antigravity\n🎤 Started voice chat · 4:57PM';
      return '● READY Antigravity';
    },
    async sendText(addr, text) { sentTexts.push({ addr, text }); return { code: 0 }; },
    async sendKeys(addr, keys) { sentKeys.push({ addr, keys }); return { code: 0 }; },
  };
  let lastUpstream = null;
  let lastHostProc = null;

  const router = createRouter({ bridge: mockBridge, dataDir: tmpDir, authToken: 'secret-tok' });
  const server = http.createServer(router);
  attachVoiceLiveUpgrade(server, {
    dataDir: tmpDir,
    authToken: 'secret-tok',
    bridge: mockBridge,
    execFn: async (bin, args) => {
      execCalls.push([bin, ...args]);
      if (args[0] === 'run') return { code: 0, stdout: JSON.stringify({ address: 'workstation-a/t88' }), stderr: '' };
      return { code: 0, stdout: '● READY Antigravity', stderr: '' };
    },
    env: { GEMINI_API_KEY: 'test-key-123' },
    upstreamFactory: (url) => { lastUpstream = new MockGeminiUpstream(url); return lastUpstream; },
    spawnHostAudio: () => { lastHostProc = new MockHostAudioProc(); return lastHostProc; },
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    // 1. Default Korean lock + real-signature dori:// tool calls + multiline safety
    const ws = await connectRawWs({
      port,
      reqPath: '/api/voice/ws?mode=gemini&address=dori://host-b',
      headers: { Authorization: 'Bearer secret-tok' },
    });
    assert.equal(ws.status, 101);
    await ws.nextFrame();
    const sysText = lastUpstream.sent[0].setup.systemInstruction.parts[0].text;
    assert.match(sysText, /LANGUAGE LOCK \(ko-KR\)/);
    assert.match(sysText, /최신 상태 정상입니다/);
    assert.equal('languageCode' in (lastUpstream.sent[0].setup.generationConfig.speechConfig || {}), false);

    lastUpstream.emitJson({
      toolCall: {
        functionCalls: [
          { id: 'c1', name: 'read_session_status', args: {} },
          { id: 'c2', name: 'send_to_session', args: { message: '첫 줄\n"인용" $(whoami)' } },
          { id: 'c3', name: 'send_keys_to_session', args: { key: 'escape' } },
        ],
      },
    });
    await ws.nextFrame(); await ws.nextFrame(); await ws.nextFrame();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(feedCalls.length, 2);
    assert.equal(feedCalls[0].detected, true);
    assert.equal(doriSendCalls.length, 1);
    assert.equal(doriSendCalls[0].info.detected, true);
    assert.equal(doriSendCalls[0].text, '첫 줄\n"인용" $(whoami)');
    const resp1 = lastUpstream.sent.find((m) => m.toolResponse).toolResponse.functionResponses;
    assert.equal(resp1[0].response.ok, true);
    assert.match(resp1[0].response.recent[0], /최신 상태 정상입니다/);
    assert.equal(resp1[1].response.ok, true);
    assert.equal(resp1[2].response.ok, false);

    // 2. Failed sendDori propagates ok: false (never lies ok: true)
    doriMode = 'send_fail';
    lastUpstream.emitJson({
      toolCall: { functionCalls: [{ id: 'c4', name: 'send_to_session', args: { message: '실패 테스트' } }] },
    });
    await ws.nextFrame();
    await new Promise((r) => setTimeout(r, 40));
    const resp2 = lastUpstream.sent.filter((m) => m.toolResponse).at(-1).toolResponse.functionResponses;
    assert.equal(resp2[0].response.ok, false);
    assert.match(resp2[0].response.error, /disk full/);
    ws.close();

    // 3. Explicit en-US override + host mismatch rejected
    doriMode = 'ok';
    const wsEn = await connectRawWs({
      port,
      reqPath: '/api/voice/ws?mode=gemini&address=dori://local&lang=en-US',
      headers: { Authorization: 'Bearer secret-tok' },
    });
    await wsEn.nextFrame();
    assert.match(lastUpstream.sent[0].setup.systemInstruction.parts[0].text, /LANGUAGE LOCK \(en-US\)/);
    lastUpstream.emitJson({
      toolCall: { functionCalls: [{ id: 'c5', name: 'read_session_status', args: {} }] },
    });
    await wsEn.nextFrame();
    await new Promise((r) => setTimeout(r, 40));
    const respMismatch = lastUpstream.sent.find((m) => m.toolResponse).toolResponse.functionResponses;
    assert.equal(respMismatch[0].response.ok, false);
    assert.match(respMismatch[0].response.error, /mismatch/);
    wsEn.close();

    // 4. host_agy sharedServer fallback sends Korean-locked bridge directive + no esc on close + kills spawned bridge
    const prevT = sentTexts.length;
    const prevK = sentKeys.length;
    const wsHost = await connectRawWs({
      port,
      reqPath: '/api/voice/ws?mode=host_agy&address=workstation-a/t10&lang=ko-KR',
      headers: { Authorization: 'Bearer secret-tok' },
    });
    await new Promise((r) => setTimeout(r, 25));
    lastHostProc.stderr.write(`${JSON.stringify({ type: 'audio_ready', backend: 'pipewire-pulse' })}\n`);
    await wsHost.nextFrame();
    const readyEv = JSON.parse((await wsHost.nextFrame()).payload.toString('utf8'));
    assert.equal(readyEv.type, 'ready');
    assert.equal(readyEv.session, 'workstation-a/t88');
    const dirSent = sentTexts.slice(prevT).find((s) => s.addr === 'workstation-a/t88' && /LANGUAGE LOCK \(ko-KR\)/.test(s.text));
    assert.ok(dirSent);
    wsHost.close();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(sentKeys.slice(prevK).some((k) => k.keys?.includes('esc')), false);
    assert.equal(execCalls.some((c) => c.includes('kill') && c.includes('workstation-a/t88')), true);
  } finally {
    await new Promise((r) => server.close(r));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('session-history: machine=all fans out across online machines and cross-matches live sessions', async () => {
  const probedMachines = [];
  const helper = createSessionHistoryHelper({
    loadProbe: async () => 'PROBE_SRC',
    runPy: async (machine) => {
      probedMachines.push(machine);
      if (!machine) {
        return JSON.stringify([
          { provider: 'agy', id: '11111111-1111-4111-8111-111111111111', title: 'Local API Fix', cwd: '/work/repo-a', time: 2000 },
        ]);
      }
      if (machine === 'workstation-b') {
        return JSON.stringify([
          { provider: 'codex', id: '22222222-2222-4222-8222-222222222222', title: 'Remote Build', cwd: '/work/repo-b', time: 3000 },
        ]);
      }
      return '[]';
    },
    execFn: async () => ({ code: 0, stdout: '{"address":"workstation-b/t9"}', stderr: '' }),
    hcBin: 'hc',
    cache: { invalidatePrefix() {} },
    listMachines: async () => [
      { name: 'host-a', local: true, online: true },
      { name: 'workstation-b', local: false, online: true },
      { name: 'offline-c', local: false, online: false },
    ],
    listTerminals: async () => [
      { address: 't1', machine: null, provider: 'agy', cwd: '/work/repo-a', workspace: 'repo-a', status: 'working', resumeId: '11111111-1111-4111-8111-111111111111' },
    ],
  });

  const res = await helper.probeHistory({ machine: 'all', provider: 'all' });
  assert.equal(res.ok, true);
  assert.equal(res.machine, 'all');
  assert.deepEqual(probedMachines, [null, 'workstation-b']);
  assert.equal(res.items.length, 2);
  // Sorted newest first
  assert.equal(res.items[0].machine, 'workstation-b');
  assert.equal(res.items[0].spaceName, 'repo-b');
  assert.equal(res.items[0].liveAddress, '');
  // Local item matched live terminal
  assert.equal(res.items[1].isLocal, true);
  assert.equal(res.items[1].liveAddress, 't1');
  assert.equal(res.items[1].liveStatus, 'working');

  const codexOnly = await helper.probeHistory({ machine: 'all', provider: 'codex' });
  assert.equal(codexOnly.items.length, 1);
  assert.equal(codexOnly.items[0].provider, 'codex');

  assert.deepEqual(buildResumeArgv('omo', '01a23b08-8655-7068-ab66-d55b61bfff48', '/work/a', '/tmp/s.jsonl'), ['omo', '--session', '/tmp/s.jsonl']);
  assert.deepEqual(buildResumeArgv('opencode', 'ses_abc123def456', '/work/a'), ['opencode', '--session', 'ses_abc123def456']);
});
