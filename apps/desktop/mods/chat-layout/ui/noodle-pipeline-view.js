import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { setShared } from 'herdr';
import { SIDEBAR_PANEL_KEY } from '../lib/channels.js';
import { alpha, fmtElapsedSec, middleEllipsis, semanticTokens } from '../lib/format.js';
import { ensureNoodlePipelineLoaded, projectNoodleOrders } from '../lib/noodle-pipeline.js';
import { badge, miniBtn, quoteToChat, reloadBtn, uiIcon } from './primitives.js';

const SOURCE_LABELS = { noodle: 'NOODLE', factory: 'FACTORY', swarm: 'SWARM', dag: 'DAG', ulw: 'ULW' };
const STATUS_LABELS = { completed: 'DONE', active: 'ACTIVE', merging: 'MERGING', failed: 'FAILED', pending: 'PENDING' };

const stageTone = (st, t, sem) =>
  st === 'completed' ? sem.done
    : (st === 'active' ? t.accent
      : (st === 'merging' ? sem.working
        : (st === 'failed' ? sem.blocked : alpha(t.muted, 0.55))));

const stageIcon = (st) =>
  st === 'completed' ? 'circle-check'
    : (st === 'active' ? 'circle-half'
      : (st === 'merging' ? 'git-branch'
        : (st === 'failed' ? 'alert' : 'circle')));

const connColor = (prevSt, curSt, t, sem) =>
  prevSt === 'completed' ? alpha(sem.done, 0.7)
    : ((curSt === 'active' || curSt === 'merging') ? alpha(t.accent, 0.65)
      : (curSt === 'failed' ? alpha(sem.blocked, 0.6) : alpha(t.border, 0.95)));

const matchQ = (fields, q) => !q || fields.filter(Boolean).join(' ').toLowerCase().includes(q);
const fmtTs = (ts) => { const s = String(ts || ''); return s.length >= 16 && s.includes('T') ? s.slice(11, 16) : s.slice(0, 8); };

const renderStageRail = (order, oIdx, { insp, t, sem, onOpenWorker }) => {
  const shown = order.stages.slice(0, 6);
  const overflow = Math.max(0, order.stages.length - shown.length);
  return v_flex().w_full().min_w(0).gap(3)
    .child(h_flex().w_full().min_w(0).items_start()
      .children(shown.map((s, si) => {
        const tone = stageTone(s.status, t, sem);
        const active = s.status === 'active' || s.status === 'merging';
        const isPending = s.status === 'pending';
        const prev = si > 0 ? shown[si - 1] : null;
        const next = si < shown.length - 1 ? shown[si + 1] : null;
        const sub = [s.role || s.model, s.elapsedSec != null ? fmtElapsedSec(s.elapsedSec) : ''].filter(Boolean).join(' · ');
        const tip = [s.name, STATUS_LABELS[s.status] || s.status, s.role, s.model, s.asks].filter(Boolean).join(' · ');
        const dotEl = div().size(active ? 12 : 10).rounded(99).flex_shrink(0)
          .bg(isPending ? t.background : tone)
          .border(active ? 2 : 1)
          .border_color(active ? alpha(tone, 0.45) : tone);
        return v_flex().id(`nd-st-${oIdx}-${si}`).tooltip(tip).flex_1().min_w(0).px(2).py(2).gap(3)
          .rounded(5).items_center().cursor_pointer().hover((st) => st.bg(alpha(t.hover, 0.7)))
          .on_click((_ev, ncx) => {
            if (s.sessionAddr && onOpenWorker) {
              onOpenWorker({ name: s.name, conversationId: s.sessionAddr, address: s.sessionAddr, role: s.role, model: s.model }, ncx);
              return;
            }
            const cmd = order.sourceKind === 'factory'
              ? `Factory 워크플로 ${order.title} (${s.name}) 단계 실행해줘`
              : `[${SOURCE_LABELS[order.sourceKind] || 'PIPELINE'} ${order.id} / ${s.name}] ${s.asks || s.role || s.status} 상태 확인해줘`;
            quoteToChat(insp, cmd);
            ncx.notify();
          })
          .child(h_flex().w_full().min_w(0).h(14).items_center()
            .child(div().flex_1().h(prev ? 1 : 0).bg(prev ? connColor(prev.status, s.status, t, sem) : alpha(t.border, 0)))
            .child(dotEl)
            .child(div().flex_1().h(next ? 1 : 0).bg(next ? connColor(s.status, next.status, t, sem) : alpha(t.border, 0))))
          .child(div().w_full().min_w(0).truncate().text_center().text_size(9).font_semibold()
            .text_color(s.status === 'failed' ? sem.blocked : (active ? t.foreground : (isPending ? sem.subtleText : t.muted)))
            .child(middleEllipsis(s.name, 12)))
          .when(Boolean(sub), (el) => el.child(div().w_full().min_w(0).truncate().text_center().text_size(8).text_color(sem.subtleText).child(sub)))
          .when(Boolean(s.asks), (el) => el.child(div().px(3).rounded(3).bg(alpha(sem.working, 0.14)).text_size(7.5).font_semibold().text_color(sem.working).child('ASK')));
      })))
    .when(overflow > 0, (el) => el.child(div().text_size(8.5).text_color(sem.subtleText).child(`+${overflow} stages`)));
};

