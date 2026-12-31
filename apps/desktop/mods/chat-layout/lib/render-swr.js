const PENDING_TIMEOUT_MS = 4000;

export const invalidateTopBarSnap = (view) => {
  if (!view) return;
  if (view._topSnap) view._topSnap.at = 0;
  if (view._topQuickMemo) view._topQuickMemo.at = 0;
};

const topSnapSig = (v) => [
  v.sidebarHidden ? 1 : 0, v.artifactHidden ? 1 : 0, v.panelOpen ? 1 : 0,
  v.currentTheme, v.currentLayout, v.apMode || '', v.inspMachine || '', v.swarmWorking,
  v.doriHcCounts?.blockedCount || 0, v.doriHcCounts?.workingCount || 0,
  v.upd?.available ? 1 : 0, v.upd?.updating ? 1 : 0, v.upd?.latestVersion || '',
  v.rawWinW, v.rvOpen ? 1 : 0, v.notifOn ? 1 : 0, v.soundOn ? 1 : 0, v.errCount,
  v.chrome?.padLeft || 0, v.chrome?.padRight || 0, v.chrome?.showWindowButtons ? 1 : 0,
  v.chrome?.maximized ? 1 : 0, v.chrome?.paletteHint || '',
].join('|');

export const getTopBarSnapSWR = (view, cx, deps) => {
  const {
    layout, settings, shared, terminals, appWindow, findNode, isRightPanelOpen,
    computeTopBarChrome, buildDoriHcSessionsState, keys, checking, ttlMs = 350,
  } = deps;
  const fallback = () => ({
    sidebarHidden: false, artifactHidden: true, panelOpen: false,
    currentTheme: 'theme', currentLayout: 'chat', apMode: null,
    inspMachine: null, swarmWorking: 0, doriHcCounts: null,
    upd: null, rawWinW: Number(view?.rawWindowWidth || 0), rvOpen: false,
    notifOn: true, soundOn: true, errCount: 0,
    chrome: computeTopBarChrome({ basePad: 12 }), sig: '',
  });
  const compute = () => {
    const lt = typeof layout === 'function' ? layout() : null;
    const st = typeof settings === 'function' ? (settings() || {}) : {};
    const win = typeof appWindow === 'function' ? appWindow() : null;
    const sidebarHidden = Boolean(lt && findNode?.(lt, 'sidebar')?.hidden);
    const artifactHidden = Boolean(lt && findNode?.(lt, 'artifact-pane')?.hidden);
    const panelOpen = typeof isRightPanelOpen === 'function'
      ? Boolean(isRightPanelOpen({ shared, layout: () => lt }))
      : !artifactHidden;
    const currentTheme = String(st.theme || 'theme');
    const currentLayout = String(shared?.('layout') || 'chat');
    const apMode = shared?.(keys.APPEARANCE_KEY) ?? null;
    const insp = shared?.(keys.INSPECTOR_DATA_KEY) || null;
    const doriHcCounts = insp?.isDori
      ? buildDoriHcSessionsState({
          hcData: shared?.(keys.DORI_HC_KEY) || null,
          liveTerminals: (typeof terminals === 'function' ? terminals() : []).filter((tm) => tm?.state === 'live'),
          doriMachine: insp?.machine || null,
        }).counts
      : null;
    const upd = shared?.(keys.UPDATE_STATE_KEY) || null;
    const rawWinW = Number(view?.rawWindowWidth || shared?.(keys.WINDOW_WIDTH_KEY) || 0);
    const rvOpen = shared?.(keys.FEED_MAIN_VIEW_KEY)?.kind === 'remote-view';
    const notifOn = shared?.(keys.NOTIFICATIONS_KEY) !== false;
    const soundOn = shared?.(keys.SOUNDS_KEY) !== false;
    const errCount = Number(shared?.(keys.ERRORS_SHARED_KEY)?.errorCount) || 0;
    const chrome = computeTopBarChrome({ win, trafficLights: lt?.traffic_lights, zoom: st.zoom, basePad: 12 });
    const val = {
      sidebarHidden, artifactHidden, panelOpen, currentTheme, currentLayout, apMode,
      inspMachine: insp?.machine || null, swarmWorking: Number(insp?.swarm?.counts?.working) || 0,
      doriHcCounts, upd, rawWinW, rvOpen, notifOn, soundOn, errCount, chrome,
    };
    val.sig = topSnapSig(val);
    if (view) view._topSnap = { at: Date.now(), val };
    return val;
  };
  const isCheck = typeof checking === 'function' && checking();
  if (isCheck || !cx?.timer?.after || !view) return compute();
  const now = Date.now(), prev = view._topSnap;
  if (view._topSnapPending && (now - (view._topSnapPendingAt || 0)) >= PENDING_TIMEOUT_MS) {
    view._topSnapPending = false; view._topSnapPendingAt = 0;
  }
  if ((!prev || (now - prev.at) >= ttlMs) && !view._topSnapPending) {
    view._topSnapPending = true; view._topSnapPendingAt = now;
    try {
      cx.timer.after(0, (ncx) => {
        const oldSig = view._topSnap?.val?.sig ?? null;
        let next = null;
        try { next = compute(); } catch {} finally { view._topSnapPending = false; view._topSnapPendingAt = 0; }
        if (next && next.sig !== oldSig) ncx?.notify?.();
      });
    } catch { view._topSnapPending = false; view._topSnapPendingAt = 0; }
  }
  return prev?.val || fallback();
};

