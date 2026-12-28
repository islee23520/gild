import { buildMachineOptions, normalizeMachine } from './launcher.js';
import { buildResumeArgv, validId } from './session-history.js';

export const FLEET_SESSIONS_CACHE_MS = 25000;
export const FLEET_SESSIONS_MAX = 120;
const PROVIDERS = ['agy', 'codex', 'claude', 'omo', 'opencode'];
const exeName = (p) => String(p || '').split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat)$/, '');

export const collectOnlineFleetMachines = (machineList) =>
  buildMachineOptions(machineList).filter((m) => m.name === null || m.ready || m.status === 'ready');

export const normCwdCompare = (raw) => String(raw || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export const folderLabelFromCwd = (cwd) => {
  const s = String(cwd || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!s) return '';
  const parts = s.split('/').filter(Boolean);
  return parts[parts.length - 1] || s;
};

const unwrapExecArgv = (argv) => {
  if (!Array.isArray(argv) || !argv.length) return [];
  const head = exeName(argv[0]);
  if ((head === 'sh' || head === 'bash' || head === 'zsh') && argv[2] === 'exec "$@"' && argv.length > 4) return argv.slice(4);
  if (head === 'cmd' && String(argv[1] || '').toLowerCase() === '/c' && argv.length > 2) return argv.slice(2);
  return argv;
};

export const detectTerminalProvider = (tm) => {
  for (const rawArgv of [tm?.argv, tm?.foreground?.argv]) {
    const argv = unwrapExecArgv(rawArgv);
    if (argv.length && PROVIDERS.includes(exeName(argv[0]))) return exeName(argv[0]);
  }
  const hay = [tm?.report?.app, tm?.program?.key, tm?.agent, tm?.template, tm?.foreground?.name].filter(Boolean).join(' ').toLowerCase();
  if (/\bagy\b|antigravity/.test(hay)) return 'agy';
  if (/\bcodex\b/.test(hay)) return 'codex';
  if (/\bopencode\b/.test(hay)) return 'opencode';
  if (/\bomo\b/.test(hay)) return 'omo';
  return /\bclaude\b/.test(hay) ? 'claude' : '';
};

export const extractTerminalSessionId = (tm) => {
  for (const rawArgv of [tm?.argv, tm?.foreground?.argv]) {
    const argv = unwrapExecArgv(rawArgv);
    if (!argv.length) continue;
    const prov = exeName(argv[0]);
    let id = '';
    if (prov === 'codex' && argv[1] === 'resume') id = argv[2] === '--all' ? argv[3] : argv[2];
    else if (prov === 'claude' && !argv.includes('--fork-session')) {
      const i = argv.findIndex((a) => a === '--resume' || a === '-r' || a === '--session-id');
      if (i >= 0) id = argv[i + 1];
    } else if (prov === 'agy') {
      const i = argv.findIndex((a) => a === '--resume' || a === '-r' || a === '--conversation');
      if (i >= 0) id = argv[i + 1];
    } else if (prov === 'omo' || prov === 'opencode') {
      const i = argv.findIndex((a) => a === '--session' || a === '-s');
      if (i >= 0) id = argv[i + 1];
    }
    if (validId(id, prov)) return id.trim().toLowerCase();
  }
  const repId = tm?.report?.session_id || tm?.report?.conversation_id || tm?.session_id || '';
  return validId(repId, detectTerminalProvider(tm)) ? repId.trim().toLowerCase() : '';
};

export const matchLiveTerminalForSession = (session, liveTerminals = []) => {
  const sid = String(session?.id || '').trim().toLowerCase();
  const sMach = normalizeMachine(session?.machine);
  const sProv = String(session?.provider || '').toLowerCase();
  const sCwd = normCwdCompare(session?.cwd);
  const same = (Array.isArray(liveTerminals) ? liveTerminals : []).filter((tm) => {
    if (!tm?.address || (tm.state && tm.state !== 'live')) return false;
    return normalizeMachine(tm.machine ?? (tm.address.includes('/') ? tm.address.split('/')[0] : null)) === sMach;
  });
  const exact = sid ? same.find((tm) => extractTerminalSessionId(tm) === sid) : null;
  if (exact || !sCwd || !sProv) return exact || null;
  return same.find((tm) => {
    if (detectTerminalProvider(tm) !== sProv) return false;
    const tSid = extractTerminalSessionId(tm);
    return (!tSid || !sid || tSid === sid) && normCwdCompare(tm.foreground?.cwd || tm.cwd) === sCwd;
  }) || null;
};

const indexLiveTerminals = (liveTerminals = []) => {
  const bySid = new Map(), byCwd = new Map();
  for (const tm of (Array.isArray(liveTerminals) ? liveTerminals : [])) {
    if (!tm?.address || (tm.state && tm.state !== 'live')) continue;
    const mach = normalizeMachine(tm.machine ?? (tm.address.includes('/') ? tm.address.split('/')[0] : null)) || 'local';
    const prov = detectTerminalProvider(tm), sid = extractTerminalSessionId(tm);
    if (sid && !bySid.has(`${mach}:${sid}`)) bySid.set(`${mach}:${sid}`, tm);
    const cwd = normCwdCompare(tm.foreground?.cwd || tm.cwd);
    if (prov && cwd) {
      const ck = `${mach}:${prov}:${cwd}`;
      let arr = byCwd.get(ck);
      if (!arr) { arr = []; byCwd.set(ck, arr); }
      arr.push({ tm, sid });
    }
  }
  return { bySid, byCwd };
};

export const mergeFleetSessions = ({ perMachineResults = [], liveTerminals = [] } = {}) => {
  const byKey = new Map();
  for (const bucket of (Array.isArray(perMachineResults) ? perMachineResults : [])) {
    const machine = normalizeMachine(bucket?.machine), machineLabel = machine || 'local';
    for (const raw of (Array.isArray(bucket?.items) ? bucket.items : [])) {
      const id = String(raw?.id || '').trim(), provider = String(raw?.provider || '').trim().toLowerCase();
      if (!id || !PROVIDERS.includes(provider)) continue;
      const key = `${machineLabel}:${provider}:${id.toLowerCase()}`, time = Number(raw.time) || 0;
      const prev = byKey.get(key);
      if (prev && prev.time >= time) continue;
      const cwd = String(raw.cwd || '').trim(), folder = folderLabelFromCwd(cwd);
      byKey.set(key, {
        key, id, provider, machine, machineLabel, cwd, folder, time,
        sessionFile: String(raw.sessionFile || '').trim(),
        title: String(raw.title || '').trim() || folder || `${provider} · ${id.slice(0, 8)}`,
        isLive: false, liveAddress: '', liveStatus: '', liveTerminal: null,
      });
    }
  }
  const list = [...byKey.values()].sort((a, b) => b.time - a.time || a.key.localeCompare(b.key));
  const { bySid, byCwd } = indexLiveTerminals(liveTerminals);
  const claimed = new Set();
  for (const s of list) {
    const hit = bySid.get(`${s.machineLabel}:${s.id.toLowerCase()}`);
    if (hit && !claimed.has(hit.address)) { claimed.add(hit.address); Object.assign(s, { isLive: true, liveAddress: hit.address, liveStatus: hit.status || '', liveTerminal: hit }); }
  }
  for (const s of list) {
    if (s.isLive || !s.cwd) continue;
    const cands = byCwd.get(`${s.machineLabel}:${s.provider}:${normCwdCompare(s.cwd)}`);
    if (!cands) continue;
    const hit = cands.find((c) => !claimed.has(c.tm.address) && (!c.sid || c.sid === s.id.toLowerCase()));
    if (hit) { claimed.add(hit.tm.address); Object.assign(s, { isLive: true, liveAddress: hit.tm.address, liveStatus: hit.tm.status || '', liveTerminal: hit.tm }); }
  }
  return list
    .sort((a, b) => Number(b.isLive) - Number(a.isLive) || b.time - a.time || a.key.localeCompare(b.key))
    .slice(0, FLEET_SESSIONS_MAX);
};

export const archiveKeyForFleetSession = (session) => {
  const id = String(session?.id || '').trim().toLowerCase();
  const provider = String(session?.provider || '').trim().toLowerCase();
  if (!id || !provider) return '';
  const machineLabel = String(session?.machineLabel || normalizeMachine(session?.machine) || 'local').trim();
  return `session:${machineLabel}:${provider}:${id}`;
};

export const partitionFleetSessions = (sessions, archivedSet = new Set()) => {
  const set = archivedSet instanceof Set ? archivedSet : new Set(Array.isArray(archivedSet) ? archivedSet : []);
  const active = [], archived = [];
  for (const s of (Array.isArray(sessions) ? sessions : [])) {
    const key = archiveKeyForFleetSession(s);
    const isArch = Boolean(key && set.has(key));
    if (isArch && !(s?.isLive && s?.liveStatus === 'blocked')) archived.push(s);
    else active.push(s);
  }
  return { active, archived };
};

export const filterFleetSessions = (sessions, { provider = 'all', query = '' } = {}) => {
  const prov = String(provider || 'all').toLowerCase(), q = String(query || '').trim().toLowerCase();
  return (Array.isArray(sessions) ? sessions : []).filter((s) => {
    if (prov !== 'all' && s.provider !== prov) return false;
    return !q || `${s.title} ${s.folder} ${s.cwd} ${s.machineLabel} ${s.provider} ${s.id} ${s.liveAddress}`.toLowerCase().includes(q);
  });
};

export const wrapHcDirectArgv = (argv, { machine = '', cwd = '' } = {}) => {
  if (!Array.isArray(argv) || !argv.length) return argv;
  const isWin = /^[a-z]:[\\/]/i.test(String(cwd || '').trim())
    || (!machine && typeof process !== 'undefined' && process.platform === 'win32')
    || /\bwin(?:dows|32|64)?\b/i.test(String(machine || ''));
  return isWin ? ['cmd.exe', '/c', ...argv] : ['sh', '-lc', 'exec "$@"', '_', ...argv];
};

export const buildFleetResumeHcArgs = (session) => {
  const argv = buildResumeArgv(session?.provider, session?.id, session?.cwd || '', session?.sessionFile || '');
  if (!argv) return null;
  const args = ['run', '--json', '--bg', '--keep', '--no-parent'];
  const machine = normalizeMachine(session?.machine), cwd = String(session?.cwd || '').trim();
  if (machine) args.push('--on', machine);
  if (cwd) args.push('--cwd', cwd);
  return [...args, '--', ...wrapHcDirectArgv(argv, { machine: machine || '', cwd })];
};

export const parseSpawnedTerminalAddress = (stdout, machine = null) => {
  const raw = String(stdout || '').trim();
  if (!raw) return '';
  let addr = '';
  try {
    const obj = JSON.parse(raw);
    addr = String(obj?.address || obj?.terminal || obj?.id || '').trim();
  } catch {
    addr = (raw.match(/\b([a-z0-9._-]+\/t[a-z0-9]+|t[a-z0-9]+)\b/i) || [])[1] || '';
  }
  if (!addr) return '';
  const norm = normalizeMachine(machine);
  return norm && !addr.includes('/') ? `${norm}/${addr}` : addr;
};

export const formatFleetSessionTime = (ms, now = Date.now()) => {
  const ts = Number(ms) || 0;
  if (ts <= 0) return '';
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return '방금';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  const d = new Date(ts), p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}/${p(d.getDate())}`;
};
