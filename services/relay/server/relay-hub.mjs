import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyRelayEnvelope,
  computeSafetyCode,
  E2EE_V2_VERSION,
  isE2eeV2BinaryFrame,
  isE2eeV2Envelope,
  isE2eeV2Handshake,
  isValidPublicKey,
} from './e2ee.mjs';
import { computeWsAccept, createWsFrameParser, encodeWsFrame } from './ws-codec.mjs';

const RPC_TIMEOUT_MS = 28000;
const SSE_KEEPALIVE_MS = 15000;
const SAFE_REASON_RE = /^[a-z0-9_.:-]{1,48}$/i;
const SAFE_EVENT_NAME_RE = /^[a-z0-9_.:-]{1,64}$/i;

const encodeWsClose = (code = 1000, reason = '') => {
  const reasonBuf = Buffer.from(String(reason || '').slice(0, 64), 'utf8');
  const out = Buffer.allocUnsafe(2 + reasonBuf.length);
  out.writeUInt16BE(code, 0);
  reasonBuf.copy(out, 2);
  return encodeWsFrame(out, 0x8);
};

const sanitizeResync = (msg) => ({
  type: 'resync',
  reason: SAFE_REASON_RE.test(String(msg?.reason || '')) ? String(msg.reason) : 'buffer_overflow',
  latestSeq: Number.isSafeInteger(Number(msg?.latestSeq)) ? Number(msg.latestSeq) : 0,
  ts: Number.isFinite(Number(msg?.ts)) ? Number(msg.ts) : Date.now(),
});

const relayError = (code, status, message = code) => {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
};

