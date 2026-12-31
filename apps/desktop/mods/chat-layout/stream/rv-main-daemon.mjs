#!/usr/bin/env node
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startAudioPlayer } from './rv-audio-pipe.mjs';
import { createClipboardSync } from './rv-clipboard.mjs';
import { connectDirectHost } from './rv-direct-client.mjs';
import { createFrameDecoder } from './rv-frame-decoder.mjs';
import { codeToHid } from './rv-keycodes.mjs';
import { createCompositorKeyLock } from './rv-keylock.mjs';
import {
  KEY_FLAG_DOWN, KEY_FLAG_RELEASE_ALL, MSG, computeWsAccept, createStdioFraming,
  createWsFrameParser, decodeJsonPayload, decodePacket, encodeJsonPacket,
  encodePacket, encodeStdioFrame, encodeWsFrame,
} from './rv-protocol.mjs';

const STREAM_DIR = path.dirname(fileURLToPath(import.meta.url));
const BTN_MAP = { left: 0, right: 1, middle: 2 };
const isFile = (p) => { try { return Boolean(p && fs.statSync(p).isFile()); } catch { return false; } };
const isWinMachine = (m) => /(?:^|[-_.])win(?:dows|\d*|$)/i.test(String(m || ''));
const validPort = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 0; };
const tokEq = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y); };
const clampU16 = (n) => Math.max(0, Math.min(65535, Math.round((Number(n) || 0) * 65535)));

const parseArgs = (argv) => {
  const o = { machine: '__local__', appHome: '', width: 1920, fps: 30, outFps: 16, bitrate: 10000, qv: 6 };
  const s = { '--machine': 'machine', '--app-home': 'appHome' }, n = { '--width': 'width', '--fps': 'fps', '--out-fps': 'outFps', '--bitrate': 'bitrate', '--qv': 'qv' };
  for (let i = 0; i < argv.length; i += 1) { const a = argv[i]; if (s[a]) o[s[a]] = argv[++i] || ''; else if (n[a]) o[n[a]] = Number(argv[++i] || 0) || o[n[a]]; }
  return o;
};

const findHc = () => {
  const exe = process.platform === 'win32' ? 'hc.exe' : 'hc';
  const fromPath = String(process.env.PATH || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe));
  return [...fromPath, path.join(os.homedir(), '.local', 'bin', 'hc'), '/opt/homebrew/bin/hc', '/usr/local/bin/hc', process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'herdr-core', 'hc.exe') : ''].find(isFile) || null;
};

const args = parseArgs(process.argv.slice(2));
const isLocal = !args.machine || args.machine === '__local__';
const appHome = (args.appHome || path.join(os.homedir(), '.config', 'herdr-app')).replace(/[\\/]+$/, '');
const providersDir = path.join(appHome, 'mods', 'chat-layout', 'providers');
const sid = crypto.randomBytes(4).toString('hex'), token = crypto.randomBytes(24).toString('base64url');
fs.mkdirSync(path.join(appHome, 'data', 'chat-layout', 'remote-view'), { recursive: true });

let wsSock = null, hostProc = null, directConn = null, imeProc = null, imeBuf = '';
let pingTimer = null, idleTimer = null, shuttingDown = false, pSeq = 1;
const audioPlayer = startAudioPlayer({});
const clipSync = isLocal ? null : createClipboardSync({ onLocalChange: (text) => toHost(encodeJsonPacket(MSG.CLIPBOARD_SYNC, { text }, { seq: pSeq++ })) });
const keyLock = createCompositorKeyLock({ onUnlocked: () => pushClient({ t: 'keylock', locked: false }) });
let frameW = 0, frameH = 0, encoder = '', rttMs = 0, activeDispIdx = 0;
let lastHello = null, lastIme = null, lastStatus = null;

