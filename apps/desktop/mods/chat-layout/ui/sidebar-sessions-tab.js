import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, checking, exec, hc, machines, notify, panes, readTextFile, run, setShared, terminals } from 'herdr';
import { emitFeedPulse } from '../lib/feed-sync.js';
import {
  archiveKeyForFleetSession, ensureFleetViewState, filterFleetSessions, formatFleetSessionTime,
  loadFleetSessions, mergeFleetSessions, openOrResumeFleetSession, partitionFleetSessions,
} from '../lib/fleet-sessions.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { toggleArchiveAndSave, unarchiveAndSave } from '../lib/sidebar-archive.js';
import { isCollapsed, toggleCollapsed } from '../lib/sidebar-groups.js';
import { dot, reloadBtn, uiIcon, uiSpinner } from './primitives.js';
import { iconBtn, saveSidebarState } from './sidebar-projects.js';

const DEFAULT_RENDERED_SESSIONS = 20;
const MAX_ARCHIVED_SESSIONS = 15;
const PROV_LABELS = { agy: 'AGY', codex: 'CDX', claude: 'CLD', omo: 'OMO', opencode: 'OPC' };

const fleetDeps = () => ({ appHome, checking, exec, hc, machines, notify, panes, readTextFile, run, setShared, terminals, emitFeedPulse });

const providerLabel = (prov) => PROV_LABELS[prov] || String(prov || '').toUpperCase().slice(0, 3);

const providerTone = (prov, t, sem) => {
  if (prov === 'agy') return t.accent;
  if (prov === 'codex') return sem.done;
  if (prov === 'claude') return sem.working;
  if (prov === 'omo') return sem.laneColors?.[2] || t.accent;
  return sem.laneColors?.[3] || sem.info;
};

