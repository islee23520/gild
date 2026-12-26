import crypto from 'node:crypto';
import { computeSafetyCode, isValidPublicKey } from './e2ee.mjs';
import { computeWsAccept, createWsFrameParser, encodeWsFrame } from './ws-codec.mjs';

const RPC_TIMEOUT_MS = 28000;

export const createRelayHub = ({ hostTrustStore = null, saasGuard = null } = {}) => {
  const byLogin = new Map();

  const listHosts = (login) => {
    const key = String(login || '').trim().toLowerCase();
    const map = byLogin.get(key);
    if (!map) return [];
    return [...map.values()].map((h) => ({
      hostId: h.hostId,
      hostLabel: h.hostLabel,
      platform: h.platform,
      connectedAt: h.connectedAt,
      online: !h.socket.destroyed,
      e2eePubKey: h.e2eePubKey || '',
      e2eeSafetyCode: h.e2eeSafetyCode || '',
    }));
  };

  const disconnectUserHosts = (login) => {
    const key = String(login || '').trim().toLowerCase();
    const map = byLogin.get(key);
    if (!map) return 0;
    let count = 0;
    for (const h of [...map.values()]) {
      count += 1;
      try { h.socket.destroy(); } catch {}
    }
    byLogin.delete(key);
    return count;
  };

  const pickHost = (login, preferredHostId = '') => {
    const key = String(login || '').trim().toLowerCase();
    const map = byLogin.get(key);
    if (!map || map.size === 0) return null;
    if (preferredHostId && map.has(preferredHostId)) {
      const hit = map.get(preferredHostId);
      if (hit && !hit.socket.destroyed) return hit;
    }
    for (const h of map.values()) {
      if (!h.socket.destroyed) return h;
    }
    return null;
  };

  const handleHostUpgrade = (req, socket, authUser) => {
    const key = String(req.headers['sec-websocket-key'] || '').trim();
    if (!key || !authUser?.login) {
      try { socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); } catch {}
      return socket.destroy();
    }
    const login = String(authUser.login).trim().toLowerCase();
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const hostId = String(url.searchParams.get('hostId') || authUser.id || crypto.randomBytes(6).toString('hex')).slice(0, 64);
    const hostLabel = String(url.searchParams.get('label') || authUser.deviceName || hostId).slice(0, 64);
    const platform = String(url.searchParams.get('platform') || 'unknown').slice(0, 32);

    const existingBucket = byLogin.get(login);
    const isReconnect = Boolean(existingBucket && existingBucket.has(hostId));
    const currentOnline = existingBucket ? [...existingBucket.values()].filter((h) => !h.socket.destroyed).length : 0;
    if (saasGuard) {
      const q = saasGuard.checkHostQuota(login, currentOnline, isReconnect);
      if (!q.ok) {
        try { socket.write(`HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${JSON.stringify({ ok: false, code: q.code, error: q.error })}`); } catch {}
        return socket.destroy();
      }
    }

    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${computeWsAccept(key)}\r\n\r\n`,
    );

    const pendingRpc = new Map();
    const ptyStreams = new Map();
    const sendJson = (obj) => {
      if (!socket.destroyed && socket.writable) socket.write(encodeWsFrame(JSON.stringify(obj), 0x1));
    };

    const entry = {
      login,
      hostId,
      hostLabel,
      platform,
      connectedAt: new Date().toISOString(),
      socket,
      sendJson,
      pendingRpc,
      ptyStreams,
    };

    if (!byLogin.has(login)) byLogin.set(login, new Map());
    const prev = byLogin.get(login).get(hostId);
    if (prev && prev.socket !== socket) {
      try { prev.socket.destroy(); } catch {}
    }
    byLogin.get(login).set(hostId, entry);

    const ping = setInterval(() => {
      if (!socket.destroyed && socket.writable) socket.write(encodeWsFrame(Buffer.alloc(0), 0x9));
    }, 20000);
    ping.unref?.();

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      const bucket = byLogin.get(login);
      if (bucket && bucket.get(hostId) === entry) {
        bucket.delete(hostId);
        if (bucket.size === 0) byLogin.delete(login);
      }
      for (const [, p] of pendingRpc) {
        clearTimeout(p.timer);
        p.reject(new Error('host disconnected'));
      }
      pendingRpc.clear();
      for (const [, stream] of ptyStreams) stream.onClose?.();
      ptyStreams.clear();
    };

    const parse = createWsFrameParser((opcode, payload) => {
      if (opcode === 0x8) { cleanup(); socket.end(); return; }
      if (opcode === 0x9) { if (!socket.destroyed) socket.write(encodeWsFrame(payload, 0xa)); return; }
      if (opcode !== 0x1) return;
      let msg;
      try { msg = JSON.parse(payload.toString('utf8')); } catch { return; }
      if (msg.type === 'hello') {
        if (msg.hostLabel) entry.hostLabel = String(msg.hostLabel).slice(0, 64);
        if (msg.platform) entry.platform = String(msg.platform).slice(0, 32);
        entry.hcVerified = Boolean(msg.hcVerified);
        entry.hcVersion = String(msg.hcVersion || '').slice(0, 64);
        entry.hostFingerprint = String(msg.hostFingerprint || '').slice(0, 128);
        const pub = typeof msg.e2eePubKey === 'string' && isValidPublicKey(msg.e2eePubKey) ? msg.e2eePubKey.trim() : '';
        entry.e2eePubKey = pub;
        entry.e2eeSafetyCode = pub ? computeSafetyCode(pub) : '';
        if (hostTrustStore) {
          hostTrustStore.verifyHostHandshake({
            login, hostId: entry.hostId, hostLabel: entry.hostLabel, platform: entry.platform,
            hcVerified: entry.hcVerified, hcVersion: entry.hcVersion, hostFingerprint: entry.hostFingerprint,
            e2eePubKey: pub,
            pairingCode: String(msg.pairingCode || ''), isLocalOwner: Boolean(authUser.isLocalOwner),
          }).then((ver) => {
            if (!ver.ok) {
              sendJson({ type: 'error', code: ver.code, error: ver.error });
              cleanup();
              try { socket.end(); } catch {}
              return;
            }
            entry.trusted = true;
            sendJson({ type: 'welcome', login, hostId: entry.hostId, trusted: true });
          }).catch(() => { cleanup(); try { socket.end(); } catch {} });
          return;
        }
        sendJson({ type: 'welcome', login, hostId: entry.hostId });
      } else if (msg.type === 'rpc_res' && msg.id && pendingRpc.has(msg.id)) {
        const p = pendingRpc.get(msg.id);
        pendingRpc.delete(msg.id);
        clearTimeout(p.timer);
        p.resolve(msg);
      } else if (msg.type === 'pty_meta' && msg.sid && ptyStreams.has(msg.sid)) {
        ptyStreams.get(msg.sid).onMeta?.(msg);
      } else if (msg.type === 'pty_data' && msg.sid && ptyStreams.has(msg.sid)) {
        ptyStreams.get(msg.sid).onData?.(Buffer.from(String(msg.b64 || ''), 'base64'));
      } else if (msg.type === 'pty_exit' && msg.sid && ptyStreams.has(msg.sid)) {
        const st = ptyStreams.get(msg.sid);
        ptyStreams.delete(msg.sid);
        st.onExit?.(msg.code ?? 0);
      }
    });

    socket.on('data', parse);
    socket.on('end', () => { cleanup(); socket.end(); });
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    sendJson({ type: 'welcome', login, hostId });
  };

  const forwardHttp = async ({ login, hostId = '', method, pathWithQuery, bodyText = '', e2ee = null }) => {
    const host = pickHost(login, hostId);
    if (!host) return null;
    const id = crypto.randomBytes(10).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        host.pendingRpc.delete(id);
        reject(new Error('host RPC timeout'));
      }, RPC_TIMEOUT_MS);
      timer.unref?.();
      host.pendingRpc.set(id, { resolve, reject, timer });
      host.sendJson(e2ee ? { type: 'rpc_req', id, e2ee } : { type: 'rpc_req', id, method, path: pathWithQuery, body: bodyText });
    });
  };

  const proxyPtySocket = ({ login, hostId = '', address, cols, rows, observe, clientSocket }) => {
    const host = pickHost(login, hostId);
    if (!host) return false;
    const sid = crypto.randomBytes(10).toString('hex');
    const sendClient = (payload, op) => {
      if (!clientSocket.destroyed && clientSocket.writable) clientSocket.write(encodeWsFrame(payload, op));
    };
    const closeStream = () => {
      if (!host.ptyStreams.has(sid)) return;
      host.ptyStreams.delete(sid);
      host.sendJson({ type: 'pty_close', sid });
    };
    host.ptyStreams.set(sid, {
      onMeta: (m) => sendClient(JSON.stringify({ type: 'meta', address, cols: m.cols, rows: m.rows, desktopCols: m.desktopCols, desktopRows: m.desktopRows }), 0x1),
      onData: (buf) => sendClient(buf, 0x2),
      onExit: (code) => { sendClient(JSON.stringify({ type: 'exit', code }), 0x1); sendClient(Buffer.alloc(0), 0x8); clientSocket.end(); },
      onClose: () => { sendClient(Buffer.alloc(0), 0x8); clientSocket.end(); },
    });
    const parse = createWsFrameParser((opcode, payload) => {
      if (opcode === 0x8) { closeStream(); clientSocket.end(); return; }
      if (opcode === 0x9) { sendClient(payload, 0xa); return; }
      if (opcode === 0x2) {
        host.sendJson({ type: 'pty_input', sid, b64: payload.toString('base64') });
      } else if (opcode === 0x1) {
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.type === 'input') host.sendJson({ type: 'pty_input', sid, data: String(msg.data || '') });
          else if (msg.type === 'resize') host.sendJson({ type: 'pty_resize', sid, cols: msg.cols, rows: msg.rows });
        } catch {
          host.sendJson({ type: 'pty_input', sid, data: payload.toString('utf8') });
        }
      }
    });
    clientSocket.on('data', parse);
    clientSocket.on('end', () => { closeStream(); clientSocket.end(); });
    clientSocket.on('close', closeStream);
    clientSocket.on('error', closeStream);
    host.sendJson({ type: 'pty_open', sid, address, cols, rows, observe: Boolean(observe) });
    return true;
  };

  return { listHosts, pickHost, handleHostUpgrade, forwardHttp, proxyPtySocket, disconnectUserHosts };
};
