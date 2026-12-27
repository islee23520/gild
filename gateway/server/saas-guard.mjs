const DEFAULT_MAX_AUTH_PER_MIN = 20;
const DEFAULT_MAX_API_PER_MIN = 240;
const DEFAULT_MAX_HOSTS_PER_USER = 5;
const DEFAULT_MAX_PTYS_PER_USER = 8;
const DEFAULT_MAX_RPC_BYTES = 6 * 1024 * 1024;
const MAX_BUCKETS = 4096;

export const isE2eeControlPlanePath = (pathName) => {
  const p = String(pathName || '');
  return (
    p === '/api/health' ||
    p === '/api/account' ||
    p === '/api/host/ws' ||
    p === '/api/hosts' ||
    p.startsWith('/api/hosts/') ||
    p.startsWith('/api/auth/') ||
    p.startsWith('/api/access/') ||
    p.startsWith('/api/admin/') ||
    p.startsWith('/api/e2ee/')
  );
};

const parsePosInt = (raw, fallback) => {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

export const getClientIp = (req, { trustProxy = process.env.HERDR_TRUST_PROXY === '1' } = {}) => {
  if (trustProxy) {
    const cf = String(req?.headers?.['cf-connecting-ip'] || '').trim();
    if (cf) return cf;
    const xff = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
    if (xff) return xff;
  }
  return String(req?.socket?.remoteAddress || 'unknown').trim() || 'unknown';
};

export const createSaasGuard = ({
  saasRelayOnly = process.env.HERDR_SAAS_RELAY_ONLY === '1',
  requireE2ee = process.env.HERDR_REQUIRE_E2EE === '1',
  trustProxy = process.env.HERDR_TRUST_PROXY === '1',
  maxAuthPerMin = parsePosInt(process.env.HERDR_RATE_AUTH_PER_MIN, DEFAULT_MAX_AUTH_PER_MIN),
  maxApiPerMin = parsePosInt(process.env.HERDR_RATE_API_PER_MIN, DEFAULT_MAX_API_PER_MIN),
  maxHostsPerUser = parsePosInt(process.env.HERDR_MAX_HOSTS_PER_USER, DEFAULT_MAX_HOSTS_PER_USER),
  maxPtysPerUser = parsePosInt(process.env.HERDR_MAX_PTYS_PER_USER, DEFAULT_MAX_PTYS_PER_USER),
  maxRpcBytes = parsePosInt(process.env.HERDR_MAX_RPC_BYTES, DEFAULT_MAX_RPC_BYTES),
} = {}) => {
  const buckets = new Map(); // key -> { count, resetAt }

  const prune = (now) => {
    if (buckets.size < MAX_BUCKETS) return;
    for (const [k, v] of buckets.entries()) {
      if (v.resetAt <= now) buckets.delete(k);
    }
    while (buckets.size >= MAX_BUCKETS) {
      buckets.delete(buckets.keys().next().value);
    }
  };

  const checkRateLimit = (bucketKey, limitPerMin, now = Date.now()) => {
    const clean = String(bucketKey || '').trim();
    const limit = Math.max(1, Number(limitPerMin) || 1);
    if (!clean) return { ok: true, remaining: limit, retryAfterSec: 0 };
    prune(now);
    let cur = buckets.get(clean);
    if (!cur || cur.resetAt <= now) {
      cur = { count: 0, resetAt: now + 60_000 };
      buckets.set(clean, cur);
    }
    cur.count += 1;
    if (cur.count > limit) {
      const retryAfterSec = Math.max(1, Math.ceil((cur.resetAt - now) / 1000));
      return { ok: false, remaining: 0, retryAfterSec };
    }
    return { ok: true, remaining: Math.max(0, limit - cur.count), retryAfterSec: 0 };
  };

  const checkAuthRate = (req, now = Date.now()) =>
    checkRateLimit(`auth:${getClientIp(req, { trustProxy })}`, maxAuthPerMin, now);

  const checkApiRate = (loginOrIp, now = Date.now()) =>
    checkRateLimit(`api:${String(loginOrIp || 'anon').toLowerCase()}`, maxApiPerMin, now);

  const checkHostQuota = (login, existingCount, isReconnect = false) => {
    if (isReconnect) return { ok: true, max: maxHostsPerUser };
    if (existingCount >= maxHostsPerUser) {
      return {
        ok: false,
        code: 'host_quota_exceeded',
        max: maxHostsPerUser,
        error: `계정당 최대 ${maxHostsPerUser}대의 온라인 호스트까지 연결할 수 있습니다.`,
      };
    }
    return { ok: true, max: maxHostsPerUser };
  };

  const checkPtyQuota = (login, activeCount) => {
    if (activeCount >= maxPtysPerUser) {
      return {
        ok: false,
        code: 'pty_quota_exceeded',
        max: maxPtysPerUser,
        error: `계정당 최대 ${maxPtysPerUser}개의 동시 터미널 스트림까지 허용됩니다.`,
      };
    }
    return { ok: true, max: maxPtysPerUser };
  };

  const checkRpcSize = (byteLength) => {
    const n = Number(byteLength) || 0;
    if (n > maxRpcBytes) {
      return {
        ok: false,
        code: 'rpc_too_large',
        max: maxRpcBytes,
        error: `RPC payload exceeds ${maxRpcBytes} bytes`,
      };
    }
    return { ok: true, max: maxRpcBytes };
  };

  return {
    saasRelayOnly: Boolean(saasRelayOnly),
    requireE2ee: Boolean(requireE2ee),
    maxAuthPerMin,
    maxApiPerMin,
    maxHostsPerUser,
    maxPtysPerUser,
    maxRpcBytes,
    getClientIp: (req) => getClientIp(req, { trustProxy }),
    checkRateLimit,
    checkAuthRate,
    checkApiRate,
    checkHostQuota,
    checkPtyQuota,
    checkRpcSize,
    isControlPlanePath: isE2eeControlPlanePath,
  };
};
