import { spawn, spawnSync } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startAudioCapture } from './rv-audio-pipe.mjs';
import { startCapturePipe } from './rv-capture-pipe.mjs';
import { createClipboardSync } from './rv-clipboard.mjs';
import { createWinDisplayManager } from './rv-win-display.mjs';
import { codeToHid } from './rv-keycodes.mjs';
import {
  KEY_FLAG_DOWN, KEY_FLAG_RELEASE_ALL, MSG, PROTO_VERSION,
  computeWsAccept, createAeadChannel, createStdioFraming, createWsFrameParser,
  decodeJsonPayload, decodePacket, encodeJsonPacket, encodePacket, encodeStdioFrame, encodeWsFrame,
} from './rv-protocol.mjs';

const BACKPRESSURE_LIMIT = 2097152, CONSENT_POLL_MS = 500, ACCEPT_TIMEOUT_MS = 25000;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url)), BTN_NAMES = ['left', 'right', 'middle'], PY_BIN = process.platform === 'win32' ? 'python' : 'python3';

function parseArgs(argv) {
  const opts = { stdio: false, probeNet: false, authStdin: false, bind: '', port: 0, display: '', width: 1920, fps: 60, bitrate: 14000, providers: '' };
  const s = { '--bind': 'bind', '--display': 'display', '--providers': 'providers' }, n = { '--port': 'port', '--width': 'width', '--fps': 'fps', '--bitrate': 'bitrate' };
  for (let i = 0; i < argv.length; i += 1) { const a = argv[i]; if (a === '--stdio') opts.stdio = true; else if (a === '--probe-net') opts.probeNet = true; else if (a === '--auth-stdin') opts.authStdin = true; else if (s[a]) opts[s[a]] = argv[++i] || ''; else if (n[a]) opts[n[a]] = Number(argv[++i] || 0); }
  return opts;
}

function listReachableAddrs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const ni of list || []) if (ni.family === 'IPv4' && !ni.internal && !ni.address.startsWith('169.254.')) out.push(ni.address);
  return [...new Set(out)];
}

function readConsent() {
  const file = (process.env.GILD_REMOTE_CONSENT_FILE || '').trim() || path.join(os.homedir(), '.config', 'gild-remote', 'consent.json');
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return { screenShareEnabled: Boolean(o?.screenShareEnabled), remoteControlEnabled: Boolean(o?.remoteControlEnabled), pausedUntilMs: Number(o?.pausedUntilMs || 0) };
  } catch { return { screenShareEnabled: false, remoteControlEnabled: false, pausedUntilMs: 0 }; }
}

const controlAllowed = (c) => Boolean(c.remoteControlEnabled) && !(c.pausedUntilMs > Date.now());
const viewerModsToHid = (m) => ((m & 2) ? 1 : 0) | ((m & 1) ? 2 : 0) | ((m & 4) ? 4 : 0) | ((m & 8) ? 8 : 0);
const findProvider = (name, dir) => [dir, path.join(os.homedir(), '.local', 'share', 'gild-remote'), path.resolve(SCRIPT_DIR, '..', 'providers')].filter(Boolean).map((d) => path.join(d, name)).find((p) => fs.existsSync(p)) || '';

function probeDisplays(dir) {
  const p = findProvider('remote_view_displays.py', dir);
  if (!p) return [];
  try {
    const r = spawnSync(PY_BIN, ['-B', '-X', 'utf8', '-c', 'import json,sys;sys.path.insert(0,sys.argv[1]);import remote_view_displays as d;print(json.dumps(d._list_displays(d._linux_env())))', path.dirname(p)], { encoding: 'utf8', timeout: 2500, windowsHide: true });
    const parsed = JSON.parse(String(r.stdout || '').trim() || '[]');
    const arr = Array.isArray(parsed?.displays) ? parsed.displays : Array.isArray(parsed) ? parsed : [];
    return arr.map((d, i) => ({ index: i, id: String(d.id ?? i), name: String(d.name || d.label || `Display ${i + 1}`), label: String(d.label || d.name || `Display ${i + 1}`), x: Number(d.x || 0), y: Number(d.y || 0), width: Number(d.width || 1920), height: Number(d.height || 1080), primary: Boolean(d.primary) }));
  } catch { return []; }
}

