import { div, image } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, checking, closeOverlay, exec, notify, openOverlay, props, setShared, settings, window as appWindow } from 'herdr';
import * as fs from 'fs/promises';
import { RV_KEY_LOCK_KEY } from '../lib/channels.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { eventLocalPoint } from '../lib/image-zoom.js';
import { RV_KEYLOCK_CTX, attachRemoteKeyLockActions, bindRemoteKeyLock, diffModifierEvents, swapViewerMods } from '../lib/remote-keylock.js';
import { cleanupRemoteFiles, computeContainRect, mapCanvasPointToNorm } from '../lib/remote-view.js';
import { mapGpuiKeyEventToRemoteInput } from '../lib/remote-stream.js';
import { isSpaceSwitchKey, mapGpuiKeyToStreamEvent, mapGpuiWheelDelta, sendMainStreamMsg, startMainStreamSession, stopMainStreamSession } from '../lib/remote-main-stream.js';
import { captureNextRemoteFrame, dispatchFallbackInput, runTargetIme, startSnapshotFallback } from '../lib/remote-view-fallback.js';
import { modalHeader, uiIcon, uiSpinner, withChild } from './primitives.js';
import { openMainRemoteView } from './feed-main-panel.js';
import { buildRemoteViewActions, renderFullscreenEdgeHandles, renderRvFooter, renderRvFullscreenHud, rvPillBtn } from './remote-view-bar.js';
import { renderRemoteViewGateCard, runRemoteSetupAction } from './remote-view-gate.js';

export { captureNextRemoteFrame };

const uiScale = () => { const z = Number(settings()?.zoom); return z > 0 && Number.isFinite(z) ? z : 1; };
export const openRemoteViewOverlay = ({ machine = null, label = '' } = {}) => openOverlay({ mod: 'chat-layout', props: { role: 'remote-view', machine: machine || null, label: label || machine || 'This machine' }, kind: 'dialog', width: 1160, height: 780 });

const EMPTY_MODS = { control: false, shift: false, alt: false, platform: false };
const releaseRemoteKeys = (view) => { if (!view) return; view._rvMods = { ...EMPTY_MODS }; sendMainStreamMsg(view, { t: 'key', releaseAll: true }); };
const setKeyLock = (view, next, cx = null) => {
  if (!view) return;
  const on = Boolean(next); view.rvKeyLock = on;
  if (on) { if (!view.rvControlOn) view.rvControlOn = true; view._rvManualCtrlOff = false; view.rvFocus?.focus?.(); if (cx) bindRemoteKeyLock(cx); }
  else releaseRemoteKeys(view);
  setShared(RV_KEY_LOCK_KEY, Boolean(on && view.rvControlOn)); sendMainStreamMsg(view, { t: 'keylock', locked: on }); cx?.notify?.();
};

const startLiveStream = (view, cx, tok) => {
  if (view.rvClosed || view._rvToken !== tok || checking()) return;
  startMainStreamSession(view, cx, {
    exec, appHomePath: appHome(), machine: view.rvMachine,
    maxWidth: view.rvMaxWidth || 1920, outFps: view.rvOutFps || 60, bitrateKbps: (view.rvMaxWidth || 1920) >= 2400 ? 18000 : 14000,
    isWindowActive: () => appWindow()?.active !== false,
    onFallback: () => startSnapshotFallback(view, cx, tok),
  });
};

