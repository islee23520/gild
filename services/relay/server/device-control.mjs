import crypto from 'node:crypto';

const PRESENCE_TTL_MS = 10 * 60 * 1000;
const CMD_TTL_MS = 2 * 60 * 1000;
const VALID_ACTIONS = new Set(['focus_session', 'switch_tab', 'set_view_mode']);
const VALID_TABS = new Set(['home', 'chat', 'dori', 'settings']);
const VALID_VIEW_MODES = new Set(['chat', 'terminal']);

const normLogin = (v) => String(v || '__local__').trim().toLowerCase() || '__local__';
const cleanStr = (v, max = 160) => String(v || '').trim().slice(0, max);

export const createDeviceControlHub = () => {
  const devicesByLogin = new Map(); // login -> Map<deviceId, presence>
  const queuesByKey = new Map(); // `${login}::${deviceId}` -> Command[]
  const sseByLogin = new Map(); // login -> Set<{ deviceId, send }>
  const ackWaiters = new Map(); // cmdId -> { resolve, timer }
  const recentAcks = new Map(); // cmdId -> ackRecord

  const prune = (now = Date.now()) => {
    for (const [login, bucket] of devicesByLogin.entries()) {
      for (const [devId, info] of bucket.entries()) {
        if (now - info.updatedAt > PRESENCE_TTL_MS) bucket.delete(devId);
      }
      if (bucket.size === 0) devicesByLogin.delete(login);
    }
    for (const [k, q] of queuesByKey.entries()) {
      const kept = q.filter((c) => now - c.createdAt <= CMD_TTL_MS);
      if (kept.length > 0) queuesByKey.set(k, kept);
      else queuesByKey.delete(k);
    }
    for (const [id, ack] of recentAcks.entries()) {
      if (now - ack.at > CMD_TTL_MS) recentAcks.delete(id);
    }
  };

  const reportPresence = ({
    login, deviceId, deviceName = '', platform = '', activeTab = '', activeAddress = '',
    activeTitle = '', viewMode = 'chat', appVersion = '', now = Date.now(),
  }) => {
    prune(now);
    const keyLogin = normLogin(login);
    const devId = cleanStr(deviceId, 80);
    if (!devId) return null;
    if (!devicesByLogin.has(keyLogin)) devicesByLogin.set(keyLogin, new Map());
    const rec = {
      deviceId: devId,
      deviceName: cleanStr(deviceName || 'Mobile Device', 64),
      platform: cleanStr(platform || 'mobile', 24).toLowerCase(),
      activeTab: VALID_TABS.has(cleanStr(activeTab, 24).toLowerCase()) ? cleanStr(activeTab, 24).toLowerCase() : 'chat',
      activeAddress: cleanStr(activeAddress, 200),
      activeTitle: cleanStr(activeTitle, 120),
      viewMode: VALID_VIEW_MODES.has(cleanStr(viewMode, 24).toLowerCase()) ? cleanStr(viewMode, 24).toLowerCase() : 'chat',
      appVersion: cleanStr(appVersion, 32),
      updatedAt: now,
    };
    devicesByLogin.get(keyLogin).set(devId, rec);
    return rec;
  };

  const listPresence = (login, now = Date.now()) => {
    prune(now);
    const bucket = devicesByLogin.get(normLogin(login));
    if (!bucket) return [];
    return [...bucket.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  };

  const drainPendingCommands = (login, deviceId, now = Date.now()) => {
    prune(now);
    const k = `${normLogin(login)}::${cleanStr(deviceId, 80)}`;
    const list = queuesByKey.get(k) || [];
    if (list.length > 0) queuesByKey.delete(k);
    return list;
  };

  const subscribe = (login, deviceId, sendFn) => {
    const keyLogin = normLogin(login);
    if (!sseByLogin.has(keyLogin)) sseByLogin.set(keyLogin, new Set());
    const entry = { deviceId: cleanStr(deviceId, 80), send: sendFn };
    sseByLogin.get(keyLogin).add(entry);
    return () => {
      const set = sseByLogin.get(keyLogin);
      if (set) {
        set.delete(entry);
        if (set.size === 0) sseByLogin.delete(keyLogin);
      }
    };
  };

  const queueCommand = ({
    login, deviceId = '', action = 'focus_session', address = '', tab = '',
    viewMode = '', reason = '', byAgent = '', now = Date.now(),
  }) => {
    prune(now);
    const keyLogin = normLogin(login);
    const act = cleanStr(action, 32).toLowerCase();
    if (!VALID_ACTIONS.has(act)) return { ok: false, error: `지원하지 않는 제어 액션입니다: ${act}` };
    const cleanAddr = cleanStr(address, 200);
    const cleanTab = cleanStr(tab, 24).toLowerCase();
    const cleanView = cleanStr(viewMode, 24).toLowerCase();
    if (act === 'focus_session' && !cleanAddr) return { ok: false, error: 'focus_session에는 address가 필요합니다.' };
    if (act === 'switch_tab' && !VALID_TABS.has(cleanTab)) return { ok: false, error: 'switch_tab에는 유효한 tab(home|chat|dori|settings)이 필요합니다.' };
    if (act === 'set_view_mode' && !VALID_VIEW_MODES.has(cleanView)) return { ok: false, error: 'set_view_mode에는 유효한 viewMode(chat|terminal)가 필요합니다.' };

    const activeList = listPresence(keyLogin, now);
    const targetDev = deviceId
      ? activeList.find((d) => d.deviceId === cleanStr(deviceId, 80))
      : activeList[0] || null;
    if (!targetDev) {
      return { ok: false, code: 'no_online_device', error: '현재 온라인 상태인 소유자 모바일 앱이 감지되지 않았습니다.' };
    }

    const cmd = {
      cmdId: `dc_${crypto.randomBytes(6).toString('hex')}`,
      deviceId: targetDev.deviceId,
      action: act,
      ...(cleanAddr ? { address: cleanAddr } : {}),
      ...(cleanTab && VALID_TABS.has(cleanTab) ? { tab: cleanTab } : {}),
      ...(cleanView && VALID_VIEW_MODES.has(cleanView) ? { viewMode: cleanView } : {}),
      byAgent: cleanStr(byAgent || 'agent', 64),
      reason: cleanStr(reason, 180),
      createdAt: now,
    };

    const qKey = `${keyLogin}::${targetDev.deviceId}`;
    const q = queuesByKey.get(qKey) || [];
    q.push(cmd);
    queuesByKey.set(qKey, q.slice(-16));

    let pushedLive = 0;
    const subs = sseByLogin.get(keyLogin);
    if (subs) {
      for (const s of subs) {
        if (!s.deviceId || s.deviceId === targetDev.deviceId) {
          try { s.send({ type: 'device_control', command: cmd }); pushedLive += 1; } catch {}
        }
      }
    }
    return { ok: true, command: cmd, device: targetDev, pushedLive };
  };

  const ackCommand = ({ login, deviceId, cmdId, ok = true, activeTab = '', activeAddress = '', activeTitle = '', viewMode = '', error = '', now = Date.now() }) => {
    const id = cleanStr(cmdId, 80);
    if (!id) return null;
    if (deviceId && (activeTab || activeAddress || viewMode)) {
      const existing = listPresence(login, now).find((d) => d.deviceId === cleanStr(deviceId, 80));
      reportPresence({
        login,
        deviceId,
        deviceName: existing?.deviceName || 'Mobile Device',
        platform: existing?.platform || 'mobile',
        activeTab: activeTab || existing?.activeTab || 'chat',
        activeAddress: activeAddress || existing?.activeAddress || '',
        activeTitle: activeTitle || existing?.activeTitle || '',
        viewMode: viewMode || existing?.viewMode || 'chat',
        appVersion: existing?.appVersion || '',
        now,
      });
    }
    const rec = {
      cmdId: id, deviceId: cleanStr(deviceId, 80), ok: Boolean(ok),
      activeTab: cleanStr(activeTab, 24), activeAddress: cleanStr(activeAddress, 200),
      activeTitle: cleanStr(activeTitle, 120), viewMode: cleanStr(viewMode, 24),
      error: cleanStr(error, 200), at: now,
    };
    recentAcks.set(id, rec);
    const waiter = ackWaiters.get(id);
    if (waiter) {
      clearTimeout(waiter.timer);
      ackWaiters.delete(id);
      waiter.resolve(rec);
    }
    return rec;
  };

  const waitForAck = (cmdId, timeoutMs = 2500) => {
    const existing = recentAcks.get(cmdId);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        ackWaiters.delete(cmdId);
        resolve(null);
      }, Math.max(100, Math.min(8000, timeoutMs)));
      timer.unref?.();
      ackWaiters.set(cmdId, { resolve, timer });
    });
  };

  return { reportPresence, listPresence, drainPendingCommands, subscribe, queueCommand, ackCommand, waitForAck };
};
