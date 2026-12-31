import { buildCorsHeaders, sendJson } from './auth-routes.mjs';
import { classifyRelayEnvelope, isE2eeV2Envelope, isE2eeV2Handshake } from './e2ee.mjs';
import { isE2eeControlPlanePath } from './saas-guard.mjs';

const DEFAULT_MAX_BODY = 6 * 1024 * 1024;

const readRawBody = (req, maxBytes = DEFAULT_MAX_BODY) => new Promise((resolve, reject) => {
  const chunks = [];
  let total = 0;
  req.on('data', (c) => {
    total += c.length;
    if (total > maxBytes) {
      const err = new Error('Payload too large');
      err.code = 'rpc_too_large';
      err.status = 413;
      reject(err);
      req.destroy();
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});

const rejectE2ee = (res, req, versionHint = '') => {
  if (versionHint === 'v1') {
    return sendJson(res, 426, { ok: false, code: 'upgrade_required', error: 'gild-e2ee-v2 required' }, req);
  }
  return sendJson(res, 403, { ok: false, code: 'e2ee_required', error: 'E2EE v2 envelope required' }, req);
};

const openRelayedSse = ({ req, res, url, login, hostId, deviceId, relayHub, e2eeMode }) => {
  const lastEventId = String(req.headers['last-event-id'] || url.searchParams.get('lastEventId') || '').trim();
  let ended = false;
  res.writeHead(200, {
    ...buildCorsHeaders(req),
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const sub = relayHub.subscribeSse({
    login,
    hostId,
    deviceId,
    lastEventId,
    e2eeMode,
    onWrite: (chunk) => {
      if (!ended && !res.writableEnded && !res.destroyed) res.write(chunk);
    },
    onClose: () => {
      if (!ended && !res.writableEnded && !res.destroyed) {
        ended = true;
        try { res.end(); } catch {}
      }
    },
  });
  if (!sub) {
    ended = true;
    try { res.end(); } catch {}
    return false;
  }
  const stop = () => {
    if (ended) return;
    ended = true;
    sub.close();
  };
  req.on('close', stop);
  res.on('close', stop);
  res.on('error', stop);
  return true;
};

export const maybeRouteViaTenantHub = async ({
  req, res, url, pathName, authUser, relayHub, multiTenant, saasGuard = null, deviceId = '',
}) => {
  const login = authUser?.login || '';
  const hosts = login && relayHub ? relayHub.listHosts(login) : [];
  const requireE2ee = Boolean(saasGuard?.requireE2ee);
  const maxBytes = saasGuard?.maxRpcBytes || DEFAULT_MAX_BODY;

  if (pathName === '/api/hosts' && req.method === 'GET') {
    sendJson(res, 200, {
      accountLogin: login,
      multiTenant: Boolean(multiTenant),
      localOwner: Boolean(authUser?.isLocalOwner),
      hosts,
    }, req);
    return true;
  }
  if (pathName.startsWith('/api/hosts/')) return false;

  if (requireE2ee && !isE2eeControlPlanePath(pathName)) {
    rejectE2ee(res, req, String(req.headers['x-gild-e2ee'] || '').trim().toLowerCase());
    return true;
  }

  const hostId = String(req.headers['x-gild-host'] || req.headers['x-gonow-host'] || url.searchParams.get('hostId') || '').trim();
  const effDeviceId = String(deviceId || authUser?.id || req.headers['x-gild-device-id'] || req.headers['x-gonow-device-id'] || url.searchParams.get('deviceId') || '').trim();

  if (pathName === '/api/e2ee/handshake' && req.method === 'POST') {
    let bodyText = '';
    try { bodyText = await readRawBody(req, maxBytes); } catch (err) {
      sendJson(res, err.status || 413, { ok: false, code: err.code || 'rpc_too_large', error: err.message }, req);
      return true;
    }
    let parsed = {};
    try { parsed = bodyText ? JSON.parse(bodyText) : {}; } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON' }, req);
      return true;
    }
    const msg = parsed.message && typeof parsed.message === 'object' ? parsed.message : parsed;
    if (msg.v === 'v1' || msg.e2ee === 'v1') { rejectE2ee(res, req, 'v1'); return true; }
    if (!isE2eeV2Handshake(msg)) { rejectE2ee(res, req); return true; }
    const targetHost = String(parsed.hostId || hostId || msg.hostCoreId || '').trim();
    const tunnel = login && relayHub ? relayHub.pickHost(login, targetHost) : null;
    if (!tunnel) {
      sendJson(res, 503, { ok: false, code: 'host_offline', error: 'No connected host tunnel' }, req);
      return true;
    }
    try {
      const reply = await relayHub.forwardHandshake({ login, hostId: targetHost, message: msg });
      if (!reply) {
        sendJson(res, 503, { ok: false, code: 'host_offline', error: 'No connected host tunnel' }, req);
        return true;
      }
      sendJson(res, Number(reply.status) || 200, {
        ok: Boolean(reply.message || reply.ok !== false),
        hostId: tunnel.hostId,
        hostCoreId: tunnel.hostCoreId || '',
        message: reply.message || null,
        ...(reply.code ? { code: String(reply.code) } : {}),
      }, req);
    } catch (err) {
      sendJson(res, err.status || 502, { ok: false, code: err.code || 'handshake_failed', error: String(err?.message || 'handshake failed') }, req);
    }
    return true;
  }

  if (pathName === '/api/e2ee/rpc' && req.method === 'POST') {
    let bodyText = '';
    try { bodyText = await readRawBody(req, maxBytes); } catch (err) {
      sendJson(res, err.status || 413, { ok: false, code: err.code || 'rpc_too_large', error: err.message }, req);
      return true;
    }
    let parsed = {};
    try { parsed = bodyText ? JSON.parse(bodyText) : {}; } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON' }, req);
      return true;
    }
    if (!parsed.e2ee || typeof parsed.e2ee !== 'object') {
      if (requireE2ee) rejectE2ee(res, req);
      else sendJson(res, 400, { ok: false, error: 'e2ee envelope required' }, req);
      return true;
    }
    const cls = classifyRelayEnvelope(parsed.e2ee);
    if (requireE2ee && cls !== 'v2') {
      rejectE2ee(res, req, cls);
      return true;
    }
    const targetHost = String(parsed.hostId || hostId || '').trim();
    const tunnel = login && relayHub ? relayHub.pickHost(login, targetHost) : null;
    if (!tunnel) {
      sendJson(res, 503, { ok: false, code: 'host_offline', error: '호스트 터널 연결이 끊겼습니다.' }, req);
      return true;
    }
    try {
      const reply = await relayHub.forwardHttp({ login, hostId: targetHost, e2ee: parsed.e2ee });
      if (!reply) {
        sendJson(res, 503, { ok: false, code: 'host_offline', error: '호스트 터널 연결이 끊겼습니다.' }, req);
        return true;
      }
      if (requireE2ee && reply.e2ee && !isE2eeV2Envelope(reply.e2ee)) {
        sendJson(res, 502, { ok: false, code: 'e2ee_required', error: 'Invalid E2EE v2 response envelope' }, req);
        return true;
      }
      sendJson(res, Number(reply.status) || 200, {
        ok: Boolean(reply.e2ee),
        hostId: tunnel.hostId,
        hostCoreId: tunnel.hostCoreId || '',
        e2ee: reply.e2ee || null,
        ...(reply.code ? { code: String(reply.code) } : {}),
      }, req);
    } catch (err) {
      sendJson(res, err.status || 502, { ok: false, code: err.code || 'rpc_failed', error: String(err?.message || 'rpc failed') }, req);
    }
    return true;
  }

  if (pathName === '/api/e2ee/media' && req.method === 'POST') {
    let bodyText = '';
    try { bodyText = await readRawBody(req, maxBytes); } catch (err) {
      sendJson(res, err.status || 413, { ok: false, code: err.code || 'rpc_too_large', error: err.message }, req);
      return true;
    }
    let parsed = {};
    try { parsed = bodyText ? JSON.parse(bodyText) : {}; } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON' }, req);
      return true;
    }
    if (!parsed.e2ee || typeof parsed.e2ee !== 'object') {
      rejectE2ee(res, req);
      return true;
    }
    const cls = classifyRelayEnvelope(parsed.e2ee);
    if (cls !== 'v2') {
      rejectE2ee(res, req, cls);
      return true;
    }
    if (parsed.e2ee.kind !== 'media_chunk') {
      sendJson(res, 403, { ok: false, code: 'invalid_kind', error: 'media_chunk envelope required' }, req);
      return true;
    }
    const targetHost = String(parsed.hostId || hostId || '').trim();
    const tunnel = login && relayHub ? relayHub.pickHost(login, targetHost) : null;
    if (!tunnel) {
      sendJson(res, 503, { ok: false, code: 'host_offline', error: '호스트 터널 연결이 끊겼습니다.' }, req);
      return true;
    }
    try {
      const reply = await relayHub.forwardE2eeMedia({ login, hostId: targetHost, e2ee: parsed.e2ee });
      if (!reply) {
        sendJson(res, 503, { ok: false, code: 'host_offline', error: '호스트 터널 연결이 끊겼습니다.' }, req);
        return true;
      }
      const status = Number(reply.status) || 200;
      if (reply.ok === false || status >= 400) {
        sendJson(res, status >= 400 ? status : 403, {
          ok: false,
          hostId: tunnel.hostId,
          hostCoreId: tunnel.hostCoreId || '',
          ...(reply.code ? { code: String(reply.code) } : { code: 'media_failed' }),
          ...(reply.error ? { error: String(reply.error) } : {}),
        }, req);
        return true;
      }
      if (reply.e2ee && !isE2eeV2Envelope(reply.e2ee)) {
        sendJson(res, 502, { ok: false, code: 'e2ee_required', error: 'Invalid E2EE v2 response envelope' }, req);
        return true;
      }
      const complete = Boolean(reply.complete ?? reply.e2ee);
      sendJson(res, status, {
        ok: true,
        complete,
        hostId: tunnel.hostId,
        hostCoreId: tunnel.hostCoreId || '',
        ...(reply.e2ee ? { e2ee: reply.e2ee } : {}),
      }, req);
    } catch (err) {
      sendJson(res, err.status || 502, { ok: false, code: err.code || 'media_failed', error: String(err?.message || 'media failed') }, req);
    }
    return true;
  }

  if (pathName === '/api/e2ee/events' && req.method === 'GET') {
    const tunnel = login && relayHub ? relayHub.pickHost(login, hostId) : null;
    if (!tunnel) {
      sendJson(res, 503, { ok: false, code: 'host_offline', error: 'No connected host tunnel' }, req);
      return true;
    }
    openRelayedSse({ req, res, url, login, hostId, deviceId: effDeviceId, relayHub, e2eeMode: true });
    return true;
  }

  const tunnel = login && relayHub ? relayHub.pickHost(login, hostId) : null;

  if (tunnel) {
    if (pathName === '/api/events' && req.method === 'GET') {
      openRelayedSse({ req, res, url, login, hostId, deviceId: effDeviceId, relayHub, e2eeMode: false });
      return true;
    }
    let bodyText = '';
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      try { bodyText = await readRawBody(req, maxBytes); } catch (err) {
        sendJson(res, err.status || 413, { ok: false, code: err.code || 'rpc_too_large', error: err.message }, req);
        return true;
      }
    }
    const pathWithQuery = `${pathName}${url.search || ''}`;
    const reply = await relayHub.forwardHttp({ login, hostId, method: req.method || 'GET', pathWithQuery, bodyText });
    if (!reply) {
      sendJson(res, 503, { error: '호스트 터널 연결이 끊겼습니다.', code: 'host_offline' }, req);
      return true;
    }
    const status = Number(reply.status) || 200;
    const ct = String(reply.contentType || 'application/json; charset=utf-8');
    if (reply.bodyBase64) {
      res.writeHead(status, { ...buildCorsHeaders(req), 'content-type': ct });
      res.end(Buffer.from(reply.bodyBase64, 'base64'));
      return true;
    }
    if (pathName === '/api/state' && status === 200 && ct.includes('application/json')) {
      try {
        const obj = JSON.parse(String(reply.body || '{}'));
        sendJson(res, 200, {
          ...obj,
          accountLogin: login,
          multiTenant: Boolean(multiTenant),
          hostConnected: true,
          activeHostId: tunnel.hostId,
          activeHostLabel: tunnel.hostLabel,
          hosts,
        }, req);
        return true;
      } catch {}
    }
    res.writeHead(status, { ...buildCorsHeaders(req), 'content-type': ct });
    res.end(String(reply.body || ''));
    return true;
  }

  if (authUser?.isLocalOwner) return false;

  if (pathName === '/api/state' && req.method === 'GET') {
    sendJson(res, 200, {
      version: '0.0.3',
      machines: [],
      terminals: [],
      agents: [],
      rootAgents: [],
      blocked: [],
      dori: null,
      doriHcSessions: [],
      prefs: {},
      syncedSettings: {},
      accountLogin: login,
      multiTenant: Boolean(multiTenant),
      hostConnected: false,
      hosts,
      ts: Date.now(),
    }, req);
    return true;
  }
  if (pathName === '/api/events' && req.method === 'GET') {
    res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    res.write(': waiting-host\n\n');
    let ended = false;
    let unregister = () => {};
    const finish = (reason = '') => {
      if (ended) return;
      ended = true;
      unregister();
      if ((reason === 'device_revoked' || reason === 'account_revoked') && !res.writableEnded && !res.destroyed) {
        try {
          res.write(`event: revoked\ndata: ${JSON.stringify({ type: 'revoked', reason, ts: Date.now() })}\n\n`);
        } catch {}
      }
      if (!res.writableEnded && !res.destroyed) {
        try { res.end(); } catch {}
      }
    };
    if (relayHub?.registerClientSocket && login && effDeviceId) {
      unregister = relayHub.registerClientSocket(login, {
        deviceId: effDeviceId,
        hostId: 'waiting',
        kind: 'sse',
        close: (reason) => finish(reason),
      });
    }
    req.on('close', () => finish('client_closed'));
    res.on('close', () => finish('client_closed'));
    res.on('error', () => finish('client_error'));
    return true;
  }
  sendJson(res, 503, { error: '연결된 내 PC/맥 호스트가 없습니다. PC에서 gild-host login 후 실행하세요.', code: 'host_offline', accountLogin: login }, req);
  return true;
};
