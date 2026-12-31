import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { hc, notify, run, setShared, shared } from 'herdr';
import { submitArtifactReviewBatch } from '../lib/answer-dispatch.js';
import { getReviewComments, removeReviewCommentsByIds } from '../lib/artifact-review.js';
import {
  artReviewKey, clearStagedReviews, getStagedReviewMap, summarizeReviewQueue, toggleStagedDecision,
} from '../lib/artifact-review-queue.js';
import { ARTIFACT_KEY, FEED_ARTIFACT_KEY } from '../lib/channels.js';
import { alpha, baseName, semanticTokens } from '../lib/format.js';
import { badge, uiIcon } from './primitives.js';

export const resolvePendingReviewArtifacts = (art, pendingPrompt, listItems = []) => {
  const raw = (pendingPrompt?.kind === 'artifact-approval' && Array.isArray(pendingPrompt.artifacts) && pendingPrompt.artifacts.length)
    ? pendingPrompt.artifacts
    : (Array.isArray(art?.reviewQueue) && art.reviewQueue.length ? art.reviewQueue : []);
  if (!raw.length) return [];
  const mtByPath = new Map((Array.isArray(listItems) ? listItems : []).map((it) => [it.path, it.mtime || 0]));
  return raw.map((it) => ({
    path: String(it.path || '').trim(),
    name: String(it.name || baseName(it.path || '') || 'artifact'),
    summary: String(it.summary || ''),
    mtime: Number(it.mtime || mtByPath.get(it.path) || 0),
  })).filter((it) => it.path || it.name);
};

export const openReviewArtifactInDepth = ({ view, item, reviewQueue, session, machine = null, ownerAddr = '', cx, openReview = false }) => {
  if (!item?.path) return false;
  const ref = {
    path: item.path,
    name: item.name || baseName(item.path),
    kind: item.kind || '',
    session: session || item.session || '',
    machine: item.machine ?? machine ?? null,
    ownerAddr: ownerAddr || session || '',
    mtime: Number(item.mtime) || 0,
    reviewQueue: Array.isArray(reviewQueue) && reviewQueue.length ? reviewQueue : undefined,
    openReview: Boolean(openReview),
    seq: Date.now(),
    pinned: true,
  };
  view.artReviewOpen = Boolean(openReview);
  setShared(ARTIFACT_KEY, ref);
  setShared(FEED_ARTIFACT_KEY, ref);
  view.loadArtifact?.(cx, ref, false);
  if (!openReview) view.depthFocus?.focus?.();
  cx?.notify?.();
  return true;
};

export const stageAndAdvanceReview = ({ view, session, item, decision, reviewQueue, machine = null, ownerAddr = '', cx }) => {
  if (!session || !item) return null;
  const nextDecision = toggleStagedDecision(session, item, decision, { shared, setShared });
  if (nextDecision && Array.isArray(reviewQueue) && reviewQueue.length > 1) {
    const summary = summarizeReviewQueue(reviewQueue, getStagedReviewMap(session, shared));
    const nextArt = summary.nextUndecided(item);
    if (nextArt?.path) {
      openReviewArtifactInDepth({ view, item: nextArt, reviewQueue, session, machine, ownerAddr, cx, openReview: false });
      return { decision: nextDecision, advancedTo: nextArt, summary };
    }
    cx?.notify?.();
    return { decision: nextDecision, advancedTo: null, summary };
  }
  cx?.notify?.();
  return { decision: nextDecision, advancedTo: null, summary: summarizeReviewQueue(reviewQueue, getStagedReviewMap(session, shared)) };
};

export const submitStagedReviewQueue = ({ view, session, decisions, totalPending = 0, target = null, draft = null, cx, onAfterSuccess = null }) => {
  const list = (Array.isArray(decisions) ? decisions : []).filter((d) => d && (d.decision === 'approved' || d.decision === 'rejected'));
  if (!session || !list.length) return false;
  const comments = getReviewComments(session, shared);
  const sentIds = comments.map((c) => c.id);
  const submittedSig = draft?.sig ?? null;
  const started = submitArtifactReviewBatch(session, list, view, cx, {
    hc, run, notify, setShared, shared, comments, checkScreenMenu: true, target, totalPending, expectedDraftSig: submittedSig,
    onDone: (ok) => {
      if (!ok) return;
      removeReviewCommentsByIds(session, sentIds, { shared, setShared });
      if (draft && draft.sig === submittedSig && list.length >= (totalPending || list.length)) {
        draft.locked = false;
        draft.dismissedSig = submittedSig;
      }
    },
  });
  if (started) onAfterSuccess?.(cx);
  return started;
};

