import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { alpha } from '../lib/format.js';

export const factoryCanvasPalette = (t, sem) => ({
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
  const hasLive = nodes.some((n) => n.status === 'running' || n.status === 'completed');
  const tone = c.isSwarmCluster
    ? pal.accent
    : (hasFail ? pal.danger : (hasPause ? pal.amber : (hasLive ? pal.emerald : pal.muted)));
  const isVert = orientation === 'vertical';
  const fx = isVert ? c.x - 6 : c.x - 10;
  const fy = isVert ? c.y - 20 : Math.max(4, c.y - 24);
  const fw = isVert ? c.w + 12 : c.w + 20;
  const fh = isVert ? c.h + 26 : c.h + 34;
  return div().absolute().left(fx).top(fy).w(fw).h(fh).rounded(14)
    .bg(alpha(tone, c.isSwarmCluster || hasLive || hasPause || hasFail ? 0.04 : 0.02))
    .border(1).border_color(alpha(tone, c.isSwarmCluster || hasLive || hasPause || hasFail ? 0.38 : 0.24))
    .child(
      h_flex().absolute().left(10).top(-9).max_w(Math.max(80, fw - 20)).h(18).px(7).gap(4).items_center().rounded(99)
        .bg(pal.panel).border(1).border_color(alpha(tone, 0.45))
        .child(div().size(5).rounded(99).flex_shrink(0).bg(tone))
        .child(div().min_w(0).truncate().text_size(8.5).font_semibold().text_color(tone).child(c.label))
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
