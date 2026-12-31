#!/usr/bin/env node
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchViewerWindow } from './rv-chromium.mjs';
import { connectDirectHost } from './rv-direct-client.mjs';
import {
  MSG, computeWsAccept, createStdioFraming, createWsFrameParser,
  decodePacket, encodeJsonPacket, encodePacket, encodeStdioFrame, encodeWsFrame,
} from './rv-protocol.mjs';

const STREAM_DIR = path.dirname(fileURLToPath(import.meta.url));
const VIEWER_DIR = path.join(STREAM_DIR, 'viewer');
const IDLE_CLOSE_MS = 15000;
const STATIC = {
  '/viewer-decoder.js': [path.join(VIEWER_DIR, 'viewer-decoder.js'), 'text/javascript; charset=utf-8'],
  '/viewer-input.js': [path.join(VIEWER_DIR, 'viewer-input.js'), 'text/javascript; charset=utf-8'],
  '/viewer-touch.js': [path.join(VIEWER_DIR, 'viewer-touch.js'), 'text/javascript; charset=utf-8'],
  '/viewer-app.js': [path.join(VIEWER_DIR, 'viewer-app.js'), 'text/javascript; charset=utf-8'],
  '/rv-keycodes.mjs': [path.join(STREAM_DIR, 'rv-keycodes.mjs'), 'text/javascript; charset=utf-8'],
};

const parseArgs = (argv) => {
  const out = { machine: '__local__', label: '', appHome: '', width: 1920, fps: 60, bitrate: 14000, noBrowser: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--no-browser') out.noBrowser = true;
    else if (a === '--machine' && v) { out.machine = v; i += 1; }
    else if (a === '--label' && v) { out.label = v; i += 1; }
    else if (a === '--app-home' && v) { out.appHome = v; i += 1; }
    else if (a === '--width' && v) { out.width = Math.max(320, Math.min(3840, Number(v) || 1280)); i += 1; }
    else if (a === '--fps' && v) { out.fps = Math.max(5, Math.min(60, Number(v) || 30)); i += 1; }
    else if (a === '--bitrate' && v) { out.bitrate = Math.max(500, Math.min(40000, Number(v) || 4500)); i += 1; }
  }
  return out;
};

const isFile = (p) => { try { return Boolean(p && fs.statSync(p).isFile()); } catch { return false; } };
const isWinMachine = (m) => /(?:^|[-_.])win(?:dows|\d*|$)/i.test(String(m || ''));
const tokEq = (a, b) => {
  const ab = Buffer.from(String(a || ''), 'utf8'), bb = Buffer.from(String(b || ''), 'utf8');
  return ab.length > 0 && ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
};
const safeUrl = (raw) => { try { return new URL(raw || '/', 'http://127.0.0.1'); } catch { return null; } };
const validPort = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 0; };
const cfgScript = (cfg) => `<script>window.__RV_CONFIG__=${JSON.stringify(cfg).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')};</script>`;

const findHc = () => {
  const name = process.platform === 'win32' ? 'hc.exe' : 'hc';
  const fromPath = String(process.env.PATH || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, name));
  const fixed = [
    path.join(os.homedir(), '.local', 'bin', 'hc'), '/opt/homebrew/bin/hc', '/usr/local/bin/hc',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'herdr-core', 'hc.exe') : '',
  ];
  return [...fromPath, ...fixed].find(isFile) || null;
};

const args = parseArgs(process.argv.slice(2));
const isLocal = !args.machine || args.machine === '__local__';
const providersDir = args.appHome ? path.join(args.appHome, 'mods', 'chat-layout', 'providers') : path.resolve(STREAM_DIR, '..', 'providers');
const label = args.label || (isLocal ? '로컬 화면' : args.machine);
const token = crypto.randomBytes(24).toString('base64url');
const wsClients = new Set();

let hostProc = null, directConn = null, imeProc = null, imeBuf = '', browser = null, idleTimer = null, shuttingDown = false;
let lastHello = null, lastStatus = null, lastIme = null, lastKey = null;