function spawnWorker(scriptPath, extraArgs, onLine) {
  if (!scriptPath) return null;
  const proc = spawn(PY_BIN, ['-B', '-X', 'utf8', '-u', scriptPath, ...extraArgs], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  let carry = '';
  proc.stdout.on('data', (c) => {
    carry += c.toString('utf8');
    let i;
    while ((i = carry.indexOf('\n')) !== -1) {
      const line = carry.slice(0, i).replace(/\r$/, '').trim();
      carry = carry.slice(i + 1);
      if (line && onLine) onLine(line);
    }
  });
  proc.on('error', () => {});
  return proc;
}

const writeWorker = (p, o) => { if (!p || p.killed || !p.stdin || p.stdin.destroyed) return false; try { p.stdin.write(`${JSON.stringify(o)}\n`); return true; } catch { return false; } };
const stopWorker = (p) => { if (!p || p.exitCode !== null || p.killed) return; try { p.stdin.end(); } catch {} setTimeout(() => { try { if (p.exitCode === null) p.kill('SIGTERM'); } catch {} }, 120).unref?.(); };
const tokenMatches = (e, c) => { const a = Buffer.from(String(e || ''), 'utf8'), b = Buffer.from(String(c || ''), 'utf8'); return a.length > 0 && a.length === b.length && timingSafeEqual(a, b); };

function encodeVideoPayload(frame, dispIdx, fps) {
  const hdr = Buffer.allocUnsafe(8);
  hdr.writeUInt16BE(Math.max(0, Math.min(0xffff, frame.width || 0)), 0); hdr.writeUInt16BE(Math.max(0, Math.min(0xffff, frame.height || 0)), 2);
  hdr.writeUInt8(dispIdx & 0xff, 4); hdr.writeUInt8(Math.max(0, Math.min(0xff, fps || 0)), 5); hdr.writeUInt16BE(0, 6);
  return Buffer.concat([hdr, frame.data]);
}

function translateInputPacket(pkt, displays, activeDisp) {
  const pl = pkt.payload || Buffer.alloc(0);
  const pickDisp = (idx) => displays[idx] || activeDisp || { x: 0, y: 0, width: 1920, height: 1080 };
  if (pkt.type === MSG.MOUSE_MOVE && pl.length === 6) return { t: 'move', x: pl.readUInt16BE(0) / 65535, y: pl.readUInt16BE(2) / 65535, disp: pickDisp(pl.readUInt8(4)) };
  if (pkt.type === MSG.MOUSE_BUTTON && pl.length === 8) return { t: 'mouse', x: pl.readUInt16BE(0) / 65535, y: pl.readUInt16BE(2) / 65535, disp: pickDisp(pl.readUInt8(4)), btn: BTN_NAMES[pl.readUInt8(5)] || 'left', action: pl.readUInt8(6) ? 'down' : 'up', count: 1 };
  if (pkt.type === MSG.MOUSE_WHEEL && pl.length === 10) {
    const scale = pl.readUInt8(5) ? 40 : 1;
    const norm = (v) => (v === 0 ? 0 : (v > 0 ? 1 : -1) * Math.max(1, Math.round(Math.abs(v) / scale)));
    return { t: 'wheel', x: pl.readUInt16BE(0) / 65535, y: pl.readUInt16BE(2) / 65535, disp: pickDisp(pl.readUInt8(4)), dx: norm(pl.readInt16BE(6)), dy: norm(pl.readInt16BE(8)) };
  }
  if (pkt.type === MSG.KEY_EVENT) {
    if (pkt.flags & KEY_FLAG_RELEASE_ALL) return { t: 'release_all' };
    if (pl.length === 4) return { t: 'key', action: (pkt.flags & KEY_FLAG_DOWN) ? 'down' : 'up', hid: pl.readUInt16BE(0), mods: viewerModsToHid(pl.readUInt8(2)) };
    const b = decodeJsonPayload(pkt);
    return b.releaseAll ? { t: 'release_all' } : { t: 'key', action: b.action || (b.down === false ? 'up' : 'down'), hid: b.hid || codeToHid(b.code), mods: Number(b.mods || 0) };
  }
  if (pkt.type === MSG.TEXT_COMMIT) {
    const raw = pl.toString('utf8');
    if (raw.startsWith('{') && raw.endsWith('}')) { try { const o = JSON.parse(raw); if (typeof o.text === 'string') return { t: 'text', text: o.text }; } catch {} }
    return { t: 'text', text: raw };
  }
  return null;
}

function readAuthFromStdin() {
  return new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('auth stdin timeout')), 5000);
    const finish = () => { clearTimeout(t); process.stdin.off('data', onData); process.stdin.pause(); try { resolve(JSON.parse(buf.split('\n', 1)[0].trim())); } catch (e) { reject(e); } };
    const onData = (c) => { buf += c.toString('utf8'); if (buf.includes('\n') || buf.length >= 4096) finish(); };
    process.stdin.on('data', onData); process.stdin.once('end', finish);
  });
}

