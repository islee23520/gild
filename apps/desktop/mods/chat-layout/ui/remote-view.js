import { div, image } from 'gpui-kit';
import { Input, InputState, h_flex, v_flex } from 'gpui-base';
import { appHome, checking, closeOverlay, exec, openOverlay, props, readTextFile, settings } from 'herdr';
import * as fs from 'fs/promises';
import { alpha, semanticTokens } from '../lib/format.js';
import { eventLocalPoint } from '../lib/image-zoom.js';
import {
  captureRemoteFrameToDisk, cleanupRemoteFiles, computeContainRect, mapCanvasPointToNorm, sendRemoteInput,
} from '../lib/remote-view.js';
import { badge, dot, modalHeader, reloadBtn, uiIcon, uiSpinner } from './primitives.js';
import { openMainRemoteView } from './feed-main-panel.js';
import { renderRemoteViewGateCard, runRemoteSetupAction } from './remote-view-gate.js';

const uiScale = () => { const z = Number(settings()?.zoom); return z > 0 && Number.isFinite(z) ? z : 1; };
export const openRemoteViewOverlay = ({ machine = null, label = '' } = {}) => openOverlay({ mod: 'chat-layout', props: { role: 'remote-view', machine: machine || null, label: label || machine || 'This machine' }, kind: 'dialog', width: 1160, height: 780 });

const pillBtn = (id, label, active, t, onClick, iconName = null, accentTone = null) => {
  const tone = accentTone || t.accent;
  return h_flex().id(id).h(25).px(8).gap(4).flex_shrink(0).items_center().justify_center().rounded(6).cursor_pointer()
    .bg(active ? alpha(tone, 0.18) : t.raised)
    .border(1).border_color(active ? tone : alpha(t.border, 0.85))
    .text_size(10.5).font_semibold().text_color(active ? tone : t.muted)
    .hover((st) => st.bg(t.hover).border_color(tone).text_color(t.foreground))
    .on_click(onClick)
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 11, active ? tone : t.muted)))
    .when(Boolean(label), (e) => e.child(label));
};

export const captureNextRemoteFrame = (view, cx, { force = false } = {}) => {
  if (checking() || view.rvClosed || view.rvBusy) return;
  view.rvBusy = true;
  if (force) view.rvError = '';
  cx?.notify?.();
  const seq = (view.rvSeq = (view.rvSeq || 0) + 1);
  cx.spawn(async (nextCx) => {
    try {
      const res = await captureRemoteFrameToDisk({
        exec, fs, readTextFile, appHomePath: appHome(),
        machine: view.rvMachine, displayId: view.rvDisplayId,
        maxWidth: view.rvMaxWidth, quality: view.rvQuality,
        sinceHash: force ? '' : view.rvHash, seq,
      });
      if (view.rvClosed) return;
      if (res.displays?.length) view.rvDisplays = res.displays;
      if (res.displayId) view.rvDisplayId = res.displayId;
      if (res.platform) view.rvPlatform = res.platform;
      if (res.captureBackend) view.rvCapBackend = res.captureBackend;
      if (res.inputBackend) view.rvInpBackend = res.inputBackend;
      if (typeof res.inputAvailable === 'boolean') view.rvInputAvail = res.inputAvailable;
      if (res.consent) view.rvConsent = res.consent;
      if (res.permissions) view.rvPerms = res.permissions;
      if (res.setupHint) view.rvSetupHint = res.setupHint;
      if (res.setupCmd) view.rvSetupCmd = res.setupCmd;
      if (res.transport) view.rvTransport = res.transport;
      view.rvCode = String(res.code || (res.ok ? 'ready' : 'error'));
      if (!res.ok) {
        view.rvError = String(res.error || '화면을 캡처하지 못했습니다.');
        if (view.rvCode === 'consent_required') view.rvFrameRel = '';
      } else {
        view.rvError = '';
        view.rvLatencyMs = Number(res.latencyMs || 0);
        if (res.width) view.rvImgW = res.width;
        if (res.height) view.rvImgH = res.height;
        if (res.hash) view.rvHash = res.hash;
        if (res.changed && res.rel) {
          view.rvFrameRel = res.rel;
          view.rvFiles.push(res.absOut);
          if (view.rvFiles.length > 2) {
            const old = view.rvFiles.splice(0, view.rvFiles.length - 2);
            cleanupRemoteFiles(fs, old).catch(() => {});
          }
        }
      }
    } catch (err) {
      view.rvError = String(err?.message || err).slice(0, 180);
    } finally {
      view.rvBusy = false;
      view.rvLastAt = Date.now();
      nextCx.notify();
    }
  });
};

