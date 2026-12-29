import os from 'node:os';

const LINE_ORDER = { self: 0, connected: 1, connecting: 2, absent: 3, unreachable: 4, hc_missing: 4, incompatible: 4 };

export const buildGatewayMachineStatus = ({ probe = null, machines = [], terminals = [] } = {}) => {
  const p = probe && typeof probe === 'object' ? probe : {};
  const hcList = Array.isArray(p.hcMachines) ? p.hcMachines : [];
  const meshList = Array.isArray(p.meshMembers) ? p.meshMembers : [];
  const traffic = (p.peersTraffic && typeof p.peersTraffic === 'object') ? p.peersTraffic : {};
  const metricsMap = (p.machineMetrics && typeof p.machineMetrics === 'object') ? p.machineMetrics : {};
  const localHost = (process.env.HERDR_HOST_LABEL || os.hostname() || '').trim().replace(/\.local$/i, '') || 'local';

  const byMach = new Map();
  const spacesByMach = new Map();
  for (const tm of Array.isArray(terminals) ? terminals : []) {
    if (!tm?.isAgent || tm.isSubAgent || tm.isDoriInternal) continue;
    const k = tm.machine || '__local__';
    const cur = byMach.get(k) || { total: 0, working: 0, blocked: 0 };
    cur.total += 1;
    if (tm.status === 'working') cur.working += 1;
    if (tm.status === 'blocked') cur.blocked += 1;
    byMach.set(k, cur);
    const ws = String(tm.workspace || '').trim().replace(/^#+\s*/, '');
    if (ws) {
      if (!spacesByMach.has(k)) spacesByMach.set(k, new Set());
      spacesByMach.get(k).add(ws);
    }
  }

  const rowsMap = new Map();
  const ensure = (key, name) => {
    if (!rowsMap.has(key)) {
      rowsMap.set(key, {
        key, name: key === '__local__' ? null : name, label: key === '__local__' ? localHost : name,
        isSelf: key === '__local__', host: key === '__local__' ? localHost : '',
        line: key === '__local__' ? 'self' : 'unknown', lineReason: '',
        hcState: key === '__local__' ? 'connected' : '',
        hcVersion: key === '__local__' ? String(p.hcVersion || '').replace(/^hc\s+/i, '') : '',
        viaMesh: false, presence: key === '__local__', lastSync: null, fingerprintShort: '',
        received: 0, sent: 0,
        spaces: [...(spacesByMach.get(key) || [])],
        agents: byMach.get(key) || { total: 0, working: 0, blocked: 0 },
      });
    }
    return rowsMap.get(key);
  };
  ensure('__local__', null);

  for (const m of Array.isArray(machines) ? machines : []) {
    const nm = m?.name ? String(m.name) : null;
    const row = ensure(nm || '__local__', nm);
    if (row.line === 'unknown') row.line = m?.status === 'ready' || m?.status === 'connected' ? 'connected' : 'unreachable';
  }
  for (const hm of hcList) {
    if (!hm?.name) continue;
    const row = ensure(hm.name, hm.name);
    row.host = hm.host || row.host;
    row.hcState = hm.state || row.hcState;
    row.hcVersion = hm.version || row.hcVersion;
    row.viaMesh = Boolean(hm.viaMesh);
    if (row.line === 'unknown') row.line = hm.state === 'connected' ? 'connected' : (hm.state === 'connecting' ? 'connecting' : 'unreachable');
  }
  for (const mb of meshList) {
    if (mb.kind && mb.kind !== 'machine') continue;
    const isSelf = mb.line === 'self';
    const key = isSelf ? '__local__' : (mb.name || mb.meshName);
    if (!key) continue;
    const row = ensure(key, mb.name || mb.meshName);
    row.isSelf = isSelf;
    if (isSelf && mb.name) row.host = row.host || mb.name;
    row.line = mb.line || row.line;
    row.lineReason = mb.lineReason ? String(mb.lineReason) : '';
    row.presence = Boolean(mb.presence || isSelf);
    row.lastSync = mb.lastSync || null;
    row.fingerprintShort = mb.fingerprintShort || '';
    row.viaMesh = true;
    const tr = traffic[mb.name] || traffic[mb.meshName];
    if (tr) { row.received = tr.received || 0; row.sent = tr.sent || 0; }
  }

  for (const row of rowsMap.values()) {
    if (!row.isSelf && row.line === 'connecting' && row.hcState === 'connected') row.line = 'connected';
    const tr = !row.received && !row.sent && row.name ? traffic[row.name] : null;
    if (tr) { row.received = tr.received || 0; row.sent = tr.sent || 0; }
    row.metrics = metricsMap[row.key] || (row.name ? metricsMap[row.name] : null) || null;
    row.transport = row.isSelf ? 'Local' : (row.viaMesh ? 'Mesh E2EE' : 'SSH');
  }

  const rows = [...rowsMap.values()].sort((a, b) =>
    (LINE_ORDER[a.line] ?? 5) - (LINE_ORDER[b.line] ?? 5) || b.agents.total - a.agents.total || a.label.localeCompare(b.label)
  );
  const connected = rows.filter((r) => r.line === 'self' || r.line === 'connected').length;
  const issues = rows.filter((r) => ['unreachable', 'hc_missing', 'incompatible'].includes(r.line)).length;
  return {
    ok: true,
    collectedAt: p.collectedAt || new Date().toISOString(),
    hcVersion: String(p.hcVersion || ''),
    hostVersion: String(p.hostVersion || ''),
    hostAvailable: Boolean(p.hostAvailable),
    meshAvailable: Boolean(p.meshAvailable),
    meshError: String(p.meshError || ''),
    uplink: p.uplink || { state: p.hostAvailable ? 'unknown' : 'local-only', since: null, reason: null },
    relayUrl: String(p.relayUrl || ''),
    sessions: p.sessions || { peers: Math.max(0, connected - 1), devices: 0, other: 0 },
    todayTraffic: p.todayTraffic || { received: 0, sent: 0 },
    summary: { total: rows.length, connected, issues, activeAgents: rows.reduce((n, r) => n + r.agents.total, 0) },
    machines: rows,
    devices: Array.isArray(p.devices) ? p.devices : [],
    revoked: Array.isArray(p.revoked) ? p.revoked : [],
  };
};

export const createMachinesStatusHelper = ({ runPy, loadProbe, cache, listMachines, listTerminals }) => ({
  probeMachinesStatus: (force = false) =>
    cache.getOrLoad('machines-status', 15000, async () => {
      const [raw, machines, terminals] = await Promise.all([
        runPy(null, await loadProbe('machines_probe'), [], 22000).catch(() => ''),
        listMachines(force),
        listTerminals(force),
      ]);
      let probe = null;
      try { probe = raw ? JSON.parse(raw) : null; } catch { probe = null; }
      return buildGatewayMachineStatus({ probe, machines, terminals });
    }, { force }),
});
