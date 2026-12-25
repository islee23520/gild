import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { extractBearer } from './auth-routes.mjs';
import { createGithubAuth } from './github-auth.mjs';
import { defaultExec } from './hc-bridge.mjs';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const HC_BIN = process.env.HERDR_HC_BIN || 'hc';

const PTY_BRIDGE_PY = [
  'import base64, fcntl, json, os, pty, select, signal, struct, subprocess, sys, termios',
  'addr, cols, rows, observe = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4] == "1"',
  'm_fd, s_fd = pty.openpty()',
  'fcntl.ioctl(s_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))',
  'env = {k: v for k, v in os.environ.items() if not k.startswith("HERDR_") and not k.startswith("HC_")}',
  'env["TERM"] = "xterm-256color"',
  'cmd = [sys.argv[5], "attach", "--history", "200"] + (["--observe"] if observe else []) + [addr]',
  'p = subprocess.Popen(cmd, stdin=s_fd, stdout=s_fd, stderr=s_fd, close_fds=True, env=env, preexec_fn=os.setsid)',
  'os.close(s_fd)',
  'in_fd = sys.stdin.fileno()',
  'out_fd = sys.stdout.fileno()',
  'os.set_blocking(m_fd, False)',
  'os.set_blocking(in_fd, False)',
  'in_buf = b""',
  'def cleanup(*_):',
  ' try: os.killpg(os.getpgid(p.pid), signal.SIGTERM)',
  ' except Exception: pass',
  'signal.signal(signal.SIGTERM, cleanup)',
  'signal.signal(signal.SIGINT, cleanup)',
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
  '     c = max(30, min(240, int(msg.get("cols", cols))))',
  '     rw = max(10, min(100, int(msg.get("rows", rows))))',
  '     try:',
  '      fcntl.ioctl(m_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rw, c, 0, 0))',
  '      os.killpg(os.getpgid(p.pid), signal.SIGWINCH)',
  '     except Exception: pass',
  '  if p.poll() is not None:',
  '   try:',
  '    rem = os.read(m_fd, 32768)',
  '    if rem: os.write(out_fd, rem)',
  '   except Exception: pass',
  '   break',
  'finally:',
  ' cleanup()',
  ' try: os.close(m_fd)',
  ' except Exception: pass',
].join('\n');

export const encodeWsFrame = (payload, opcode = 0x2) => {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    hdr = Buffer.alloc(4);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([hdr, data]);
};

export const createWsFrameParser = (onFrame) => {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let payload = buf.subarray(off + (masked ? 4 : 0), need);
      if (masked) {
        const mask = buf.subarray(off, off + 4);
        const out = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i += 1) out[i] = payload[i] ^ mask[i & 3];
        payload = out;
      }
      buf = buf.subarray(need);
      onFrame(opcode, payload);
    }
  };
};

const queryTerminalSize = async (address, execFn = defaultExec) => {
  try {
    const res = await execFn(HC_BIN, ['get', '--json', address], { timeout: 4000 });
    if (res.code === 0 && res.stdout.trim()) {
      const info = JSON.parse(res.stdout);
      const cols = Math.max(40, Math.min(240, Number(info.cols) || 100));
      const rows = Math.max(12, Math.min(100, Number(info.rows) || 32));
      return { cols, rows };
    }
  } catch {}
  return { cols: 100, rows: 32 };
};

const defaultSpawnPty = ({ address, cols, rows, observe }) => {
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
  basePath = process.env.HERDR_BASE_PATH || '',
  execFn = defaultExec,
  spawnPty = defaultSpawnPty,
} = {}) => {
  const normBase = String(basePath || '').trim().replace(/\/+$/, '');
  const prefix = normBase ? (normBase.startsWith('/') ? normBase : `/${normBase}`) : '';
  const ghAuth = githubAuth || (dataDir ? createGithubAuth({ dataDir }) : null);

  const checkAuth = async (req, url) => {
    const tok = extractBearer(req, url);
    if (authToken && tok === authToken) return true;
    const ghEnabled = ghAuth ? await ghAuth.isConfigured() : false;
    if (ghEnabled && tok && (await ghAuth.verifyDeviceToken(tok))) return true;
    return !authToken && !ghEnabled;
  };

  server.on('upgrade', async (req, socket) => {
    const reject = (code, msg) => {
      try { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`); } catch {}
      socket.destroy();
    };
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (prefix && (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))) {
      url.pathname = url.pathname.slice(prefix.length) || '/';
    }
    if (url.pathname !== '/api/pty/ws') return reject(404, 'Not Found');
    if (!(await checkAuth(req, url))) return reject(401, 'Unauthorized');
    const address = String(url.searchParams.get('address') || '').trim();
    const key = String(req.headers['sec-websocket-key'] || '').trim();
    if (!address || address.startsWith('dori://') || !key) return reject(400, 'Bad Request');

    const observe = url.searchParams.get('observe') === '1';
    const desktopSize = await queryTerminalSize(address, execFn);
    if (socket.destroyed) return;
    const reqCols = Number(url.searchParams.get('cols') || 0);
    const reqRows = Number(url.searchParams.get('rows') || 0);
    const cols = reqCols >= 40 && reqCols <= 240 ? reqCols : desktopSize.cols;
    const rows = reqRows >= 12 && reqRows <= 100 ? reqRows : desktopSize.rows;

    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    const sendFrame = (payload, opcode) => {
      if (!socket.destroyed && socket.writable) socket.write(encodeWsFrame(payload, opcode));
    };
    sendFrame(JSON.stringify({ type: 'meta', address, cols, rows, desktopCols: desktopSize.cols, desktopRows: desktopSize.rows }), 0x1);

    const child = spawnPty({ address, cols, rows, observe });
    const pingTimer = setInterval(() => sendFrame(Buffer.alloc(0), 0x9), 20000);
    pingTimer.unref?.();
    let closed = false;
    const teardown = () => {
      if (closed) return;
      closed = true;
      clearInterval(pingTimer);
      try { child.stdin?.end(); } catch {}
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { if (!child.killed) child.kill('SIGKILL'); } catch {} }, 1200).unref?.();
    };

    child.stdout?.on('data', (chunk) => sendFrame(chunk, 0x2));
    child.stderr?.on('data', (chunk) => sendFrame(chunk, 0x2));
    child.on('exit', (code) => {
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
        if (msg && (msg.type === 'input' || msg.type === 'resize') && child.stdin?.writable) {
          child.stdin.write(`${JSON.stringify(msg)}\n`);
        }
      } catch {
        if (child.stdin?.writable) child.stdin.write(`${JSON.stringify({ type: 'input', data: txt })}\n`);
      }
    });

    socket.on('data', parse);
    socket.on('end', () => { teardown(); socket.end(); });
    socket.on('close', teardown);
    socket.on('error', teardown);
  });
};
