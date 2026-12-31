import { spawn } from 'node:child_process';
import { extractBearer, stripRelayBasePath } from './auth-routes.mjs';
import { E2EE_V2_VERSION } from './e2ee.mjs';
import { createGithubAuth } from './github-auth.mjs';
import { defaultExec } from './hc-bridge.mjs';
import { computeWsAccept, createWsFrameParser, encodeWsFrame } from './ws-codec.mjs';

export { createWsFrameParser, encodeWsFrame };

const HC_BIN = process.env.HERDR_HC_BIN || 'hc';

export const PTY_BRIDGE_PY = [
  'import base64, fcntl, json, os, pty, select, signal, struct, subprocess, sys, termios',
  'addr, cols, rows, observe = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4] == "1"',
  'm_fd, s_fd = pty.openpty()',
  'fcntl.ioctl(s_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))',
  'env = {k: v for k, v in os.environ.items() if not k.startswith("HERDR_") and not k.startswith("HC_")}',
  'env["TERM"] = "xterm-256color"',
  'cmd = [sys.argv[5], "attach", "--history", "200"] + (["--observe"] if observe else []) + [addr]',
  'p = subprocess.Popen(cmd, stdin=s_fd, stdout=s_fd, stderr=s_fd, close_fds=True, env=env, preexec_fn=os.setsid)',
  'os.close(s_fd)',
  'in_fd, out_fd = sys.stdin.fileno(), sys.stdout.fileno()',
  'os.set_blocking(m_fd, False); os.set_blocking(in_fd, False)',
  'in_buf = b""',
  'def cleanup(signum=None, _=None):',
  ' try: os.killpg(os.getpgid(p.pid), signal.SIGTERM)',
  ' except Exception: pass',
  ' if signum is not None: raise SystemExit(0)',
  'signal.signal(signal.SIGTERM, cleanup); signal.signal(signal.SIGINT, cleanup)',
  'try:',
  ' while True:',
  '  r, _, _ = select.select([m_fd, in_fd], [], [], 0.25)',
  '  if m_fd in r:',
  '   try: chunk = os.read(m_fd, 32768)',
  '   except BlockingIOError: chunk = b""',
  '   except OSError: break',
  '   if not chunk: break',
  '   os.write(out_fd, chunk)',
  '  if in_fd in r:',
  '   try: raw = os.read(in_fd, 16384)',
  '   except BlockingIOError: raw = b""',
  '   except OSError: break',
  '   if not raw: break',
  '   in_buf += raw',
  '   while b"\\n" in in_buf:',
  '    line, in_buf = in_buf.split(b"\\n", 1)',
  '    try: msg = json.loads(line.decode("utf-8", "replace"))',
  '    except Exception: continue',
  '    if msg.get("type") == "input" and isinstance(msg.get("data"), str):',
  '     try: os.write(m_fd, msg["data"].encode("utf-8"))',
  '     except OSError: pass',
  '    elif msg.get("type") == "b64" and isinstance(msg.get("data"), str):',
  '     try: os.write(m_fd, base64.b64decode(msg["data"]))',
  '     except Exception: pass',
  '    elif msg.get("type") == "resize":',
  '     c, rw = max(30, min(240, int(msg.get("cols", cols)))), max(10, min(100, int(msg.get("rows", rows))))',
  '     try: fcntl.ioctl(m_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rw, c, 0, 0)); os.killpg(os.getpgid(p.pid), signal.SIGWINCH)',
  '     except Exception: pass',
  '  if p.poll() is not None:',
  '   try:',
  '    rem = os.read(m_fd, 32768)',
  '    if rem: os.write(out_fd, rem)',
  '   except Exception: pass',
  '   break',
  'finally:',
  ' cleanup()',
  ' try: p.wait(timeout=0.4)',
  ' except Exception:',
  '  try: os.killpg(os.getpgid(p.pid), signal.SIGKILL)',
  '  except Exception: pass',
  '  try: p.wait(timeout=0.4)',
  '  except Exception: pass',
  ' try: os.close(m_fd)',
  ' except Exception: pass',
].join('\n');

