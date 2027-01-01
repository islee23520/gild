import { agents, appHome, checking, exec, focused, hc, home, layout, machines, panes, readTextFile, run, setShared, shared, spaces, terminals, window as appWindow } from 'herdr';
import { collectRoomArtifacts } from './artifact-review.js';
import { getFocusedSessionTarget, publishSessionArtifacts, runLoadArtifact, runStartArtifactSync } from './artifact-sync.js';
import { ARTIFACT_LIST_KEY, DORI_FEED_KEY, DORI_HC_KEY, FEED_ARTIFACT_KEY, FEED_MAIN_VIEW_KEY, TARGET_KEY, TARGET_SET_AT_KEY, buildChannelItems, collectLiveChildren, describeSubTerminal, findNode, isExplicitTargetFresh, resolveActiveTarget, resolveTargetMachine, wantsSplitChatTerminal, wantsTerminalView } from './channels.js';
import { refreshDoriTranscript } from './dori-client.js';
import { tryGilddChatRead } from './gildd-bridge.js';
import { enrichDoriHcTarget } from './dori-hc-sessions.js';
import { DORI_INFO_KEY, isDoriAddress, makeDoriTarget } from './dori-state.js';
import { collectDoriManagedAddresses } from './dori-visibility.js';
import { emitFeedPulse } from './feed-sync.js';
import { nowHHMM } from './format.js';
import { extractImages, mergeTurnMedia } from './media.js';
import { nativeSnapshotSig, shouldSkipNoopTranscript } from './perf-memo.js';
import { applyNativeUpdate, mergeCompatibleNative, stampTargetIdentity } from './turn-history.js';
import { captureAddressGeneration, claimReadOwner, createLiveIdentityGuard, isReadBusyForGeneration, isTargetGenerationCurrent, releaseReadOwner, syncTargetGeneration } from './target-gen.js';
import { createTrailingProbeCoalescer } from './turn-render-cache.js';
import { activeSpace, selectSpaceByIndex as runSelectSpaceByIndex, selectTabByIndex as runSelectTabByIndex, stepAgentTarget as runStepAgent, stepSpaceTarget as runStepSpace, stepTabTarget as runStepTab, syncExternalSpaceTab as runSyncSpaceTab } from './nav-controller.js';
import { PERSONAS_KEY, resolveProjectPersonas } from './personas.js';
import { PINNED_KEY, collectPinnedAddrs } from './pins.js';
import { collectProjectSessions, isRoomAddress, makeRoomTarget, parseRoomAddress } from './project-room.js';
import { pickRoomTerminalTarget } from './room-scope.js';
import { refreshRoomSessions, warmWorkspaceSessionDuties } from './room-actions.js';
import { SESSION_DUTIES_KEY, publishSessionDuty } from './session-duty.js';
import { RESOLVED_STATUS_KEY, applyResolvedStatusToItem, shouldRetryOutpacedNative, syncReconciledStatus } from './session-status.js';
import { deriveSessionTitle, publishSessionTitle } from './session-title.js';
import { getGlobalViewMode, setGlobalViewMode } from './settings-store.js';
import { findFeedAreaRootId } from './split-layout.js';
import { parseScreenTranscript } from './transcript.js';
import { emitWorkspaceSync } from './workspace-sync.js';
import { detectProvider, mergeProviderState, probeProvider } from '../providers/index.js';

export { activeSpace, getFocusedSessionTarget, getGlobalViewMode, publishSessionArtifacts, runLoadArtifact, runStartArtifactSync, setGlobalViewMode };

export const isHidden = (id) => Boolean(findNode(layout(), id)?.hidden);
export const hasOpenFeedArtifact = (art, addr) => Boolean((art?.path && (!art.ownerAddr || !addr || art.ownerAddr === addr)) || shared(FEED_MAIN_VIEW_KEY)?.kind);
const liveTerms = () => terminals().filter((tm) => tm.state === 'live');

const readDoriHcLite = () => shared(DORI_HC_KEY) || shared(DORI_FEED_KEY)?.hc || null;

