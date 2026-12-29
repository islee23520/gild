import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let sqliteMod = null;
try {
  sqliteMod = await import('node:sqlite');
} catch {
  sqliteMod = null;
}

const SAFE_AUDIT_KEYS = new Set([
  'kind', 'platform', 'revokedTokens', 'disconnectedHosts', 'reason',
  'status', 'code', 'count', 'retentionDays', 'anonymized', 'scope',
]);
const SAFE_TOKEN_RE = /^[a-z0-9_.:-]{1,48}$/i;

export const scrubAuditTarget = (targetId) => {
  const raw = String(targetId || '').trim();
  if (!raw) return '';
  if (raw.length > 80 || raw.includes('/') || raw.includes('\\') || raw.includes('..')) {
    return `sha256:${crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 12)}`;
  }
  return raw;
};

export const scrubAuditMeta = (meta) => {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return {};
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (!SAFE_AUDIT_KEYS.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string' && SAFE_TOKEN_RE.test(v)) out[k] = v;
  }
  return out;
};

export const buildHostKey = (login, hostId, hostCoreId = '') => {
  const cleanLogin = String(login || '').trim().toLowerCase();
  const core = String(hostCoreId || '').trim();
  return core ? `${cleanLogin}::core:${core}` : `${cleanLogin}::${String(hostId || '').trim()}`;
};

export const isSqliteAvailable = () => Boolean(sqliteMod?.DatabaseSync);

const STRICT_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
export const EXPIRED_SENTINEL = '1970-01-01T00:00:00.000Z';

export const normalizeStrictExpiryIso = (raw) => {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') return EXPIRED_SENTINEL;
  const m = STRICT_ISO_RE.exec(raw);
  if (!m) return EXPIRED_SENTINEL;
  const yi = Number(m[1]), moi = Number(m[2]), di = Number(m[3]);
  const hi = Number(m[4]), mii = Number(m[5]), si = Number(m[6]);
  if (moi < 1 || moi > 12 || di < 1 || di > 31 || hi > 23 || mii > 59 || si > 59) return EXPIRED_SENTINEL;
  const probe = new Date(Date.UTC(yi, moi - 1, di, hi, mii, si));
  if (probe.getUTCFullYear() !== yi || (probe.getUTCMonth() + 1) !== moi || probe.getUTCDate() !== di) return EXPIRED_SENTINEL;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : EXPIRED_SENTINEL;
};

export const normalizeStrictNowIso = (raw) => {
  const norm = normalizeStrictExpiryIso(raw);
  return norm && norm !== EXPIRED_SENTINEL ? norm : new Date().toISOString();
};

export const isDeviceExpired = (expiresAt, nowIso = new Date().toISOString()) => {
  const normExp = normalizeStrictExpiryIso(expiresAt);
  if (!normExp) return false;
  return Date.parse(normExp) <= Date.parse(normalizeStrictNowIso(nowIso));
};

