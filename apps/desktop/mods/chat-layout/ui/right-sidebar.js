import { div } from 'gpui-kit';
import { Input, h_flex, v_flex } from 'gpui-base';
import { agents, checking, closeOverlay, hc, layout, notify, openOverlay, panes, run, setShared, settings, shared, spaces, terminals } from 'herdr';
import { DEFAULT_SIDEBAR_TAB, filterArtifactItems } from '../lib/artifact-state.js';
import { ARTIFACT_LIST_KEY, DORI_FEED_KEY, DORI_FEED_REV_KEY, INSPECTOR_DATA_KEY, SIDEBAR_PANEL_KEY, TARGET_KEY, WORKSPACE_SYNC_KEY } from '../lib/channels.js';
import { markRenderStage } from '../lib/error-logger.js';
import { sendDirectHcMessage } from '../lib/dori-hc-actions.js';
import { buildDoriHcSessionsState, formatDoriHcPillText } from '../lib/dori-hc-sessions.js';
import { isDoriAddress } from '../lib/dori-state.js';
import { emitFeedPulse } from '../lib/feed-sync.js';
import { alpha } from '../lib/format.js';
import { tStr } from '../lib/settings-store.js';
import { syncMeasuredWidth } from '../lib/sidebar-groups.js';
import { resolveSidebarDoriFeedMemo } from '../lib/sidebar-render-cache.js';
import { SIDE_PANEL_TAB_ID, cancelTabDrag, dockTabToSidePanel, getSidePanelDrag, getSidePanelTab, reconcileSidePanelLayout, switchSidePanelMode, undockSidePanelTab } from '../lib/side-panel-tab.js';
import { emitWorkspaceSync, markDagStale } from '../lib/workspace-sync.js';
import { invalidateWorkspaceDag, probeWorkspaceDags } from '../providers/tui-probes.js';
import { renderDoriAgentRoomPanel } from './agent-room-panel.js';
import { initBrowserInputs, renderBrowserPanel } from './browser-panel.js';
import { renderConfigPanel } from './config-panel.js';
import { renderDagPanel } from './dag-panel.js';
import { renderDoriHcPanel } from './dori-hc-panel.js';
import { renderDoriOverviewPanel } from './dori-sidebar-panel.js';
import { countDoriThreads, renderDoriSlackPanel } from './dori-slack-panel.js';
import { renderGitPanel } from './git-panel.js';
import { renderMembersPanel } from './members-panel.js';
import { renderOverviewPanel } from './overview-panel.js';
import { renderSubagentsPanel, renderTodoPanel } from './right-sidebar-panels.js';
import { renderRightSidebarDropOverlay, renderSidePanelSessionShell } from './side-panel-drop.js';
import { renderSwarmWorkerView } from './swarm-worker-view.js';
import { renderArtifactViewer } from './viewers.js';
import { uiIcon, withChild } from './primitives.js';

const SEARCH_PLACEHOLDERS = { overview: '홈 검색…', members: '멤버 검색…', artifacts: '아티팩트 검색…', todos: 'Todo 검색…', subagents: '서브에이전트 검색…', dag: '팩토리 · 보드 검색…', git: 'Git · Diff 검색…', config: '설정 검색…', browser: '북마크 검색…', slack: 'Slack 검색…', hc: 'HC 세션 검색…', rooms: '룸 검색…' };
const TAB_TIPS = { overview: '세션 요약 홈', members: '프로젝트 세션 멤버', artifacts: '생성된 문서·이미지 아티팩트', todos: '진행 중인 체크리스트', subagents: '서브에이전트 · HC 워커', dag: '팩토리 · 파이프라인 · TODO', git: 'Git Diff · 그래프 · 워크트리 · PR · 이슈', config: '에이전트 설정 · 모델', browser: '격리 에이전트 브라우저 (글로벌 · 공용)', hc: 'HC 레인 목록', slack: '외부 스레드', rooms: '에이전트 룸 목록', session: '사이드 패널 고정 탭' };

const getTabSearchInput = (view, tab, deferCx = null) => {
  const inp = view._searchInputs?.get?.(tab) || view.artifactSearchInput || null;
  if (!inp) return null;
  if (view._lastSearchTab !== tab) {
    view._lastSearchTab = tab;
    const curVal = String(view.artifactQuery || '');
    const syncVal = () => {
      if (view._lastSearchTab !== tab || inp.value?.() === curVal) return;
      view._syncingSearchInput = true;
      try { inp.set_value?.(curVal); } finally { view._syncingSearchInput = false; }
    };
    if (deferCx?.timer?.after) deferCx.timer.after(0, syncVal);
    else syncVal();
  }
  view.artifactSearchInput = inp;
  return inp;
};

