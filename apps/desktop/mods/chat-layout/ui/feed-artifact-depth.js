import { div, image } from 'gpui-kit';
import { InputState, h_flex, v_flex } from 'gpui-base';
import { appHome, checking, exec, home, notify, readTextFile, run, setShared, settings, shared } from 'herdr';
import { getArtifactReviewStatus, resolveReviewSessionAddr } from '../lib/artifact-review.js';
import { resolveAdjacentArtifact, sortArtifactsNewestFirst } from '../lib/artifact-state.js';
import { ARTIFACT_KEY, ARTIFACT_LIST_KEY, FEED_ARTIFACT_KEY, TARGET_KEY, wantsTerminalView } from '../lib/channels.js';
import { markRenderStage } from '../lib/error-logger.js';
import { expandArtifactBody, resolveProgressiveArtifactSlice } from '../lib/feed-window.js';
import { getGlobalViewMode } from '../lib/settings-store.js';
import { alpha, baseName, fnvHash, semanticTokens } from '../lib/format.js';
import { ensureHtmlPreview, formatArtifactBodyText, openHtmlInBrowser } from '../lib/html-preview.js';
import { copyImageToClipboard } from '../lib/image-clipboard.js';
import { ImageZoomController, ZOOM_STEP, eventLocalPoint, windowPointMinusOrigin } from '../lib/image-zoom.js';
import { mediaIconName, mediaKindOf } from '../lib/media-kinds.js';
import { copyArtifactAddress, copyTextToClipboard } from '../lib/message-copy.js';
import { buildHtmlToolbarItems, ensureArtImgSize, renderHtmlPreviewBody, resolveHtmlArtContext } from './html-viewer-ui.js';
import { renderMediaArtifactCard } from './media-artifact-ui.js';
import { openMediaStudio } from './preview.js';
import { badge, reloadBtn, uiIcon, uiSpinner } from './primitives.js';
import { dispatchViewerReview, queueCurrentViewerComment, renderArtifactReviewBar } from './review-comments-bar.js';
import { handleReviewQueueDepthKey, openReviewArtifactInDepth, renderReviewQueueBar, resolvePendingReviewArtifacts } from './review-queue-bar.js';
import { renderMarkdownBlocks } from './table-view.js';

const uiScale = () => { const z = Number(settings()?.zoom); return z > 0 && Number.isFinite(z) ? z : 1; };

const ensureDepthReviewInput = (view) => {
  if (view.artifactReviewInput) return view.artifactReviewInput;
  const inp = InputState.new({ placeholder: '리뷰 코멘트 입력 후 Enter로 누적 (선택 구간 자동 인용)…' });
  inp.on('change', () => { view._artReviewDraftRev = (view._artReviewDraftRev || 0) + 1; });
  inp.on('submit', (_ev, nextCx) => { const c = view._artReviewCtx; if (c?.session) queueCurrentViewerComment(view, c, nextCx); });
  return (view.artifactReviewInput = inp);
};

const depthBtn = (id, iconName, label, active, t, onClick, iconColor = null, tip = '') =>
  h_flex().id(id).when(Boolean(tip), (e) => e.tooltip(tip))
    .h(25).px(label ? 7 : 6).gap(4).flex_shrink(0).items_center().justify_center().rounded(6).cursor_pointer()
    .bg(active ? alpha(t.accent, 0.2) : t.raised).border(1).border_color(active ? t.accent : alpha(t.border, 0.8))
    .text_size(10).font_medium().text_color(active ? t.accent : t.muted)
    .hover((st) => st.bg(t.hover).border_color(t.accent).text_color(t.foreground)).on_click(onClick)
    .child(uiIcon(iconName, 11, iconColor || (active ? t.accent : t.muted))).when(Boolean(label), (e) => e.child(label));

export const closeFeedArtifactDepth = (view, cx, target = null) => {
  if (view) { view.artReviewOpen = false; view.depthZoomCtrl?.dragEnd?.(); }
  setShared(FEED_ARTIFACT_KEY, null);
  const tgt = target || view?.ownTarget?.() || null;
  if (tgt ? wantsTerminalView(tgt, getGlobalViewMode()) : getGlobalViewMode() === 'terminal') {
    run('layout.hide', { id: 'feed' });
    run('layout.show', { id: 'thread' });
    if (tgt?.address) run('pane.focus', { terminal: tgt.address });
  }
  cx?.notify?.();
};