export const resolveRoomForAddr = (addr, allP, allA, live, allSpArg = null, doriHcArg = undefined, doriInfoArg = undefined) => {
  if (!isRoomAddress(addr)) return null;
  const { spaceId, workspaceCwd } = parseRoomAddress(addr), allSp = Array.isArray(allSpArg) ? allSpArg : spaces(), sp = allSp.find((s) => s.id === spaceId) || activeSpace();
  if (!sp) return null;
  const sess = collectProjectSessions({ space: sp, workspaceCwd, allSpaces: allSp, allPanes: allP, allAgents: allA, liveTerminals: live, doriHcData: doriHcArg !== undefined ? doriHcArg : readDoriHcLite(), doriInfo: doriInfoArg !== undefined ? doriInfoArg : shared(DORI_INFO_KEY) });
  return { ...makeRoomTarget(sp, sess, workspaceCwd), _roomSessions: sess };
};

const publishRoomArtifacts = (view, roomTarget, sessions) => {
  if (!roomTarget?.isRoom) return;
  const artifacts = collectRoomArtifacts({ roomSessions: sessions, nativeDataMap: view?.nativeData, personaMap: resolveProjectPersonas(sessions || [], shared(PERSONAS_KEY), shared(SESSION_DUTIES_KEY)) });
  publishSessionArtifacts(roomTarget, artifacts.length ? { artifacts } : null, { loading: false, guardCurrent: false });
};

export const runRoomRefresh = (view, cx, sessions, force = false) => {
  const deps = { hc, checking, visible: appWindow()?.visible, detectProvider, probeProvider, mergeProviderState, parseScreenTranscript, ensureTurnImages, terminals, collectLiveChildren, describeSubTerminal, nowHHMM, shared, setShared, onRoomNativeUpdated: () => { const cur = getCurrentTarget(); if (cur?.isRoom) publishRoomArtifacts(view, cur, sessions); } };
  return force ? refreshRoomSessions(view, cx, sessions, deps, true) : warmWorkspaceSessionDuties(view, cx, sessions, deps);
};

export const getCurrentTarget = () => {
  const saved = shared(TARGET_KEY), dori = shared(DORI_INFO_KEY), channel = activeSpace();
  const allP = panes(), allA = agents(), live = liveTerms(), mList = machines(), doriHc = readDoriHcLite();
  const hiddenAddrs = collectDoriManagedAddresses({ doriInfo: dori, hcData: doriHc, liveTerminals: live, machineList: mList });
  const pinnedAddrs = collectPinnedAddrs({ pins: shared(PINNED_KEY) || [], allAgents: allA });
  const { allItems } = buildChannelItems(channel, allP, allA, live, { machineList: mList, hiddenAddrs, pinnedAddrs });
  const resolved = resolveActiveTarget(channel, allItems, allA, new Map(allP.map((p) => [p.pane, p])), saved, dori, focused()?.terminal, makeDoriTarget, live, null, { preferSaved: isExplicitTargetFresh(shared(TARGET_SET_AT_KEY), saved), hiddenAddrs });
  return applyResolvedStatusToItem(enrichDoriHcTarget(resolved, doriHc, live, dori?.machine || null), shared(RESOLVED_STATUS_KEY));
};

const feedRootId = () => findFeedAreaRootId(layout());
const clearFeedDepth = () => { if (shared(FEED_ARTIFACT_KEY)?.path) setShared(FEED_ARTIFACT_KEY, null); if (shared(FEED_MAIN_VIEW_KEY)?.kind) setShared(FEED_MAIN_VIEW_KEY, null); };
const showFeedPane = () => { const fid = feedRootId(); if (!isHidden('thread')) run('layout.hide', { id: 'thread' }); if (isHidden(fid)) run('layout.show', { id: fid }); };
const showThreadPane = () => { const fid = feedRootId(); if (!isHidden(fid)) run('layout.hide', { id: fid }); if (isHidden('thread')) run('layout.show', { id: 'thread' }); };
const showSplitPane = () => { const fid = feedRootId(); if (isHidden(fid)) run('layout.show', { id: fid }); if (isHidden('thread')) run('layout.show', { id: 'thread' }); };
const focusTerminalTarget = (item) => { if (!item) return; if (item.spaceId) run('space.select', { id: item.spaceId }); if (item.tabId) run('tab.select', { id: item.tabId }); if (item.address) run('pane.focus', { terminal: item.address }); };

