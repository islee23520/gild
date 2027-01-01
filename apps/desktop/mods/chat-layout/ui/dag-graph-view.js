import { PathBuilder, div } from 'gpui-kit';
import { Scrollbar, h_flex, v_flex } from 'gpui-base';
import { run, settings } from 'herdr';
import { filterDagNodes, formatDagDetail, partitionDagRuns } from '../lib/dag-layout.js';
import { layoutHorizontalPipeline } from '../lib/dag-pipeline-layout.js';
import { alpha, fmtElapsedSec, middleEllipsis, semanticTokens } from '../lib/format.js';
import { copyTextToClipboard } from '../lib/message-copy.js';
import { renderCanvasApprovalBar } from './canvas-approval-bar.js';
import { personaAvatar } from './persona-avatar.js';
import { badge, chipBtn, miniBtn, quoteToChat, uiIcon, withChild } from './primitives.js';

export const DAG_STATUS_META = {
  running: { icon: 'circle-half', label: 'RUNNING', tone: (t) => semanticTokens(t).working },
  completed: { icon: 'circle-check', label: 'DONE', tone: (t) => semanticTokens(t).done },
  failed: { icon: 'alert', label: 'FAILED', tone: (t) => semanticTokens(t).blocked },
  paused: { icon: 'clock', label: 'PAUSED', tone: (t) => semanticTokens(t).working },
  skipped: { icon: 'minus', label: 'SKIPPED', tone: (t) => semanticTokens(t).idle },
  pending: { icon: 'circle', label: 'PENDING', tone: (t) => semanticTokens(t).subtleText },
};

const LOOP_PILLS = ['plan', 'code', 'test', 'gate'];
let _dgZoom = 1, _dgZoomAt = 0;
const dgScale = () => { const now = Date.now(); if (now - _dgZoomAt >= 3000) { const z = Number(settings()?.zoom); _dgZoom = z > 0 && Number.isFinite(z) ? z : 1; _dgZoomAt = now; } return _dgZoom; };
const nodeAvatarStatus = (st) => (st === 'running' ? 'working' : (st === 'failed' || st === 'paused' ? 'blocked' : (st === 'completed' ? 'done' : 'idle')));
const edgeTone = (st, sem) => (st === 'running' || st === 'completed' ? sem.done : (st === 'failed' ? sem.blocked : (st === 'paused' ? sem.working : sem.subtleText)));

const renderPipelineEdgesLayer = (edges, stageW, stageH, sem) => {
  if (!edges.length || !globalThis.window?.paint_path) return null;
  const z = dgScale(), paths = [];
  for (const e of edges.slice(0, 48)) {
    const col = edgeTone(e.status, sem);
    const live = e.status === 'running' || e.status === 'completed';
    let pb = live ? PathBuilder.stroke(2.0 * z) : PathBuilder.stroke(1.4 * z).dash_array([4 * z, 3 * z]);
    const dx = Math.max(24, Math.round(Math.abs(e.toX - e.fromX) * 0.5));
    pb = pb.move_to(e.fromX, e.fromY).cubic_bezier_to(e.toX - 5, e.toY, e.fromX + dx, e.fromY, e.toX - dx, e.toY);
    paths.push(globalThis.window.paint_path(pb.build(), col).absolute().top(0).left(0).size_full());
    const arr = PathBuilder.stroke(1.8 * z)
      .move_to(e.toX - 8, e.toY - 4).line_to(e.toX - 2, e.toY).line_to(e.toX - 8, e.toY + 4).build();
    paths.push(globalThis.window.paint_path(arr, col).absolute().top(0).left(0).size_full());
  }
  return div().absolute().top(0).left(0).w(stageW).h(stageH).overflow_hidden().children(paths);
};