export const renderFeedArtifactDepth = (ctx) => {
  const { view, t, cx, target } = ctx;
  const art = shared(FEED_ARTIFACT_KEY);
  if (!art?.path || (art.ownerAddr && target?.address && art.ownerAddr !== target.address)) return null;
  markRenderStage('feed', 'depth-art');

  const sem = semanticTokens(t), path = String(art.path || ''), name = String(art.name || baseName(path || 'artifact'));
  const mKind = mediaKindOf(art), imgMode = mKind === 'image', richMedia = mKind === 'audio' || mKind === 'video' || mKind === 'model3d';
  const artMachine = art.machine ?? ctx.targetMachine ?? null;
  const loadKey = `${path}|${artMachine || ''}`, seqKey = art.seq || loadKey;
  if (view._depthArtSeq !== seqKey) {
    view._depthArtSeq = seqKey; view._depthImgRel = ''; view.viewerZoom = 1;
    view.depthZoomCtrl = new ImageZoomController({ wantW: Math.max(420, (view.feedWidth || 720) - 24), wantH: 580, uiScale: uiScale() });
    if (!checking() && cx && !art.openReview) cx.timer.after(20, (nextCx) => { view.depthFocus?.focus?.(); nextCx.notify(); });
  }
  if (!checking() && cx) {
    if (imgMode) {
      const k = artMachine ? 'remote' : 'local', imgKey = `${k}|${k === 'remote' ? artMachine : ''}|${path}`;
      if (!view.imgCache?.get?.(imgKey)) view.imgCache?.ensure?.(cx, { key: imgKey, src: path, label: name, kind: k, machine: artMachine, explicit: true });
    } else if (!richMedia && view.artifactLoadedKey !== loadKey && !view.artifactLoading) view.loadArtifact(cx, { ...art, machine: artMachine }, false);
  }

  const nowDepth = Date.now(), dMemo = (view._depthListMemo && (nowDepth - view._depthListMemo.at) < 800) ? view._depthListMemo : (() => { const lb = shared(ARTIFACT_LIST_KEY) || {}; return (view._depthListMemo = { at: nowDepth, listBundle: lb, listItems: sortArtifactsNewestFirst(Array.isArray(lb.items) ? lb.items : []) }); })();
  const { listBundle, listItems } = dMemo;
  const reviewQueue = resolvePendingReviewArtifacts(art, ctx.pendingPrompt, listItems);
  const inMultiReview = reviewQueue.length >= 2 && reviewQueue.some((it) => it.path === path || it.name === name);
  const navItems = inMultiReview ? reviewQueue : listItems;
  const curArtIdx = navItems.findIndex((it) => it.path === path), hasMultiArts = navItems.length > 1;
  const reviewSession = resolveReviewSessionAddr(art.session ? art : (curArtIdx >= 0 ? navItems[curArtIdx] : null), listBundle, target?.address || shared(TARGET_KEY));
  const stepArtifact = (delta, nextCx) => {
    if (inMultiReview) {
      const next = reviewQueue[(reviewQueue.findIndex((it) => it.path === path) + (delta > 0 ? 1 : -1) + reviewQueue.length) % reviewQueue.length];
      if (next?.path) openReviewArtifactInDepth({ view, item: next, reviewQueue, session: reviewSession, machine: artMachine, ownerAddr: art.ownerAddr || target?.address || '', cx: nextCx });
      return;
    }
    const { next } = resolveAdjacentArtifact(listItems, path, delta);
    if (!next?.path) return;
    const nextMach = next.machine ?? listBundle.machine ?? artMachine ?? null, nextKind = mediaKindOf(next), nextImg = nextKind === 'image', nextRich = nextKind === 'audio' || nextKind === 'video' || nextKind === 'model3d';
    const k = nextMach ? 'remote' : 'local', imgKey = `${k}|${nextMach || ''}|${next.path}`, nextCached = nextImg ? view.imgCache?.get?.(imgKey) : null;
    const nextRef = { path: next.path, name: next.name || baseName(next.path), kind: next.kind || (nextKind === 'doc' ? '' : nextKind), session: next.session || listBundle.address || reviewSession || '', machine: nextMach, rel: nextCached?.status === 'ready' ? nextCached.rel : '', ownerAddr: art.ownerAddr || target?.address || '', seq: Date.now(), pinned: true };
    view.artReviewOpen = false; setShared(ARTIFACT_KEY, nextRef); setShared(FEED_ARTIFACT_KEY, nextRef);
    if (nextImg) view.imgCache?.ensure?.(nextCx, { key: imgKey, src: next.path, label: nextRef.name, kind: k, machine: nextMach, explicit: true });
    else if (!nextRich) view.loadArtifact?.(nextCx, nextRef, false);
    view.depthFocus?.focus?.(); nextCx?.notify?.();
  };

  const canApprove = !imgMode && !richMedia && Boolean(reviewSession);
  if (art.openReview && view._artReviewOpenedFor !== `${path}|${art.seq || 0}`) { view._artReviewOpenedFor = `${path}|${art.seq || 0}`; view.artReviewOpen = true; }
  view._artReviewCtx = canApprove ? { session: reviewSession, name, path } : null;
  if (canApprove && view.artReviewOpen && !view.artifactReviewInput && cx?.timer?.after && !view._depthReviewInitQueued) {
    view._depthReviewInitQueued = true; cx.timer.after(0, (ncx) => { view._depthReviewInitQueued = false; ensureDepthReviewInput(view); ncx?.notify?.(); });
  }
  const reviewInput = canApprove && view.artReviewOpen ? (view.artifactReviewInput || null) : null;
  const curItemMt = art.mtime || (curArtIdx >= 0 ? navItems[curArtIdx]?.mtime : 0) || 0;
  const reviewStatus = canApprove ? getArtifactReviewStatus(reviewSession, path, shared, curItemMt) : null;
  const onReview = (mode) => (_ev, nextCx) => {
    if (mode === 'review-toggle') { view.artReviewOpen = !view.artReviewOpen; if (view.artReviewOpen) ensureDepthReviewInput(view).focus?.(); else view.depthFocus?.focus?.(); nextCx.notify(); return; }
    if (mode === 'review') ensureDepthReviewInput(view);
    dispatchViewerReview({ view, session: reviewSession, name, path, mode, cx: nextCx, mtime: curItemMt, onAfterClose: () => view.depthFocus?.focus?.() });
  };

  const imgKind = artMachine ? 'remote' : 'local';
  const imgCached = imgMode ? view.imgCache?.get?.(`${imgKind}|${imgKind === 'remote' ? artMachine : ''}|${path}`) : null;
  const rel = imgCached?.status === 'ready' ? imgCached.rel : (art.rel || '');
  const zoomCtrl = view.depthZoomCtrl || (view.depthZoomCtrl = new ImageZoomController({ wantW: Math.max(420, (view.feedWidth || 720) - 24), wantH: 580, uiScale: uiScale() }));
  zoomCtrl.syncUiScale(uiScale());
  if (imgMode && rel) {
    const nat = ensureArtImgSize(view, rel, cx, { appHome, exec, readTextFile, checking, onSize: (sz) => { if (view._depthImgRel === rel) view.depthZoomCtrl?.setNatural?.(sz.w, sz.h); } });
    if (view._depthImgRel !== rel) { view._depthImgRel = rel; if (nat) zoomCtrl.setNatural(nat.w, nat.h); zoomCtrl.refit(); }
    else if (nat && (zoomCtrl.natural.w !== nat.w || zoomCtrl.natural.h !== nat.h)) zoomCtrl.setNatural(nat.w, nat.h);
  }
  const { htmlMode, htmlRenderMode, htmlVp, homeDir, htmlEntry, showHtmlRender } = (imgMode || richMedia)
    ? { htmlMode: false, htmlRenderMode: false, htmlVp: 'desktop', homeDir: '', htmlEntry: null, showHtmlRender: false }
    : resolveHtmlArtContext(view, art, artMachine, cx, { appHome, exec, checking, home });
  const rect = zoomCtrl.layoutRect(), cpId = 'feed-art-copy-path', copied = view.copiedId === cpId, cpBodyId = 'feed-art-copy-body', bodyCopied = view.copiedId === cpBodyId, htmlZoom = view.viewerZoom || 1;
  const bodyText = richMedia ? '' : formatArtifactBodyText(name, view.artifactContent, htmlMode);
  const bodySlice = resolveProgressiveArtifactSlice(view, loadKey, bodyText, cx);
  const feedW = view.feedWidth || 720, compact = feedW < 620, availW = Math.max(260, Math.round(feedW - 44)), mdId = `feed-art-md-${fnvHash(loadKey)}`;
  const backToTerm = target ? wantsTerminalView(target, getGlobalViewMode()) : getGlobalViewMode() === 'terminal';
  const htmlTools = htmlMode ? buildHtmlToolbarItems({ idPrefix: 'feed-art', view, art, artMachine, htmlContent: view.artifactContent || '', t, compact, appHome, exec, homeDir, checking }) : [];
  const artIcon = mediaIconName(art);

  return v_flex().id('feed-artifact-depth').flex_1().w_full().min_w(0).min_h(0).bg(t.background).text_color(t.foreground).overflow_hidden()
    .when(Boolean(view.depthFocus), (e) => e.track_focus(view.depthFocus))
    .on_mouse_down('left', () => { if (!view.artReviewOpen) view.depthFocus?.focus?.(); })
    .on_key_down((ev, nextCx) => {
      const k = String(ev.key || '').toLowerCase(), ch = String(ev.key_char || ev.key || '').toLowerCase(), m = ev.modifiers || {};
      if (k === 'escape') {
        nextCx.stop_propagation();
        if (view.artReviewOpen) { view.artReviewOpen = false; view.depthFocus?.focus?.(); nextCx.notify(); return; }
        closeFeedArtifactDepth(view, nextCx, target); return;
      }
      if (view.artReviewOpen || m.platform || m.control || m.alt) return;
      if (inMultiReview && handleReviewQueueDepthKey({
        ch, k, view, session: reviewSession, currentItem: navItems[curArtIdx] || { path, name, mtime: curItemMt },
        reviewQueue, target, targetMachine: artMachine, ownerAddr: art.ownerAddr || target?.address || '',
        onCloseDepth: (ncx) => closeFeedArtifactDepth(view, ncx || nextCx, target), cx: nextCx,
      })) { nextCx.stop_propagation(); return; }
      if (hasMultiArts && (k === 'left' || k === 'arrowleft' || k === 'up' || k === 'arrowup' || ch === '[')) { nextCx.stop_propagation(); stepArtifact(-1, nextCx); return; }
      if (hasMultiArts && (k === 'right' || k === 'arrowright' || k === 'down' || k === 'arrowdown' || ch === ']')) { nextCx.stop_propagation(); stepArtifact(1, nextCx); return; }
      if (imgMode && zoomCtrl.handleKey(ev.key_char ?? ev.key)) { nextCx.stop_propagation(); nextCx.notify(); }
    })
    .on_mouse_move((ev, nextCx) => {
      if (!imgMode || !zoomCtrl.drag || !zoomCtrl.dragOrigin) return;
      const pt = windowPointMinusOrigin(ev.position, zoomCtrl.dragOrigin, uiScale());
      if (zoomCtrl.dragMove(pt.x, pt.y)) nextCx.notify();
    })
    .on_mouse_up('left', (_ev, nextCx) => { if (zoomCtrl.dragEnd()) nextCx.notify(); })
    .on_hover((h, nextCx) => { if (!h && zoomCtrl.dragEnd()) nextCx.notify(); })
    .child(
      h_flex().id('feed-art-bar').w_full().min_w(0).overflow_hidden().min_h(40).flex_shrink(0).px(12).py(6).gap(6).items_center().bg(t.chrome).border_b(1).border_color(t.border)
        .child(depthBtn('feed-art-back', 'chevron-left', compact ? '' : (backToTerm ? '터미널' : '대화'), false, t, (_e, nextCx) => closeFeedArtifactDepth(view, nextCx, target), t.foreground, backToTerm ? '터미널로 돌아가기 (Esc)' : '대화로 돌아가기 (Esc)'))
        .when(hasMultiArts, (e) => e
          .child(depthBtn('feed-art-prev', 'chevron-left', '', false, t, (_ev, nextCx) => stepArtifact(-1, nextCx), t.muted, '이전 아티팩트 (←)'))
          .child(div().flex_shrink(0).px(2).text_size(9.5).font_semibold().text_color(t.muted).child(`${curArtIdx >= 0 ? curArtIdx + 1 : 1}/${navItems.length}`))
          .child(depthBtn('feed-art-next', 'chevron-right', '', false, t, (_ev, nextCx) => stepArtifact(1, nextCx), t.muted, '다음 아티팩트 (→)')))
        .child(uiIcon(artIcon, 13, (imgMode || htmlMode) ? t.accent : t.muted))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(h_flex().w_full().min_w(0).gap(5).items_center()
            .child(div().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(name))
            .when(Boolean(artMachine && !compact), (e) => e.child(badge(artMachine, t, false))))
          .child(div().id('feed-art-path-sub').min_w(0).truncate().text_size(9.5).text_color(sem.subtleText).cursor_pointer()
            .hover((s) => s.text_color(t.accent)).on_click((_e, nextCx) => copyArtifactAddress(view, cpId, path, nextCx, notify)).child(path)))
        .children(htmlTools)
        .when(canApprove && !inMultiReview, (e) => e.child(depthBtn('feed-art-approve', 'check', compact ? '' : (reviewStatus === 'approved' ? '승인됨' : '승인'), reviewStatus === 'approved', t, onReview('approve'), reviewStatus === 'approved' ? sem.done : null, '승인')))
        .when(canApprove, (e) => e.child(depthBtn('feed-art-review', 'pencil', compact ? '' : '리뷰', Boolean(view.artReviewOpen), t, onReview('review-toggle'), null, '리뷰')))
        .when(canApprove && !inMultiReview, (e) => e.child(depthBtn('feed-art-reject', 'x', compact ? '' : (reviewStatus === 'rejected' ? '거절됨' : '거절'), reviewStatus === 'rejected', t, onReview('reject'), sem.blocked, '거절')))
        .when(showHtmlRender && htmlEntry?.status === 'ready', (e) => e
          .child(depthBtn('feed-art-hzm', 'minus', '', false, t, (_ev, nextCx) => { view.viewerZoom = Math.max(0.25, Math.round((htmlZoom - 0.25) * 100) / 100); nextCx.notify(); }, t.muted, '축소'))
          .child(div().flex_shrink(0).px(3).text_size(9.5).font_semibold().text_color(t.muted).child(`${Math.round(htmlZoom * 100)}%`))
          .child(depthBtn('feed-art-hzp', 'plus', '', false, t, (_ev, nextCx) => { view.viewerZoom = Math.min(4, Math.round((htmlZoom + 0.25) * 100) / 100); nextCx.notify(); }, t.muted, '확대')))
        .when(imgMode && Boolean(rel), (e) => e
          .child(depthBtn('feed-art-zm', 'minus', '', false, t, (_ev, nextCx) => { zoomCtrl.zoomTo(zoomCtrl.z / ZOOM_STEP); nextCx.notify(); }, t.muted, '축소 (-)'))
          .child(h_flex().id('feed-art-zfit').tooltip('화면 맞춤 (0)').h(25).px(5).rounded(5).flex_shrink(0).items_center().cursor_pointer()
            .bg(zoomCtrl.fit ? alpha(t.accent, 0.16) : t.raised).border(1).border_color(zoomCtrl.fit ? t.accent : alpha(t.border, 0.7))
            .text_size(9.5).font_semibold().text_color(zoomCtrl.fit ? t.accent : t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_ev, nextCx) => { zoomCtrl.refit(); nextCx.notify(); }).child(`${rect.pct}%`))
          .child(depthBtn('feed-art-zp', 'plus', '', false, t, (_ev, nextCx) => { zoomCtrl.zoomTo(zoomCtrl.z * ZOOM_STEP); nextCx.notify(); }, t.muted, '확대 (+)')))
        .when(imgMode && Boolean(rel), (e) => e
          .child(depthBtn('feed-art-markup', 'pencil', compact ? '' : '마크업', false, t, (_ev, nextCx) => openMediaStudio(view, nextCx, { path, machine: artMachine, kind: 'image' }), t.accent, '이미지 마크업·피드백 스튜디오'))
          .child(depthBtn(cpBodyId, bodyCopied ? 'check' : 'image', compact ? '' : (bodyCopied ? '복사됨' : '이미지'), bodyCopied, t, (_e, nextCx) => copyImageToClipboard(view, cpBodyId, { rel, src: path }, nextCx, { appHome, exec, notify, checking }), bodyCopied ? sem.done : t.accent, '이미지 자체를 클립보드에 복사')))
        .when(!imgMode && !richMedia && Boolean(view.artifactContent), (e) => e.child(depthBtn(cpBodyId, bodyCopied ? 'check' : 'file-text', compact ? '' : (bodyCopied ? '복사됨' : '내용'), bodyCopied, t, (_e, nextCx) => copyTextToClipboard(view, cpBodyId, String(view.artifactContent || ''), nextCx, { notify, toastTitle: '텍스트 내용 복사됨' }), bodyCopied ? sem.done : t.accent, '텍스트 내용 전체 복사')))
        .child(depthBtn(cpId, copied ? 'check' : 'copy', compact ? '' : (copied ? '복사됨' : '주소'), copied, t, (_e, nextCx) => copyArtifactAddress(view, cpId, path, nextCx, notify), copied ? sem.done : t.muted, '파일 경로 복사'))
        .when(!imgMode && !richMedia, (e) => e.child(reloadBtn('feed-art-reload', Boolean(view.artifactLoading || htmlEntry?.status === 'loading'), t, (_e, nextCx) => {
          view.loadArtifact(nextCx, { ...art, machine: artMachine }, true);
          if (htmlRenderMode) ensureHtmlPreview(view, { ...art, machine: artMachine }, { appHome, exec, cx: nextCx, viewport: htmlVp, htmlContent: view.artifactContent || '', force: true, checking, homeDir });
        })))
        .child(depthBtn('feed-art-close', 'x', '', false, t, (_e, nextCx) => closeFeedArtifactDepth(view, nextCx, target), t.muted, '닫기 (Esc)'))
    )
    .when(canApprove && inMultiReview, (e) => {
      const qBar = renderReviewQueueBar({
        view, t, session: reviewSession, currentArt: { path, name, mtime: curItemMt }, reviewQueue, target,
        targetMachine: artMachine, ownerAddr: art.ownerAddr || target?.address || '', compact,
        onCloseDepth: (ncx) => closeFeedArtifactDepth(view, ncx || cx, target),
      });
      return qBar ? e.child(qBar) : e;
    })
    .when(canApprove, (e) => {
      const bar = renderArtifactReviewBar({ idPrefix: 'feed-art', view, t, session: reviewSession, name, path, reviewInput, onAfterDone: () => view.depthFocus?.focus?.() });
      return bar ? e.child(bar) : e;
    })
    .when(imgMode && Boolean(rel), (e) => e
      .child(
        div().id('feed-art-img-stage').flex_1().w_full().min_w(0).min_h(0).relative().overflow_hidden().bg(t.background)
          .when(Boolean(zoomCtrl.drag), (x) => x.cursor_grabbing()).when(!zoomCtrl.drag, (x) => x.cursor_grab())
          .on_size_change((sz, nextCx) => { if (zoomCtrl.setFramePt(sz.width, sz.height)) nextCx.notify(); })
          .on_scroll_wheel((ev, nextCx) => { const k = uiScale(), pt = eventLocalPoint(ev, k); if (zoomCtrl.wheelZoom(ev.delta.y / k, pt.x, pt.y)) nextCx.notify(); nextCx.stop_propagation(); })
          .on_mouse_down('left', (ev, nextCx) => {
            view.depthFocus?.focus?.();
            const k = uiScale(), pt = eventLocalPoint(ev, k);
            if (ev.click_count >= 2) { zoomCtrl.toggleDoubleClick(pt.x, pt.y); nextCx.notify(); return; }
            zoomCtrl.dragStart(pt.x, pt.y, windowPointMinusOrigin(ev.position, pt, k)); nextCx.notify();
          })
          .child(div().absolute().left(rect.x).top(rect.y).w(rect.w).h(rect.h).child(image(rel).size_full()))
      )
      .child(h_flex().h(26).flex_shrink(0).px(12).gap(8).items_center().justify_center().bg(t.chrome).border_t(1).border_color(t.border)
        .child(div().text_size(9.5).text_color(sem.subtleText).child(`${zoomCtrl.natural.w}×${zoomCtrl.natural.h} · 휠 확대/축소 · 드래그 패닝 · 더블클릭 맞춤 · ←/→ 이동 · Esc 복귀`)))
    )
    .when(!(imgMode && Boolean(rel)), (e) => e.child(
      v_flex().id('feed-art-scroll').track_scroll(view.artifactScroll).flex_1().w_full().min_w(0).min_h(0)
        .overflow_y_scrollbar().px(18).pt(14).pb(24).bg(t.background)
        .when(imgMode && !rel, (x) => x.child(h_flex().gap(6).items_center()
          .when(imgCached?.status !== 'error', (s) => s.child(uiSpinner(12, t.accent)))
          .child(div().text_size(12).text_color(imgCached?.status === 'error' ? sem.blocked : t.muted)
            .child(imgCached?.status === 'error' ? '이미지를 불러오지 못했습니다.' : '이미지 로딩 중…'))))
        .when(showHtmlRender, (x) => x.child(renderHtmlPreviewBody({
          idPrefix: 'feed-art', view, entry: htmlEntry, viewport: htmlVp, bodyText, t, boxW: availW, maxH: 620, zoom: htmlZoom, isSidebar: false,
          onOpenBrowser: (nextCx) => openHtmlInBrowser(path, nextCx, { appHome, machine: artMachine, htmlContent: view.artifactContent || '', homeDir, exec }),
          renderSource: () => v_flex().w_full().min_w(0).overflow_hidden().child(renderMarkdownBlocks(mdId, bodySlice.text, t, { view, msgKey: mdId, machine: artMachine, availW })),
        })))
        .when(richMedia, (x) => x.child(renderMediaArtifactCard({ idPrefix: 'feed-art', view, art, artMachine, t, cx, isSidebar: false, boxW: availW })))
        .when(!imgMode && !richMedia && !showHtmlRender && view.artifactLoading, (x) => x.child(h_flex().gap(6).items_center()
          .child(uiSpinner(12, t.accent)).child(div().text_size(12).text_color(t.muted).child('아티팩트를 불러오는 중…'))))
        .when(!imgMode && !richMedia && !showHtmlRender && Boolean(view.artifactError), (x) => x.child(div().text_size(12).text_color(sem.blocked).child(view.artifactError)))
        .when(!imgMode && !richMedia && !showHtmlRender && !view.artifactLoading && !view.artifactError && Boolean(bodySlice.text), (x) => x.child(
          v_flex().w_full().min_w(0).overflow_hidden().gap(10)
            .child(renderMarkdownBlocks(mdId, bodySlice.text, t, { view, msgKey: mdId, machine: artMachine, availW }))
            .when(bodySlice.truncated, (m) => m.child(h_flex().id('feed-art-load-more').w_full().px(10).py(7).gap(6).justify_center().items_center().rounded(6).cursor_pointer().bg(t.surface).border(1).border_color(t.border).hover((st) => st.bg(t.hover).border_color(t.accent)).on_click((_ev, nextCx) => { expandArtifactBody(view, loadKey, bodySlice.totalChars); nextCx.notify(); }).child(div().text_size(11).font_medium().text_color(t.accent).child(`긴 문서 이어 보기 (${bodySlice.shownChars.toLocaleString()}/${bodySlice.totalChars.toLocaleString()}자 · 복사 버튼은 전체 복사)`))))))
        .when(!imgMode && !richMedia && !showHtmlRender && !view.artifactLoading && !view.artifactError && !bodyText, (x) => x.child(
          div().text_size(12).text_color(sem.subtleText).child('빈 파일입니다.')))
    ));
};