const dispatchInput = (view, cx, payload) => {
  if (checking() || view.rvClosed || !view.rvControlOn) return;
  cx.spawn(async (nextCx) => {
    const res = await sendRemoteInput({
      exec, readTextFile, appHomePath: appHome(), machine: view.rvMachine,
      payload: { ...payload, displayId: view.rvDisplayId || '' },
    });
    if (view.rvClosed) return;
    if (res?.code === 'user_intervened' || res?.code === 'control_disabled') view.rvControlOn = false;
    view.rvInputStatus = res?.ok ? '' : String(res?.error || '입력 전달 실패');
    nextCx.notify();
    nextCx.timer.after(240, (c2) => captureNextRemoteFrame(view, c2, { force: false }));
  });
};

export const initRemoteView = (view, cx, p = {}) => {
  Object.assign(view, {
    rvMachine: p.machine || null, rvLabel: String(p.label || p.machine || 'This machine'),
    rvControlOn: false, rvLive: true, rvIntervalMs: 1200, rvMaxWidth: 1280, rvQuality: 70,
    rvDisplayId: '', rvDisplays: [], rvFrameRel: '', rvHash: '', rvImgW: 0, rvImgH: 0,
    rvCanvasW: 1120, rvCanvasH: 660, rvBusy: false, rvClosed: false, rvError: '',
    rvInputStatus: '', rvLatencyMs: 0, rvLastAt: 0, rvFiles: [], rvClickMark: null,
    rvTextInput: InputState.new({ placeholder: '원격 머신에 보낼 텍스트 입력 후 Enter…' }),
  });
  if (checking()) return;
  captureNextRemoteFrame(view, cx, { force: true });
  cx.timer.every(450, (tickCx) => {
    if (view.rvClosed || !view.rvLive || view.rvBusy) return;
    if ((Date.now() - (view.rvLastAt || 0)) >= (view.rvIntervalMs || 1200)) {
      captureNextRemoteFrame(view, tickCx, { force: false });
    }
  });
};

export const releaseRemoteView = (view) => {
  if (!view) return;
  view.rvClosed = true;
  view.rvTextInput?.release?.();
  cleanupRemoteFiles(fs, view.rvFiles || []).catch(() => {});
  view.rvFiles = [];
};

const QUICK_KEYS = [
  ['Esc', 'escape'], ['Tab', 'tab'], ['Enter', 'enter'], ['⌫', 'backspace'],
  ['↑', 'up'], ['↓', 'down'], ['←', 'left'], ['→', 'right'],
];