export const initArtifactSidebar = (view, cx, { InputState, ScrollHandle, checking }) => {
  view.artifactListScroll = ScrollHandle.new();
  view.artifactQuery = '';
  view.artifactKindFilter = 'all';
  view.sideSearchOpen = null;
  view._searchInputs = new Map();
  for (const [tab, placeholder] of Object.entries(SEARCH_PLACEHOLDERS)) {
    const inp = InputState.new({ placeholder });
    inp.on('change', (_e, nextCx) => {
      if (view._syncingSearchInput) return;
      view.artifactQuery = inp.value();
      nextCx.notify();
    });
    view._searchInputs.set(tab, inp);
  }
  view.doriHcReplyInput = InputState.new({ placeholder: '이 세션에 직접 메시지 입력 후 Enter…' });
  view.doriHcReplyInput.on('submit', (_ev, nextCx) => {
    const sess = view.doriHcActiveSession;
    const val = String(view.doriHcReplyInput?.value?.() || '').trim();
    if (!sess?.live || !sess.address || !val) return;
    sendDirectHcMessage(view, sess, val, nextCx, { onDone: (ok) => { if (ok) view.doriHcReplyInput?.set_value?.(''); } });
  });
  initBrowserInputs(view, InputState);
  view.artifactSearchInput = getTabSearchInput(view, DEFAULT_SIDEBAR_TAB);
  if (!checking()) {
    if (!shared(SIDEBAR_PANEL_KEY)) setShared(SIDEBAR_PANEL_KEY, 'dag');
    view.startArtifactSync(cx);
  }
};

