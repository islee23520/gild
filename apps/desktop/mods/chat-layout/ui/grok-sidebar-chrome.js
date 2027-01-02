import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { alpha } from '../lib/format.js';
import { personaAvatar } from './persona-avatar.js';
import { dot, statusDot, uiIcon } from './primitives.js';

const fmtQuotaLabel = (raw) => String(raw || '').trim().replace(/^(?:antigravity|agy)$/i, 'AGY').replace(/^claude(?:-code)?$/i, 'Claude').replace(/^codex$/i, 'Codex') || 'Quota';

const DEFAULT_HERO_PERSONAS = [
  { address: 'hero-1', name: 'Architect', role: 'prepares it', provider: 'agy' },
  { address: 'hero-2', name: 'Builder', role: 'builds it', provider: 'codex' },
  { address: 'hero-3', name: 'Reviewer', role: 'ships it', provider: 'claude' },
];

const quotaGlyph = (label, sem, t) => {
  const low = String(label || '').toLowerCase();
  if (low.includes('claude') || low.includes('opus') || low.includes('sonnet')) return { glyph: '*', color: sem.working };
  if (low.includes('codex') || low.includes('gpt') || low.includes('openai')) return { glyph: '○', color: sem.done };
  return { glyph: '◆', color: t.accent };
};

export const renderGrokSidebarHero = ({
  chatAgents = [], machineCount = 1, t, sbChrome, ids = {}, onOpenLauncher, onHideSidebar, stopDrag,
}) => {
  const seeds = (chatAgents.length > 0 ? chatAgents.slice(0, 3) : DEFAULT_HERO_PERSONAS).map((a, idx) => ({
    address: a.address || `hero-${idx}`,
    name: a.name || a.spaceName || 'Builder',
    role: a.role || '',
    provider: a.provider || a.program || 'agy',
  }));
  const sub = `${chatAgents.length} builders · ${machineCount} hosts`;
  const iconBtn = (id, tip, name, onClick, strong = false) =>
    h_flex().id(id).tooltip(tip).size(26).flex_shrink(0).rounded(99).items_center().justify_center().cursor_pointer()
      .bg(strong ? alpha(t.foreground, 0.08) : '#00000000')
      .hover((st) => st.bg(alpha(t.foreground, 0.14)))
      .on_mouse_down('left', stopDrag)
      .on_click(onClick)
      .child(uiIcon(name, 12, strong ? t.foreground : t.muted));

  return v_flex().w_full().min_w(0).flex_shrink(0).pb(6)
    .child(
      h_flex().w_full().h(34).pl(Math.max(12, sbChrome?.padLeft || 12)).pr(10).gap(4).items_center()
        .child(div().flex_1())
        .child(iconBtn(ids.newTab || 'sidebar-new-tab', '새 에이전트 / 빌더 열기', 'plus', onOpenLauncher, true))
        .child(iconBtn(ids.hide || 'sidebar-hide-btn', '사이드바 숨기기', 'panel', onHideSidebar, false))
    )
    .child(
      h_flex().w_full().min_w(0).px(16).pt(2).pb(4).gap(10).items_center()
        .child(
          h_flex().flex_shrink(0).items_center()
            .children(seeds.map((p, idx) =>
              div().ml(idx === 0 ? 0 : -8).rounded(99).p(1).bg(t.chrome)
                .child(personaAvatar(p, null, t, { size: 26, showPresence: false, showTool: false, bgCutout: t.chrome }))
            ))
        )
        .child(
          v_flex().flex_1().min_w(0).gap(1)
            .child(div().w_full().min_w(0).truncate().text_size(14.5).font_bold().text_color(t.foreground).child('Gild Factory'))
            .child(div().w_full().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(sub))
        )
    );
};

