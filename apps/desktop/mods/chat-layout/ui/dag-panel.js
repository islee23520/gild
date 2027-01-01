import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { layout, run, setShared, terminals } from 'herdr';
import { FEED_ARTIFACT_KEY, FEED_MAIN_VIEW_KEY, SIDEBAR_PANEL_KEY } from '../lib/channels.js';
import { chooseNewerDagSnapshot, resolveDagFocus } from '../lib/dag-focus.js';
import { filterDagNodes, mergeSupersetRuns } from '../lib/dag-layout.js';
import { alpha, fmtElapsedSec, semanticTokens } from '../lib/format.js';
import { mergeLiveWorkspaceRuns } from '../lib/live-workflow-projector.js';
import { ensureNoodlePipelineLoaded, projectNoodleOrders } from '../lib/noodle-pipeline.js';
import { isSectionCollapsed, toggleSectionCollapsed } from '../lib/overview-state.js';
import { findFeedAreaRootId } from '../lib/split-layout.js';
import { DAG_STATUS_META, renderDagGraphView, renderSelectedNodeDetails, resolveSelectedDagNode } from './dag-graph-view.js';
import { renderFactoryInlineProgress, renderFactoryInspectorTabs, renderFactoryModeSwitch } from './factory-canvas-chrome.js';
import { renderUnifiedLibrarySection, renderUnifiedLiveBoardAndThreads, renderUnifiedPipelineSection } from './factory-sections.js';
import { badge, dot, miniBtn, phaseDot, reloadBtn, uiIcon, withChild } from './primitives.js';
import { renderTodoPanel } from './right-sidebar-panels.js';
import { ensureWorkerLoaded, renderSwarmWorkerView } from './swarm-worker-view.js';

export const openMainFactoryView = () => {
  setShared(FEED_ARTIFACT_KEY, null);
  setShared(FEED_MAIN_VIEW_KEY, { kind: 'factory', seq: Date.now() });
  const fid = findFeedAreaRootId(layout());
  run('layout.hide', { id: 'thread' });
  run('layout.show', { id: fid });
};

export const ensureWorkspaceDagsLoaded = (view, insp, probeFn, cx, force = false) => {
  const cwd = String(insp?.cwd || insp?.folder || '').trim();
  const convId = String(insp?.convId || '').trim();
  const machine = insp?.machine || null;
  const key = `${machine || 'local'}|${cwd}|${convId}`;
  const st = view.dagState || (view.dagState = { key: '', loading: false, data: null, error: null, lastAt: 0, selectedRun: '', selectedNode: '', follow: true, lastUserInputAt: 0, seenHintSeq: null, showCompleted: false });
  if (!cwd && !convId) return st;
  const swLive = (insp?.swarm?.counts?.working || 0) > 0 || (insp?.swarm?.counts?.live || 0) > 0;
  const activeRun = (st.data?.activeCount || 0) > 0 || swLive;
  const stale = Date.now() - (st.lastAt || 0) >= (activeRun ? 2200 : 10000);
  if (!force && st.key === key && (st.loading || (st.data && !stale))) return st;
  st.key = key;
  st.loading = true;
  cx.spawn(async (nextCx) => {
    try {
      const data = await probeFn(cwd, convId, machine);
      if (view.dagState?.key !== key) return;
      view.dagState.loading = false;
      view.dagState.lastAt = Date.now();
      view.dagState.data = chooseNewerDagSnapshot(view.dagState.data, data || { activeCount: 0, runs: [], library: [] });
      const stillActive = (view.dagState.data?.activeCount || 0) > 0 || (insp?.swarm?.counts?.working || 0) > 0 || (insp?.swarm?.counts?.live || 0) > 0;
      if (stillActive) {
        nextCx.timer.after(2300, (pollCx) => {
          if (view.dagState?.key === key) ensureWorkspaceDagsLoaded(view, insp, probeFn, pollCx, true);
        });
      }
    } catch (err) {
      if (view.dagState?.key === key) {
        view.dagState.loading = false;
        view.dagState.error = String(err?.message || err);
      }
    } finally {
      nextCx.notify();
    }
  });
  return st;
};

