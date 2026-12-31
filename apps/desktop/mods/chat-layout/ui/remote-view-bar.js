import { div } from 'gpui-kit';
import { Input, h_flex } from 'gpui-base';
import { alpha } from '../lib/format.js';
import { badge, dot, reloadBtn, uiIcon } from './primitives.js';

export const QUICK_KEYS = [
  ['Esc', 'escape'], ['Tab', 'tab'], ['Enter', 'enter'], ['⌫', 'backspace'],
  ['↑', 'up'], ['↓', 'down'], ['←', 'left'], ['→', 'right'],
];

export const rvPillBtn = (id, label, active, t, onClick, iconName = null, accentTone = null, tip = '') => {
  const tone = accentTone || t.accent;
  return h_flex().id(id).when(Boolean(tip), (e) => e.tooltip(tip))
    .h(25).px(8).gap(4).flex_shrink(0).items_center().justify_center().rounded(6).cursor_pointer()
    .bg(active ? alpha(tone, 0.18) : t.raised)
    .border(1).border_color(active ? tone : alpha(t.border, 0.85))
    .text_size(10.5).font_semibold().text_color(active ? tone : t.muted)
    .hover((st) => st.bg(t.hover).border_color(tone).text_color(t.foreground))
    .on_click(onClick)
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 11, active ? tone : t.muted)))
    .when(Boolean(label), (e) => e.child(label));
};

export const renderRvControlDock = ({ view, t, onKey, onSendText }) =>
  h_flex().px(12).py(7).gap(6).flex_shrink(0).items_center().bg(t.surface).border_t(1).border_color(t.border)
    .children(QUICK_KEYS.map(([lbl, k]) => rvPillBtn(`rv-k-${k}`, lbl, false, t, (_ev, cx) => onKey(k, cx))))
    .when(Boolean(view.rvTextInput), (x) => x.child(div().flex_1().min_w(160).h(26).px(8).rounded(6).bg(t.background).border(1).border_color(t.border).flex().items_center()
      .on_key_down((ev, cx) => { if (String(ev.key || '').toLowerCase() === 'enter') { onSendText(cx); cx.stop_propagation(); } })
      .child(Input.new(view.rvTextInput).text_size(11.5).w_full())))
    .child(rvPillBtn('rv-send-txt', '전송', true, t, (_ev, cx) => onSendText(cx), 'corner-up-right', t.accent));

export const renderRvFooter = ({ view, t, sem }) =>
  h_flex().h(28).flex_shrink(0).px(12).gap(8).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(10).text_color(sem.subtleText)
    .child(dot(view.rvError ? 'blocked' : (view.rvLive ? 'done' : 'idle'), t))
    .child(div().truncate().child(`${view.rvPlatform || 'detecting'} · ${view.rvCapBackend || '-'} · input: ${view.rvInpBackend || '-'}${view.rvIme?.label ? ` · IME: ${view.rvIme.label}` : ''}`))
    .child(div().flex_1())
    .child(badge(view.rvStreamMode ? (view.rvControlOn ? `메인 패널 직결 제어 · ${view.rvFps || view.rvOutFps || 16}fps` : '메인 패널 직결 보기') : (view.rvControlOn ? '스냅샷 제어 모드' : '보기 전용'), t, view.rvControlOn));

export const renderFullscreenEdgeHandles = ({ t, onToggleSidebar, onToggleRightPanel }) => {
  const handles = [];
  if (typeof onToggleSidebar === 'function') {
    handles.push(
      h_flex().id('fs-edge-left-sb').tooltip('좌측 사이드바 열기/닫기').absolute().left(0).top(160).w(20).h(56)
        .items_center().justify_center().rounded_r(8).cursor_pointer()
        .bg(alpha(t.chrome, 0.92)).border(1).border_color(t.border)
        .hover((s) => s.w(26).bg(t.raised).border_color(t.accent))
        .on_mouse_down('left', (_ev, cx) => cx?.stop_propagation?.())
        .on_click((_ev, cx) => { cx?.stop_propagation?.(); onToggleSidebar(cx); })
        .child(uiIcon('chevron-right', 12, t.foreground))
    );
  }
  if (typeof onToggleRightPanel === 'function') {
    handles.push(
      h_flex().id('fs-edge-right-rp').tooltip('우측 사이드 패널 열기/닫기').absolute().right(0).top(160).w(20).h(56)
        .items_center().justify_center().rounded_l(8).cursor_pointer()
        .bg(alpha(t.chrome, 0.92)).border(1).border_color(t.border)
        .hover((s) => s.w(26).bg(t.raised).border_color(t.accent))
        .on_mouse_down('left', (_ev, cx) => cx?.stop_propagation?.())
        .on_click((_ev, cx) => { cx?.stop_propagation?.(); onToggleRightPanel(cx); })
        .child(uiIcon('chevron-left', 12, t.foreground))
    );
  }
  return handles;
};