export const initRemoteView = (view, cx, p = {}, { fromRender = false } = {}) => {
  stopMainStreamSession(view);
  view._rvTimer?.cancel?.(); view._rvInitTimer?.cancel?.(); view._rvFitTimer?.cancel?.();
  const tok = (view._rvToken = (view._rvToken || 0) + 1);
  Object.assign(view, {
    rvMachine: p.machine || null, rvLabel: String(p.label || p.machine || 'This machine'),
    rvControlOn: false, _rvManualCtrlOff: false, rvLive: true, rvIntervalMs: 700, rvMaxWidth: 1920, rvQuality: 86, rvOutFps: 60,
    rvDisplayId: '', rvDisplays: [], rvFrameRel: '', rvPrevFrameRel: '', rvBackFrameRel: '', rvAnchorFrame: null, rvRecentFrames: [], _rvFrameHist: [], _rvFrameOrd: 0, rvHash: '', rvImgW: 0, rvImgH: 0, rvFps: 0, rvStreamMode: false, rvPermMissing: false,
    rvCanFitViewport: false, rvFitViewport: Boolean(p.machine), rvHasAudio: false, rvAudioOn: true, rvFsHudShow: false, rvKeyLock: false, rvSwapCmdCtrl: false, _rvSwapUserSet: false, _rvMods: { ...EMPTY_MODS },
    rvCanvasW: 1120, rvCanvasH: 660, rvBusy: false, rvClosed: false, rvError: '', rvCode: '', rvInputStatus: '', rvLatencyMs: 0, rvLastAt: 0,
    rvFiles: [], rvClickMark: null, rvIme: null,
  });
  setShared(RV_KEY_LOCK_KEY, false);
  view._rvSetKeyLock = (on, ncx) => setKeyLock(view, on, ncx);
  view._rvDefaultSwap = (hp) => Boolean(appWindow()?.platform === 'macos' && hp && hp !== 'darwin');
  const startLive = (ncx) => {
    if (view.rvClosed || view._rvToken !== tok) return;
    if (!view.rvFocus) view.rvFocus = ncx.focus_handle?.() || null;
    bindRemoteKeyLock(ncx); view.rvFocus?.focus?.();
    if (!checking()) startLiveStream(view, ncx, tok);
  };
  if (fromRender) { if (!checking() && cx?.timer?.after) view._rvInitTimer = cx.timer.after(0, startLive); return; }
  startLive(cx);
};

export const releaseRemoteView = (view) => {
  if (!view) return;
  view.rvClosed = true; view._rvToken = (view._rvToken || 0) + 1;
  view.rvKeyLock = false; setShared(RV_KEY_LOCK_KEY, false);
  sendMainStreamMsg(view, { t: 'keylock', locked: false }); releaseRemoteKeys(view);
  stopMainStreamSession(view);
  view._rvInitTimer?.cancel?.(); view._rvInitTimer = null;
  view._rvTimer?.cancel?.(); view._rvTimer = null;
  view._rvFitTimer?.cancel?.(); view._rvFitTimer = null;
  view.rvTextInput?.release?.(); view.rvTextInput = null;
  cleanupRemoteFiles(fs, view.rvFiles || []).catch(() => {}); view.rvFiles = [];
};

