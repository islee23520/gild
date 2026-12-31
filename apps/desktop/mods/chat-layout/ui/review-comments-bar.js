import { div } from 'gpui-kit';
import { Input, h_flex, v_flex } from 'gpui-base';
import { hc, notify, run, setShared, shared } from 'herdr';
import { submitArtifactReview } from '../lib/answer-dispatch.js';
import {
  addReviewComment, clearReviewComments, getReviewComments, removeReviewComment, removeReviewCommentsByIds, setArtifactReviewStatus,
} from '../lib/artifact-review.js';
import { clearStagedReviews, getStagedReviewMap, summarizeReviewQueue, toggleStagedDecision } from '../lib/artifact-review-queue.js';
import { COMPOSER_INSERT_KEY } from '../lib/channels.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { badge, uiIcon } from './primitives.js';
import { submitStagedReviewQueue } from './review-queue-bar.js';

const miniBtn = (id, label, iconName, t, tone, disabled, onClick) => {
  const sem = semanticTokens(t);
  const isPrimary = tone === 'primary', isGhost = tone === 'ghost', isApp = tone === 'approved', isRej = tone === 'rejected';
  const fg = isPrimary ? t.background : (isApp ? sem.done : (isRej ? sem.blocked : (isGhost ? t.muted : t.foreground)));
  const bg = isPrimary ? t.foreground : (isApp ? alpha(sem.done, 0.16) : (isRej ? alpha(sem.blocked, 0.16) : (isGhost ? '#00000000' : t.raised)));
  const bd = isApp ? sem.done : (isRej ? sem.blocked : t.border);
  return h_flex().id(id).h(24).px(isPrimary ? 9 : 7).gap(4).rounded(6).flex_shrink(0).items_center().justify_center()
    .bg(bg).when(!isPrimary && !isGhost, (e) => e.border(1).border_color(bd))
    .text_size(10).font_semibold().text_color(fg)
    .when(disabled, (e) => e.opacity(0.45))
    .when(!disabled, (e) => e.cursor_pointer()
      .on_mouse_down('left', (_ev, cx) => cx.stop_propagation())
      .hover((st) => (isPrimary ? st.opacity(0.88) : st.bg(t.hover).border_color(t.accent)))
      .on_click(onClick))
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 10.5, fg)))
    .when(Boolean(label), (e) => e.child(label));
};

export const dispatchViewerReview = ({ view, session, name, path, mode, cx, mtime = 0, onAfterClose = null }) => {
  const comment = mode === 'review' ? String(view.artifactReviewInput?.value?.() || '').trim() : '';
  const comments = getReviewComments(session, shared);
  const sentIds = comments.map((c) => c.id);
  const startRev = view._artReviewDraftRev || 0;
  if (mode === 'review' && !comment && !comments.length) { view.artifactReviewInput?.focus?.(); return; }
  submitArtifactReview(session, name, mode, view, cx, {
    hc, run, notify, setShared, insertKey: COMPOSER_INSERT_KEY, comment, comments, artPath: path, checkScreenMenu: true,
    onDone: (ok) => {
      if (!ok) return;
      const st = mode === 'reject' || mode === 'reject-all' ? 'rejected' : (mode === 'approve' || mode === 'approve-all' ? 'approved' : 'reviewed');
      if (path) setArtifactReviewStatus(session, path, st, { shared, setShared, mtime });
      removeReviewCommentsByIds(session, sentIds, { shared, setShared });
      const sameTarget = view._artReviewCtx?.session === session && view._artReviewCtx?.path === path;
      if (sameTarget && (view._artReviewDraftRev || 0) === startRev && String(view.artifactReviewInput?.value?.() || '').trim() === comment) {
        view.artifactReviewInput?.set_value?.('');
        if (!getReviewComments(session, shared, path).length) { view.artReviewOpen = false; onAfterClose?.(); }
      }
    },
  });
};