const sendRaw = (sock, buf) => { if (!sock.destroyed && sock.writable) sock.write(buf); };
const broadcast = (pktBuf) => { const fr = encodeWsFrame(pktBuf, 0x2); for (const s of wsClients) sendRaw(s, fr); };
const emitStatus = (obj) => { lastStatus = encodeJsonPacket(MSG.STATUS, { code: obj.code || obj.state || 'error', ...obj }); broadcast(lastStatus); };
const toHost = (pktBuf) => {
  if (directConn) return directConn.send(pktBuf);
  try { if (hostProc?.stdin?.writable) hostProc.stdin.write(encodeStdioFrame(pktBuf)); } catch {}
};
const toIme = (cmd) => { try { if (imeProc?.stdin?.writable) imeProc.stdin.write(`${JSON.stringify({ cmd })}\n`); } catch {} };

const onHostPacket = (raw) => {
  try {
    const pkt = decodePacket(raw);
    if (pkt.type === MSG.HELLO) lastHello = raw;
    else if (pkt.type === MSG.STATUS) lastStatus = raw;
    else if (pkt.type === MSG.IME_STATE) lastIme = raw;
    else if (pkt.type === MSG.VIDEO_H264_KEY) lastKey = raw;
  } catch {}
  broadcast(raw);
};

const ensureIme = () => {
  if (imeProc || shuttingDown) return;
  const script = [path.join(STREAM_DIR, 'rv_ime.py'), path.join(providersDir, 'rv_ime.py')].find(isFile);
  if (!script) return;
  const proc = spawn(process.platform === 'win32' ? 'python' : 'python3', ['-B', script, '--worker'], { stdio: ['pipe', 'pipe', 'ignore'] });
  imeProc = proc;
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    imeBuf += chunk;
    let i;
    while ((i = imeBuf.indexOf('\n')) >= 0) {
      const line = imeBuf.slice(0, i).trim();
      imeBuf = imeBuf.slice(i + 1);
      if (!line) continue;
      try { if (JSON.parse(line)?.t === 'local_ime_intercepted') toHost(encodeJsonPacket(MSG.IME_SET, { action: 'toggle' })); } catch {}
    }
  });
  proc.on('exit', () => { if (imeProc === proc) imeProc = null; });
  proc.on('error', () => { if (imeProc === proc) imeProc = null; });
};

const buildRemoteHcArgs = (extraFlags, { useStdin = false, timeout = 20 } = {}) => {
  const base = ['exec', ...(useStdin ? ['-i'] : []), '--timeout', String(timeout), '--env', 'PYTHONDONTWRITEBYTECODE=1', '--on', args.machine, '--'];
  if (isWinMachine(args.machine)) {
    const ps = `$f=Join-Path $env:USERPROFILE '.config\\herdr-app\\mods\\chat-layout\\stream\\rv-host-server.mjs'; $d=Join-Path $env:USERPROFILE '.config\\herdr-app\\mods\\chat-layout\\providers'; $n=(Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source); if (-not $n) { $n=@('C:\\nvm4w\\nodejs\\node.exe','C:\\Program Files\\nodejs\\node.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1 }; if ($n -and (Test-Path $f)) { & $n $f --providers $d ${extraFlags.join(' ')} } else { exit 79 }`;
    return [...base, 'powershell', '-NoProfile', '-Command', ps];
  }
  const sh = `f="$HOME/.config/herdr-app/mods/chat-layout/stream/rv-host-server.mjs"; d="$HOME/.config/herdr-app/mods/chat-layout/providers"; n=$(command -v node 2>/dev/null || ls "$HOME/opt/node24/bin/node" "$HOME/.local/share/mise/shims/node" /opt/homebrew/bin/node /usr/local/bin/node 2>/dev/null | head -n 1); [ -n "$n" ] && [ -f "$f" ] && exec "$n" "$f" --providers "$d" ${extraFlags.join(' ')}; exit 79`;
  return [...base, 'sh', '-lc', sh];
};

