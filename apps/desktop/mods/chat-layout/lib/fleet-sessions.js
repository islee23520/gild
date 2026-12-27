import { TARGET_KEY, markExplicitTarget } from './channels.js';
import { execPythonProbe, isWindowsTarget } from './py-transport.js';
import { waitForTerminal } from './session-history.js';
import {
  FLEET_SESSIONS_CACHE_MS, FLEET_SESSIONS_MAX, archiveKeyForFleetSession, buildFleetResumeHcArgs,
  collectOnlineFleetMachines, detectTerminalProvider, extractTerminalSessionId, filterFleetSessions,
  folderLabelFromCwd, formatFleetSessionTime, matchLiveTerminalForSession, mergeFleetSessions,
  normCwdCompare, parseSpawnedTerminalAddress, partitionFleetSessions,
} from './fleet-sessions-data.js';

export {
  FLEET_SESSIONS_CACHE_MS, FLEET_SESSIONS_MAX, archiveKeyForFleetSession, buildFleetResumeHcArgs,
  collectOnlineFleetMachines, detectTerminalProvider, extractTerminalSessionId, filterFleetSessions,
  folderLabelFromCwd, formatFleetSessionTime, matchLiveTerminalForSession, mergeFleetSessions,
  normCwdCompare, parseSpawnedTerminalAddress, partitionFleetSessions,
};

export const ensureFleetViewState = (view) =>
  (view.fleetSessions || (view.fleetSessions = { rawPerMachine: [], rev: 0, loading: false, fetchedAt: 0, machineCount: 0, failedMachines: [], provider: 'all', resumingKey: '' }));

const runMachineHistoryProbe = async (m, { exec, appHomePath, scriptPath, getSource }) => {
  if (m.name && typeof exec === 'function') {
    const win = isWindowsTarget(m.name);
    const fast = await exec(
      win ? 'cmd' : 'sh',
      win
        ? ['/c', 'python -B "%USERPROFILE%\\.config\\herdr-app\\mods\\chat-layout\\providers\\history_probe.py" recent ""']
        : ['-c', 'python3 -B "$HOME/.config/herdr-app/mods/chat-layout/providers/history_probe.py" recent ""'],
      { on: m.name, timeout: 7000 },
    ).catch(() => null);
    if (fast?.code === 0 && fast.stdout) return fast;
  }
  return execPythonProbe({ exec, args: ['recent', ''], appHomePath, scriptPath, source: m.name ? await getSource() : '', machine: m.name, timeout: 7000 });
};

export const loadFleetSessions = (view, cx, deps = {}, { force = false, notifyStart = Boolean(force) } = {}) => {
  if (deps.checking?.() || !cx?.spawn) return false;
  const st = ensureFleetViewState(view);
  if (st.loading || (!force && st.fetchedAt > 0 && (Date.now() - st.fetchedAt) < FLEET_SESSIONS_CACHE_MS)) return false;
  const online = collectOnlineFleetMachines(deps.machines?.() || []);
  st.loading = true;
  st.machineCount = online.length;
  st.failedMachines = [];
  if (notifyStart) cx.notify?.();
  cx.spawn(async (ncx) => {
    try {
      const appHomePath = deps.appHome?.() || '';
      const scriptPath = `${appHomePath}/mods/chat-layout/providers/history_probe.py`;
      let srcPromise = null;
      const getSource = () => (srcPromise || (srcPromise = deps.readTextFile?.(scriptPath).catch(() => '') || Promise.resolve('')));
      const byMachine = new Map(), failed = [];
      const flush = () => { st.rawPerMachine = Array.from(byMachine.values()); st.failedMachines = [...failed]; st.rev = (st.rev || 0) + 1; st.fetchedAt = Date.now(); ncx.notify(); };
      await Promise.all(online.map(async (m) => {
        const key = m.name || '__local__';
        try {
          const res = await runMachineHistoryProbe(m, { exec: deps.exec, appHomePath, scriptPath, getSource });
          const parsed = res?.stdout ? JSON.parse(res.stdout) : [];
          byMachine.set(key, { machine: m.name, items: Array.isArray(parsed) ? parsed : [] });
        } catch (err) {
          failed.push(m.label || 'local');
          deps.onError?.(err, { scope: 'fleet-sessions', role: 'sidebar', level: 'warn', machine: m.name || 'local' });
          byMachine.set(key, { machine: m.name, items: [] });
        }
        flush();
      }));
    } finally {
      st.loading = false;
      st.fetchedAt = Date.now();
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
      deps.onError?.(err, { scope: 'fleet-resume', role: 'sidebar', machine: session.machineLabel });
      deps.notify?.({ title: '세션 이어가기 실패', body: String(err?.message || err), level: 'error' });
    } finally {
      st.resumingKey = '';
      ncx.notify();
    }
  });
  return true;
};