export const queueCurrentViewerComment = (view, { session, name, path }, cx) => {
  const raw = String(view.artifactReviewInput?.value?.() || '').trim();
  if (!session || !raw) return false;
  const sel = view.activeSel?.text ? String(view.activeSel.text).slice(0, 120) : '';
  const item = addReviewComment(session, { path, name, section: sel, text: raw }, { shared, setShared });
  if (!item) return false;
  view.artifactReviewInput?.set_value?.('');
  view.activeSel = null;
  notify?.({ title: '리뷰 코멘트 추가됨', body: `${name} · 진행 또는 리뷰 전송 시 함께 전달됩니다`, level: 'info' });
  cx?.notify?.();
  return true;
};

export const renderArtifactReviewBar = ({ idPrefix, view, t, session, name, path, reviewInput, onAfterDone = null }) => {
  if (!session) return null;
  const comments = getReviewComments(session, shared, path);
  if (!reviewInput && !comments.length) return null;
  const sem = semanticTokens(t);
  const sendNow = (mode, cx) => {
    const inline = String(reviewInput?.value?.() || '').trim();
    const all = getReviewComments(session, shared);
    const sentIds = all.map((c) => c.id);
    const startRev = view._artReviewDraftRev || 0;
    if (mode === 'review' && !inline && !all.length) { reviewInput?.focus?.(); return; }
    submitArtifactReview(session, name, mode, view, cx, {
      hc, run, notify, setShared, insertKey: COMPOSER_INSERT_KEY, comment: inline, comments: all, artPath: path, checkScreenMenu: true,
      onDone: (ok) => {
        if (!ok) return;
        const st = mode === 'reject' || mode === 'reject-all' ? 'rejected' : (mode === 'approve' || mode === 'approve-all' ? 'approved' : 'reviewed');
        if (path) setArtifactReviewStatus(session, path, st, { shared, setShared });
        removeReviewCommentsByIds(session, sentIds, { shared, setShared });
        const sameTarget = view._artReviewCtx?.session === session && view._artReviewCtx?.path === path;
        if (sameTarget && (view._artReviewDraftRev || 0) === startRev && reviewInput && String(reviewInput.value() || '').trim() === inline) {
          reviewInput.set_value('');
          if (!getReviewComments(session, shared, path).length) view.artReviewOpen = false;
        }
        onAfterDone?.();
      },
    });
  };
  return v_flex().w_full().min_w(0).px(10).py(6).gap(5).bg(alpha(t.accent, 0.08)).border_b(1).border_color(alpha(t.accent, 0.35))
    .when(Boolean(reviewInput), (e) => e.child(
      h_flex().w_full().min_w(0).gap(5).items_center()
        .when(Boolean(view.activeSel?.text), (s) => s.child(badge('선택 구간 인용', t, true)))
        .child(h_flex().flex_1().min_w(0).h(28).px(8).items_center().rounded(6).bg(t.background).border(1).border_color(t.accent)
          .child(Input.new(reviewInput).w_full().min_w(0).text_size(11).text_color(t.foreground).bg('#00000000')))
        .child(miniBtn(`${idPrefix}-c-add`, '+ 코멘트', 'plus', t, 'secondary', false, (_ev, cx) => { cx.stop_propagation(); queueCurrentViewerComment(view, { session, name, path }, cx); }))
        .child(miniBtn(`${idPrefix}-c-send`, comments.length ? `리뷰 전송 (${comments.length})` : '리뷰 전송', 'arrow-up', t, 'primary', false, (_ev, cx) => { cx.stop_propagation(); sendNow('review', cx); }))
    ))
    .when(comments.length > 0, (e) => e.child(
      h_flex().w_full().min_w(0).gap(5).items_center().flex_wrap()
        .child(badge(`${comments.length} Comments`, t, true))
        .children(comments.slice(-5).map((c, idx) =>
          h_flex().id(`${idPrefix}-qc-${idx}`).max_w(220).h(22).px(6).gap(4).items_center().rounded(5).bg(t.surface).border(1).border_color(t.border)
            .child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(t.foreground).child(c.section ? `"${c.section.slice(0, 18)}…" ${c.text}` : c.text))
            .child(h_flex().id(`${idPrefix}-qc-rm-${idx}`).size(15).rounded(3).cursor_pointer().items_center().justify_center()
              .hover((st) => st.bg(alpha(sem.blocked, 0.2)))
              .on_click((_ev, cx) => { cx.stop_propagation(); removeReviewComment(session, c.id, { shared, setShared }); cx.notify(); })
              .child(uiIcon('x', 9, t.muted)))
        ))
        .child(miniBtn(`${idPrefix}-c-proceed`, `코멘트 포함 승인`, 'check', t, 'secondary', false, (_ev, cx) => { cx.stop_propagation(); sendNow('approve', cx); }))
    ));
};

