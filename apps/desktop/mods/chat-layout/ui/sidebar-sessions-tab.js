import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, checking, exec, hc, machines, notify, panes, readTextFile, run, setShared, terminals } from 'herdr';
import { emitFeedPulse } from '../lib/feed-sync.js';
import {
  ensureFleetViewState, filterFleetSessions, formatFleetSessionTime,
  loadFleetSessions, mergeFleetSessions, openOrResumeFleetSession,
} from '../lib/fleet-sessions.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { dot, reloadBtn, uiIcon, uiSpinner } from './primitives.js';

const MAX_RENDERED_SESSIONS = 45;
const PROV_TABS = [
  { id: 'all', label: 'All' },
  { id: 'agy', label: 'AGY' },
  { id: 'codex', label: 'Codex' },
  { id: 'claude', label: 'Claude' },
];

const fleetDeps = () => ({ appHome, checking, exec, hc, machines, notify, panes, readTextFile, run, setShared, terminals, emitFeedPulse });

const providerLabel = (prov) => (prov === 'agy' ? 'AGY' : (prov === 'codex' ? 'CDX' : (prov === 'claude' ? 'CLD' : prov.toUpperCase())));

export const renderSidebarSessionsTab = ({ view, t, cx, liveTerminals = [], query = '', activeTarget = null }) => {
  const sem = semanticTokens(t);
  const st = ensureFleetViewState(view);
  const deps = fleetDeps();
  if (!st.fetchedAt && !st.loading && cx) {
    loadFleetSessions(view, cx, deps, { force: false });
  }
  const merged = mergeFleetSessions({ perMachineResults: st.rawPerMachine, liveTerminals });
  const filtered = filterFleetSessions(merged, { provider: st.provider || 'all', query });
  const visible = filtered.slice(0, MAX_RENDERED_SESSIONS);
  const activeAddr = activeTarget && !activeTarget.isDori && !activeTarget.isRoom ? (activeTarget.address || '') : '';
  const liveCount = filtered.filter((s) => s.isLive).length;
  const now = Date.now();

  const filterPill = (item) => {
    const on = (st.provider || 'all') === item.id;
    return h_flex().id(`sb-sess-f-${item.id}`).flex_1().h(20).px(4).rounded(5).items_center().justify_center().cursor_pointer()
      .bg(on ? alpha(t.accent, 0.18) : '#00000000')
      .border(1).border_color(on ? alpha(t.accent, 0.5) : alpha(t.border, 0.6))
      .text_size(9.5).font_semibold().text_color(on ? t.accent : t.muted)
      .hover((s) => s.bg(on ? alpha(t.accent, 0.24) : alpha(t.foreground, 0.06)).text_color(on ? t.accent : t.foreground))
      .on_click((_e, ncx) => { st.provider = item.id; ncx.notify(); })
      .child(item.label);
  };

  const renderRow = (s, idx) => {
    const isSel = Boolean(s.isLive && s.liveAddress && s.liveAddress === activeAddr);
    const isResuming = st.resumingKey === s.key;
    const isAgy = s.provider === 'agy';
    const provTone = isAgy ? t.accent : (s.provider === 'codex' ? sem.done : sem.working);
    const metaParts = [s.machineLabel];
    if (s.folder) metaParts.push(`#${s.folder}`);
    if (s.isLive && s.liveAddress) metaParts.push(s.liveAddress);
    const metaText = metaParts.join(' · ');
    const timeText = formatFleetSessionTime(s.time, now);
    const tip = `${s.title}\n${s.machineLabel} · ${s.cwd || s.id}\n${s.isLive ? '실행 중 (클릭해 바로 이동)' : '종료됨 (클릭해 워크스페이스 이어가기)'}`;

    return h_flex().id(`sb-sess-row-${idx}`).tooltip(tip).mx(6).px(8).py(6).gap(7).items_center().min_w(0).overflow_hidden().rounded(7).cursor_pointer()
      .bg(isSel ? alpha(t.foreground, 0.09) : '#00000000')
      .hover((h) => h.bg(isSel ? alpha(t.foreground, 0.09) : alpha(t.foreground, 0.05)))
      .on_click((_e, ncx) => { openOrResumeFleetSession(view, s, ncx, deps); })
      .child(h_flex().h(18).px(4).rounded(4).flex_shrink(0).items_center().justify_center()
        .bg(alpha(provTone, 0.14)).border(1).border_color(alpha(provTone, 0.35))
        .text_size(8.5).font_semibold().text_color(provTone)
        .child(providerLabel(s.provider)))
      .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(1)
        .child(div().w_full().min_w(0).truncate().text_size(11.5).font_medium().text_color(isSel || s.isLive ? t.foreground : t.muted).child(s.title))
        .child(div().w_full().min_w(0).truncate().text_size(9.5).text_color(t.dim).child(metaText)))
      .child(isResuming
        ? uiSpinner(11, t.accent)
        : (s.isLive
          ? h_flex().h(17).px(4).gap(3).rounded(4).flex_shrink(0).items_center()
              .bg(alpha(sem.done, 0.14)).border(1).border_color(alpha(sem.done, 0.4))
              .child(dot(s.liveStatus || 'done', t, 5))
              .child(div().text_size(8.5).font_semibold().text_color(sem.done).child('LIVE'))
          : div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(timeText || '—')));
  };

  return v_flex().id('sb-sessions-panel').w_full().min_w(0).gap(2)
    .child(h_flex().id('sec-sessions-hdr').h(24).mt(4).px(12).gap(5).items_center()
      .child(div().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.dim).child(liveCount > 0 ? `전체 세션 · ${liveCount} LIVE` : '전체 머신 세션'))
      .child(div().flex_1())
      .when(st.machineCount > 0, (e) => e.child(div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(`${st.machineCount}대`)))
      .child(reloadBtn('sb-sess-refresh', st.loading, t, (_e, ncx) => {
        ncx.stop_propagation();
        loadFleetSessions(view, ncx, deps, { force: true });
      }, '전체 머신 세션 새로고침')))
    .child(h_flex().id('sb-sess-filters').mx(8).mb(3).gap(3).items_center().children(PROV_TABS.map(filterPill)))
    .when(st.loading && merged.length === 0, (e) => e.child(
      h_flex().px(12).py(10).gap(6).items_center()
        .child(uiSpinner(11, t.accent))
        .child(div().text_size(11).text_color(t.muted).child('연결된 모든 머신 세션 조회 중…'))
    ))
    .when(!st.loading && visible.length === 0, (e) => e.child(
      v_flex().mx(8).p(10).gap(4).rounded(7).bg(t.surface).border(1).border_color(alpha(t.border, 0.6))
        .child(h_flex().gap(5).items_center()
          .child(uiIcon('clock', 11, t.dim))
          .child(div().text_size(11).font_medium().text_color(t.muted).child(query ? '검색 조건에 맞는 세션이 없습니다.' : '표시할 최근 세션이 없습니다.')))
        .when(st.failedMachines.length > 0, (x) => x.child(div().text_size(9.5).text_color(sem.blocked).child(`조회 실패: ${st.failedMachines.join(', ')}`)))
    ))
    .when(visible.length > 0, (e) => e.child(v_flex().w_full().min_w(0).gap(1).children(visible.map(renderRow))));
};