const pushClient = (obj) => { if (wsSock && !wsSock.destroyed && wsSock.writable) try { wsSock.write(encodeWsFrame(Buffer.from(JSON.stringify(obj), 'utf8'), 0x1)); } catch {} };
const toHost = (pktBuf) => { if (directConn) return directConn.send(pktBuf); try { if (hostProc?.stdin?.writable) hostProc.stdin.write(encodeStdioFrame(pktBuf)); } catch {} };
const toIme = (cmd) => { try { if (imeProc?.stdin?.writable) imeProc.stdin.write(`${JSON.stringify({ cmd })}\n`); } catch {} };

const decoder = createFrameDecoder({
  appHome, sid, outFps: args.outFps, qv: args.qv,
  onFrame: (f) => pushClient({ t: 'frame', ...f }),
  onNoDecoder: () => pushClient({ t: 'status', code: 'no_local_decoder', message: '로컬 ffmpeg 없음' }),
});

const ensureIme = () => {
  if (isLocal || imeProc || shuttingDown) return;
  const script = [path.join(STREAM_DIR, 'rv_ime.py'), path.join(providersDir, 'rv_ime.py')].find(isFile);
  if (!script) return;
  const p = spawn(process.platform === 'win32' ? 'python' : 'python3', ['-B', script, '--worker'], { stdio: ['pipe', 'pipe', 'ignore'] });
  imeProc = p; p.stdout.setEncoding('utf8');
  p.stdout.on('data', (c) => {
    imeBuf += c; let i;
    while ((i = imeBuf.indexOf('\n')) >= 0) {
      const line = imeBuf.slice(0, i).trim(); imeBuf = imeBuf.slice(i + 1);
      try { if (line && JSON.parse(line)?.t === 'local_ime_intercepted') toHost(encodeJsonPacket(MSG.IME_SET, { action: 'toggle' })); } catch {}
    }
  });
  p.on('exit', () => { if (imeProc === p) imeProc = null; }); p.on('error', () => { if (imeProc === p) imeProc = null; });
};

const onHostPacket = (raw) => {
  let pkt; try { pkt = decodePacket(raw); } catch { return; }
  if (pkt.type === MSG.VIDEO_H264_KEY || pkt.type === MSG.VIDEO_H264_DELTA) {
    if (pkt.payload.length <= 8) return;
    frameW = pkt.payload.readUInt16BE(0) || frameW; frameH = pkt.payload.readUInt16BE(2) || frameH; activeDispIdx = pkt.payload.readUInt8(4);
    decoder.pushH264(pkt.payload.subarray(8), pkt.type === MSG.VIDEO_H264_DELTA, () => ({ width: frameW, height: frameH, rttMs, encoder }));
  } else if (pkt.type === MSG.VIDEO_JPEG && pkt.payload.length > 8) {
    frameW = pkt.payload.readUInt16BE(0) || frameW; frameH = pkt.payload.readUInt16BE(2) || frameH; activeDispIdx = pkt.payload.readUInt8(4);
    decoder.pushJpeg(pkt.payload.subarray(8), { width: frameW, height: frameH, rttMs, encoder });
  } else if (pkt.type === MSG.AUDIO_PCM && pkt.payload.length > 0) {
    audioPlayer.write(pkt.payload);
  } else if (pkt.type === MSG.CLIPBOARD_SYNC) {
    try { clipSync?.applyRemote(String(decodeJsonPayload(pkt)?.text || '')); } catch {}
  } else if (pkt.type === MSG.HELLO) {
    const o = decodeJsonPayload(pkt); encoder = String(o.encoder || encoder); frameW = Number(o.width || frameW); frameH = Number(o.height || frameH);
    lastHello = { t: 'hello', ...o }; pushClient(lastHello);
  } else if (pkt.type === MSG.IME_STATE) { lastIme = { t: 'ime', ...decodeJsonPayload(pkt) }; pushClient(lastIme); }
  else if (pkt.type === MSG.STATUS) { lastStatus = { t: 'status', ...decodeJsonPayload(pkt) }; pushClient(lastStatus); }
  else if (pkt.type === MSG.PONG && pkt.payload.length === 8) rttMs = Math.max(1, Math.min(9999, Math.round(Date.now() - pkt.payload.readDoubleBE(0))));
};