export const renderComposerReviewChips = ({ view, target, t }) => {
  const addr = target?.address || '';
  if (!addr || target?.isDori || target?.isRoom) return null;
  const comments = getReviewComments(addr, shared);
  if (!comments.length) return null;
  const sem = semanticTokens(t);
  const expanded = Boolean(view.reviewChipsExpanded);
  const first = comments[0];
  const runBatch = (mode, cx) => {
    const sentIds = comments.map((c) => c.id);
    submitArtifactReview(addr, first.name || 'artifact', mode, view, cx, {
      hc, run, notify, setShared, insertKey: COMPOSER_INSERT_KEY, comments, artPath: first.path || '', checkScreenMenu: true,
      onDone: (ok) => {
        if (ok) {
          const st = mode === 'reject' || mode === 'reject-all' ? 'rejected' : (mode === 'approve' || mode === 'approve-all' ? 'approved' : 'reviewed');
          if (first.path) setArtifactReviewStatus(addr, first.path, st, { shared, setShared });
          removeReviewCommentsByIds(addr, sentIds, { shared, setShared });
          if (!getReviewComments(addr, shared).length) view.reviewChipsExpanded = false;
        }
      },
    });
  };
  return v_flex().id('composer-review-chips').w_full().min_w(0).px(12).py(6).gap(5).bg(alpha(t.accent, 0.09)).border_b(1).border_color(alpha(t.border, 0.6))
    .child(h_flex().w_full().min_w(0).gap(6).items_center()
      .child(h_flex().id('crc-toggle').gap(4).items_center().cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); view.reviewChipsExpanded = !expanded; cx.notify(); })
        .child(uiIcon('message', 11, t.accent))
        .child(div().text_size(10.5).font_semibold().text_color(t.accent).child(`${comments.length} Comments`))
        .child(uiIcon(expanded ? 'chevron-down' : 'chevron-right', 10, t.accent)))
      .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.muted).child('다음 메시지 또는 Proceed 승인 시 자동 첨부'))
      .child(miniBtn('crc-proceed', '코멘트 포함 승인', 'check', t, 'secondary', false, (_e, cx) => { cx.stop_propagation(); runBatch('approve', cx); }))
      .child(miniBtn('crc-send', '피드백 전송', 'arrow-up', t, 'secondary', false, (_e, cx) => { cx.stop_propagation(); runBatch('review', cx); }))
      .child(h_flex().id('crc-clear').tooltip('코멘트 모두 비우기').size(20).rounded(5).cursor_pointer().items_center().justify_center()
        .hover((st) => st.bg(alpha(sem.blocked, 0.16)))
        .on_click((_e, cx) => { cx.stop_propagation(); clearReviewComments(addr, { shared, setShared }); view.reviewChipsExpanded = false; cx.notify(); })
        .child(uiIcon('x', 10.5, t.muted))))
    .when(expanded, (e) => e.child(
      v_flex().w_full().min_w(0).gap(3).children(comments.map((c, idx) =>
        h_flex().id(`crc-row-${idx}`).w_full().min_w(0).px(8).py(4).gap(6).items_center().rounded(5).bg(t.surface).border(1).border_color(t.border)
          .child(badge(c.name, t, false))
          .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.foreground).child(c.section ? `"${c.section}" · ${c.text}` : c.text))
          .child(h_flex().id(`crc-row-rm-${idx}`).size(18).rounded(4).cursor_pointer().items_center().justify_center()
            .hover((st) => st.bg(alpha(sem.blocked, 0.18)))
            .on_click((_e, cx) => { cx.stop_propagation(); removeReviewComment(addr, c.id, { shared, setShared }); cx.notify(); })
            .child(uiIcon('x', 9.5, t.muted)))
      ))
    ));
};

