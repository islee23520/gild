import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { layout, run, setShared, terminals } from 'herdr';
import { FEED_ARTIFACT_KEY, FEED_MAIN_VIEW_KEY } from '../lib/channels.js';
import { chooseNewerDagSnapshot, resolveDagFocus } from '../lib/dag-focus.js';
import { filterDagNodes, mergeSupersetRuns } from '../lib/dag-layout.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { mergeLiveWorkspaceRuns } from '../lib/live-workflow-projector.js';
import { ensureNoodlePipelineLoaded, projectNoodleOrders } from '../lib/noodle-pipeline.js';
import { findFeedAreaRootId } from '../lib/split-layout.js';
import { renderDagGraphView, renderSelectedNodeDetails, resolveSelectedDagNode } from './dag-graph-view.js';
import { renderFactoryInlineProgress, renderFactoryInspectorTabs } from './factory-canvas-chrome.js';
import { renderUnifiedLibrarySection, renderUnifiedLiveBoardAndThreads, renderUnifiedPipelineSection } from './factory-sections.js';
import { dot, miniBtn, uiIcon, withChild } from './primitives.js';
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
  const hasExplicitNode = Boolean(curRun?.key && st.follow === false && st.selectedNode?.startsWith(`${curRun.key}:`));
  const selectedNode = hasExplicitNode ? resolveSelectedDagNode(visibleNodes, curRun, st, focus) : null;
  const boardSection = renderUnifiedLiveBoardAndThreads({ view, insp, curRun, t, sem, query, onOpenWorker: openWorker });
  const pipeSection = renderUnifiedPipelineSection({
    view, insp, noodleModel, baseRuns, t, query, cx, onOpenWorker: openWorker,
    onJumpGraph: (targetRun, ncx) => {
      if (targetRun?.key) {
        st.selectedRun = targetRun.key;
        st.selectedNode = '';
        st.follow = false;
        if (view.factoryInspTab === 'node') view.factoryInspTab = 'board';
      }
      ncx.notify();
    },
  });
  const libSection = renderUnifiedLibrarySection({ insp, library, t, query });
  const boardCount = insp?.swarm?.boardTotal || curRun?.boardTail?.length || insp?.swarm?.threads?.length || 0;
  const orderCount = (noodleModel?.orders?.length || 0) + (library.length || 0);
  const inspTabs = [
    ...(boardSection ? [{ id: 'board', label: '보드', count: boardCount || '' }] : []),
    ...((pipeSection || libSection) ? [{ id: 'orders', label: '오더', count: orderCount || '' }] : []),
    ...(selectedNode ? [{ id: 'node', label: '선택 노드' }] : []),
  ];
  const activeTab = inspTabs.some((tb) => tb.id === view.factoryInspTab)
    ? view.factoryInspTab
    : (inspTabs[0]?.id || '');
  const wideSplit = mainPanel && (view.feedWidth || 920) >= 820;

  const inspectorEl = inspTabs.length > 0 ? v_flex().w_full().min_w(0).gap(6)
    .when(inspTabs.length > 1, (e) => withChild(e, renderFactoryInspectorTabs({
      activeTab, tabs: inspTabs, t, sem,
      onSelect: (id, ncx) => { view.factoryInspTab = id; ncx.notify(); },
    })))
    .when(activeTab === 'node' && Boolean(selectedNode), (e) => withChild(e,
      renderSelectedNodeDetails(view, selectedNode, { curRun, insp, t, sem, onOpenWorker: openWorker })
    ))
    .when(activeTab === 'board' && Boolean(boardSection), (e) => e.child(boardSection))
    .when(activeTab === 'orders', (e) => e
      .when(Boolean(pipeSection), (x) => x.child(pipeSection))
      .when(Boolean(libSection), (x) => x.child(libSection))) : null;

  const runStatus = curRun ? ((curRun.counts?.running || 0) > 0 ? 'working' : ((curRun.counts?.failed || 0) > 0 ? 'blocked' : 'done')) : 'idle';
  return v_flex().w_full().min_w(0).p(mainPanel ? 12 : 10).gap(8)
    .child(h_flex().w_full().min_w(0).pb(6).gap(6).items_center().border_b(1).border_color(alpha(t.border, 0.5))
      .child(dot(runStatus, t, 7))
      .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.foreground).child(curRun?.name || '팩토리'))
      .when(Boolean(curRun), (e) => withChild(e, renderFactoryInlineProgress({ curRun, t, sem })))
      .when(!mainPanel, (e) => e.child(
        miniBtn('dag-expand-main', h_flex().gap(3).items_center().child(uiIcon('maximize', 10, t.accent)).child('넓게 보기'), false, t, (_e, ncx) => {
          openMainFactoryView();
          ncx.notify();
        }, '메인 패널에서 팩토리 캔버스 넓게 보기')
      )))
    .when(wideSplit, (e) => e.child(
      h_flex().w_full().min_w(0).gap(0).items_start()
        .child(v_flex().flex_1().min_w(0).pr(inspectorEl ? 12 : 0).child(graphEl))
        .when(Boolean(inspectorEl), (x) => x.child(
          v_flex().w(292).flex_shrink(0).pl(12).border_l(1).border_color(alpha(t.border, 0.55)).child(inspectorEl)
        ))
    ))
    .when(!wideSplit, (e) => e
      .child(graphEl)
      .when(Boolean(inspectorEl), (x) => x.child(inspectorEl)));
};
