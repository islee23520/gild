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
      kind TEXT NOT NULL DEFAULT 'client',
      device_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL,
      expires_at TEXT NOT NULL DEFAULT '',
      revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_devices_login ON devices(login);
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
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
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
      INSERT INTO devices (id, token_hash, login, kind, device_name, created_at, last_used_at, expires_at, revoked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        token_hash=excluded.token_hash, login=excluded.login, kind=excluded.kind,
        device_name=excluded.device_name, last_used_at=excluded.last_used_at,
        expires_at=excluded.expires_at, revoked=excluded.revoked
    `),
    byHash: db.prepare('SELECT * FROM devices WHERE token_hash = ? AND revoked = 0 LIMIT 1'),
    touchDev: db.prepare('UPDATE devices SET last_used_at = ? WHERE id = ?'),
    listDevs: db.prepare("SELECT * FROM devices WHERE revoked = 0 AND (? = '' OR login = ?) ORDER BY created_at DESC"),
    revokeById: db.prepare("UPDATE devices SET revoked = 1 WHERE id = ? AND revoked = 0 AND (? = '' OR login = ?)"),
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
    upsertDevice(dev) {
      stmts.upsertDev.run(
        dev.id, dev.tokenHash, dev.login, dev.kind || 'client', dev.deviceName || '',
        dev.createdAt || new Date().toISOString(), dev.lastUsedAt || new Date().toISOString(),
        dev.expiresAt || '', dev.revoked ? 1 : 0,
      );
    },
    findActiveDeviceByHash(hash, nowIso = new Date().toISOString()) {
      const row = stmts.byHash.get(hash);
      if (!row) return null;
      if (row.expires_at && row.expires_at <= nowIso) {
        stmts.revokeByHash.run(hash);
        return null;
      }
      return mapDevice(row);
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
      return stmts.revokeById.run(id, clean, clean).changes > 0;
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
      return stmts.pruneExpired.run(nowIso).changes;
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