const handleClientMsg = (msg) => {
  if (!msg || typeof msg !== 'object') return;
  const t = msg.t, di = Number.isInteger(msg.dispIdx) ? msg.dispIdx : activeDispIdx;
  if (t === 'close') return shutdown(0);
  if (t === 'keylock') { keyLock.setLocked(Boolean(msg.locked)); return; }
  if (t === 'local') {
    if (msg.local === 'heartbeat') keyLock.heartbeat();
    else if (msg.local !== 'focus') { keyLock.setLocked(false); toHost(encodePacket({ type: MSG.KEY_EVENT, flags: KEY_FLAG_RELEASE_ALL, seq: pSeq++, payload: Buffer.alloc(4) })); }
    if (!isLocal) { if (msg.local === 'focus') { ensureIme(); toIme('client_suspend'); } else if (msg.local === 'heartbeat') { ensureIme(); toIme('client_heartbeat'); } else toIme('client_restore'); }
    return;
  }
  if (t === 'move') { const b = Buffer.allocUnsafe(6); b.writeUInt16BE(clampU16(msg.x), 0); b.writeUInt16BE(clampU16(msg.y), 2); b.writeUInt8(di & 0xff, 4); b.writeUInt8(0, 5); return toHost(encodePacket({ type: MSG.MOUSE_MOVE, seq: pSeq++, payload: b })); }
  if (t === 'mouse') { const b = Buffer.allocUnsafe(8); b.writeUInt16BE(clampU16(msg.x), 0); b.writeUInt16BE(clampU16(msg.y), 2); b.writeUInt8(di & 0xff, 4); b.writeUInt8(BTN_MAP[msg.btn] ?? 0, 5); b.writeUInt8(msg.action === 'down' ? 1 : 0, 6); b.writeUInt8(0, 7); return toHost(encodePacket({ type: MSG.MOUSE_BUTTON, seq: pSeq++, payload: b })); }
  if (t === 'wheel') { const b = Buffer.allocUnsafe(10); b.writeUInt16BE(clampU16(msg.x), 0); b.writeUInt16BE(clampU16(msg.y), 2); b.writeUInt8(di & 0xff, 4); b.writeUInt8(0, 5); b.writeInt16BE(Math.max(-120, Math.min(120, Math.round(Number(msg.dx) || 0))), 6); b.writeInt16BE(Math.max(-120, Math.min(120, Math.round(Number(msg.dy) || 0))), 8); return toHost(encodePacket({ type: MSG.MOUSE_WHEEL, seq: pSeq++, payload: b })); }
  if (t === 'key') {
    if (msg.releaseAll) return toHost(encodePacket({ type: MSG.KEY_EVENT, flags: KEY_FLAG_RELEASE_ALL, seq: pSeq++, payload: Buffer.alloc(4) }));
    const hid = Number(msg.hid) || codeToHid(msg.code); if (!hid) return;
    const b = Buffer.allocUnsafe(4); b.writeUInt16BE(hid, 0); b.writeUInt8(Number(msg.mods || 0) & 0xff, 2); b.writeUInt8(0, 3);
    return toHost(encodePacket({ type: MSG.KEY_EVENT, flags: msg.action === 'up' ? 0 : KEY_FLAG_DOWN, seq: pSeq++, payload: b }));
  }
  if (t === 'text' && msg.text) return toHost(encodePacket({ type: MSG.TEXT_COMMIT, seq: pSeq++, payload: Buffer.from(String(msg.text), 'utf8') }));
  if (t === 'ime') return toHost(encodeJsonPacket(MSG.IME_SET, { action: msg.action || 'toggle', lang: msg.lang || '' }, { seq: pSeq++ }));
  if (t === 'ctrl') {
    if (msg.outFps || msg.qv) decoder.reconfigure({ outFps: msg.outFps, qv: msg.qv });
    if (typeof msg.audio === 'boolean') audioPlayer.setMuted(!msg.audio);
    const { t: _i, outFps: _o, qv: _q, ...rest } = msg;
    if (Object.keys(rest).length) toHost(encodeJsonPacket(MSG.STREAM_CTRL, rest, { seq: pSeq++ }));
  }
};

