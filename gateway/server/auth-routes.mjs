import { renderGithubSetupPage } from './github-setup-html.mjs';

export const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, x-gonow-host',
};

export const sendJson = (res, status, data) => {
  res.writeHead(status, { ...CORS_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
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

export const extractBearer = (req, url) => {
  const hdr = String(req.headers.authorization || '').trim();
  if (/^Bearer\s+/i.test(hdr)) return hdr.replace(/^Bearer\s+/i, '').trim();
  return String(url.searchParams.get('token') || '').trim();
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

export const handleAuthAndSetupRoutes = async ({ req, res, url, githubAuth, isAuthorized, resolveAuthUser, sendJson, readBodyJson }) => {
  const p = url.pathname;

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
    const body = await readBodyJson(req);
    const out = await githubAuth.startDeviceFlow({ deviceName: body.deviceName, kind: body.kind });
    sendJson(res, out.ok ? 200 : (out.status || 400), out);
    return true;
  }

  if (p === '/api/auth/github/poll' && req.method === 'POST') {
    const body = await readBodyJson(req);
    const out = await githubAuth.pollDeviceFlow({ flowId: body.flowId, verifier: body.verifier, deviceName: body.deviceName });
    sendJson(res, out.ok ? 200 : (out.httpStatus || 400), out);
    return true;
  }

  if (p === '/api/auth/devices' && req.method === 'GET') {
    const user = resolveAuthUser ? await resolveAuthUser(req, url) : (await isAuthorized(req, url) ? { login: '' } : null);
    if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    const filterLogin = user.login && user.login !== '__local__' ? user.login : '';
    sendJson(res, 200, { devices: await githubAuth.listDevices(extractBearer(req, url), filterLogin), accountLogin: filterLogin });
    return true;
  }

  if (p === '/api/auth/devices/revoke' && req.method === 'POST') {
    const user = resolveAuthUser ? await resolveAuthUser(req, url) : (await isAuthorized(req, url) ? { login: '' } : null);
    if (!user) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    const body = await readBodyJson(req);
    const ownerLogin = user.login && user.login !== '__local__' ? user.login : '';
    const out = await githubAuth.revokeDevice(String(body.id || ''), ownerLogin);
    sendJson(res, out.ok ? 200 : 404, out);
    return true;
  }

  if (p === '/api/auth/logout' && req.method === 'POST') {
    if (!(await isAuthorized(req, url))) { sendJson(res, 401, { error: 'Unauthorized' }); return true; }
    await githubAuth.revokeToken(extractBearer(req, url));
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
};
