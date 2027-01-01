import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { hc, layout, notify, run, setShared, terminals } from 'herdr';
import { FEED_ARTIFACT_KEY, FEED_MAIN_VIEW_KEY, SIDEBAR_PANEL_KEY } from '../lib/channels.js';
import { chooseNewerDagSnapshot, resolveDagFocus } from '../lib/dag-focus.js';
import { mergeSupersetRuns } from '../lib/dag-layout.js';
import { alpha, fmtElapsedSec, semanticTokens } from '../lib/format.js';
import { mergeLiveWorkspaceRuns } from '../lib/live-workflow-projector.js';
import { ensureNoodlePipelineLoaded, projectNoodleOrders } from '../lib/noodle-pipeline.js';
import { isSectionCollapsed, toggleSectionCollapsed } from '../lib/overview-state.js';
import { findFeedAreaRootId } from '../lib/split-layout.js';
import { DAG_STATUS_META, renderDagGraphView } from './dag-graph-view.js';
import { renderFactoryLeftRail } from './factory-canvas-chrome.js';
import { renderUnifiedLibrarySection, renderUnifiedLiveBoardAndThreads, renderUnifiedPipelineSection } from './factory-sections.js';
import { badge, dot, miniBtn, phaseDot, quoteToChat, reloadBtn, uiIcon } from './primitives.js';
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
  const st = view.dagState || (view.dagState = { key: '', loading: false, data: null, error: null, lastAt: 0, selectedRun: '', selectedNode: '', follow: true, lastUserInputAt: 0, seenHintSeq: null, subTab: 'runs', showCompleted: false });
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

const startSwarmCmd = (insp, cx) => {
  if (!insp?.address) return;
  cx.spawn(async () => {
    const res = await hc(['send', '--force', insp.address, '/swarm']).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
    notify({ title: res.code === 0 ? '/swarm 시작 요청됨' : '요청 실패', body: res.code === 0 ? insp.address : String(res.stderr || ''), level: res.code === 0 ? 'info' : 'error' });
  });
};