const startRemoteDirect = () => {
  const hc = findHc();
  if (!hc) return emitStatus({ state: 'error', error: 'hc CLI를 찾을 수 없습니다 (~/.local/bin/hc 확인).' });
  if (hostProc) { try { hostProc.kill('SIGTERM'); } catch {} hostProc = null; }
  const [w, f, br] = [Math.round(args.width), Math.round(args.fps), Math.round(args.bitrate)].map(String);
  const probe = spawn(hc, buildRemoteHcArgs(['--probe-net'], { timeout: 15 }), { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  probe.stdout.on('data', (c) => { out += c.toString('utf8'); });
  probe.stderr.on('data', (c) => { err += c.toString('utf8'); });
  probe.on('error', (e) => emitStatus({ state: 'error', error: `호스트 실행 오류: ${e.message}` }));
  probe.on('exit', async (code) => {
    if (shuttingDown) return;
    if (code === 79) return emitStatus({ state: 'error', title: '호스트 스트리머 미설치', error: `${args.machine}에 rv-host-server.mjs가 배포되지 않았습니다.` });
    let info = null;
    try { const line = out.trim().split('\n').reverse().find((l) => l.trim().startsWith('{')); if (line) info = JSON.parse(line); } catch {}
    const port = validPort(info?.port);
    if (!info || !info.ok || !port) {
      if (info?.consentRequired || info?.code === 'consent_required') return emitStatus({ code: 'consent_required', consentRequired: true, error: '대상 머신에서 원격 화면 공유 동의를 승인해 주세요.' });
      return emitStatus({ state: 'error', error: info?.error || err.trim().slice(-200) || `호스트 프로브 실패 (code ${code})` });
    }
    const hostTok = crypto.randomBytes(24).toString('base64url');
    const hostSec = crypto.randomBytes(32).toString('hex');
    const proc = spawn(hc, buildRemoteHcArgs(['--bind', '0.0.0.0', '--port', String(port), '--auth-stdin', '--width', w, '--fps', f, '--bitrate', br], { useStdin: true, timeout: 600 }), { stdio: ['pipe', 'pipe', 'pipe'] });
    try { proc.stdin.write(`${JSON.stringify({ token: hostTok, secret: hostSec })}\n`); proc.stdin.end(); } catch {}
    hostProc = proc;
    proc.on('exit', () => {
      if (hostProc === proc) hostProc = null;
      if (!shuttingDown && !directConn && wsClients.size > 0) setTimeout(() => { if (!shuttingDown && !hostProc && !directConn && wsClients.size > 0) startRemoteDirect(); }, 400).unref?.();
    });
    try {
      directConn = await connectDirectHost({
        addrs: info.addrs, port, token: hostTok, secret: hostSec, isCancelled: () => shuttingDown,
        onPacket: onHostPacket,
        onClose: () => {
          directConn = null;
          if (!shuttingDown && wsClients.size > 0) setTimeout(() => { if (!shuttingDown && !directConn && wsClients.size > 0) startRemoteDirect(); }, 350).unref?.();
        },
        onError: () => {},
      });
    } catch (e) {
      try { proc.kill('SIGTERM'); } catch {}
      emitStatus({ state: 'error', error: `직접 스트림 연결 실패: ${e.message}` });
    }
  });
};

const startHost = () => {
  if (!isLocal) return startRemoteDirect();
  const [w, f, br] = [Math.round(args.width), Math.round(args.fps), Math.round(args.bitrate)].map(String);
  const hostScript = path.join(STREAM_DIR, 'rv-host-server.mjs');
  if (!isFile(hostScript)) return emitStatus({ state: 'error', error: '로컬 rv-host-server.mjs 파일을 찾을 수 없습니다.' });
  const proc = spawn(process.execPath, [hostScript, '--stdio', '--providers', providersDir, '--width', w, '--fps', f, '--bitrate', br], { stdio: ['pipe', 'pipe', 'pipe'] });
  hostProc = proc;
  const feed = createStdioFraming((pkt) => onHostPacket(encodePacket(pkt)));
  proc.stdout.on('data', (c) => feed.push(c));
  proc.on('error', (e) => emitStatus({ state: 'error', error: `로컬 스트림 오류: ${e.message}` }));
  proc.on('exit', (code) => { if (!shuttingDown && hostProc === proc) { hostProc = null; if (code !== 0) emitStatus({ state: 'error', error: `로컬 스트림 종료 (code ${code})` }); } });
};

const onLocal = (raw) => {
  if (isLocal) return;
  let msg = null;
  try { msg = JSON.parse(raw); } catch { return; }
  if (typeof msg?.local !== 'string') return;
  if (msg.local === 'blur' || msg.bindTargetIme === false) toIme('client_restore');
  else if (msg.local === 'focus') { ensureIme(); toIme('client_suspend'); }
  else if (msg.local === 'heartbeat') { ensureIme(); toIme('client_heartbeat'); }
};

const shutdown = (code = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(idleTimer);
  toIme('client_restore');
  try { directConn?.send(encodePacket({ type: MSG.CLOSE })); directConn?.close(); } catch {}
  try { imeProc?.stdin?.end(); imeProc?.kill('SIGTERM'); } catch {}
  try { hostProc?.kill('SIGTERM'); } catch {}
  browser?.cleanup?.();
  for (const s of wsClients) { try { s.destroy(); } catch {} }
  server.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 800).unref?.();
};

const server = http.createServer((req, res) => {
  const url = safeUrl(req.url);
  if (!url) { res.writeHead(400); return res.end('Bad Request'); }
  if (url.pathname === '/' || url.pathname === '/viewer.html') {
    if (!tokEq(token, url.searchParams.get('token'))) { res.writeHead(403); return res.end('Forbidden'); }
    let html = '';
    try { html = fs.readFileSync(path.join(VIEWER_DIR, 'viewer.html'), 'utf8'); } catch { res.writeHead(500); return res.end('viewer.html missing'); }
    const cfg = { token, label, machine: args.machine, isLocal, width: args.width, fps: args.fps, bitrateKbps: args.bitrate, clientOs: process.platform, bindTargetIme: !isLocal };
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(html.replace('<!--__RV_CONFIG__-->', cfgScript(cfg)));
  }
  const hit = STATIC[url.pathname];
  if (!hit || !isFile(hit[0])) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': hit[1], 'Cache-Control': 'no-store' });
  fs.createReadStream(hit[0]).pipe(res);
});

server.on('upgrade', (req, sock) => {
  const url = safeUrl(req.url);
  const key = req.headers['sec-websocket-key'];
  if (!url || url.pathname !== '/ws' || !key || !tokEq(token, url.searchParams.get('token'))) { sock.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return sock.destroy(); }
  sock.setNoDelay(true);
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${computeWsAccept(String(key))}\r\n\r\n`);
  clearTimeout(idleTimer); idleTimer = null;
  wsClients.add(sock);
  for (const cached of [lastHello, lastStatus, lastIme, lastKey]) if (cached) sendRaw(sock, encodeWsFrame(cached, 0x2));
  const wsParser = createWsFrameParser(({ opcode, payload }) => {
    if (opcode === 0x2) toHost(payload);
    else if (opcode === 0x1) onLocal(payload.toString('utf8'));
    else if (opcode === 0x9) sendRaw(sock, encodeWsFrame(payload, 0xa));
    else if (opcode === 0x8) { sendRaw(sock, encodeWsFrame(Buffer.alloc(0), 0x8)); sock.end(); }
  });
  sock.on('data', (chunk) => { try { wsParser.push(chunk); } catch { sock.destroy(); } });
  const onDrop = () => {
    wsClients.delete(sock);
    if (wsClients.size === 0) {
      toIme('client_restore');
      if (!idleTimer && !shuttingDown) { idleTimer = setTimeout(() => shutdown(0), IDLE_CLOSE_MS); idleTimer.unref?.(); }
    }
  };
  sock.on('close', onDrop); sock.on('error', onDrop);
});

process.on('SIGINT', () => shutdown(0)); process.on('SIGTERM', () => shutdown(0));
process.on('exit', () => browser?.cleanup?.());

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`;
  console.log(JSON.stringify({ ok: true, url, port, machine: args.machine, label }));
  startHost();
  if (!args.noBrowser) browser = launchViewerWindow({ url, title: `Gild Remote View — ${label}` });
});
