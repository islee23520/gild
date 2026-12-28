import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, checking, exec, hc, machines, notify, panes, readTextFile, run, setShared, terminals } from 'herdr';
import { recordLayoutError } from '../lib/error-logger.js';
import { emitFeedPulse } from '../lib/feed-sync.js';
import {
  archiveKeyForFleetSession, ensureFleetViewState, filterFleetSessions,
  loadFleetSessions, mergeFleetSessions, openOrResumeFleetSession, partitionFleetSessions,
} from '../lib/fleet-sessions.js';
import {
  buildFleetSessionArchiveEntry, groupFleetSessionsByMachine, groupFleetSessionsByWorkspace,
  normalizeFleetGroupBy, toggleGroupSelection,
} from '../lib/fleet-sessions-groups.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { archiveEntriesAndSave, toggleArchiveAndSave, unarchiveAndSave, unarchiveKeysAndSave } from '../lib/sidebar-archive.js';
import { isCollapsed, toggleCollapsed } from '../lib/sidebar-groups.js';
import { reloadBtn, uiIcon, uiSpinner } from './primitives.js';
import { saveSidebarState } from './sidebar-projects.js';
import {
  renderFleetArchivedRow, renderFleetBatchBar, renderFleetGroupHeader,
  renderFleetGroupModeBar, renderFleetSessionRow,
} from './sidebar-sessions-rows.js';

const DEFAULT_RECENT_LIMIT = 24;
const MAX_ROWS_PER_GROUP = 6;
const MAX_TOTAL_RENDERED_ROWS = 28;
const MAX_ARCHIVED_SESSIONS = 24;
const fleetDeps = () => ({ appHome, checking, exec, hc, machines, notify, panes, readTextFile, run, setShared, terminals, emitFeedPulse, onError: recordLayoutError });