export const renderOverviewDagCard = (view, dagSum, swarmSum, insp, t, onOpenWorker = null, searching = false) => {
  const sem = semanticTokens(t);
  const sw = swarmSum?.state || null;
  const swLive = sw?.counts?.live || 0;
  const collapsed = isSectionCollapsed(view, 'dag', searching);
  const jump = (sub) => (_e, nextCx) => {
    nextCx.stop_propagation?.();
    const st = view.dagState || (view.dagState = { key: '', loading: false, data: null, error: null, lastAt: 0, selectedRun: '', selectedNode: '', subTab: sub });
    st.subTab = sub;
    setShared(SIDEBAR_PANEL_KEY, 'dag');
    nextCx.notify();
  };
  return v_flex().w_full().min_w(0).overflow_hidden().p(9).gap(5).rounded(8).bg(t.surface).border(1).border_color(dagSum.activeCount > 0 || swLive > 0 ? t.accent : t.border)
    .child(h_flex().id('ov-sec-dag').w_full().min_w(0).gap(5).items_center().flex_wrap().cursor_pointer()
      .on_click((_ev, nextCx) => { toggleSectionCollapsed(view, 'dag'); nextCx.notify(); })
      .child(uiIcon(collapsed ? 'chevron-right' : 'chevron-down', 11, t.muted))
      .child(uiIcon('sparkles', 12, t.accent))
      .child(div().text_size(10).font_semibold().text_color(t.muted).child('SWARM × DAG'))
      .when(dagSum.activeCount > 0, (e) => e.child(badge(`${dagSum.activeCount} RUNNING`, t, true)))
      .when(swLive > 0, (e) => e.child(badge(`Sw live ${swLive}`, t, true)))
      .when(dagSum.runTotal > 0 && dagSum.activeCount === 0, (e) => e.child(badge(`${dagSum.runTotal} runs`, t, false)))
      .child(div().flex_1())
      .when(!sw && Boolean(insp?.address && insp?.provider === 'agy'), (e) => e.child(
        miniBtn('ov-sw-start', h_flex().gap(3).items_center().child(uiIcon('sparkles', 10, sem.working)).child('/swarm'), false, t, (_ev, ncx) => { ncx.stop_propagation?.(); startSwarmCmd(insp, ncx); })
      ))
      .child(miniBtn('ov-jump-dag', h_flex().gap(3).items_center().child('DAG').child(uiIcon('chevron-right', 10, t.accent)), true, t, jump('runs'))))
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
          .hover((s) => s.bg(t.hover)).on_click(jump('runs'))
          .child(uiIcon(meta.icon, 11, meta.tone(t)))
          .child(div().flex_1().min_w(0).truncate().text_size(10).font_medium().text_color(t.foreground).child(n.id))
          .when(Boolean(n.route), (x) => x.child(badge(n.route, t, false)))
          .when(Boolean(dur), (x) => x.child(div().text_size(9).text_color(sem.subtleText).child(dur)));
      })))
      .when(swarmSum?.board?.length > 0, (e) => e.children(swarmSum.board.slice(0, 2).map((b) =>
        h_flex().id(`ov-sw-b-${b.seq}`).px(7).py(4).gap(5).items_center().rounded(5).bg(alpha(t.raised, 0.8)).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_ev, ncx) => {
            (view.swarmExpandedBoard || (view.swarmExpandedBoard = new Set())).add(b.seq);
            jump('board')(_ev, ncx);
          })
          .child(div().text_size(9).font_semibold().text_color(sem.subtleText).child(`#${b.seq}`))
          .child(badge(b.agent || 'worker', t, false))
          .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.muted).child(b.preview || b.text || ''))
      ))));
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
    dagRuns: baseRuns,
    swarm: rawSwarm,
    gitWorktrees: view.gitState?.data?.worktrees || [],
    ulwGoals: insp?.goal ? [insp.goal] : [],
  });
  const liveTerms = typeof terminals === 'function' ? terminals().filter((tm) => tm.state === 'live') : [];
  const runs = mergeLiveWorkspaceRuns({
    dagRuns: rawRuns || [],
    swarm: rawSwarm,
    insp,
    liveTerminals: liveTerms,
    noodleModel: baseRuns.length > 0 ? { ...noodleModel, topologyRun: null } : noodleModel,
  });
  const library = st.data?.library || [];
  const searching = Boolean(String(query || '').trim());
  const focus = resolveDagFocus({ runs, st, nowMs: Date.now(), mayTakeFocus: !searching && !view.modalOpen });
  const curRun = focus.curRun;
  const activeCnt = runs.filter((r) => r.status === 'running' || r.status === 'paused').length;
  const openWorker = (w, ncx) => {
    if (!w?.conversationId) return;
    view.swarmSelectedWorker = { ...w, _from: 'dag' };
    ensureWorkerLoaded(view, w, insp?.machine || null, ncx, false);
    ncx.notify();
  };
  const boardSection = renderUnifiedLiveBoardAndThreads({ view, insp, curRun, t, sem, query, onOpenWorker: openWorker });
  const pipeSection = renderUnifiedPipelineSection({
    view, insp, noodleModel, baseRuns, t, query, cx, onOpenWorker: openWorker,
    onJumpGraph: (targetRun, ncx) => { if (targetRun?.key) { st.selectedRun = targetRun.key; st.follow = false; } ncx.notify(); },
  });
  const libSection = renderUnifiedLibrarySection({ view, insp, library, t, query });

  const graphEl = renderDagGraphView({
    view, insp, t, query, runs, curRun, st, focus, invalidateDag, mainPanel,
    probeDags: (ncx) => ensureWorkspaceDagsLoaded(view, insp, probeDags, ncx, true),
    onOpenWorker: openWorker,
    onOpenCanvas: () => { if (!mainPanel) openMainFactoryView(); },
  });
  const hasThreads = Boolean(insp?.swarm?.threads?.length);

  return v_flex().w_full().min_w(0).p(mainPanel ? 14 : 10).gap(9)
    .child(h_flex().w_full().min_w(0).gap(5).items_center().flex_wrap()
      .child(uiIcon('sparkles', 12, t.accent))
      .child(div().text_size(11).font_semibold().text_color(t.foreground).child('통합 팩토리'))
      .when(activeCnt > 0, (e) => e.child(badge(`${activeCnt} 실행 중`, t, true)))
      .when(activeCnt === 0 && runs.length > 0, (e) => e.child(badge(`${runs.length}건`, t, false)))
      .child(div().flex_1())
      .when(!mainPanel, (e) => e.child(
        miniBtn('dag-expand-main', h_flex().gap(3).items_center().child(uiIcon('maximize', 10, t.accent)).child('넓게 보기'), false, t, (_e, ncx) => {
          openMainFactoryView();
          ncx.notify();
        }, '메인 패널에서 팩토리 캔버스 넓게 보기')
      ))
      .when(!insp?.swarm && Boolean(insp?.address && insp?.provider === 'agy'), (e) => e.child(
        miniBtn('dag-sw-start', h_flex().gap(3).items_center().child(uiIcon('sparkles', 10, sem.working)).child('/swarm'), false, t, (_e, ncx) => startSwarmCmd(insp, ncx))
      ))
      .child(miniBtn('dag-new-btn', h_flex().gap(3).items_center().child(uiIcon('sparkles', 10, t.accent)).child('새 DAG'), true, t, (_e, ncx) => {
        quoteToChat(insp, 'mass-ulw DAG 워크플로로 병렬 실행해줘: '); ncx.notify();
      }))
      .child(reloadBtn('dag-reload-btn', st.loading, t, (_e, ncx) => ensureWorkspaceDagsLoaded(view, insp, probeDags, ncx, true))))
    .when(mainPanel, (e) => e.child(
      h_flex().w_full().min_w(0).gap(12).items_start()
        .child(renderFactoryLeftRail({ view, insp, curRun, t, sem, onOpenWorker: openWorker }))
        .child(v_flex().flex_1().min_w(0).gap(9)
          .child(graphEl)
          .when(Boolean(boardSection && hasThreads), (x) => x.child(boardSection))
          .when(Boolean(pipeSection), (x) => x.child(pipeSection))
          .when(Boolean(libSection), (x) => x.child(libSection)))
    ))
    .when(!mainPanel, (e) => e
      .child(graphEl)
      .when(Boolean(boardSection), (x) => x.child(boardSection))
      .when(Boolean(pipeSection), (x) => x.child(pipeSection))
      .when(Boolean(libSection), (x) => x.child(libSection)));
};
