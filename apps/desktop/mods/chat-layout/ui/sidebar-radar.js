import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { exec, notify, run } from 'herdr';
import {
  ALLOWED_HANDOFF_PROVIDERS, classifyDesktopAgentRadar, handoffDesktopSession,
} from '../lib/agent-radar.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { dot, uiIcon } from './primitives.js';

const radarChip = (id, label, count, tone, active, t, onClick) =>
  h_flex().id(id).flex_1().min_w(0).h(22).px(5).gap(3).rounded(6).items_center().justify_center().cursor_pointer()
    .bg(active ? alpha(tone, 0.16) : alpha(t.foreground, 0.04))
    .border(1).border_color(active ? alpha(tone, 0.5) : alpha(t.border, 0.5))
    .hover((s) => s.bg(alpha(tone, 0.14)))
    .on_click(onClick)
    .child(div().size(5).rounded(99).flex_shrink(0).bg(count > 0 ? tone : t.dim))
    .child(div().truncate().text_size(9).font_medium().text_color(count > 0 ? t.foreground : t.dim).child(label))
    .child(div().flex_shrink(0).text_size(9).font_semibold().text_color(count > 0 ? tone : t.dim).child(String(count)));

export const renderSidebarRadar = ({
  view, t, cx, chatAgents, changedMap, paneMap, liveTerminals, activeTarget, doriSelected,
}) => {
  const sem = semanticTokens(t);
  const radar = classifyDesktopAgentRadar(chatAgents, changedMap, { nowMs: Date.now(), quietThresholdMin: 5 });
  if (radar.total === 0) return null;
  const hasAttention = radar.attentionItems.length > 0;
  const open = Boolean(view.radarOpen && hasAttention);
  const pickerAddr = view.radarHandoffAddr || '';
  const busyAddr = view.radarHandoffBusy || '';
  const toggleOpen = (_ev, nextCx) => {
    nextCx?.stop_propagation?.();
    if (!hasAttention) return;
    view.radarOpen = !view.radarOpen;
    if (!view.radarOpen) view.radarHandoffAddr = '';
    nextCx?.notify?.();
  };

  const focusItem = (it, nextCx) => {
    nextCx?.stop_propagation?.();
    const matched = paneMap?.get?.(it.address)
      || (Array.isArray(liveTerminals) ? liveTerminals.find((lt) => lt?.address === it.address) : null)
      || it;
    if (view.selectItem) view.selectItem(matched, false, nextCx);
    else run('terminal.peek', { terminal: it.address });
  };

  const startHandoff = (it, provider, nextCx) => {
    nextCx?.stop_propagation?.();
    if (view.radarHandoffBusy) return;
    view.radarHandoffBusy = it.address;
    view.radarHandoffAddr = '';
    nextCx?.notify?.();
    const hc = (args, opts) => exec('hc', args, opts);
    nextCx.spawn(async (spCx) => {
      try {
        await handoffDesktopSession(it, provider, { hc, notify });
      } finally {
        view.radarHandoffBusy = '';
        spCx?.notify?.();
      }
    });
  };

  return v_flex().id('sidebar-radar').w_full().min_w(0).px(8).py(6).gap(5)
    .border_b(1).border_color(alpha(t.border, 0.55))
    .child(
      h_flex().w_full().min_w(0).gap(4).items_center()
        .child(radarChip('radar-needs', '확인', radar.counts.needs, sem.blocked, open && radar.counts.needs > 0, t, toggleOpen))
        .child(radarChip('radar-quiet', '정체', radar.counts.quiet, sem.working, open && radar.counts.quiet > 0, t, toggleOpen))
        .child(radarChip('radar-work', '작업', radar.counts.work, t.accent, false, t, toggleOpen))
        .child(radarChip('radar-done', '완료', radar.counts.done, sem.done, false, t, toggleOpen))
        .when(hasAttention, (e) => e.child(
          h_flex().id('radar-toggle').size(18).flex_shrink(0).items_center().justify_center().rounded(4).cursor_pointer()
            .hover((s) => s.bg(t.hover)).on_click(toggleOpen)
            .child(uiIcon(open ? 'chevron-down' : 'chevron-right', 10, t.dim))
        ))
    )
    .when(open, (e) => e.child(
      v_flex().id('radar-attention-list').w_full().min_w(0).gap(4)
        .children(radar.attentionItems.slice(0, 8).map((it) => {
          const isNeeds = it.kind === 'needs';
          const selected = !doriSelected && activeTarget?.address === it.address;
          const pickerOpen = pickerAddr === it.address;
          const busy = busyAddr === it.address;
          const tone = isNeeds ? sem.blocked : sem.working;
          return v_flex().id(`radar-row-${it.address}`).w_full().min_w(0).gap(3).p(5).rounded(6)
            .bg(selected ? t.selected : alpha(tone, 0.06))
            .border(1).border_color(selected ? t.accent : alpha(tone, 0.25))
            .child(
              h_flex().w_full().min_w(0).gap(5).items_center()
                .child(h_flex().flex_1().min_w(0).gap(5).items_center().cursor_pointer().on_click((_ev, nextCx) => focusItem(it, nextCx))
                  .child(dot(isNeeds ? 'blocked' : 'working', t, 6))
                  .child(div().flex_1().min_w(0).truncate().text_size(10).font_semibold().text_color(t.foreground).child(it.name))
                  .child(div().flex_shrink(0).text_size(9).text_color(tone).child(it.idleLabel)))
                .child(
                  h_flex().id(`radar-ho-btn-${it.address}`).h(18).px(5).gap(2).flex_shrink(0).items_center().rounded(4).cursor_pointer()
                    .bg(pickerOpen ? alpha(t.accent, 0.2) : alpha(t.foreground, 0.06))
                    .border(1).border_color(pickerOpen ? t.accent : alpha(t.border, 0.6))
                    .text_size(8.5).font_semibold().text_color(pickerOpen ? t.accent : t.muted)
                    .hover((s) => s.bg(alpha(t.accent, 0.16)).text_color(t.accent))
                    .on_click((_ev, nextCx) => {
                      nextCx?.stop_propagation?.();
                      view.radarHandoffAddr = pickerOpen ? '' : it.address;
                      nextCx?.notify?.();
                    })
                    .child(uiIcon('arrow-left-right', 9, pickerOpen ? t.accent : t.muted))
                    .child(busy ? '전송…' : '핸드오프')
                )
            )
            .when(pickerOpen, (x) => x.child(
              h_flex().id(`radar-ho-pick-${it.address}`).w_full().gap(3).pt(2).flex_wrap().items_center()
                .children(ALLOWED_HANDOFF_PROVIDERS.map((prov) =>
                  h_flex().id(`radar-ho-${it.address}-${prov}`).h(18).px(6).rounded(4).items_center().cursor_pointer()
                    .bg(t.raised).border(1).border_color(alpha(t.border, 0.8))
                    .text_size(9).font_semibold().text_color(t.foreground)
                    .hover((s) => s.bg(alpha(t.accent, 0.18)).border_color(t.accent).text_color(t.accent))
                    .on_click((_ev, nextCx) => startHandoff(it, prov, nextCx))
                    .child(prov)
                ))
            ));
        }))
    ));
};
