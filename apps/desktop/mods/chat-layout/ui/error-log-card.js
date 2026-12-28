import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { notify, shared } from 'herdr';
import { ERRORS_SHARED_KEY, clearLayoutErrors, formatErrorReport } from '../lib/error-logger.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { uiIcon } from './primitives.js';

const shortFrame = (stack) => String(stack || '')
  .split('\n')
  .map((s) => s.trim())
  .find((s) => s && !s.startsWith('Error')) || '';

export const renderErrorLogCard = ({ t }) => {
  const sem = semanticTokens(t);
  const st = shared(ERRORS_SHARED_KEY) || {};
  const entries = Array.isArray(st.entries) ? st.entries : [];
  const errCount = Number(st.errorCount) || 0;
  const recent = entries.slice(-4).reverse();

  return v_flex().id('sw-error-log-sec').gap(6)
    .child(div().px(2).pt(6).text_size(10).font_semibold().text_color(t.muted).child('ERROR DIAGNOSTICS'))
    .child(v_flex().id('sw-error-log-card').px(10).py(9).gap(7).rounded(8)
      .bg(t.surface).border(1).border_color(errCount > 0 ? alpha(sem.blocked, 0.45) : t.border)
      .child(h_flex().gap(8).items_center()
        .child(uiIcon(errCount > 0 ? 'alert' : 'check', 13, errCount > 0 ? sem.blocked : sem.done))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_size(11.5).font_semibold().text_color(t.foreground).truncate()
            .child(errCount > 0 ? `수집된 에러 ${errCount}건` : '수집된 런타임 에러 없음'))
          .child(div().text_size(9.5).text_color(t.dim).truncate()
            .child(st.logPath ? `${st.logPath}` : 'errors.jsonl 자동 기록')))
        .when(entries.length > 0, (e) => e
          .child(h_flex().id('sw-err-copy').h(22).px(7).rounded(5).items_center().justify_center().cursor_pointer()
            .bg(alpha(t.accent, 0.16)).border(1).border_color(alpha(t.accent, 0.4))
            .text_size(9.5).font_semibold().text_color(t.accent)
            .hover((s) => s.bg(alpha(t.accent, 0.26)))
            .on_click((_ev, cx) => {
              cx?.write_to_clipboard?.(formatErrorReport(st));
              notify({ title: '에러 로그 복사됨', body: `${entries.length}건 진단 요약을 클립보드에 복사했습니다.`, level: 'info' });
            }).child('복사'))
          .child(h_flex().id('sw-err-clear').h(22).px(7).rounded(5).items_center().justify_center().cursor_pointer()
            .bg(t.raised).border(1).border_color(t.border)
            .text_size(9.5).font_medium().text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_ev, cx) => { clearLayoutErrors(cx); cx.notify(); }).child('지우기'))))
      .when(recent.length > 0, (e) => e.child(
        v_flex().gap(4).pt(4).border_t(1).border_color(alpha(t.border, 0.55))
          .children(recent.map((it, idx) => {
            const frame = shortFrame(it.stack);
            return v_flex().id(`sw-err-item-${idx}`).p(6).gap(1.5).rounded(6).bg(alpha(t.foreground, 0.03))
              .child(h_flex().gap(5).items_center()
                .child(div().text_size(9.5).font_semibold().text_color(it.level === 'warn' ? sem.working : sem.blocked)
                  .child(`${it.scope || 'render'}:${it.role || 'feed'}${it.repeat > 1 ? ` ×${it.repeat}` : ''}`))
                .child(div().flex_1())
                .child(div().text_size(9).text_color(t.dim).child(String(it.ts || '').slice(11, 19))))
              .child(div().w_full().min_w(0).truncate().text_size(10).text_color(t.foreground).child(String(it.message || '')))
              .when(Boolean(frame), (x) => x.child(div().w_full().min_w(0).truncate().text_size(9).text_color(t.dim).child(frame)));
          }))
      )));
};