export const createSaasStore = (dataDir, { enableSqlite = process.env.HERDR_USE_SQLITE !== '0' } = {}) => {
  if (!enableSqlite || !isSqliteAvailable()) return null;
  fs.mkdirSync(dataDir, { recursive: true });
  const primaryDb = path.join(dataDir, 'gild-saas.sqlite');
  const legacyDb = path.join(dataDir, 'gonow-saas.sqlite');
  const dbPath = !fs.existsSync(primaryDb) && fs.existsSync(legacyDb) ? legacyDb : primaryDb;
  const db = new sqliteMod.DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      login TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT '',
      device_name TEXT NOT NULL DEFAULT '',
      client_type TEXT NOT NULL DEFAULT '',
      is_browser INTEGER DEFAULT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL,
      expires_at TEXT NOT NULL DEFAULT '',
      revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_devices_login ON devices(login);
    CREATE TABLE IF NOT EXISTS store_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS paired_hosts (
      host_key TEXT PRIMARY KEY,
      login TEXT NOT NULL,
      host_id TEXT NOT NULL,
      host_core_id TEXT NOT NULL DEFAULT '',
      host_label TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT 'unknown',
      hc_verified INTEGER NOT NULL DEFAULT 0,
      hc_version TEXT NOT NULL DEFAULT '',
      host_fingerprint TEXT NOT NULL DEFAULT '',
      e2ee_pubkey TEXT NOT NULL DEFAULT '',
      approved INTEGER NOT NULL DEFAULT 0,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      approved_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_hosts_login ON paired_hosts(login);
    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      login TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL,
      target_id TEXT NOT NULL DEFAULT '',
      meta_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS access_users (
      login TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'pending',
      note TEXT NOT NULL DEFAULT '',
      requested_at TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT '',
      decided_by TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_access_status ON access_users(status);
  `);

  const devCols = db.prepare('PRAGMA table_info(devices)').all();
  if (!devCols.some((c) => c.name === 'client_type')) {
    db.exec("ALTER TABLE devices ADD COLUMN client_type TEXT NOT NULL DEFAULT ''");
  }
  if (!devCols.some((c) => c.name === 'is_browser')) {
    db.exec('ALTER TABLE devices ADD COLUMN is_browser INTEGER DEFAULT NULL');
  }
  const cols = db.prepare('PRAGMA table_info(paired_hosts)').all();
  if (!cols.some((c) => c.name === 'host_core_id')) {
    db.exec("ALTER TABLE paired_hosts ADD COLUMN host_core_id TEXT NOT NULL DEFAULT ''");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_hosts_core_id ON paired_hosts(login, host_core_id)');

  const mapDevice = (row) => (row ? {
    id: row.id,
    tokenHash: row.token_hash,
    login: row.login,
    kind: row.kind,
    deviceName: row.device_name,
    ...(row.client_type ? { clientType: row.client_type } : {}),
    ...(row.is_browser === 0 || row.is_browser === 1 ? { isBrowser: row.is_browser === 1 } : {}),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: normalizeStrictExpiryIso(row.expires_at),
    revoked: Boolean(row.revoked),
  } : null);

  const mapHost = (row) => (row ? {
    login: row.login,
    hostId: row.host_id,
    hostCoreId: row.host_core_id || '',
    hostLabel: row.host_label,
    platform: row.platform,
    hcVerified: Boolean(row.hc_verified),
    hcVersion: row.hc_version,
    hostFingerprint: row.host_fingerprint,
    e2eePubKey: row.e2ee_pubkey,
    approved: Boolean(row.approved),
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    ...(row.approved_at ? { approvedAt: row.approved_at } : {}),
  } : null);

  const stmts = {
    upsertDev: db.prepare(`
      INSERT INTO devices (id, token_hash, login, kind, device_name, client_type, is_browser, created_at, last_used_at, expires_at, revoked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        token_hash=excluded.token_hash, login=excluded.login, kind=excluded.kind,
        device_name=excluded.device_name, client_type=excluded.client_type, is_browser=excluded.is_browser,
        last_used_at=excluded.last_used_at, expires_at=excluded.expires_at,
        revoked=MAX(devices.revoked, excluded.revoked)
    `),
    getMeta: db.prepare('SELECT value FROM store_meta WHERE key = ? LIMIT 1'),
    setMeta: db.prepare('INSERT INTO store_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
    byHash: db.prepare('SELECT * FROM devices WHERE token_hash = ? AND revoked = 0 LIMIT 1'),
    byId: db.prepare('SELECT * FROM devices WHERE id = ? AND revoked = 0 LIMIT 1'),
    byIdAny: db.prepare('SELECT id, token_hash, login, kind, client_type, is_browser, expires_at, revoked FROM devices WHERE id = ? LIMIT 1'),
    reconcileDevMeta: db.prepare('UPDATE devices SET kind = ?, client_type = ?, is_browser = ?, expires_at = ?, revoked = ? WHERE id = ? AND token_hash = ? AND login = ?'),
    countAllDevs: db.prepare('SELECT COUNT(*) AS cnt FROM devices'),
    touchDev: db.prepare('UPDATE devices SET last_used_at = ? WHERE id = ?'),
    listDevs: db.prepare("SELECT * FROM devices WHERE revoked = 0 AND (? = '' OR login = ?) ORDER BY created_at DESC"),
    revokeById: db.prepare('UPDATE devices SET revoked = 1 WHERE id = ? AND revoked = 0 AND login = ?'),
    revokeByHash: db.prepare('UPDATE devices SET revoked = 1 WHERE token_hash = ? AND revoked = 0'),
    pruneExpired: db.prepare("UPDATE devices SET revoked = 1 WHERE revoked = 0 AND expires_at != '' AND expires_at <= ?"),
    upsertHost: db.prepare(`
      INSERT INTO paired_hosts (host_key, login, host_id, host_core_id, host_label, platform, hc_verified, hc_version, host_fingerprint, e2ee_pubkey, approved, first_seen_at, last_seen_at, approved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(host_key) DO UPDATE SET
        host_id=excluded.host_id,
        host_core_id=CASE WHEN excluded.host_core_id != '' THEN excluded.host_core_id ELSE paired_hosts.host_core_id END,
        host_label=excluded.host_label, platform=excluded.platform, hc_verified=excluded.hc_verified,
        hc_version=excluded.hc_version, host_fingerprint=excluded.host_fingerprint,
        e2ee_pubkey=CASE WHEN excluded.e2ee_pubkey != '' THEN excluded.e2ee_pubkey ELSE paired_hosts.e2ee_pubkey END,
        approved=excluded.approved, last_seen_at=excluded.last_seen_at,
        approved_at=CASE WHEN excluded.approved_at != '' THEN excluded.approved_at ELSE paired_hosts.approved_at END
    `),
    getHost: db.prepare('SELECT * FROM paired_hosts WHERE host_key = ? LIMIT 1'),
    findHostByCoreOrId: db.prepare("SELECT * FROM paired_hosts WHERE login = ? AND ((? != '' AND host_core_id = ?) OR host_id = ?) LIMIT 1"),
    deleteHostByKey: db.prepare('DELETE FROM paired_hosts WHERE host_key = ?'),
    deleteDevicesByLogin: db.prepare('DELETE FROM devices WHERE login = ?'),
    deleteHostsByLogin: db.prepare('DELETE FROM paired_hosts WHERE login = ?'),
    deleteAccessByLogin: db.prepare('DELETE FROM access_users WHERE login = ?'),
    purgeOldAuditByLogin: db.prepare('DELETE FROM audit_events WHERE login = ? AND ts < ?'),
    anonymizeAuditByLogin: db.prepare("UPDATE audit_events SET login = ?, target_id = CASE WHEN target_id = ? THEN ? ELSE target_id END, meta_json = '{}' WHERE login = ?"),
    listHosts: db.prepare("SELECT * FROM paired_hosts WHERE (? = '' OR login = ?) ORDER BY last_seen_at DESC"),
    insertAudit: db.prepare('INSERT INTO audit_events (ts, login, event_type, target_id, meta_json) VALUES (?, ?, ?, ?, ?)'),
    listAudit: db.prepare("SELECT * FROM audit_events WHERE (? = '' OR login = ?) ORDER BY id DESC LIMIT ?"),
    revokeByLogin: db.prepare('UPDATE devices SET revoked = 1 WHERE login = ? AND revoked = 0'),
    upsertAccessReq: db.prepare(`
      INSERT INTO access_users (login, status, note, requested_at, decided_at, decided_by)
      VALUES (?, 'pending', ?, ?, '', '')
      ON CONFLICT(login) DO UPDATE SET
        note=CASE WHEN excluded.note != '' THEN excluded.note ELSE access_users.note END,
        requested_at=CASE WHEN access_users.status = 'pending' THEN excluded.requested_at ELSE access_users.requested_at END
    `),
    setAccessStatus: db.prepare(`
      INSERT INTO access_users (login, status, note, requested_at, decided_at, decided_by)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(login) DO UPDATE SET
        status=excluded.status,
        note=CASE WHEN excluded.note != '' THEN excluded.note ELSE access_users.note END,
        decided_at=excluded.decided_at,
        decided_by=excluded.decided_by
    `),
    getAccessUser: db.prepare('SELECT * FROM access_users WHERE login = ? LIMIT 1'),
    listAccessUsers: db.prepare("SELECT * FROM access_users WHERE (? = '' OR status = ?) ORDER BY requested_at DESC"),
  };

  return {
    dbPath,
    getMeta(key) {
      const k = String(key || '').trim();
      return k ? String(stmts.getMeta.get(k)?.value || '') : '';
    },
    setMeta(key, value) {
      const k = String(key || '').trim();
      if (k) stmts.setMeta.run(k, String(value ?? ''));
    },
    migrateLegacyDevices(legacyDevices = []) {
      const list = Array.isArray(legacyDevices) ? legacyDevices : [];
      const normBr = (v) => (v === true ? 1 : (v == null ? null : 0));
      const kindRank = (raw) => {
        const k = String(raw || '').trim().toLowerCase();
        if (k === 'host') return 3;
        if (k && k !== 'client') return 2;
        if (!k) return 1;
        return 0;
      };
      const mergeKind = (a, b) => {
        const sa = String(a ?? '').trim(), sb = String(b ?? '').trim();
        const ra = kindRank(sa), rb = kindRank(sb);
        if (ra !== rb) return ra > rb ? sa : sb;
        return sa <= sb ? sa : sb;
      };
      const mergeClientType = (a, b) => {
        const sa = String(a ?? '').trim().toLowerCase(), sb = String(b ?? '').trim().toLowerCase();
        if (sa === sb) return sa;
        if (sa === 'host' || sb === 'host') return 'host';
        const nonBrA = Boolean(sa && sa !== 'browser'), nonBrB = Boolean(sb && sb !== 'browser');
        if (nonBrA && nonBrB) return 'unknown';
        if (nonBrA) return sa;
        if (nonBrB) return sb;
        return sa || sb;
      };
      const pickEarlierExpiry = (a, b) => {
        const sa = normalizeStrictExpiryIso(a), sb = normalizeStrictExpiryIso(b);
        if (!sa) return sb;
        if (!sb) return sa;
        return sa <= sb ? sa : sb;
      };
      db.exec('BEGIN IMMEDIATE');
      try {
        if (String(stmts.getMeta.get('legacy_devices_migrated')?.value || '') === '1') {
          db.exec('COMMIT');
          return { migrated: false, inserted: 0, reconciled: 0 };
        }
        const merged = new Map();
        for (const dev of list) {
          if (!dev?.id || !dev?.tokenHash) continue;
          const login = String(dev.login || '').trim().toLowerCase();
          const kind = String(dev.kind ?? '').trim();
          const clientType = String(dev.clientType ?? '').trim().toLowerCase();
          const deviceName = String(dev.deviceName || '').trim();
          const expiresAt = normalizeStrictExpiryIso(dev.expiresAt);
          const isBr = normBr(dev.isBrowser);
          const prev = merged.get(dev.id);
          if (!prev) {
            merged.set(dev.id, {
              id: dev.id, tokenHash: String(dev.tokenHash), login, kind,
              deviceName, clientType, isBr,
              createdAt: dev.createdAt || new Date().toISOString(),
              lastUsedAt: dev.lastUsedAt || new Date().toISOString(),
              expiresAt, revoked: Boolean(dev.revoked),
            });
          } else {
            if (prev.tokenHash !== String(dev.tokenHash) || prev.login !== login) {
              throw new Error(`Conflicting duplicate legacy device id: ${dev.id}`);
            }
            prev.kind = mergeKind(prev.kind, kind);
            prev.clientType = mergeClientType(prev.clientType, clientType);
            if (prev.isBr !== 0 && isBr === 0) prev.isBr = 0;
            else if (prev.isBr === null && isBr === 1) prev.isBr = 1;
            if ((prev.clientType && prev.clientType !== 'browser') || prev.kind.toLowerCase() !== 'client') prev.isBr = 0;
            prev.revoked = Boolean(prev.revoked || dev.revoked);
            prev.expiresAt = pickEarlierExpiry(prev.expiresAt, expiresAt);
            if (!prev.deviceName && deviceName) prev.deviceName = deviceName;
            else if (prev.deviceName && deviceName && prev.deviceName.toLowerCase() !== deviceName.toLowerCase()) {
              prev.isBr = 0;
              if (deviceName < prev.deviceName) prev.deviceName = deviceName;
            }
          }
        }
        const existingCount = Number(stmts.countAllDevs.get()?.cnt || 0);
        let inserted = 0;
        let reconciled = 0;
        if (existingCount === 0) {
          for (const d of merged.values()) {
            stmts.upsertDev.run(
              d.id, d.tokenHash, d.login, d.kind, d.deviceName, d.clientType, d.isBr,
              d.createdAt, d.lastUsedAt, d.expiresAt, d.revoked ? 1 : 0,
            );
            inserted += 1;
          }
        } else {
          for (const d of merged.values()) {
            const existing = stmts.byIdAny.get(d.id);
            if (!existing || existing.token_hash !== d.tokenHash || existing.login !== d.login) continue;
            const nextKind = mergeKind(existing.kind, d.kind);
            const nextType = mergeClientType(existing.client_type, d.clientType);
            const nextIsBr = (existing.is_browser === 0 || d.isBr === 0 || (nextType && nextType !== 'browser') || nextKind.toLowerCase() !== 'client')
              ? 0
              : existing.is_browser;
            const nextExpiresAt = pickEarlierExpiry(existing.expires_at, d.expiresAt);
            const nextRevoked = (existing.revoked || d.revoked) ? 1 : 0;
            if (
              nextKind === existing.kind
              && nextType === existing.client_type
              && nextIsBr === existing.is_browser
              && nextExpiresAt === String(existing.expires_at || '')
              && nextRevoked === Number(existing.revoked || 0)
            ) continue;
            const ch = stmts.reconcileDevMeta.run(nextKind, nextType, nextIsBr, nextExpiresAt, nextRevoked, d.id, existing.token_hash, existing.login).changes;
            if (ch > 0) reconciled += 1;
          }
        }
        stmts.setMeta.run('legacy_devices_migrated', '1');
        db.exec('COMMIT');
        return { migrated: true, inserted, reconciled };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },
    upsertDevice(dev) {
      const isBr = dev.isBrowser === true ? 1 : (dev.isBrowser == null ? null : 0);
      const normExp = normalizeStrictExpiryIso(dev.expiresAt);
      stmts.upsertDev.run(
        dev.id, dev.tokenHash, dev.login, String(dev.kind ?? '').trim(), dev.deviceName || '',
        String(dev.clientType ?? '').trim().toLowerCase(), isBr,
        dev.createdAt || new Date().toISOString(), dev.lastUsedAt || new Date().toISOString(),
        normExp, dev.revoked ? 1 : 0,
      );
    },
    findActiveDeviceByHash(hash, nowIso = new Date().toISOString()) {
      const row = stmts.byHash.get(hash);
      if (!row) return null;
      if (isDeviceExpired(row.expires_at, nowIso)) {
        stmts.revokeByHash.run(hash);
        return null;
      }
      return mapDevice(row);
    },
    findActiveDeviceById(id) {
      const clean = String(id || '').trim();
      return clean ? mapDevice(stmts.byId.get(clean)) : null;
    },
    countAllDevices() {
      return Number(stmts.countAllDevs.get()?.cnt || 0);
    },
    touchDevice(id, nowIso = new Date().toISOString()) {
      stmts.touchDev.run(nowIso, id);
    },
    listDevices(login = '') {
      const clean = String(login || '').trim().toLowerCase();
      return stmts.listDevs.all(clean, clean).map(mapDevice);
    },
    revokeDevice(id, ownerLogin = '') {
      const clean = String(ownerLogin || '').trim().toLowerCase();
      if (!clean || clean === '__local__') return false;
      return stmts.revokeById.run(id, clean).changes > 0;
    },
    revokeByHash(hash) {
      return stmts.revokeByHash.run(hash).changes > 0;
    },
    revokeAllDevicesForLogin(login) {
      const clean = String(login || '').trim().toLowerCase();
      return clean ? stmts.revokeByLogin.run(clean).changes : 0;
    },
    upsertAccessRequest(login, note = '') {
      const clean = String(login || '').trim().toLowerCase();
      if (!clean) return null;
      const now = new Date().toISOString();
      stmts.upsertAccessReq.run(clean, String(note || '').trim().slice(0, 200), now);
      return stmts.getAccessUser.get(clean);
    },
    setAccessStatus(login, status, decidedBy = '', note = '') {
      const clean = String(login || '').trim().toLowerCase();
      if (!clean) return null;
      const now = new Date().toISOString();
      stmts.setAccessStatus.run(clean, status, String(note || '').trim().slice(0, 200), now, now, String(decidedBy || '').trim().toLowerCase());
      return stmts.getAccessUser.get(clean);
    },
    getAccessUser(login) {
      const clean = String(login || '').trim().toLowerCase();
      return clean ? (stmts.getAccessUser.get(clean) || null) : null;
    },
    listAccessUsers(statusFilter = '') {
      const st = String(statusFilter || '').trim().toLowerCase();
      return stmts.listAccessUsers.all(st, st);
    },
    pruneExpiredDevices(nowIso = new Date().toISOString()) {
      let changes = 0;
      for (const row of stmts.listDevs.all('', '')) {
        if (isDeviceExpired(row.expires_at, nowIso)) {
          changes += stmts.revokeByHash.run(row.token_hash).changes;
        }
      }
      return changes;
    },
    upsertHost(h) {
      const login = String(h.login).toLowerCase();
      const coreId = String(h.hostCoreId || '').trim();
      const key = buildHostKey(login, h.hostId, coreId);
      const legacyKey = `${login}::${h.hostId}`;
      const nowIso = new Date().toISOString();
      let firstSeen = h.firstSeenAt || nowIso;
      let approved = h.approved ? 1 : 0;
      let approvedAt = h.approvedAt || '';
      let fp = h.hostFingerprint || '';
      let pub = h.e2eePubKey || '';
      if (coreId && legacyKey !== key) {
        const legacy = stmts.getHost.get(legacyKey);
        if (legacy) {
          firstSeen = legacy.first_seen_at || firstSeen;
          if (!approved && legacy.approved) {
            approved = 1;
            approvedAt = approvedAt || legacy.approved_at || '';
          }
          if (!fp && legacy.host_fingerprint) fp = legacy.host_fingerprint;
          if (!pub && legacy.e2ee_pubkey) pub = legacy.e2ee_pubkey;
          stmts.deleteHostByKey.run(legacyKey);
        }
      }
      stmts.upsertHost.run(
        key, login, h.hostId, coreId, h.hostLabel || h.hostId, h.platform || 'unknown',
        h.hcVerified ? 1 : 0, h.hcVersion || '', fp, pub,
        approved, firstSeen, h.lastSeenAt || nowIso, approvedAt,
      );
    },
    getHost(login, hostId, hostCoreId = '') {
      const clean = String(login).toLowerCase();
      const core = String(hostCoreId || '').trim();
      if (core) {
        const byCore = stmts.getHost.get(buildHostKey(clean, hostId, core));
        if (byCore) return mapHost(byCore);
      }
      const exact = stmts.getHost.get(`${clean}::${hostId}`);
      if (exact) return mapHost(exact);
      return mapHost(stmts.findHostByCoreOrId.get(clean, core, core, String(hostId || '').trim()));
    },
    listHosts(login = '') {
      const clean = String(login || '').trim().toLowerCase();
      return stmts.listHosts.all(clean, clean).map(mapHost);
    },
    recordAudit(login, eventType, targetId = '', meta = {}) {
      stmts.insertAudit.run(
        new Date().toISOString(),
        String(login || '').toLowerCase(),
        String(eventType || '').slice(0, 64),
        scrubAuditTarget(targetId),
        JSON.stringify(scrubAuditMeta(meta)),
      );
    },
    deleteAccount(login, { retentionDays = 30, nowMs = Date.now() } = {}) {
      const clean = String(login || '').trim().toLowerCase();
      if (!clean) return { ok: false, error: 'login required' };
      const safeDays = Math.max(1, Math.min(365, Number(retentionDays) || 30));
      const cutoffIso = new Date(nowMs - safeDays * 86_400_000).toISOString();
      const anonId = `anon_${crypto.createHash('sha256').update(clean, 'utf8').digest('hex').slice(0, 16)}`;
      db.exec('BEGIN IMMEDIATE');
      try {
        const deletedDevices = stmts.deleteDevicesByLogin.run(clean).changes;
        const deletedHosts = stmts.deleteHostsByLogin.run(clean).changes;
        const deletedAccess = stmts.deleteAccessByLogin.run(clean).changes;
        const purgedAuditEvents = stmts.purgeOldAuditByLogin.run(clean, cutoffIso).changes;
        const anonymizedAuditEvents = stmts.anonymizeAuditByLogin.run(anonId, clean, anonId, clean).changes;
        stmts.insertAudit.run(
          new Date(nowMs).toISOString(),
          anonId,
          'account_deleted',
          anonId,
          JSON.stringify({ retentionDays: safeDays, anonymized: true }),
        );
        db.exec('COMMIT');
        return { ok: true, anonymizedId: anonId, deletedDevices, deletedHosts, deletedAccess, purgedAuditEvents, anonymizedAuditEvents };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },
    listAudit(login = '', limit = 50) {
      const clean = String(login || '').trim().toLowerCase();
      return stmts.listAudit.all(clean, clean, Math.max(1, Math.min(200, Number(limit) || 50)));
    },
    close() {
      try { db.close(); } catch {}
    },
  };
};
