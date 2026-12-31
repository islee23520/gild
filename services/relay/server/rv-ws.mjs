import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractBearer, stripRelayBasePath } from './auth-routes.mjs';
import { createGithubAuth } from './github-auth.mjs';
import { computeWsAccept, createWsFrameParser, encodeWsFrame } from './ws-codec.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_STREAM_DIR = path.resolve(HERE, '../../../apps/desktop/mods/chat-layout/stream');
const HOME_STREAM_DIR = path.join(os.homedir(), '.config', 'herdr-app', 'mods', 'chat-layout', 'stream');
const PROBES_DIR = path.resolve(HERE, '../probes');
const HOME_PROVIDERS_DIR = path.join(os.homedir(), '.config', 'herdr-app', 'mods', 'chat-layout', 'providers');
const HC_BIN = process.env.HERDR_HC_BIN || 'hc';

const findStreamFile = (name) => [REPO_STREAM_DIR, HOME_STREAM_DIR].map((d) => path.join(d, name)).find((p) => fs.existsSync(p)) || '';
const findLocalHostScript = () => (process.env.GILD_RV_HOST_SCRIPT && fs.existsSync(process.env.GILD_RV_HOST_SCRIPT) ? process.env.GILD_RV_HOST_SCRIPT : findStreamFile('rv-host-server.mjs'));
const resolveProbesDir = () => [PROBES_DIR, HOME_PROVIDERS_DIR].find((d) => fs.existsSync(path.join(d, 'rv_input.py'))) || PROBES_DIR;

let directModPromise = null;
const loadDirectClient = async () => {
  if (!directModPromise) {
    const p = findStreamFile('rv-direct-client.mjs');
    if (!p) throw new Error('rv-direct-client.mjs not found');
    directModPromise = import(pathToFileURL(p).href);
  }
  return directModPromise;
};

let protoModPromise = null;
const loadProto = async () => {
  if (!protoModPromise) {
    const p = findStreamFile('rv-protocol.mjs');
    if (!p) throw new Error('rv-protocol.mjs not found');
    protoModPromise = import(pathToFileURL(p).href);
  }
  return protoModPromise;
};

const isWinMachine = (m) => /(?:^|[-_.])win(?:dows|\d*|$)/i.test(String(m || ''));
const tokEq = (a, b) => {
  const ab = Buffer.from(String(a || ''), 'utf8'), bb = Buffer.from(String(b || ''), 'utf8');
  return ab.length > 0 && ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
};
const validPort = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 0; };

const buildRemoteArgs = (machine, extraFlags, { useStdin = false, timeout = 20 } = {}) => {
  const base = ['exec', ...(useStdin ? ['-i'] : []), '--timeout', String(timeout), '--env', 'PYTHONDONTWRITEBYTECODE=1', '--on', machine, '--'];
  if (isWinMachine(machine)) {
    const ps = `$f=Join-Path $env:USERPROFILE '.config\\herdr-app\\mods\\chat-layout\\stream\\rv-host-server.mjs'; $d=Join-Path $env:USERPROFILE '.config\\herdr-app\\mods\\chat-layout\\providers'; $n=(Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source); if (-not $n) { $n=@('C:\\nvm4w\\nodejs\\node.exe','C:\\Program Files\\nodejs\\node.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1 }; if ($n -and (Test-Path $f)) { & $n $f --providers $d ${extraFlags.join(' ')} } else { exit 79 }`;
    return [...base, 'powershell', '-NoProfile', '-Command', ps];
  }
  const sh = `f="$HOME/.config/herdr-app/mods/chat-layout/stream/rv-host-server.mjs"; d="$HOME/.config/herdr-app/mods/chat-layout/providers"; n=$(command -v node 2>/dev/null || ls "$HOME/opt/node24/bin/node" "$HOME/.local/share/mise/shims/node" /opt/homebrew/bin/node /usr/local/bin/node 2>/dev/null | head -n 1); [ -n "$n" ] && [ -f "$f" ] && exec "$n" "$f" --providers "$d" ${extraFlags.join(' ')}; exit 79`;
  return [...base, 'sh', '-lc', sh];
};