const openMacPermissionsIpc = (scope) => {
  const sp = (process.env.GILD_REMOTE_HOST_SOCK || '').trim() || path.join(os.homedir(), '.config', 'gild-remote', 'host.sock');
  if (process.platform !== 'darwin' || !fs.existsSync(sp)) return;
  try {
    const s = net.createConnection(sp, () => s.end(`${JSON.stringify({ cmd: 'request-permissions', scope: String(scope || 'all') })}\n`));
    s.on('error', () => {}); setTimeout(() => s.destroy(), 1500).unref?.();
  } catch {}
};

function runProbeNet() {
  if (!readConsent().screenShareEnabled) { process.stdout.write(`${JSON.stringify({ ok: false, code: 'consent_required', consentRequired: true })}\n`); return process.exit(0); }
  const srv = http.createServer();
  srv.listen(0, '0.0.0.0', () => { const a = srv.address(), port = a && typeof a === 'object' ? a.port : 0; srv.close(() => { process.stdout.write(`${JSON.stringify({ ok: true, port, addrs: listReachableAddrs(), platform: process.platform })}\n`); process.exit(0); }); });
}

async function runServer(opts) {
  const winDisp = createWinDisplayManager({ findProvider, pyBin: PY_BIN, providersDir: opts.providers });
  winDisp.wake();
  let seq = 0, closing = false, needKey = false, displays = probeDisplays(opts.providers);
  let displayId = opts.display || String((displays.find((d) => d.primary) || displays[0])?.id || '');
  let width = opts.width || 1920, fps = opts.fps || 60, bitrate = opts.bitrate || 14000, lastInpErrAt = 0;
  let capture = null, audioCap = null, audioEnabled = true, clipSync = null, wsSocket = null, httpServer = null, aead = null, consentTimer = null, acceptTimer = null, lastConsent = readConsent();

  const activeDisp = () => displays.find((d) => String(d.id) === String(displayId) || d.name === displayId) || displays[0] || { index: 0, id: displayId || '0', x: 0, y: 0, width: 1920, height: 1080 };
  const outWritable = () => (opts.stdio ? process.stdout : wsSocket);
  const sendRaw = (pktBuf, cb) => {
    const out = outWritable();
    if (!out || out.destroyed) return cb?.();
    try { out.write(opts.stdio ? encodeStdioFrame(pktBuf) : encodeWsFrame(aead ? aead.encrypt(pktBuf) : pktBuf, 0x2), cb); } catch { cb?.(); }
  };
  const sendJson = (type, obj, reqSeq, cb) => sendRaw(encodeJsonPacket(type, obj, { seq: reqSeq !== undefined ? reqSeq : seq++ }), cb);
  const sendStatus = (code, extra = {}, cb) => sendJson(MSG.STATUS, { code, state: code, ...extra }, undefined, cb);

  const inputWorker = spawnWorker(findProvider('rv_input.py', opts.providers), [], (line) => {
    try {
      const m = JSON.parse(line);
      if (m?.ok === false && m.error && (Date.now() - lastInpErrAt) > 2500) { lastInpErrAt = Date.now(); sendStatus('input_error', { message: String(m.error), code: m.code || 'input_error' }); }
    } catch {}
  });
  const imeWorker = spawnWorker(findProvider('rv_ime.py', opts.providers), ['--worker'], (line) => {
    try { const m = JSON.parse(line); if (m.t === 'ready' && m.ime) sendJson(MSG.IME_STATE, m.ime); else if (m.t === 'ime') sendJson(MSG.IME_STATE, m); } catch {}
  });
  if (imeWorker) writeWorker(imeWorker, { cmd: 'watch', intervalMs: 350 });

  function shutdown(code = 0) {
    if (closing) return;
    closing = true; clearInterval(consentTimer); clearTimeout(acceptTimer);
    writeWorker(inputWorker, { t: 'release_all' }); capture?.stop?.(); capture = null; audioCap?.stop?.(); audioCap = null; clipSync?.stop?.(); clipSync = null;
    winDisp.cleanup(activeDisp().index || 0);
    stopWorker(inputWorker); stopWorker(imeWorker);
    try { if (wsSocket && !wsSocket.destroyed) wsSocket.end(); } catch {}
    try { httpServer?.close?.(); } catch {}
    setTimeout(() => process.exit(code), 150).unref?.();
  }

  function onVideoFrame(frame) {
    if (closing) return;
    const out = outWritable();
    if (out && out.writableLength > BACKPRESSURE_LIMIT) { if (frame.kind === 'h264-delta') needKey = true; return; }
    if (needKey && frame.kind === 'h264-delta') return;
    if (frame.kind === 'h264-key') needKey = false;
    const type = frame.kind === 'h264-key' ? MSG.VIDEO_H264_KEY : frame.kind === 'h264-delta' ? MSG.VIDEO_H264_DELTA : MSG.VIDEO_JPEG;
    sendRaw(encodePacket({ type, seq: seq++, payload: encodeVideoPayload(frame, activeDisp().index || 0, fps) }));
  }

  function startStream() {
    capture?.stop?.(); audioCap?.stop?.();
    const disp = activeDisp();
    capture = startCapturePipe({ display: disp, maxWidth: width, fps, bitrateKbps: bitrate, onFrame: onVideoFrame, onError: (err) => sendStatus('capture_error', { message: String(err?.message || err) }) });
    audioCap = audioEnabled ? startAudioCapture({ providersDir: opts.providers, onChunk: (buf) => { const out = outWritable(); if (!closing && out && out.writableLength <= 524288) sendRaw(encodePacket({ type: MSG.AUDIO_PCM, seq: seq++, payload: buf })); } }) : null;
    if (!clipSync) clipSync = createClipboardSync({ onLocalChange: (text) => { if (!closing && controlAllowed(readConsent())) sendJson(MSG.CLIPBOARD_SYNC, { text }); } });
    sendJson(MSG.HELLO, { proto: PROTO_VERSION, platform: process.platform, encoder: capture.encoder, width: capture.width, height: capture.height, fps, displayId: disp.id, displays, remoteControlEnabled: controlAllowed(lastConsent), hasInput: Boolean(inputWorker), hasIme: Boolean(imeWorker), hasAudio: Boolean(audioCap?.active), canFitViewport: ['win32', 'darwin', 'linux'].includes(process.platform), fitViewport: winDisp.getState().active });
    sendStatus('streaming', { encoder: capture.encoder, width: capture.width, height: capture.height, fps, displays });
    if (imeWorker) writeWorker(imeWorker, { cmd: 'get' });
  }

  function handlePacket(pkt) {
    if (closing) return;
    if (pkt.type === MSG.PING) return (pkt.payload?.length === 8 && pkt.payload[0] !== 0x7b) ? sendRaw(encodePacket({ type: MSG.PONG, seq: pkt.seq, payload: pkt.payload })) : sendJson(MSG.PONG, { t: pkt.tsMs, serverTs: Date.now() >>> 0 }, pkt.seq);
    if (pkt.type === MSG.REQ_KEYFRAME) { needKey = true; capture?.forceKeyframe?.(); return; }
    if (pkt.type === MSG.CLOSE) return shutdown(0);
    if (pkt.type === MSG.STREAM_CTRL) {
      const c = decodeJsonPayload(pkt);
      if (c.openPermissions) { openMacPermissionsIpc(c.openPermissions); return sendStatus('info', { message: '대상 Mac에서 시스템 설정 권한 창을 열었습니다. Gild Remote Host 스위치를 켜 주세요.' }); }
      if (typeof c.audio === 'boolean' && c.audio !== audioEnabled) { audioEnabled = c.audio; if (!audioEnabled) { audioCap?.stop?.(); audioCap = null; } else startStream(); }
      const rawDisp = c.displayId !== undefined ? String(c.displayId) : (c.display !== undefined ? String(c.display) : '');
      const nextDisp = rawDisp || displayId, nextW = Number(c.maxWidth || c.width) || width, nextF = Number(c.fps) || fps, nextB = Number(c.bitrateKbps || c.bitrate) || bitrate;
      const fitChanged = winDisp.applyCtrl(c, { displayIdx: activeDisp().index || 0, maxWidth: Math.max(nextW, 2560), stopCapture: () => { capture?.stop?.(); capture = null; }, refreshDisplays: () => { displays = probeDisplays(opts.providers); }, sendInfo: (message) => sendStatus('info', { message }) });
      if (!fitChanged && nextDisp === displayId && nextW === width && nextF === fps && nextB === bitrate && capture) return;
      displayId = nextDisp; width = nextW; fps = nextF; bitrate = nextB;
      return startStream();
    }
    if (pkt.type === MSG.CLIPBOARD_SYNC) { lastConsent = readConsent(); if (controlAllowed(lastConsent)) clipSync?.applyRemote(String(decodeJsonPayload(pkt)?.text || '')); return; }
    if ([MSG.IME_SET, MSG.MOUSE_MOVE, MSG.MOUSE_BUTTON, MSG.MOUSE_WHEEL, MSG.KEY_EVENT, MSG.TEXT_COMMIT].includes(pkt.type)) {
      lastConsent = readConsent();
      if (!controlAllowed(lastConsent)) return sendStatus('control_disabled');
      if (pkt.type === MSG.IME_SET) { const b = decodeJsonPayload(pkt); return writeWorker(imeWorker, { cmd: 'set', action: b.action || 'toggle', lang: b.lang || '', sourceId: b.sourceId || '' }); }
      const cmd = translateInputPacket(pkt, displays, activeDisp());
      if (cmd) writeWorker(inputWorker, cmd);
    }
  }

  process.on('SIGINT', () => shutdown(0)); process.on('SIGTERM', () => shutdown(0));
  if (!lastConsent.screenShareEnabled) {
    if (opts.stdio) return sendStatus('consent_required', { consentRequired: true }, () => shutdown(0));
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'consent_required', consentRequired: true })}\n`);
    return shutdown(0);
  }
  consentTimer = setInterval(() => { lastConsent = readConsent(); if (!lastConsent.screenShareEnabled) sendStatus('consent_required', { consentRequired: true }, () => shutdown(0)); }, CONSENT_POLL_MS);
  consentTimer.unref?.();

  if (opts.stdio) {
    const framer = createStdioFraming(handlePacket);
    process.stdout.on('error', () => shutdown(0));
    process.stdin.on('data', (c) => framer.push(c));
    process.stdin.on('end', () => shutdown(0)); process.stdin.on('close', () => shutdown(0));
    startStream();
  } else if (opts.bind) {
    let tok = String(process.env.GILD_RV_TOKEN || ''), sec = String(process.env.GILD_RV_SECRET || '');
    delete process.env.GILD_RV_TOKEN; delete process.env.GILD_RV_SECRET;
    if (opts.authStdin || !tok || !sec) { try { const a = await readAuthFromStdin(); tok = String(a?.token || tok); sec = String(a?.secret || sec); } catch {} }
    if (!tok || !/^[0-9a-f]{32,}$/i.test(sec) || sec.length % 2 !== 0) { process.stderr.write('bind mode requires stdin/env token and hex secret (>=16 bytes)\n'); return shutdown(1); }
    const secretBuf = Buffer.from(sec, 'hex');
    httpServer = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
    httpServer.on('upgrade', (req, socket, head) => {
      let u; try { u = new URL(req.url || '/', 'http://localhost'); } catch { socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return socket.destroy(); }
      const cand = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || String(req.headers['x-gild-token'] || '') || u.searchParams.get('token') || '';
      if (!tokenMatches(tok, cand) || wsSocket) { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return socket.destroy(); }
      clearTimeout(acceptTimer); socket.setNoDelay(true);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${computeWsAccept(req.headers['sec-websocket-key'])}\r\n\r\n`);
      wsSocket = socket; aead = createAeadChannel(secretBuf, 0);
      const wsParser = createWsFrameParser(({ opcode, payload }) => {
        if (opcode === 0x8) shutdown(0);
        else if (opcode === 0x9) socket.write(encodeWsFrame(payload, 0xa));
        else if (opcode === 0x2) { try { handlePacket(decodePacket(aead.decrypt(payload))); } catch {} }
      });
      socket.on('data', (c) => { try { wsParser.push(c); } catch { shutdown(0); } });
      socket.on('close', () => shutdown(0)); socket.on('error', () => shutdown(0));
      if (head?.length) wsParser.push(head);
      startStream();
    });
    httpServer.listen(opts.port, opts.bind, () => {
      const a = httpServer.address();
      acceptTimer = setTimeout(() => { if (!wsSocket) shutdown(0); }, ACCEPT_TIMEOUT_MS); acceptTimer.unref?.();
      if (a && typeof a === 'object') process.stdout.write(`${JSON.stringify({ ok: true, listening: a.address, port: a.port, addrs: listReachableAddrs() })}\n`);
    });
  } else { process.stderr.write('usage: rv-host-server.mjs --stdio | --probe-net | --bind <ip> --port <p> --auth-stdin\n'); shutdown(1); }
}

const opts = parseArgs(process.argv.slice(2));
if (opts.probeNet) runProbeNet();
else runServer(opts);
