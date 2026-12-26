import { CORS_HEADERS, sendJson } from './auth-routes.mjs';

const readRawBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  let total = 0;
  req.on('data', (c) => {
    total += c.length;
    if (total > 8 * 1024 * 1024) { reject(new Error('Payload too large')); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});

export const maybeRouteViaTenantHub = async ({
  req, res, url, pathName, authUser, relayHub, multiTenant,
}) => {
  const login = authUser?.login || '';
  const hosts = login && relayHub ? relayHub.listHosts(login) : [];
  if (pathName === '/api/hosts' && req.method === 'GET') {
    sendJson(res, 200, {
      accountLogin: login,
      multiTenant: Boolean(multiTenant),
      localOwner: Boolean(authUser?.isLocalOwner),
      hosts,
    });
    return true;
  }
  if (pathName.startsWith('/api/hosts/')) return false;

  const hostId = String(req.headers['x-gonow-host'] || url.searchParams.get('hostId') || '').trim();
  const tunnel = login && relayHub ? relayHub.pickHost(login, hostId) : null;

  if (tunnel) {
    if (pathName === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { ...CORS_HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ type: 'state', relayed: true, hostId: tunnel.hostId, ts: Date.now() })}\n\n`);
      const timer = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) res.write(': keepalive\n\n');
      }, 15000);
      timer.unref?.();
      const stop = () => clearInterval(timer);
      req.on('close', stop);
      res.on('close', stop);
      return true;
    }
    const bodyText = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' ? await readRawBody(req) : '';
    if (pathName === '/api/e2ee/rpc' && req.method === 'POST') {
      let parsed = {};
      try { parsed = bodyText ? JSON.parse(bodyText) : {}; } catch { sendJson(res, 400, { error: 'Invalid JSON' }); return true; }
      if (!parsed.e2ee || typeof parsed.e2ee !== 'object') { sendJson(res, 400, { error: 'e2ee envelope required' }); return true; }
      const targetHost = String(parsed.hostId || hostId || '').trim();
      const reply = await relayHub.forwardHttp({ login, hostId: targetHost, e2ee: parsed.e2ee });
      if (!reply) { sendJson(res, 503, { error: '호스트 터널 연결이 끊겼습니다.', code: 'host_offline' }); return true; }
      sendJson(res, Number(reply.status) || 200, { ok: Boolean(reply.e2ee), hostId: tunnel.hostId, e2ee: reply.e2ee || null });
      return true;
    }
    const pathWithQuery = `${pathName}${url.search || ''}`;
    const reply = await relayHub.forwardHttp({ login, hostId, method: req.method || 'GET', pathWithQuery, bodyText });
    if (!reply) {
      sendJson(res, 503, { error: '호스트 터널 연결이 끊겼습니다.', code: 'host_offline' });
      return true;
    }
    const status = Number(reply.status) || 200;
    const ct = String(reply.contentType || 'application/json; charset=utf-8');
    if (reply.bodyBase64) {
      res.writeHead(status, { ...CORS_HEADERS, 'content-type': ct });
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
        });
        return true;
      } catch {}
    }
    res.writeHead(status, { ...CORS_HEADERS, 'content-type': ct });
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
    });
    return true;
  }
  if (pathName === '/api/events' && req.method === 'GET') {
    res.writeHead(200, { ...CORS_HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(': waiting-host\n\n');
    req.on('close', () => res.end());
    return true;
  }
  sendJson(res, 503, { error: '연결된 내 PC/맥 호스트가 없습니다. PC에서 gonow-host login 후 실행하세요.', code: 'host_offline', accountLogin: login });
  return true;
};
