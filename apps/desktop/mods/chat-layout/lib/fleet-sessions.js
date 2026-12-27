import { TARGET_KEY, markExplicitTarget } from './channels.js';
import { buildMachineOptions, normalizeMachine } from './launcher.js';
import { execPythonProbe } from './py-transport.js';
import { buildResumeArgv, validId, waitForTerminal } from './session-history.js';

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

export const detectTerminalProvider = (tm) => {
  for (const argv of [tm?.argv, tm?.foreground?.argv]) {
    if (Array.isArray(argv) && argv.length && PROVIDERS.includes(exeName(argv[0]))) return exeName(argv[0]);
  }
  const hay = [tm?.report?.app, tm?.program?.key, tm?.agent, tm?.template, tm?.foreground?.name].filter(Boolean).join(' ').toLowerCase();
  if (/\bagy\b|antigravity/.test(hay)) return 'agy';
  if (/\bcodex\b/.test(hay)) return 'codex';
  if (/\bopencode\b/.test(hay)) return 'opencode';
  if (/\bomo\b/.test(hay)) return 'omo';
  return /\bclaude\b/.test(hay) ? 'claude' : '';
};

export const extractTerminalSessionId = (tm) => {
  for (const argv of [tm?.argv, tm?.foreground?.argv]) {
    if (!Array.isArray(argv)) continue;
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
      const sessionFile = String(raw.sessionFile || '').trim();
      const liveTerminal = matchLiveTerminalForSession({ id, provider, cwd, machine }, liveTerminals);
      byKey.set(key, {
        key, id, provider, machine, machineLabel, cwd, folder, time, sessionFile,
        title: String(raw.title || '').trim() || folder || `${provider} · ${id.slice(0, 8)}`,
        isLive: Boolean(liveTerminal), liveAddress: liveTerminal?.address || '',
        liveStatus: liveTerminal?.status || '', liveTerminal: liveTerminal || null,
      });
    }
  }
  return [...byKey.values()]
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

export const buildFleetResumeHcArgs = (session) => {
  const argv = buildResumeArgv(session?.provider, session?.id, session?.cwd || '', session?.sessionFile || '');
  if (!argv) return null;
  const args = ['run', '--json', '--bg', '--keep', '--no-parent'];
  const machine = normalizeMachine(session?.machine), cwd = String(session?.cwd || '').trim();
  if (machine) args.push('--on', machine);
  if (cwd) args.push('--cwd', cwd);
  args.push('--', ...argv);
  return args;
};

export const parseSpawnedTerminalAddress = (stdout, machine = null) => {
  const raw = String(stdout || '').trim();
  if (!raw) return '';
  let addr = '';
  try {
    const obj = JSON.parse(raw);
    addr = String(obj?.address || obj?.terminal || obj?.id || '').trim();
  } catch {
    const m = raw.match(/\b([a-z0-9._-]+\/t[a-z0-9]+|t[a-z0-9]+)\b/i);
    addr = m ? m[1] : '';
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

export const ensureFleetViewState = (view) => {
  if (!view.fleetSessions) {
    view.fleetSessions = { rawPerMachine: [], loading: false, fetchedAt: 0, machineCount: 0, failedMachines: [], provider: 'all', resumingKey: '' };
  }
  return view.fleetSessions;
};

export const loadFleetSessions = (view, cx, deps = {}, { force = false, notifyStart = Boolean(force) } = {}) => {
  if (deps.checking?.() || !cx?.spawn) return false;
  const st = ensureFleetViewState(view);
  if (st.loading || (!force && st.fetchedAt > 0 && (Date.now() - st.fetchedAt) < FLEET_SESSIONS_CACHE_MS)) return false;
  const online = collectOnlineFleetMachines(deps.machines?.() || []);
  st.loading = true;
  st.machineCount = online.length;
  if (notifyStart) cx.notify?.();
  cx.spawn(async (ncx) => {
    try {
      const appHomePath = deps.appHome?.() || '';
      const scriptPath = `${appHomePath}/mods/chat-layout/providers/history_probe.py`;
      const scriptSource = online.some((m) => Boolean(m.name)) ? await deps.readTextFile?.(scriptPath).catch(() => '') : '';
      const failed = [];
      const results = await Promise.all(online.map(async (m) => {
        try {
          const res = await execPythonProbe({ exec: deps.exec, args: ['recent', ''], appHomePath, scriptPath, source: m.name ? scriptSource : '', machine: m.name, timeout: 12000 });
          const parsed = res?.stdout ? JSON.parse(res.stdout) : [];
          return { machine: m.name, items: Array.isArray(parsed) ? parsed : [] };
        } catch {
          failed.push(m.label || 'local');
          return { machine: m.name, items: [] };
        }
      }));
      st.rawPerMachine = results;
      st.failedMachines = failed;
      st.fetchedAt = Date.now();
    } finally {
      st.loading = false;
      ncx.notify();
    }
  });
  return true;
};

const focusFleetTerminal = (addr, deps, attached) => {
  deps.setShared?.(TARGET_KEY, addr);
  if (deps.setShared) markExplicitTarget(addr, deps.setShared);
  deps.run?.(attached ? 'agent.focus' : 'terminal.keep', { terminal: addr });
  deps.emitFeedPulse?.(addr, { focus: true });
};

export const openOrResumeFleetSession = (view, session, cx, deps = {}) => {
  if (!session || deps.checking?.()) return false;
  const st = ensureFleetViewState(view);
  if (session.isLive && session.liveAddress) {
    focusFleetTerminal(session.liveAddress, deps, (deps.panes?.() || []).some((pn) => pn.terminal === session.liveAddress));
    cx?.notify?.();
    return true;
  }
  const hcArgs = buildFleetResumeHcArgs(session);
  if (!hcArgs || !deps.hc || !cx?.spawn) {
    deps.notify?.({ title: '세션 이어가기 불가', body: '지원하지 않는 세션 ID입니다.', level: 'error' });
    return false;
  }
  if (st.resumingKey) return false;
  st.resumingKey = session.key;
  cx.notify?.();
  cx.spawn(async (ncx) => {
    try {
      const res = await deps.hc(hcArgs);
      if (res?.code !== 0) throw Error(String(res?.stderr || res?.stdout || '세션 실행 실패').trim());
      const addr = parseSpawnedTerminalAddress(res.stdout, session.machine);
      if (!addr) throw Error('생성된 HC 터미널 주소를 확인할 수 없습니다.');
      if (typeof deps.terminals === 'function' && ncx.timer?.after) {
        await waitForTerminal(addr, deps.terminals, (ms) => new Promise((r) => ncx.timer.after(ms, () => r()))).catch(() => null);
      }
      focusFleetTerminal(addr, deps, false);
      deps.notify?.({ title: '세션 워크스페이스 연결', body: `${session.machineLabel} · ${session.folder ? `#${session.folder}` : session.title}`, level: 'info' });
    } catch (err) {
      deps.notify?.({ title: '세션 이어가기 실패', body: String(err?.message || err), level: 'error' });
    } finally {
      st.resumingKey = '';
      ncx.notify();
    }
  });
  return true;
};
