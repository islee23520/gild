import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { setShared } from 'herdr';
import { updateActiveDraft } from '../lib/draft-sync.js';
import { alpha } from '../lib/format.js';
import { insertMention } from '../lib/mentions.js';
import { badge, dot } from './primitives.js';

const MAX_ROWS = 8;

export const renderMentionMenu = (ctx) => {
  const { view, t, target, mentionItems = [], mentionDet } = ctx;
  const n = mentionItems.length;
  const sel = n > 0 ? Math.max(0, Math.min(view.mentionSel || 0, n - 1)) : 0;
  const maxTop = Math.max(0, n - MAX_ROWS);
  let top = Math.max(0, Math.min(view.mentionTop || 0, maxTop));
  if (sel < top) top = sel;
  else if (sel >= top + MAX_ROWS) top = sel - MAX_ROWS + 1;
  view.mentionTop = top;
  const visible = mentionItems.slice(top, top + MAX_ROWS);
  const isDori = Boolean(target?.isDori);

  return v_flex().id('mention-menu').mx(18).mb(4).p(4).rounded(8)
    .bg(t.popover).border(1).border_color(t.border).shadow_md()
    .child(h_flex().px(8).pt(2).pb(5).mb(2).gap(6).items_center().border_b(1).border_color(alpha(t.border, 0.5))
      .child(div().text_size(11).font_semibold().text_color(t.accent).child(isDori ? '# 스페이스 · HC 세션 태그' : '# 다른 워크스페이스 · 에이전트 불러오기'))
      .child(badge(n > MAX_ROWS ? `${top + 1}–${top + visible.length}/${n}` : String(n), t, true))
      .child(div().flex_1())
      .child(div().text_size(10).text_color(t.dim).child('↑↓ · Tab/Enter · Esc')))
    .when(n === 0, (e) => e.child(
      div().px(10).py(7).text_size(11).text_color(t.dim).child(isDori ? '일치하는 스페이스·세션이 없습니다.' : '일치하는 라이브 HC 세션이 없습니다.')
    ))
    .when(visible.length > 0, (e) => e.child(
      v_flex().gap(1).children(visible.map((item, k) => {
        const idx = top + k;
        const on = idx === sel;
        const isSess = item.kind === 'session';
        const subText = isSess ? [item.name, item.where && item.where !== item.name ? item.where : '', item.folder].filter(Boolean).join(' · ') : item.folder;
        return h_flex().id(`mention-row-${idx}`).h(28).px(8).gap(6).items_center().rounded(6).cursor_pointer()
          .bg(on ? t.selected : '#00000000')
          .hover((st) => st.bg(on ? t.selected : t.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); insertMention(view, mentionDet, item, cx, { updateActiveDraft, setShared }); })
          .child(dot(item.status, t))
          .child(div().flex_shrink(0).text_size(11.5).font_semibold().text_color(on ? t.foreground : t.muted).child(item.tag))
          .when(isSess && Boolean(item.agent), (el) => el.child(badge(item.agent, t, false)))
          .child(badge(item.machine, t, Boolean(item.machineRaw)))
          .when(!isSess && Boolean(item.primaryAddr), (el) => el.child(badge(item.primaryAddr, t, false)))
          .when(Boolean(item.isCurrent), (el) => el.child(badge('현재', t, true)))
          .when(Boolean(subText), (el) => el.child(
            div().flex_1().min_w(0).truncate().text_size(10).text_color(t.dim).child(subText)
          ));
      }))
    ));
};