const renderOrderCard = (order, idx, { insp, t, sem, wfByKey, onOpenWorker, onJumpGraph }) => {
  const tone = stageTone(order.status, t, sem);
  const active = order.status === 'active' || order.status === 'merging';
  const wfRun = wfByKey.get(order.id) || null;
  const branchText = [order.branch, order.worktree && order.worktree !== order.branch ? order.worktree : ''].filter(Boolean).join(' · ');
  const doneCnt = order.stages.filter((s) => s.status === 'completed').length;
  return v_flex().id(`nd-ord-${idx}`).w_full().min_w(0).p(8).gap(6).rounded(8).bg(t.surface)
    .border(1).border_color(active ? alpha(t.accent, 0.7) : (order.status === 'failed' ? alpha(sem.blocked, 0.75) : t.border))
    .child(h_flex().w_full().min_w(0).gap(5).items_center().flex_wrap()
      .child(badge(SOURCE_LABELS[order.sourceKind] || 'PIPE', t, active || order.sourceKind === 'noodle'))
      .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.foreground).child(order.title))
      .when(order.stages.length > 0, (el) => el.child(div().text_size(9).text_color(sem.subtleText).child(`${doneCnt}/${order.stages.length}`)))
      .child(h_flex().px(5).py(1).gap(3).items_center().rounded(4).bg(alpha(tone, 0.14))
        .child(uiIcon(stageIcon(order.status), 9, tone))
        .child(div().text_size(8.5).font_semibold().text_color(tone).child(STATUS_LABELS[order.status] || 'PENDING')))
      .when(Boolean(wfRun && onJumpGraph), (el) => el.child(
        miniBtn(`nd-wf-g-${idx}`, h_flex().gap(2).items_center().child(uiIcon('rows-2', 9, t.accent)).child('그래프'), true, t, (_e, ncx) => onJumpGraph(wfRun, ncx))
      )))
    .when(Boolean(branchText), (el) => el.child(
      h_flex().gap(4).items_center().px(5).py(2).rounded(4).bg(alpha(t.raised, 0.85))
        .child(uiIcon('git-branch', 9.5, sem.info))
        .child(div().flex_1().min_w(0).truncate().text_size(9).text_color(t.muted).child(branchText))
    ))
    .when(Boolean(order.rationale), (el) => el.child(div().w_full().min_w(0).truncate().text_size(9.5).text_color(t.muted).child(order.rationale)))
    .when(order.stages.length > 0, (el) => el.child(renderStageRail(order, idx, { insp, t, sem, onOpenWorker })));
};