export const renderRightSidebar = (ctx) => {
  const { view, t, cx, isDrawerOverlay = false, onCloseDrawer = null } = ctx;
  const insp = shared(INSPECTOR_DATA_KEY) || {};
  const sideTab = getSidePanelTab({ shared }), sideDrag = getSidePanelDrag({ shared });
  const isDori = Boolean(insp.isDori || isDoriAddress(insp.address));
  const rawTab = shared(SIDEBAR_PANEL_KEY) || (insp.isRoom ? 'members' : (isDori ? DEFAULT_SIDEBAR_TAB : 'dag'));
  const isDoriTab = rawTab === 'slack' || rawTab === 'hc' || rawTab === 'rooms';
  const activeTab = rawTab === SIDE_PANEL_TAB_ID && sideTab
    ? SIDE_PANEL_TAB_ID
    : (isDori
      ? (isDoriTab || rawTab === 'artifacts' || rawTab === 'browser' ? rawTab : DEFAULT_SIDEBAR_TAB)
      : (isDoriTab || rawTab === 'tools' || rawTab === 'slack' || rawTab === 'discord' || rawTab === 'telegram' || rawTab === SIDE_PANEL_TAB_ID ? DEFAULT_SIDEBAR_TAB : (rawTab === 'swarm' || rawTab === 'factory' ? 'dag' : (rawTab === 'diff' ? 'git' : rawTab))));
  markRenderStage('artifact-sidebar', `rs:${activeTab}`);
  if (!isDori && rawTab === 'diff' && view.gitSubTab !== 'diff') view.gitSubTab = 'diff';
  if (view.rsLastAddr !== insp.address) {
    view.rsLastAddr = insp.address || ''; view.swarmSelectedWorker = null; view.subSelectedWorker = null;
    view.diffState = null; view.gitState = null; view.dagState = null; view.configState = null;
    view.overviewModelsOpen = false; view.overviewCfgOpen = false; view.doriSbThreadKey = ''; view.doriHcSelectedAddr = '';
  }
  const syncState = shared(WORKSPACE_SYNC_KEY) || null;
  if (activeTab === 'dag') markDagStale(view.dagState, insp, syncState);
  const artList = shared(ARTIFACT_LIST_KEY) || {}, artItems = Array.isArray(artList.items) ? artList.items : [], artCount = artItems.length;
  const q = String(view.artifactQuery || ''), searching = Boolean(q.trim()), artFilter = view.artifactKindFilter || 'all';
  const artFiltered = (searching || artFilter !== 'all') ? filterArtifactItems(artItems, q, artFilter).length : artCount;
  const dagActiveCount = view.dagState?.data?.activeCount || (insp.dags || []).filter((d) => d.running > 0).length;
  const cntTab = (label, n) => (n > 0 ? `${label} ${n}` : label);
  const liveTerms = (isDori || sideTab) ? terminals().filter((tm) => tm.state === 'live') : [];
  const allPanes = sideTab ? panes() : [], allAgents = sideTab ? agents() : [];
  const sideSync = reconcileSidePanelLayout({ view, activeTab, sideTab, liveTerminals: liveTerms, allPanes, allAgents, isDrawerOverlay, layout, run, checking });
  const sideDropOverlay = sideDrag ? renderRightSidebarDropOverlay({
    drag: sideDrag, t,
    onDock: (drag, nextCx) => dockTabToSidePanel(drag, { view, layout, run, shared, setShared, openOverlay, closeOverlay, currentMainAddr: insp.address || '', cx: nextCx }),
    onCancel: (nextCx) => cancelTabDrag(view, { shared, setShared, run, cx: nextCx }),
  }) : null;
  const workSubTabs = new Set(['overview', 'todos', 'subagents', 'members']);
  const rsCompact = (view.rightSidebarWidth || 420) < 380;
  const tabBtn = (id, label, iconName = '') => {
    const on = activeTab === id || (id === 'overview' && !isDori && workSubTabs.has(activeTab));
    return h_flex().id(`rs-tab-${id}`).tooltip(TAB_TIPS[id] || label).h(39).px(rsCompact ? 6 : 8).gap(rsCompact ? 3 : 4).flex_shrink(0).items_center().justify_center().cursor_pointer()
      .bg('#00000000').border_b(2).border_color(on ? t.accent : '#00000000').text_size(10.5).font_semibold().text_color(on ? t.foreground : t.muted)
      .hover((st) => st.text_color(t.foreground))
      .on_click((_e, nextCx) => { if (!searching) view.sideSearchOpen = null; setShared(SIDEBAR_PANEL_KEY, id); nextCx.notify(); })
      .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 11, on ? t.accent : t.muted))).when(Boolean(label), (e) => e.child(label));
  };
  const fPill = (id, label, val, iconName = '') => {
    const on = artFilter === val;
    return h_flex().id(id).h(24).px(7).gap(3).flex_shrink(0).items_center().justify_center().rounded(5).cursor_pointer()
      .bg(on ? alpha(t.foreground, 0.1) : '#00000000').text_size(10).font_medium().text_color(on ? t.foreground : t.muted)
      .hover((st) => st.bg(on ? alpha(t.foreground, 0.1) : t.hover).text_color(t.foreground))
      .on_click((_ev, nextCx) => { view.artifactKindFilter = val; nextCx.notify(); })
      .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 11, on ? t.foreground : t.muted))).when(Boolean(label), (e) => e.child(label));
  };

  const doriFeed = isDori ? resolveSidebarDoriFeedMemo(view, () => shared(DORI_FEED_KEY), Date.now(), shared(DORI_FEED_REV_KEY)) : null, doriThreadCount = isDori ? countDoriThreads(doriFeed, insp?.machine || null) : 0;
  const doriHcState = isDori ? buildDoriHcSessionsState({ hcData: doriFeed?.hc || null, liveTerminals: liveTerms, doriMachine: insp?.machine || null, query: q, filter: view.doriHcFilter || 'active' }) : null;
  const hcTabText = doriHcState ? (searching ? cntTab('HC', doriHcState.visible.length) : (formatDoriHcPillText(doriHcState.counts) ? `HC ${formatDoriHcPillText(doriHcState.counts)}` : 'HC')) : 'HC';
  const hasArtFilter = activeTab === 'artifacts';
  const defaultSearchOpen = activeTab === 'artifacts';
  const searchOpen = Boolean(searching || (view.sideSearchOpen != null ? view.sideSearchOpen : defaultSearchOpen));
  const activeSearchInput = searchOpen ? getTabSearchInput(view, activeTab, cx) : null;

  const iconTabBtn = (id, iconName, tip) => {
    const on = activeTab === id;
    return h_flex().id(`rs-tab-${id}`).tooltip(tip || TAB_TIPS[id] || id).size(24).flex_shrink(0).rounded(5).items_center().justify_center().cursor_pointer()
      .bg(on ? alpha(t.accent, 0.16) : '#00000000').hover((st) => st.bg(on ? alpha(t.accent, 0.22) : t.hover))
      .on_click((_e, nextCx) => { if (!searching) view.sideSearchOpen = null; setShared(SIDEBAR_PANEL_KEY, on ? (isDori ? 'overview' : 'dag') : id); nextCx.notify(); })
      .child(uiIcon(iconName, 12, on ? t.accent : t.muted));
  };

  const facBadge = dagActiveCount + (insp.swarm?.counts?.working || insp.swarm?.counts?.live || 0);
  const tabsStrip = h_flex().id('rs-tabs-scroll').flex_1().min_w(0).overflow_x_scroll().gap(4).items_center()
    .when(Boolean(sideTab), (e) => e.child(tabBtn(SIDE_PANEL_TAB_ID, (sideTab.label || 'Side').slice(0, 12), 'panel-right')))
    .when(isDori, (e) => e
      .child(tabBtn('overview', tStr('rs.home'), 'panel'))
      .child(tabBtn('slack', cntTab(tStr('rs.threads'), doriThreadCount), 'message'))
      .child(tabBtn('hc', hcTabText, 'terminal')))
    .when(!isDori, (e) => e
      .child(tabBtn('dag', cntTab(tStr('rs.factory'), facBadge), 'sparkles'))
      .child(tabBtn('git', tStr('rs.git'), 'git-branch'))
      .child(tabBtn('artifacts', cntTab('파일', searching || artFilter !== 'all' ? artFiltered : artCount), 'file-text')));

  const tabBar = h_flex().w_full().min_w(0).h(40).flex_shrink(0).px(8).gap(3).items_center().bg(t.background).border_b(1).border_color(alpha(t.border, 0.75))
    .child(tabsStrip)
    .when(!isDori, (e) => e
      .child(iconTabBtn('browser', 'globe', TAB_TIPS.browser))
      .child(iconTabBtn('config', 'wrench', TAB_TIPS.config)))
    .when(isDori, (e) => e
      .child(iconTabBtn('rooms', 'bot', TAB_TIPS.rooms))
      .child(iconTabBtn('browser', 'globe', TAB_TIPS.browser))
      .child(iconTabBtn('artifacts', 'file-text', TAB_TIPS.artifacts)))
    .child(h_flex().id('rs-sync-now').tooltip(tStr('rs.syncNow')).size(24).flex_shrink(0).rounded(5).items_center().justify_center().cursor_pointer().hover((st) => st.bg(t.hover))
      .on_click((_e, nextCx) => { emitWorkspaceSync({ cwd: insp.cwd || insp.folder || '', address: insp.address || '', reason: 'manual', setShared, shared }); nextCx.notify(); })
      .child(uiIcon('rotate', 12, t.muted)))
    .child(h_flex().id('rs-search-toggle').tooltip(tStr(searchOpen ? 'rs.searchClose' : 'rs.searchOpen')).size(24).flex_shrink(0).rounded(5).items_center().justify_center().cursor_pointer()
      .bg(searchOpen ? alpha(t.foreground, 0.08) : '#00000000')
      .hover((st) => st.bg(searchOpen ? alpha(t.foreground, 0.1) : t.hover))
      .on_click((_e, nextCx) => {
        if (searchOpen) { if (searching) { view.artifactQuery = ''; view.artifactSearchInput?.set_value?.(''); } view.sideSearchOpen = false; }
        else { view.sideSearchOpen = true; getTabSearchInput(view, activeTab)?.focus?.(); }
        nextCx.notify();
      })
      .child(uiIcon('search', 12, searchOpen ? t.foreground : t.muted)))
    .child(h_flex().id('rs-close').tooltip(tStr('rs.close')).size(24).flex_shrink(0).rounded(5).items_center().justify_center().cursor_pointer()
      .text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground))
      .on_click(() => (isDrawerOverlay && onCloseDrawer ? onCloseDrawer() : run('layout.hide', { id: 'artifact-pane' })))
      .child(uiIcon('x', 12, t.muted)));

  const searchBar = activeSearchInput
    ? h_flex().flex_shrink(0).px(10).py(6).gap(4).items_center().bg(t.background).border_b(1).border_color(alpha(t.border, 0.55))
        .child(h_flex().flex_1().min_w(0).h(26).px(8).gap(5).items_center().rounded(6)
          .bg(t.surface).border(1).border_color(searching || (hasArtFilter && artFilter !== 'all') ? alpha(t.foreground, 0.35) : alpha(t.border, 0.7))
          .child(uiIcon('search', 12, t.dim))
          .child(Input.new(activeSearchInput).flex_1().min_w(0).text_size(11).text_color(t.foreground).bg('#00000000'))
          .when(searching, (x) => x.child(
            h_flex().id('rs-search-clear').px(3).rounded(4).items_center().justify_center().cursor_pointer().text_color(t.muted)
              .hover((st) => st.bg(t.hover).text_color(t.foreground))
              .on_click((_ev, nextCx) => { view.artifactQuery = ''; activeSearchInput.set_value?.(''); nextCx.notify(); })
              .child(uiIcon('x', 11, t.muted))
          )))
        .when(hasArtFilter, (x) => x
          .child(fPill('av-flt-all', '전체', 'all'))
          .child(fPill('av-flt-doc', '문서', 'doc', 'file-text'))
          .child(fPill('av-flt-img', '이미지', 'image', 'image')))
    : null;

  const measureWidth = (sz, nextCx) => syncMeasuredWidth(view, 'rightSidebarWidth', sz?.width, settings()?.zoom, nextCx);

  if (activeTab === SIDE_PANEL_TAB_ID && sideTab) {
    return renderSidePanelSessionShell({ sideTab, liveTerms, allAgents, sideSync, tabBar, sideDropOverlay, measureWidth, t, layout, run, shared, setShared, emitFeedPulse, switchSidePanelMode, undockSidePanelTab, TARGET_KEY });
  }

  if (activeTab === 'artifacts' || (!isDori && activeTab === 'git')) {
    const inner = activeTab === 'artifacts'
      ? withChild(div().flex_1().min_h(0).w_full(), renderArtifactViewer(ctx, true))
      : v_flex().flex_1().min_w(0).min_h(0).w_full().overflow_hidden().bg(t.background).child(renderGitPanel(view, insp, t, q, cx));
    return v_flex().relative().size_full().bg(t.background).text_color(t.foreground).border_l(1).border_color(alpha(t.border, 0.75)).overflow_hidden().on_size_change(measureWidth)
      .child(tabBar).when(Boolean(searchBar), (e) => e.child(searchBar)).child(inner)
      .when(Boolean(sideDropOverlay), (e) => e.child(sideDropOverlay));
  }

  markRenderStage('artifact-sidebar', `rs:body:${activeTab}`);
  const scrollId = `sb-${activeTab}-scroll`;
  const body = activeTab === 'browser'
    ? renderBrowserPanel(view, insp, t, q, cx)
    : (isDori
      ? (activeTab === 'slack' ? renderDoriSlackPanel(view, insp, t, q, cx)
        : activeTab === 'hc' ? renderDoriHcPanel(view, insp, doriHcState, t, q, cx)
        : activeTab === 'rooms' ? renderDoriAgentRoomPanel(view, insp, t, q, cx)
        : renderDoriOverviewPanel(view, insp, artItems, t, q, cx, doriHcState))
      : activeTab === 'overview'
        ? (view.subSelectedWorker
          ? renderSwarmWorkerView({ view, worker: view.subSelectedWorker, insp, t, onBack: (nextCx) => { view.subSelectedWorker = null; nextCx.notify(); } })
          : renderOverviewPanel(view, insp, artItems, 'all', t, q, cx))
        : activeTab === 'members' ? renderMembersPanel(view, insp, t, q, cx)
        : activeTab === 'todos' ? renderTodoPanel(insp, t, q)
        : activeTab === 'subagents'
          ? (view.subSelectedWorker
            ? renderSwarmWorkerView({ view, worker: view.subSelectedWorker, insp, t, onBack: (nextCx) => { view.subSelectedWorker = null; nextCx.notify(); } })
            : renderSubagentsPanel(view, insp, t, q))
          : activeTab === 'dag' ? renderDagPanel(view, insp, t, q, cx, { probeDags: probeWorkspaceDags, invalidateDag: invalidateWorkspaceDag })
          : renderConfigPanel(view, insp, t, q, cx));

  const isWorkSubView = !isDori && activeTab !== 'overview' && workSubTabs.has(activeTab);
  return v_flex().relative().size_full().bg(t.background).text_color(t.foreground).border_l(1).border_color(alpha(t.border, 0.75)).overflow_hidden().on_size_change(measureWidth)
    .child(tabBar)
    .when(isWorkSubView, (e) => e.child(
      h_flex().id('rs-back-work').h(28).px(10).gap(5).flex_shrink(0).items_center().cursor_pointer()
        .bg(t.surface).border_b(1).border_color(alpha(t.border, 0.55)).hover((st) => st.bg(t.hover).text_color(t.foreground))
        .on_click((_ev, nextCx) => { setShared(SIDEBAR_PANEL_KEY, 'overview'); nextCx.notify(); })
        .child(uiIcon('chevron-right', 10, t.muted))
        .child(div().text_size(10.5).font_medium().text_color(t.muted).child(tStr('rs.backWork')))
    ))
    .when(Boolean(searchBar), (e) => e.child(searchBar))
    .child(v_flex().id(scrollId).track_scroll(view.sideScroll).flex_1().min_w(0).min_h(0).w_full().overflow_y_scrollbar().bg(t.background)
      .child(body))
    .when(Boolean(sideDropOverlay), (e) => e.child(sideDropOverlay));
};