export const getTopQuickStripSWR = (view, cx, deps) => {
  const {
    getHerdrSnapSWR, herdrSnapCache, agents, panes, spaces, terminals, machines, shared, setShared, focused,
    doriInfoKey, doriHcKey, doriFeedKey, targetKey, pinnedKey, topQuickEntriesKey,
    collectHidden, buildChannelItems, makeDoriTarget, isDoriAddress, resolveTargetItem,
    groupSessionsByMachine, resolvePinnedRows, buildTopQuickEntries, checking, ttlMs = 600,
  } = deps;
  const compute = () => {
    const { snap, doriInfo: dori, doriHcData } = getHerdrSnapSWR(herdrSnapCache, null, {
      agents, panes, spaces, terminals, machines, shared, doriInfoKey, doriHcKey, collectHidden,
    });
    const { allSpaces: spaceList, allPanes, allAgents, liveTerminals, machineList, channel } = snap;
    const doriTarget = dori?.detected ? makeDoriTarget(dori) : null;
    const savedTarget = shared(targetKey);
    const { allItems } = buildChannelItems(channel, allPanes, allAgents, liveTerminals);
    const activeTarget = isDoriAddress(savedTarget) && doriTarget
      ? doriTarget
      : resolveTargetItem(channel, allItems, savedTarget, focused?.()?.terminal);
    const doriSelected = Boolean(activeTarget?.isDori);
    const machineGroups = groupSessionsByMachine({
      machineList, spaceList, allPanes, allAgents, liveTerminals,
      doriInfo: dori, doriHcData: doriHcData || (doriFeedKey ? shared(doriFeedKey)?.hc : null) || null,
    });
    const pinnedRows = resolvePinnedRows(shared(pinnedKey) || [], { machineGroups, doriTarget });
    const entries = buildTopQuickEntries({ doriTarget, pinnedRows, machineGroups, activeTarget, doriSelected });
    const quickSig = entries.map((e) => `${e.id}:${e.kind}:${e.target?.address || e.primaryItem?.address || e.live?.address || e.live?.id || ''}`).join('\n');
    if (view && view._lastTopQuickSig !== quickSig) {
      view._lastTopQuickSig = quickSig;
      setShared?.(topQuickEntriesKey, entries);
    }
    const sig = entries.map((e) => `${e.id}|${e.kind}|${e.label || ''}|${e.status || ''}|${e.active ? 1 : 0}|${e.avatarRel || ''}`).join('\n');
    if (view) view._topQuickMemo = { at: Date.now(), sig, val: entries };
    return { entries, sig };
  };
  const isCheck = typeof checking === 'function' && checking();
  if (isCheck || !cx?.timer?.after || !view) return compute().entries;
  const now = Date.now(), prev = view._topQuickMemo;
  if (view._topQuickPending && (now - (view._topQuickPendingAt || 0)) >= PENDING_TIMEOUT_MS) {
    view._topQuickPending = false; view._topQuickPendingAt = 0;
  }
  if ((!prev || (now - prev.at) >= ttlMs) && !view._topQuickPending) {
    view._topQuickPending = true; view._topQuickPendingAt = now;
    try {
      cx.timer.after(0, (ncx) => {
        const oldSig = view._topQuickMemo?.sig ?? null;
        let res = null;
        try { res = compute(); } catch {} finally { view._topQuickPending = false; view._topQuickPendingAt = 0; }
        if (res && res.sig !== oldSig) ncx?.notify?.();
      });
    } catch { view._topQuickPending = false; view._topQuickPendingAt = 0; }
  }
  return prev?.val || [];
};