const buildRemoteHcArgs = (extra, { useStdin = false, timeout = 20 } = {}) => {
  const base = ['exec', ...(useStdin ? ['-i'] : []), '--timeout', String(timeout), '--env', 'PYTHONDONTWRITEBYTECODE=1', '--on', args.machine, '--'];
  if (isWinMachine(args.machine)) {
    const ps = `$f=Join-Path $env:USERPROFILE '.config\\herdr-app\\mods\\chat-layout\\stream\\rv-host-server.mjs'; $d=Join-Path $env:USERPROFILE '.config\\herdr-app\\mods\\chat-layout\\providers'; $n=(Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source); if (-not $n) { $n=@('C:\\nvm4w\\nodejs\\node.exe','C:\\Program Files\\nodejs\\node.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1 }; if ($n -and (Test-Path $f)) { & $n $f --providers $d ${extra.join(' ')} } else { exit 79 }`;
    return [...base, 'powershell', '-NoProfile', '-Command', ps];
  }
  const sh = `f="$HOME/.config/herdr-app/mods/chat-layout/stream/rv-host-server.mjs"; d="$HOME/.config/herdr-app/mods/chat-layout/providers"; n=$(command -v node 2>/dev/null || ls "$HOME/opt/node24/bin/node" "$HOME/.local/share/mise/shims/node" /opt/homebrew/bin/node /usr/local/bin/node 2>/dev/null | head -n 1); [ -n "$n" ] && [ -f "$f" ] && exec "$n" "$f" --providers "$d" ${extra.join(' ')}; exit 79`;
  return [...base, 'sh', '-lc', sh];
};