export const renderOverviewDagCard = (view, dagSum, swarmSum, insp, t, onOpenWorker = null, searching = false) => {
  const sem = semanticTokens(t);
  const sw = swarmSum?.state || null;
  const swLive = sw?.counts?.live || 0;
  const collapsed = isSectionCollapsed(view, 'dag', searching);
  const jump = () => (_e, nextCx) => {
    nextCx.stop_propagation?.();
    setShared(SIDEBAR_PANEL_KEY, 'dag');
    nextCx.notify();
  };
  return v_flex().w_full().min_w(0).overflow_hidden().p(9).gap(5).rounded(8).bg(t.surface).border(1).border_color(dagSum.activeCount > 0 || swLive > 0 ? t.accent : t.border)
    .child(h_flex().id('ov-sec-dag').w_full().min_w(0).gap(5).items_center().flex_wrap().cursor_pointer()
      .on_click((_ev, nextCx) => { toggleSectionCollapsed(view, 'dag'); nextCx.notify(); })
      .child(uiIcon(collapsed ? 'chevron-right' : 'chevron-down', 11, t.muted))
      .child(uiIcon('sparkles', 12, t.accent))
      .child(div().text_size(10).font_semibold().text_color(t.muted).child('팩토리'))
      .when(dagSum.activeCount > 0, (e) => e.child(badge(`${dagSum.activeCount} RUNNING`, t, true)))
      .when(swLive > 0, (e) => e.child(badge(`Sw live ${swLive}`, t, true)))
      .child(div().flex_1())
      .child(miniBtn('ov-jump-dag', h_flex().gap(3).items_center().child('열기').child(uiIcon('chevron-right', 10, t.accent)), true, t, jump())))
    .when(!collapsed, (body) => body
      .child(div().text_size(10.5).text_color(dagSum.activeCount > 0 || sw ? t.foreground : sem.subtleText).child(dagSum.headline))
      .when(swarmSum?.members?.length > 0, (e) => e.child(
        h_flex().gap(4).flex_wrap().children(swarmSum.members.map((m) =>
          h_flex().id(`ov-sw-m-${m.name}`).px(6).py(2).gap(4).items_center().rounded(5).bg(t.raised)
            .when(Boolean(m.conversationId && onOpenWorker), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_ev, ncx) => onOpenWorker(m, ncx)))
            .child(dot(phaseDot(m.phase), t))
            .child(div().text_size(9.5).font_medium().text_color(t.foreground).child(m.name))
        ))
      ))
      .when(dagSum.primaryNodes?.length > 0, (e) => e.children(dagSum.primaryNodes.map((n, idx) => {
        const meta = DAG_STATUS_META[n.status] || DAG_STATUS_META.pending;
        const dur = n.elapsedSec != null ? fmtElapsedSec(n.elapsedSec) : '';
        return h_flex().id(`ov-dag-n-${idx}`).px(7).py(4).gap(6).items_center().rounded(5).bg(t.raised).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click(jump())
          .child(uiIcon(meta.icon, 11, meta.tone(t)))
          .child(div().flex_1().min_w(0).truncate().text_size(10).font_medium().text_color(t.foreground).child(n.id))
          .when(Boolean(dur), (x) => x.child(div().text_size(9).text_color(sem.subtleText).child(dur)));
      }))));
};

