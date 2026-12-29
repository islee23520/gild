import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

export const isLoopbackRemote = (req) => {
  const raw = String(req?.socket?.remoteAddress || '').trim();
  return raw === '127.0.0.1' || raw === '::1' || raw === '::ffff:127.0.0.1';
};

export const createTicketStore = (defaultTtlMs = 60_000) => {
  const tickets = new Map(); // ticket -> { user, expiresAt }
  const prune = (now = Date.now()) => {
    for (const [k, v] of tickets.entries()) {
      if (v.expiresAt <= now) tickets.delete(k);
    }
  };
  const issue = (user, ttlMs = defaultTtlMs, now = Date.now()) => {
    prune(now);
    const ticket = `tkt_${crypto.randomBytes(24).toString('hex')}`;
    const expiresAt = now + Math.max(5_000, Math.min(300_000, ttlMs));
    tickets.set(ticket, { user, expiresAt });
    return { ticket, expiresAt };
  };
  const verify = (rawTicket, now = Date.now()) => {
    const clean = String(rawTicket || '').trim();
    if (!clean) return null;
    prune(now);
    const hit = tickets.get(clean);
    if (!hit || hit.expiresAt <= now) return null;
    return hit.user;
  };
  const revokeByDevice = (login, deviceId) => {
    const targetDev = String(deviceId || '').trim();
    const targetLogin = String(login || '').trim().toLowerCase();
    if (!targetDev) return 0;
    let removed = 0;
    for (const [k, v] of tickets.entries()) {
      const uDev = String(v?.user?.id || '').trim();
      const uLogin = String(v?.user?.login || '').trim().toLowerCase();
      if (uDev === targetDev && (!targetLogin || !uLogin || uLogin === targetLogin)) {
        tickets.delete(k);
        removed += 1;
      }
    }
    return removed;
  };
  return { issue, verify, revokeByDevice };
};

export const createLocalSecretManager = (dataDir) => {
  const filePath = path.join(dataDir, 'local-control-secret');
  let cached = '';
  const ensure = async () => {
    if (cached) return cached;
    try {
      const existing = (await fs.readFile(filePath, 'utf8')).trim();
      if (existing.length >= 32) {
        cached = existing;
        return cached;
      }
    } catch {}
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const secret = `lcs_${crypto.randomBytes(32).toString('hex')}`;
    const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, `${secret}\n`, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, filePath);
    cached = secret;
    return cached;
  };
  const verifyLoopbackRequest = async (req) => {
    if (!isLoopbackRemote(req)) return false;
    const hdr = String(req.headers['x-gild-local-secret'] || req.headers['x-gonow-local-secret'] || '').trim();
    if (!hdr) return false;
    const expected = await ensure();
    return safeEqual(hdr, expected);
  };
  return { ensure, verifyLoopbackRequest, filePath };
};