export const renderArtifactApprovalCard = ({ root, view, t, target, pendingPrompt, draft, submitting, cardBtn, ctx, artListMaxH = 150 }) => {
  const sem = semanticTokens(t);
  const art = pendingPrompt.artifact || {};
  const list = Array.isArray(pendingPrompt.artifacts) && pendingPrompt.artifacts.length ? pendingPrompt.artifacts : (art.name || art.path ? [art] : []);
  const multi = list.length > 1;
  const comments = getReviewComments(target.address, shared);
  const summary = multi ? summarizeReviewQueue(list, getStagedReviewMap(target.address, shared)) : null;
  const submitLabel = summary ? [summary.approved ? `${summary.approved} 승인` : '', summary.rejected ? `${summary.rejected} 거절` : ''].filter(Boolean).join(' · ') : '';
  const runSingle = (decision, item, cx) => {
    const targetArt = item || art, sentIds = comments.map((c) => c.id), submittedSig = draft?.sig ?? null;
    submitArtifactReview(target.address, targetArt.name || '', decision, view, cx, {
      hc, run, notify, setShared, insertKey: COMPOSER_INSERT_KEY, artPath: targetArt.path || '',
      comments, checkScreenMenu: true, expectedDraftSig: submittedSig, target,
      onDone: (ok) => {
        if (!ok) return;
        const st = decision === 'reject' ? 'rejected' : 'approved';
        if (targetArt.path) setArtifactReviewStatus(target.address, targetArt.path, st, { shared, setShared });
        removeReviewCommentsByIds(target.address, sentIds, { shared, setShared });
        if (draft && draft.sig === submittedSig) { draft.locked = false; draft.dismissedSig = submittedSig; }
      },
    });
  };
  const openArt = (item, openReview, cx) => {
    if (draft) draft.locked = true;
    const targetArt = item || (summary?.nextUndecided?.() || list[0] || art);
    if (targetArt?.path) {
      view.openArtifactViewer({
        path: targetArt.path, name: targetArt.name, session: target.address, machine: ctx.targetMachine,
        openReview, reviewQueue: multi ? list : undefined,
      });
    } else {
      view.ta?.set_value?.(`[Feedback] ${targetArt?.name || 'artifact'}\n`);
      view.draft = `[Feedback] ${targetArt?.name || 'artifact'}\n`;
      view.focusComposer(cx, true);
    }
    cx.notify();
  };
  return root
    .when(Boolean(pendingPrompt.contextLines?.length), (e) => e.child(
      v_flex().px(9).py(6).gap(2).rounded(6).bg(t.raised).border(1).border_color(t.border)
        .children(pendingPrompt.contextLines.slice(0, 3).map((line) => div().w_full().min_w(0).text_size(10.5).text_color(t.muted).child(line)))
    ))
    .when(multi && Boolean(summary), (e) => e.child(
      v_flex().gap(4).px(8).py(7).rounded(7).bg(t.raised).border(1).border_color(t.border)
        .child(h_flex().w_full().min_w(0).gap(6).items_center()
          .child(div().flex_1().min_w(0).text_size(10).font_semibold().text_color(t.muted).child('문서를 눌러 순서대로 검토하거나 각 항목의 승인/거절을 선택한 뒤 한 번에 제출하세요'))
          .child(badge(summary.allDecided ? `${summary.decided}/${summary.total} 결정 완료` : `${summary.decided}/${summary.total} 결정`, t, summary.allDecided)))
        .child(v_flex().id('art-q-scroll').max_h(artListMaxH).overflow_y_scrollbar().gap(4).children(summary.items.slice(0, 8).map((item, idx) => {
          const ic = item.staged === 'approved' ? 'check' : (item.staged === 'rejected' ? 'x' : 'circle');
          const icCol = item.staged === 'approved' ? sem.done : (item.staged === 'rejected' ? sem.blocked : t.dim);
          return h_flex().id(`art-q-row-${idx}`).w_full().min_w(0).px(6).py(4).gap(6).items_center().rounded(6).flex_shrink(0)
            .bg(item.staged === 'approved' ? alpha(sem.done, 0.08) : (item.staged === 'rejected' ? alpha(sem.blocked, 0.08) : t.surface))
            .border(1).border_color(alpha(t.border, 0.6))
            .child(h_flex().id(`art-q-open-${idx}`).flex_1().min_w(0).gap(6).items_center().cursor_pointer()
              .hover((s) => s.opacity(0.85))
              .on_click((_ev, cx) => { cx.stop_propagation(); openArt(item, false, cx); })
              .child(uiIcon(ic, 11, icCol))
              .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_medium().text_color(t.foreground).child(`${idx + 1}. ${item.name}`)))
            .child(miniBtn(`art-q-app-${idx}`, item.staged === 'approved' ? '승인됨' : '승인', item.staged === 'approved' ? 'check' : null, t, item.staged === 'approved' ? 'approved' : 'secondary', submitting, (_ev, cx) => {
              cx.stop_propagation(); toggleStagedDecision(target.address, item, 'approved', { shared, setShared }); cx.notify();
            }))
            .child(miniBtn(`art-q-rej-${idx}`, item.staged === 'rejected' ? '거절됨' : '거절', item.staged === 'rejected' ? 'x' : null, t, item.staged === 'rejected' ? 'rejected' : 'ghost', submitting, (_ev, cx) => {
              cx.stop_propagation(); toggleStagedDecision(target.address, item, 'rejected', { shared, setShared }); cx.notify();
            }));
        })))
    ))
    .child(h_flex().gap(6).items_center().flex_wrap()
      .when(multi && Boolean(summary), (e) => e
        .child(cardBtn('art-review-sb', summary.undecided > 0 ? `순차 검토 (${summary.undecided}건 남음)` : '문서 다시 보기', t, false, submitting, (_e, cx) => openArt(summary.nextUndecided() || summary.items[0], false, cx), 'panel-right'))
        .when(summary.decided > 0, (x) => x
          .child(cardBtn('art-approve', submitting ? '전송 중…' : (summary.allDecided ? `리뷰 제출 (${submitLabel})` : `선택 제출 (${summary.decided}/${summary.total})`), t, summary.allDecided, submitting, (_e, cx) => {
            submitStagedReviewQueue({ view, session: target.address, decisions: summary.items.filter((it) => it.staged).map((it) => ({ ...it, decision: it.staged })), totalPending: summary.total, target, draft, cx });
          }, 'arrow-up'))
          .child(cardBtn('art-clear-staged', '초기화', t, 'ghost', submitting, (_e, cx) => { clearStagedReviews(target.address, { shared, setShared }); cx.notify(); })))
        .when(summary.decided === 0, (x) => x
          .child(cardBtn('art-approve', submitting ? '전송 중…' : `모두 승인 (${summary.total})`, t, false, submitting, (_e, cx) => {
            submitStagedReviewQueue({ view, session: target.address, decisions: summary.items.map((it) => ({ ...it, decision: 'approved' })), totalPending: summary.total, target, draft, cx });
          }, 'check'))))
      .when(!multi, (e) => e
        .when(Boolean(art.path), (x) => x.child(cardBtn('art-review-sb', '검토 열기', t, false, submitting, (_e, cx) => openArt(art, false, cx), 'panel-right')))
        .child(cardBtn('art-approve', submitting ? '전송 중…' : (comments.length ? `승인 (+${comments.length} 코멘트)` : '승인'), t, false, submitting, (_e, cx) => runSingle('approve', art, cx), 'check'))
        .child(cardBtn('art-changes', comments.length ? `코멘트 (${comments.length})` : '코멘트 추가', t, false, submitting, (_e, cx) => openArt(art, true, cx), 'pencil'))
        .child(cardBtn('art-reject', '거절', t, 'ghost', submitting, (_e, cx) => runSingle('reject', art, cx), 'x')))
      .child(cardBtn('art-hold', '보류 (Esc)', t, 'ghost', submitting, (_e, cx) => {
        if (draft) { draft.locked = false; draft.dismissedSig = draft.sig; } cx.notify();
      })));
};