export const renderDagPanel = (view, insp, t, query, cx, { probeDags, invalidateDag, mainPanel = false }) => {
  if (view?.swarmSelectedWorker) {
    return renderSwarmWorkerView({
      view, worker: view.swarmSelectedWorker, insp, t,
      onBack: (ncx) => { view.swarmSelectedWorker = null; ncx.notify(); },
    });
  }
  if (cx) {
    ensureWorkspaceDagsLoaded(view, insp, probeDags, cx, false);
    ensureNoodlePipelineLoaded(view, insp, cx, false);
  }
  const sem = semanticTokens(t);
  const st = view.dagState || (view.dagState = { key: '', loading: false, data: null, error: null, lastAt: 0, selectedRun: '', selectedNode: '', follow: true, lastUserInputAt: 0, seenHintSeq: null, showCompleted: false });
  const rawRuns = st.data?.runs || null, rawSwarm = insp?.swarm || null;
  const rm = view._dagRunsMemo;
  const baseRuns = (rm && rm.rawRuns === rawRuns && rm.rawSwarm === rawSwarm)
    ? rm.runs
    : (view._dagRunsMemo = { rawRuns, rawSwarm, runs: mergeSupersetRuns(rawRuns || [], rawSwarm) }).runs;
  const noodleModel = projectNoodleOrders(view.noodleState?.data || null, {
    dagRuns: baseRuns, swarm: rawSwarm,
    gitWorktrees: view.gitState?.data?.worktrees || [],
    ulwGoals: insp?.goal ? [insp.goal] : [],
  });
  const liveTerms = typeof terminals === 'function' ? terminals().filter((tm) => tm.state === 'live') : [];
  const runs = mergeLiveWorkspaceRuns({
    dagRuns: rawRuns || [], swarm: rawSwarm, insp, liveTerminals: liveTerms,
    noodleModel: baseRuns.length > 0 ? { ...noodleModel, topologyRun: null } : noodleModel,
  });
  const library = st.data?.library || [];
  const searching = Boolean(String(query || '').trim());
  const focus = resolveDagFocus({ runs, st, nowMs: Date.now(), mayTakeFocus: !searching && !view.modalOpen });
  const curRun = focus.curRun;
  const openWorker = (w, ncx) => {
    if (!w?.conversationId) return;
    view.swarmSelectedWorker = { ...w, _from: 'dag' };
    ensureWorkerLoaded(view, w, insp?.machine || null, ncx, false);
    ncx.notify();
  };
  const graphEl = renderDagGraphView({
    view, insp, t, query, runs, curRun, st, focus, invalidateDag, mainPanel,
    probeDags: (ncx) => ensureWorkspaceDagsLoaded(view, insp, probeDags, ncx, true),
    onOpenCanvas: () => { if (!mainPanel) openMainFactoryView(); },
  });
  const visibleNodes = curRun ? filterDagNodes(curRun.nodes || [], query) : [];
  const selectedNode = resolveSelectedDagNode(visibleNodes, curRun, st, focus);
  const boardSection = renderUnifiedLiveBoardAndThreads({ view, insp, curRun, t, sem, query, onOpenWorker: openWorker });
  const pipeSection = renderUnifiedPipelineSection({
    view, insp, noodleModel, baseRuns, t, query, cx, onOpenWorker: openWorker,
    onJumpGraph: (targetRun, ncx) => { if (targetRun?.key) { st.selectedRun = targetRun.key; st.follow = false; } ncx.notify(); },
  });
  const libSection = renderUnifiedLibrarySection({ insp, library, t, query });
  const boardCount = insp?.swarm?.boardTotal || curRun?.boardTail?.length || insp?.swarm?.threads?.length || 0;
  const orderCount = (noodleModel?.orders?.length || 0) + (library.length || 0);
  const hasTodos = Boolean(insp?.goal || insp?.plan || (insp?.todos?.length || 0) > 0);
  const todoCount = insp?.todoTotal > 0 ? `${insp.todoDone || 0}/${insp.todoTotal}` : (insp?.todos?.length ? String(insp.todos.length) : '');
  const inspTabs = [
    ...(selectedNode ? [{ id: 'node', label: '선택 노드' }] : []),
    ...(boardSection ? [{ id: 'board', label: '보드', count: boardCount || '' }] : []),
    ...(hasTodos ? [{ id: 'todo', label: 'TODO', count: todoCount }] : []),
    ...((pipeSection || libSection) ? [{ id: 'orders', label: '오더', count: orderCount || '' }] : []),
  ];
  const activeTab = inspTabs.some((tb) => tb.id === view.factoryInspTab) ? view.factoryInspTab : (inspTabs[0]?.id || '');
  const showModeSwitch = Boolean(curRun && (curRun.kind === 'hybrid' || (view._dagGraphMemo?.pipe?.mentionEdges?.length || 0) > 0));

  const inspectorEl = inspTabs.length > 0 ? v_flex().w_full().min_w(0).gap(6)
    .when(true, (e) => withChild(e, renderFactoryInspectorTabs({
      activeTab, tabs: inspTabs, t, sem,
      onSelect: (id, ncx) => { view.factoryInspTab = id; ncx.notify(); },
    })))
    .when(activeTab === 'node' && Boolean(selectedNode), (e) => withChild(e,
      renderSelectedNodeDetails(view, selectedNode, { curRun, insp, t, sem, onOpenWorker: openWorker })
    ))
    .when(activeTab === 'board' && Boolean(boardSection), (e) => e.child(boardSection))
    .when(activeTab === 'todo' && hasTodos, (e) => e.child(renderTodoPanel(insp, t, query)))
    .when(activeTab === 'orders', (e) => e
      .when(Boolean(pipeSection), (x) => x.child(pipeSection))
      .when(Boolean(libSection), (x) => x.child(libSection))) : null;

  return v_flex().w_full().min_w(0).p(mainPanel ? 12 : 10).gap(8)
    .child(h_flex().w_full().min_w(0).pb(6).gap(6).items_center().border_b(1).border_color(alpha(t.border, 0.5))
      .child(uiIcon('sparkles', 12, t.accent))
      .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.foreground).child(curRun?.name || '팩토리'))
      .when(Boolean(curRun), (e) => withChild(e, renderFactoryInlineProgress({ curRun, t, sem })))
      .when(showModeSwitch, (e) => e.child(renderFactoryModeSwitch({ view, t, sem })))
      .when(!mainPanel, (e) => e.child(
        miniBtn('dag-expand-main', h_flex().gap(3).items_center().child(uiIcon('maximize', 10, t.accent)).child('넓게 보기'), false, t, (_e, ncx) => {
          openMainFactoryView();
          ncx.notify();
        }, '메인 패널에서 팩토리 캔버스 넓게 보기')
      ))
      .child(reloadBtn('dag-reload-btn', st.loading, t, (_e, ncx) => ensureWorkspaceDagsLoaded(view, insp, probeDags, ncx, true))))
    .when(mainPanel, (e) => e.child(
      h_flex().w_full().min_w(0).gap(0).items_start()
        .child(v_flex().flex_1().min_w(0).pr(inspectorEl ? 12 : 0).child(graphEl))
        .when(Boolean(inspectorEl), (x) => x.child(
          v_flex().w(292).flex_shrink(0).pl(12).border_l(1).border_color(alpha(t.border, 0.55)).child(inspectorEl)
        ))
    ))
    .when(!mainPanel, (e) => e
      .child(graphEl)
      .when(Boolean(inspectorEl), (x) => x.child(inspectorEl)));
};
