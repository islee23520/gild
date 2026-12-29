import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { setShared, shared } from 'herdr';
import { DORI_ACTION_KEY, DORI_FEED_KEY, DORI_FEED_REV_KEY } from '../lib/channels.js';
import { openHcSessionInChat } from '../lib/dori-hc-actions.js';
import { formatDoriHcStatusMeta } from '../lib/dori-hc-sessions.js';
import { formatDoriSourceLabel } from '../lib/dori-state.js';
import { attachLinkedLanesToThreads, formatThreadChipLabel } from '../lib/dori-thread-links.js';
import { collectDoriThreads } from '../lib/dori-threads.js';
import { alpha } from '../lib/format.js';
import { isCollapsed, toggleCollapsed } from '../lib/sidebar-groups.js';
import { resolveSidebarDoriFeedMemo, resolveSidebarDoriThreadsMemo } from '../lib/sidebar-render-cache.js';
import { botAvatar, dot, uiIcon } from './primitives.js';

export const renderSidebarDoriSection = ({
  view, t, sem, col, doriTarget, doriSelected, doriHc, doriHcText, doriHcColor, activeTarget, tightSb,
}) => {
  if (!doriTarget) return null;
  const doriHcList = doriHc?.active || [];
  const doriHcOpen = doriHcList.length > 0 && !isCollapsed(col, 'dori:hc', !doriSelected && !activeTarget?.isDoriHc);
  const feed = resolveSidebarDoriFeedMemo(view, () => shared(DORI_FEED_KEY), Date.now(), shared(DORI_FEED_REV_KEY));
  const threads = resolveSidebarDoriThreadsMemo(view, feed, doriTarget.machine || null, collectDoriThreads, attachLinkedLanesToThreads, formatDoriSourceLabel);
  const threadsOpen = threads.length > 0 && !isCollapsed(col, 'dori:threads', !doriSelected);

  return v_flex().w_full().min_w(0)
    .child(h_flex().id('dori-direct-row').h(34).mx(6).mt(4).px(8).gap(6).items_center().min_w(0).overflow_hidden().rounded(7).cursor_pointer()
      .bg(doriSelected ? alpha(t.foreground, 0.09) : '#00000000')
      .hover((st) => st.bg(doriSelected ? alpha(t.foreground, 0.09) : alpha(t.foreground, 0.05)))
      .on_click((_e, cx) => {
        setShared(DORI_ACTION_KEY, { kind: 'open-direct', seq: Date.now() + Math.random() });
        view.selectItem(doriTarget, false, cx);
      })
      .child(botAvatar(doriTarget.avatarRel, 20, '', t))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(doriTarget.name))
      .when(threads.length > 0, (e) => e.child(
        h_flex().id('dori-th-sb-toggle').tooltip(`외부 스레드 세션 ${threads.length}개`).h(18).px(4).gap(2).rounded(4).flex_shrink(0).items_center().justify_center().cursor_pointer()
          .bg(threadsOpen ? alpha(t.accent, 0.14) : '#00000000').text_size(9.5).font_medium().text_color(threadsOpen ? t.accent : t.muted)
          .hover((st) => st.bg(alpha(t.foreground, 0.08)))
          .on_click((_e, cx) => { cx.stop_propagation(); toggleCollapsed(col, 'dori:threads', !doriSelected); cx.notify(); })
          .child(uiIcon(threadsOpen ? 'chevron-down' : 'chevron-right', 9, threadsOpen ? t.accent : t.muted))
          .child(tightSb ? String(threads.length) : `스레드 ${threads.length}`)
      ))
      .when(Boolean(doriHcText), (e) => e.child(
        h_flex().id('dori-hc-sb-toggle').h(18).px(4).gap(2).rounded(4).flex_shrink(0).items_center().justify_center().cursor_pointer()
          .bg(doriHcOpen ? alpha(t.foreground, 0.07) : '#00000000').text_size(9.5).font_medium().text_color(doriHcColor)
          .hover((st) => st.bg(alpha(t.foreground, 0.08)))
          .on_click((_e, cx) => { cx.stop_propagation(); toggleCollapsed(col, 'dori:hc', !doriSelected && !activeTarget?.isDoriHc); cx.notify(); })
          .child(uiIcon(doriHcOpen ? 'chevron-down' : 'chevron-right', 9, doriHcColor))
          .child(tightSb ? String(doriHc?.counts?.activeCount || doriHcText) : `HC ${doriHcText}`)
      ))
      .when(!doriHcText && threads.length === 0 && doriTarget.status !== 'working', (e) => e.child(div().flex_shrink(0).text_size(10).text_color(t.dim).child('Hub')))
      .when(doriTarget.status === 'working', (e) => e.child(dot('working', t, 6))))
    .when(threadsOpen, (x) => x.children(threads.slice(0, 8).map((th, idx) =>
      h_flex().id(`sb-dori-th-${idx}`).h(25).ml(18).mr(8).mt(1).px(7).gap(5).items_center().min_w(0).rounded(6).cursor_pointer()
        .hover((st) => st.bg(alpha(t.foreground, 0.05)))
        .on_click((_e, cx) => {
          setShared(DORI_ACTION_KEY, { kind: 'open-thread', source: th.source, threadKey: th.key, seq: Date.now() + Math.random() });
          view.selectItem(doriTarget, false, cx);
        })
        .child(uiIcon('message', 10, th.linkedLane ? sem.done : t.accent))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(formatThreadChipLabel(th, 22)))
        .when(Boolean(th.linkedLane?.key), (e) => e.child(div().flex_shrink(0).text_size(9).font_semibold().text_color(sem.done).child('HC')))
        .when(!th.linkedLane && th.count > 0, (e) => e.child(div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(String(th.count))))
    )))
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
