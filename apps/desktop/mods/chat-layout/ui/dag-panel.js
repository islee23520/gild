import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, exec, hc, notify, setShared, shared } from 'herdr';
import { openCanvasStudio } from '../lib/canvas-studio.js';
import { SIDEBAR_PANEL_KEY, TARGET_KEY } from '../lib/channels.js';
import { chooseNewerDagSnapshot, resolveDagFocus } from '../lib/dag-focus.js';
import { filterDagBoardTail, filterDagLibrary, mergeSupersetRuns } from '../lib/dag-layout.js';
import { alpha, fmtElapsedSec, semanticTokens } from '../lib/format.js';
import { ensureNoodlePipelineLoaded, projectNoodleOrders } from '../lib/noodle-pipeline.js';
import { isSectionCollapsed, toggleSectionCollapsed } from '../lib/overview-state.js';
import { DAG_STATUS_META, renderDagGraphView } from './dag-graph-view.js';
import { renderNoodlePipelineView } from './noodle-pipeline-view.js';
import { badge, chipBtn, dot, miniBtn, phaseDot, quoteToChat, reloadBtn, uiIcon } from './primitives.js';
import { renderSwarmDrawer } from './swarm-drawer.js';
import { ensureWorkerLoaded, renderSwarmWorkerView } from './swarm-worker-view.js';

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