const renderReviewRow = (rev, idx, { insp, t, sem, onOpenWorker }) => {
  const isErr = rev.status === 'failed' || rev.status === 'prunable';
  const tone = isErr ? sem.blocked : (rev.status === 'locked' || rev.status === 'paused' ? sem.working : sem.info);
  return h_flex().id(`nd-rev-${idx}`).w_full().min_w(0).px(8).py(6).gap(6).items_center()
    .rounded(6).bg(t.surface).border(1).border_color(isErr ? alpha(sem.blocked, 0.55) : t.border)
    .child(uiIcon(isErr ? 'alert' : (rev.branch ? 'git-branch' : 'shield'), 11, tone))
    .child(v_flex().flex_1().min_w(0).gap(1)
      .child(h_flex().gap(4).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(10).font_semibold().text_color(t.foreground).child(rev.title))
        .child(badge(String(rev.status || 'pending').toUpperCase(), t, isErr)))
      .when(Boolean(rev.branch || rev.summary), (el) => el.child(
        div().w_full().min_w(0).truncate().text_size(9).text_color(t.muted).child([rev.branch, rev.summary].filter(Boolean).join(' · '))
      )))
    .when(Boolean(rev.address), (el) => el.child(
      miniBtn(`nd-rev-s-${idx}`, '세션', true, t, (_e, ncx) => {
        if (onOpenWorker) onOpenWorker({ name: rev.title, conversationId: rev.address, address: rev.address }, ncx);
        else { quoteToChat(insp, `[REVIEW ${rev.title}] ${rev.summary || rev.address}`); ncx.notify(); }
      })
    ))
    .when(!rev.address, (el) => el.child(
      miniBtn(`nd-rev-g-${idx}`, 'Git', false, t, (_e, ncx) => { setShared(SIDEBAR_PANEL_KEY, 'git'); ncx.notify(); })
    ));
};

const renderEventRow = (ev, idx, { t, sem }) =>
  h_flex().id(`nd-ev-${idx}`).w_full().min_w(0).px(7).py(4).gap(5).items_center()
    .rounded(5).bg(alpha(t.surface, 0.75)).border(1).border_color(alpha(t.border, 0.65))
    .when(Boolean(ev.ts), (el) => el.child(div().flex_shrink(0).text_size(8.5).text_color(sem.subtleText).child(fmtTs(ev.ts))))
    .child(badge(ev.actor || 'event', t, ev.kind === 'board'))
    .child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(t.muted).child(ev.text || ev.kind));