const createH264ToJpegTranscoder = ({ onJpeg }) => {
  let proc = null, buf = Buffer.alloc(0), stopped = false;
  let lastW = 1280, lastH = 720, lastDisp = 0, lastFps = 20, lastEmitAt = 0;

  const start = () => {
    if (proc || stopped) return;
    proc = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-threads', '1',
      '-f', 'h264', '-i', 'pipe:0',
      '-vf', "scale='min(1280,iw)':-2",
      '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '7', '-flush_packets', '1', 'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'ignore'] });
    proc.stdout.on('data', (chunk) => {
      if (stopped) return;
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      for (;;) {
        const soi = buf.indexOf(Buffer.from([0xff, 0xd8]));
        if (soi < 0) { buf = Buffer.alloc(0); break; }
        if (soi > 0) buf = buf.subarray(soi);
        const eoi = buf.indexOf(Buffer.from([0xff, 0xd9]), 2);
        if (eoi < 0) { if (buf.length > 2 * 1024 * 1024) buf = Buffer.alloc(0); break; }
        const frame = buf.subarray(0, eoi + 2);
        buf = buf.subarray(eoi + 2);
        const now = Date.now();
        if (now - lastEmitAt >= 40) {
          lastEmitAt = now;
          onJpeg({ data: frame, width: lastW, height: lastH, dispIdx: lastDisp, fps: lastFps });
        }
      }
    });
    proc.on('error', () => { proc = null; });
    proc.on('exit', () => { proc = null; });
  };

  return {
    push(payload) {
      if (stopped || !payload || payload.length <= 8) return;
      lastW = payload.readUInt16BE(0) || lastW;
      lastH = payload.readUInt16BE(2) || lastH;
      lastDisp = payload.readUInt8(4);
      lastFps = payload.readUInt8(5) || lastFps;
      if (!proc) start();
      if (proc?.stdin?.writable && proc.stdin.writableLength < 524288) {
        try { proc.stdin.write(payload.subarray(8)); } catch {}
      }
    },
    stop() {
      stopped = true;
      try { proc?.stdin?.end(); } catch {}
      try { proc?.kill('SIGTERM'); } catch {}
      proc = null;
      buf = Buffer.alloc(0);
    },
  };
};

