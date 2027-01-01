import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { alpha, semanticTokens } from '../lib/format.js';
import { badge, uiIcon } from './primitives.js';

const stepStateOf = (item) => {
  const s = String(item?.status || (item?.done ? 'completed' : 'pending')).toLowerCase();
  if (s === 'completed' || s === 'done') return 'done';
  if (s === 'in_progress') return 'active';
  if (s === 'failed') return 'failed';
  return 'pending';
};

export const renderPlanStrip = (ctx) => {
  const { view, t, target, nativeState } = ctx;
  if (!target || target.isDori || target.isRoom) return null;
  const todos = Array.isArray(nativeState?.todos) ? nativeState.todos : [];
  const total = nativeState?.todoTotal || todos.length;
  if (!total) return null;
  const done = nativeState?.todoDone ?? todos.filter((x) => stepStateOf(x) === 'done').length;
  const finished = done >= total;
  const open = Boolean(view.planStripOpen);

  const sem = semanticTokens(t);
  const current = todos.find((x) => stepStateOf(x) === 'active')
    || todos.find((x) => stepStateOf(x) !== 'done')
    || null;
  const currentText = finished
    ? `모든 단계 완료 (${done}/${total})`
    : String(current?.title || current?.text || nativeState?.activeTodoPreview || '진행 중인 작업').trim();
  const goal = nativeState?.goal || null;
  const plan = nativeState?.plan || null;
  const pct = Math.max(0, Math.min(100, Math.round((done / Math.max(1, total)) * 100)));

  return v_flex().id('plan-strip-wrap').w_full().min_w(0).overflow_hidden()
    .bg(alpha(t.chrome, 0.45)).border_b(1).border_color(alpha(t.border, 0.55))
    .child(
      h_flex().w_full().h(2).bg(alpha(t.foreground, 0.06))
        .when(pct > 0, (e) => e.child(div().h(2).w_full().max_w(Math.max(12, Math.round((pct / 100) * 800))).bg(finished ? sem.done : t.accent)))
    )
    .when(open && (todos.length > 0 || Boolean(goal || plan)), (e) => e.child(
      v_flex().id('plan-strip-timeline').w_full().min_w(0).max_h(210).overflow_y_scrollbar()
        .px(12).py(8).gap(2).border_b(1).border_color(alpha(t.border, 0.45))
        .when(Boolean(goal || plan), (x) => x.child(
          h_flex().w_full().min_w(0).pb(6).mb(2).gap(6).items_center().border_b(1).border_color(alpha(t.border, 0.4))
            .when(Boolean(goal), (g) => g.child(badge(`GOAL ${goal.id}`, t, true)))
            .when(Boolean(!goal && plan), (p) => p.child(badge('PLAN', t, false)))
            .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.foreground).child(String(goal?.title || plan?.name || '')))
            .child(div().flex_shrink(0).text_size(10).text_color(t.muted).child(`${done}/${total}`))
        ))
        .children(todos.slice(0, 12).map((item, idx) => {
          const st = stepStateOf(item);
          const isDone = st === 'done', isAct = st === 'active', isFail = st === 'failed';
          const ic = isDone ? 'circle-check' : (isAct ? 'circle-half' : (isFail ? 'alert' : 'circle'));
          const col = isDone ? sem.done : (isAct ? t.accent : (isFail ? sem.blocked : t.dim));
          return h_flex().id(`plan-step-${idx}`).w_full().min_w(0).px(8).py(5).gap(8).items_center().rounded(6)
            .bg(isAct ? alpha(t.foreground, 0.06) : '#00000000')
            .child(uiIcon(ic, 12, col))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5)
              .text_color(isDone ? t.dim : (isAct ? t.foreground : t.muted))
              .when(isAct, (a) => a.font_semibold())
              .child(String(item?.title || item?.text || '')));
        }))
    ))
    .child(
      h_flex().id('plan-strip-head').h(28).px(12).gap(8).items_center().cursor_pointer()
        .hover((s) => s.bg(alpha(t.hover, 0.6)))
        .on_click((_e, cx) => { cx.stop_propagation(); view.planStripOpen = !view.planStripOpen; cx.notify(); })
        .child(uiIcon(finished ? 'circle-check' : 'list-checks', 11.5, finished ? sem.done : t.muted))
        .child(div().flex_shrink(0).text_size(10.5).font_semibold().text_color(finished ? sem.done : t.muted).child(`${done}/${total}`))
        .when(Boolean(goal?.id), (x) => x.child(div().flex_shrink(0).px(5).py(1).rounded(4).bg(alpha(t.accent, 0.14)).text_size(9).font_semibold().text_color(t.accent).child(goal.id)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(finished ? sem.done : (open ? t.muted : t.foreground)).child(open ? '작업 단계 접기' : currentText))
        .child(uiIcon(open ? 'chevron-down' : 'chevron-up', 10.5, t.dim))
    );
};