const inspLiteSig = (v) => {
  if (!v || typeof v !== 'object') return '';
  return [
    v.address || '', v.provider || '', v.model || '', v.cycleMode || '', v.ctxPct ?? '',
    v.ulwArmed ? 1 : 0, v.todoDone ?? 0, v.todoTotal ?? 0,
    Array.isArray(v.quotas) ? v.quotas.length : 0, Array.isArray(v.dags) ? v.dags.length : 0,
    v.swarm?.counts?.working ?? '', v.swarm?.counts?.live ?? '',
    v.activeTodoPreview || '', v.mem?.age || '',
    v.goal?.done ?? '', v.goal?.total ?? '', v.plan?.done ?? '', v.plan?.total ?? '',
  ].join('|');
};

export const getSharedInspectorSWR = (view, addr, cx, readFn, { checking, ttlMs = 1200 } = {}) => {
  if (!addr) return null;
  const isCheck = typeof checking === 'function' && checking();
  if (isCheck || !cx?.timer?.after || !view) return readFn();
  const now = Date.now(), prev = view._inspSwr;
  if (view._inspSwrPending && (now - (view._inspSwrPendingAt || 0)) >= PENDING_TIMEOUT_MS) {
    view._inspSwrPending = false; view._inspSwrPendingAt = 0;
  }
  const stale = !prev || prev.addr !== addr || (now - prev.at) >= ttlMs;
  if (stale && !view._inspSwrPending) {
    view._inspSwrPending = true; view._inspSwrPendingAt = now;
    try {
      cx.timer.after(0, (ncx) => {
        const oldSig = view._inspSwr?.addr === addr ? view._inspSwr.sig : null;
        let nextSig = oldSig;
        try {
          const raw = readFn();
          nextSig = inspLiteSig(raw);
          view._inspSwr = { addr, at: Date.now(), sig: nextSig, val: raw };
        } catch {} finally { view._inspSwrPending = false; view._inspSwrPendingAt = 0; }
        if (nextSig !== oldSig) ncx?.notify?.();
      });
    } catch { view._inspSwrPending = false; view._inspSwrPendingAt = 0; }
  }
  return prev?.addr === addr ? prev.val : null;
};

export const prepareInspectorMeta = (view, st, { isTerminalBar = false, overrideDedupe = null, resolvePrefs, filterQuotas, sanitizeText } = {}) => {
  const prev = view?._inspMetaMemo;
  if (prev && prev.st === st && prev.isTerminalBar === isTerminalBar && prev.overrideDedupe === overrideDedupe) return prev.val;
  const prefs = resolvePrefs(st.statuslinePrefs, { isTerminalBar, model: st.model, overrideDedupe });
  const val = {
    prefs,
    visibleQuotas: filterQuotas(st.quotas || [], prefs),
    cleanModel: sanitizeText(st.model),
    cleanMode: sanitizeText(st.cycleMode),
  };
  if (view) view._inspMetaMemo = { st, isTerminalBar, overrideDedupe, val };
  return val;
};

const summonListSig = (list) => {
  const arr = Array.isArray(list) ? list : [];
  if (arr.length === 0) return '0';
  const last = arr[arr.length - 1];
  return `${arr.length}|${last?.id || ''}|${String(last?.text || '').length}`;
};

export const getDoriSummonTurnsSWR = (view, addr, localSumLen, cx, readFn, { checking, ttlMs = 6000 } = {}) => {
  if (!addr) return [];
  const isCheck = typeof checking === 'function' && checking();
  if (isCheck || !cx?.timer?.after || !view) return readFn();
  const now = Date.now(), prev = view._doriSumSwr;
  if (view._doriSumPending && (now - (view._doriSumPendingAt || 0)) >= PENDING_TIMEOUT_MS) {
    view._doriSumPending = false; view._doriSumPendingAt = 0;
  }
  const stale = !prev || prev.addr !== addr || prev.len !== localSumLen || (now - prev.at) >= ttlMs;
  if (stale && !view._doriSumPending) {
    view._doriSumPending = true; view._doriSumPendingAt = now;
    try {
      cx.timer.after(0, (ncx) => {
        const oldSig = view._doriSumSwr?.addr === addr ? view._doriSumSwr.sig : '0';
        let nextSig = oldSig;
        try {
          const val = readFn() || [];
          nextSig = summonListSig(val);
          view._doriSumSwr = { addr, len: localSumLen, at: Date.now(), sig: nextSig, val };
        } catch {} finally { view._doriSumPending = false; view._doriSumPendingAt = 0; }
        if (nextSig !== oldSig) ncx?.notify?.();
      });
    } catch { view._doriSumPending = false; view._doriSumPendingAt = 0; }
  }
  return prev?.addr === addr ? prev.val : [];
};
