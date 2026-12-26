import fs from 'node:fs';
import path from 'node:path';

let sqliteMod = null;
try {
  sqliteMod = await import('node:sqlite');
} catch {
  sqliteMod = null;
}

export const isSqliteAvailable = () => Boolean(sqliteMod?.DatabaseSync);

export const createSaasStore = (dataDir, { enableSqlite = process.env.HERDR_USE_SQLITE !== '0' } = {}) => {
  if (!enableSqlite || !isSqliteAvailable()) return null;
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'gonow-saas.sqlite');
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
      INSERT INTO paired_hosts (host_key, login, host_id, host_label, platform, hc_verified, hc_version, host_fingerprint, e2ee_pubkey, approved, first_seen_at, last_seen_at, approved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(host_key) DO UPDATE SET
        host_label=excluded.host_label, platform=excluded.platform, hc_verified=excluded.hc_verified,
        hc_version=excluded.hc_version, host_fingerprint=excluded.host_fingerprint,
        e2ee_pubkey=CASE WHEN excluded.e2ee_pubkey != '' THEN excluded.e2ee_pubkey ELSE paired_hosts.e2ee_pubkey END,
        approved=excluded.approved, last_seen_at=excluded.last_seen_at,
        approved_at=CASE WHEN excluded.approved_at != '' THEN excluded.approved_at ELSE paired_hosts.approved_at END
    `),
    getHost: db.prepare('SELECT * FROM paired_hosts WHERE host_key = ? LIMIT 1'),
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
      const key = `${String(h.login).toLowerCase()}::${h.hostId}`;
      stmts.upsertHost.run(
        key, String(h.login).toLowerCase(), h.hostId, h.hostLabel || h.hostId, h.platform || 'unknown',
        h.hcVerified ? 1 : 0, h.hcVersion || '', h.hostFingerprint || '', h.e2eePubKey || '',
        h.approved ? 1 : 0, h.firstSeenAt || new Date().toISOString(), h.lastSeenAt || new Date().toISOString(),
        h.approvedAt || '',
      );
    },
    getHost(login, hostId) {
      return mapHost(stmts.getHost.get(`${String(login).toLowerCase()}::${hostId}`));
    },
    listHosts(login = '') {
      const clean = String(login || '').trim().toLowerCase();
      return stmts.listHosts.all(clean, clean).map(mapHost);
    },
    recordAudit(login, eventType, targetId = '', meta = {}) {
      stmts.insertAudit.run(
        new Date().toISOString(),
        String(login || '').toLowerCase(),
        String(eventType || ''),
        String(targetId || ''),
        JSON.stringify(meta || {}),
      );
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
