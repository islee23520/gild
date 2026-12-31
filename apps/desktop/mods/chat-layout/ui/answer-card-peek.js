import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { alpha } from '../lib/format.js';
import { ANSWER_MODES, formatAnswerPeekSummary, setAnswerCardMode } from '../lib/answer-card-layout.js';
import { badge, dot, uiIcon } from './primitives.js';

export const renderAnswerPeekBar = ({
  view, t, target, pendingPrompt, draft, cardMode, prog, step, questions, stripeColor,
}) => {
  const isComposerMode = cardMode === ANSWER_MODES.COMPOSER;
  const isArt = pendingPrompt.kind === 'artifact-approval';
  const sig = draft?.sig || String(pendingPrompt.title || '');
  const summary = formatAnswerPeekSummary({
    pendingPrompt,
    step,
    qCount: questions.length,
    answered: prog?.answered || 0,
    total: prog?.total || 0,
  });

  const expand = (_e, cx) => {
    cx.stop_propagation();
    setAnswerCardMode(draft, ANSWER_MODES.EXPANDED, { auto: false, view, sig });
    view.answerFocus?.focus?.();
    cx.notify();
  };

  const toComposer = (_e, cx) => {
    cx.stop_propagation();
    setAnswerCardMode(draft, ANSWER_MODES.COMPOSER, { auto: false, view, sig });
    view.focusComposer?.(cx, true);
    cx.notify();
  };

  const pillBtn = (id, label, iconName, primary, tip, onClick) =>
    h_flex().id(id).tooltip(tip).h(24).px(primary ? 9 : 7).gap(4).rounded(6).flex_shrink(0)
      .items_center().justify_center().cursor_pointer()
      .bg(primary ? t.foreground : t.raised)
      .when(!primary, (e) => e.border(1).border_color(t.border))
      .text_size(10).font_semibold().text_color(primary ? t.background : t.foreground)
      .hover((st) => (primary ? st.opacity(0.88) : st.bg(t.hover).border_color(alpha(t.foreground, 0.25))))
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click(onClick)
      .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 10.5, primary ? t.background : t.muted)))
      .child(label);

  return h_flex().id('answer-card-peek').relative().w_full().max_w(800).self_center()
    .mx(20).mt(4).mb(isComposerMode ? 2 : 10).h(36).pl(12).pr(8).gap(7)
    .items_center().rounded(9).overflow_hidden().cursor_pointer()
    .bg(t.surface).border(1).border_color(alpha(t.border, 0.85))
    .hover((st) => st.border_color(alpha(t.accent, 0.55)))
    .on_click(expand)
    .child(div().absolute().top(0).bottom(0).left(0).w(2).bg(stripeColor))
    .child(dot(isArt ? 'working' : 'blocked', t))
    .child(badge(isArt ? '승인 대기' : '응답 대기', t, isArt))
    .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.foreground).child(summary))
    .when(!isComposerMode && Boolean(target?.address), (e) => e.child(
      pillBtn('ans-peek-chat', '채팅', 'message', false, '일반 메시지 입력창 열기', toComposer),
    ))
    .child(pillBtn(
      'ans-peek-expand',
      isComposerMode ? '답변 카드' : '펼치기',
      'chevron-up',
      true,
      '응답 카드 펼치기',
      expand,
    ));
};