export const applyTargetView = (view, item, cx) => {
  if (!item) return;
  view.lastAutoSyncAddr = item.address;
  if (item.isDori || item.isRoom) {
    publishSessionArtifacts(item, null, { loading: false, guardCurrent: false });
    showFeedPane();
    if (!view.ta) return emitFeedPulse(item.address, { focus: true });
    view.focusComposer(cx);
    if (item.isDori) view.refreshTranscript(cx, item.address, true);
    else {
      const allSp = spaces(), sp = allSp.find((s) => s.id === item.spaceId) || activeSpace();
      const sess = collectProjectSessions({ space: sp, workspaceCwd: item.workspaceCwd || '', allSpaces: allSp, allPanes: panes(), allAgents: agents(), liveTerminals: liveTerms(), doriHcData: readDoriHcLite(), doriInfo: shared(DORI_INFO_KEY) });
      publishRoomArtifacts(view, item, sess); runRoomRefresh(view, cx, sess, true);
    }
    view.scrollToBottom(cx, true);
    return;
  }
  if (view.nativeData?.has?.(item.address)) publishSessionArtifacts(item, view.nativeData.get(item.address), { loading: false, guardCurrent: false });
  else if (shared(ARTIFACT_LIST_KEY)?.address !== item.address) publishSessionArtifacts(item, null, { loading: detectProvider(item) !== 'generic', guardCurrent: false });
  const vm = getGlobalViewMode();
  if (item.isAgent === false && !item.paneId) { if (item.address) run('terminal.peek', { terminal: item.address }); return; }
  if (wantsTerminalView(item, vm)) {
    if (item.isAgent !== false && hasOpenFeedArtifact(shared(FEED_ARTIFACT_KEY), item.address)) { showFeedPane(); return; }
    clearFeedDepth();
    showThreadPane(); focusTerminalTarget(item); return;
  }
  if (wantsSplitChatTerminal(item, vm)) { showSplitPane(); focusTerminalTarget(item); } else showFeedPane();
  if (!view.ta) return emitFeedPulse(item.address, { focus: !wantsSplitChatTerminal(item, vm) });
  if (!wantsSplitChatTerminal(item, vm)) view.focusComposer(cx);
  view.lastProbeAt?.delete?.(item.address);
  view.refreshTranscript(cx, item.address, true); view.refreshSlash(cx, item, false); view.scrollToBottom(cx, true);
};

export const setExplicitView = (view, mode, cx) => {
  clearFeedDepth();
  const target = getCurrentTarget();
  if (target?.isDori && mode !== 'chat') return;
  if (target && !target.isDori && !target.isRoom && target.isAgent === false && mode !== 'terminal') return;
  if (target?.isRoom && mode !== 'chat') {
    const allSp = spaces(), sp = allSp.find((s) => s.id === target.spaceId) || activeSpace();
    const pick = pickRoomTerminalTarget(sp ? collectProjectSessions({ space: sp, workspaceCwd: target.workspaceCwd || '', allSpaces: allSp, allPanes: panes(), allAgents: agents(), liveTerminals: liveTerms(), doriHcData: readDoriHcLite(), doriInfo: shared(DORI_INFO_KEY) }) : []);
    if (!pick) return;
    setShared('chat-layout.return-room', target.address); setShared(TARGET_KEY, pick.address);
    setGlobalViewMode(mode === 'split' ? 'split' : 'terminal', cx);
    if (mode === 'split') showSplitPane(); else showThreadPane();
    focusTerminalTarget(pick); cx?.notify?.(); return;
  }
  if (mode === 'terminal') {
    if (target && (target.isSubAgent || !target.paneId)) { if (target.address) run('terminal.peek', { terminal: target.address }); cx?.notify?.(); return; }
    setGlobalViewMode('terminal', cx); showThreadPane(); focusTerminalTarget(target); cx?.notify?.(); return;
  }
  if (mode === 'split') {
    if (target && (target.isSubAgent || !target.paneId)) { setExplicitView(view, 'chat', cx); return; }
    setGlobalViewMode('split', cx); showSplitPane(); focusTerminalTarget(target);
    if (target?.address) {
      view.lastProbeAt?.delete?.(target.address);
      if (view.ta) view.refreshTranscript(cx, target.address, true); else emitFeedPulse(target.address, { focus: false });
      emitWorkspaceSync({ cwd: target.cwd || '', address: target.address, reason: 'mode-sync', setShared, shared });
    }
    cx?.notify?.(); return;
  }
  if (mode !== 'chat') return;
  const wasTerm = isHidden(feedRootId()) || !isHidden('thread'), retRoom = wasTerm ? shared('chat-layout.return-room') : '';
  setGlobalViewMode('chat', cx); showFeedPane();
  if (retRoom && isRoomAddress(retRoom) && parseRoomAddress(retRoom).spaceId === (activeSpace()?.id || '')) {
    setShared('chat-layout.return-room', ''); setShared(TARGET_KEY, retRoom); emitFeedPulse(retRoom, { focus: true }); cx?.notify?.(); return;
  }
  if (wasTerm) {
    if (target?.address) { view.lastProbeAt?.delete?.(target.address); emitWorkspaceSync({ cwd: target.cwd || '', address: target.address, reason: 'mode-sync', setShared, shared }); }
    if (view.ta) { view.focusComposer(cx); if (target) { view.refreshTranscript(cx, target.address, true); view.refreshSlash(cx, target, false); } }
    else emitFeedPulse(target?.address || '', { focus: true });
  }
  cx?.notify?.();
};