export const attachRemoteViewWsUpgrade = (server, {
  dataDir, authToken = '', githubAuth = null, ticketStore = null, basePath = '',
} = {}) => {
  const ghAuth = githubAuth || (dataDir ? createGithubAuth({ dataDir }) : null);
  const normBase = String(basePath || '').trim().replace(/\/+$/, '');
  const prefix = normBase ? (normBase.startsWith('/') ? normBase : `/${normBase}`) : '';

  server.on('upgrade', async (req, socket) => {
    let url;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch { socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return socket.destroy(); }
    if (stripRelayBasePath(url.pathname, prefix) !== '/api/remote-view/ws') return;

    const ticket = url.searchParams.get('ticket') || '';
    const bearer = extractBearer(req, url, { allowQueryToken: true, allowCookie: true });
    let authed = Boolean(ticket && ticketStore?.verify?.(ticket));
    if (!authed && authToken && tokEq(authToken, bearer)) authed = true;
    if (!authed && ghAuth && (await ghAuth.isConfigured())) authed = Boolean(bearer && (await ghAuth.verifyDeviceToken(bearer)));
    if (!authed && !authToken && !(ghAuth && (await ghAuth.isConfigured()))) authed = true;
    if (!authed) { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return socket.destroy(); }

    const wsKey = req.headers['sec-websocket-key'];
    if (!wsKey) { socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return socket.destroy(); }
    socket.setNoDelay(true);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${computeWsAccept(wsKey)}\r\n\r\n`);

    const proto = await loadProto().catch(() => null);
    if (!proto) return socket.destroy();
    const { MSG, createStdioFraming, decodeJsonPayload, decodePacket, encodeJsonPacket, encodePacket, encodeStdioFrame } = proto;

    const machine = String(url.searchParams.get('machine') || '').trim() || null;
    const width = Math.max(480, Math.min(3840, Number(url.searchParams.get('maxWidth') || 1920) || 1920));
    const fps = Math.max(10, Math.min(60, Number(url.searchParams.get('fps') || 60) || 60));
    const bitrate = Math.max(800, Math.min(24000, Number(url.searchParams.get('bitrate') || 14000) || 14000));
    const displayId = String(url.searchParams.get('displayId') || '').trim().slice(0, 64);

    let closed = false, child = null, direct = null, jpegMode = url.searchParams.get('codec') === 'jpeg', jpegSeq = 1;
    let transcoder = null;
    const pendingIn = [];

    const writeClientBin = (pktBuf) => {
      if (closed || socket.destroyed || socket.writableLength > 524288) return;
      try { socket.write(encodeWsFrame(pktBuf, 0x2)); } catch {}
    };
    const sendClientStatus = (code, extra = {}) => {
      writeClientBin(encodeJsonPacket(MSG.STATUS, { code, state: code, ...extra }));
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      try { transcoder?.stop(); } catch {}
      try { direct?.close(); } catch {}
      try { child?.kill('SIGTERM'); } catch {}
      try { socket.destroy(); } catch {}
    };

    const emitHostPacket = (pktBuf) => {
      if (closed) return;
      if (jpegMode) {
        try {
          const pkt = decodePacket(pktBuf);
          if (pkt.type === MSG.VIDEO_H264_KEY || pkt.type === MSG.VIDEO_H264_DELTA) {
            if (!transcoder) {
              transcoder = createH264ToJpegTranscoder({
                onJpeg: ({ data, width: w, height: h, dispIdx, fps: f }) => {
                  const hdr = Buffer.allocUnsafe(8);
                  hdr.writeUInt16BE(w & 0xffff, 0); hdr.writeUInt16BE(h & 0xffff, 2);
                  hdr.writeUInt8(dispIdx & 0xff, 4); hdr.writeUInt8(f & 0xff, 5); hdr.writeUInt16BE(0, 6);
                  writeClientBin(encodePacket({ type: MSG.VIDEO_JPEG, seq: jpegSeq++, payload: Buffer.concat([hdr, data]) }));
                },
              });
            }
            transcoder.push(pkt.payload);
            return;
          }
        } catch {}
      }
      writeClientBin(pktBuf);
    };

    const forwardIn = (payload) => {
      try {
        const pkt = decodePacket(payload);
        if (pkt.type === MSG.STREAM_CTRL) {
          const ctrl = decodeJsonPayload(pkt);
          if (ctrl?.codec === 'jpeg') jpegMode = true;
        }
      } catch {}
      if (direct) direct.send(payload);
      else if (child?.stdin?.writable) child.stdin.write(encodeStdioFrame(payload));
      else if (pendingIn.length < 32) pendingIn.push(payload);
    };

    const parseWs = createWsFrameParser((opcode, payload) => {
      if (closed) return;
      if (opcode === 0x8) return cleanup();
      if (opcode === 0x9) { try { socket.write(encodeWsFrame(payload, 0xa)); } catch {} return; }
      if (opcode === 0x2) forwardIn(payload);
    });
    socket.on('data', parseWs);
    socket.on('close', cleanup);
    socket.on('error', cleanup);

    if (!machine || machine === '__local__' || machine === 'local') {
      const script = findLocalHostScript();
      if (!script) { sendClientStatus('error', { message: 'rv-host-server.mjs not found' }); return cleanup(); }
      const safeDisp = /^[A-Za-z0-9_.:-]{1,64}$/.test(displayId) ? displayId : '';
      const localArgs = [script, '--stdio', '--providers', resolveProbesDir(), '--width', String(width), '--fps', String(fps), '--bitrate', String(bitrate), ...(safeDisp ? ['--display', safeDisp] : [])];
      child = spawn(process.execPath, localArgs, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
      const stdioFeed = createStdioFraming((pkt) => emitHostPacket(encodePacket(pkt)));
      child.stdout.on('data', (chunk) => { if (!closed) stdioFeed.push(chunk); });
      while (pendingIn.length && child.stdin?.writable) child.stdin.write(encodeStdioFrame(pendingIn.shift()));
      child.on('exit', cleanup); child.on('error', cleanup);
      return;
    }

    const safeDisp = /^[A-Za-z0-9_.:-]{1,64}$/.test(displayId) ? displayId : '';
    const probe = spawn(HC_BIN, buildRemoteArgs(machine, ['--probe-net'], { timeout: 15 }), { stdio: ['ignore', 'pipe', 'pipe'] });
    let bOut = '', bErr = '';
    probe.stdout.on('data', (c) => { bOut += c.toString('utf8'); });
    probe.stderr.on('data', (c) => { bErr += c.toString('utf8'); });
    probe.on('error', () => { sendClientStatus('error', { message: 'hc 실행 실패' }); cleanup(); });
    probe.on('exit', async (code) => {
      if (closed) return;
      let info = null;
      try { const l = bOut.trim().split('\n').reverse().find((x) => x.trim().startsWith('{')); if (l) info = JSON.parse(l); } catch {}
      const port = validPort(info?.port);
      if (!info?.ok || !port) {
        if (info?.consentRequired || info?.code === 'consent_required') sendClientStatus('consent_required', { consentRequired: true, message: '대상 머신에서 원격 화면 허용이 필요합니다.' });
        else sendClientStatus('error', { message: info?.error || bErr.trim().slice(-140) || `호스트 프로브 실패 (${code})` });
        return setTimeout(cleanup, 120);
      }
      const hostTok = crypto.randomBytes(24).toString('base64url');
      const hostSec = crypto.randomBytes(32).toString('hex');
      const tail = ['--bind', '0.0.0.0', '--port', String(port), '--auth-stdin', '--width', String(width), '--fps', String(fps), '--bitrate', String(bitrate), ...(safeDisp ? ['--display', safeDisp] : [])];
      child = spawn(HC_BIN, buildRemoteArgs(machine, tail, { useStdin: true, timeout: 600 }), { stdio: ['pipe', 'pipe', 'pipe'] });
      try { child.stdin.write(`${JSON.stringify({ token: hostTok, secret: hostSec })}\n`); child.stdin.end(); } catch {}
      child.on('exit', cleanup); child.on('error', cleanup);
      try {
        const { connectDirectHost } = await loadDirectClient();
        direct = await connectDirectHost({
          addrs: info.addrs, port, token: hostTok, secret: hostSec, isCancelled: () => closed,
          onPacket: emitHostPacket,
          onClose: cleanup,
          onError: () => { sendClientStatus('error', { message: '호스트 스트림 연결이 종료되었습니다.' }); setTimeout(cleanup, 100); },
        });
        while (pendingIn.length) direct.send(pendingIn.shift());
      } catch (e) {
        sendClientStatus('error', { message: `호스트 직결 실패: ${e?.message || e}` });
        setTimeout(cleanup, 120);
      }
    });
  });
};