export const renderSidebarSessionsTab = ({
  view, t, cx, col: colArg, liveTerminals = [], query = '', activeTarget = null, sidebarState = null, archivedSet = null,
}) => {
  const sem = semanticTokens(t);
  const st = ensureFleetViewState(view);
  const deps = fleetDeps();
  if (!st.fetchedAt && !st.loading && cx) {
    loadFleetSessions(view, cx, deps, { force: false });
  }
  const col = colArg || view.collapsed || (view.collapsed = new Map());
  const effArchivedSet = archivedSet instanceof Set
    ? archivedSet
    : new Set((sidebarState?.archived || []).map((e) => e.key));
  const liveSig = liveTerminals.map((tm) => `${tm.address}:${tm.status || ''}`).join('|');
  const archSig = Array.from(effArchivedSet).sort().join('|');
  const memoKey = `${st.rev || 0}|${st.rawPerMachine.length}|${liveSig}|${query}|${archSig}`;
  let memo = view._fleetRenderMemo;
  if (!memo || memo.key !== memoKey) {
    const merged = mergeFleetSessions({ perMachineResults: st.rawPerMachine, liveTerminals });
    const matched = filterFleetSessions(merged, { query });
    const part = partitionFleetSessions(matched, effArchivedSet);
    memo = { key: memoKey, mergedCount: merged.length, active: part.active, archived: part.archived };
    view._fleetRenderMemo = memo;
  }
  const { mergedCount, active, archived } = memo;
  const limit = Math.max(DEFAULT_RENDERED_SESSIONS, Number(view._fleetSessionLimit) || DEFAULT_RENDERED_SESSIONS);
  const visible = active.slice(0, limit);
  const moreCount = Math.max(0, active.length - visible.length);
  const activeAddr = activeTarget && !activeTarget.isDori && !activeTarget.isRoom ? (activeTarget.address || '') : '';
  const liveCount = active.filter((s) => s.isLive).length;
  const now = Date.now();
  const archiveFolded = isCollapsed(col, 'sec:sessions-archived', true);

  const archiveSession = (s, ncx) => saveSidebarState(
    ncx,
    (d) => toggleArchiveAndSave({ key: archiveKeyForFleetSession(s), kind: 'item', id: s.id, label: s.title, folder: s.cwd }, d),
  );
  const restoreSession = (s, ncx) => saveSidebarState(
    ncx,
    (d) => unarchiveAndSave(archiveKeyForFleetSession(s), d),
  );

  const renderRow = (s, idx) => {
    const isSel = Boolean(s.isLive && s.liveAddress && s.liveAddress === activeAddr);
    const isResuming = st.resumingKey === s.key;
    const isArch = effArchivedSet.has(archiveKeyForFleetSession(s));
    const provTone = providerTone(s.provider, t, sem);
    const metaParts = [s.machineLabel];
    if (s.folder) metaParts.push(`#${s.folder}`);
    if (s.isLive && s.liveAddress) metaParts.push(s.liveAddress);
    const metaText = metaParts.join(' · ');
    const timeText = formatFleetSessionTime(s.time, now);
    const tip = `${s.title}\n${s.machineLabel} · ${s.cwd || s.id}\n${s.isLive ? '실행 중 (클릭해 바로 이동)' : '종료됨 (클릭해 워크스페이스 이어가기)'}`;

    return h_flex().id(`sb-sess-row-${idx}`).tooltip(tip).mx(6).px(8).py(6).gap(6).items_center().min_w(0).overflow_hidden().rounded(7).cursor_pointer()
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
          : div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(timeText || '—')))
      .child(iconBtn(`sb-sess-arch-${idx}`, isArch ? 'eye' : 'eye-off', t, (ncx) => archiveSession(s, ncx), t.dim, isArch ? '보관함에서 복원' : '보관함으로 이동'));
  };

  const renderArchivedRow = (s, idx) => {
    const provTone = providerTone(s.provider, t, sem);
    const metaText = [s.machineLabel, s.folder ? `#${s.folder}` : ''].filter(Boolean).join(' · ');
    const stop = (_e, ncx) => ncx.stop_propagation();
    return h_flex().id(`sb-sess-arch-row-${idx}`).mx(6).px(8).py(5).gap(6).items_center().min_w(0).overflow_hidden().rounded(6)
      .hover((h) => h.bg(alpha(t.foreground, 0.04)))
      .child(h_flex().h(16).px(3.5).rounded(4).flex_shrink(0).items_center().justify_center()
        .bg(alpha(provTone, 0.09)).border(1).border_color(alpha(provTone, 0.25))
        .text_size(8).font_semibold().text_color(t.dim)
        .child(providerLabel(s.provider)))
      .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(0.5)
        .child(div().w_full().min_w(0).truncate().text_size(11).text_color(t.dim).child(s.title))
        .when(Boolean(metaText), (e) => e.child(div().w_full().min_w(0).truncate().text_size(9).text_color(t.dim).child(metaText))))
      .child(h_flex().id(`sb-sess-restore-${idx}`).tooltip('세션 목록으로 복원').h(20).px(6).gap(3).rounded(4).flex_shrink(0).items_center().cursor_pointer()
        .bg(alpha(t.foreground, 0.06)).border(1).border_color(alpha(t.border, 0.6))
        .text_size(9.5).font_medium().text_color(t.muted)
        .hover((h) => h.bg(alpha(t.accent, 0.16)).border_color(alpha(t.accent, 0.45)).text_color(t.foreground))
        .on_mouse_down('left', stop).on_mouse_up('left', stop)
        .on_click((_e, ncx) => { ncx.stop_propagation(); restoreSession(s, ncx); })
        .child(uiIcon('rotate', 9.5, t.muted))
        .child('복원'));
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
    .when(st.loading && mergedCount === 0, (e) => e.child(
      h_flex().px(12).py(10).gap(6).items_center()
        .child(uiSpinner(11, t.accent))
        .child(div().text_size(11).text_color(t.muted).child('연결된 모든 머신 세션 조회 중…'))
    ))
    .when(!st.loading && visible.length === 0, (e) => e.child(
      v_flex().mx(8).p(10).gap(4).rounded(7).bg(t.surface).border(1).border_color(alpha(t.border, 0.6))
        .child(h_flex().gap(5).items_center()
          .child(uiIcon('clock', 11, t.dim))
          .child(div().text_size(11).font_medium().text_color(t.muted).child(
            query ? '검색 조건에 맞는 세션이 없습니다.' : (archived.length > 0 ? '모든 세션이 보관함에 있습니다.' : '표시할 최근 세션이 없습니다.'),
          )))
        .when(st.failedMachines.length > 0, (x) => x.child(div().text_size(9.5).text_color(sem.blocked).child(`조회 실패: ${st.failedMachines.join(', ')}`)))
    ))
    .when(visible.length > 0, (e) => e.child(v_flex().w_full().min_w(0).gap(1).children(visible.map(renderRow))))
    .when(moreCount > 0, (e) => e.child(
      h_flex().id('sb-sess-more').mx(8).mt(2).h(24).px(8).rounded(6).items_center().justify_center().cursor_pointer()
        .bg(alpha(t.foreground, 0.05)).text_size(10.5).text_color(t.muted)
        .hover((h) => h.bg(alpha(t.foreground, 0.09)).text_color(t.foreground))
        .on_click((_e, ncx) => { view._fleetSessionLimit = limit + 20; ncx.notify(); })
        .child(`세션 더 보기 (+${moreCount})`),
    ))
    .when(archived.length > 0, (e) => e.child(
      v_flex().id('sb-sess-archived-sec').w_full().min_w(0).mt(6).pt(6).gap(1).border_t(1).border_color(alpha(t.border, 0.6))
        .child(h_flex().id('sb-sess-archived-hdr').h(24).px(12).gap(5).items_center().cursor_pointer()
          .hover((h) => h.bg(alpha(t.foreground, 0.04)))
          .on_click((_e, ncx) => { toggleCollapsed(col, 'sec:sessions-archived', true); ncx.notify(); })
          .child(uiIcon(archiveFolded ? 'chevron-right' : 'chevron-down', 10, t.muted))
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.muted).child(`보관함 (${archived.length})`)))
        .when(!archiveFolded, (x) => x.children(archived.slice(0, MAX_ARCHIVED_SESSIONS).map(renderArchivedRow))),
    ));
};
