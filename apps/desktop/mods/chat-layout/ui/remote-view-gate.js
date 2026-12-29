import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { alpha, semanticTokens } from '../lib/format.js';
import { badge, uiIcon } from './primitives.js';

export const renderRemoteViewGateCard = ({ view, t, onRetry }) => {
  const sem = semanticTokens(t);
  const code = String(view.rvCode || '');
  const isPerm = code === 'permission_missing';
  const isTakeover = code === 'user_intervened';
  const title = isTakeover
    ? '호스트 사용자가 직접 조작 중입니다 (Human Takeover)'
    : (isPerm ? 'OS 화면 기록 권한 또는 활성 데스크톱 세션이 필요합니다' : '이 머신의 화면 공유 허락이 필요합니다');
  const platLabel = view.rvPlatform === 'darwin' ? 'macOS · GildHost.app' : (view.rvPlatform === 'win32' ? 'Windows · Tray Session' : 'Omarchy / Linux');
  const cmd = view.rvSetupCmd || 'gildd remote-view enable';

  return v_flex().id('rv-gate-card').w(480).max_w(520).p(18).gap(10).rounded(10)
    .bg(t.surface).border(1).border_color(alpha(isTakeover ? sem.working : t.accent, 0.45))
    .child(h_flex().gap(8).items_center()
      .child(uiIcon(isTakeover ? 'alert' : 'lock', 16, isTakeover ? sem.working : t.accent))
      .child(div().flex_1().min_w(0).text_size(13).font_semibold().text_color(t.foreground).child(title))
      .child(badge(platLabel, t, false)))
    .child(div().text_size(11.5).text_color(t.muted).child(
      view.rvSetupHint || view.rvError || '호스트 머신에서 화면 공유를 명시적으로 허용해야 원격으로 화면을 볼 수 있습니다.'
    ))
    .when(Boolean(cmd && !isTakeover), (e) => e.child(
      v_flex().p(9).gap(4).rounded(6).bg(t.background).border(1).border_color(t.border)
        .child(div().text_size(9.5).font_semibold().text_color(t.dim).child('호스트 머신 활성화 명령 또는 전용 호스트 트레이 토글'))
        .child(div().text_size(11).font_medium().text_color(t.accent).child(cmd))
    ))
    .child(h_flex().gap(8).items_center().justify_end()
      .child(h_flex().id('rv-gate-retry').h(28).px(12).gap(5).rounded(6).cursor_pointer().items_center()
        .bg(alpha(t.accent, 0.18)).border(1).border_color(t.accent)
        .text_size(11).font_semibold().text_color(t.accent)
        .hover((st) => st.bg(alpha(t.accent, 0.28)))
        .on_click(onRetry)
        .child(uiIcon('rotate', 11, t.accent))
        .child('다시 확인')));
};
