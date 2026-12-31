import { openHistory, renderHistory, watchHistory } from './ui/history.js';
import { openPreview } from './ui/preview.js';
import * as fs from 'fs/promises';
import { WebSocket } from 'websocket';
import { View, div } from 'gpui-kit';
import { InputState, ScrollHandle, TextareaState, v_flex } from 'gpui-base';
import { agents, appHome, checking, closeOverlay, exec, focused, hc, knownAgents, layout, machines, nextCommand, notify, openOverlay, panes, props, readTextFile, run, setShared, shared, settings, spaces, terminals, theme, watchFolder, window as appWindow, writeTextFile } from 'herdr';
import { isInteractionLocked, resolveActivePrompt } from './lib/answer-state.js';
import { ARTIFACT_KEY, DORI_HC_KEY, RV_KEY_LOCK_KEY, SIDEBAR_PANEL_KEY, TARGET_KEY, TARGET_SET_AT_KEY, buildChannelItems, findNode, isExplicitTargetFresh, markExplicitTarget, resolveActiveTarget, resolveTargetMachine } from './lib/channels.js';
import { pasteClipboardImage } from './lib/clipboard.js';
import { appendAttachments, runSendMessage } from './lib/composer-actions.js';
import { clearDrag } from './lib/drag-reorder.js';
import { activeSpace, applyTargetView, getCurrentTarget, getGlobalViewMode, isHidden, publishSessionArtifacts, runLoadArtifact, runNativeRefresh, runRoomRefresh, runStartArtifactSync, runTranscriptRefresh, selectSpaceByIndex, selectTabByIndex, setExplicitView, setGlobalViewMode, stepAgentTarget, stepSpaceTarget, stepTabTarget, tickTopSync, toggleExclusiveView } from './lib/controller.js';
import { runInitDori } from './lib/dori-client.js';
import { startGilddBridge, stopGilddBridge } from './lib/gildd-bridge.js';
import { GILDD_THEME_KEY } from './lib/gildd-client.js';
import { hydrateUserAvatar } from './lib/user-avatar.js';
import { hydrateAttributionStore } from './lib/gonow-attribution.js';
import { enrichDoriHcTarget } from './lib/dori-hc-sessions.js';
import { DORI_INFO_KEY, makeDoriTarget } from './lib/dori-state.js';
import { collectDoriManagedAddresses } from './lib/dori-visibility.js';
import { updateActiveDraft } from './lib/draft-sync.js';
import { HERDR_SNAP_CACHE, clearHerdrSnapPending, emitFeedPulse, getHerdrSnapSWR, initChatViewDefaults, invalidateHerdrSnap, openSessionArtifactModal, openSessionArtifactViewer, openSessionImageViewer, releaseChatViewResources, resolveRoomViewContext, syncFeedOnRender, toggleReportsFilter } from './lib/feed-sync.js';
import { confirmSlashSel, moveSlashSel, runSlashInsert, runSlashRefresh, runSlashSend, toggleSlashMenu } from './lib/slash-actions.js';
import { initImageViewer } from './lib/image-zoom.js';
import { initLauncherState, hydrateDefaultAgent, hydrateSpaceFolders } from './lib/launcher.js';
import { startAutoUpdateLoop } from './lib/auto-update.js';
import { hydratePersonas } from './lib/personas.js';
import { roomSentKey } from './lib/project-room.js';
import { openPersonaEditor } from './lib/room-actions.js';
import { clearRightDrawerIfMatches, isRightPanelOpen, openRightPanel } from './lib/right-drawer.js';
import { hydratePins } from './lib/pins.js';
import { buildComposerMenuState, refreshFileCatalog, resetComposerDraftMentions, toggleComposerMentionCmd } from './lib/file-mention-actions.js';
import { hydrateSidebarState } from './lib/sidebar-archive.js';
import { syncMeasuredWidth } from './lib/sidebar-groups.js';
import { hasFeedSplits, resetFeedSplits } from './lib/split-layout.js';
import { cancelTabDrag, dockTabToSidePanel, getSidePanelDrag, resolveSidePanelFeedTarget, updateTabDragMove } from './lib/side-panel-tab.js';
import { emitWorkspaceSync, stopWorkspaceWatcher } from './lib/workspace-sync.js';
import { FileCatalog, detectFileMention } from './lib/file-mentions.js';
import { ImageCacheManager } from './lib/media.js';
import { openContextMenu, openMoveDialog } from './lib/move-to.js';
import { memoDetectPendingPrompt } from './lib/perf-memo.js';
import { shouldForcePostTurnProbe } from './lib/turn-render-cache.js';
import { detectPendingPrompt } from './lib/prompt-detect.js';
import { hydrateVerboseMode, readSettingsState, saveAppearanceCAS, syncAppearanceShared } from './lib/settings-store.js';
import { SlashCatalog, detectSlashQuery, resolveCursorOffset, slashCacheKey } from './lib/slash.js';
import { SHORTCUTS_KEY, applyComposerKeyBindings, defaultShortcutMap, hydrateChatShortcuts, syncComposerShortcuts } from './lib/shortcuts.js';
import { GLASS_MODE_KEY, applyGlassTheme } from './lib/glass-mode.js';
import { resolveActiveTheme } from './lib/theme-tokens.js';
import { nextStickyAfterWheel, shouldFollowBottom } from './lib/transcript.js';
import { VOICE_CALL_KEY } from './lib/voice-call.js';
import { startOrToggleCallMode, syncVoiceCallOnTargetSwitch, triggerSmartVoiceDictate } from './lib/voice-call-actions.js';
import { renderActiveCallBanner, voiceCallDeps } from './ui/voice-call-bar.js';
import { detectProvider, probeSlashCommands } from './providers/index.js';
import { composerNeedsLayoutNotify, renderComposer, syncComposerAutoGrow } from './ui/composer.js';
import { initKeySettings } from './ui/keys-settings.js';
import { initArtifactSidebar, renderRightSidebar } from './ui/right-sidebar.js';
import { renderRightDrawerOverlay } from './ui/right-drawer-overlay.js';
import { initAnswerInput, renderAnswerCard, shouldRenderComposer, syncAnswerCardOnScroll } from './ui/answer-card.js';
import { renderDoriSourceBar } from './ui/dori-bar.js';
import { renderFeedHeader, renderFeedTitleBar } from './ui/feedbar.js';
import { renderGuestSpeakerBar } from './ui/guest-speaker-bar.js';
import { renderStatusInspector } from './ui/inspector.js';
import { renderLauncherOverlay } from './ui/launcher.js';
import { initMachinesPage, renderMachinesOverlay } from './ui/machines-page.js';
import { buildFeedChildren } from './ui/messages.js';
import { initPersonaEditor, releasePersonaEditor, renderPersonaEditorOverlay } from './ui/persona-editor.js';
import { initSidebarControls, renderSidebar } from './ui/sidebar.js';
import { renderSlashOverlay } from './ui/slash-menu.js';
import { renderPaneHeader, renderThreadBar } from './ui/threadbar.js';
import { renderSwitcher, renderTopBar } from './ui/topbar.js';
import { ensureTopBarVisible, initBrowserInputs, initRemoteView, isToastOverlayProps, maybeSuppressToast, releaseRemoteView, renderArtifactViewer, renderChatToast, renderFeedArtifactDepth, renderFeedMainPanel, renderImageViewer, renderRemoteView, setMainPanelFullscreen, toggleFullscreenPanel } from './ui/viewers.js';
import { renderFeedRootShell, renderFeedSideDropOverlay } from './ui/side-panel-drop.js';
import { markRenderStage, runSafely, safeRender, slimOversizedSharedOnce } from './lib/error-logger.js';

