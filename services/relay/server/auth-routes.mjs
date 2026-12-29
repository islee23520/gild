import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { renderGithubSetupPage } from './github-setup-html.mjs';

const ALLOW_CORS_ORIGIN = String(process.env.HERDR_CORS_ORIGIN || '').trim();
export const buildCorsHeaders = (req) => {
  const origin = String(req?.headers?.origin || '').trim();
  const headers = {
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, last-event-id, x-gild-host, x-gild-device-id, x-gild-e2ee, x-gonow-host, x-gonow-device-id, x-requested-with',
  };
  if (origin && (origin === ALLOW_CORS_ORIGIN || /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin))) {
    headers['access-control-allow-origin'] = origin;
    headers['vary'] = 'Origin';
  }
  return headers;
};
export const CORS_HEADERS = buildCorsHeaders(null);

const writeJsonPayload = (res, status, bodyBuf, req, extraHeaders = null) => {
  const headers = {
    ...buildCorsHeaders(req),
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(extraHeaders || {}),
  };
  const ae = String(req?.headers?.['accept-encoding'] || '');
  if (bodyBuf.length > 1536 && /\bgzip\b/i.test(ae)) {
    const gz = zlib.gzipSync(bodyBuf, { level: 4 });
    headers['content-encoding'] = 'gzip';
    headers['vary'] = headers.vary ? `${headers.vary}, Accept-Encoding` : 'Accept-Encoding';
    res.writeHead(status, headers);
    return res.end(gz);
  }
  res.writeHead(status, headers);
  return res.end(bodyBuf);
};

export const sendJson = (res, status, data, req = null, extraHeaders = null) => {
  const bodyBuf = Buffer.from(JSON.stringify(data), 'utf8');
  return writeJsonPayload(res, status, bodyBuf, req, extraHeaders);
};

export const sendJsonWithEtag = (req, res, status, data, etagPayload = null) => {
  const bodyStr = JSON.stringify(data);
  const hashSrc = etagPayload === null ? bodyStr : JSON.stringify(etagPayload);
  const etag = `W/"${crypto.createHash('sha1').update(hashSrc).digest('base64url').slice(0, 20)}"`;
  const inm = String(req?.headers?.['if-none-match'] || '').trim();
  if (inm && inm === etag) {
    res.writeHead(304, {
      ...buildCorsHeaders(req),
      etag,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    return res.end();
  }
  return writeJsonPayload(res, status, Buffer.from(bodyStr, 'utf8'), req, { etag, 'cache-control': 'no-cache' });
};

export const readBodyJson = async (req, limit = 16 * 1024 * 1024) => {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
};

export const SESSION_COOKIE = 'gild_session';

const BUILTIN_BASE_PREFIXES = ['/gild-relay', '/gonow-relay'];
export const stripRelayBasePath = (pathname, basePath = '') => {
  const p = String(pathname || '/');
  const normBase = String(basePath || '').trim().replace(/\/+$/, '');
  const prefix = normBase ? (normBase.startsWith('/') ? normBase : `/${normBase}`) : '';
  const prefixes = prefix ? [prefix, ...BUILTIN_BASE_PREFIXES.filter((x) => x !== prefix)] : BUILTIN_BASE_PREFIXES;
  for (const pre of prefixes) {
    if (p === pre || p.startsWith(`${pre}/`)) return p.slice(pre.length) || '/';
  }
  return p;
};

const safeDecode = (s) => {
  try { return decodeURIComponent(s); } catch { return ''; }
};

export const parseCookies = (cookieHeader = '') => {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = safeDecode(v);
  }
  return out;
};

export const extractCookieToken = (req) => {
  const cookies = parseCookies(req?.headers?.cookie || '');
  return String(cookies[SESSION_COOKIE] || '').trim();
};

export const isCookieMutationAllowed = (req) => {
  if (!req || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
  return String(req.headers?.['x-requested-with'] || '').trim().toLowerCase() === 'gild-web';
};

export const buildSessionCookieHeader = (req, token, { maxAgeSec = 30 * 24 * 3600 } = {}) => {
  const isHttps = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token || '')}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
};

export const extractBearer = (req, url, { allowQueryToken = false, allowCookie = false } = {}) => {
  const hdr = String(req.headers.authorization || '').trim();
  if (/^Bearer\s+/i.test(hdr)) return hdr.replace(/^Bearer\s+/i, '').trim();
  if (allowQueryToken || process.env.HERDR_ALLOW_QUERY_TOKEN === '1') {
    const q = String(url.searchParams.get('token') || '').trim();
    if (q) return q;
  }
  if (allowCookie && isCookieMutationAllowed(req)) {
    return extractCookieToken(req);
  }
  return '';
};

const sendHtml = (res, status, html) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
};