export const queryTerminalSize = async (address, execFn = defaultExec) => {
  try {
    const res = await execFn(HC_BIN, ['get', '--json', address], { timeout: 4000 });
    if (res.code === 0 && res.stdout.trim()) {
      const info = JSON.parse(res.stdout);
      return {
        cols: Math.max(40, Math.min(240, Number(info.cols) || 100)),
        rows: Math.max(12, Math.min(100, Number(info.rows) || 32)),
      };
    }
  } catch {}
  return { cols: 100, rows: 32 };
};

export const spawnLocalPty = ({ address, cols, rows, observe }) => {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  return spawn(py, ['-B', '-u', '-c', PTY_BRIDGE_PY, address, String(cols), String(rows), observe ? '1' : '0', HC_BIN], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
};

export const attachPtyUpgrade = (server, {
  dataDir,
  authToken = '',
  githubAuth = null,
  relayHub = null,
  ticketStore = null,
  saasGuard = null,
  basePath = process.env.HERDR_BASE_PATH || '',
  execFn = defaultExec,
  spawnPty = spawnLocalPty,
} = {}) => {
  const normBase = String(basePath || '').trim().replace(/\/+$/, '');
  const prefix = normBase ? (normBase.startsWith('/') ? normBase : `/${normBase}`) : '';
  const ghAuth = githubAuth || (dataDir ? createGithubAuth({ dataDir }) : null);
  const localActivePtys = new Map();

  const resolveRequireE2ee = () => Boolean(saasGuard ? saasGuard.requireE2ee : process.env.HERDR_REQUIRE_E2EE === '1');
  const getTotalActivePtys = (login) => {
    const key = String(login || '').trim().toLowerCase();
    return (localActivePtys.get(key) || 0) + (relayHub?.getActivePtyCount ? relayHub.getActivePtyCount(key) : 0);
  };

  const resolveAuthUser = async (req, url, { allowTicket = false } = {}) => {
    if (allowTicket && ticketStore && !resolveRequireE2ee()) {
      const tUser = ticketStore.verify(url.searchParams.get('ticket') || '');
      if (tUser) return tUser;
    }
    const tok = extractBearer(req, url, { allowQueryToken: allowTicket && process.env.HERDR_ALLOW_QUERY_TOKEN === '1' });
    if (authToken && tok === authToken) return { login: '__local__', id: 'static', kind: 'client', isLocalOwner: true };
    const ghEnabled = ghAuth ? await ghAuth.isConfigured() : false;
    if (ghEnabled && tok) {
      const dev = await ghAuth.verifyDeviceToken(tok);
      if (!dev) return null;
      const owner = ghAuth.isLocalOwner ? await ghAuth.isLocalOwner(dev.login) : true;
      return { ...dev, isLocalOwner: owner };
    }
    if (!authToken && !ghEnabled) return { login: '__local__', id: 'open', kind: 'client', isLocalOwner: true };
    return null;
  };

  server.on('upgrade', async (req, socket) => {
    const reject = (code, msg, jsonPayload = null) => {
      try {
        if (jsonPayload) {
          const body = JSON.stringify(jsonPayload);
          socket.write(`HTTP/1.1 ${code} ${msg}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
        } else {
          socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`);
        }
      } catch {}
      socket.destroy();
    };
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    url.pathname = stripRelayBasePath(url.pathname, prefix);

    if (url.pathname === '/api/host/ws') {
      if (!relayHub) return reject(404, 'Not Found');
      const authUser = await resolveAuthUser(req, url);
      if (!authUser || !authUser.login || authUser.login === '__local__') return reject(401, 'Unauthorized');
      if (authUser.kind !== 'host') return reject(403, 'Host Token Required');
      return relayHub.handleHostUpgrade(req, socket, authUser);
    }

    if (url.pathname === '/api/voice/ws' || url.pathname === '/api/remote-view/ws') return undefined;
    if (url.pathname !== '/api/pty/ws') return reject(404, 'Not Found');
    const authUser = await resolveAuthUser(req, url, { allowTicket: true });
    if (!authUser) return reject(401, 'Unauthorized');
    if (authUser.kind === 'host') return reject(403, 'Client Token Required');

    const requireE2ee = resolveRequireE2ee();
    const e2eeParam = String(req.headers['x-gild-e2ee'] || url.searchParams.get('e2ee') || '').trim();
    if (e2eeParam === 'v1') {
      return reject(426, 'Upgrade Required', { ok: false, code: 'upgrade_required', error: 'gild-e2ee-v2 required' });
    }
    const e2eeMode = e2eeParam === E2EE_V2_VERSION;
    if (requireE2ee && !e2eeMode) {
      return reject(403, 'Forbidden', { ok: false, code: 'e2ee_required', error: 'E2EE v2 envelope required' });
    }

    const address = String(url.searchParams.get('address') || '').trim();
    const key = String(req.headers['sec-websocket-key'] || '').trim();
    if (!address || address.startsWith('dori://') || address.startsWith('-') || !/^[A-Za-z0-9_.:@/-]+$/.test(address) || !key) return reject(400, 'Bad Request');

    const observe = url.searchParams.get('observe') === '1';
    const reqCols = Number(url.searchParams.get('cols') || 0);
    const reqRows = Number(url.searchParams.get('rows') || 0);
    const hostId = String(req.headers['x-gild-host'] || req.headers['x-gonow-host'] || url.searchParams.get('hostId') || '').trim();
    const loginKey = String(authUser.login || '__local__').trim().toLowerCase();
    const deviceId = String(authUser.id || req.headers['x-gild-device-id'] || req.headers['x-gonow-device-id'] || '').trim();

    if (saasGuard?.checkPtyQuota) {
      const q = saasGuard.checkPtyQuota(loginKey, getTotalActivePtys(loginKey));
      if (!q.ok) return reject(429, 'Too Many Requests', { ok: false, code: q.code, error: q.error });
    }

    if (relayHub && authUser.login && authUser.login !== '__local__' && relayHub.pickHost(authUser.login, hostId)) {
      socket.setNoDelay?.(true);
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${computeWsAccept(key)}\r\n\r\n`,
      );
      relayHub.proxyPtySocket({
        login: authUser.login,
        hostId,
        deviceId,
        address,
        cols: reqCols >= 40 && reqCols <= 240 ? reqCols : 0,
        rows: reqRows >= 12 && reqRows <= 100 ? reqRows : 0,
        observe,
        e2eeMode,
        clientSocket: socket,
      });
      return undefined;
    }

    if (requireE2ee) {
      return reject(403, 'Forbidden', { ok: false, code: 'e2ee_required', error: 'E2EE v2 relayed host required' });
    }
    if (!authUser.isLocalOwner) return reject(503, 'Host Offline');

    const desktopSize = await queryTerminalSize(address, execFn);
    if (socket.destroyed) return undefined;
    const cols = reqCols >= 40 && reqCols <= 240 ? reqCols : desktopSize.cols;
    const rows = reqRows >= 12 && reqRows <= 100 ? reqRows : desktopSize.rows;

    localActivePtys.set(loginKey, (localActivePtys.get(loginKey) || 0) + 1);

    socket.setNoDelay?.(true);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${computeWsAccept(key)}\r\n\r\n`,
    );

    const sendFrame = (payload, opcode) => {
      if (!socket.destroyed && socket.writable) socket.write(encodeWsFrame(payload, opcode));
    };
    sendFrame(JSON.stringify({ type: 'meta', address, cols, rows, desktopCols: desktopSize.cols, desktopRows: desktopSize.rows }), 0x1);

    const child = spawnPty({ address, cols, rows, observe });
    const pingTimer = setInterval(() => sendFrame(Buffer.alloc(0), 0x9), 20000);
    pingTimer.unref?.();
    let outChunks = [];
    let outBytes = 0;
    let outTimer = null;
    let lastFlushAt = 0;
    const flushOut = () => {
      if (outTimer) { clearTimeout(outTimer); outTimer = null; }
      if (!outChunks.length) return;
      const merged = outChunks.length === 1 ? outChunks[0] : Buffer.concat(outChunks, outBytes);
      outChunks = [];
      outBytes = 0;
      lastFlushAt = Date.now();
      sendFrame(merged, 0x2);
    };
    const queueOut = (chunk) => {
      if (closed || !chunk?.length) return;
      const now = Date.now();
      // Leading-edge immediate flush for interactive keystroke echoes so single-char output
      // never waits on the 4ms burst-coalescing timer, while sustained TUI redraw bursts still coalesce.
      if (!outChunks.length && chunk.length <= 4096 && (now - lastFlushAt) >= 8) {
        lastFlushAt = now;
        sendFrame(chunk, 0x2);
        return;
      }
      outChunks.push(chunk);
      outBytes += chunk.length;
      if (outBytes >= 16384) { flushOut(); return; }
      if (!outTimer) {
        outTimer = setTimeout(flushOut, 4);
        outTimer.unref?.();
      }
    };

    let closed = false;
    let childExited = false;
    let killTimer = null;
    let unregisterClient = () => {};
    const markChildExited = () => {
      childExited = true;
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };
    const teardown = () => {
      if (closed) return;
      closed = true;
      if (outTimer) { clearTimeout(outTimer); outTimer = null; }
      outChunks = [];
      outBytes = 0;
      clearInterval(pingTimer);
      unregisterClient();
      const nextCount = Math.max(0, (localActivePtys.get(loginKey) || 1) - 1);
      if (nextCount === 0) localActivePtys.delete(loginKey);
      else localActivePtys.set(loginKey, nextCount);
      try { child.stdin?.end(); } catch {}
      if (!childExited) {
        try { child.kill('SIGTERM'); } catch {}
        killTimer = setTimeout(() => {
          killTimer = null;
          if (!childExited) {
            try { child.kill('SIGKILL'); } catch {}
          }
        }, 1200);
        killTimer.unref?.();
      }
    };
    child.stdin?.on('error', teardown);
    child.on('error', () => {
      if (!child.pid) markChildExited();
      flushOut();
      sendFrame(JSON.stringify({ type: 'exit', code: 1 }), 0x1);
      sendFrame(Buffer.alloc(0), 0x8);
      try { socket.end(); } catch {}
      teardown();
    });
    child.on('close', markChildExited);
    if (relayHub?.registerClientSocket) {
      unregisterClient = relayHub.registerClientSocket(loginKey, {
        deviceId,
        hostId: 'local',
        kind: 'pty',
        close: () => {
          sendFrame(Buffer.alloc(0), 0x8);
          try { socket.end(); } catch {}
          teardown();
        },
      });
    }

    child.stdout?.on('data', queueOut);
    child.stderr?.on('data', queueOut);
    child.on('exit', (code) => {
      markChildExited();
      flushOut();
      sendFrame(JSON.stringify({ type: 'exit', code: code ?? 0 }), 0x1);
      sendFrame(Buffer.alloc(0), 0x8);
      socket.end();
      teardown();
    });

    const parse = createWsFrameParser((opcode, payload) => {
      if (opcode === 0x8) { teardown(); socket.end(); return; }
      if (opcode === 0x9) { sendFrame(payload, 0xa); return; }
      if (opcode !== 0x1 && opcode !== 0x2) return;
      if (opcode === 0x2) {
        if (child.stdin?.writable) child.stdin.write(`${JSON.stringify({ type: 'b64', data: payload.toString('base64') })}\n`);
        return;
      }
      const txt = payload.toString('utf8');
      try {
        const msg = JSON.parse(txt);
        if (msg && (msg.type === 'input' || msg.type === 'resize') && child.stdin?.writable) child.stdin.write(`${JSON.stringify(msg)}\n`);
      } catch {
        if (child.stdin?.writable) child.stdin.write(`${JSON.stringify({ type: 'input', data: txt })}\n`);
      }
    });

    socket.on('data', parse);
    socket.on('end', () => { teardown(); socket.end(); });
    socket.on('close', teardown);
    socket.on('error', teardown);
    return undefined;
  });
};