export const renderDagPanel = (view, insp, t, query, cx, { probeDags, invalidateDag }) => {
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
  const st = view.dagState || (view.dagState = { key: '', loading: false, data: null, error: null, lastAt: 0, selectedRun: '', selectedNode: '', follow: true, lastUserInputAt: 0, seenHintSeq: null, subTab: 'runs', showCompleted: false });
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
  const extraRuns = [...(noodleModel.topologyRun ? [noodleModel.topologyRun] : []), ...(noodleModel.workflowRuns || [])];
  const runs = [...baseRuns, ...extraRuns.filter((r) => !baseRuns.some((b) => b.key === r.key))];
  const library = st.data?.library || [];
  const filteredLibrary = filterDagLibrary(library, query);
  const searching = Boolean(String(query || '').trim());
  const subTab = st.subTab || 'runs';
  const focus = resolveDagFocus({ runs, st, nowMs: Date.now(), mayTakeFocus: !searching && !view.modalOpen });
  const curRun = focus.curRun;
  const swBoardCount = insp?.swarm?.boardTotal || insp?.swarm?.recentBoard?.length || curRun?.boardTail?.length || 0;
  const swThreadCount = (insp?.swarm?.threads?.length || 0) + (insp?.swarm?.screenshots?.length || 0);
  const cnt = (label, n) => (n > 0 ? `${label} ${n}` : label);
  const openWorker = (w, ncx) => {
    if (!w?.conversationId) return;
    view.swarmSelectedWorker = { ...w, _from: 'dag' };
    ensureWorkerLoaded(view, w, insp?.machine || null, ncx, false);
    ncx.notify();
  };

  return v_flex().w_full().min_w(0).p(10).gap(8)
    .child(h_flex().w_full().min_w(0).gap(4).items_center().flex_wrap()
      .child(chipBtn('dag-tab-runs', cnt('그래프', runs.length), subTab === 'runs', t, (_e, ncx) => { st.subTab = 'runs'; ncx.notify(); }))
      .child(chipBtn('dag-tab-pipeline', cnt('파이프라인', noodleModel.orders.length), subTab === 'pipeline', t, (_e, ncx) => { st.subTab = 'pipeline'; ncx.notify(); }))
      .child(chipBtn('dag-tab-board', cnt('보드', swBoardCount), subTab === 'board', t, (_e, ncx) => { st.subTab = 'board'; ncx.notify(); }))
      .when(Boolean(insp?.swarm || insp?.provider === 'agy'), (e) => e.child(
        chipBtn('dag-tab-threads', cnt('스레드', swThreadCount), subTab === 'threads', t, (_e, ncx) => { st.subTab = 'threads'; ncx.notify(); })
      ))
      .child(chipBtn('dag-tab-lib', cnt('라이브러리', searching ? filteredLibrary.length : library.length), subTab === 'library', t, (_e, ncx) => { st.subTab = 'library'; ncx.notify(); }))
      .child(div().flex_1())
      .when(!insp?.swarm && Boolean(insp?.address && insp?.provider === 'agy'), (e) => e.child(
        miniBtn('dag-sw-start', h_flex().gap(3).items_center().child(uiIcon('sparkles', 10, sem.working)).child('/swarm'), false, t, (_e, ncx) => startSwarmCmd(insp, ncx))
      ))
      .child(miniBtn('dag-canvas-btn', h_flex().gap(3).items_center().child(uiIcon('git-branch', 10, t.accent)).child('캔버스'), false, t, (_e, ncx) => {
        openCanvasStudio({ cwd: insp?.cwd || '', canvasId: curRun?.key || '', addr: insp?.address, appHome, exec, shared, setShared, targetKey: TARGET_KEY, notify }, ncx);
      }))
      .child(miniBtn('dag-new-btn', h_flex().gap(3).items_center().child(uiIcon('sparkles', 10, t.accent)).child('새 DAG'), true, t, (_e, ncx) => {
        quoteToChat(insp, 'mass-ulw DAG 워크플로로 병렬 실행해줘: '); ncx.notify();
      }))
      .child(reloadBtn('dag-reload-btn', st.loading, t, (_e, ncx) => ensureWorkspaceDagsLoaded(view, insp, probeDags, ncx, true))))
    .when(subTab === 'runs', (e) => e.child(
      renderDagGraphView({
        view, insp, t, query, runs, curRun, st, focus, invalidateDag,
        probeDags: (ncx) => ensureWorkspaceDagsLoaded(view, insp, probeDags, ncx, true),
        onOpenWorker: openWorker,
      })
    ))
    .when(subTab === 'pipeline', (e) => e.child(
      renderNoodlePipelineView({
        view, insp, t, query, dagRuns: baseRuns, cx,
        onOpenWorker: openWorker,
        onJumpGraph: (targetRun, ncx) => {
          st.subTab = 'runs';
          if (targetRun?.key) { st.selectedRun = targetRun.key; st.follow = false; }
          ncx.notify();
        },
      })
    ))
    .when(subTab === 'board', (e) => {
      if (insp?.swarm) {
        view.swarmSubTab = 'board';
        return e.child(renderSwarmDrawer(insp, t, true, query, view, { hideSubTabs: true }));
      }
      const tail = filterDagBoardTail(curRun?.boardTail || [], query);
      return e.child(
        v_flex().w_full().min_w(0).gap(5)
          .when(tail.length === 0, (x) => x.child(div().p(10).rounded(7).bg(t.surface).border(1).border_color(t.border).text_size(10.5).text_color(sem.subtleText)
            .child(searching ? '검색 결과가 없습니다.' : '기록된 Swarm / DAG 보드 메시지가 없습니다.')))
          .children([...tail].reverse().map((b, idx) =>
            v_flex().id(`dag-bt-${idx}`).w_full().min_w(0).px(8).py(6).gap(3).rounded(6).bg(t.surface).border(1).border_color(t.border)
              .child(h_flex().gap(5).items_center()
                .child(badge(b?.sender || b?.channel || 'board', t, false))
                .when(Boolean(b?.channel && b.channel !== b.sender), (x) => x.child(badge(`#${b.channel}`, t, false)))
                .child(div().flex_1())
                .when(Boolean(b?.ts), (x) => x.child(div().text_size(9).text_color(sem.subtleText).child(String(b.ts).slice(11, 16)))))
              .child(div().text_size(10.5).text_color(t.foreground).child(String(b?.text || b?.preview || '')))
          ))
      );
    })
    .when(subTab === 'threads', (e) => e.child(
      renderSwarmDrawer(insp, t, true, query, view, { hideSubTabs: false, hideBoardTab: true })
    ))
    .when(subTab === 'library', (e) => e
      .when(filteredLibrary.length === 0, (x) => x.child(div().p(12).rounded(8).bg(t.surface).border(1).border_color(t.border).text_size(10.5).text_color(sem.subtleText)
        .child(searching ? '검색 결과가 없습니다.' : '.omo/dags/library 에 저장된 재사용 DAG 템플릿이 없습니다.')))
      .children(filteredLibrary.map((item, idx) =>
        v_flex().id(`dag-lib-${idx}`).w_full().p(8).gap(4).rounded(7).bg(t.surface).border(1).border_color(t.border)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.foreground).child(item.name))
            .when(item.nodeCount > 0, (x) => x.child(badge(`${item.nodeCount} nodes`, t, false)))
            .child(miniBtn(`dag-lib-run-${idx}`, h_flex().gap(3).items_center().child(uiIcon('corner-up-right', 10, t.accent)).child('실행 인용'), true, t, (_ev, ncx) => {
              quoteToChat(insp, item.scriptPath ? `run_workflow로 ${item.name} (${item.scriptPath}) 실행해줘` : `gild dag로 ${item.name} 워크플로 실행해줘`);
              ncx.notify();
            })))
          .when(Boolean(item.description), (x) => x.child(div().text_size(10).text_color(t.muted).child(item.description)))
      )));
};
