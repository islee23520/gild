import { checking, closeOverlay, layout, notify, openOverlay, run, setShared, shared } from 'herdr';
import { isRealReviewSession } from './artifact-review.js';
import { publishSessionArtifacts } from './artifact-sync.js';
import { ARTIFACT_KEY, COMPOSER_INSERT_KEY, DORI_ACTION_KEY, DORI_FEED_KEY, DORI_HC_KEY, FEED_ARTIFACT_KEY, REFRESH_PULSE_KEY, SIDEBAR_PANEL_KEY, shouldTriggerTargetSync } from './channels.js';
import { appendAttachments, MAX_ATTACHMENTS } from './composer-actions.js';
import { consumeComposerInsert } from './composer-insert.js';
import { DORI_INFO_KEY } from './dori-state.js';
import { applyPendingDoriAction } from './dori-threads.js';
import { DRAFTS_KEY, switchViewDraftState, syncExternalDraftClear, updateActiveDraft } from './draft-sync.js';
import { baseName } from './format.js';
import { PERSONAS_KEY, PERSONAS_REV_KEY, resolveProjectPersonas, resolveSessionPersona } from './personas.js';
import { collectProjectSessions } from './project-room.js';
import { openRightPanel } from './right-drawer.js';
import { SESSION_DUTIES_KEY, SESSION_DUTIES_REV_KEY } from './session-duty.js';
import { RESOLVED_STATUS_KEY, RESOLVED_STATUS_REV_KEY, applyResolvedStatusToSnap } from './session-status.js';
import { resolveSharedRevMemo } from './sidebar-render-cache.js';
import { SUB_VIEW_KEY } from './subagent-feed.js';
import { syncVoiceCallOnTargetSwitch } from './voice-call-actions.js';
import { voiceCallDeps } from '../ui/voice-call-bar.js';
import { detectProvider } from '../providers/index.js';

export const initChatViewDefaults = (view, propsObj, ScrollHandle) => Object.assign(view, {
  sent: new Map(), transcripts: new Map(), nativeData: new Map(), lastProbeAt: new Map(), answerDrafts: new Map(), collapsed: new Map(),
  workToggles: new Map(), attachments: [], nextAttId: 1, nextMsgId: 1, sending: false, lastDoriPollAt: 0,
  inputFocused: false, draft: '', scroll: ScrollHandle.new(), artifactScroll: ScrollHandle.new(), sidebarScroll: ScrollHandle.new(), sideScroll: ScrollHandle.new(),
  appliedKeysVer: 0, bottomIndex: -1, stickToBottom: true, hasUnseenBelow: false, readingAddr: null, probingAddr: null,
  lastAddr: null, lastRenderedAddr: null, lastPulseSeq: 0, lastPollKey: null, lastAutoSyncAddr: null, forceRefreshUntil: 0, confirmClose: null,
  inspectorTab: null, switcherTab: propsObj?.tab || 'theme', person: {}, personLoaded: false,
  viewerZoom: 1, artifactContent: '', artifactLoading: false, artifactError: null, artifactLoadedKey: '',
  slashManualOpen: false, slashDismissedAt: null, slashSel: 0, slashTop: 0, slashOverlayList: [], slashOverlayLoading: false, slashFilter: '', mentionManualOpen: false, mentionSel: 0,
  personaMentionManualOpen: false, personaMentionDismissedAt: null, personaMentionSel: 0, personaMentionTop: 0, roomFilter: 'all', roomFilterPersonaAddr: '', roomDefaultTargetAddr: '', roomReplyTarget: null, roomNeedRecipientHint: false, roomSentBySpace: new Map(),
  fileManualOpen: false, fileSel: 0, fileTop: 0, fileDismissedAt: null, copiedId: null, activeSel: null, voiceState: 'idle', voiceBackend: null,
});

export const HERDR_SNAP_CACHE = {};
export const clearHerdrSnapPending = (cache = HERDR_SNAP_CACHE) => { if (cache) { cache._snapPending = false; cache._snapPendingAt = 0; } };
export const invalidateHerdrSnap = (cache = HERDR_SNAP_CACHE) => {
  if (!cache) return;
  cache._snapGen = (cache._snapGen || 0) + 1;
  if (cache._snap) cache._snap.at = 0;
  if (cache._doriSnap) cache._doriSnap.at = 0;
};