export const renderRemoteView = ({ view, t, mainPanel = false, onCloseMain = null, onPopOut = null }) => {
  const sem = semanticTokens(t), overlayId = mainPanel ? null : props()?.overlay;
  const rect = computeContainRect(view.rvCanvasW, view.rvCanvasH, view.rvImgW, view.rvImgH);
  const ctrlTone = view.rvControlOn ? sem.blocked : t.accent;
  const resText = view.rvImgW > 0 ? `${view.rvImgW}×${view.rvImgH}${view.rvLatencyMs ? ` · ${view.rvLatencyMs}ms` : ''}` : '연결 중…';
  const closeSelf = (cx) => { if (mainPanel) onCloseMain?.(cx); else if (overlayId) closeOverlay(overlayId); };

  const sendTypedText = (cx) => {
    const val = String(view.rvTextInput?.value?.() || '');
    if (!val) return;
    view.rvTextInput.set_value('');
    dispatchInput(view, cx, { kind: 'text', text: val });
    cx.notify();
  };

  const handleCanvasClick = (btn, e, cx) => {
    if (!view.rvControlOn || !view.rvFrameRel) return;
    const pt = eventLocalPoint(e, uiScale());
    const norm = mapCanvasPointToNorm(pt.x, pt.y, rect);
    if (!norm) return;
    view.rvClickMark = { x: pt.x, y: pt.y, at: Date.now() };
    dispatchInput(view, cx, { kind: 'click', button: btn, count: e.click_count >= 2 ? 2 : 1, x: norm.x, y: norm.y });
    cx.notify();
  };

  const actions = [
    ...(view.rvDisplays?.length > 1 ? view.rvDisplays.map((d) =>
      pillBtn(`rv-disp-${d.id}`, d.name || `#${d.id}`, String(view.rvDisplayId) === String(d.id), t, (_e, cx) => {
        view.rvDisplayId = String(d.id); view.rvHash = ''; captureNextRemoteFrame(view, cx, { force: true }); cx.notify();
      })) : []),
    pillBtn('rv-live', view.rvLive ? '라이브' : '일시정지', view.rvLive, t, (_e, cx) => {
      view.rvLive = !view.rvLive; if (view.rvLive) captureNextRemoteFrame(view, cx, { force: false }); cx.notify();
    }, view.rvLive ? 'eye' : 'eye-off', sem.done),
    pillBtn('rv-speed', view.rvIntervalMs <= 700 ? '0.6s' : (view.rvIntervalMs <= 1400 ? '1.2s' : '2.5s'), false, t, (_e, cx) => {
      view.rvIntervalMs = view.rvIntervalMs <= 700 ? 1200 : (view.rvIntervalMs <= 1400 ? 2500 : 600); cx.notify();
    }),
    pillBtn('rv-qual', view.rvMaxWidth >= 1200 ? 'HD' : 'SD', view.rvMaxWidth >= 1200, t, (_e, cx) => {
      view.rvMaxWidth = view.rvMaxWidth >= 1200 ? 900 : 1280; view.rvQuality = view.rvMaxWidth >= 1200 ? 72 : 58;
      view.rvHash = ''; captureNextRemoteFrame(view, cx, { force: true }); cx.notify();
    }),
    pillBtn('rv-ctrl', view.rvControlOn ? '제어 활성' : (view.rvConsent?.remoteControlEnabled === false ? '보기 전용 (클릭해 제어 허용)' : '보기 전용'), view.rvControlOn, t, (_e, cx) => {
      if (!view.rvControlOn && view.rvConsent?.remoteControlEnabled === false) {
        runRemoteSetupAction(view, cx, { action: 'enable-control' });
        return;
      }
      view.rvControlOn = !view.rvControlOn; view.rvInputStatus = ''; cx.notify();
    }, view.rvControlOn ? 'wrench' : 'lock', ctrlTone),
    reloadBtn('rv-reload', Boolean(view.rvBusy), t, (_e, cx) => captureNextRemoteFrame(view, cx, { force: true }), '지금 새로고침'),
    mainPanel
      ? pillBtn('rv-popout', '팝업', false, t, (_e, cx) => onPopOut?.(cx), 'corner-up-right')
      : pillBtn('rv-dock-main', '메인 패널', false, t, (_e, cx) => { const m = view.rvMachine, l = view.rvLabel; if (overlayId) closeOverlay(overlayId); openMainRemoteView({ machine: m, label: l }); cx.notify(); }, 'panel'),
  ];

  const markFresh = view.rvClickMark && (Date.now() - view.rvClickMark.at) < 900;
  return v_flex().id('rv-root').size_full().bg(mainPanel ? t.background : t.popover).text_color(t.foreground).when(!mainPanel, (e) => e.border(1).border_color(t.border)).overflow_hidden()
    .on_key_down((e, cx) => {
      if (String(e.key || '').toLowerCase() === 'escape') { closeSelf(cx); cx.stop_propagation(); }
    })
    .child(modalHeader(t, {
      id: 'rv-hdr', iconName: 'eye', title: `Remote View · ${view.rvLabel}`, subtitle: resText,
      actions, closeId: 'rv-close', onClose: (_e, cx) => closeSelf(cx),
    }))
    .when(Boolean(view.rvError || view.rvInputStatus), (e) => e.child(
      h_flex().px(12).py(6).gap(8).items_center().bg(alpha(sem.blocked, 0.14)).border_b(1).border_color(alpha(sem.blocked, 0.4))
        .child(uiIcon('alert', 12, sem.blocked))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(sem.blocked).child(view.rvError || view.rvInputStatus))
    ))
    .child(div().id('rv-canvas').flex_1().min_h(0).w_full().relative().overflow_hidden().bg(t.background)
      .when(view.rvControlOn, (e) => e.cursor_pointer())
      .on_size_change((sz, cx) => {
        const k = uiScale(), w = Math.round((sz?.width || 0) / k), h = Math.round((sz?.height || 0) / k);
        if (w > 20 && h > 20 && (w !== view.rvCanvasW || h !== view.rvCanvasH)) { view.rvCanvasW = w; view.rvCanvasH = h; cx.notify(); }
      })
      .on_mouse_down('left', (e, cx) => handleCanvasClick('left', e, cx))
      .on_mouse_down('right', (e, cx) => handleCanvasClick('right', e, cx))
      .on_scroll_wheel((e, cx) => {
        if (!view.rvControlOn || !view.rvFrameRel) return;
        const pt = eventLocalPoint(e, uiScale()), norm = mapCanvasPointToNorm(pt.x, pt.y, rect);
        if (!norm) return;
        dispatchInput(view, cx, { kind: 'scroll', x: norm.x, y: norm.y, dy: e.delta.y > 0 ? 3 : -3, dx: 0 });
        cx.stop_propagation();
      })
      .when(Boolean(view.rvFrameRel), (e) => e.child(
        div().absolute().left(rect.x).top(rect.y).w(rect.w).h(rect.h).child(image(view.rvFrameRel).size_full())
      ))
      .when(!view.rvFrameRel, (e) => e.flex().items_center().justify_center().child(
        (view.rvCode === 'consent_required' || view.rvCode === 'permission_missing' || view.rvCode === 'user_intervened')
          ? renderRemoteViewGateCard({ view, t, onRetry: (_ev, cx) => captureNextRemoteFrame(view, cx, { force: true }) })
          : h_flex().gap(8).items_center().child(uiSpinner(14, t.accent))
            .child(div().text_size(12).text_color(t.muted).child(view.rvError ? '화면을 표시할 수 없습니다.' : `${view.rvLabel} 화면 불러오는 중…`))
      ))
      .when(Boolean(markFresh), (e) => e.child(
        div().absolute().left(view.rvClickMark.x - 8).top(view.rvClickMark.y - 8).size(16).rounded(99).border(2).border_color(t.accent).bg(alpha(t.accent, 0.22))
      )))
    .when(view.rvControlOn, (e) => e.child(
      h_flex().px(12).py(7).gap(6).flex_shrink(0).items_center().bg(t.surface).border_t(1).border_color(t.border)
        .children(QUICK_KEYS.map(([lbl, k]) => pillBtn(`rv-k-${k}`, lbl, false, t, (_ev, cx) => dispatchInput(view, cx, { kind: 'key', key: k }))))
        .child(div().flex_1().min_w(160).h(26).px(8).rounded(6).bg(t.background).border(1).border_color(t.border).flex().items_center()
          .on_key_down((ev, cx) => { if (String(ev.key || '').toLowerCase() === 'enter') { sendTypedText(cx); cx.stop_propagation(); } })
          .child(Input.new(view.rvTextInput).text_size(11.5).w_full()))
        .child(pillBtn('rv-send-txt', '전송', true, t, (_ev, cx) => sendTypedText(cx), 'corner-up-right', t.accent))
    ))
    .child(h_flex().h(28).flex_shrink(0).px(12).gap(8).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(10).text_color(sem.subtleText)
      .child(dot(view.rvError ? 'blocked' : (view.rvLive ? 'done' : 'idle'), t))
      .child(div().truncate().child(`${view.rvPlatform || 'detecting'} · ${view.rvCapBackend || '-'} · input: ${view.rvInpBackend || '-'}`))
      .child(div().flex_1())
      .child(badge(view.rvControlOn ? '클릭·우클릭·스크롤·텍스트 활성' : '보기 전용 (제어 켜기로 조작)', t, view.rvControlOn)));
};
