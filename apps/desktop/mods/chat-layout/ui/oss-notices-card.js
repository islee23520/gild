import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { alpha, semanticTokens } from '../lib/format.js';
import { ERROR_LOGGER_VERSION } from '../lib/error-logger.js';
import { GILD_APP_LICENSE, GILD_NOTICES_URL, GILD_OSS_DISCLAIMER, GILD_STACK_NOTICES } from '../lib/oss-notices.js';
import { badge, uiIcon } from './primitives.js';

export const renderOssNoticesCard = (view, t) => {
  const sem = semanticTokens(t);
  const open = Boolean(view?.ossNoticesOpen);
  return v_flex().gap(6).p(8).rounded(7).bg(t.surface).border(1).border_color(t.border)
    .child(h_flex().id('cfg-oss-toggle').gap(6).items_center().cursor_pointer().py(1)
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, nextCx) => {
        if (view) view.ossNoticesOpen = !view.ossNoticesOpen;
        nextCx?.notify?.();
      })
      .child(uiIcon('info', 12, t.accent))
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.foreground)
        .child('오픈소스 라이선스 · 사용 기술'))
      .child(badge(`v${ERROR_LOGGER_VERSION} · ${GILD_APP_LICENSE}`, t, false))
      .child(uiIcon(open ? 'chevron-up' : 'chevron-down', 11, t.muted)))
    .when(!open, (e) => e.child(
      div().text_size(9.5).text_color(sem.subtleText).truncate()
        .child(`Herdr · Doriterm · Rust · Node.js · Lucide · Three.js 외 ${GILD_STACK_NOTICES.length}건`)
    ))
    .when(open, (e) => e.child(
      v_flex().gap(5).pt(4).border_t(1).border_color(alpha(t.border, 0.7))
        .children(GILD_STACK_NOTICES.map((item) =>
          v_flex().gap(2).px(7).py(5).rounded(6).bg(t.raised).border(1).border_color(alpha(t.border, 0.65))
            .child(h_flex().gap(6).items_center()
              .child(div().flex_1().min_w(0).truncate().text_size(10).font_semibold().text_color(t.foreground).child(item.name))
              .child(badge(item.license, t, true)))
            .child(div().text_size(9.5).text_color(sem.subtleText).child(item.role))
        ))
        .child(div().text_size(9).text_color(t.dim).child(GILD_OSS_DISCLAIMER))
        .child(div().text_size(9).text_color(sem.subtleText).truncate().child(`THIRD-PARTY-NOTICES: ${GILD_NOTICES_URL}`))
    ));
};