export const toggleExclusiveView = (view, cx) => setExplicitView(view, !isHidden(feedRootId()) && isHidden('thread') ? 'terminal' : 'chat', cx);

export const stepAgentTarget = (view, cx, delta) => runStepAgent(view, cx, delta, applyTargetView, getCurrentTarget);
export const stepSpaceTarget = (view, cx, delta) => runStepSpace(view, cx, delta, applyTargetView, getCurrentTarget);
export const selectSpaceByIndex = (view, cx, index1Based) => runSelectSpaceByIndex(view, cx, index1Based, applyTargetView);
export const stepTabTarget = (view, cx, delta) => runStepTab(view, cx, delta, applyTargetView, getCurrentTarget);
export const selectTabByIndex = (view, cx, index1Based) => runSelectTabByIndex(view, cx, index1Based, applyTargetView, getCurrentTarget);
export const syncExternalSpaceTab = (view, cx) => runSyncSpaceTab(view, cx, applyTargetView);

export const tickTopSync = (view, cx, { visible }) => {
  if (checking() || visible === false) return;
  if (!shared(DORI_INFO_KEY)?.detected && (Date.now() - (view.lastDoriDiscoverAt || 0)) >= 4000) view.initDori(cx);
  syncExternalSpaceTab(view, cx);
  const target = getCurrentTarget();
  if (!target?.address) return;
  const fid = feedRootId(), feedVis = !isHidden(fid), threadVis = !isHidden('thread'), vm = getGlobalViewMode();
  const openDepth = shared(FEED_ARTIFACT_KEY), switched = target.address !== view.lastAutoSyncAddr;
  if (switched && openDepth?.ownerAddr && openDepth.ownerAddr !== target.address) setShared(FEED_ARTIFACT_KEY, null);
  const depthOpen = hasOpenFeedArtifact(shared(FEED_ARTIFACT_KEY), target.address);
  const wantTerm = !depthOpen && wantsTerminalView(target, vm), wantSplit = !depthOpen && wantsSplitChatTerminal(target, vm);
  const modeMismatch = wantSplit ? (!feedVis || !threadVis) : (wantTerm ? (feedVis || !threadVis) : (!feedVis || threadVis));
  const voiceSwitched = target.address !== view.lastVoiceSyncAddr; if (voiceSwitched) view.lastVoiceSyncAddr = target.address;
  if (switched || modeMismatch) { view.lastAutoSyncAddr = target.address; if (modeMismatch) applyTargetView(view, target, cx); }
  return voiceSwitched ? target : null;
};

export const ensureTurnImages = (view, cx, turns, address, cwdHint = null) => {
  if (checking() || !turns?.length || !address) return;
  const cwd = cwdHint || panes().find((p) => p.terminal === address)?.cwd || terminals().find((tm) => tm.address === address)?.cwd || null;
  const machine = address.includes('/') ? address.split('/')[0] : null, homeDir = home();
  for (const turn of turns) {
    const sig = `${turn.text?.length || 0}:${turn.media?.length || 0}:${turn.text ? turn.text.slice(-32) : ''}`;
    if (!Array.isArray(turn.images) || turn._imgSig !== sig) { turn.images = mergeTurnMedia(extractImages(turn.text, cwd, machine, homeDir), turn.media, machine); turn._imgSig = sig; }
    for (const ref of turn.images) view.imgCache.ensure(cx, ref);
  }
};