const renderObsidianNodeCard = (n, { curRun, insp, selected, t, sem, onSelect }) => {
  const meta = DAG_STATUS_META[n.status] || DAG_STATUS_META.pending;
  const isRun = n.status === 'running', isDone = n.status === 'completed', isFail = n.status === 'failed', isPause = n.status === 'paused';
  const isWait = !isRun && !isDone && !isFail && !isPause;
  const ringCol = isFail ? sem.blocked : (isPause ? sem.working : ((isRun || isDone) ? sem.done : alpha(t.border, 0.95)));
  const borderCol = selected ? sem.done : (isRun ? alpha(sem.done, 0.85) : (isFail ? sem.blocked : (isPause ? alpha(sem.working, 0.85) : (isDone ? alpha(sem.done, 0.45) : alpha(t.border, 0.9)))));
  const bgCol = selected ? alpha(sem.done, 0.14) : (isRun ? alpha(sem.done, 0.08) : (isFail ? alpha(sem.blocked, 0.11) : t.raised));
  const roleTag = String(n.route || (n.mode === 'swarm_group' ? 'SWARM' : (n.mode === 'hc_lane' ? 'HC_LANE' : 'AGENT'))).toUpperCase();
  const dur = n.elapsedSec != null ? fmtElapsedSec(n.elapsedSec) : '';
  const subLine = [n.model || n.preview || meta.label, dur].filter(Boolean).join(' · ');
  const avatarPersona = { address: n.laneAddress || n.conversationId || n.id, name: n.label || n.id, role: n.route || n.mode || '', provider: n.mode === 'hc_lane' ? 'codex' : (insp?.provider || 'agy') };
  const litPill = isDone ? 3 : (isRun ? 2 : (isPause ? 3 : 0));

  return v_flex().id(`dag-gnode-${curRun.key}-${n.id}`).absolute().left(n.x).top(n.y).w(n.w).h(n.h)
    .px(9).py(7).gap(5).rounded(12).cursor_pointer().bg(bgCol).border(selected ? 2 : 1).border_color(borderCol)
    .hover((s) => s.border_color(sem.done)).on_click(onSelect)
    .when(n.hasIn, (e) => e.child(div().absolute().left(-5).top(Math.round(n.h / 2) - 4).size(8).rounded(99).bg(isRun || isDone ? sem.done : t.surface).border(1.5).border_color(ringCol)))
    .when(n.hasOut, (e) => e.child(div().absolute().right(-5).top(Math.round(n.h / 2) - 4).size(8).rounded(99).bg(isRun || isDone ? sem.done : t.surface).border(1.5).border_color(ringCol)))
    .child(h_flex().w_full().min_w(0).gap(8).items_center()
      .child(div().relative().flex_shrink(0).p(2).rounded(99).border(2).border_color(ringCol).bg(t.surface)
        .child(personaAvatar(avatarPersona, nodeAvatarStatus(n.status), t, { size: 38, showTool: false, bgCutout: t.surface }))
        .when(isRun, (e) => e.child(h_flex().absolute().top(-3).right(-3).size(14).rounded(99).items_center().justify_center().bg(sem.working).child(uiIcon('sparkles', 8.5, '#111111'))))
        .when(isWait, (e) => e.child(div().absolute().top(-5).right(-5).px(3).rounded(99).bg(t.chrome).border(1).border_color(t.border).text_size(7.5).font_semibold().text_color(t.dim).child('zzz'))))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().w_full().min_w(0).gap(4).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(8.5).font_semibold().text_color(isRun ? sem.done : (isPause ? sem.working : t.dim)).child(middleEllipsis(roleTag, 16)))
          .when(n.mode === 'swarm_group' || n.mode === 'hc_lane', (e) => e.child(div().flex_shrink(0).px(4).rounded(4).bg(alpha(sem.done, 0.16)).text_size(8).font_semibold().text_color(sem.done).child(n.mode === 'swarm_group' ? 'SW' : 'HC'))))
        .child(div().w_full().min_w(0).truncate().text_size(11).font_bold().text_color(t.foreground).child(middleEllipsis(n.label || n.id, 17)))
        .child(div().w_full().min_w(0).truncate().text_size(9).text_color(isFail ? sem.blocked : t.muted).child(middleEllipsis(subLine, 22)))))
    .when(n.showPills, (e) => e.child(
      h_flex().w_full().gap(4).items_center()
        .children(LOOP_PILLS.map((lbl, idx) => {
          const lit = idx <= litPill && !isWait;
          return h_flex().flex_1().h(16).rounded(4).items_center().justify_center()
            .bg(lit ? alpha(sem.done, 0.18) : alpha(t.background, 0.55))
            .border(1).border_color(lit ? alpha(sem.done, 0.65) : alpha(t.border, 0.6))
            .text_size(8).font_semibold().text_color(lit ? sem.done : sem.subtleText).child(lbl);
        }))
    ));
};