const EMPTY_CHAN_ITEMS = Object.freeze({ tabItems: [], subItems: [], allItems: [] });
const emptyHerdrSnap = () => ({ at: 0, mAt: 0, machineList: [], allAgents: [], allPanes: [], paneCountByTab: new Map(), allSpaces: [], liveTerminals: [], paneMap: new Map(), channel: null, focusedTerm: '', sidebarHidden: false, artifactHidden: false, topHidden: false });

export const getHerdrSnapSWR = (cache, cx, { agents, panes, spaces, terminals, machines, shared: readShared, doriInfoKey, doriHcKey, collectHidden, buildChan = null, focused = null, layoutFn = null, findNodeFn = null, isRightOpenFn = null }) => {
  const now = Date.now(), c = cache || HERDR_SNAP_CACHE;
  const syncDerived = () => {
    const { doriInfo, doriHcData } = c._doriSnap, s = c._snap;
    const hid = (c._hidMemo?.snap === s && c._hidMemo?.dori === c._doriSnap)
      ? c._hidMemo.val
      : (c._hidMemo = { snap: s, dori: c._doriSnap, val: collectHidden({ doriInfo, hcData: doriHcData, liveTerminals: s.liveTerminals, machineList: s.machineList }) }).val;
    if (buildChan && (!c._chanMemo || c._chanMemo.snap !== s || c._chanMemo.hid !== hid)) {
      c._chanMemo = { snap: s, hid, val: buildChan(s.channel, s.allPanes, s.allAgents, s.liveTerminals, { machineList: s.machineList, hiddenAddrs: hid }) };
    }
  };
  const buildSnap = (ts) => {
    const allA = agents(), allP = panes(), pCnt = new Map();
    for (const p of allP) if (p.tab) pCnt.set(p.tab, (pCnt.get(p.tab) || 0) + 1);
    const allSp = spaces(), liveT = terminals().filter((tm) => tm.state === 'live');
    const mFresh = c._snap?.machineList?.length && (ts - (c._snap.mAt || 0)) < 8000;
    const mList = mFresh ? c._snap.machineList : machines();
    const lTree = typeof layoutFn === 'function' ? layoutFn() : null, sbH = Boolean(lTree && findNodeFn?.(lTree, 'sidebar')?.hidden), artH = Boolean(lTree && isRightOpenFn && !isRightOpenFn({ shared: readShared, layout: () => lTree })), topH = Boolean(lTree && findNodeFn?.(lTree, 'top')?.hidden), focTerm = typeof focused === 'function' ? (focused()?.terminal || '') : '';
    const stRev = readShared?.(RESOLVED_STATUS_REV_KEY) || 0, rec = applyResolvedStatusToSnap({ allAgents: allA, allPanes: allP, liveTerminals: liveT }, readShared?.(RESOLVED_STATUS_KEY));
    c._snap = { at: ts, mAt: mFresh ? c._snap.mAt : ts, stRev, _rawA: allA, _rawP: allP, _rawT: liveT, machineList: mList, allAgents: rec.allAgents, allPanes: rec.allPanes, paneCountByTab: pCnt, allSpaces: allSp, liveTerminals: rec.liveTerminals, paneMap: new Map(rec.allPanes.map((p) => [p.pane, p])), channel: allSp.find((s) => s.active) || allSp[0] || null, focusedTerm: focTerm, sidebarHidden: sbH, artifactHidden: artH, topHidden: topH };
  };
  const buildDori = (ts) => { const di = readShared(doriInfoKey); c._doriSnap = { at: ts, doriInfo: di, doriHcData: di?.detected ? (readShared(doriHcKey) || null) : null }; };
  if (!c._snap) { if (checking() || !cx?.timer?.after) buildSnap(now); else c._snap = emptyHerdrSnap(); }
  if (!c._doriSnap) { if (checking() || !cx?.timer?.after) buildDori(now); else c._doriSnap = { at: 0, doriInfo: null, doriHcData: null }; }
  const curStRev = readShared?.(RESOLVED_STATUS_REV_KEY) || 0;
  if (c._snap.at && c._snap.stRev !== curStRev) {
    const rec = applyResolvedStatusToSnap({ allAgents: c._snap._rawA || c._snap.allAgents, allPanes: c._snap._rawP || c._snap.allPanes, liveTerminals: c._snap._rawT || c._snap.liveTerminals }, readShared?.(RESOLVED_STATUS_KEY));
    c._snap = { ...c._snap, stRev: curStRev, allAgents: rec.allAgents, allPanes: rec.allPanes, liveTerminals: rec.liveTerminals, paneMap: new Map(rec.allPanes.map((p) => [p.pane, p])) };
  }
  if (c._snapPending && (now - (c._snapPendingAt || 0)) >= 5000) { c._snapPending = false; c._snapPendingAt = 0; }
  const snapStale = !c._snap.at || (now - c._snap.at) >= 850, doriStale = !c._doriSnap.at || (now - c._doriSnap.at) >= 3000;
  const derivedStale = Boolean(buildChan && (!c._chanMemo || c._chanMemo.snap !== c._snap || c._hidMemo?.snap !== c._snap || c._hidMemo?.dori !== c._doriSnap));
  if (derivedStale && c._snap.at) syncDerived();
  if ((snapStale || doriStale) && !c._snapPending && !checking() && cx?.timer?.after) {
    const runGen = c._snapGen || 0;
    c._snapPending = true; c._snapPendingAt = now;
    try {
      cx.timer.after(0, (ncx) => {
        try { const t = Date.now(), st = (c._snapGen || 0) !== runGen; if (snapStale) buildSnap(st ? 0 : t); if (doriStale) buildDori(st ? 0 : t); syncDerived(); }
        catch {} finally { c._snapPending = false; c._snapPendingAt = 0; }
        ncx?.notify?.();
      });
    } catch { c._snapPending = false; c._snapPendingAt = 0; }
  } else if (checking() || !cx?.timer?.after || !c._hidMemo) syncDerived();
  const { doriInfo, doriHcData } = c._doriSnap;
  const chanMatch = c._chanMemo && c._chanMemo.snap === c._snap ? c._chanMemo.val : EMPTY_CHAN_ITEMS;
  return { snap: c._snap, doriInfo, doriHcData, hiddenAddrs: c._hidMemo?.val || new Set(), chanItems: chanMatch };
};