export const renderNoodlePipelineView = ({ view, insp, t, query = '', dagRuns = [], cx = null, onOpenWorker = null, onJumpGraph = null }) => {
  if (cx) ensureNoodlePipelineLoaded(view, insp, cx, false);
  const sem = semanticTokens(t);
  const st = view?.noodleState || { loading: false, data: null, error: null };
  const model = projectNoodleOrders(st.data, {
    dagRuns,
    swarm: insp?.swarm || null,
    gitWorktrees: view?.gitState?.data?.worktrees || [],
    ulwGoals: insp?.goals || insp?.goal || null,
  });
  const q = String(query || '').trim().toLowerCase();
  const orders = model.orders.filter((o) => matchQ([o.id, o.title, o.sourceKind, o.branch, o.rationale, ...o.stages.map((s) => `${s.name} ${s.role} ${s.asks}`)], q));
  const reviews = model.reviews.filter((r) => matchQ([r.title, r.branch, r.status, r.summary], q));
  const events = model.events.filter((ev) => matchQ([ev.actor, ev.kind, ev.text], q));
  const wfByKey = new Map(model.workflowRuns.map((w) => [w.key, w]));
  const activeOrders = model.orders.filter((o) => o.status === 'active' || o.status === 'merging').length;
  const topRun = model.topologyRun || model.workflowRuns[0] || null;
  const jumpGraph = (_e, ncx) => {
    if (onJumpGraph && topRun) { onJumpGraph(topRun, ncx); return; }
    setShared(SIDEBAR_PANEL_KEY, 'dag');
    ncx.notify();
  };

  return v_flex().w_full().min_w(0).gap(8)
    .child(h_flex().w_full().min_w(0).px(8).py(6).gap(5).items_center().flex_wrap()
      .rounded(8).bg(t.surface).border(1).border_color(activeOrders > 0 ? alpha(t.accent, 0.55) : t.border)
      .child(uiIcon('rows-2', 11, t.accent))
      .child(div().text_size(10).font_semibold().text_color(t.foreground).child(`활성 ${activeOrders}`))
      .child(div().text_size(9.5).text_color(sem.subtleText).child('·'))
      .child(div().text_size(10).text_color(reviews.length > 0 ? sem.working : t.muted).child(`리뷰 ${reviews.length}`))
      .child(div().text_size(9.5).text_color(sem.subtleText).child('·'))
      .child(div().text_size(10).text_color(t.muted).child(`워크플로 ${model.workflowRuns.length}`))
      .when(model.source !== 'empty', (el) => el.child(badge(model.source.toUpperCase(), t, false)))
      .child(div().flex_1())
      .when(Boolean(topRun), (el) => el.child(
        miniBtn('nd-jump-topo', h_flex().gap(3).items_center().child(uiIcon('sparkles', 9.5, t.accent)).child('토폴로지 그래프'), true, t, jumpGraph)
      ))
      .child(reloadBtn('nd-reload-btn', st.loading, t, (_e, ncx) => ensureNoodlePipelineLoaded(view, insp, ncx, true))))
    .when(Boolean(st.error), (el) => el.child(
      div().px(8).py(5).rounded(6).bg(alpha(sem.blocked, 0.12)).border(1).border_color(alpha(sem.blocked, 0.4))
        .text_size(9.5).text_color(sem.blocked).child(String(st.error))
    ))
    .when(!model.present, (el) => el.child(
      v_flex().p(12).gap(6).rounded(8).bg(t.surface).border(1).border_color(t.border)
        .child(div().text_size(11).font_semibold().text_color(t.foreground).child('연결된 파이프라인이 없습니다.'))
        .child(div().text_size(10).text_color(t.muted).child('.noodle/ orders · factory/workflows/*.md · 활성 /swarm 또는 agy-omo dag 실행이 이곳에 자동으로 통합됩니다.'))
        .child(h_flex().pt(2).child(miniBtn('nd-empty-quote', h_flex().gap(4).items_center()
          .child(uiIcon('corner-up-right', 10, t.accent)).child('워크플로 실행 인용'), true, t, (_e, ncx) => {
          quoteToChat(insp, '/swarm 또는 factory/workflows 파이프라인으로 병렬 실행해줘: ');
          ncx.notify();
        })))
    ))
    .when(model.present && orders.length === 0 && reviews.length === 0 && events.length === 0, (el) => el.child(
      div().p(10).rounded(7).bg(t.surface).border(1).border_color(t.border).text_size(10).text_color(sem.subtleText).child('검색 결과가 없습니다.')
    ))
    .when(orders.length > 0, (el) => el.child(
      v_flex().w_full().min_w(0).gap(6)
        .child(div().text_size(9.5).font_semibold().text_color(sem.subtleText).child(`ORDER QUEUE · ${orders.length}`))
        .children(orders.map((o, i) => renderOrderCard(o, i, { insp, t, sem, wfByKey, onOpenWorker, onJumpGraph })))
    ))
    .when(reviews.length > 0, (el) => el.child(
      v_flex().w_full().min_w(0).gap(5)
        .child(div().text_size(9.5).font_semibold().text_color(sem.subtleText).child(`REVIEW & WORKTREE QUEUE · ${reviews.length}`))
        .children(reviews.map((r, i) => renderReviewRow(r, i, { insp, t, sem, onOpenWorker })))
    ))
    .when(events.length > 0, (el) => el.child(
      v_flex().w_full().min_w(0).gap(4)
        .child(h_flex().gap(4).items_center().child(uiIcon('clock', 10, sem.subtleText))
          .child(div().text_size(9.5).font_semibold().text_color(sem.subtleText).child(`LIVE EVENT FEED · ${events.length}`)))
        .children(events.slice(0, 12).map((ev, i) => renderEventRow(ev, i, { t, sem })))
    ));
};