export const runNativeRefresh = (view, cx, target, forceScroll = false, force = false) => {
  const provider = detectProvider(target); if (checking() || !target?.address || provider === 'generic') return;
  const liveGuard = createLiveIdentityGuard(view.nativeData, target.address, terminals, target, provider, detectProvider); if (!liveGuard.startOk) return;
  const gen = syncTargetGeneration(view.nativeData, target.address, target, provider, view.nativeTurnLimits, view.transcripts), probes = (view._probeQ ||= createTrailingProbeCoalescer());
  if (probes.isBusy(target.address, gen.seq)) { if (force || forceScroll) probes.tryBegin(target.address, { target, forceScroll, gen }); return; }
  if (!force && !gen.changed && (Date.now() - (view.lastProbeAt.get(target.address) || 0)) < 3500) return;
  probes.tryBegin(target.address, { target, forceScroll, gen }); view.probingAddr = target.address; view.lastProbeAt.set(target.address, Date.now());
  cx.spawn(async (cx) => {
    let emitted = forceScroll || gen.changed;
    try {
      const kids = collectLiveChildren(target.address, terminals().filter((tm) => tm.state === 'live')).map((tm) => describeSubTerminal(tm, target));
      if (kids.length > 0) runRoomRefresh(view, cx, kids.slice(0, 4), false);
      const prev = view.nativeData.get(target.address), prevSig = nativeSnapshotSig(prev);
      const rawNext = await probeProvider(target, view.transcripts.get(target.address)?.raw || '', kids, { maxTurns: view.nativeTurnLimits?.get?.(target.address) ?? '' });
      if (!liveGuard.isCurrent(gen)) return;
      const next = applyNativeUpdate(view.nativeData, target.address, stampTargetIdentity(rawNext, target, provider), view.nativeTurnLimits);
      if (next) {
        if (!next.probeFailed) { next._statusSeq = Number(target.seq || target.status_ms || 0); next._rawStatus = String(target._rawStatus ?? (typeof target.status === 'string' ? target.status : target.status?.state) ?? '').trim().toLowerCase(); }
        if (syncReconciledStatus(target, { provider, rawScreen: view.transcripts.get(target.address)?.raw || '', nativeState: next.probeFailed ? null : next, shared, setShared })) emitted = true;
        if (next.turns?.length) ensureTurnImages(view, cx, next.turns, target.address, next.resolvedCwd || target.cwd || null);
        if (nativeSnapshotSig(next) !== prevSig || Boolean(next.hasMoreOlder) !== Boolean(prev?.hasMoreOlder) || !prev) {
          emitted = true;
          publishSessionDuty(target, next, view.transcripts.get(target.address) || null, { shared, setShared });
          publishSessionTitle(target.address, deriveSessionTitle({ target, nativeState: next, transcript: view.transcripts.get(target.address) || null }), { shared, setShared });
          const machine = resolveTargetMachine(target), kind = machine ? 'remote' : 'local';
          for (const art of (next.artifacts || []).filter((a) => a.kind === 'image').slice(0, 12)) view.imgCache.ensure(cx, { key: `${kind}|${machine || ''}|${art.path}`, src: art.path, label: art.name, kind, machine, explicit: true });
          if (!view._isSidePanel) publishSessionArtifacts(target, next, { loading: false, guardCurrent: true });
          if ((view.ownTarget?.() || getCurrentTarget())?.address === target.address) view.scrollToBottom(cx, forceScroll);
        } else if (!next.probeFailed) { prev._statusSeq = next._statusSeq; prev._rawStatus = next._rawStatus; }
      } else if (!view._isSidePanel && shared(ARTIFACT_LIST_KEY)?.address === target.address && shared(ARTIFACT_LIST_KEY)?.loading) {
        emitted = true; publishSessionArtifacts(target, null, { loading: false, guardCurrent: true });
      }
    } finally {
      const curOk = liveGuard.isCurrent(gen); if (curOk) { if (view.probingAddr === target.address) view.probingAddr = null; if (emitted) cx.notify(); }
      const pending = probes.finish(target.address, gen.seq);
      if (curOk && pending?.target && isTargetGenerationCurrent(view.nativeData, target.address, pending.gen)) runNativeRefresh(view, cx, pending.target, pending.forceScroll, true);
    }
  });
};