export const renderGrokQuickNav = ({
  activeTab, spacesCount = 0, priorityCount = 0, blockedCount = 0, searchOpen = false,
  ids = {}, t, sem, onSearch, onTab, onResume,
}) => {
  const activeBg = sem.dark ? alpha(t.foreground, 0.11) : t.background;
  const navRow = (id, iconName, label, { active = false, count = null, alertCount = 0, onClick }) =>
    h_flex().id(id).h(30).mx(10).px(10).gap(9).items_center().rounded(10).cursor_pointer()
      .bg(active ? activeBg : '#00000000')
      .hover((st) => st.bg(active ? activeBg : alpha(t.foreground, 0.05)))
      .on_click(onClick)
      .child(uiIcon(iconName, 13.5, active ? t.foreground : t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12).when(active, (e) => e.font_semibold()).when(!active, (e) => e.font_medium()).text_color(active ? t.foreground : t.muted).child(label))
      .when(alertCount > 0, (e) => e.child(
        h_flex().gap(3).items_center().flex_shrink(0)
          .child(statusDot(sem.blocked, 5.5))
          .child(div().text_size(10).font_semibold().text_color(sem.blocked).child(String(alertCount)))
      ))
      .when(count != null && alertCount === 0, (e) => e.child(
        div().flex_shrink(0).text_size(11).font_medium().text_color(active ? t.muted : t.dim).child(String(count))
      ));

  return v_flex().id('sb-mode-tabs').w_full().min_w(0).flex_shrink(0).pb(4).gap(1)
    .child(navRow(ids.search || 'sidebar-search-btn', 'search', 'Search', { active: searchOpen, onClick: onSearch }))
    .child(navRow(ids.spaces || 'sb-tab-spaces', 'folder', 'Spaces', { active: activeTab === 'spaces', count: spacesCount, onClick: (_e, cx) => onTab('spaces', cx) }))
    .child(navRow(ids.priority || 'sb-tab-priority', 'bot', 'Builders', { active: activeTab === 'priority', count: priorityCount > 0 ? priorityCount : null, alertCount: blockedCount, onClick: (_e, cx) => onTab('priority', cx) }))
    .child(navRow(ids.sessions || 'sb-tab-sessions', 'message', 'Sessions', { active: activeTab === 'sessions', onClick: (_e, cx) => onTab('sessions', cx) }))
    .child(navRow(ids.history || 'sidebar-history', 'clock', 'Resume', { active: false, onClick: onResume }));
};

export const renderOpenFactoryAccountsWidget = ({ quotas = [], t, sem, onOpenConfig }) => {
  const list = Array.isArray(quotas) ? quotas.filter((q) => q && Number.isFinite(Number(q.pct))).slice(0, 4) : [];
  if (!list.length) return null;
  return v_flex().id('sb-accounts-quotas').w_full().min_w(0).px(14).pt(8).pb(6).gap(5)
    .border_t(1).border_color(alpha(t.border, 0.3))
    .child(div().text_size(9.5).font_semibold().text_color(t.dim).child('ACCOUNTS'))
    .children(list.map((q, idx) => {
      const pct = Math.max(0, Math.min(100, Math.round(Number(q.pct))));
      const label = fmtQuotaLabel(q.label || q.provider || `acct-${idx}`);
      const { glyph, color } = quotaGlyph(label, sem, t);
      const fillW = Math.max(3, Math.round((pct / 100) * 38));
      const pctCol = pct <= 15 ? sem.blocked : (pct <= 35 ? sem.working : t.muted);
      return h_flex().id(`sb-quota-${idx}`).w_full().min_w(0).h(20).gap(6).items_center().rounded(6).cursor_pointer()
        .hover((st) => st.bg(alpha(t.foreground, 0.04)))
        .on_click(onOpenConfig)
        .child(div().w(10).flex_shrink(0).text_center().text_size(11).font_bold().text_color(color).child(glyph))
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.foreground).child(label))
        .child(div().w(38).h(3.5).rounded(99).bg(alpha(t.foreground, 0.1)).overflow_hidden().flex_shrink(0)
          .child(div().w(fillW).h(3.5).rounded(99).bg(color)))
        .child(div().w(28).flex_shrink(0).text_right().text_size(10).font_semibold().text_color(pctCol).child(`${pct}%`));
    }));
};

export const renderGrokSidebarDock = ({
  t, sem, aggStatus, machineCount = 1, workingCount = 0, blockedCount = 0,
  ids = {}, onMachines, onWheel,
}) => {
  const pillId = ids.machinesFooter || 'sidebar-machines-footer';
  const statusMeta = blockedCount > 0
    ? { label: `${blockedCount} blocked`, color: sem.blocked }
    : (workingCount > 0 ? { label: `${workingCount} live`, color: sem.working } : null);

  return h_flex().w_full().h(44).flex_shrink(0).px(10).items_center()
    .border_t(1).border_color(alpha(t.border, 0.3))
    .on_scroll_wheel(onWheel)
    .child(
      h_flex().id(pillId).tooltip('머신 및 플릿 상태').w_full().h(30).px(10).gap(7).rounded(99).items_center().cursor_pointer()
        .bg(alpha(t.foreground, 0.04))
        .hover((st) => st.bg(alpha(t.foreground, 0.09)))
        .on_click(onMachines)
        .child(dot(aggStatus, t, 6))
        .child(uiIcon('globe', 12.5, t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.muted).child(`${machineCount} hosts`))
        .when(Boolean(statusMeta), (e) => e.child(
          div().flex_shrink(0).text_size(10).font_semibold().text_color(statusMeta.color).child(statusMeta.label)
        ))
        .child(uiIcon('chevron-right', 11, t.dim))
    );
};