export const handleReviewQueueDepthKey = ({ ch, k, view, session, currentItem, reviewQueue, target, targetMachine, ownerAddr, onCloseDepth, cx }) => {
  if (!session || !Array.isArray(reviewQueue) || reviewQueue.length < 2) return false;
  const summary = summarizeReviewQueue(reviewQueue, getStagedReviewMap(session, shared));
  if (ch === 'y') {
    stageAndAdvanceReview({ view, session, item: currentItem, decision: 'approved', reviewQueue, machine: targetMachine, ownerAddr, cx });
    return true;
  }
  if (ch === 'n') {
    stageAndAdvanceReview({ view, session, item: currentItem, decision: 'rejected', reviewQueue, machine: targetMachine, ownerAddr, cx });
    return true;
  }
  if (ch === 'c') {
    view.artReviewOpen = !view.artReviewOpen;
    if (view.artReviewOpen) view.artifactReviewInput?.focus?.();
    cx?.notify?.();
    return true;
  }
  if ((k === 'enter' || k === 'return') && summary.allDecided) {
    const draft = view.answerDrafts?.get?.(session) || null;
    submitStagedReviewQueue({
      view, session,
      decisions: summary.items.filter((it) => it.staged).map((it) => ({ ...it, decision: it.staged })),
      totalPending: summary.total, target, draft, cx, onAfterSuccess: onCloseDepth,
    });
    return true;
  }
  return false;
};

const flowBtn = (id, label, iconName, t, style, onClick) => {
  const sem = semanticTokens(t);
  const bg = style === 'primary' ? t.foreground
    : (style === 'approved' ? alpha(sem.done, 0.18)
      : (style === 'rejected' ? alpha(sem.blocked, 0.18)
        : (style === 'ghost' ? '#00000000' : t.raised)));
  const fg = style === 'primary' ? t.background
    : (style === 'approved' ? sem.done
      : (style === 'rejected' ? sem.blocked
        : (style === 'ghost' ? t.muted : t.foreground)));
  const bd = style === 'approved' ? sem.done : (style === 'rejected' ? sem.blocked : t.border);
  return h_flex().id(id).h(25).px(style === 'primary' ? 10 : 8).gap(4).rounded(6).flex_shrink(0).items_center().justify_center().cursor_pointer()
    .bg(bg).when(style !== 'primary' && style !== 'ghost', (e) => e.border(1).border_color(bd))
    .text_size(10).font_semibold().text_color(fg)
    .hover((st) => (style === 'primary' ? st.opacity(0.88) : st.bg(t.hover).border_color(t.accent)))
    .on_mouse_down('left', (_ev, cx) => cx.stop_propagation())
    .on_click(onClick)
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 10.5, fg)))
    .child(label);
};