export const renderRvFullscreenHud = ({
  view, t, sem, resText, onToggleCtrl, onToggleFullscreen,
}) => {
  if (!view.rvFsHudShow) return null;
  return h_flex().id('rv-fs-hud').absolute().top(8).right(12).px(8).py(4).gap(5).items_center().rounded(99)
    .bg(alpha(t.chrome, 0.88)).border(1).border_color(alpha(t.border, 0.85)).opacity(0.88).hover((s) => s.opacity(1))
    .child(div().text_size(10).font_semibold().text_color(t.foreground).child(`${view.rvLabel}${resText ? ` · ${resText}` : ''}`))
    .child(rvPillBtn('rv-fs-ctrl', view.rvControlOn ? '제어' : '보기', view.rvControlOn, t, (_ev, cx) => onToggleCtrl?.(cx), view.rvControlOn ? 'wrench' : 'lock', view.rvControlOn ? sem.blocked : t.accent))
    .child(rvPillBtn('rv-fs-exit', '전체 화면 종료', false, t, (_ev, cx) => onToggleFullscreen?.(cx), 'minimize', t.accent, '원래 크기로 복귀 (Ctrl+Shift+F)'));
};

export const buildRemoteViewActions = ({
  view, t, sem, mainPanel, isFullscreen, showSwapCmd = false,
  onSelectDisplay, onToggleFit, onToggleAudio, onToggleLive, onCycleSpeed, onToggleQual, onToggleCtrl, onToggleKeyLock, onToggleSwapCmd,
  onReload, onToggleIme, onToggleFullscreen, onPopOut, onDockMain,
}) => {
  const ctrlTone = view.rvControlOn ? sem.blocked : t.accent;
  const imeLbl = view.rvIme?.label || (view.rvIme?.lang === 'ko' ? '한' : 'EN');
  const imeIsKo = view.rvIme?.lang === 'ko';
  const spdLabel = view.rvStreamMode ? `${view.rvOutFps || 60}fps` : (view.rvIntervalMs <= 350 ? '0.3s' : (view.rvIntervalMs <= 750 ? '0.7s' : '1.5s'));

  return [
    ...(view.rvDisplays?.length > 1 ? view.rvDisplays.map((d) =>
      rvPillBtn(`rv-disp-${d.id}`, d.name || `#${d.id}`, String(view.rvDisplayId) === String(d.id), t, (_e, cx) => onSelectDisplay(d, cx))) : []),
    ...(view.rvStreamMode && view.rvCanFitViewport ? [
      rvPillBtn('rv-fit', view.rvFitViewport ? '화면 맞춤 ON' : '화면 맞춤', Boolean(view.rvFitViewport), t, (_e, cx) => onToggleFit?.(cx), 'maximize', sem.done, '호스트 해상도를 현재 출력 화면 비율에 맞춤 (종료 시 원래 해상도 복원)'),
    ] : []),
    ...(view.rvStreamMode && view.rvHasAudio ? [
      rvPillBtn('rv-audio', view.rvAudioOn ? '소리 ON' : '음소거', Boolean(view.rvAudioOn), t, (_e, cx) => onToggleAudio?.(cx), 'volume', sem.done, '원격 화면 오디오 재생 토글'),
    ] : []),
    rvPillBtn('rv-ime', imeLbl, imeIsKo, t, (_e, cx) => onToggleIme(cx), 'globe', imeIsKo ? sem.done : t.accent, '대상 머신 입력 소스 전환 (클릭 또는 한/영)'),
    rvPillBtn('rv-live', view.rvLive ? '라이브' : '일시정지', view.rvLive, t, (_e, cx) => onToggleLive(cx), view.rvLive ? 'eye' : 'eye-off', sem.done),
    rvPillBtn('rv-speed', spdLabel, view.rvStreamMode, t, (_e, cx) => onCycleSpeed(cx), null, sem.done, '프레임 속도 전환 (60fps ↔ 30fps ↔ 16fps)'),
    rvPillBtn('rv-qual', view.rvMaxWidth >= 2400 ? '초고화질' : (view.rvMaxWidth >= 1800 ? 'FHD' : 'HD'), view.rvMaxWidth >= 1800, t, (_e, cx) => onToggleQual(cx), null, null, '화질 전환 (FHD ↔ 초고화질 ↔ HD)'),
    rvPillBtn('rv-ctrl', view.rvControlOn ? '제어 활성' : (view.rvConsent?.remoteControlEnabled === false ? '보기 전용 (제어 허용)' : '보기 전용'), view.rvControlOn, t, (_e, cx) => onToggleCtrl(cx), view.rvControlOn ? 'wrench' : 'lock', ctrlTone),
    rvPillBtn('rv-keylock', view.rvKeyLock ? '키 잠금 ON' : '키 잠금', Boolean(view.rvKeyLock), t, (_e, cx) => onToggleKeyLock?.(cx), 'lock', sem.working, '원격 키 잠금 (Ctrl+Shift+L 해제 · 스페이스 이동 유지)'),
    ...(showSwapCmd ? [rvPillBtn('rv-swap-cmd', view.rvSwapCmdCtrl ? '⌘↔Ctrl ON' : '⌘↔Ctrl', Boolean(view.rvSwapCmdCtrl), t, (_e, cx) => onToggleSwapCmd?.(cx), null, t.accent, 'Mac ⌘ 키와 Ctrl 키 교차 매핑 토글')] : []),
    reloadBtn('rv-reload', Boolean(view.rvBusy), t, (_e, cx) => onReload(cx), '스트림 재연결'),
    ...(mainPanel && onToggleFullscreen ? [rvPillBtn('rv-full', isFullscreen ? '원래 크기' : '전체 화면', isFullscreen, t, (_e, cx) => onToggleFullscreen(cx), 'maximize', t.accent)] : []),
    ...(!mainPanel ? [rvPillBtn('rv-dock-main', '메인 패널', false, t, (_e, cx) => onDockMain(cx), 'panel')] : []),
  ];
};