const renderWaffleStrip = (curRun, t, sem) => {
  const total = Math.max(1, curRun?.total || 1), done = curRun?.counts?.completed || 0, running = curRun?.counts?.running || 0;
  const cells = 18, doneCells = Math.round((done / total) * cells), runCells = running > 0 ? Math.max(1, Math.round((running / total) * cells)) : 0;
  return h_flex().gap(2).items_center().children(Array.from({ length: cells }, (_, i) => {
    const col = i < doneCells ? sem.done : (i < doneCells + runCells ? sem.working : alpha(t.foreground, 0.1));
    return div().size(7).rounded(2).bg(col);
  }));
};

const renderSelectedNodeDetails = (view, n, { curRun, insp, t, sem, onOpenWorker }) => {
  if (!n) return null;
  const meta = DAG_STATUS_META[n.status] || DAG_STATUS_META.pending, tone = meta.tone(t);
  const detail = formatDagDetail(n), rawKey = `${curRun.key}:${n.id}`;
  const rawMap = view.dagRawToggled || (view.dagRawToggled = new Map());
  const rawOpen = rawMap.has(rawKey) ? rawMap.get(rawKey) : detail.summaryPairs.length === 0;
  const cpKey = `dag-cp-${n.id}`, copied = view.copiedId === cpKey, dur = n.elapsedSec != null ? fmtElapsedSec(n.elapsedSec) : '';
  const avatarPersona = { address: n.laneAddress || n.conversationId || n.id, name: n.label || n.id, role: n.route || '', provider: n.mode === 'hc_lane' ? 'codex' : (insp?.provider || 'agy') };

  return v_flex().w_full().min_w(0).p(9).gap(6).rounded(10).bg(t.surface).border(1).border_color(alpha(sem.done, 0.45))
    .child(h_flex().w_full().min_w(0).gap(7).items_center().flex_wrap()
      .child(personaAvatar(avatarPersona, nodeAvatarStatus(n.status), t, { size: 28, showTool: false, bgCutout: t.surface }))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(5).items_center()
          .child(div().text_size(9.5).font_semibold().text_color(tone).child(meta.label))
          .child(div().min_w(0).truncate().text_size(11.5).font_bold().text_color(t.foreground).child(n.label || n.id)))
        .when(Boolean(dur || n.model), (e) => e.child(div().text_size(9).text_color(t.muted).child([n.model, dur].filter(Boolean).join(' · ')))))
      .when(Boolean(n.laneAddress), (e) => e.child(miniBtn('dag-det-peek', h_flex().gap(3).items_center().child(uiIcon('terminal', 10, t.accent)).child('터미널'), false, t, () => run('terminal.peek', { terminal: n.laneAddress }))))
      .when(Boolean(n.conversationId && onOpenWorker), (e) => e.child(miniBtn('dag-det-worker', h_flex().gap(3).items_center().child(uiIcon('corner-up-right', 10, sem.done)).child('워커 기록'), true, t, (_ev, ncx) => onOpenWorker({ name: n.label || n.id, conversationId: n.conversationId, role: n.route, model: n.model }, ncx))))
      .child(miniBtn('dag-det-quote', h_flex().gap(3).items_center().child(uiIcon('corner-up-right', 10, t.muted)).child('인용'), false, t, (_ev, ncx) => { quoteToChat(insp, `[DAG ${curRun.key} / ${n.id}] ${(detail.rawText || meta.label).slice(0, 220)}`); ncx.notify(); })))
    .child(h_flex().w_full().gap(4).items_center().flex_wrap()
      .when(Boolean(n.mode), (e) => e.child(badge(n.mode.toUpperCase(), t, n.mode !== 'agent')))
      .when(Boolean(n.route), (e) => e.child(badge(n.route, t, false)))
      .when(Boolean(n.laneAddress), (e) => e.child(badge(`hc:${n.laneAddress}`, t, true)))
      .when(Boolean(n.channel), (e) => e.child(badge(`#${String(n.channel).replace(/^#+/, '')}`, t, true)))
      .when(Boolean(n.forkOf), (e) => e.child(badge(`fork:${n.forkOf}`, t, false)))
      .when(n.verifierFor?.length > 0, (e) => e.child(badge(`verify:${n.verifierFor.join(',')}`, t, true)))
      .when(n.cached, (e) => e.child(badge('캐시', t, false)))
      .when(n.dynamic, (e) => e.child(badge('+dyn', t, false))))
    .when(detail.summaryPairs.length > 0, (e) => e.child(
      h_flex().w_full().gap(4).items_center().flex_wrap().children(detail.summaryPairs.map((p) => {
        const valColor = (p.key === 'error' || p.value === 'false') ? sem.blocked : ((p.key === 'ok' && p.value === 'true') || p.value === 'passed' ? sem.done : t.foreground);
        return h_flex().px(6).py(2).gap(4).rounded(4).bg(t.raised).border(1).border_color(alpha(t.border, 0.7)).child(div().text_size(9).text_color(sem.subtleText).child(p.key)).child(div().text_size(9.5).font_semibold().text_color(valColor).child(p.value));
      }))
    ))
    .when(Boolean(detail.rawText), (e) => e.child(
      v_flex().w_full().min_w(0).gap(4)
        .child(h_flex().w_full().gap(5).items_center()
          .child(h_flex().id('dag-det-raw-tog').px(5).py(2).gap(3).rounded(4).cursor_pointer().items_center().hover((s) => s.bg(t.hover)).on_click((_ev, ncx) => { rawMap.set(rawKey, !rawOpen); ncx.notify(); })
            .child(uiIcon(rawOpen ? 'chevron-down' : 'chevron-right', 10, t.muted))
            .child(div().text_size(9.5).font_medium().text_color(t.muted).child(`${detail.isJson ? 'Raw JSON' : '출력 상세'}${detail.truncated ? ' (일부 생략)' : ''}`)))
          .child(div().flex_1())
          .child(miniBtn('dag-det-copy', h_flex().gap(3).items_center().child(uiIcon(copied ? 'check' : 'copy', 10, copied ? sem.done : t.muted)).child(copied ? '복사됨' : '복사'), false, t, (_ev, ncx) => copyTextToClipboard(view, cpKey, detail.rawText, ncx))))
        .when(rawOpen, (x) => x.child(v_flex().id('dag-det-raw-scroll').w_full().min_w(0).max_h(150).overflow_y_scrollbar().p(6).rounded(6).bg(t.background).border(1).border_color(alpha(t.border, 0.7)).child(div().w_full().min_w(0).text_size(9.5).text_color(n.error ? sem.blocked : t.muted).child(detail.rawText))))
    ));
};

