import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { setShared } from 'herdr';
import { DORI_ACTION_KEY } from '../lib/channels.js';
import { openHcSessionInChat } from '../lib/dori-hc-actions.js';
import { formatDoriHcStatusMeta } from '../lib/dori-hc-sessions.js';
import { alpha } from '../lib/format.js';
import { isCollapsed, toggleCollapsed } from '../lib/sidebar-groups.js';
import { botAvatar, dot, uiIcon } from './primitives.js';

export const renderSidebarDoriSection = ({
  view, t, col, doriTarget, doriSelected, doriHc, doriHcText, doriHcColor, activeTarget, tightSb,
}) => {
  if (!doriTarget) return null;
  const doriHcList = doriHc?.active || [];
  const doriHcOpen = doriHcList.length > 0 && !isCollapsed(col, 'dori:hc', !doriSelected && !activeTarget?.isDoriHc);

  return v_flex().w_full().min_w(0)
    .child(h_flex().id('dori-direct-row').h(34).mx(10).mt(6).px(10).gap(9).items_center().min_w(0).overflow_hidden().rounded(10).cursor_pointer()
      .bg(doriSelected ? alpha(t.foreground, 0.09) : '#00000000')
      .hover((st) => st.bg(doriSelected ? alpha(t.foreground, 0.09) : alpha(t.foreground, 0.05)))
      .on_click((_e, cx) => {
        setShared(DORI_ACTION_KEY, { kind: 'open-direct', seq: Date.now() + Math.random() });
        view.selectItem(doriTarget, false, cx);
      })
      .child(botAvatar(doriTarget.avatarRel, 22, '', t))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(doriTarget.name))
      .when(Boolean(doriHcText), (e) => e.child(
        h_flex().id('dori-hc-sb-toggle').h(20).px(7).gap(3).rounded(99).flex_shrink(0).items_center().justify_center().cursor_pointer()
          .bg(doriHcOpen ? alpha(t.foreground, 0.09) : alpha(t.foreground, 0.05)).text_size(9.5).font_medium().text_color(doriHcColor)
          .hover((st) => st.bg(alpha(t.foreground, 0.1)))
          .on_click((_e, cx) => { cx.stop_propagation(); toggleCollapsed(col, 'dori:hc', !doriSelected && !activeTarget?.isDoriHc); cx.notify(); })
          .child(uiIcon(doriHcOpen ? 'chevron-down' : 'chevron-right', 9, doriHcColor))
          .child(tightSb ? String(doriHc?.counts?.activeCount || doriHcText) : `HC ${doriHcText}`)
      ))
      .when(!doriHcText && doriTarget.status !== 'working', (e) => e.child(div().flex_shrink(0).px(7).py(1.5).rounded(99).bg(alpha(t.foreground, 0.06)).text_size(9.5).font_medium().text_color(t.dim).child('Hub')))
      .when(doriTarget.status === 'working', (e) => e.child(dot('working', t, 6))))
    .when(doriHcOpen, (x) => x.children(doriHcList.slice(0, 12).map((s) => {
      const isSel = activeTarget?.address === s.address;
      const sm = formatDoriHcStatusMeta(s.effectiveStatus);
      return h_flex().id(`sb-dori-hc-${s.address}`).h(26).ml(18).mr(8).mt(1).px(7).gap(6).items_center().min_w(0).rounded(6).cursor_pointer()
        .bg(isSel ? alpha(t.foreground, 0.09) : '#00000000')
        .hover((st) => st.bg(isSel ? alpha(t.foreground, 0.09) : alpha(t.foreground, 0.05)))
        .on_click((_e, cx) => { openHcSessionInChat(s.address); cx.notify(); })
        .child(dot(sm.dot, t, 6))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(isSel ? t.foreground : t.muted).child(s.title || s.key))
        .when(Boolean(s.roleLabel), (e) => e.child(div().max_w(58).truncate().flex_shrink(0).text_size(9.5).text_color(t.dim).child(s.roleLabel)));
    })));
};