export default class Chat extends View {
  init(_props, cx) {
    const p = props(); if (isToastOverlayProps(p)) { maybeSuppressToast(p); return; }
    initChatViewDefaults(this, p, ScrollHandle); this.imgCache = new ImageCacheManager({ exec, fs, appHome, checking }); this.slashCatalog = new SlashCatalog(); this.fileCatalog = new FileCatalog();
    const role = p?.role; if ((role === 'switcher' || role === 'top') && !checking()) this.loadSettings(cx);
    if (role === 'top' && !checking()) { hydrateDefaultAgent({ appHome, readTextFile, setShared, checking }); hydrateSpaceFolders({ appHome, readTextFile, setShared, checking }); hydratePins({ appHome, readTextFile, setShared, checking }); hydratePersonas({ appHome, readTextFile, setShared, checking }); hydrateAttributionStore({ appHome, readTextFile, setShared, checking }); startAutoUpdateLoop(this, cx, { exec, appHome, readTextFile, shared, setShared, run, notify, checking, visible: () => appWindow()?.visible, isWin: appWindow()?.platform === 'windows' }); hydrateSidebarState({ appHome, readTextFile, setShared, shared, checking }); hydrateVerboseMode(); hydrateUserAvatar(cx, { exec, appHome, shared, setShared, checking }); startGilddBridge(this, cx, { appHome, readTextFile, writeTextFile, run, setShared, shared, checking, visible: () => appWindow()?.visible, wsConnectFn: (u, o) => WebSocket.connect(u, o) }); this.initDori(cx); this.startNavLoop(cx); this.startSyncLoop(cx); }
    if (role === 'sidebar') initSidebarControls(this, cx, { InputState });
    else if (role === 'switcher') initKeySettings(this, cx, { InputState, checking });
    else if (role === 'artifact-viewer' && !checking()) this.loadArtifact(cx);
    else if (role === 'image-viewer') initImageViewer(this, cx, props(), { appHome, exec, readTextFile, checking });
    else if (role === 'artifact-sidebar' || role === 'right-drawer') initArtifactSidebar(this, cx, { InputState, ScrollHandle, checking });
    else if (role === 'slash-picker') this.initSlashOverlay(cx);
    else if (role === 'launcher') initLauncherState(this, cx, props(), { InputState, knownAgents, checking, appHome, readTextFile, setShared, shared, spaces, panes, terminals });
    else if (role === 'machines' || role === 'remote-view') role === 'machines' ? initMachinesPage(this, cx, { exec, checking, readTextFile }) : initRemoteView(this, cx, props());
    else if (role === 'persona-editor') initPersonaEditor(this, cx, props(), { InputState, shared });
    else if (!role || role === 'feed' || role === 'side-panel-feed') this.initFeed(cx);
  }