export const resolveRoomViewContext = ({ view = null, channel, activeTarget, allSpaces = [], allPanes, allAgents, liveTerminals, tabItems = null, doriHcData = undefined, doriInfo = undefined, personaStore = undefined, dutyMap = undefined }) => {
  const now = Date.now();
  const isRoom = Boolean(activeTarget?.isRoom);
  const pRev = view && personaStore === undefined ? (shared(PERSONAS_REV_KEY) || 0) : null;
  const dRev = view && dutyMap === undefined ? (shared(SESSION_DUTIES_REV_KEY) || 0) : null;
  const tabSig = Array.isArray(tabItems) ? tabItems.map((it) => `${it?.address || ''}:${it?.status || ''}`).join(',') : '';
  const memoKey = `${activeTarget?.address || ''}|${channel?.id || ''}|${isRoom ? 1 : 0}|${tabSig}|${allPanes?.length || 0}|${allAgents?.length || 0}|${liveTerminals?.length || 0}|${pRev}|${dRev}`;
  if (view && personaStore === undefined && dutyMap === undefined) {
    const m = view._roomCtxMemo;
    if (m && m.key === memoKey && ((pRev || dRev) ? true : (now - m.at) < 4000)) return m.val;
  }
  const pStore = personaStore !== undefined ? personaStore : (view ? resolveSharedRevMemo(view, 'rc-personas', () => shared(PERSONAS_KEY), pRev, 4000, now) : shared(PERSONAS_KEY));
  const dMap = dutyMap !== undefined ? dutyMap : (view ? resolveSharedRevMemo(view, 'rc-duties', () => shared(SESSION_DUTIES_KEY), dRev, 4000, now) : shared(SESSION_DUTIES_KEY));
  let roomSessions;
  if (!isRoom && Array.isArray(tabItems)) {
    roomSessions = tabItems;
  } else if (isRoom && Array.isArray(activeTarget?._roomSessions)) {
    roomSessions = activeTarget._roomSessions;
  } else {
    const roomSpace = (isRoom && activeTarget.spaceId && Array.isArray(allSpaces)
      ? allSpaces.find((s) => s.id === activeTarget.spaceId)
      : null) || channel;
    const workspaceCwd = isRoom ? (activeTarget.workspaceCwd || '') : '';
    const effDoriHc = doriHcData !== undefined ? doriHcData : (shared(DORI_HC_KEY) || shared(DORI_FEED_KEY)?.hc || null);
    const effDoriInfo = doriInfo !== undefined ? doriInfo : shared(DORI_INFO_KEY);
    roomSessions = roomSpace
      ? collectProjectSessions({ space: roomSpace, workspaceCwd, allSpaces, allPanes, allAgents, liveTerminals, doriHcData: effDoriHc, doriInfo: effDoriInfo })
      : [];
  }
  const roomPersonas = resolveProjectPersonas(roomSessions, pStore, dMap);
  const activePersona = activeTarget?.address && !activeTarget.isDori && !isRoom
    ? (roomPersonas.get(activeTarget.address) || resolveSessionPersona(activeTarget, pStore, null, null, dMap))
    : null;
  const personaRev = Object.keys(pStore?.byAddress || {}).length + Object.keys(dMap || {}).length;
  const val = { roomSessions, roomPersonas, personaMap: roomPersonas, activePersona, personaRev, personaStore: pStore, dutyMap: dMap };
  if (view && personaStore === undefined && dutyMap === undefined) view._roomCtxMemo = { key: memoKey, at: now, val };
  return val;
};