export const renderReviewQueueBar = ({ view, t, session, currentArt, reviewQueue, target, targetMachine, ownerAddr, compact, onCloseDepth }) => {
  if (!session || !Array.isArray(reviewQueue) || reviewQueue.length < 2) return null;
  const sem = semanticTokens(t);
  const summary = summarizeReviewQueue(reviewQueue, getStagedReviewMap(session, shared));
  const curKey = artReviewKey(currentArt);
  const curItem = summary.items.find((it) => it.key === curKey || it.path === currentArt?.path) || null;
  const curStaged = curItem?.staged || null;
  const hasMoreUndecided = curItem && !curStaged && summary.undecided > 1;
  const draft = view.answerDrafts?.get?.(session) || null;
  const submitLabel = [summary.approved ? `${summary.approved} 승인` : '', summary.rejected ? `${summary.rejected} 거절` : ''].filter(Boolean).join(' · ');

  return v_flex().id('review-queue-bar').w_full().min_w(0).flex_shrink(0).px(12).py(7).gap(6)
    .bg(alpha(t.surface, 0.94)).border_b(1).border_color(alpha(t.border, 0.85))
    .child(h_flex().w_full().min_w(0).gap(5).items_center().flex_wrap()
      .child(badge(summary.allDecided ? `검토 완료 ${summary.decided}/${summary.total}` : `리뷰 진행 ${summary.decided}/${summary.total}`, t, summary.allDecided))
      .children(summary.items.slice(0, 8).map((it, idx) => {
        const active = it.key === curKey || it.path === currentArt?.path;
        const ic = it.staged === 'approved' ? 'check' : (it.staged === 'rejected' ? 'x' : 'circle');
        const icCol = it.staged === 'approved' ? sem.done : (it.staged === 'rejected' ? sem.blocked : (active ? t.accent : t.dim));
        const fileComments = getReviewComments(session, shared, it.path).length;
        return h_flex().id(`rq-pill-${idx}`).h(23).px(7).gap(4).rounded(6).cursor_pointer().items_center().max_w(190)
          .bg(active ? t.selected : (it.staged === 'approved' ? alpha(sem.done, 0.1) : (it.staged === 'rejected' ? alpha(sem.blocked, 0.1) : t.raised)))
          .border(1).border_color(active ? t.accent : (it.staged === 'approved' ? alpha(sem.done, 0.55) : (it.staged === 'rejected' ? alpha(sem.blocked, 0.55) : alpha(t.border, 0.7))))
          .hover((st) => st.bg(active ? t.selected : t.hover).border_color(t.accent))
          .on_click((_e, cx) => { cx.stop_propagation(); openReviewArtifactInDepth({ view, item: it, reviewQueue, session, machine: targetMachine, ownerAddr, cx }); })
          .child(uiIcon(ic, 10, icCol))
          .child(div().min_w(0).truncate().text_size(10).font_medium().text_color(active ? t.foreground : t.muted).child(`${idx + 1}. ${it.name}`))
          .when(fileComments > 0, (e) => e.child(div().text_size(9).font_semibold().text_color(t.accent).child(`·${fileComments}`)));
      })))
    .child(h_flex().w_full().min_w(0).gap(6).items_center().flex_wrap()
      .when(Boolean(curItem), (e) => e
        .child(flowBtn('rq-approve', curStaged === 'approved' ? '승인 선택됨' : (hasMoreUndecided ? '승인 후 다음 →' : '승인'), 'check', t, curStaged === 'approved' ? 'approved' : 'secondary', (_ev, cx) => {
          cx.stop_propagation();
          stageAndAdvanceReview({ view, session, item: curItem, decision: 'approved', reviewQueue, machine: targetMachine, ownerAddr, cx });
        }))
        .child(flowBtn('rq-reject', curStaged === 'rejected' ? '거절 선택됨' : (hasMoreUndecided ? '거절 후 다음 →' : '거절'), 'x', t, curStaged === 'rejected' ? 'rejected' : 'secondary', (_ev, cx) => {
          cx.stop_propagation();
          stageAndAdvanceReview({ view, session, item: curItem, decision: 'rejected', reviewQueue, machine: targetMachine, ownerAddr, cx });
        })))
      .child(div().flex_1().min_w(0).when(!compact, (e) => e.child(
        div().truncate().text_size(9.5).text_color(t.dim)
          .child(summary.allDecided ? '모든 문서 검토 완료 · 리뷰 제출 또는 Enter로 한 번에 전달' : 'y 승인 · n 거절 · c 코멘트 · ←→ 이동 (제출 전까지 에이전트에 전송되지 않음)')
      )))
      .when(summary.decided > 0, (e) => e
        .child(flowBtn('rq-clear', '초기화', null, t, 'ghost', (_ev, cx) => { cx.stop_propagation(); clearStagedReviews(session, { shared, setShared }); cx.notify(); }))
        .child(flowBtn('rq-submit', summary.allDecided ? `리뷰 제출 (${submitLabel})` : `선택 제출 (${summary.decided}/${summary.total})`, 'arrow-up', t, summary.allDecided ? 'primary' : 'secondary', (_ev, cx) => {
          cx.stop_propagation();
          submitStagedReviewQueue({
            view, session,
            decisions: summary.items.filter((it) => it.staged).map((it) => ({ ...it, decision: it.staged })),
            totalPending: summary.total, target, draft, cx, onAfterSuccess: onCloseDepth,
          });
        })))
      .when(summary.decided === 0, (e) => e
        .child(flowBtn('rq-approve-all', `모두 승인 (${summary.total})`, 'check', t, 'secondary', (_ev, cx) => {
          cx.stop_propagation();
          submitStagedReviewQueue({
            view, session,
            decisions: summary.items.map((it) => ({ ...it, decision: 'approved' })),
            totalPending: summary.total, target, draft, cx, onAfterSuccess: onCloseDepth,
          });
        }))));
};