  initDori(cx) { runInitDori(cx, { machinesList: machines(), depsAddrList: [...agents().map((a) => a?.address), ...terminals().map((t) => t?.address)], appHome, readTextFile, exec, hc, checking, shared, setShared }, this); }

  ownTarget() { if (props()?.role === 'side-panel-feed') { const allP = panes(), allA = agents(), live = terminals().filter((tm) => tm.state === 'live'), dori = shared(DORI_INFO_KEY); return resolveSidePanelFeedTarget({ shared, allSpaces: spaces(), allPanes: allP, allAgents: allA, liveTerminals: live, doriInfo: dori, doriHcData: shared(DORI_HC_KEY) || null, makeDoriTarget, resolveRoomForAddr: (a) => resolveRoomForAddr(a, allP, allA, live), enrichDoriHcTarget })?.target || null; } return getCurrentTarget(); }

  initFeed(cx) {
    this._isSidePanel = props()?.role === 'side-panel-feed';
    const own = () => this.ownTarget();
    this.answerFocus = cx.focus_handle(); this.depthFocus = cx.focus_handle(); this.artifactSidebarFocus = cx.focus_handle(); initAnswerInput(this, cx, { InputState, getTarget: own }); initBrowserInputs(this, InputState);
    this.ta = TextareaState.new({ placeholder: '메시지 입력…   @ 파일   / · $ 스킬/명령어' });
    this.ta.set_auto_grow(1, 4); this.ta.set_soft_wrap(true);
    this.ta.on('change', (_e, cx) => {
      if (this.syncingDraft) return;
      const prev = this.draft || '', next = this.ta.value(), addr = this.lastAddr || own()?.address || '';
      this.draft = next; this._draftDirty = true; if (addr) this.draftsByAddr?.set?.(addr, next); resetComposerDraftMentions(this); if (!next && this.composerExpanded) { this.composerExpanded = false; syncComposerAutoGrow(this); }
      const cur = resolveCursorOffset(this.ta, next), hasTrigger = /(?:^|\s)[/@$#]/.test(next) || /(?:^|\s)[/@$#]/.test(prev) || this.slashManualOpen || this.fileManualOpen || this.personaMentionManualOpen;
      if (hasTrigger) { const tgt = own(); if (detectSlashQuery(next, false, null, cur).open) this.refreshSlash(cx, tgt, false); else if (!tgt?.isRoom && !tgt?.isDori && detectFileMention(next, false, null, cur).open) refreshFileCatalog(this, cx, tgt, activeSpace()?.folder || '', false); }
      if (!this._draftFlushArmed && cx?.timer?.after) { this._draftFlushArmed = true; cx.timer.after(300, () => { this._draftFlushArmed = false; if (this._draftDirty) updateActiveDraft(this, this.lastAddr || own()?.address || '', this.draft, { setShared }); }); }
      if (hasTrigger || composerNeedsLayoutNotify(prev, next)) cx.notify();
    });
    this.ta.on('focus', (_e, cx) => { this.inputFocused = true; this.scrollToBottom(cx, true); syncComposerShortcuts(this, cx, shared, { isMac: appWindow()?.platform === 'macos' }); cx.notify(); });
    this.ta.on('blur', (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.ta.on('paste_other', (_e, cx) => pasteClipboardImage(this, cx, { appHome, checking, exec, fs, notify, shared, getTargetAddress: () => own()?.address || shared(TARGET_KEY) || '' }));
    if (checking()) return;
    if (!this._isSidePanel) { ensureTopBarVisible({ view: this }); const curTree = layout(); if (hasFeedSplits(curTree)) { const flat = resetFeedSplits(curTree); if (flat) run('layout.set', { layout: flat }); } }
    hydrateChatShortcuts(this, cx, { appHome, checking, exec, fs, readTextFile, setShared, shared, watchFolder, writeTextFile, isMac: () => appWindow()?.platform === 'macos' });
    hydratePins({ appHome, readTextFile, setShared, checking }); hydratePersonas({ appHome, readTextFile, setShared, checking }); hydrateVerboseMode(); if (!this._isSidePanel) { this.initDori(cx); this.startFeedLoop(cx); } this.startPolling(cx);
    const target = own();
    if (target?.address) { this.refreshTranscript(cx, target.address, true); this.refreshSlash(cx, target, false); }
  }

  initSlashOverlay(cx) { this.slashFilterInput = InputState.new({ placeholder: '커맨드 검색…' }); this.slashFilterInput.on('change', (_e, cx) => { this.slashFilter = this.slashFilterInput.value(); cx.notify(); }); if (!checking()) this.loadSlashOverlay(cx, false); }
  loadSlashOverlay(cx, force = false) { const p = props() || {}, target = { address: p.address, cwd: p.cwd || '', machine: p.machine || null }, provider = String(p.provider || 'generic'); this.slashOverlayLoading = true; cx.spawn(async (cx) => { try { this.slashOverlayList = await this.slashCatalog.load(slashCacheKey(target, provider), () => probeSlashCommands(target, provider), force); } finally { this.slashOverlayLoading = false; cx.notify(); } }); }
  loadSettings(cx) { cx.spawn(async (cx) => { const s = await readSettingsState().catch(() => null); if (s) { this.person = s.person; this.personLoaded = true; syncAppearanceShared(s.person); } cx.notify(); }); }
  saveAppearance(mode, cx) { cx.spawn(async (cx) => { const n = await saveAppearanceCAS(mode); if (n) { this.person = n; this.personLoaded = true; } cx.notify(); }); }
  loadArtifact(cx, artOverride = null, force = false) { runLoadArtifact(this, cx, artOverride, props(), force); }
  async close() { if (this._mainPanelFull) setMainPanelFullscreen(this, false, null); clearHerdrSnapPending(HERDR_SNAP_CACHE); if (props()?.role === 'right-drawer') clearRightDrawerIfMatches(props()?.overlay, { shared, setShared }); if (props()?.role === 'remote-view') releaseRemoteView(this); stopGilddBridge(this); stopWorkspaceWatcher(this); this.sidebarSearchInput?.release?.(); releaseChatViewResources(this, releasePersonaEditor); }
  isConfirming(key) { return Boolean(this.confirmClose && this.confirmClose.key === key && Date.now() < this.confirmClose.expiresAt); }
  requestClose(key, actionFn, cx) { if (this.isConfirming(key)) { this.confirmClose = null; actionFn(); cx.notify(); return; } this.confirmClose = { key, expiresAt: Date.now() + 4000 }; cx.notify(); if (!checking()) cx.timer.after(4100, (cx) => { if (this.confirmClose?.key === key && Date.now() >= this.confirmClose.expiresAt) { this.confirmClose = null; cx.notify(); } }); }
  focusComposer(cx, force = false) { if (!force && isInteractionLocked(this.answerDrafts, this.ownTarget()?.address)) return; this.ta?.focus(); cx?.timer?.after(60, () => { if (force || !isInteractionLocked(this.answerDrafts, this.ownTarget()?.address)) this.ta?.focus(); }); }
  scrollToBottom(cx, force = false) { if (!force && isInteractionLocked(this.answerDrafts, this.lastAddr)) { this.hasUnseenBelow = true; return; } if (!shouldFollowBottom(this.stickToBottom, force)) { this.hasUnseenBelow = true; return; } this.stickToBottom = true; this.hasUnseenBelow = false; syncAnswerCardOnScroll(this.answerDrafts?.get?.(this.lastAddr), { stickToBottom: true, inputFocused: this.answerInputFocused, view: this }); const snap = () => { if (this.bottomIndex >= 0) this.scroll.scroll_to_item(this.bottomIndex); }; snap(); cx?.timer?.after(30, snap); cx?.timer?.after(140, snap); cx?.timer?.after(350, snap); }
  refreshNative(cx, target, forceScroll = false, force = false) { runNativeRefresh(this, cx, target, forceScroll, force); }
  refreshTranscript(cx, address, forceScroll = false) { runTranscriptRefresh(this, cx, address, forceScroll); }
  refreshSlash(cx, target, force = false) { runSlashRefresh(this, cx, target, force); }
  insertSlashCommand(name, cx) { runSlashInsert(this, name, cx, this.ownTarget()?.address || ''); } sendSlashCommand(name, cx, trigger = '/') { runSlashSend(this, name, this.ownTarget(), cx, trigger); }
  toggleSlashMenu(cx) { toggleSlashMenu(this, this.ownTarget(), cx); } closeSlashMenu(cx) { this.slashManualOpen = false; this.slashDismissedAt = this.draft; cx.notify(); }
  moveSlashSel(delta, cx) { moveSlashSel(this, this.ownTarget(), delta, cx); } confirmSlashSel(cx, runNow) { confirmSlashSel(this, this.ownTarget(), cx, runNow); }
  setViewMode(mode, cx) { setExplicitView(this, mode, cx); } toggleChatTerminal(cx) { toggleExclusiveView(this, cx); } stepAgent(cx, delta) { stepAgentTarget(this, cx, delta); } stepSpace(cx, delta) { stepSpaceTarget(this, cx, delta); } selectSpaceNum(cx, n) { selectSpaceByIndex(this, cx, n); } stepTab(cx, delta) { stepTabTarget(this, cx, delta); } selectTabNum(cx, n) { selectTabByIndex(this, cx, n); }
  openMoveTo(cx, target = null) { openMoveDialog(target || this.ownTarget(), cx, { appHome, checking, openOverlay, readTextFile, notify }); } openMenu(kind, targetObj, cx) { openContextMenu(kind, targetObj, cx, { appHome, checking, openOverlay, readTextFile }); }
  openImageViewer(entry, ref) { openSessionImageViewer(entry, ref, this.ownTarget()?.address); } openArtifactViewer(art) { openSessionArtifactViewer(art, this.ownTarget()?.address); } openArtifactModal(art) { openSessionArtifactModal(art, this.ownTarget()?.address); } startArtifactSync(cx) { runStartArtifactSync(this, cx); }

  selectItem(item, openTerminal, cx) { invalidateHerdrSnap(HERDR_SNAP_CACHE); runSafely('selectItem', props()?.role || 'sidebar', cx, () => {
    setShared(TARGET_KEY, item.address); markExplicitTarget(item.address, setShared);
    if (item.isDori || item.isRoom) { applyTargetView(this, item, cx); return; }
    if (openTerminal) { if (item.isSubAgent) { run('terminal.peek', { terminal: item.address }); return; } setGlobalViewMode('terminal', cx); }
    if (item.spaceId) run('space.select', { id: item.spaceId }); if (item.tabId) run('tab.select', { id: item.tabId });
    if (item.paneId && !openTerminal) run('pane.focus', { pane: item.paneId });
    applyTargetView(this, item, cx);
  }); }
  startNavLoop(cx) { cx.spawn(async (cx) => {
    for (;;) {
      const cmd = await nextCommand(); if (!cmd) break;
      runSafely(`nav:${cmd}`, 'top', cx, () => {
        if (shared(RV_KEY_LOCK_KEY) && !(cmd === 'space-prev' || cmd === 'space-next' || /^space-[1-9]$/.test(cmd) || cmd === 'refresh')) return; const rpDeps = { shared, setShared, run, openOverlay, closeOverlay, layout };
        const nav = { history: openHistory, 'agent-prev': () => this.stepAgent(cx, -1), 'agent-next': () => this.stepAgent(cx, 1), 'space-prev': () => this.stepSpace(cx, -1), 'space-next': () => this.stepSpace(cx, 1), 'tab-prev': () => this.stepTab(cx, -1), 'tab-next': () => this.stepTab(cx, 1), 'toggle-thread': () => this.toggleChatTerminal(cx), 'move-to': () => this.openMoveTo(cx), 'open-git': () => openRightPanel('git', rpDeps), 'open-dag': () => openRightPanel('dag', rpDeps), 'open-overview': () => openRightPanel('overview', rpDeps), 'open-members': () => openRightPanel('members', rpDeps), 'open-persona-editor': () => { const cur = getCurrentTarget(), allSp = spaces(), sp = activeSpace(), rc = resolveRoomViewContext({ channel: sp, activeTarget: cur, allSpaces: allSp, allPanes: panes(), allAgents: agents(), liveTerminals: terminals().filter((tm) => tm.state === 'live') }), s = (cur && !cur.isRoom && !cur.isDori) ? cur : rc.roomSessions[0]; if (s) openPersonaEditor(s, rc.personaMap.get(s.address) || rc.activePersona, { openOverlay }); } };
        const tm = /^tab-([1-9])$/.exec(cmd), sm = /^space-([1-9])$/.exec(cmd); if (tm) this.selectTabNum(cx, Number(tm[1])); else if (sm) this.selectSpaceNum(cx, Number(sm[1])); else if (nav[cmd]) nav[cmd](); else if (cmd === 'refresh' || cmd === 'focus-input' || cmd === 'focus') emitFeedPulse(getCurrentTarget()?.address || '', { focus: cmd !== 'refresh' });
      });
      cx.notify();
    }
  }); }

  startSyncLoop(cx) { watchHistory(cx); slimOversizedSharedOnce(cx); cx.timer.every(1500, (cx) => runSafely('sync-tick', 'top', cx, () => { const sw = tickTopSync(this, cx, { visible: appWindow()?.visible }); if (sw) syncVoiceCallOnTargetSwitch(this, sw, sw.isDori || sw.isRoom ? 'generic' : detectProvider(sw), cx, voiceCallDeps()); })); }

  startFeedLoop(cx) { cx.spawn(async (cx) => {
    for (;;) {
      const cmd = await nextCommand(); if (!cmd) break;
      runSafely(`feed-cmd:${cmd}`, 'feed', cx, () => {
        if (shared(RV_KEY_LOCK_KEY) && cmd !== 'refresh') return; if (cmd === 'focus' || cmd === 'focus-input') this.focusComposer(cx);
        else if (cmd === 'preview') openPreview(this, cx);
        else if (cmd === 'voice-toggle') { const cur = this.ownTarget(); triggerSmartVoiceDictate(this, cur, cur?.isDori || cur?.isRoom ? 'generic' : detectProvider(cur), cx, voiceCallDeps()); }
        else if (cmd === 'voice-call') { const cur = this.ownTarget(); startOrToggleCallMode(this, cur, cur?.isDori || cur?.isRoom ? 'generic' : detectProvider(cur), cx, voiceCallDeps()); }
        else if (cmd === 'move-to') this.openMoveTo(cx);
        else if (cmd === 'toggle-reports') toggleReportsFilter(this, this.ownTarget());
        else if (cmd === 'open-mention') toggleComposerMentionCmd(this, this.ownTarget(), cx);
        else if (cmd === 'refresh') { const cur = this.ownTarget(); if (cur?.address) { this.refreshTranscript(cx, cur.address, true); this.refreshNative(cx, cur, true, true); this.refreshSlash(cx, cur, true); } }
      });
      cx.notify();
    }
  }); }

  refreshRoom(cx, force = false) {
    const target = this.ownTarget(), allSp = spaces(), sp = (target?.spaceId && allSp.find((s) => s.id === target.spaceId)) || activeSpace();
    if (!sp) return;
    const { roomSessions } = resolveRoomViewContext({ channel: sp, activeTarget: target, allSpaces: allSp, allPanes: panes(), allAgents: agents(), liveTerminals: terminals().filter((tm) => tm.state === 'live') });
    runRoomRefresh(this, cx, roomSessions, force);
  }

  startPolling(cx) {
    cx.timer.every(1500, (cx) => runSafely('poll-tick', 'feed', cx, () => {
      if (checking() || appWindow()?.visible === false || (this._isSidePanel ? isHidden('artifact-pane') : (isHidden('feed') || getGlobalViewMode() === 'terminal'))) return;
      syncComposerShortcuts(this, cx, shared, { isMac: appWindow()?.platform === 'macos' });
      const target = this.ownTarget(); if (!target?.address) return;
      const key = `${target.address}:${target.seq ?? ''}:${target.status ?? ''}:${target.statusTitle || target.title || ''}`, switched = target.address !== this.lastAddr;
      const finishedEdge = shouldForcePostTurnProbe(switched ? '' : (this.lastPolledStatus || ''), target.status);
      this.lastPolledStatus = target.status || '';
      if (finishedEdge) { this.forceRefreshUntil = Math.max(this.forceRefreshUntil || 0, Date.now() + 2500); emitWorkspaceSync({ cwd: target.cwd || '', address: target.address, reason: 'turn-done', setShared, shared }); }
      const activeStream = target.status === 'working' || Date.now() < this.forceRefreshUntil, splitActive = getGlobalViewMode() === 'split', readDue = (Date.now() - (this.lastReadAt || 0)) >= (activeStream || splitActive ? 1400 : 2800);
      if (target.isRoom) { if (switched) { this.lastAddr = target.address; this.stickToBottom = true; if (!this._isSidePanel) publishSessionArtifacts(target, null, { loading: false, guardCurrent: true }); } this.refreshRoom(cx, switched); return; }
      if (target.isDori) { if (switched || (Date.now() - this.lastDoriPollAt) >= 2500) { this.lastAddr = target.address; this.lastDoriPollAt = Date.now(); this.refreshTranscript(cx, target.address, switched); } return; }
      const spId = activeSpace()?.id || '';
      if (!this._isSidePanel && spId && spId !== this._dutyWarmSpace) { this._dutyWarmSpace = spId; this.refreshRoom(cx, false); }
      if (switched || finishedEdge || key !== this.lastPollKey || activeStream || readDue || !this.transcripts.has(target.address)) { this.lastAddr = target.address; this.lastPollKey = key; this.lastReadAt = Date.now(); if (switched && !this._isSidePanel) publishSessionArtifacts(target, this.nativeData.get(target.address), { loading: detectProvider(target) !== 'generic' && !this.nativeData.has(target.address), guardCurrent: true }); this.refreshTranscript(cx, target.address, switched || finishedEdge); }
      if (switched) { this.stickToBottom = true; this.refreshSlash(cx, target, false); }
      if (!(switched || finishedEdge) && detectProvider(target) !== 'generic' && (Date.now() - (this.lastProbeAt.get(target.address) || 0)) >= (activeStream || splitActive ? 1800 : 5000)) this.refreshNative(cx, target, false, false);
    }));
  }

  send(cx) { runSafely('send', 'feed', cx, () => {
    const target = this.ownTarget(), allSp = spaces(), sp = (target?.spaceId && allSp.find((s) => s.id === target.spaceId)) || activeSpace();
    const rc = resolveRoomViewContext({ channel: sp, activeTarget: target, allSpaces: allSp, allPanes: panes(), allAgents: agents(), liveTerminals: terminals().filter((tm) => tm.state === 'live') });
    runSendMessage(this, target, cx, { ...rc, refreshRoom: (nCx, force) => runRoomRefresh(this, nCx, rc.roomSessions, force) }); if (this.composerExpanded) { this.composerExpanded = false; syncComposerAutoGrow(this); }
  }); }

  render(cx) { this._renderCx = cx; const role = props()?.role, baseT = theme(), nowT = Date.now(), tm = Chat._themeMemo; const t = (tm && tm.base === baseT && (nowT - tm.at) < 800) ? tm.val : (Chat._themeMemo = { at: nowT, base: baseT, val: applyGlassTheme(resolveActiveTheme(baseT, shared(GILDD_THEME_KEY)), shared(GLASS_MODE_KEY) ?? (layout()?.window_blur ? 'medium' : 'off')) }).val; return safeRender(this, role, t, () => this.renderRole(cx, role, t), cx); }

  renderRole(cx, role, t) {
    markRenderStage(role, 'dispatch'); if (isToastOverlayProps(props())) return renderChatToast({ t });
    if (role === 'history' || role === 'switcher') return role === 'history' ? renderHistory(this, t) : renderSwitcher({ view: this, t, feedHidden: isHidden('feed') });
    if (role === 'image-viewer' || role === 'remote-view') return role === 'remote-view' ? renderRemoteView({ view: this, t }) : renderImageViewer({ view: this, t });
    if (role === 'artifact-viewer' || role === 'artifact-sidebar' || role === 'right-drawer') return role === 'artifact-viewer' ? renderArtifactViewer({ view: this, t }, false) : (role === 'right-drawer' ? renderRightDrawerOverlay({ view: this, t, cx, art: shared(ARTIFACT_KEY) || null }) : renderRightSidebar({ view: this, t, cx, art: shared(ARTIFACT_KEY) || null }));
    if (role === 'slash-picker' || role === 'launcher') return role === 'slash-picker' ? renderSlashOverlay({ view: this, t }) : renderLauncherOverlay({ view: this, t, cx });
    if (role === 'machines' || role === 'persona-editor') return role === 'machines' ? renderMachinesOverlay({ view: this, t, cx, readTextFile }) : renderPersonaEditorOverlay({ view: this, t });
    if (role === 'top') { markRenderStage(role, 'render-top'); return renderTopBar({ view: this, t, cx }); }
    markRenderStage(role, 'collect-herdr');
    const { snap, doriInfo, doriHcData, hiddenAddrs, chanItems } = getHerdrSnapSWR(HERDR_SNAP_CACHE, cx, { agents, panes, spaces, terminals, machines, shared, doriInfoKey: DORI_INFO_KEY, doriHcKey: DORI_HC_KEY, collectHidden: collectDoriManagedAddresses, buildChan: role === 'sidebar' ? null : buildChannelItems, focused, layoutFn: layout, findNodeFn: findNode, isRightOpenFn: isRightPanelOpen });
    const { allAgents, allPanes, paneCountByTab, allSpaces, liveTerminals, paneMap, channel, machineList } = snap, savedTarget = shared(TARGET_KEY);
    const { tabItems, subItems, allItems } = role === 'sidebar' ? { tabItems: [], subItems: [], allItems: [] } : chanItems;
    markRenderStage(role, 'resolve-target');
    const isSideFeed = role === 'side-panel-feed', sideHit = isSideFeed ? resolveSidePanelFeedTarget({ shared, allSpaces, allPanes, allAgents, liveTerminals, doriInfo, doriHcData, makeDoriTarget, resolveRoomForAddr: null, enrichDoriHcTarget }) : null;
    if (isSideFeed && !sideHit?.target) return v_flex().id('side-feed-empty').size_full().bg(t.background);
    const focTerm = isSideFeed ? '' : (snap.focusedTerm || ''), tmMemo = this._tgtMemo, savedAt = isSideFeed ? null : (tmMemo && tmMemo.saved === savedTarget ? tmMemo.sat : shared(TARGET_SET_AT_KEY));
    const activeTarget = isSideFeed ? sideHit.target : (tmMemo && tmMemo.snap === snap && tmMemo.hid === hiddenAddrs && tmMemo.saved === savedTarget && tmMemo.foc === focTerm && tmMemo.sat === savedAt && tmMemo.dori === doriHcData ? tmMemo.val : (this._tgtMemo = { snap, hid: hiddenAddrs, saved: savedTarget, foc: focTerm, sat: savedAt, dori: doriHcData, val: enrichDoriHcTarget(resolveActiveTarget(channel, allItems, allAgents, paneMap, savedTarget, doriInfo, focTerm, makeDoriTarget, liveTerminals, null, { preferSaved: isExplicitTargetFresh(savedAt, savedTarget), hiddenAddrs }), doriHcData, liveTerminals, doriInfo?.machine || null) }).val);
    const effChan = isSideFeed ? (sideHit.channel || channel) : channel, effTabItems = isSideFeed ? (sideHit.tabItems || tabItems) : tabItems, effSubItems = isSideFeed ? (sideHit.subItems || subItems) : subItems;
    const liteCtx = { view: this, cx, t, snapRef: snap, channel: effChan, allSpaces, allAgents, allPanes, paneMap, paneCountByTab, liveTerminals, machineList, hiddenAddrs, tabItems: effTabItems, subItems: effSubItems, activeTarget, doriInfo, doriHcData, sidebarHidden: Boolean(snap.sidebarHidden), artifactHidden: Boolean(snap.artifactHidden) };
    if (role === 'sidebar') { markRenderStage(role, 'render-sidebar'); return renderSidebar(liteCtx); } if (role === 'thread') return renderThreadBar(liteCtx); if (role === 'pane') return renderPaneHeader(liteCtx);
    if (role === 'statusbar') return renderStatusInspector({ ...liteCtx, target: activeTarget, provider: activeTarget?.isDori || activeTarget?.isRoom ? 'generic' : detectProvider(activeTarget), isTerminalBar: true });
    markRenderStage(role, 'room-ctx'); const roomCtx = resolveRoomViewContext({ view: this, channel: effChan, activeTarget, allSpaces, allPanes, allAgents, liveTerminals, tabItems: effTabItems, doriHcData, doriInfo });
    const baseCtx = { ...liteCtx, ...roomCtx };
    markRenderStage(role, 'sync-feed'); syncFeedOnRender(this, cx, activeTarget);
    const provider = activeTarget?.isDori || activeTarget?.isRoom ? 'generic' : detectProvider(activeTarget), nativeState = activeTarget?.address && !activeTarget?.isDori && !activeTarget?.isRoom ? this.nativeData.get(activeTarget.address) : null;
    const transcript = activeTarget?.address && !activeTarget?.isRoom ? this.transcripts.get(activeTarget.address) : null, usingNativeTurns = Boolean(nativeState?.turns?.length);
    markRenderStage(role, 'menus'); const menus = buildComposerMenuState({ view: this, activeTarget, channel: effChan, provider, nativeState, cx, spaceList: allSpaces, allPanes, allAgents, liveTerminals, roomSessions: roomCtx.roomSessions, personaMap: roomCtx.personaMap, doriInfo, doriHcData });
    const livePrompt = activeTarget?.isDori || activeTarget?.isRoom ? null : memoDetectPendingPrompt(this, { status: activeTarget?.status, nativePrompt: nativeState?.pendingPrompt, rawScreen: transcript?.raw }, detectPendingPrompt);
    const vcNow = Date.now(), vcVal = (this._vcMemo && (vcNow - this._vcMemo.at) < 400) ? this._vcMemo.val : (this._vcMemo = { at: vcNow, val: shared(VOICE_CALL_KEY) }).val;
    const feedCtx = { ...baseCtx, ...menus, voiceCall: vcVal, paneId: isSideFeed ? 'side-panel' : 'feed', target: activeTarget, provider, nativeState, transcript, usingNativeTurns, roomSent: activeTarget?.isRoom ? (this.roomSentBySpace.get(roomSentKey(activeTarget)) || []) : [], turns: usingNativeTurns ? nativeState.turns : (transcript?.turns || []), targetMachine: resolveTargetMachine(activeTarget), canSend: Boolean((this.draft.trim() || this.attachments.some((a) => !a.pending)) && !this.attachments.some((a) => a.pending) && activeTarget && !this.sending), pendingPrompt: resolveActivePrompt(this.answerDrafts, activeTarget?.address, livePrompt, activeTarget?.status) };
    const doriSubBar = !isSideFeed && activeTarget?.isDori ? renderDoriSourceBar(feedCtx) : null, callBanner = !isSideFeed ? renderActiveCallBanner(feedCtx) : null, depthArt = !isSideFeed ? (renderFeedMainPanel({ ...feedCtx, cx }) || renderFeedArtifactDepth({ ...feedCtx, cx })) : null;
    markRenderStage(role, 'build-feed'); const feedChildren = depthArt ? [] : buildFeedChildren(feedCtx);
    markRenderStage(role, 'render-composer'); const composerEl = (depthArt || !shouldRenderComposer(feedCtx.pendingPrompt, this.answerDrafts?.get?.(activeTarget?.address), this)) ? null : renderComposer(feedCtx);
    markRenderStage(role, 'render-inspector'); const inspEl = renderStatusInspector(feedCtx) || div();
    markRenderStage(role, 'render-header'); const hdrEl = isSideFeed ? null : (renderFeedHeader(feedCtx) || div()), titleEl = !isSideFeed && !activeTarget?.isDori ? renderFeedTitleBar(feedCtx) : null, guestBarEl = !isSideFeed && !activeTarget?.isDori && !activeTarget?.isRoom ? renderGuestSpeakerBar({ ...feedCtx, allSpaces }) : null, ansEl = (!depthArt && feedCtx.pendingPrompt) ? renderAnswerCard(feedCtx) : null;
    const sideDrag = !isSideFeed ? getSidePanelDrag({ shared }) : null, sideDropEl = sideDrag ? renderFeedSideDropOverlay({ view: this, drag: sideDrag, t, onDock: (d, nCx) => dockTabToSidePanel(d, { view: this, layout, run, shared, setShared, openOverlay, closeOverlay, cx: nCx, currentMainAddr: activeTarget?.address || '', roomSessions: roomCtx.roomSessions, onSelectMain: (alt) => this.selectItem(alt, false, nCx) }), onCancel: (nCx) => cancelTabDrag(this, { layout, run, shared, setShared, cx: nCx }) }) : null;
    markRenderStage(role, 'assemble-root');
    return renderFeedRootShell({
      view: this, isSideFeed, t, hdrEl, titleEl, guestBarEl, callBanner, doriSubBar, depthArt, feedChildren, ansEl, composerEl, inspEl, sideDropEl, topHidden: Boolean(snap.topHidden), onToggleSidebar: (nCx) => { toggleFullscreenPanel('sidebar'); nCx?.notify?.(); }, onToggleRightPanel: (nCx) => { toggleFullscreenPanel('artifact-pane'); nCx?.notify?.(); },
      onResize: (sz, nCx) => { syncMeasuredWidth(this, 'feedWidth', sz?.width, settings()?.zoom, nCx); if (syncMeasuredWidth(this, 'feedHeight', sz?.height, settings()?.zoom, nCx)) syncComposerAutoGrow(this); }, onDrop: (e, nCx) => { if (e?.paths?.length) appendAttachments(this, e.paths, nCx); },
      onMouseMove: (ev, nCx) => { if (!isSideFeed) updateTabDragMove(this, ev, { layout, run, shared, setShared, cx: nCx }); }, onMouseUp: (_e, nCx) => { clearDrag(this, nCx); if (!isSideFeed) cancelTabDrag(this, { layout, run, shared, setShared, cx: nCx }); },
      onScrollSize: (s, nCx) => { const room = Math.round(s.height / (settings()?.zoom || 1)); if (room !== this.videoRoom) { this.videoRoom = room; nCx.notify(); } },
      onWheel: (e, nCx) => { const off = this.scroll?.offset?.(), vp = this.scroll?.viewport_size?.(), cs = this.scroll?.content_size?.(), next = nextStickyAfterWheel(this.stickToBottom, e.delta.y, off?.y ?? 0, vp?.height ?? 0, cs?.height ?? 0); if (next !== this.stickToBottom) { this.stickToBottom = next; if (next) this.hasUnseenBelow = false; syncAnswerCardOnScroll(this.answerDrafts?.get?.(activeTarget?.address), { stickToBottom: next, inputFocused: this.answerInputFocused, view: this }); nCx.notify(); } },
    });
  }
}