export const applyPendingComposerInsert = (view, cx, activeTarget, req, opts = {}) =>
  consumeComposerInsert(view, cx, activeTarget, req, { sharedFn: shared, setSharedFn: setShared, updateDraftFn: updateActiveDraft, appendAttachmentsFn: appendAttachments, maxAttachments: MAX_ATTACHMENTS, notifyFn: notify, ...opts });

export const openConfigPanel = (cx = null) => {
  openRightPanel('config', { shared, setShared, run, openOverlay, closeOverlay, layout });
  cx?.notify?.();
};

export const releaseChatViewResources = (view, releaseExtra = null) => {
  releaseExtra?.(view);
  const seen = new Set([
    view.ta, view.scroll, view.artifactScroll, view.artifactListScroll, view.sidebarScroll, view.sideScroll,
    view.slashFilterInput, view.launcherFolderInput, view.artifactSearchInput, view.artifactReviewInput, view.answerInput,
    view.keyEditInput, view.doriHcReplyInput,
  ]);
  view._searchInputs?.forEach?.((inp) => seen.add(inp));
  seen.forEach((x) => x?.release?.());
};

export const openSessionImageViewer = (entry, ref, currentAddr) => {
  const p = entry?.src || ref?.src || '';
  if (!p && !entry?.rel) return;
  pushFeedArtifactDepth({ path: p || entry.rel, name: entry?.label || ref?.label || 'Image', kind: 'image', machine: ref?.machine || entry?.machine || null, rel: entry?.rel || '' }, currentAddr);
};

const pushFeedArtifactDepth = (art, currentAddr = '') => {
  if (!art?.path) return;
  const session = isRealReviewSession(art.session) ? art.session : (isRealReviewSession(currentAddr) ? currentAddr : '');
  const ownerAddr = String(currentAddr || art.ownerAddr || session || '');
  const ref = {
    path: art.path,
    name: art.name || baseName(art.path),
    kind: art.kind || '',
    session,
    machine: art.machine || null,
    rel: art.rel || '',
    openReview: Boolean(art.openReview),
    ownerAddr,
    seq: Date.now(),
    pinned: true,
  };
  setShared(ARTIFACT_KEY, ref);
  setShared(FEED_ARTIFACT_KEY, ref);
  run('layout.show', { id: 'feed' });
  run('layout.hide', { id: 'thread' });
};

export const openSessionArtifactViewer = (art, currentAddr) => pushFeedArtifactDepth(art, currentAddr);
export const openSessionArtifactModal = (art, currentAddr = '') => pushFeedArtifactDepth(art, currentAddr);