export const renderSidebarSessionsTab = ({
  view, t, cx, col: colArg, liveTerminals = [], query = '', activeTarget = null, sidebarState = null, archivedSet = null,
}) => {
  const sem = semanticTokens(t);
  const st = ensureFleetViewState(view);
  const deps = fleetDeps();
  if (!st.fetchedAt && !st.loading && cx) loadFleetSessions(view, cx, deps, { force: false });

  const col = colArg || view.collapsed || (view.collapsed = new Map());
  const effArchivedSet = archivedSet instanceof Set ? archivedSet : new Set((sidebarState?.archived || []).map((e) => e.key));
  const groupBy = normalizeFleetGroupBy(view._fleetGroupBy);
  const selectMode = Boolean(view._fleetSelectMode);
  const selectedActive = view._fleetSelectedActive instanceof Set ? view._fleetSelectedActive : (view._fleetSelectedActive = new Set());
  const selectedArchived = view._fleetSelectedArchived instanceof Set ? view._fleetSelectedArchived : (view._fleetSelectedArchived = new Set());
  const expandedGroups = view._fleetExpandedGroups instanceof Set ? view._fleetExpandedGroups : (view._fleetExpandedGroups = new Set());

  const liveSig = liveTerminals.map((tm) => `${tm.address}:${tm.status || ''}`).join('|');
  const archSig = Array.from(effArchivedSet).sort().join('|');
  const memoKey = `${st.rev || 0}|${st.rawPerMachine.length}|${liveSig}|${query}|${archSig}|${groupBy}`;
  let memo = view._fleetRenderMemo;
  if (!memo || memo.key !== memoKey) {
    const merged = mergeFleetSessions({ perMachineResults: st.rawPerMachine, liveTerminals });
    const matched = filterFleetSessions(merged, { query });
    const part = partitionFleetSessions(matched, effArchivedSet);
    const machineGroups = groupBy === 'machine' ? groupFleetSessionsByMachine(part.active) : [];
    const workspaceGroups = groupBy === 'workspace' ? groupFleetSessionsByWorkspace(part.active) : [];
    memo = { key: memoKey, mergedCount: merged.length, active: part.active, archived: part.archived, machineGroups, workspaceGroups };
    view._fleetRenderMemo = memo;
  }

  const { mergedCount, active, archived, machineGroups, workspaceGroups } = memo;
  const activeAddr = activeTarget && !activeTarget.isDori && !activeTarget.isRoom ? (activeTarget.address || '') : '';
  const liveCount = active.filter((s) => s.isLive).length;
  const now = Date.now();
  const archiveFolded = isCollapsed(col, 'sec:sessions-archived', true);

  const activeByKey = new Map(active.map((s) => [archiveKeyForFleetSession(s), s]).filter(([k]) => k));
  const archivedKeys = new Set(archived.map((s) => archiveKeyForFleetSession(s)).filter(Boolean));
  const selActiveList = [...selectedActive].filter((k) => activeByKey.has(k));
  const selArchivedList = [...selectedArchived].filter((k) => archivedKeys.has(k));

  const exitSelectMode = (ncx) => { view._fleetSelectMode = false; selectedActive.clear(); selectedArchived.clear(); ncx.notify(); };
  const toggleKey = (set, key, ncx) => { if (!key) return; if (set.has(key)) set.delete(key); else set.add(key); ncx.notify(); };
  const toggleActiveGroup = (items, ncx) => {
    view._fleetSelectedActive = toggleGroupSelection(selectedActive, items.map((s) => archiveKeyForFleetSession(s)).filter(Boolean));
    ncx.notify();
  };

  const archiveOne = (s, ncx) => {
    const entry = buildFleetSessionArchiveEntry(s);
    if (entry) saveSidebarState(ncx, (d) => toggleArchiveAndSave(entry, d));
  };
  const restoreOne = (s, ncx) => saveSidebarState(ncx, (d) => unarchiveAndSave(archiveKeyForFleetSession(s), d));
  const archiveSelectedBatch = (ncx) => {
    const entries = selActiveList.map((k) => buildFleetSessionArchiveEntry(activeByKey.get(k))).filter(Boolean);
    if (!entries.length) return;
    selectedActive.clear();
    if (!selArchivedList.length) view._fleetSelectMode = false;
    saveSidebarState(ncx, (d) => archiveEntriesAndSave(entries, d));
    notify?.({ title: `${entries.length}개 세션 보관함 이동`, body: '보관함에서 언제든 복원할 수 있습니다.', level: 'info' });
  };
  const restoreSelectedBatch = (ncx) => {
    if (!selArchivedList.length) return;
    const keys = [...selArchivedList];
    selectedArchived.clear();
    if (!selActiveList.length) view._fleetSelectMode = false;
    saveSidebarState(ncx, (d) => unarchiveKeysAndSave(keys, d));
    notify?.({ title: `${keys.length}개 세션 복원됨`, body: '세션 목록으로 복원했습니다.', level: 'info' });
  };

  let rowIdx = 0;
  let budgetLeft = MAX_TOTAL_RENDERED_ROWS;
  const makeRow = (s, { showMachine, showFolder, indent = 0 }) => renderFleetSessionRow({
    s, idx: rowIdx++, st, t, sem, activeAddr, now, selectMode, selectedSet: selectedActive,
    showMachine, showFolder, indent,
    onToggleSelect: (k, ncx) => toggleKey(selectedActive, k, ncx),
    onOpen: (sess, ncx) => openOrResumeFleetSession(view, sess, ncx, deps),
    onArchive: archiveOne,
  });

  const renderBoundedRows = (items, groupKey, opts) => {
    const perCap = expandedGroups.has(groupKey) ? items.length : MAX_ROWS_PER_GROUP;
    const take = Math.max(0, Math.min(items.length, perCap, budgetLeft));
    budgetLeft -= take;
    const els = items.slice(0, take).map((s) => makeRow(s, opts));
    const hidden = items.length - take;
    if (hidden > 0) {
      els.push(
        h_flex().id(`sb-sess-grp-more-${rowIdx++}`).ml(10 + (opts.indent || 0)).mr(8).h(20).px(7).rounded(5).items_center().cursor_pointer()
          .bg(alpha(t.foreground, 0.04)).text_size(9.5).text_color(t.dim)
          .hover((h) => h.bg(alpha(t.foreground, 0.08)).text_color(t.foreground))
          .on_click((_e, ncx) => { expandedGroups.add(groupKey); ncx.notify(); })
          .child(`+${hidden}개 더 보기`),
      );
    }
    return els;
  };

  const groupSelFlags = (items) => {
    const keys = items.map((s) => archiveKeyForFleetSession(s)).filter(Boolean);
    const hits = keys.filter((k) => selectedActive.has(k)).length;
    return { allSelected: keys.length > 0 && hits === keys.length, someSelected: hits > 0 };
  };

  const renderGroupedBody = () => {
    if (groupBy === 'machine') {
      return v_flex().w_full().min_w(0).gap(2).children(machineGroups.map((mg, mi) => {
        const mColKey = `sess-m:${mg.key}`;
        const mDefaultFolded = !query && !mg.isLocal && mg.liveCount === 0 && mi > 0;
        const mFolded = isCollapsed(col, mColKey, mDefaultFolded);
        const mItems = mg.workspaces.flatMap((w) => w.items);
        const singleWs = mg.workspaces.length === 1 && mg.workspaces[0].workspaceLabel === '기본 워크스페이스';
        return v_flex().id(`sb-sess-mgrp-${mi}`).w_full().min_w(0).gap(1)
          .child(renderFleetGroupHeader({
            id: `sb-sess-mhdr-${mi}`, iconName: mg.isLocal ? 'cpu' : 'globe', label: mg.machineLabel,
            liveCount: mg.liveCount, totalCount: mg.totalCount, folded: mFolded, selectMode, ...groupSelFlags(mItems), t, sem,
            onToggleFold: (_e, ncx) => { toggleCollapsed(col, mColKey, mDefaultFolded); ncx.notify(); },
            onToggleGroupSelect: (ncx) => toggleActiveGroup(mItems, ncx),
          }))
          .when(!mFolded && singleWs, (e) => e.children(renderBoundedRows(mItems, mColKey, { showMachine: false, showFolder: false, indent: 6 })))
          .when(!mFolded && !singleWs, (e) => e.children(mg.workspaces.map((ws, wi) => {
            const wColKey = `sess-mw:${ws.key}`;
            const wDefaultFolded = !query && ws.liveCount === 0 && wi >= 2;
            const wFolded = isCollapsed(col, wColKey, wDefaultFolded);
            return v_flex().id(`sb-sess-mwgrp-${mi}-${wi}`).w_full().min_w(0).gap(1)
              .child(renderFleetGroupHeader({
                id: `sb-sess-mwhdr-${mi}-${wi}`, iconName: 'folder', label: `#${ws.workspaceLabel}`,
                liveCount: ws.liveCount, totalCount: ws.totalCount, folded: wFolded, indent: 10, selectMode, ...groupSelFlags(ws.items), t, sem,
                onToggleFold: (_e, ncx) => { toggleCollapsed(col, wColKey, wDefaultFolded); ncx.notify(); },
                onToggleGroupSelect: (ncx) => toggleActiveGroup(ws.items, ncx),
              }))
              .when(!wFolded, (x) => x.children(renderBoundedRows(ws.items, wColKey, { showMachine: false, showFolder: false, indent: 14 })));
          })));
      }));
    }
    if (groupBy === 'workspace') {
      return v_flex().w_full().min_w(0).gap(2).children(workspaceGroups.map((ws, wi) => {
        const wColKey = `sess-w:${ws.key}`;
        const wDefaultFolded = !query && ws.liveCount === 0 && wi >= 3;
        const wFolded = isCollapsed(col, wColKey, wDefaultFolded);
        return v_flex().id(`sb-sess-wgrp-${wi}`).w_full().min_w(0).gap(1)
          .child(renderFleetGroupHeader({
            id: `sb-sess-whdr-${wi}`, iconName: 'folder', label: `#${ws.workspaceLabel}`,
            liveCount: ws.liveCount, totalCount: ws.totalCount, folded: wFolded, selectMode, ...groupSelFlags(ws.items), t, sem,
            onToggleFold: (_e, ncx) => { toggleCollapsed(col, wColKey, wDefaultFolded); ncx.notify(); },
            onToggleGroupSelect: (ncx) => toggleActiveGroup(ws.items, ncx),
          }))
          .when(!wFolded, (x) => x.children(renderBoundedRows(ws.items, wColKey, { showMachine: true, showFolder: false, indent: 8 })));
      }));
    }
    const limit = Math.max(DEFAULT_RECENT_LIMIT, Number(view._fleetSessionLimit) || DEFAULT_RECENT_LIMIT);
    const visible = active.slice(0, limit);
    const moreCount = Math.max(0, active.length - visible.length);
    return v_flex().w_full().min_w(0).gap(1)
      .children(visible.map((s) => makeRow(s, { showMachine: true, showFolder: true })))
      .when(moreCount > 0, (e) => e.child(
        h_flex().id('sb-sess-more').mx(8).mt(2).h(24).px(8).rounded(6).items_center().justify_center().cursor_pointer()
          .bg(alpha(t.foreground, 0.05)).text_size(10.5).text_color(t.muted)
          .hover((h) => h.bg(alpha(t.foreground, 0.09)).text_color(t.foreground))
          .on_click((_e, ncx) => { view._fleetSessionLimit = limit + 24; ncx.notify(); })
          .child(`세션 더 보기 (+${moreCount})`),
      ));
  };

  return v_flex().id('sb-sessions-panel').w_full().min_w(0).gap(2)
    .child(h_flex().id('sec-sessions-hdr').h(24).mt(4).px(10).gap(5).items_center()
      .child(div().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.dim)
        .child(liveCount > 0 ? `전체 세션 · ${liveCount} LIVE` : `전체 세션 (${active.length})`))
      .child(div().flex_1())
      .when(active.length > 0 || archived.length > 0, (e) => e.child(
        h_flex().id('sb-sess-select-toggle').tooltip(selectMode ? '다중 선택 종료' : '여러 세션 한꺼번에 보관/복원')
          .h(20).px(6).rounded(5).flex_shrink(0).items_center().cursor_pointer()
          .bg(selectMode ? alpha(t.accent, 0.18) : alpha(t.foreground, 0.05))
          .border(1).border_color(selectMode ? alpha(t.accent, 0.45) : alpha(t.border, 0.5))
          .text_size(9.5).font_semibold().text_color(selectMode ? t.accent : t.muted)
          .hover((h) => h.bg(alpha(t.foreground, 0.1)).text_color(t.foreground))
          .on_click((_ev, ncx) => { if (selectMode) exitSelectMode(ncx); else { view._fleetSelectMode = true; ncx.notify(); } })
          .child(selectMode ? '완료' : '선택'),
      ))
      .child(reloadBtn('sb-sess-refresh', st.loading, t, (_e, ncx) => {
        ncx.stop_propagation();
        loadFleetSessions(view, ncx, deps, { force: true });
      }, '전체 머신 세션 새로고침')))
    .child(renderFleetGroupModeBar({ groupBy, t, onChange: (id, ncx) => { view._fleetGroupBy = id; ncx.notify(); } }))
    .when(selectMode, (e) => e.child(renderFleetBatchBar({
      selActiveCount: selActiveList.length, selArchivedCount: selArchivedList.length, activeCount: active.length, t, sem,
      onToggleAll: (ncx) => toggleActiveGroup(active, ncx),
      onArchiveBatch: archiveSelectedBatch,
      onRestoreBatch: restoreSelectedBatch,
    })))
    .when(st.loading && mergedCount === 0, (e) => e.child(
      h_flex().px(12).py(10).gap(6).items_center()
        .child(uiSpinner(11, t.accent))
        .child(div().text_size(11).text_color(t.muted).child('연결된 모든 머신 세션 조회 중…')),
    ))
    .when(!st.loading && active.length === 0, (e) => e.child(
      v_flex().mx(8).p(10).gap(4).rounded(7).bg(t.surface).border(1).border_color(alpha(t.border, 0.6))
        .child(h_flex().gap(5).items_center()
          .child(uiIcon('clock', 11, t.dim))
          .child(div().text_size(11).font_medium().text_color(t.muted).child(
            query ? '검색 조건에 맞는 세션이 없습니다.' : (archived.length > 0 ? '모든 세션이 보관함에 있습니다.' : '표시할 최근 세션이 없습니다.'),
          )))
        .when(st.failedMachines.length > 0, (x) => x.child(div().text_size(9.5).text_color(sem.blocked).child(`조회 실패: ${st.failedMachines.join(', ')}`))),
    ))
    .when(active.length > 0, (e) => e.child(renderGroupedBody()))
    .when(archived.length > 0, (e) => e.child(
      v_flex().id('sb-sess-archived-sec').w_full().min_w(0).mt(6).pt(6).gap(1).border_t(1).border_color(alpha(t.border, 0.6))
        .child(h_flex().id('sb-sess-archived-hdr').h(24).px(12).gap(5).items_center().cursor_pointer()
          .hover((h) => h.bg(alpha(t.foreground, 0.04)))
          .on_click((_ev, ncx) => { toggleCollapsed(col, 'sec:sessions-archived', true); ncx.notify(); })
          .child(uiIcon(archiveFolded ? 'chevron-right' : 'chevron-down', 10, t.muted))
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.muted).child(`보관함 (${archived.length})`)))
        .when(!archiveFolded, (x) => x.children(archived.slice(0, MAX_ARCHIVED_SESSIONS).map((s, idx) => renderFleetArchivedRow({
          s, idx, t, sem, selectMode, selectedSet: selectedArchived,
          onToggleSelect: (k, ncx) => toggleKey(selectedArchived, k, ncx), onRestore: restoreOne,
        })))),
    ));
};