export const createRelayHub = ({ hostTrustStore = null, saasGuard = null } = {}) => {
  const byLogin = new Map();
  const activeClients = new Map(); // login -> Set<{ deviceId, hostId, hostCoreId, kind, close }>
  const revokedHostsByLogin = new Map(); // login -> Set<hostId | hostCoreId>
  let revokedStorePath = '';
  let revokedStoreCorrupt = false;

  const saveRevokedStore = () => {
    if (!revokedStorePath) return;
    try {
      const obj = {};
      for (const [k, set] of revokedHostsByLogin.entries()) {
        if (set.size > 0) obj[k] = [...set];
      }
      fs.mkdirSync(path.dirname(revokedStorePath), { recursive: true });
      const tmp = `${revokedStorePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ revoked: obj }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, revokedStorePath);
      revokedStoreCorrupt = false;
    } catch (err) {
      revokedStoreCorrupt = true;
      console.error(`[relay-hub] failed to save revoked-hosts store (${revokedStorePath}):`, err?.message || err);
      throw err;
    }
  };

  const attachRevokedStore = (filePath) => {
    revokedStorePath = String(filePath || '').trim();
    revokedStoreCorrupt = false;
    if (!revokedStorePath) return;
    let raw = '';
    try {
      raw = fs.readFileSync(revokedStorePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return;
      revokedStoreCorrupt = true;
      console.error(`[relay-hub] failed to read revoked-hosts store (${revokedStorePath}):`, err?.message || err);
      throw err;
    }
    try {
      const parsed = JSON.parse(raw);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        (parsed.revoked !== undefined && (typeof parsed.revoked !== 'object' || parsed.revoked === null || Array.isArray(parsed.revoked)))
      ) {
        throw new Error('Malformed revoked-hosts store structure');
      }
      const rec = parsed.revoked || {};
      for (const [k, arr] of Object.entries(rec)) {
        if (!Array.isArray(arr)) {
          throw new Error(`Malformed revoked-hosts entry for ${k}`);
        }
        const cleanLogin = String(k || '').trim().toLowerCase();
        if (!cleanLogin) continue;
        if (!revokedHostsByLogin.has(cleanLogin)) revokedHostsByLogin.set(cleanLogin, new Set());
        const set = revokedHostsByLogin.get(cleanLogin);
        for (const id of arr) {
          const clean = String(id || '').trim();
          if (clean) set.add(clean);
        }
      }
    } catch (err) {
      revokedStoreCorrupt = true;
      console.error(`[relay-hub] corrupt revoked-hosts store (${revokedStorePath}):`, err?.message || err);
      throw err;
    }
  };

  const markHostRevoked = (login, ids = []) => {
    const key = String(login || '').trim().toLowerCase();
    if (!key) return;
    let changed = false;
    for (const raw of ids) {
      const id = String(raw || '').trim();
      if (!id) continue;
      if (!revokedHostsByLogin.has(key)) revokedHostsByLogin.set(key, new Set());
      const set = revokedHostsByLogin.get(key);
      if (!set.has(id)) {
        set.add(id);
        changed = true;
      }
    }
    if (changed) saveRevokedStore();
  };

  const unrevokeHost = (login, ids = []) => {
    const key = String(login || '').trim().toLowerCase();
    const set = revokedHostsByLogin.get(key);
    if (!set) return;
    let changed = false;
    for (const raw of ids) {
      const id = String(raw || '').trim();
      if (id && set.delete(id)) changed = true;
    }
    if (set.size === 0) revokedHostsByLogin.delete(key);
    if (changed) saveRevokedStore();
  };

  const isHostRevoked = (login, hostId = '', hostCoreId = '') => {
    if (revokedStoreCorrupt) return true;
    const key = String(login || '').trim().toLowerCase();
    const set = revokedHostsByLogin.get(key);
    if (!set || set.size === 0) return false;
    const h = String(hostId || '').trim();
    const c = String(hostCoreId || '').trim();
    return Boolean((h && set.has(h)) || (c && set.has(c)));
  };

  const registerClientSocket = (login, conn) => {
    const key = String(login || '').trim().toLowerCase();
    if (!key || !conn) return () => {};
    if (!activeClients.has(key)) activeClients.set(key, new Set());
    const set = activeClients.get(key);
    set.add(conn);
    return () => {
      set.delete(conn);
      if (set.size === 0) activeClients.delete(key);
    };
  };

  const getActivePtyCount = (login) => {
    const key = String(login || '').trim().toLowerCase();
    const set = activeClients.get(key);
    if (!set) return 0;
    let count = 0;
    for (const c of set) if (c.kind === 'pty') count += 1;
    return count;
  };

  const listHosts = (login) => {
    const key = String(login || '').trim().toLowerCase();
    const map = byLogin.get(key);
    if (!map) return [];
    return [...map.values()].map((h) => ({
      hostId: h.hostId,
      hostCoreId: h.hostCoreId || '',
      hostLabel: h.hostLabel,
      platform: h.platform,
      connectedAt: h.connectedAt,
      online: !h.socket.destroyed,
      e2eePubKey: h.e2eePubKey || '',
      e2eeSafetyCode: h.e2eeSafetyCode || '',
      e2eeVersion: h.e2eeVersion || '',
      transport: 'relay',
    }));
  };

  const disconnectUserHosts = (login) => {
    const key = String(login || '').trim().toLowerCase();
    const clients = activeClients.get(key);
    if (clients) {
      for (const c of [...clients]) {
        try { c.close?.('account_revoked'); } catch {}
      }
      activeClients.delete(key);
    }
    const map = byLogin.get(key);
    if (!map) return 0;
    let count = 0;
    for (const h of [...map.values()]) {
      count += 1;
      try { h.sendJson({ type: 'revoked', scope: 'account', ts: Date.now() }); } catch {}
      try { h.socket.destroy(); } catch {}
    }
    byLogin.delete(key);
    return count;
  };

  const revokeDevice = (login, deviceId) => {
    const key = String(login || '').trim().toLowerCase();
    const targetDev = String(deviceId || '').trim();
    if (!key || !targetDev) return { disconnectedClients: 0, disconnectedHosts: 0, notifiedHosts: 0 };
    let disconnectedClients = 0;
    const clients = activeClients.get(key);
    if (clients) {
      for (const c of [...clients]) {
        if (c.deviceId === targetDev) {
          disconnectedClients += 1;
          clients.delete(c);
          try { c.close?.('device_revoked'); } catch {}
        }
      }
      if (clients.size === 0) activeClients.delete(key);
    }
    let disconnectedHosts = 0;
    let notifiedHosts = 0;
    const map = byLogin.get(key);
    if (map) {
      for (const [hid, h] of [...map.entries()]) {
        if (h.deviceId === targetDev) {
          disconnectedHosts += 1;
          map.delete(hid);
          try { h.sendJson({ type: 'revoked', scope: 'host', hostId: h.hostId, deviceId: targetDev, ts: Date.now() }); } catch {}
          try { h.socket.destroy(); } catch {}
        } else if (!h.socket.destroyed) {
          notifiedHosts += 1;
          try { h.sendJson({ type: 'device_revoked', deviceId: targetDev, ts: Date.now() }); } catch {}
        }
      }
      if (map.size === 0) byLogin.delete(key);
    }
    return { disconnectedClients, disconnectedHosts, notifiedHosts };
  };

  const revokeHost = (login, hostIdOrCoreId, extraIds = []) => {
    const key = String(login || '').trim().toLowerCase();
    const target = String(hostIdOrCoreId || '').trim();
    if (!key || !target) return { disconnectedHosts: 0, disconnectedClients: 0 };
    const map = byLogin.get(key);
    let disconnectedHosts = 0;
    let disconnectedClients = 0;
    const matchedIds = new Set([target, ...extraIds.map((v) => String(v || '').trim()).filter(Boolean)]);
    if (map) {
      for (const [hid, h] of [...map.entries()]) {
        if (h.hostId === target || (h.hostCoreId && h.hostCoreId === target)) {
          disconnectedHosts += 1;
          matchedIds.add(h.hostId);
          if (h.hostCoreId) matchedIds.add(h.hostCoreId);
          map.delete(hid);
          try { h.sendJson({ type: 'revoked', scope: 'host', hostId: h.hostId, hostCoreId: h.hostCoreId || '', ts: Date.now() }); } catch {}
          try { h.socket.destroy(); } catch {}
        }
      }
      if (map.size === 0) byLogin.delete(key);
    }
    markHostRevoked(key, [...matchedIds]);
    const clients = activeClients.get(key);
    if (clients && matchedIds.size > 0) {
      for (const c of [...clients]) {
        if (matchedIds.has(c.hostId) || (c.hostCoreId && matchedIds.has(c.hostCoreId))) {
          disconnectedClients += 1;
          clients.delete(c);
          try { c.close?.('host_revoked'); } catch {}
        }
      }
      if (clients.size === 0) activeClients.delete(key);
    }
    return { disconnectedHosts, disconnectedClients, revoked: true };
  };

  const pickHost = (login, preferredHostId = '') => {
    const key = String(login || '').trim().toLowerCase();
    const map = byLogin.get(key);
    if (!map || map.size === 0) return null;
    const pref = String(preferredHostId || '').trim();
    if (pref) {
      if (map.has(pref)) {
        const hit = map.get(pref);
        if (hit && !hit.socket.destroyed) return hit;
      }
      for (const h of map.values()) {
        if (h.hostCoreId && h.hostCoreId === pref && !h.socket.destroyed) return h;
      }
      return null;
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
    const hostCoreId = String(url.searchParams.get('hostCoreId') || url.searchParams.get('coreId') || '').trim().slice(0, 128);
    const hostLabel = String(url.searchParams.get('label') || authUser.deviceName || hostId).slice(0, 64);
    const platform = String(url.searchParams.get('platform') || 'unknown').slice(0, 32);

    if (isHostRevoked(login, hostId, hostCoreId)) {
      const body = JSON.stringify({ ok: false, code: 'host_revoked', error: 'Host has been revoked and must be re-paired' });
      try { socket.write(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`); } catch {}
      return socket.destroy();
    }

    const existingBucket = byLogin.get(login);
    const isReconnect = Boolean(existingBucket && (existingBucket.has(hostId) || (hostCoreId && [...existingBucket.values()].some((h) => h.hostCoreId === hostCoreId))));
    const currentOnline = existingBucket ? [...existingBucket.values()].filter((h) => !h.socket.destroyed).length : 0;
    if (saasGuard) {
      const q = saasGuard.checkHostQuota(login, currentOnline, isReconnect);
      if (!q.ok) {
        try { socket.write(`HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${JSON.stringify({ ok: false, code: q.code, error: q.error })}`); } catch {}
        return socket.destroy();
      }
    }

    socket.setNoDelay?.(true);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${computeWsAccept(key)}\r\n\r\n`,
    );

    const pendingRpc = new Map();
    const ptyStreams = new Map();
    const sseStreams = new Map();
    const sendJson = (obj) => {
      if (!socket.destroyed && socket.writable) socket.write(encodeWsFrame(JSON.stringify(obj), 0x1));
    };

    const entry = {
      login,
      deviceId: String(authUser.id || ''),
      hostId,
      hostCoreId,
      hostLabel,
      platform,
      e2eeVersion: '',
      connectedAt: new Date().toISOString(),
      socket,
      sendJson,
      pendingRpc,
      ptyStreams,
      sseStreams,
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
      for (const [, stream] of sseStreams) stream.onClose?.();
      sseStreams.clear();
    };

    const dispatchSse = (msg) => {
      const targets = msg.sid && msg.sid !== '*'
        ? (sseStreams.has(msg.sid) ? [sseStreams.get(msg.sid)] : [])
        : [...sseStreams.values()];
      for (const st of targets) st.onEvent?.(msg);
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
        const core = String(msg.hostCoreId || msg.coreId || entry.hostCoreId || '').trim().slice(0, 128);
        if (core) entry.hostCoreId = core;
        if (msg.e2eeVersion) entry.e2eeVersion = String(msg.e2eeVersion).trim().slice(0, 32);
        entry.hcVerified = Boolean(msg.hcVerified);
        entry.hcVersion = String(msg.hcVersion || '').slice(0, 64);
        entry.hostFingerprint = String(msg.hostFingerprint || '').slice(0, 128);
        const pub = typeof msg.e2eePubKey === 'string' && isValidPublicKey(msg.e2eePubKey) ? msg.e2eePubKey.trim() : '';
        entry.e2eePubKey = pub;
        entry.e2eeSafetyCode = pub ? computeSafetyCode(pub) : '';
        if (isHostRevoked(login, entry.hostId, entry.hostCoreId)) {
          sendJson({ type: 'error', code: 'host_revoked', error: 'Host has been revoked and must be re-paired' });
          cleanup();
          try { socket.end(); } catch {}
          return;
        }
        if (hostTrustStore) {
          hostTrustStore.verifyHostHandshake({
            login, hostId: entry.hostId, hostCoreId: entry.hostCoreId, hostLabel: entry.hostLabel,
            platform: entry.platform, hcVerified: entry.hcVerified, hcVersion: entry.hcVersion,
            hostFingerprint: entry.hostFingerprint, e2eePubKey: pub,
            pairingCode: String(msg.pairingCode || ''), isLocalOwner: Boolean(authUser.isLocalOwner),
          }).then((ver) => {
            if (!ver.ok) {
              sendJson({ type: 'error', code: ver.code, ...(ver.compatCode ? { compatCode: ver.compatCode } : {}), error: ver.error });
              cleanup();
              try { socket.end(); } catch {}
              return;
            }
            entry.trusted = true;
            sendJson({ type: 'welcome', login, hostId: entry.hostId, hostCoreId: entry.hostCoreId, trusted: true });
          }).catch((err) => {
            console.error('[relay-hub] verifyHostHandshake failed:', err?.message || err);
            cleanup();
            try { socket.end(); } catch {}
          });
          return;
        }
        sendJson({ type: 'welcome', login, hostId: entry.hostId, hostCoreId: entry.hostCoreId });
      } else if ((msg.type === 'rpc_res' || msg.type === 'e2ee_handshake_res') && msg.id && pendingRpc.has(msg.id)) {
        const p = pendingRpc.get(msg.id);
        pendingRpc.delete(msg.id);
        clearTimeout(p.timer);
        p.resolve(msg);
      } else if (msg.type === 'sse_event' || msg.type === 'sse_resync') {
        dispatchSse(msg);
      } else if (msg.type === 'pty_e2ee_frame' && msg.sid && ptyStreams.has(msg.sid)) {
        ptyStreams.get(msg.sid).onE2eeFrame?.(msg);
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
    sendJson({ type: 'welcome', login, hostId, hostCoreId });
  };

  const forwardHttp = async ({ login, hostId = '', method, pathWithQuery, bodyText = '', e2ee = null }) => {
    const strictE2ee = Boolean(saasGuard?.requireE2ee);
    if (strictE2ee) {
      if (!e2ee) throw relayError('e2ee_required', 403, 'E2EE v2 envelope required');
      const cls = classifyRelayEnvelope(e2ee);
      if (cls === 'v1') throw relayError('upgrade_required', 426, 'gild-e2ee-v2 required');
      if (cls !== 'v2') throw relayError('e2ee_required', 403, 'E2EE v2 envelope required');
    }
    const payloadSize = e2ee ? Buffer.byteLength(JSON.stringify(e2ee), 'utf8') : Buffer.byteLength(String(bodyText || ''), 'utf8');
    if (saasGuard?.checkRpcSize) {
      const sz = saasGuard.checkRpcSize(payloadSize);
      if (!sz.ok) throw relayError(sz.code, 413, sz.error);
    }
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

  const forwardE2eeMedia = async ({ login, hostId = '', e2ee = null }) => {
    if (!e2ee || typeof e2ee !== 'object') throw relayError('e2ee_required', 403, 'E2EE v2 envelope required');
    const cls = classifyRelayEnvelope(e2ee);
    if (cls === 'v1') throw relayError('upgrade_required', 426, 'gild-e2ee-v2 required');
    if (cls !== 'v2') throw relayError('e2ee_required', 403, 'E2EE v2 envelope required');
    if (e2ee.kind !== 'media_chunk') throw relayError('invalid_kind', 403, 'media_chunk envelope required');
    const payloadSize = Buffer.byteLength(JSON.stringify(e2ee), 'utf8');
    if (saasGuard?.checkRpcSize) {
      const sz = saasGuard.checkRpcSize(payloadSize);
      if (!sz.ok) throw relayError(sz.code, 413, sz.error);
    }
    const host = pickHost(login, hostId);
    if (!host) return null;
    const id = crypto.randomBytes(10).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        host.pendingRpc.delete(id);
        reject(new Error('host media timeout'));
      }, RPC_TIMEOUT_MS);
      timer.unref?.();
      host.pendingRpc.set(id, { resolve, reject, timer });
      host.sendJson({ type: 'e2ee_media', id, e2ee });
    });
  };

  const forwardHandshake = async ({ login, hostId = '', message }) => {
    if (!message || typeof message !== 'object') throw relayError('e2ee_required', 403, 'Handshake message required');
    if (message.v === 'v1' || message.e2ee === 'v1') throw relayError('upgrade_required', 426, 'gild-e2ee-v2 required');
    if (!isE2eeV2Handshake(message)) throw relayError('e2ee_required', 403, 'Valid gild-e2ee-v2 handshake required');
    if (saasGuard?.checkRpcSize) {
      const sz = saasGuard.checkRpcSize(Buffer.byteLength(JSON.stringify(message), 'utf8'));
      if (!sz.ok) throw relayError(sz.code, 413, sz.error);
    }
    const host = pickHost(login, hostId);
    if (!host) return null;
    const id = crypto.randomBytes(10).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        host.pendingRpc.delete(id);
        reject(new Error('host handshake timeout'));
      }, RPC_TIMEOUT_MS);
      timer.unref?.();
      host.pendingRpc.set(id, { resolve, reject, timer });
      host.sendJson({ type: 'e2ee_handshake', id, message });
    });
  };

  const subscribeSse = ({ login, hostId = '', deviceId = '', lastEventId = '', e2eeMode = false, onWrite, onClose }) => {
    const host = pickHost(login, hostId);
    if (!host) return null;
    const strictE2ee = Boolean(saasGuard?.requireE2ee || e2eeMode);
    const sid = crypto.randomBytes(10).toString('hex');
    let closed = false;
    let lastSend = Date.now();
    const keepalive = setInterval(() => {
      if (closed) return;
      if (Date.now() - lastSend >= SSE_KEEPALIVE_MS) {
        lastSend = Date.now();
        onWrite?.(': keepalive\n\n');
      }
    }, 5000);
    keepalive.unref?.();

    const finish = (reason = '', notifyHost = true) => {
      if (closed) return;
      closed = true;
      clearInterval(keepalive);
      unregister();
      if (host.sseStreams.has(sid)) {
        host.sseStreams.delete(sid);
        if (notifyHost && !host.socket.destroyed) host.sendJson({ type: 'sse_close', sid });
      }
      if (reason === 'device_revoked' || reason === 'host_revoked' || reason === 'account_revoked') {
        onWrite?.(`event: revoked\ndata: ${JSON.stringify({ type: 'revoked', reason, ts: Date.now() })}\n\n`);
      }
      onClose?.(reason);
    };

    const unregister = registerClientSocket(login, {
      deviceId: String(deviceId || ''),
      hostId: host.hostId,
      hostCoreId: host.hostCoreId || '',
      kind: 'sse',
      close: (reason) => finish(reason, true),
    });

    host.sseStreams.set(sid, {
      deviceId: String(deviceId || ''),
      onEvent: (msg) => {
        if (closed) return;
        const rawEvent = msg.type === 'sse_resync' || msg.event === 'resync' ? 'resync' : String(msg.event || '').trim();
        const eventName = !/[\r\n]/.test(rawEvent) && SAFE_EVENT_NAME_RE.test(rawEvent) ? rawEvent : '';
        const eventId = typeof msg.id === 'string' && /^[\x20-\x7e]{1,160}$/.test(msg.id) && !/[\r\n]/.test(msg.id) ? msg.id : '';
        let dataLine = '';
        if (msg.e2ee && isE2eeV2Envelope(msg.e2ee)) {
          dataLine = JSON.stringify(msg.e2ee);
        } else if (eventName === 'resync') {
          dataLine = JSON.stringify(sanitizeResync(msg.data && typeof msg.data === 'object' ? msg.data : msg));
        } else if (strictE2ee) {
          return;
        } else if (typeof msg.data === 'string') {
          dataLine = msg.data;
        } else if (msg.data !== undefined) {
          dataLine = JSON.stringify(msg.data);
        } else {
          return;
        }
        let chunk = '';
        if (eventId) chunk += `id: ${eventId}\n`;
        if (eventName && eventName !== 'message') chunk += `event: ${eventName}\n`;
        chunk += `data: ${dataLine}\n\n`;
        lastSend = Date.now();
        onWrite?.(chunk);
      },
      onClose: () => finish('host_disconnected', false),
    });

    host.sendJson({
      type: 'sse_open',
      sid,
      deviceId: String(deviceId || ''),
      lastEventId: String(lastEventId || '').slice(0, 160),
      e2ee: strictE2ee,
    });
    return { sid, hostId: host.hostId, hostCoreId: host.hostCoreId || '', close: () => finish('client_closed', true) };
  };

  const proxyPtySocket = ({ login, hostId = '', deviceId = '', address, cols, rows, observe, e2eeMode = false, clientSocket }) => {
    const host = pickHost(login, hostId);
    if (!host) return false;
    const strictE2ee = Boolean(saasGuard?.requireE2ee || e2eeMode);
    const maxBytes = saasGuard?.maxRpcBytes || 6 * 1024 * 1024;
    const sid = crypto.randomBytes(10).toString('hex');
    let closed = false;

    const sendClient = (payload, op) => {
      if (!closed && !clientSocket.destroyed && clientSocket.writable) clientSocket.write(encodeWsFrame(payload, op));
    };

    const closeStream = (wsCode = 1000, reason = '', notifyHost = true) => {
      if (closed) return;
      closed = true;
      unregister();
      if (host.ptyStreams.has(sid)) {
        host.ptyStreams.delete(sid);
        if (notifyHost && !host.socket.destroyed) host.sendJson({ type: 'pty_close', sid });
      }
      if (!clientSocket.destroyed && clientSocket.writable) {
        try { clientSocket.write(encodeWsClose(wsCode, reason)); } catch {}
        try { clientSocket.end(); } catch {}
      }
    };

    const rejectPolicy = (code, error) => {
      sendClient(JSON.stringify({ type: 'error', code, error }), 0x1);
      closeStream(1008, code, true);
    };

    const unregister = registerClientSocket(login, {
      deviceId: String(deviceId || ''),
      hostId: host.hostId,
      hostCoreId: host.hostCoreId || '',
      kind: 'pty',
      close: (reason) => closeStream(1008, reason || 'revoked', true),
    });

    host.ptyStreams.set(sid, {
      deviceId: String(deviceId || ''),
      requireE2ee: strictE2ee,
      onE2eeFrame: (m) => {
        if (m.e2ee && isE2eeV2Envelope(m.e2ee)) {
          sendClient(JSON.stringify(m.e2ee), 0x1);
        } else if (typeof m.binB64 === 'string' && m.binB64.length > 0) {
          const buf = Buffer.from(m.binB64, 'base64');
          if (buf.length <= maxBytes && isE2eeV2BinaryFrame(buf)) sendClient(buf, 0x2);
        }
      },
      onMeta: (m) => {
        if (strictE2ee) return;
        sendClient(JSON.stringify({ type: 'meta', address, cols: m.cols, rows: m.rows, desktopCols: m.desktopCols, desktopRows: m.desktopRows }), 0x1);
      },
      onData: (buf) => {
        if (strictE2ee) return;
        sendClient(buf, 0x2);
      },
      onExit: (code) => {
        if (!strictE2ee) sendClient(JSON.stringify({ type: 'exit', code }), 0x1);
        closeStream(1000, '', false);
      },
      onClose: () => closeStream(1001, 'host_disconnected', false),
    });

    const parse = createWsFrameParser((opcode, payload) => {
      if (closed) return;
      if (opcode === 0x8) { closeStream(1000, '', true); return; }
      if (opcode === 0x9) { sendClient(payload, 0xa); return; }
      if (payload.length > maxBytes) { rejectPolicy('rpc_too_large', 'Frame exceeds max size'); return; }
      if (opcode === 0x2) {
        if (isE2eeV2BinaryFrame(payload)) {
          host.sendJson({ type: 'pty_e2ee_frame', sid, binB64: payload.toString('base64') });
          return;
        }
        if (strictE2ee) { rejectPolicy('e2ee_required', 'gild-e2ee-v2 binary frame required'); return; }
        host.sendJson({ type: 'pty_input', sid, b64: payload.toString('base64') });
        return;
      }
      if (opcode === 0x1) {
        let msg = null;
        try { msg = JSON.parse(payload.toString('utf8')); } catch {}
        if (msg && typeof msg === 'object') {
          const candidate = msg.type === 'e2ee_frame' ? msg.e2ee : msg;
          const cls = classifyRelayEnvelope(candidate);
          if (cls === 'v2') {
            host.sendJson({ type: 'pty_e2ee_frame', sid, e2ee: candidate });
            return;
          }
          if (cls === 'v1' && strictE2ee) {
            rejectPolicy('upgrade_required', 'gild-e2ee-v2 required');
            return;
          }
        }
        if (strictE2ee) {
          rejectPolicy('e2ee_required', 'gild-e2ee-v2 envelope required');
          return;
        }
        if (msg && msg.type === 'input') host.sendJson({ type: 'pty_input', sid, data: String(msg.data || '') });
        else if (msg && msg.type === 'resize') host.sendJson({ type: 'pty_resize', sid, cols: msg.cols, rows: msg.rows });
        else host.sendJson({ type: 'pty_input', sid, data: payload.toString('utf8') });
      }
    });

    clientSocket.on('data', parse);
    clientSocket.on('end', () => closeStream(1000, '', true));
    clientSocket.on('close', () => closeStream(1000, '', true));
    clientSocket.on('error', () => closeStream(1006, '', true));
    host.sendJson({ type: 'pty_open', sid, address, cols, rows, observe: Boolean(observe), deviceId: String(deviceId || ''), e2ee: strictE2ee });
    return true;
  };

  return {
    listHosts, pickHost, handleHostUpgrade, forwardHttp, forwardE2eeMedia, forwardHandshake,
    subscribeSse, proxyPtySocket, disconnectUserHosts, revokeDevice, revokeHost,
    attachRevokedStore, isHostRevoked, markHostRevoked, unrevokeHost,
    registerClientSocket, getActivePtyCount,
  };
};