export const createHostTrustStore = (dataDir, { requireDoriHost = process.env.HERDR_REQUIRE_DORI_HOST !== '0', requireHcHost = null, saasStore = null } = {}) => {
  const enforceHc = requireHcHost !== null ? Boolean(requireHcHost) : Boolean(requireDoriHost);
  const filePath = path.join(dataDir, 'paired-hosts.json');
  const pairingCodes = new Map(); // code -> { login, expiresAt }
  let loaded = false;
  let hosts = {};

  const hostKeyFor = (login, hostId, hostCoreId = '') => {
    const core = String(hostCoreId || '').trim();
    return core ? `${login}::core:${core}` : `${login}::${hostId}`;
  };

  const load = async () => {
    if (loaded) return;
    if (saasStore) {
      for (const h of saasStore.listHosts('')) {
        hosts[hostKeyFor(h.login, h.hostId, h.hostCoreId)] = h;
      }
      loaded = true;
      return;
    }
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
      hosts = parsed && typeof parsed === 'object' && parsed.hosts && typeof parsed.hosts === 'object' ? parsed.hosts : {};
    } catch {
      hosts = {};
    }
    loaded = true;
  };

  const save = async (singleHost = null) => {
    if (saasStore) {
      if (singleHost) saasStore.upsertHost(singleHost);
      else for (const h of Object.values(hosts)) saasStore.upsertHost(h);
      return;
    }
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify({ hosts }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, filePath);
  };

  const issuePairingCode = (login, ttlMs = 5 * 60_000, now = Date.now()) => {
    const cleanLogin = String(login || '').trim().toLowerCase();
    for (const [k, v] of pairingCodes.entries()) if (v.expiresAt <= now) pairingCodes.delete(k);
    const code = String(crypto.randomInt(100000, 999999));
    const expiresAt = now + ttlMs;
    pairingCodes.set(code, { login: cleanLogin, expiresAt });
    return { code, expiresAt };
  };

  const verifyHostHandshake = async ({
    login, hostId, hostCoreId = '', hostLabel = '', platform = '', hcVerified = false, hcVersion = '',
    hostFingerprint = '', e2eePubKey = '', pairingCode = '', isLocalOwner = false,
  }) => {
    await load();
    const cleanLogin = String(login || '').trim().toLowerCase();
    const cleanId = String(hostId || '').trim();
    const cleanCoreId = String(hostCoreId || '').trim();
    const fp = String(hostFingerprint || '').trim();
    if (!cleanLogin || !cleanId) return { ok: false, code: 'invalid_host', error: 'hostId 및 login이 필요합니다.' };
    if (enforceHc && !hcVerified) {
      return {
        ok: false,
        code: 'hc_required',
        compatCode: 'dori_host_required',
        error: 'herdr-core (hc)가 설치·실행된 장비만 연결할 수 있습니다.',
      };
    }
    const key = hostKeyFor(cleanLogin, cleanId, cleanCoreId);
    const legacyKey = `${cleanLogin}::${cleanId}`;
    let existing = hosts[key];
    if (!existing && cleanCoreId && hosts[legacyKey]) {
      existing = hosts[legacyKey];
      delete hosts[legacyKey];
      existing.hostCoreId = cleanCoreId;
      hosts[key] = existing;
    }
    const nowIso = new Date().toISOString();
    if (existing) {
      if (existing.hostFingerprint && fp && existing.hostFingerprint !== fp) {
        return { ok: false, code: 'fingerprint_mismatch', error: '등록된 호스트 지문과 일치하지 않아 연결을 차단했습니다.' };
      }
      if (!existing.approved) {
        const codeHit = pairingCode ? pairingCodes.get(String(pairingCode).trim()) : null;
        if (codeHit && codeHit.login === cleanLogin && codeHit.expiresAt > Date.now()) {
          pairingCodes.delete(String(pairingCode).trim());
          existing.approved = true;
          existing.approvedAt = nowIso;
        } else {
          return { ok: false, code: 'pairing_required', error: '미승인 호스트입니다. 모바일 앱에서 페어링 승인 또는 페어링 코드를 입력해 주세요.' };
        }
      }
      existing.hostId = cleanId;
      if (cleanCoreId) existing.hostCoreId = cleanCoreId;
      existing.hostLabel = String(hostLabel || existing.hostLabel || cleanId).slice(0, 64);
      existing.hcVersion = String(hcVersion || existing.hcVersion || '').slice(0, 64);
      if (e2eePubKey) existing.e2eePubKey = String(e2eePubKey).trim();
      existing.lastSeenAt = nowIso;
      if (fp && !existing.hostFingerprint) existing.hostFingerprint = fp;
      await save(existing);
      return { ok: true, approved: true, host: existing };
    }

    const codeHit = pairingCode ? pairingCodes.get(String(pairingCode).trim()) : null;
    const codeValid = Boolean(codeHit && codeHit.login === cleanLogin && codeHit.expiresAt > Date.now());
    if (codeValid) pairingCodes.delete(String(pairingCode).trim());
    const autoApproved = Boolean(isLocalOwner || codeValid);
    hosts[key] = {
      login: cleanLogin,
      hostId: cleanId,
      hostCoreId: cleanCoreId,
      hostLabel: String(hostLabel || cleanId).slice(0, 64),
      platform: String(platform || 'unknown').slice(0, 32),
      hcVerified: Boolean(hcVerified),
      hcVersion: String(hcVersion || '').slice(0, 64),
      hostFingerprint: fp,
      e2eePubKey: String(e2eePubKey || '').trim(),
      approved: autoApproved,
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
      ...(autoApproved ? { approvedAt: nowIso } : {}),
    };
    await save(hosts[key]);
    if (!autoApproved) {
      return { ok: false, code: 'pairing_required', error: '신규 호스트 페어링 승인이 필요합니다. 모바일 기기 관리에서 페어링 코드를 발급해 연결해 주세요.' };
    }
    return { ok: true, approved: true, host: hosts[key] };
  };

  const approveHost = async (login, hostIdOrCoreId) => {
    await load();
    const cleanLogin = String(login || '').trim().toLowerCase();
    const target = String(hostIdOrCoreId || '').trim();
    const hit = hosts[`${cleanLogin}::core:${target}`]
      || hosts[`${cleanLogin}::${target}`]
      || Object.values(hosts).find((h) => h.login === cleanLogin && (h.hostCoreId === target || h.hostId === target));
    if (!hit) return { ok: false, error: 'host not found' };
    hit.approved = true;
    hit.approvedAt = new Date().toISOString();
    await save(hit);
    return { ok: true, host: hit };
  };

  const revokeHost = async (login, ids = []) => {
    await load();
    const cleanLogin = String(login || '').trim().toLowerCase();
    const idSet = new Set(
      (Array.isArray(ids) ? ids : [ids])
        .map((v) => String(v || '').trim())
        .filter(Boolean),
    );
    if (!cleanLogin || idSet.size === 0) return { ok: false, updated: 0 };
    let updated = 0;
    const nowIso = new Date().toISOString();
    for (const h of Object.values(hosts)) {
      if (h.login !== cleanLogin) continue;
      if (idSet.has(h.hostId) || (h.hostCoreId && idSet.has(h.hostCoreId))) {
        h.approved = false;
        delete h.approvedAt;
        h.revokedAt = nowIso;
        await save(h);
        updated += 1;
      }
    }
    return { ok: true, updated };
  };

  const removeAccountHosts = async (login) => {
    await load();
    const cleanLogin = String(login || '').trim().toLowerCase();
    let removed = 0;
    for (const [k, h] of Object.entries(hosts)) {
      if (h.login === cleanLogin) {
        delete hosts[k];
        removed += 1;
      }
    }
    for (const [code, rec] of pairingCodes.entries()) {
      if (rec.login === cleanLogin) pairingCodes.delete(code);
    }
    if (!saasStore && removed > 0) await save();
    return removed;
  };

  const listTrustedHosts = async (login) => {
    await load();
    const want = String(login || '').trim().toLowerCase();
    return Object.values(hosts).filter((h) => !want || h.login === want);
  };

  return {
    issuePairingCode, verifyHostHandshake, approveHost, revokeHost, listTrustedHosts,
    removeAccountHosts, requireDoriHost: enforceHc, requireHcHost: enforceHc,
  };
};
