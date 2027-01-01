import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { hc } from 'herdr';
import { pickAndAttachFiles } from '../lib/composer-actions.js';
import { pasteClipboardImage } from '../lib/clipboard.js';
import { toggleComposerExpanded } from '../lib/composer-layout.js';
import { isComposerExpanded, setComposerExpanded } from '../lib/settings-store.js';
import { alpha } from '../lib/format.js';
import { canPreview, openPreview } from './preview.js';
import { uiIcon, uiSpinner, withChild } from './primitives.js';
import { renderVoiceCallControls } from './voice-call-bar.js';

export const renderComposerActionButton = ({
  view, t, sem, canStopAgent, canSend, sendTooltip, stopAgent, compact = false,
}) => {
  const sz = compact ? 28 : 30;
  return canStopAgent
    ? h_flex().id('stop-agent-btn').tooltip('에이전트 실행 중단 (Esc)').size(sz).ml(compact ? 2 : 4).flex_shrink(0)
        .rounded(compact ? 8 : 9).items_center().justify_center().cursor_pointer()
        .bg(alpha(sem.blocked, 0.16)).border(1).border_color(alpha(sem.blocked, 0.45))
        .hover((st) => st.bg(alpha(sem.blocked, 0.26)).border_color(sem.blocked))
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation()).on_click(stopAgent)
        .child(uiIcon('square', 11, sem.blocked))
    : h_flex().id('send-btn').tooltip(sendTooltip).size(sz).ml(compact ? 2 : 4).flex_shrink(0)
        .rounded(compact ? 8 : 9).items_center().justify_center().cursor_pointer()
        .bg(canSend ? t.foreground : alpha(t.foreground, sem.dark ? 0.08 : 0.07))
        .when(canSend, (e) => e.hover((st) => st.opacity(0.88)))
        .on_mouse_down('left', (_e, cx) => { cx.stop_propagation(); view.send(cx); })
        .on_click((_e, cx) => { cx.stop_propagation(); view.send(cx); })
        .child(view.sending ? uiSpinner(12, canSend ? t.background : t.dim) : uiIcon('arrow-up', 14, canSend ? t.background : t.dim));
};

export const renderComposerExpandButton = ({ view, t }) => {
  const expanded = typeof view.composerExpanded === 'boolean' ? view.composerExpanded : isComposerExpanded();
  return h_flex().id('composer-expand-btn').tooltip(expanded ? '입력창 축소' : '긴 글 입력창 확장')
    .size(26).flex_shrink(0).rounded(6).items_center().justify_center().cursor_pointer()
    .bg(expanded ? alpha(t.accent, 0.14) : '#00000000')
    .hover((st) => st.bg(t.hover))
    .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); if (typeof view.composerExpanded !== 'boolean') view.composerExpanded = expanded; toggleComposerExpanded(view, cx, setComposerExpanded); })
    .child(uiIcon(expanded ? 'chevron-down' : 'maximize', 12.5, expanded ? t.accent : t.muted));
};

export const renderComposerSlimRow = ({
  ctx, view, t, sem, inputEl, canStopAgent, canSend, sendTooltip, stopAgent,
}) =>
  h_flex().id('composer-slim-row').w_full().min_w(0).px(8).py(5).gap(4).items_center()
    .child(h_flex().id('attach-btn').tooltip('파일 첨부').size(26).flex_shrink(0).rounded(6).items_center().justify_center().cursor_pointer()
      .bg('#00000000').hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => pickAndAttachFiles(view, cx))
      .child(uiIcon('plus', 14, t.muted)))
    .child(div().flex_1().min_w(0).child(inputEl))
    .child(renderComposerExpandButton({ view, t }))
    .when(true, (e) => withChild(e, renderVoiceCallControls(ctx)))
    .child(renderComposerActionButton({ view, t, sem, canStopAgent, canSend, sendTooltip, stopAgent, compact: true }));

export const renderComposerFullToolbar = ({
  ctx, view, t, target, sem, pasteDeps, telemetryText, canStopAgent, canSend, sendTooltip, stopAgent,
}) =>
  h_flex().w_full().min_w(0).overflow_hidden().px(10).pt(5).pb(7).items_center().gap(3).border_t(1).border_color(alpha(t.border, 0.35))
    .child(h_flex().id('attach-btn').tooltip('파일 첨부').size(26).flex_shrink(0).rounded(6).items_center().justify_center().cursor_pointer()
      .bg('#00000000').hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => pickAndAttachFiles(view, cx))
      .child(uiIcon('plus', 14, t.muted)))
    .child(h_flex().id('paste-img-btn').tooltip('클립보드 이미지 붙여넣기 (Ctrl+V)').size(26).flex_shrink(0).rounded(6).items_center().justify_center().cursor_pointer()
      .bg('#00000000').hover((st) => st.bg(t.hover)).on_click((_e, cx) => pasteClipboardImage(view, cx, pasteDeps(target)))
      .child(uiIcon('image', 13.5, t.muted)))
    .when(canPreview(), (e) => e.child(
      h_flex().id('open-preview').tooltip('미디어/문서 미리보기').size(26).flex_shrink(0).rounded(6).items_center().justify_center().cursor_pointer()
        .bg('#00000000').hover((st) => st.bg(t.hover)).on_click((_e, cx) => openPreview(view, cx)).child(uiIcon('eye', 13.5, t.muted)),
    ))
    .when(Boolean(ctx.nativeState?.cycleMode && target?.address && !target.isDori && !target.isRoom), (e) => e.child(
      h_flex().id('composer-mode-cycle').tooltip('실행 모드 전환 (Shift+Tab)').h(24).px(8).ml(2).gap(4).rounded(99).flex_shrink(0).items_center().cursor_pointer()
        .bg(alpha(t.accent, 0.1)).border(1).border_color(alpha(t.accent, 0.28)).hover((st) => st.bg(alpha(t.accent, 0.18)))
        .text_size(10).font_semibold().text_color(t.accent)
        .on_click((_ev, cx) => { cx.stop_propagation(); hc(['keys', target.address, 'shift-tab']).catch(() => {}); cx.notify(); })
        .child(div().size(5).rounded(99).bg(t.accent))
        .child(String(ctx.nativeState.cycleMode)),
    ))
    .child(div().flex_1())
    .when((view.feedWidth || 640) >= 480, (e) => e
      .child(div().id('composer-telemetry').flex_shrink(0).max_w(210).px(7).py(2).rounded(99).bg(alpha(t.foreground, 0.04)).truncate().text_size(10).font_medium().text_color(t.muted).child(String(telemetryText || '')))
      .child(div().w(1).h(12).mx(5).flex_shrink(0).bg(alpha(t.border, 0.5))))
    .child(renderComposerExpandButton({ view, t }))
    .when(true, (e) => withChild(e, renderVoiceCallControls(ctx)))
    .child(renderComposerActionButton({ view, t, sem, canStopAgent, canSend, sendTooltip, stopAgent, compact: false }));