export const renderRemoteView = ({ view, t, mainPanel = false, isFullscreen = false, onToggleFullscreen = null, onToggleSidebar = null, onToggleRightPanel = null, onCloseMain = null, onPopOut = null }) => {
  const sem = semanticTokens(t), overlayId = mainPanel ? null : props()?.overlay;
  const rect = computeContainRect(view.rvCanvasW, view.rvCanvasH, view.rvImgW, view.rvImgH);
  const resText = view.rvImgW > 0
    ? `${view.rvImgW}×${view.rvImgH}${view.rvStreamMode && view.rvFps ? ` · ${view.rvFps}fps` : ''}${view.rvLatencyMs ? ` · ${view.rvLatencyMs}ms` : ''}`
    : '직결 스트림 연결 중…';
  const closeSelf = (cx) => { if (mainPanel) onCloseMain?.(cx); else if (overlayId) closeOverlay(overlayId); };
  const normFromEvent = (e) => { const pt = eventLocalPoint(e, uiScale()); return { pt, norm: mapCanvasPointToNorm(pt.x, pt.y, rect) }; };

  const handleMouse = (btn, action, e, cx) => {
    cx.stop_propagation();
    if (action === 'down') view.rvFocus?.focus?.();
    if (!view.rvControlOn || !view.rvFrameRel) return;
    const { pt, norm } = normFromEvent(e);
    if (!norm) return;
    if (action === 'down') view.rvClickMark = { x: pt.x, y: pt.y, at: Date.now() };
    if (view.rvStreamMode && sendMainStreamMsg(view, { t: 'mouse', x: norm.x, y: norm.y, btn, action })) { cx.notify(); return; }
    if (action === 'down') { dispatchFallbackInput(view, cx, { kind: 'click', button: btn, count: e.click_count >= 2 ? 2 : 1, x: norm.x, y: norm.y }); cx.notify(); }
  };

  const handleMods = (e) => {
    if (!view.rvControlOn || !view.rvStreamMode) return;
    const { events, next } = diffModifierEvents(view._rvMods, e?.modifiers, { swapCmdCtrl: Boolean(view.rvSwapCmdCtrl) });
    view._rvMods = next;
    for (const ev of events) sendMainStreamMsg(view, ev);
  };

  const handleKey = (isDown, e, cx) => {
    const low = String(e.key || '').toLowerCase(), m = e?.modifiers || {};
    if (isDown && view.rvKeyLock && low === 'l' && m.shift && (m.control || m.platform || m.meta)) { setKeyLock(view, false, cx); cx.stop_propagation(); return; }
    if (isSpaceSwitchKey(e)) { if (isDown) releaseRemoteKeys(view); return; }
    if (isDown && low === 'f' && m.shift && (m.control || m.platform || m.meta) && mainPanel && onToggleFullscreen) { onToggleFullscreen(cx); cx.stop_propagation(); return; }
    if (isDown && low === 'escape' && !view.rvControlOn && !view.rvKeyLock) { if (isFullscreen && onToggleFullscreen) onToggleFullscreen(cx); else closeSelf(cx); cx.stop_propagation(); return; }
    if (!view.rvControlOn) return;
    if (view.rvStreamMode) {
      const ev = mapGpuiKeyToStreamEvent(e, isDown, { swapCmdCtrl: Boolean(view.rvSwapCmdCtrl) });
      if ((ev && sendMainStreamMsg(view, ev)) || view.rvKeyLock) { cx.stop_propagation(); return; }
    } else if (isDown) {
      const mapped = mapGpuiKeyEventToRemoteInput(e);
      if (mapped) { dispatchFallbackInput(view, cx, mapped); cx.stop_propagation(); } else if (view.rvKeyLock) cx.stop_propagation();
    } else if (view.rvKeyLock) cx.stop_propagation();
  };

  const openPerms = (_e, cx) => {
    if (view.rvStreamMode) sendMainStreamMsg(view, { t: 'ctrl', openPermissions: 'accessibility' });
    runRemoteSetupAction(view, cx, { action: 'trigger-os-permissions', scope: 'all', triggerOs: true });
  };

  const sendFitCtrl = (fitOn) => sendMainStreamMsg(view, {
    t: 'ctrl', fitViewport: Boolean(fitOn),
    viewportW: Math.round((view.rvCanvasW || 1280) * uiScale()),
    viewportH: Math.round((view.rvCanvasH || 720) * uiScale()),
  });
  view._rvSendFit = sendFitCtrl;

  const clientIsMac = (appWindow()?.platform || '') === 'macos';
  const showSwapCmd = Boolean(view.rvStreamMode && view.rvPlatform && ((clientIsMac && view.rvPlatform !== 'darwin') || (!clientIsMac && view.rvPlatform === 'darwin')));

  const toggleControl = (cx) => {
    if (!view.rvControlOn && view.rvConsent?.remoteControlEnabled === false) { runRemoteSetupAction(view, cx, { action: 'enable-control' }); return; }
    view.rvControlOn = !view.rvControlOn; view._rvManualCtrlOff = !view.rvControlOn; view.rvInputStatus = ''; view.rvPermMissing = false;
    if (view.rvControlOn) { view.rvFocus?.focus?.(); sendMainStreamMsg(view, { t: 'local', local: 'focus' }); }
    else { setKeyLock(view, false, cx); sendMainStreamMsg(view, { t: 'local', local: 'blur' }); }
    cx.notify();
  };
  const actions = buildRemoteViewActions({
    view, t, sem, mainPanel, isFullscreen, onToggleFullscreen, onPopOut, showSwapCmd,
    onToggleSwapCmd: (cx) => { view.rvSwapCmdCtrl = !view.rvSwapCmdCtrl; view._rvSwapUserSet = true; releaseRemoteKeys(view); cx.notify(); },
    onToggleFit: (cx) => { view.rvFitViewport = !view.rvFitViewport; sendFitCtrl(view.rvFitViewport); cx.notify(); },
    onToggleAudio: (cx) => { view.rvAudioOn = !view.rvAudioOn; sendMainStreamMsg(view, { t: 'ctrl', audio: view.rvAudioOn }); cx.notify(); },
    onSelectDisplay: (d, cx) => { view.rvDisplayId = String(d.id); view.rvHash = ''; if (view.rvStreamMode) sendMainStreamMsg(view, { t: 'ctrl', displayId: view.rvDisplayId }); else captureNextRemoteFrame(view, cx, { force: true }); cx.notify(); },
    onToggleLive: (cx) => { view.rvLive = !view.rvLive; if (view.rvLive) { if (!view.rvStreamMode) startLiveStream(view, cx, view._rvToken); } else stopMainStreamSession(view); cx.notify(); },
    onCycleSpeed: (cx) => { if (view.rvStreamMode) { view.rvOutFps = view.rvOutFps >= 50 ? 30 : (view.rvOutFps >= 25 ? 16 : 60); sendMainStreamMsg(view, { t: 'ctrl', outFps: view.rvOutFps }); } else view.rvIntervalMs = view.rvIntervalMs <= 350 ? 700 : (view.rvIntervalMs <= 750 ? 1500 : 300); cx.notify(); },
    onToggleQual: (cx) => {
      if (view.rvMaxWidth >= 2400) { view.rvMaxWidth = 1280; view.rvQuality = 74; }
      else if (view.rvMaxWidth >= 1800) { view.rvMaxWidth = 2560; view.rvQuality = 92; }
      else { view.rvMaxWidth = 1920; view.rvQuality = 86; }
      if (view.rvStreamMode) sendMainStreamMsg(view, { t: 'ctrl', width: view.rvMaxWidth, bitrateKbps: view.rvMaxWidth >= 2400 ? 18000 : (view.rvMaxWidth >= 1800 ? 14000 : 6000), qv: view.rvMaxWidth >= 2400 ? 4 : 6 });
      else { view.rvHash = ''; captureNextRemoteFrame(view, cx, { force: true }); }
      cx.notify();
    },
    onToggleKeyLock: (cx) => setKeyLock(view, !view.rvKeyLock, cx),
    onToggleCtrl: toggleControl,
    onReload: (cx) => { view.rvPermMissing = false; view.rvInputStatus = ''; startLiveStream(view, cx, view._rvToken); },
    onToggleIme: (cx) => {
      if (!view.rvControlOn || view.rvConsent?.remoteControlEnabled === false) { view.rvInputStatus = '제어가 켜져 있을 때만 대상 입력소스를 전환할 수 있습니다.'; cx.notify(); return; }
      runTargetIme(view, cx, true);
    },
    onDockMain: (cx) => { const m = view.rvMachine, l = view.rvLabel; if (overlayId) closeOverlay(overlayId); openMainRemoteView({ machine: m, label: l }); cx.notify(); },
  });

  const markFresh = view.rvClickMark && (Date.now() - view.rvClickMark.at) < 450;
  const errLine = view.rvError || view.rvInputStatus;
  const showPermBtn = Boolean(view.rvPlatform === 'darwin' && (view.rvPermMissing || /accessib|손쉬운|권한|permission|screen\s*record|화면\s*기록/i.test(errLine)));

  const rootEl = v_flex().id('rv-root').when(Boolean(view.rvFocus), (e) => e.track_focus(view.rvFocus)).when(Boolean(view.rvKeyLock && view.rvControlOn), (e) => e.key_context(RV_KEYLOCK_CTX)).size_full().bg(mainPanel ? t.background : t.popover).text_color(t.foreground).when(!mainPanel, (e) => e.border(1).border_color(t.border)).overflow_hidden()
    .on_modifiers_changed((e) => handleMods(e)).on_key_down((e, cx) => handleKey(true, e, cx)).on_key_up((e, cx) => handleKey(false, e, cx))
    .when(!isFullscreen, (e) => e.child(modalHeader(t, { id: 'rv-hdr', iconName: 'eye', title: `Remote View · ${view.rvLabel}`, subtitle: resText, actions, closeId: 'rv-close', onClose: (_e, cx) => closeSelf(cx) })))
    .when(Boolean(errLine) && !isFullscreen, (e) => e.child(
      h_flex().px(12).py(6).gap(8).items_center().bg(alpha(sem.blocked, 0.14)).border_b(1).border_color(alpha(sem.blocked, 0.4))
        .child(uiIcon('alert', 12, sem.blocked))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(sem.blocked).child(errLine))
        .when(showPermBtn, (x) => x.child(rvPillBtn('rv-open-perm', '권한 설정 열기', true, t, openPerms, 'wrench', t.accent)))
    ))
    .child(div().id('rv-canvas').flex_1().min_h(0).w_full().relative().overflow_hidden().bg('#000000')
      .when(view.rvControlOn, (e) => e.cursor_pointer())
      .on_size_change((sz, cx) => {
        const k = uiScale(), w = Math.round((sz?.width || 0) / k), h = Math.round((sz?.height || 0) / k);
        if (w > 20 && h > 20 && (w !== view.rvCanvasW || h !== view.rvCanvasH)) {
          const bigDelta = Math.abs(w - (view.rvCanvasW || 0)) >= 40 || Math.abs(h - (view.rvCanvasH || 0)) >= 40;
          view.rvCanvasW = w; view.rvCanvasH = h;
          if (bigDelta && view.rvFitViewport && view.rvStreamMode && cx?.timer?.after) {
            view._rvFitTimer?.cancel?.();
            view._rvFitTimer = cx.timer.after(450, () => { if (!view.rvClosed && view.rvFitViewport && view.rvStreamMode) sendFitCtrl(true); });
          }
          cx.notify();
        }
      })
      .on_mouse_down('left', (e, cx) => handleMouse('left', 'down', e, cx)).on_mouse_up('left', (e, cx) => handleMouse('left', 'up', e, cx))
      .on_mouse_down('right', (e, cx) => handleMouse('right', 'down', e, cx)).on_mouse_up('right', (e, cx) => handleMouse('right', 'up', e, cx))
      .on_mouse_down('middle', (e, cx) => handleMouse('middle', 'down', e, cx)).on_mouse_up('middle', (e, cx) => handleMouse('middle', 'up', e, cx))
      .on_mouse_move((e, cx) => {
        if (isFullscreen) {
          const pt = eventLocalPoint(e, uiScale());
          const next = pt.y <= 24 ? true : (pt.y > 56 ? false : Boolean(view.rvFsHudShow));
          if (next !== Boolean(view.rvFsHudShow)) { view.rvFsHudShow = next; cx?.notify?.(); }
        }
        if (!view.rvControlOn || !view.rvStreamMode || !view.rvFrameRel) return;
        const { norm } = normFromEvent(e); if (norm) sendMainStreamMsg(view, { t: 'move', x: norm.x, y: norm.y });
      })
      .on_scroll_wheel((e, cx) => {
        if (!view.rvControlOn || !view.rvFrameRel) return;
        const { norm } = normFromEvent(e); if (!norm) return;
        const { dx, dy } = mapGpuiWheelDelta(e);
        if (view.rvStreamMode && sendMainStreamMsg(view, { t: 'wheel', x: norm.x, y: norm.y, dx, dy })) { cx.stop_propagation(); return; }
        dispatchFallbackInput(view, cx, { kind: 'scroll', x: norm.x, y: norm.y, dy, dx }); cx.stop_propagation();
      })
      .when(Boolean(view.rvFrameRel), (e) => e.child(
        div().id('rv-frame-stage').absolute().left(rect.x).top(rect.y).w(rect.w).h(rect.h).overflow_hidden()
          .when(Boolean(view.rvAnchorFrame?.rel), (x) => x.child(div().id(`rv-anc-${view.rvAnchorFrame.seq}`).absolute().top(0).left(0).size_full().child(image(view.rvAnchorFrame.rel).size_full())))
          .children((view.rvRecentFrames || []).map((f) => div().id(`rv-f-${f.seq}`).absolute().top(0).left(0).size_full().child(image(f.rel).size_full())))
      ))
      .when(!view.rvFrameRel, (e) => e.flex().items_center().justify_center().bg(t.background).child(
        (view.rvCode === 'consent_required' || view.rvCode === 'permission_missing' || view.rvCode === 'user_intervened')
          ? renderRemoteViewGateCard({ view, t, onRetry: (_ev, cx) => startLiveStream(view, cx, view._rvToken) })
          : (view.rvError
            ? v_flex().gap(8).items_center().p(16).rounded(10).bg(t.surface).border(1).border_color(alpha(sem.blocked, 0.45))
              .child(h_flex().gap(6).items_center().child(uiIcon('alert', 14, sem.blocked)).child(div().text_size(12).font_semibold().text_color(t.foreground).child('화면을 표시할 수 없습니다.')))
              .child(div().max_w(420).text_size(11).text_color(t.muted).child(view.rvError))
              .child(h_flex().gap(6).child(rvPillBtn('rv-err-retry', '다시 시도', true, t, (_ev, cx) => startLiveStream(view, cx, view._rvToken), 'rotate', t.accent)).when(showPermBtn, (x) => x.child(rvPillBtn('rv-err-perm', '권한 설정 열기', true, t, openPerms, 'wrench', sem.working))))
            : h_flex().gap(8).items_center().child(uiSpinner(14, t.accent)).child(div().text_size(12).text_color(t.muted).child(`${view.rvLabel} 직결 스트림 연결 중…`)))
      ))
      .when(Boolean(markFresh), (e) => e.child(div().absolute().left(view.rvClickMark.x - 8).top(view.rvClickMark.y - 8).size(16).rounded(99).border(2).border_color(t.accent).bg(alpha(t.accent, 0.22))))
      .when(Boolean(isFullscreen), (e) => e.children(renderFullscreenEdgeHandles({ t, onToggleSidebar, onToggleRightPanel })))
      .when(Boolean(isFullscreen && onToggleFullscreen && view.rvFsHudShow), (e) => withChild(e, renderRvFullscreenHud({
        view, t, sem, resText, onToggleFullscreen,
        onToggleCtrl: toggleControl,
      }))))
    .when(!isFullscreen, (e) => e.child(renderRvFooter({ view, t, sem })));
  return attachRemoteKeyLockActions(rootEl, {
    onUnlock: (_ev, cx) => { setKeyLock(view, false, cx); cx.stop_propagation(); },
    onForwardChord: ({ hid, mods }, _ev, cx) => {
      if (!view.rvControlOn || !view.rvStreamMode) return;
      const m = swapViewerMods(mods, Boolean(view.rvSwapCmdCtrl));
      sendMainStreamMsg(view, { t: 'key', action: 'down', hid, mods: m });
      sendMainStreamMsg(view, { t: 'key', action: 'up', hid, mods: m });
      cx.stop_propagation();
    },
  });
};