export const runTranscriptRefresh = (view, cx, address, forceScroll = false) => {
  if (checking() || !address || isRoomAddress(address)) return;
  if (isDoriAddress(address)) { refreshDoriTranscript(view, cx, address, forceScroll, { exec, appHome, readTextFile, shared, setShared }); return; }
  const reading = (view._readingAddrs ||= new Set()), pendingForce = (view._pendingReadForce ||= new Set()), readSeq = (view._readSeq ||= new Map());
  const initCur = view.ownTarget?.() || getCurrentTarget(), initTm = initCur?.address === address ? initCur : liveTerms().find((tm) => tm.address === address), initProv = initTm ? detectProvider(initTm) : '', liveGuard = initTm ? createLiveIdentityGuard(view.nativeData, address, terminals, initTm, initProv, detectProvider) : null; if (liveGuard && !liveGuard.startOk) return;
  const initGen = initProv ? syncTargetGeneration(view.nativeData, address, initTm, initProv, view.nativeTurnLimits, view.transcripts) : captureAddressGeneration(view.nativeData, address);
  if (isReadBusyForGeneration(view.nativeData, reading, address, initGen)) { if (forceScroll) { readSeq.set(address, (readSeq.get(address) || 0) + 1); pendingForce.add(address); } return; }
  const seq = (readSeq.get(address) || 0) + 1, readOwnerId = claimReadOwner(view.nativeData, reading, address, initGen); readSeq.set(address, seq); view.readingAddr = address;
  const prev = view.transcripts.get(address); if (!prev) { view.transcripts.set(address, { raw: '', turns: [], updatedAt: '', error: null, loading: true }); cx.notify(); }
  cx.spawn(async (cx) => {
    let changed = forceScroll, shouldNotify = forceScroll || !prev;
    const isStale = () => readSeq.get(address) !== seq || Boolean(initGen && !isTargetGenerationCurrent(view.nativeData, address, initGen)) || Boolean(liveGuard && !liveGuard.isCurrent(initGen));
    try {
      const gn = await tryGilddChatRead(address);
      const res = gn.ok && typeof gn.data?.rawScreen === 'string' ? { code: 0, stdout: gn.data.rawScreen, stderr: '' } : await hc(['read', '--lines', '140', address]);
      if (isStale()) return;
      const raw = res.stdout || '', cur = view.ownTarget?.() || getCurrentTarget(), curProv = cur?.address === address ? detectProvider(cur) : '';
      if (curProv && syncTargetGeneration(view.nativeData, address, cur, curProv, view.nativeTurnLimits, view.transcripts).changed) { pendingForce.add(address); shouldNotify = true; return; }
      if (res.code === 0 && curProv && syncReconciledStatus(cur, { provider: curProv, rawScreen: raw, nativeState: view.nativeData.get(address) || null, shared, setShared })) shouldNotify = true;
      if (shouldSkipNoopTranscript({ resCode: res.code, raw, prev, forceScroll })) { if (curProv && curProv !== 'generic' && shouldRetryOutpacedNative(view, address, raw, view.nativeData.get(address))) view.refreshNative(cx, cur, forceScroll, true); return; }
      shouldNotify = true;
      const turns = res.code === 0 ? parseScreenTranscript(raw) : (prev?.turns || []);
      if (res.code === 0) ensureTurnImages(view, cx, turns, address);
      view.transcripts.set(address, { raw, turns, updatedAt: nowHHMM(), error: res.code === 0 ? null : (res.stderr || `hc read exited with ${res.code}`).trim(), loading: false });
      if (res.code === 0 && curProv && curProv !== 'generic' && view.nativeData.has(address)) mergeCompatibleNative(view.nativeData, address, cur, curProv, (p) => mergeProviderState(curProv, p, raw, collectLiveChildren(address, liveTerms()).map((tm) => describeSubTerminal(tm, cur))), view.nativeTurnLimits);
      if (raw !== prev?.raw || forceScroll) { if (raw !== prev?.raw) changed = true; if (curProv && curProv !== 'generic') view.refreshNative(cx, cur, forceScroll, true); }
    } catch (err) {
      if (isStale()) return;
      shouldNotify = true;
      view.transcripts.set(address, { raw: prev?.raw || '', turns: prev?.turns || [], updatedAt: nowHHMM(), error: String(err?.message || err), loading: false });
    } finally {
      if (releaseReadOwner(view.nativeData, reading, address, readOwnerId) && view.readingAddr === address) view.readingAddr = null;
      if (shouldNotify && !isStale()) cx.notify();
      if (changed && !isStale() && (view.ownTarget?.() || getCurrentTarget())?.address === address) view.scrollToBottom(cx, forceScroll);
      if (pendingForce.delete(address) && (!liveGuard || liveGuard.isCurrent(initGen) || liveGuard.hasLive())) runTranscriptRefresh(view, cx, address, true);
    }
  });
};