const resolveOrigin = (req) => {
  const rawProto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const proto = rawProto === 'https' ? 'https' : 'http';
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1:4178').split(',')[0].trim();
  return `${proto}://${rawHost}`;
};

const readBodyMixed = async (req, limit = 64 * 1024) => {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(raw));
  return JSON.parse(raw);
};

export const handleAuthAndSetupRoutes = async ({ req, res, url, githubAuth, isAuthorized, resolveAuthUser, sendJson, readBodyJson, ticketStore = null, saasGuard = null, relayHub = null, saasStore = null, hostTrustStore = null, localSseRegistry = null }) => {
  const p = url.pathname;
  const rejectRateLimit = (rl) => {
    res.writeHead(429, { ...buildCorsHeaders(req), 'content-type': 'application/json; charset=utf-8', 'retry-after': String(rl.retryAfterSec || 60) });
    res.end(JSON.stringify({ ok: false, code: 'rate_limited', error: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.', retryAfterSec: rl.retryAfterSec }));
    return true;
  };

  if (p === '/setup/github-app' && req.method === 'GET') {
    const html = renderGithubSetupPage({ origin: resolveOrigin(req), info: await githubAuth.getInfo() });
    sendHtml(res, 200, html);
    return true;
  }

  if (p === '/setup/github-app/callback' && req.method === 'GET') {
    const origin = resolveOrigin(req);
    if ((await githubAuth.isConfigured()) && !(await isAuthorized(req, url))) {
      sendHtml(res, 403, renderGithubSetupPage({
        origin, info: await githubAuth.getInfo(), isError: true,
        banner: '이미 GitHub App Client ID가 설정되어 있습니다. 변경하려면 인증 후 진행하거나 기존 설정을 초기화하세요.',
      }));
      return true;
    }
    const out = await githubAuth.exchangeManifestCode(url.searchParams.get('code') || '');
    sendHtml(res, out.ok ? 200 : 400, renderGithubSetupPage({
      origin, info: await githubAuth.getInfo(), isError: !out.ok,
      banner: out.ok ? 'GitHub App 생성 및 Client ID 자동 저장 완료! 아래 버튼으로 Enable Device Flow만 체크해 주세요.' : out.error,
    }));
    return true;
  }

  if (p === '/setup/github-app/client-id' && req.method === 'POST') {
    const isForm = String(req.headers['content-type'] || '').toLowerCase().includes('application/x-www-form-urlencoded');
    const origin = resolveOrigin(req);
    if ((await githubAuth.isConfigured()) && !(await isAuthorized(req, url))) {
      if (isForm) {
        sendHtml(res, 403, renderGithubSetupPage({ origin, info: await githubAuth.getInfo(), isError: true, banner: '이미 Client ID가 등록되어 있습니다 (403).' }));
      } else {
        sendJson(res, 403, { error: 'GitHub Client ID already configured' });
      }
      return true;
    }
    const body = await readBodyMixed(req);
    const out = await githubAuth.saveClientId(body.client_id || body.clientId || '', body.app_url || body.appUrl || '');
    if (isForm) {
      sendHtml(res, out.ok ? 200 : 400, renderGithubSetupPage({
        origin, info: await githubAuth.getInfo(), isError: !out.ok,
        banner: out.ok ? 'Client ID 저장 완료! GitHub App 설정에서 Enable Device Flow가 켜져 있는지 확인하세요.' : out.error,
      }));
    } else {
      sendJson(res, out.ok ? 200 : 400, out);
    }
    return true;
  }

  if (p === '/api/auth/info' && req.method === 'GET') {
    sendJson(res, 200, await githubAuth.getInfo());
    return true;
  }

  if (p === '/api/auth/github/start' && req.method === 'POST') {
    if (saasGuard) {
      const rl = saasGuard.checkAuthRate(req);
      if (!rl.ok) return rejectRateLimit(rl);
    }
    const body = await readBodyJson(req);
    const out = await githubAuth.startDeviceFlow({ deviceName: body.deviceName, kind: body.kind });
    sendJson(res, out.ok ? 200 : (out.status || 400), out);
    return true;
  }

  if (p === '/api/auth/github/poll' && req.method === 'POST') {
    if (saasGuard) {
      const rl = saasGuard.checkAuthRate(req);
      if (!rl.ok) return rejectRateLimit(rl);
    }
    const body = await readBodyJson(req);
    const out = await githubAuth.pollDeviceFlow({
      flowId: body.flowId,
      verifier: body.verifier,
      deviceName: body.deviceName,
      note: body.note,
      issuanceChannel: body.setCookie ? 'web_cookie' : 'bearer_client',
    });
    if (out.ok && out.status === 'authorized' && out.token) {
      const isAdmin = githubAuth.isAdmin ? await githubAuth.isAdmin(out.login) : true;
      const extraHeaders = body.setCookie ? { 'set-cookie': buildSessionCookieHeader(req, out.token) } : null;
      const payload = body.setCookie
        ? { ok: true, status: 'authorized', login: out.login, deviceId: out.deviceId, isAdmin }
        : { ...out, isAdmin };
      sendJson(res, 200, payload, req, extraHeaders);
      return true;
    }
    sendJson(res, out.ok ? 200 : (out.httpStatus || 400), out, req);
    return true;
  }

  if (p === '/api/access/request' && req.method === 'POST') {
    if (saasGuard) {
      const rl = saasGuard.checkAuthRate(req);
      if (!rl.ok) return rejectRateLimit(rl);
    }
    const body = await readBodyJson(req, 16 * 1024);
    const out = await githubAuth.requestAccess(String(body.login || ''), String(body.note || ''));
    sendJson(res, out.ok ? 200 : 400, out);
    return true;
  }

  if (p.startsWith('/api/admin/')) {
    const user = resolveAuthUser ? await resolveAuthUser(req, url) : null;
    if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    const adminOk = githubAuth.isAdmin ? await githubAuth.isAdmin(user.login) : Boolean(user.isLocalOwner);
    if (!adminOk) { sendJson(res, 403, { error: '관리자 권한이 필요합니다.' }); return true; }
    if (p === '/api/admin/users' && req.method === 'GET') {
      const st = url.searchParams.get('status') || '';
      const allUsers = await githubAuth.listAccessUsers('');
      const users = st ? allUsers.filter((u) => u.status === st) : allUsers;
      const counts = {
        total: allUsers.length,
        pending: allUsers.filter((u) => u.status === 'pending').length,
        approved: allUsers.filter((u) => u.status === 'approved').length,
        revoked: allUsers.filter((u) => u.status === 'revoked').length,
      };
      sendJson(res, 200, { ok: true, users, counts });
      return true;
    }
    if (p === '/api/admin/users/approve' && req.method === 'POST') {
      const body = await readBodyJson(req, 16 * 1024);
      const out = await githubAuth.approveAccess(String(body.login || ''), user.login || 'admin', String(body.note || ''));
      sendJson(res, out.ok ? 200 : 400, out);
      return true;
    }
    if (p === '/api/admin/users/revoke' && req.method === 'POST') {
      const body = await readBodyJson(req, 16 * 1024);
      const targetLogin = String(body.login || '').trim().toLowerCase();
      const out = await githubAuth.revokeAccess(targetLogin, user.login || 'admin', String(body.note || ''));
      const disconnectedHosts = out.ok && relayHub?.disconnectUserHosts ? relayHub.disconnectUserHosts(targetLogin) : 0;
      sendJson(res, out.ok ? 200 : 400, { ...out, disconnectedHosts });
      return true;
    }
    if (p === '/api/admin/audit' && req.method === 'GET') {
      const targetLogin = url.searchParams.get('login') || '';
      const limit = Number(url.searchParams.get('limit') || 50);
      sendJson(res, 200, { ok: true, events: await githubAuth.listAudit(targetLogin, limit) });
      return true;
    }
    sendJson(res, 404, { error: 'Unknown admin route' });
    return true;
  }

  if (p === '/api/auth/devices' && req.method === 'GET') {
    const user = resolveAuthUser ? await resolveAuthUser(req, url) : (await isAuthorized(req, url) ? { login: '' } : null);
    if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    const filterLogin = user.login && user.login !== '__local__' ? user.login : '';
    const currentTok = extractBearer(req, url, { allowCookie: true });
    sendJson(res, 200, { devices: await githubAuth.listDevices(currentTok, filterLogin), accountLogin: filterLogin });
    return true;
  }

  if (p === '/api/auth/devices/revoke' && req.method === 'POST') {
    const user = resolveAuthUser ? await resolveAuthUser(req, url) : (await isAuthorized(req, url) ? { login: '' } : null);
    if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    if (user.kind === 'host') { sendJson(res, 403, { ok: false, error: '호스트 토큰으로는 기기를 해제할 수 없습니다.' }); return true; }
    const body = await readBodyJson(req);
    const targetId = String(body.id || '').trim();
    if (!targetId) { sendJson(res, 400, { ok: false, error: 'device id required' }); return true; }
    const scope = String(body.scope || '').trim().toLowerCase();
    if (scope && scope !== 'browser' && scope !== 'device') { sendJson(res, 400, { ok: false, error: 'invalid revoke scope' }); return true; }
    const ownerLogin = user.login && user.login !== '__local__' ? String(user.login).trim().toLowerCase() : '';
    if (!ownerLogin) {
      sendJson(res, 403, { ok: false, code: 'owner_required', error: '검증된 본인 계정으로만 기기를 해제할 수 있습니다.' });
      return true;
    }
    const callerTok = extractBearer(req, url, { allowCookie: true });
    const callerDev = callerTok && githubAuth.resolveTokenDevice ? await githubAuth.resolveTokenDevice(callerTok) : null;
    const callerIsBrowser = Boolean(callerDev?.isBrowser || (!extractBearer(req, url, { allowCookie: false }) && extractCookieToken(req)));
    if (callerIsBrowser && scope === 'device') {
      sendJson(res, 403, { ok: false, code: 'browser_scope_only', error: '브라우저 세션에서는 브라우저(Web Console) 연결만 해제할 수 있습니다.' });
      return true;
    }
    const effectiveScope = callerIsBrowser ? 'browser' : scope;
    const cookieTok = extractCookieToken(req);
    const cookieDevId = cookieTok && githubAuth.resolveTokenDeviceId
      ? await githubAuth.resolveTokenDeviceId(cookieTok)
      : '';
    const shouldClearCookie = Boolean(cookieDevId && cookieDevId === targetId);
    const out = await githubAuth.revokeDevice(targetId, ownerLogin, { scope: effectiveScope });
    if (!out.ok) { sendJson(res, out.httpStatus || 404, out); return true; }
    const effectiveLogin = ownerLogin || user.login || '';
    const revoked = relayHub?.revokeDevice ? relayHub.revokeDevice(effectiveLogin, targetId) : { disconnectedClients: 0, disconnectedHosts: 0, notifiedHosts: 0 };
    const disconnectedLocalSse = localSseRegistry?.disconnectByDevice ? localSseRegistry.disconnectByDevice(effectiveLogin, targetId) : 0;
    const invalidatedTickets = ticketStore?.revokeByDevice ? ticketStore.revokeByDevice(effectiveLogin, targetId) : 0;
    const extraHeaders = shouldClearCookie
      ? { 'set-cookie': buildSessionCookieHeader(req, '', { maxAgeSec: 0 }) }
      : null;
    sendJson(res, 200, {
      ...out,
      ...revoked,
      disconnectedClients: (revoked.disconnectedClients || 0) + disconnectedLocalSse,
      invalidatedTickets,
    }, req, extraHeaders);
    return true;
  }

  if (p === '/api/account' && req.method === 'DELETE') {
    const user = resolveAuthUser ? await resolveAuthUser(req, url) : null;
    if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    if (user.kind === 'host') { sendJson(res, 403, { error: '호스트 토큰으로는 계정을 삭제할 수 없습니다.' }); return true; }
    const targetLogin = user.login && user.login !== '__local__' ? String(user.login).trim().toLowerCase() : '';
    if (!targetLogin) { sendJson(res, 400, { ok: false, error: 'Account login required' }); return true; }
    const disconnectedHosts = relayHub?.disconnectUserHosts ? relayHub.disconnectUserHosts(targetLogin) : 0;
    let purgeResult = { ok: true };
    if (saasStore?.deleteAccount) {
      purgeResult = saasStore.deleteAccount(targetLogin, { retentionDays: 30 });
    } else {
      const revoked = await githubAuth.revokeAccess(targetLogin, targetLogin, 'account_deleted');
      purgeResult = { ok: Boolean(revoked.ok), revokedTokens: revoked.revokedTokens || 0 };
    }
    const removedHosts = hostTrustStore?.removeAccountHosts ? await hostTrustStore.removeAccountHosts(targetLogin) : 0;
    sendJson(res, 200, { ok: true, disconnectedHosts, removedHosts, ...purgeResult }, req, {
      'set-cookie': buildSessionCookieHeader(req, '', { maxAgeSec: 0 }),
    });
    return true;
  }

  if (p === '/api/auth/ticket' && req.method === 'POST') {
    const user = resolveAuthUser ? await resolveAuthUser(req, url) : null;
    if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    if (user.kind === 'host') { sendJson(res, 403, { error: '호스트 전용 토큰은 클라이언트 티켓을 발급할 수 없습니다.' }); return true; }
    if (saasGuard?.requireE2ee) {
      sendJson(res, 403, { ok: false, code: 'e2ee_required', error: 'Tickets are disabled when HERDR_REQUIRE_E2EE=1' });
      return true;
    }
    if (!ticketStore) { sendJson(res, 503, { error: 'ticket store unavailable' }); return true; }
    const out = ticketStore.issue(user, 60_000);
    sendJson(res, 200, { ok: true, ...out });
    return true;
  }

  if (p === '/api/auth/logout' && req.method === 'POST') {
    if (!(await isAuthorized(req, url))) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    await githubAuth.revokeToken(extractBearer(req, url, { allowCookie: true }));
    sendJson(res, 200, { ok: true }, req, { 'set-cookie': buildSessionCookieHeader(req, '', { maxAgeSec: 0 }) });
    return true;
  }

  return false;
};