const startHost = () => {
  if (isLocal) {
    const hs = path.join(STREAM_DIR, 'rv-host-server.mjs');
    if (!isFile(hs)) return pushClient({ t: 'status', code: 'error', message: 'rv-host-server.mjs 없음' });
    const proc = spawn(process.execPath, [hs, '--stdio', '--providers', providersDir, '--width', String(args.width), '--fps', String(args.fps), '--bitrate', String(args.bitrate)], { stdio: ['pipe', 'pipe', 'ignore'] });
    hostProc = proc;
    const feed = createStdioFraming((pkt) => onHostPacket(encodePacket(pkt)));
    proc.stdout.on('data', (c) => feed.push(c)); proc.on('exit', () => { if (hostProc === proc) hostProc = null; });
    return;
  }
  const hc = findHc();
  if (!hc) return pushClient({ t: 'status', code: 'error', message: 'hc CLI를 찾을 수 없습니다.' });
  const probe = spawn(hc, buildRemoteHcArgs(['--probe-net'], { timeout: 15 }), { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  probe.stdout.on('data', (c) => { out += c.toString('utf8'); }); probe.stderr.on('data', (c) => { err += c.toString('utf8'); });
  probe.on('exit', async (code) => {
    if (shuttingDown) return;
    let info = null;
    try { const line = out.trim().split('\n').reverse().find((l) => l.trim().startsWith('{')); if (line) info = JSON.parse(line); } catch {}
    const port = validPort(info?.port);
    if (!info?.ok || !port) {
      if (info?.consentRequired || info?.code === 'consent_required') return pushClient({ t: 'status', code: 'consent_required', consentRequired: true, message: '대상 머신에서 화면 공유를 허용해 주세요.' });
      return pushClient({ t: 'status', code: 'error', message: info?.error || err.trim().slice(-160) || `호스트 프로브 실패 (${code})` });
    }
    const hostTok = crypto.randomBytes(24).toString('base64url'), hostSec = crypto.randomBytes(32).toString('hex');
    const proc = spawn(hc, buildRemoteHcArgs(['--bind', '0.0.0.0', '--port', String(port), '--auth-stdin', '--width', String(args.width), '--fps', String(args.fps), '--bitrate', String(args.bitrate)], { useStdin: true, timeout: 600 }), { stdio: ['pipe', 'ignore', 'ignore'] });
    try { proc.stdin.write(`${JSON.stringify({ token: hostTok, secret: hostSec })}\n`); proc.stdin.end(); } catch {}
    hostProc = proc;
    try {
      directConn = await connectDirectHost({
        addrs: info.addrs, port, token: hostTok, secret: hostSec, isCancelled: () => shuttingDown,
        onPacket: onHostPacket, onError: () => {},
        onClose: () => { directConn = null; if (!shuttingDown && wsSock && !wsSock.destroyed) setTimeout(() => { if (!shuttingDown && !directConn) startHost(); }, 450).unref?.(); },
      });
    } catch (e) { try { proc.kill('SIGTERM'); } catch {} pushClient({ t: 'status', code: 'error', message: `직접 스트림 연결 실패: ${e.message}` }); }
  });
};

const shutdown = (code = 0) => {
  if (shuttingDown) return;
  shuttingDown = true; clearInterval(pingTimer); clearTimeout(idleTimer); toIme('client_restore');
  try { directConn?.send(encodePacket({ type: MSG.CLOSE })); directConn?.close(); } catch {}
  decoder.stop(); audioPlayer.stop(); clipSync?.stop(); keyLock.stop();
  try { imeProc?.stdin?.end(); imeProc?.kill('SIGTERM'); } catch {}
  try { hostProc?.kill('SIGTERM'); } catch {}
  try { if (wsSock && !wsSock.destroyed) wsSock.end(); } catch {}
  server.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 500).unref?.();
};

const server = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
server.on('upgrade', (req, sock) => {
  let u; try { u = new URL(req.url || '/', 'http://127.0.0.1'); } catch { return sock.destroy(); }
  if (u.pathname !== '/ws' || !req.headers['sec-websocket-key'] || !tokEq(token, u.searchParams.get('token'))) { sock.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return sock.destroy(); }
  sock.setNoDelay(true);
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${computeWsAccept(String(req.headers['sec-websocket-key']))}\r\n\r\n`);
  clearTimeout(idleTimer); idleTimer = null;
  if (wsSock && !wsSock.destroyed) try { wsSock.destroy(); } catch {}
  wsSock = sock;
  for (const cached of [lastHello, lastIme, lastStatus]) if (cached) pushClient(cached);
  const parser = createWsFrameParser(({ opcode, payload }) => {
    if (opcode === 0x1) { try { handleClientMsg(JSON.parse(payload.toString('utf8'))); } catch {} }
    else if (opcode === 0x9) sock.write(encodeWsFrame(payload, 0xa));
    else if (opcode === 0x8) shutdown(0);
  });
  sock.on('data', (c) => { try { parser.push(c); } catch { sock.destroy(); } });
  const drop = () => { if (wsSock === sock) { wsSock = null; keyLock.stop(); toIme('client_restore'); idleTimer = setTimeout(() => shutdown(0), 2000); idleTimer.unref?.(); } };
  sock.on('close', drop); sock.on('error', drop);
});

process.on('SIGINT', () => shutdown(0)); process.on('SIGTERM', () => shutdown(0));
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  idleTimer = setTimeout(() => { if (!wsSock) shutdown(0); }, 15000); idleTimer.unref?.();
  pingTimer = setInterval(() => { if (directConn || hostProc) { const b = Buffer.allocUnsafe(8); b.writeDoubleBE(Date.now(), 0); toHost(encodePacket({ type: MSG.PING, seq: pSeq++, payload: b })); } }, 1500);
  pingTimer.unref?.();
  process.stdout.write(`${JSON.stringify({ ok: true, port, token, pid: process.pid, sid })}\n`);
  startHost();
});