export const renderDagGraphView = ({ view, insp, t, query, runs, curRun, st, focus = null, invalidateDag, probeDags, onOpenWorker, mainPanel = false, onOpenCanvas = null }) => {
  const sem = semanticTokens(t), { activeRuns, completedRuns } = partitionDagRuns(runs), showCompleted = Boolean(st.showCompleted) || activeRuns.length === 0;
  const canvasW = mainPanel ? Math.min(1120, Math.max(460, (view.feedWidth || 920) - 48)) : Math.min(760, Math.max(240, (view.rightSidebarWidth || 420) - 36)), dm = view._dagGraphMemo;
  let visibleNodes, pipe;
  if (dm && dm.curRun === curRun && dm.query === query) ({ visibleNodes, pipe } = dm);
  else {
    visibleNodes = curRun ? filterDagNodes(curRun.nodes || [], query) : [];
    pipe = curRun ? layoutHorizontalPipeline(visibleNodes, curRun) : { columns: [], edges: [], stageW: 320, stageH: 140 };
    view._dagGraphMemo = { curRun, query, visibleNodes, pipe };
  }
  const selectedId = (st.follow === false && st.selectedNode?.startsWith(`${curRun?.key}:`))
    ? st.selectedNode.slice(`${curRun.key}:`.length)
    : ((focus?.focusNodeId && visibleNodes.some((n) => n.id === focus.focusNodeId)) ? focus.focusNodeId : (visibleNodes.find((n) => n.status === 'running' || n.status === 'failed')?.id || visibleNodes[0]?.id || ''));
  const selectedNode = visibleNodes.find((n) => n.id === selectedId) || null;
  const kindLabel = curRun?.kind === 'swarm' ? 'AGY SWARM' : (curRun?.kind === 'hybrid' ? 'HYBRID' : (curRun?.kind === 'canvas' ? 'CANVAS' : 'OMO DAG'));
  const runChip = (id, label, active, activeDot, onClick) => chipBtn(id, h_flex().gap(4).items_center().when(activeDot, (e) => e.child(uiIcon('circle-half', 10, sem.working))).child(div().max_w(200).truncate().child(label)), active, t, onClick);
  const pinRun = (key) => (_ev, ncx) => { st.selectedRun = key; st.follow = false; st.lastUserInputAt = Date.now(); ncx.notify(); };
  const liveCnt = curRun?.counts?.running || 0, waitCnt = (curRun?.counts?.pending || 0) + (curRun?.counts?.paused || 0);
  const stageW = Math.max(canvasW, pipe.stageW);

  return v_flex().w_full().min_w(0).gap(8)
    .when(Boolean(focus?.offer || (st.follow === false && activeRuns.length > 0)), (e) => e.child(
      h_flex().w_full().px(8).py(5).gap(6).items_center().rounded(8).bg(alpha(sem.done, 0.12)).border(1).border_color(alpha(sem.done, 0.45))
        .child(uiIcon('circle-half', 10, sem.working))
        .child(div().flex_1().min_w(0).truncate().text_size(10).font_medium().text_color(t.foreground).child(focus?.offer ? `${focus.offer.label} 실행 중` : '수동 고정됨 (활성 실행 존재)'))
        .child(miniBtn('dag-follow-rearm', focus?.offer ? '이동 · 추적' : '활성 추적', true, t, (_ev, ncx) => { st.follow = true; st.selectedRun = focus?.offer?.key || ''; st.selectedNode = focus?.offer?.node ? `${focus.offer.key}:${focus.offer.node}` : ''; if (focus?.offer?.seq) st.seenHintSeq = focus.offer.seq; ncx.notify(); }))
    ))
    .when(runs.length > 1, (e) => e.child(
      h_flex().w_full().gap(4).items_center().flex_wrap()
        .children(activeRuns.map((r, idx) => runChip(`dag-act-${idx}`, `${r.name} (${r.counts?.completed || 0}/${r.total})`, curRun?.key === r.key, true, pinRun(r.key))))
        .when(completedRuns.length > 0 && activeRuns.length > 0, (x) => x.child(chipBtn('dag-toggle-done', `완료 ${completedRuns.length}`, showCompleted, t, (_ev, ncx) => { st.showCompleted = !st.showCompleted; st.lastUserInputAt = Date.now(); ncx.notify(); })))
        .when(showCompleted, (x) => x.children(completedRuns.map((r, idx) => runChip(`dag-done-${idx}`, `${r.name} (${r.counts?.completed || 0}/${r.total})`, curRun?.key === r.key, false, pinRun(r.key)))))
    ))
    .when(!curRun, (e) => e.child(
      v_flex().p(14).gap(6).rounded(10).bg(t.surface).border(1).border_color(t.border)
        .child(div().text_size(11).font_semibold().text_color(t.foreground).child('실행 중인 워크플로 · 스웜이 없습니다.'))
        .child(div().text_size(10).text_color(t.muted).child('/swarm, 서브에이전트, hc 레인, 또는 DAG가 시작되면 캐릭터 2D 파이프라인이 이곳에 실시간 렌더링됩니다.'))
    ))
    .when(Boolean(curRun), (e) => e
      .when(curRun?.status === 'paused' && curRun?.pauseReason === 'awaiting_approval', (x) => withChild(x, renderCanvasApprovalBar({ curRun, insp, t, sem, onOpenCanvas })))
      .child(v_flex().p(9).gap(6).rounded(10).bg(t.surface).border(1).border_color(curRun.status === 'running' ? alpha(sem.done, 0.7) : t.border)
        .child(h_flex().w_full().gap(6).items_center().flex_wrap()
          .child(div().px(6).py(2).rounded(5).bg(alpha(sem.done, 0.16)).border(1).border_color(alpha(sem.done, 0.5)).text_size(9).font_bold().text_color(sem.done).child(kindLabel))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_bold().text_color(t.foreground).child(curRun.name))
          .when(curRun.counts?.failed > 0 && !curRun.syntheticSwarm, (x) => x.child(
            miniBtn('dag-inv-fail', h_flex().gap(3).items_center().child(uiIcon('rotate', 10, t.accent)).child('실패 초기화'), true, t, (_ev, ncx) => { ncx.spawn(async (icx) => { await invalidateDag(insp?.cwd || '', curRun.key, 'failed', insp?.machine || null); probeDags(icx); }); })
          )))
        .child(h_flex().w_full().gap(8).items_center().flex_wrap()
          .child(div().text_size(9.5).font_semibold().text_color(sem.done).child(`${liveCnt} live · ${waitCnt} zzz`))
          .child(div().text_size(9.5).text_color(t.muted).child(`완료 ${curRun.counts?.completed || 0}/${curRun.total}`))
          .child(div().flex_1())
          .child(renderWaffleStrip(curRun, t, sem))))
      .child(v_flex().w_full().min_w(0).rounded(12).bg(t.background).border(1).border_color(alpha(t.border, 0.9)).overflow_hidden()
        .child(h_flex().w_full().px(10).py(5).gap(6).items_center().bg(alpha(t.chrome, 0.85)).border_b(1).border_color(alpha(t.border, 0.7))
          .child(div().text_size(8.5).font_semibold().text_color(sem.done).child('LIVE PIPELINE · L→R FLOW'))
          .child(div().flex_1())
          .child(div().text_size(8.5).text_color(sem.subtleText).child(curRun.updatedAt || `${visibleNodes.length} nodes`)))
        .child(div().relative().w_full().min_w(0)
          .child(div().id(mainPanel ? 'dag-stage-scroll-main' : 'dag-stage-scroll-side').w_full().min_w(0).overflow_x_scroll().pb(pipe.stageW > canvasW ? 12 : 0)
            .child(div().relative().w(stageW).h(pipe.stageH)
              .when(pipe.columns.length === 0, (x) => x.child(div().p(12).text_size(10).text_color(sem.subtleText).child('필터와 일치하는 노드가 없습니다.')))
              .children(pipe.columns.filter((c) => c.isSwarmCluster).map((c) =>
                div().absolute().left(c.x - 12).top(c.y - 24).w(c.w + 24).h(c.h + 36).rounded(14)
                  .bg(alpha(sem.done, 0.04)).border(1).border_color(alpha(sem.done, 0.4))
              ))
              .children(pipe.columns.map((c) =>
                div().absolute().left(c.x).top(12).w(c.w).text_center().text_size(8.5).font_bold()
                  .text_color(c.isSwarmCluster ? sem.done : t.dim).child(c.label)
              ))
              .when(pipe.edges.length > 0, (x) => withChild(x, renderPipelineEdgesLayer(pipe.edges, stageW, pipe.stageH, sem)))
              .children(pipe.columns.flatMap((c) => c.nodes.map((n) => renderObsidianNodeCard(n, {
                curRun, insp, selected: n.id === selectedId, t, sem,
                onSelect: (_ev, ncx) => { st.selectedNode = `${curRun.key}:${n.id}`; st.selectedRun = curRun.key; st.follow = false; st.lastUserInputAt = Date.now(); ncx.notify(); },
              }))))
            ))
          .when(pipe.stageW > canvasW, (x) => x.child(div().absolute().left(0).right(0).bottom(0).h(10).child(Scrollbar.horizontal(mainPanel ? 'dag-stage-scroll-main' : 'dag-stage-scroll-side').mode('always'))))))
      .when(Boolean(selectedNode), (x) => withChild(x, renderSelectedNodeDetails(view, selectedNode, { curRun, insp, t, sem, onOpenWorker }))));
};
