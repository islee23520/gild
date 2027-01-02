import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { alpha } from '../lib/format.js';

export const factoryCanvasPalette = (t, sem) => ({
  dark: Boolean(sem?.dark),
  ground: t.background,
  chrome: t.chrome,
  panel: t.surface,
  raised: t.raised,
  border: alpha(t.border, 0.72),
  borderStrong: alpha(t.foreground, 0.22),
  ink: t.foreground,
  ink2: t.muted,
  muted: sem?.subtleText || t.dim,
  accent: t.accent,
  emerald: sem?.done || t.accent,
  emeraldSoft: alpha(sem?.done || t.accent, 0.12),
  emeraldInk: sem?.done || t.accent,
  amber: sem?.working || t.accent,
  amberSoft: alpha(sem?.working || t.accent, 0.14),
  danger: sem?.blocked || t.accent,
});

export const renderFactoryInlineProgress = ({ curRun, t, sem }) => {
  if (!curRun) return null;
  const pal = factoryCanvasPalette(t, sem);
  const total = Math.max(1, curRun.total || 1);
  const done = Math.min(total, curRun.counts?.completed || 0);
  const running = curRun.counts?.running || 0;
  const trackW = 52;
  const doneW = Math.round((done / total) * trackW);
  const runW = running > 0 ? Math.min(trackW - doneW, Math.max(6, Math.round((running / total) * trackW))) : 0;
  const statLabel = `${running > 0 ? `${running} live · ` : ''}${done}/${curRun.total || 0}`;

  return h_flex().gap(7).items_center().flex_shrink(0)
    .child(h_flex().w(trackW).h(2.5).rounded(99).overflow_hidden().bg(alpha(pal.ink, 0.12))
      .when(doneW > 0, (e) => e.child(div().w(doneW).h_full().bg(pal.emerald)))
      .when(runW > 0, (e) => e.child(div().w(runW).h_full().bg(pal.amber))))
    .child(div().text_size(9.5).font_medium().text_color(running > 0 ? pal.emeraldInk : pal.muted).child(statLabel));
};

export const renderDagStageFrame = (c, orientation, pal) => {
  const nodes = Array.isArray(c?.nodes) ? c.nodes : [];
  const hasFail = nodes.some((n) => n.status === 'failed');
  const hasPause = nodes.some((n) => n.status === 'paused');
  const allDone = nodes.length > 0 && nodes.every((n) => n.status === 'completed');
  const isPrep = c.colIdx === 0 || /ORCH|PREP/i.test(String(c.label || ''));
  const isVerify = /VERIFY|GATE|MONITOR/i.test(String(c.label || ''));
  const sky = pal.dark ? '#38BDF8' : '#0284C7';
  const violet = pal.dark ? '#A78BFA' : '#7C5CFF';
  const tone = hasFail
    ? pal.danger
    : (hasPause
      ? pal.amber
      : (isVerify || allDone ? pal.emerald : (c.isSwarmCluster || c.colIdx === 1 ? violet : (isPrep ? sky : pal.accent))));
  const subtitle = hasFail
    ? 'needs attention'
    : (hasPause
      ? 'waiting for owner approval'
      : (isVerify ? 'checks & ships' : (c.isSwarmCluster ? 'agents build in parallel' : (isPrep ? 'prepares the task' : `${nodes.length} steps`))));
  const isVert = orientation === 'vertical';
  const fx = isVert ? c.x - 8 : c.x - 10;
  const fy = isVert ? c.y - 28 : Math.max(4, c.y - 34);
  const fw = isVert ? c.w + 16 : c.w + 20;
  const fh = isVert ? c.h + 36 : c.h + 44;
  return div().absolute().left(fx).top(fy).w(fw).h(fh).rounded(18)
    .bg(alpha(tone, 0.04))
    .border(1.5).border_color(alpha(tone, 0.55))
    .child(
      h_flex().absolute().left(12).top(6).right(12).gap(6).items_center()
        .child(div().size(6).rounded(99).flex_shrink(0).bg(tone))
        .child(div().min_w(0).truncate().text_size(10.5).font_bold().text_color(pal.ink).child(c.label))
        .child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(pal.muted).child(subtitle))
    );
};

export const renderFactoryInspectorTabs = ({ activeTab, tabs = [], onSelect, t, sem }) => {
  if (!tabs.length) return null;
  const pal = factoryCanvasPalette(t, sem);
  return h_flex().w_full().min_w(0).gap(12).items_center().pb(6).border_b(1).border_color(alpha(t.border, 0.55))
    .children(tabs.map((tab) => {
      const on = tab.id === activeTab;
      return h_flex().id(`fac-insp-tab-${tab.id}`).pb(3).gap(4).items_center().cursor_pointer()
        .border_b(on ? 2 : 0).border_color(pal.accent)
        .text_size(10.5).font_semibold().text_color(on ? pal.ink : pal.muted)
        .hover((s) => s.text_color(pal.ink))
        .on_click((_e, ncx) => onSelect(tab.id, ncx))
        .child(tab.label)
        .when(Boolean(tab.count), (e) => e.child(
          div().text_size(9).font_medium().text_color(on ? pal.accent : pal.muted).child(String(tab.count))
        ));
    }));
};
