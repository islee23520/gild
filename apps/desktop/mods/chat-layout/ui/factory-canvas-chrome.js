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

const MODE_DEFS = [
  { id: 'hybrid', label: '통합' },
  { id: 'dag', label: 'DAG' },
  { id: 'swarm', label: 'Swarm' },
];

export const renderFactoryInlineProgress = ({ curRun, t, sem }) => {
  if (!curRun) return null;
  const pal = factoryCanvasPalette(t, sem);
  const total = Math.max(1, curRun.total || 1);
  const done = curRun.counts?.completed || 0;
  const running = curRun.counts?.running || 0;
  const cells = 10;
  const doneCells = Math.min(cells, Math.round((done / total) * cells));
  const runCells = running > 0 ? Math.min(cells - doneCells, Math.max(1, Math.round((running / total) * cells))) : 0;
  const statLabel = `${running > 0 ? `${running} live · ` : ''}${done}/${curRun.total || 0}`;

  return h_flex().gap(6).items_center().flex_shrink(0)
    .child(h_flex().gap(2).items_center().children(Array.from({ length: cells }, (_, i) => {
      const col = i < doneCells ? pal.emerald : (i < doneCells + runCells ? pal.amber : alpha(pal.ink, 0.12));
      return div().w(6).h(5).rounded(2).bg(col);
    })))
    .child(div().text_size(9.5).font_medium().text_color(running > 0 ? pal.emeraldInk : pal.muted).child(statLabel));
};

export const renderFactoryModeSwitch = ({ view, t, sem }) => {
  const pal = factoryCanvasPalette(t, sem);
  const mode = view.factoryCanvasMode || 'hybrid';
  return h_flex().p(2).gap(2).items_center().rounded(6).bg(pal.raised).border(1).border_color(pal.border)
    .children(MODE_DEFS.map((m) => {
      const on = m.id === mode;
      return h_flex().id(`fac-mode-${m.id}`).h(18).px(6).rounded(4).items_center().cursor_pointer()
        .bg(on ? alpha(pal.accent, 0.18) : '#00000000')
        .text_size(9).font_semibold().text_color(on ? pal.ink : pal.muted)
        .hover((s) => s.text_color(pal.ink))
        .on_click((_e, ncx) => { view.factoryCanvasMode = m.id; ncx.notify(); })
        .child(m.label);
    }));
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