export const toggleReportsFilter = (view, activeTarget) => {
  if (activeTarget?.isRoom) { view.roomFilter = view.roomFilter === 'reports' ? 'all' : 'reports'; return; }
  const addr = activeTarget?.address || '', cur = shared(SUB_VIEW_KEY) || {};
  const on = cur.filterSubId === '__all_sub__' && (!cur.targetAddr || cur.targetAddr === addr);
  setShared(SUB_VIEW_KEY, { showReports: true, filterSubId: on ? '' : '__all_sub__', targetAddr: addr });
};

export const emitFeedPulse = (addr = '', { focus = false } = {}) => {
  setShared(REFRESH_PULSE_KEY, {
    addr: String(addr || ''),
    seq: Date.now() + Math.random(),
    focus: Boolean(focus),
  });
};

export const syncFeedOnRender = (view, cx, activeTarget) => {
  if (checking() || !activeTarget?.address) return;
  const isSide = Boolean(view?._isSidePanel);
  if (!isSide) applyPendingDoriAction(view, cx, activeTarget, shared(DORI_ACTION_KEY));
  const prevAddr = view.lastRenderedAddr;
  const d = shouldTriggerTargetSync({
    activeAddr: activeTarget.address,
    lastRenderedAddr: prevAddr,
    pulse: shared(REFRESH_PULSE_KEY),
    lastPulseSeq: view.lastPulseSeq,
  });
  const defer = cx?.timer?.after ? (fn) => cx.timer.after(0, () => fn()) : null;
  if (!d.switched && !d.pulsed) {
    if (view.draft && !view._draftDirty) syncExternalDraftClear(view, activeTarget.address, shared(DRAFTS_KEY), { defer });
    if (!isSide) applyPendingComposerInsert(view, cx, activeTarget, shared(COMPOSER_INSERT_KEY));
    return;
  }
  if (d.switched) {
    if (!isSide) {
      const openDepth = shared(FEED_ARTIFACT_KEY);
      if (openDepth?.ownerAddr && openDepth.ownerAddr !== activeTarget.address) setShared(FEED_ARTIFACT_KEY, null);
    }
    switchViewDraftState(view, prevAddr, activeTarget.address, { setShared, shared, defer });
    view.roomFilterPersonaAddr = '';
    view.roomDefaultTargetAddr = '';
    view.roomReplyTarget = null;
    view.roomNeedRecipientHint = false;
    view._roomFeedMemo = null;
    if (!isSide) {
      const sv = shared(SUB_VIEW_KEY);
      if (sv?.filterSubId) setShared(SUB_VIEW_KEY, { ...sv, filterSubId: '', targetAddr: activeTarget.address });
    }
  }
  view.lastRenderedAddr = activeTarget.address;
  view.lastAddr = activeTarget.address;
  view.lastPulseSeq = d.nextPulseSeq;
  if (!isSide) applyPendingComposerInsert(view, cx, activeTarget, shared(COMPOSER_INSERT_KEY));
  if (d.switched) {
    view.stickToBottom = true;
    view.hasUnseenBelow = false;
  }
  const runSync = (cx2) => {
    if (view.lastRenderedAddr !== activeTarget.address) return;
    if (activeTarget.isRoom) {
      if (!isSide) publishSessionArtifacts(activeTarget, null, { loading: false, guardCurrent: true });
      view.refreshRoom?.(cx2, true);
    } else {
      if (!isSide && !activeTarget.isDori) {
        publishSessionArtifacts(activeTarget, view.nativeData.get(activeTarget.address), {
          loading: detectProvider(activeTarget) !== 'generic' && !view.nativeData.has(activeTarget.address),
          guardCurrent: true,
        });
      }
      view.refreshTranscript(cx2, activeTarget.address, true);
      if (!activeTarget.isDori) {
        view.refreshSlash(cx2, activeTarget, false);
      }
    }
    if (d.switched && !isSide) syncVoiceCallOnTargetSwitch(view, activeTarget, activeTarget.isDori || activeTarget.isRoom ? 'generic' : detectProvider(activeTarget), cx2, voiceCallDeps());
    if (d.focus && !isSide) view.focusComposer(cx2);
    view.scrollToBottom(cx2, true);
  };
  if (cx?.timer?.after) cx.timer.after(0, runSync);
};
