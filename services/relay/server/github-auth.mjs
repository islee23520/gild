import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeviceExpired } from './saas-store.mjs';

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const CLIENT_ID_RE = /^(?:Iv|Ov)[A-Za-z0-9._-]{8,64}$/;
const MAX_PENDING_FLOWS = 32;

const sha256Hex = (val) => crypto.createHash('sha256').update(String(val || ''), 'utf8').digest('hex');
const safeEqual = (a, b) => { const ba = Buffer.from(String(a || ''), 'utf8'), bb = Buffer.from(String(b || ''), 'utf8'); return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb); };
const writeJsonSecure = async (filePath, obj) => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(obj, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, filePath);
};
const readJsonSafe = async (filePath, fallback) => {
  try { const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')); return parsed && typeof parsed === 'object' ? parsed : fallback; }
  catch (err) { if (err && (err.code === 'ENOENT' || err instanceof SyntaxError)) return fallback; throw err; }
};

const HOST_DEVICE_NAME_RE = /\b(?:gild-host|gildd|gonowd|herdr-host|hc-host|host|daemon|cli|agent)\b/i;
const MOBILE_APP_NAME_RE = /\b(?:gild\s+(?:ios|ipados|android|mobile)|herdr\s+(?:ios|android|mobile)|iphone|ipad|android\s+app|ios\s+app)\b/i;
const DESKTOP_APP_NAME_RE = /\b(?:gild\s+desktop|herdr[- ]app|herdr\s+desktop|desktop\s+app|electron)\b/i;
const AMBIGUOUS_EMBEDDED_NAME_RE = /\b(?:mobile\s+device|my\s+laptop|device|laptop|workstation|native\s+app|desktop|personal\s+pc)\b/i;
const BROWSER_QUAL = '(?:macos|os\\s+x|windows(?:\\s+\\d+)?|linux|ubuntu|fedora|arch|chrome\\s*os|ios|ipados|android|web|chrome|google\\s+chrome|safari|mobile\\s+safari|firefox|mozilla\\s+firefox|edge|microsoft\\s+edge|brave|arc|opera|vivaldi|chromium|samsung\\s+internet|whale)';
const STRICT_BROWSER_NAME_RES = [
  new RegExp(`^gild\\s+web\\s+console(?:\\s*\\(${BROWSER_QUAL}(?:\\s*\\/\\s*${BROWSER_QUAL})?\\))?$`, 'i'),
  new RegExp(`^web\\s+console(?:\\s*\\(${BROWSER_QUAL}(?:\\s*\\/\\s*${BROWSER_QUAL})?\\))?$`, 'i'),
  new RegExp(`^(?:chrome|google\\s+chrome|safari|mobile\\s+safari|firefox|mozilla\\s+firefox|edge|microsoft\\s+edge|brave|arc|opera|vivaldi|chromium|samsung\\s+internet|whale)(?:\\s+(?:browser|web))?(?:\\s+on\\s+${BROWSER_QUAL}|\\s*\\(${BROWSER_QUAL}\\))?$`, 'i'),
];

export const classifyDeviceClient = (device) => {
  const kind = String(device?.kind ?? '').trim().toLowerCase();
  if (kind === 'host') return { clientType: 'host', isBrowser: false };
  if (kind !== 'client') return { clientType: 'unknown', isBrowser: false };
  const declaredType = String(device?.clientType ?? '').trim().toLowerCase();
  if (declaredType && declaredType !== 'browser') {
    const mapped = ['mobile', 'desktop', 'host'].includes(declaredType) ? declaredType : 'unknown';
    return { clientType: mapped, isBrowser: false };
  }
  if (device?.isBrowser === true) return { clientType: 'browser', isBrowser: true };
  if (device?.isBrowser !== undefined && device?.isBrowser !== null) return { clientType: 'unknown', isBrowser: false };
  const name = String(device?.deviceName || '').trim();
  if (!name) return { clientType: 'unknown', isBrowser: false };
  if (HOST_DEVICE_NAME_RE.test(name)) return { clientType: 'host', isBrowser: false };
  if (MOBILE_APP_NAME_RE.test(name)) return { clientType: 'mobile', isBrowser: false };
  if (DESKTOP_APP_NAME_RE.test(name)) return { clientType: 'desktop', isBrowser: false };
  if (AMBIGUOUS_EMBEDDED_NAME_RE.test(name)) return { clientType: 'unknown', isBrowser: false };
  if (STRICT_BROWSER_NAME_RES.some((re) => re.test(name))) return { clientType: 'browser', isBrowser: true };
  return { clientType: 'unknown', isBrowser: false };
};

export const isStrictBrowserDevice = (device, ownerLogin = '') => {
  if (!device || typeof device !== 'object') return false;
  if (device.isBrowser === false) return false;
  const wantOwner = String(ownerLogin || '').trim().toLowerCase();
  if (!wantOwner || wantOwner === '__local__') return false;
  const devLogin = String(device.login || '').trim().toLowerCase();
  if (!devLogin || devLogin !== wantOwner) return false;
  return classifyDeviceClient(device).isBrowser;
};

const defaultDetectOwner = () => new Promise((resolve) => {
  const ghBin = process.env.HERDR_GH_BIN || 'gh';
  execFile(ghBin, ['api', 'user', '--jq', '.login'], { timeout: 6000 }, (err, stdout) => {
    const login = !err ? String(stdout || '').trim().toLowerCase() : '';
    resolve(/^[a-z0-9](?:[a-z0-9-]{0,38})$/i.test(login) ? login : '');
  });
});

export const createGithubAuth = ({
  dataDir,
  clientId = process.env.HERDR_GITHUB_CLIENT_ID || '',
  allowedUsers = process.env.HERDR_GITHUB_ALLOWED_USERS || '',
  multiTenant = process.env.HERDR_MULTI_TENANT === '1',
  publicSignup = process.env.HERDR_ALLOW_PUBLIC_SIGNUP === '1',
  saasRelayOnly = process.env.HERDR_SAAS_RELAY_ONLY === '1',
  inviteApproval = process.env.HERDR_INVITE_APPROVAL === '1',
  localOwners = process.env.HERDR_LOCAL_OWNER_LOGIN || '',
  adminLogins = process.env.HERDR_ADMIN_LOGINS || '',
  saasStore = null,
  fetchFn = globalThis.fetch,
  detectOwnerFn = defaultDetectOwner,
} = {}) => {
  const cfgPath = path.join(dataDir, 'github-auth.json');
  const devPath = path.join(dataDir, 'devices.json');
  const accessPath = path.join(dataDir, 'access-users.json');
  const pending = new Map();
  let loaded = false;
  let diskCfg = { clientId: '', appUrl: '', allowedUsers: [] };
  let devices = [];
  let accessMap = {};
  let detectedOwner = null;

  const parseAllowed = (raw) => (Array.isArray(raw) ? raw : String(raw || '').split(','))
    .map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);

  const readLegacyDevicesFile = async () => {
    try {
      const raw = await fs.readFile(devPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.devices)) {
        return { valid: false, missing: false, devices: [] };
      }
      return { valid: true, missing: false, devices: parsed.devices };
    } catch (err) {
      if (err && err.code === 'ENOENT') return { valid: true, missing: true, devices: [] };
      return { valid: false, missing: false, devices: [] };
    }
  };

  const ensureLoaded = async () => {
    if (loaded) return;
    diskCfg = await readJsonSafe(cfgPath, { clientId: '', appUrl: '', allowedUsers: [] });
    const legacyDev = await readLegacyDevicesFile();
    devices = legacyDev.devices;
    const accDoc = await readJsonSafe(accessPath, { users: {} });
    accessMap = accDoc && typeof accDoc.users === 'object' ? accDoc.users : {};
    if (saasStore && legacyDev.valid) {
      if (typeof saasStore.migrateLegacyDevices === 'function') {
        const res = saasStore.migrateLegacyDevices(devices);
        if (res?.migrated && !legacyDev.missing && devices.length > 0) {
          await fs.rename(devPath, `${devPath}.migrated`).catch(() => {});
        }
      } else {
        const migrated = typeof saasStore.getMeta === 'function' && saasStore.getMeta('legacy_devices_migrated') === '1';
        if (!migrated) {
          const existingDevCount = typeof saasStore.countAllDevices === 'function' ? saasStore.countAllDevices() : saasStore.listDevices('').length;
          if (devices.length > 0 && existingDevCount === 0) {
            for (const d of devices) {
              if (d?.id && d?.tokenHash) saasStore.upsertDevice(d);
            }
          }
          if (typeof saasStore.setMeta === 'function') saasStore.setMeta('legacy_devices_migrated', '1');
          if (!legacyDev.missing && devices.length > 0) {
            await fs.rename(devPath, `${devPath}.migrated`).catch(() => {});
          }
        }
      }
    }
    loaded = true;
  };

  const getClientId = async () => {
    await ensureLoaded();
    return String(clientId || diskCfg.clientId || '').trim();
  };

  const getAllowedUsers = async () => {
    await ensureLoaded();
    const explicit = parseAllowed(allowedUsers);
    if (explicit.length > 0) return explicit;
    const saved = parseAllowed(diskCfg.allowedUsers);
    if (saved.length > 0) return saved;
    if (detectedOwner === null) detectedOwner = await detectOwnerFn();
    return detectedOwner ? [detectedOwner] : [];
  };

  const getLocalOwners = async () => {
    if (saasRelayOnly) return [];
    await ensureLoaded();
    const explicit = parseAllowed(localOwners);
    if (explicit.length > 0) return explicit;
    return getAllowedUsers();
  };

  const getAdmins = async () => {
    await ensureLoaded();
    const explicit = parseAllowed(adminLogins);
    if (explicit.length > 0) return explicit;
    const owners = parseAllowed(localOwners);
    if (owners.length > 0) return owners;
    return getAllowedUsers();
  };

  const isLocalOwner = async (login) => {
    if (saasRelayOnly) return false;
    const clean = String(login || '').trim().toLowerCase();
    if (!clean) return false;
    return (await getLocalOwners()).includes(clean);
  };

  const isAdmin = async (login) => {
    const clean = String(login || '').trim().toLowerCase();
    if (!clean) return false;
    if (clean === '__local__') return true;
    return (await getAdmins()).includes(clean);
  };

  const getAccessRecord = async (login) => {
    await ensureLoaded();
    const clean = String(login || '').trim().toLowerCase();
    if (!clean) return null;
    if (saasStore) return saasStore.getAccessUser(clean);
    return accessMap[clean] || null;
  };

  const requestAccess = async (login, note = '') => {
    await ensureLoaded();
    const clean = String(login || '').trim().toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,38})$/i.test(clean)) {
      return { ok: false, error: '유효한 GitHub 사용자명이 아닙니다.' };
    }
    const existing = await getAccessRecord(clean);
    if (existing?.status === 'approved') return { ok: true, status: 'approved', user: existing };
    if (existing?.status === 'revoked') return { ok: false, status: 'revoked', error: '접근이 회수된 계정입니다.' };
    let rec;
    if (saasStore) {
      rec = saasStore.upsertAccessRequest(clean, note);
      saasStore.recordAudit(clean, 'access_requested', clean, { note: String(note || '').slice(0, 120) });
    } else {
      rec = { login: clean, status: 'pending', note: String(note || '').trim().slice(0, 200), requested_at: new Date().toISOString(), decided_at: '', decided_by: '' };
      accessMap[clean] = rec;
      await writeJsonSecure(accessPath, { users: accessMap });
    }
    return { ok: true, status: 'pending', user: rec };
  };

  const approveAccess = async (login, decidedBy = '', note = '') => {
    await ensureLoaded();
    const clean = String(login || '').trim().toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,38})$/i.test(clean)) return { ok: false, error: '유효한 GitHub 사용자명이 아닙니다.' };
    let rec;
    if (saasStore) {
      rec = saasStore.setAccessStatus(clean, 'approved', decidedBy, note);
      saasStore.recordAudit(decidedBy || 'admin', 'access_approved', clean, { note: String(note || '').slice(0, 120) });
    } else {
      const now = new Date().toISOString();
      rec = { login: clean, status: 'approved', note: String(note || '').trim().slice(0, 200), requested_at: accessMap[clean]?.requested_at || now, decided_at: now, decided_by: String(decidedBy || '').toLowerCase() };
      accessMap[clean] = rec;
      await writeJsonSecure(accessPath, { users: accessMap });
    }
    return { ok: true, status: 'approved', user: rec };
  };

  const revokeAccess = async (login, decidedBy = '', note = '') => {
    await ensureLoaded();
    const clean = String(login || '').trim().toLowerCase();
    if (!clean) return { ok: false, error: 'login required' };
    let revokedTokens = 0;
    let rec;
    if (saasStore) {
      rec = saasStore.setAccessStatus(clean, 'revoked', decidedBy, note);
      revokedTokens = saasStore.revokeAllDevicesForLogin(clean);
      saasStore.recordAudit(decidedBy || 'admin', 'access_revoked', clean, { revokedTokens, note: String(note || '').slice(0, 120) });
    } else {
      const now = new Date().toISOString();
      rec = { login: clean, status: 'revoked', note: String(note || '').trim().slice(0, 200), requested_at: accessMap[clean]?.requested_at || now, decided_at: now, decided_by: String(decidedBy || '').toLowerCase() };
      accessMap[clean] = rec;
      await writeJsonSecure(accessPath, { users: accessMap });
      for (const d of devices) {
        if (!d.revoked && d.login === clean) { d.revoked = true; revokedTokens += 1; }
      }
      await writeJsonSecure(devPath, { devices });
    }
    return { ok: true, status: 'revoked', revokedTokens, user: rec };
  };

  const listAccessUsers = async (statusFilter = '') => {
    await ensureLoaded();
    if (saasStore) return saasStore.listAccessUsers(statusFilter);
    const st = String(statusFilter || '').trim().toLowerCase();
    return Object.values(accessMap).filter((u) => !st || u.status === st);
  };

  const listAudit = async (login = '', limit = 50) => {
    await ensureLoaded();
    return saasStore ? saasStore.listAudit(login, limit) : [];
  };

  const isMultiTenant = () => Boolean(multiTenant);

  const isConfigured = async () => Boolean(await getClientId());

  const getInfo = async () => {
    const cid = await getClientId();
    const allowed = await getAllowedUsers();
    const activeDevs = saasStore ? saasStore.listDevices('') : devices.filter((d) => !d.revoked);
    return {
      githubEnabled: Boolean(cid),
      multiTenant: Boolean(multiTenant),
      saasRelayOnly: Boolean(saasRelayOnly),
      whitelistEnforced: !publicSignup,
      inviteGated: !publicSignup,
      publicSignup: Boolean(publicSignup),
      e2eeSupported: true,
      clientIdPrefix: cid ? `${cid.slice(0, 6)}…` : '',
      appUrl: String(diskCfg.appUrl || ''),
      allowedCount: allowed.length,
      deviceCount: activeDevs.length,
    };
  };

  const verifyDeviceToken = async (rawToken) => {
    await ensureLoaded();
    if (!rawToken || typeof rawToken !== 'string') return null;
    const hash = sha256Hex(rawToken.trim());
    if (saasStore) {
      const hit = saasStore.findActiveDeviceByHash(hash);
      if (!hit) return null;
      const acc = saasStore.getAccessUser(hit.login);
      if (acc?.status === 'revoked') return null;
      saasStore.touchDevice(hit.id);
      return { id: hit.id, login: hit.login, deviceName: hit.deviceName, kind: hit.kind || 'client' };
    }
    const hit = devices.find((d) => !d.revoked && !isDeviceExpired(d.expiresAt) && safeEqual(d.tokenHash, hash));
    if (!hit) return null;
    if (accessMap[hit.login]?.status === 'revoked') return null;
    hit.lastUsedAt = new Date().toISOString();
    return { id: hit.id, login: hit.login, deviceName: hit.deviceName, kind: hit.kind || 'client' };
  };

  const prunePending = () => {
    const now = Date.now();
    for (const [k, v] of pending.entries()) {
      if (v.expiresAt <= now) pending.delete(k);
    }
    while (pending.size >= MAX_PENDING_FLOWS) {
      pending.delete(pending.keys().next().value);
    }
  };

  const startDeviceFlow = async ({ deviceName = 'Mobile Device', kind = 'client' } = {}) => {
    const cid = await getClientId();
    if (!cid) return { ok: false, code: 'github_not_configured', status: 503, error: 'GitHub App Client ID가 설정되지 않았습니다.' };
    const allowed = await getAllowedUsers();
    if (!multiTenant && allowed.length === 0) return { ok: false, code: 'no_allowed_users', status: 503, error: '허용된 GitHub 계정이 설정되지 않았습니다.' };
    prunePending();
    const body = new URLSearchParams({ client_id: cid, scope: 'read:user' });
    const res = await fetchFn('https://github.com/login/device/code', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'herdr-chat-mobile' },
      body: body.toString(),
    });
    const data = await res.json();
    if (!res.ok || !data.device_code || !data.user_code) {
      return { ok: false, code: data.error || 'device_code_failed', status: 502, error: data.error_description || data.error || 'GitHub Device Flow 시작 실패 (GitHub App 설정에서 Enable Device Flow 확인 필요)' };
    }
    const flowId = crypto.randomBytes(16).toString('hex');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const interval = Math.max(5, Number(data.interval) || 5);
    const expiresIn = Math.max(60, Number(data.expires_in) || 900);
    pending.set(flowId, {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verifier,
      clientId: cid,
      deviceName: String(deviceName || 'Mobile Device').slice(0, 64),
      kind: kind === 'host' ? 'host' : 'client',
      interval,
      expiresAt: Date.now() + expiresIn * 1000,
    });
    const verificationUri = String(data.verification_uri || 'https://github.com/login/device').trim();
    const verificationUriComplete = String(
      data.verification_uri_complete || `${verificationUri}?user_code=${encodeURIComponent(data.user_code)}`
    ).trim();
    return {
      ok: true,
      flowId,
      verifier,
      userCode: data.user_code,
      verificationUri,
      verificationUriComplete,
      interval,
      expiresIn,
    };
  };

  const pollDeviceFlow = async ({ flowId, verifier, deviceName, note, issuanceChannel = '' } = {}) => {
    const flow = pending.get(String(flowId || ''));
    if (!flow || flow.expiresAt <= Date.now()) {
      pending.delete(String(flowId || ''));
      return { ok: false, status: 'expired', httpStatus: 410, error: '인증 코드가 만료되었습니다. 다시 시도하세요.' };
    }
    if (!safeEqual(flow.verifier, verifier)) {
      return { ok: false, status: 'invalid_verifier', httpStatus: 403, error: '세션 검증자(verifier)가 일치하지 않습니다.' };
    }
    const body = new URLSearchParams({ client_id: flow.clientId, device_code: flow.deviceCode, grant_type: DEVICE_GRANT });
    const res = await fetchFn('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'herdr-chat-mobile' },
      body: body.toString(),
    });
    const data = await res.json();
    if (data.error === 'authorization_pending') return { ok: true, status: 'pending', interval: flow.interval };
    if (data.error === 'slow_down') {
      flow.interval += 5;
      return { ok: true, status: 'pending', interval: flow.interval };
    }
    if (data.error || !data.access_token) {
      pending.delete(flowId);
      return { ok: false, status: data.error || 'denied', httpStatus: 401, error: data.error_description || data.error || 'GitHub 인증이 거부되었습니다.' };
    }
    const userRes = await fetchFn('https://api.github.com/user', {
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${data.access_token}`, 'user-agent': 'herdr-chat-mobile' },
    });
    const user = await userRes.json();
    const login = String(user?.login || '').trim().toLowerCase();
    const allowed = await getAllowedUsers();
    pending.delete(flowId);
    if (!userRes.ok || !login) {
      return { ok: false, status: 'user_not_allowed', httpStatus: 403, error: `GitHub 계정을 확인할 수 없습니다 (${login || 'unknown'}).` };
    }
    const accRec = await getAccessRecord(login);
    if (accRec?.status === 'revoked') {
      return { ok: false, status: 'user_revoked', httpStatus: 403, login, error: `접근이 회수된 계정입니다 (@${login}).` };
    }
    const allowOpen = Boolean(multiTenant && publicSignup);
    const explicitlyApproved = allowed.includes(login) || accRec?.status === 'approved';
    if (!allowOpen && !explicitlyApproved) {
      if (multiTenant && (inviteApproval || saasRelayOnly)) {
        const cleanNote = String(note || '').trim().slice(0, 200) || 'GitHub 원클릭 사용 신청';
        await requestAccess(login, cleanNote);
        return {
          ok: false,
          status: 'approval_pending',
          httpStatus: 403,
          login,
          error: `@${login} 계정의 사용 신청이 접수되었습니다. 운영자 승인 후 다시 로그인해 주세요.`,
        };
      }
      return { ok: false, status: 'user_not_allowed', httpStatus: 403, error: `허용되지 않은 GitHub 계정입니다 (${login}).` };
    }
    await ensureLoaded();
    const token = `hcm_${crypto.randomBytes(32).toString('hex')}`;
    const devBase = {
      id: `dev_${crypto.randomBytes(6).toString('hex')}`,
      tokenHash: sha256Hex(token),
      login,
      kind: flow.kind || 'client',
      deviceName: String(deviceName || flow.deviceName || 'Mobile Device').slice(0, 64),
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
      revoked: false,
    };
    let clientType;
    let isBrowser;
    if (devBase.kind === 'host') {
      clientType = 'host';
      isBrowser = false;
    } else if (issuanceChannel === 'web_cookie') {
      clientType = 'browser';
      isBrowser = true;
    } else if (issuanceChannel === 'bearer_client') {
      const inferred = classifyDeviceClient(devBase);
      clientType = inferred.isBrowser ? 'unknown' : inferred.clientType;
      isBrowser = false;
    } else {
      const inferred = classifyDeviceClient(devBase);
      clientType = inferred.clientType;
      isBrowser = inferred.isBrowser;
    }
    const dev = { ...devBase, clientType, isBrowser };
    if (saasStore) {
      saasStore.upsertDevice(dev);
      saasStore.recordAudit(login, 'device_authorized', dev.id, { kind: dev.kind, deviceName: dev.deviceName });
    } else {
      devices.push(dev);
      await writeJsonSecure(devPath, { devices });
    }
    return { ok: true, status: 'authorized', token, login, kind: dev.kind, deviceId: dev.id, deviceName: dev.deviceName };
  };

  const listDevices = async (currentToken = '', filterLogin = '') => {
    await ensureLoaded();
    const curHash = currentToken ? sha256Hex(currentToken.trim()) : '';
    const wantLogin = String(filterLogin || '').trim().toLowerCase();
    const rows = (saasStore ? saasStore.listDevices(wantLogin) : devices.filter((d) => !d.revoked && (!wantLogin || d.login === wantLogin)))
      .filter((d) => !isDeviceExpired(d.expiresAt));
    return rows.map((d) => {
      const { clientType, isBrowser } = classifyDeviceClient(d);
      const effIsBrowser = d.isBrowser === false ? false : isBrowser;
      return {
        id: d.id, login: d.login, kind: d.kind ?? '', deviceName: d.deviceName,
        clientType, isBrowser: effIsBrowser,
        createdAt: d.createdAt, lastUsedAt: d.lastUsedAt,
        current: Boolean(curHash && safeEqual(d.tokenHash, curHash)),
      };
    });
  };

  const resolveTokenDevice = async (rawToken) => {
    await ensureLoaded();
    if (!rawToken || typeof rawToken !== 'string') return null;
    const hash = sha256Hex(rawToken.trim());
    const hit = saasStore
      ? saasStore.findActiveDeviceByHash(hash)
      : devices.find((d) => !d.revoked && !isDeviceExpired(d.expiresAt) && safeEqual(d.tokenHash, hash));
    if (!hit) return null;
    const { clientType, isBrowser } = classifyDeviceClient(hit);
    return { ...hit, clientType, isBrowser: hit.isBrowser === false ? false : isBrowser };
  };

  const resolveTokenDeviceId = async (rawToken) => (await resolveTokenDevice(rawToken))?.id || '';

  const revokeDevice = async (id, ownerLogin = '', { scope = '' } = {}) => {
    await ensureLoaded();
    const wantLogin = String(ownerLogin || '').trim().toLowerCase();
    const cleanScope = String(scope || '').trim().toLowerCase();
    if (!wantLogin || wantLogin === '__local__') {
      return { ok: false, code: 'owner_required', httpStatus: 403, error: '검증된 본인 계정으로만 기기를 해제할 수 있습니다.' };
    }
    if (cleanScope && cleanScope !== 'browser' && cleanScope !== 'device') {
      return { ok: false, httpStatus: 400, error: 'invalid revoke scope' };
    }
    if (saasStore) {
      const stored = typeof saasStore.findActiveDeviceById === 'function'
        ? saasStore.findActiveDeviceById(id)
        : saasStore.listDevices(wantLogin).find((d) => d.id === id);
      if (!stored || stored.login !== wantLogin) return { ok: false, httpStatus: 404, error: 'device not found' };
      if (cleanScope === 'browser' && !isStrictBrowserDevice(stored, wantLogin)) {
        return { ok: false, code: 'not_browser_device', httpStatus: 403, error: '브라우저(Web Console) 연결이 아닌 기기는 브라우저 해제로 삭제할 수 없습니다.' };
      }
      const ok = saasStore.revokeDevice(id, wantLogin);
      if (!ok) return { ok: false, httpStatus: 404, error: 'device not found' };
      saasStore.recordAudit(wantLogin, cleanScope === 'browser' ? 'browser_device_revoked' : 'device_revoked', id, {});
      return { ok: true, id };
    }
    const hit = devices.find((d) => d.id === id && !d.revoked && d.login === wantLogin);
    if (!hit) return { ok: false, httpStatus: 404, error: 'device not found' };
    if (cleanScope === 'browser' && !isStrictBrowserDevice(hit, wantLogin)) {
      return { ok: false, code: 'not_browser_device', httpStatus: 403, error: '브라우저(Web Console) 연결이 아닌 기기는 브라우저 해제로 삭제할 수 없습니다.' };
    }
    hit.revoked = true;
    await writeJsonSecure(devPath, { devices });
    return { ok: true, id };
  };
  const revokeToken = async (rawToken) => {
    await ensureLoaded();
    const hash = sha256Hex(String(rawToken || '').trim());
    if (saasStore) return { ok: saasStore.revokeByHash(hash) };
    const hit = devices.find((d) => !d.revoked && !isDeviceExpired(d.expiresAt) && safeEqual(d.tokenHash, hash));
    if (!hit) return { ok: false };
    hit.revoked = true;
    await writeJsonSecure(devPath, { devices });
    return { ok: true, id: hit.id };
  };
  const saveClientId = async (newClientId, appUrl = '') => {
    const clean = String(newClientId || '').trim();
    if (!CLIENT_ID_RE.test(clean)) return { ok: false, error: '올바른 GitHub App / OAuth App Client ID 형식이 아닙니다 (Iv23li... 또는 Ov23li...).' };
    await ensureLoaded();
    diskCfg = { ...diskCfg, clientId: clean, appUrl: String(appUrl || diskCfg.appUrl || '') };
    await writeJsonSecure(cfgPath, diskCfg);
    return { ok: true, clientIdPrefix: `${clean.slice(0, 6)}…`, appUrl: diskCfg.appUrl };
  };
  const exchangeManifestCode = async (code) => {
    const clean = String(code || '').trim();
    if (!clean) return { ok: false, error: 'manifest code required' };
    const res = await fetchFn(`https://api.github.com/app-manifests/${encodeURIComponent(clean)}/conversions`, { method: 'POST', headers: { accept: 'application/vnd.github+json', 'user-agent': 'herdr-chat-mobile' } });
    const data = await res.json();
    if (!res.ok || !data.client_id) return { ok: false, error: data.message || 'GitHub App Manifest 변환 실패' };
    return saveClientId(data.client_id, data.slug ? `https://github.com/settings/apps/${data.slug}` : (data.html_url || 'https://github.com/settings/apps'));
  };

  return {
    isConfigured, isMultiTenant, isLocalOwner, isAdmin, getLocalOwners, getInfo, verifyDeviceToken, resolveTokenDevice, resolveTokenDeviceId, startDeviceFlow, pollDeviceFlow,
    listDevices, revokeDevice, revokeToken, saveClientId, exchangeManifestCode,
    requestAccess, approveAccess, revokeAccess, listAccessUsers, listAudit,
  };
};
