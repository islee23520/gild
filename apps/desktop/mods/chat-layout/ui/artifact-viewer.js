import { div, image } from 'gpui-kit';
import { InputState, h_flex, v_flex } from 'gpui-base';
import { appHome, checking, closeOverlay, exec, hc, home, layout, notify, openOverlay, props, readTextFile, run, setShared, shared } from 'herdr';
import { submitArtifactReview } from '../lib/answer-dispatch.js';
import { getArtifactReviewStatus, resolveReviewSessionAddr } from '../lib/artifact-review.js';
import { handleSidebarArtifactKey, selectSidebarArtifactItem } from '../lib/artifact-sidebar-nav.js';
import { filterArtifactItems, formatArtifactTimestamp, sortArtifactsNewestFirst } from '../lib/artifact-state.js';
import { ARTIFACT_KEY, ARTIFACT_LIST_KEY, COMPOSER_INSERT_KEY, FEED_ARTIFACT_KEY, TARGET_KEY } from '../lib/channels.js';
import { alpha, baseName, fnvHash, semanticTokens } from '../lib/format.js';
import { ensureHtmlPreview, formatArtifactBodyText, isHtmlArt, openHtmlInBrowser } from '../lib/html-preview.js';
import { copyImageToClipboard } from '../lib/image-clipboard.js';
import { mediaBadgeLabel, mediaIconName, mediaKindOf } from '../lib/media-kinds.js';
import { openRightPanel } from '../lib/right-drawer.js';
import { copyArtifactAddress, copyTextToClipboard } from '../lib/message-copy.js';
import { buildHtmlToolbarItems, ensureArtImgSize, renderHtmlPreviewBody, resolveHtmlArtContext } from './html-viewer-ui.js';
import { renderMediaArtifactCard } from './media-artifact-ui.js';
import { openMediaStudio } from './preview.js';
import { badge, modalHeader, reloadBtn, uiIcon, uiSpinner } from './primitives.js';
import { dispatchViewerReview, queueCurrentViewerComment, renderArtifactReviewBar } from './review-comments-bar.js';
import { renderMarkdownBlocks } from './table-view.js';

const ensureReviewInput = (view) => {
  if (view.artifactReviewInput) return view.artifactReviewInput;
  const inp = InputState.new({ placeholder: '리뷰 코멘트 입력 후 Enter로 누적 (선택 구간 자동 인용)…' });
  inp.on('change', () => { view._artReviewDraftRev = (view._artReviewDraftRev || 0) + 1; });
  inp.on('submit', (_ev, nextCx) => {
    const ctx = view._artReviewCtx;
    if (ctx?.session) queueCurrentViewerComment(view, ctx, nextCx);
  });
  view.artifactReviewInput = inp;
  return inp;
};

const toolBtn = (id, iconName, label, active, t, onClick, iconColor = null) =>
  h_flex().id(id).h(26).px(label ? 7 : 6).gap(4).flex_shrink(0).items_center().justify_center().rounded(6).cursor_pointer()
    .bg(active ? alpha(t.accent, 0.2) : t.raised)
    .border(1).border_color(active ? t.accent : alpha(t.border, 0.8))
    .text_size(10).font_medium().text_color(active ? t.accent : t.muted)
    .hover((st) => st.bg(t.hover).border_color(t.accent).text_color(t.foreground))
    .on_click(onClick)
    .child(uiIcon(iconName, 11, iconColor || (active ? t.accent : t.muted)))
    .when(Boolean(label), (e) => e.child(label));

export const renderArtifactViewer = (ctx, isSidebar = false) => {
  const { view, t, cx } = ctx;
  const sem = semanticTokens(t);
  const p = props() || {};
  const overlayId = p.overlay;
  const nowAv = Date.now(), qKey = `${view.artifactQuery || ''}|${view.artifactKindFilter || 'all'}`;
  const listMemo = isSidebar ? ((view._avListMemo && (nowAv - view._avListMemo.at) < 500 && view._avListMemo.qKey === qKey) ? view._avListMemo : (() => {
    const lb = shared(ARTIFACT_LIST_KEY) || {}, items = Array.isArray(lb.items) ? lb.items : [];
    return (view._avListMemo = { at: nowAv, qKey, lb, items, filtered: items.length > 0 ? sortArtifactsNewestFirst(filterArtifactItems(items, view.artifactQuery, view.artifactKindFilter || 'all')) : [] });
  })()) : null;
  const listBundle = listMemo ? listMemo.lb : {}, listItems = listMemo ? listMemo.items : [], listMachine = listBundle.machine || null;
  const stale = isSidebar && Boolean(ctx.art?.session) && Boolean(listBundle.address)
    && ctx.art.session !== listBundle.address && !listItems.some((it) => it.path === ctx.art.path);
  const art = stale
    ? { path: '', name: '', machine: null, kind: '' }
    : (ctx.art || { path: p.path || '', name: p.name || '', session: p.session || '', machine: p.machine || null, kind: p.kind || '' });
  const path = String(art.path || ''), name = String(art.name || baseName(path || 'artifact'));
  const mKind = path ? mediaKindOf(art) : 'doc', imgMode = Boolean(path) && mKind === 'image';
  const richMedia = Boolean(path) && (mKind === 'audio' || mKind === 'video' || mKind === 'model3d');
  const artMachine = art.machine ?? listMachine ?? null;
  const { htmlMode, htmlRenderMode, htmlVp, homeDir, htmlEntry, showHtmlRender } = (imgMode || richMedia)
    ? { htmlMode: false, htmlRenderMode: false, htmlVp: 'desktop', homeDir: '', htmlEntry: null, showHtmlRender: false }
    : resolveHtmlArtContext(view, art, artMachine, cx, { appHome, exec, checking, home });
  const imgKind = artMachine ? 'remote' : 'local';
  const imgKey = imgMode ? `${imgKind}|${imgKind === 'remote' ? artMachine : ''}|${path}` : '';
  const cached = imgMode ? view.imgCache.get(imgKey) : null;
  const rel = cached?.status === 'ready' ? cached.rel : (art.rel || '');
  const showZoom = imgMode || (showHtmlRender && htmlEntry?.status === 'ready' && Boolean(htmlEntry.rel));
  const zoom = view.viewerZoom || 1;
  const bMemo = view._avBodyMemo;
  const bodyText = richMedia ? '' : (bMemo && bMemo.name === name && bMemo.raw === view.artifactContent && bMemo.html === htmlMode ? bMemo.val : (view._avBodyMemo = { name, raw: view.artifactContent, html: htmlMode, val: formatArtifactBodyText(name, view.artifactContent, htmlMode) }).val);
  let bodyCap = isSidebar ? 8000 : 36000;
  if (isSidebar && bodyText.length > 2400 && view._avWarmKey !== `${path}|${bodyText.length}`) {
    bodyCap = 2400;
    const wk = `${path}|${bodyText.length}`;
    if (view._avWarmingKey !== wk && cx?.timer?.after) { view._avWarmingKey = wk; cx.timer.after(16, (ncx) => { if (view._avWarmingKey === wk) { view._avWarmKey = wk; ncx?.notify?.(); } }); }
  }
  const bodyClipped = bodyText.length > bodyCap;
  const renderBodyText = bodyClipped ? `${bodyText.slice(0, bodyCap).trimEnd()}\n\n… *(긴 문서 ${bodyText.length.toLocaleString()}자 중 앞 ${bodyCap.toLocaleString()}자만 표시 · ${isSidebar ? '확대 버튼으로 메인 패널에서' : '복사로'} 전체 확인)*` : bodyText;
  const artIcon = mediaIconName(art);
  const mdId = `artifact-md-${isSidebar ? 'sb' : 'md'}-${fnvHash(path || name)}`;
  const scrollId = isSidebar ? 'av-sb-scroll' : 'av-md-scroll';
  const emptyMsg = isSidebar && listBundle.loading
    ? '현재 세션의 아티팩트를 불러오는 중…'
    : (isSidebar && listBundle.address && listItems.length === 0
      ? '이 세션에 저장된 아티팩트나 이미지가 없습니다.'
      : '목록이나 채팅의 아티팩트/이미지를 클릭하면 여기서 바로 볼 수 있습니다.');

  const cpHdrId = isSidebar ? 'av-sb-copy-path' : 'av-md-copy-path';
  const copied = view.copiedId === cpHdrId;
  const matchedListItem = path ? listItems.find((it) => it.path === path) : null;
  const reviewSession = resolveReviewSessionAddr(art.session ? art : matchedListItem, listBundle, shared(TARGET_KEY));
  const canApprove = Boolean(path) && !imgMode && !richMedia && Boolean(reviewSession);
  if (art.openReview && !view._artReviewOpenedFor || (art.openReview && view._artReviewOpenedFor !== path)) {
    view._artReviewOpenedFor = path;
    view.artReviewOpen = true;
  }
  view._artReviewCtx = canApprove ? { session: reviewSession, name, path } : null;
  if (canApprove && view.artReviewOpen && !view.artifactReviewInput && view._renderCx?.timer?.after && !view._artReviewInitQueued) {
    view._artReviewInitQueued = true;
    view._renderCx.timer.after(0, (ncx) => { view._artReviewInitQueued = false; ensureReviewInput(view); ncx?.notify?.(); });
  }
  const reviewInput = canApprove && view.artReviewOpen ? (view.artifactReviewInput || null) : null;
  const reviewStatus = canApprove ? getArtifactReviewStatus(reviewSession, path, shared, art.mtime || matchedListItem?.mtime || 0) : null;
  const onReview = (mode) => (_ev, nextCx) => {
    if (mode === 'review-toggle') {
      view.artReviewOpen = !view.artReviewOpen;
      if (view.artReviewOpen) ensureReviewInput(view).focus?.();
      nextCx.notify();
      return;
    }
    if (mode === 'review') ensureReviewInput(view);
    dispatchViewerReview({ view, session: reviewSession, name, path, mode, cx: nextCx, mtime: art.mtime || matchedListItem?.mtime || 0 });
  };

  const htmlTools = htmlMode ? buildHtmlToolbarItems({
    idPrefix: isSidebar ? 'av-sb' : 'av-md', view, art, artMachine, htmlContent: view.artifactContent || '', t, compact: isSidebar, appHome, exec, homeDir, checking,
  }) : [];
  const cpBodyId = isSidebar ? 'av-sb-copy-body' : 'av-md-copy-body', bodyCopied = view.copiedId === cpBodyId;
  const actionEls = [
    ...htmlTools,
    canApprove ? toolBtn(isSidebar ? 'av-sb-approve' : 'av-md-approve', 'check', reviewStatus === 'approved' ? '승인됨' : '승인', reviewStatus === 'approved', t, onReview('approve'), reviewStatus === 'approved' ? sem.done : null) : null,
    canApprove ? toolBtn(isSidebar ? 'av-sb-review' : 'av-md-review', 'pencil', '리뷰', Boolean(view.artReviewOpen), t, onReview('review-toggle')) : null,
    canApprove ? toolBtn(isSidebar ? 'av-sb-reject' : 'av-md-reject', 'x', reviewStatus === 'rejected' ? '거절됨' : '거절', reviewStatus === 'rejected', t, onReview('reject'), sem.blocked) : null,
    imgMode && rel ? toolBtn(isSidebar ? 'av-sb-markup' : 'av-md-markup', 'pencil', isSidebar ? '' : '마크업', false, t, (_e, nextCx) => openMediaStudio(view, nextCx, { path, machine: artMachine, kind: 'image' }), t.accent) : null,
    imgMode && rel ? toolBtn(cpBodyId, bodyCopied ? 'check' : 'image', isSidebar ? '' : (bodyCopied ? '복사됨' : '이미지 복사'), bodyCopied, t, (_e, nextCx) => copyImageToClipboard(view, cpBodyId, { rel, src: path }, nextCx, { appHome, exec, notify, checking }), bodyCopied ? sem.done : t.accent) : null,
    !imgMode && !richMedia && view.artifactContent ? toolBtn(cpBodyId, bodyCopied ? 'check' : 'file-text', isSidebar ? '' : (bodyCopied ? '복사됨' : '내용 복사'), bodyCopied, t, (_e, nextCx) => copyTextToClipboard(view, cpBodyId, String(view.artifactContent || ''), nextCx, { notify, toastTitle: '텍스트 내용 복사됨' }), bodyCopied ? sem.done : t.accent) : null,
    path ? toolBtn(cpHdrId, copied ? 'check' : 'copy', isSidebar ? '' : (copied ? '복사됨' : '주소 복사'), copied, t, (_e, nextCx) => copyArtifactAddress(view, cpHdrId, path, nextCx, notify), copied ? sem.done : t.muted) : null,
    showZoom ? toolBtn('av-zm', 'minus', '', false, t, (_e, nextCx) => { view.viewerZoom = Math.max(0.25, Math.round((zoom - 0.25) * 100) / 100); nextCx.notify(); }) : null,
    showZoom ? div().px(3).text_size(10).font_semibold().text_color(t.muted).child(`${Math.round(zoom * 100)}%`) : null,
    showZoom ? toolBtn('av-zp', 'plus', '', false, t, (_e, nextCx) => { view.viewerZoom = Math.min(4, Math.round((zoom + 0.25) * 100) / 100); nextCx.notify(); }) : null,
    isSidebar && path ? toolBtn('av-popout', 'maximize', '', false, t, () => view.openArtifactViewer({ ...art, rel: rel || art.rel || '', session: reviewSession, machine: artMachine })) : null,
    !isSidebar && path ? toolBtn('av-dock', 'panel-right', '사이드바', false, t, () => {
      setShared(ARTIFACT_KEY, { path, name, kind: art.kind || '', session: reviewSession, machine: artMachine, rel: rel || '', pinned: true });
      if (overlayId) closeOverlay(overlayId);
      openRightPanel('artifacts', { shared, setShared, run, openOverlay, closeOverlay, layout });
    }) : null,
    path && !imgMode && !richMedia ? reloadBtn('av-reload', Boolean(view.artifactLoading || htmlEntry?.status === 'loading'), t, (_e, nextCx) => {
      view.loadArtifact(nextCx, { ...art, machine: artMachine }, true);
      if (htmlRenderMode) ensureHtmlPreview(view, { ...art, machine: artMachine }, { appHome, exec, cx: nextCx, viewport: htmlVp, htmlContent: view.artifactContent || '', force: true, checking, homeDir });
    }) : null,
  ].filter(Boolean);

  const reviewBar = canApprove
    ? renderArtifactReviewBar({ idPrefix: isSidebar ? 'av-sb' : 'av-md', view, t, session: reviewSession, name, path, reviewInput })
    : null;

  const sidebarHeader = v_flex().w_full().min_w(0).flex_shrink(0).bg(t.chrome).border_b(1).border_color(t.border)
    .child(h_flex().w_full().min_w(0).px(10).py(6).gap(6).items_center()
      .child(uiIcon(artIcon, 13, (imgMode || htmlMode) ? t.accent : t.muted))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().w_full().min_w(0).gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_semibold().text_color(t.foreground).child(name))
          .when(Boolean(matchedListItem?.ownerName || listBundle.address), (e) => e.child(badge(matchedListItem?.ownerName || listBundle.label || listBundle.address, t, true))))
        .child(div().id(`${cpHdrId}-sub`).text_size(9.5).text_color(sem.subtleText).truncate()
          .when(Boolean(path), (el) => el.cursor_pointer().hover((st) => st.text_color(t.accent))
            .on_click((_e, nextCx) => copyArtifactAddress(view, cpHdrId, path, nextCx, notify)))
          .child(path || (listBundle.folder || '사이드바 아티팩트')))))
    .when(actionEls.length > 0, (e) => e.child(
      h_flex().w_full().min_w(0).min_h(34).px(10).py(4).gap(4).items_center().flex_wrap()
        .bg(alpha(t.surface, 0.7)).border_t(1).border_color(alpha(t.border, 0.6))
        .children(actionEls)
    ));

  const nat = imgMode && rel ? (ensureArtImgSize(view, rel, cx, { appHome, exec, readTextFile, checking }) || { w: 1200, h: 800 }) : { w: 1200, h: 800 };
  const boxW = isSidebar ? Math.max(180, Math.round((view.rightSidebarWidth || 420) - 44)) : 780;
  const maxH = isSidebar ? Math.max(180, Math.round(boxW * 1.15)) : 520;
  const fitScale = Math.min(boxW / nat.w, maxH / nat.h, 1);
  const drawW = Math.max(64, Math.round(nat.w * fitScale * zoom));
  const drawH = Math.max(48, Math.round(nat.h * fitScale * zoom));
  const mdSelCtx = { view, msgKey: mdId, machine: artMachine, availW: boxW };

  const filteredSidebar = listMemo ? listMemo.filtered : [];

  return v_flex().size_full().bg(t.popover).text_color(t.foreground).overflow_hidden()
    .when(isSidebar && Boolean(view.artifactSidebarFocus), (e) => e.track_focus(view.artifactSidebarFocus)
      .on_mouse_down('left', () => { if (!view.artReviewOpen) view.artifactSidebarFocus?.focus?.(); })
      .on_key_down((ev, nextCx) => handleSidebarArtifactKey({
        ev, view, filteredItems: filteredSidebar, currentPath: path, currentArt: art,
        rel, reviewSession, artMachine, listBundle, listMachine, nextCx, shared, setShared, run,
      })))
    .when(!isSidebar, (e) => e.border(1).border_color(t.border)
      .on_key_down((ev, nextCx) => { if (String(ev.key || '').toLowerCase() === 'escape') { if (overlayId) closeOverlay(overlayId); nextCx.stop_propagation(); } }))
    .child(isSidebar
      ? sidebarHeader
      : modalHeader(t, { id: 'av-md-hdr', iconName: artIcon, title: name, subtitle: path, actions: actionEls, closeId: 'av-close', onClose: () => { if (overlayId) closeOverlay(overlayId); } }))
    .when(Boolean(reviewBar), (e) => e.child(reviewBar))
    .when(isSidebar && listItems.length > 0, (e) => {
      const visibleList = filteredSidebar.length > 36 ? filteredSidebar.slice(0, 36) : filteredSidebar;
      const moreCount = Math.max(0, filteredSidebar.length - visibleList.length);
      const listH = visibleList.length === 0 ? 44 : Math.min(188, visibleList.length * 30 + 12);
      return e.child(v_flex().id('av-list-scroll')
        .when(Boolean(view.artifactListScroll), (x) => x.track_scroll(view.artifactListScroll))
        .h(listH).flex_shrink(0).overflow_y_scrollbar().px(10).py(6).gap(3)
        .border_b(1).border_color(alpha(t.border, 0.8)).bg(alpha(t.chrome, 0.7))
        .when(visibleList.length === 0, (x) => x.child(div().px(6).py(6).text_size(11).text_color(sem.subtleText).child('일치하는 아티팩트가 없습니다.')))
        .children(visibleList.map((item, idx) => {
          const active = item.path === path, ik = mediaKindOf(item), itemCopied = view.copiedId === `av-li-cp-${idx}`;
          const tsText = formatArtifactTimestamp(item);
          return h_flex().id(`av-li-${idx}`).h(27).flex_shrink(0).px(8).gap(6).items_center().rounded(6).cursor_pointer()
            .bg(active ? t.selected : '#00000000').border(1).border_color(active ? t.accent : '#00000000')
            .hover((st) => st.bg(active ? t.selected : t.hover))
            .on_mouse_down('left', (ev, nextCx) => {
              nextCx.stop_propagation();
              selectSidebarArtifactItem({
                view, item, listBundle, listMachine, currentPath: path, nextCx,
                openInMain: (ev?.click_count || 1) >= 2, shared, setShared, run,
              });
            })
            .child(uiIcon(mediaIconName(item), 11.5, ik !== 'doc' ? t.accent : t.muted))
            .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(active ? t.foreground : t.muted).child(item.name))
            .when(Boolean(tsText), (x) => x.child(div().flex_shrink(0).text_size(9.5).text_color(sem.subtleText).child(tsText)))
            .when(Boolean(item.ownerName), (x) => x.child(badge(item.ownerName, t, false)))
            .child(h_flex().id(`av-li-cp-${idx}`).size(20).rounded(4).items_center().justify_center().cursor_pointer()
              .hover((st) => st.bg(t.selected))
              .on_click((_ev, nextCx) => { nextCx.stop_propagation(); copyArtifactAddress(view, `av-li-cp-${idx}`, item.path, nextCx, notify); })
              .child(uiIcon(itemCopied ? 'check' : 'copy', 10.5, itemCopied ? sem.done : sem.subtleText)))
            .child(badge(mediaBadgeLabel(item), t, active));
        }))
        .when(moreCount > 0, (x) => x.child(div().px(8).py(3).text_size(10).text_color(sem.subtleText).child(`외 ${moreCount}개 항목 · 검색으로 필터링`))));
    })
    .child(v_flex().id(scrollId).track_scroll(view.artifactScroll).flex_1().min_w(0).min_h(0).w_full().overflow_y_scrollbar().p(14).bg(t.background)
      .when(!path, (e) => e.child(div().text_size(12).text_color(sem.subtleText).child(emptyMsg)))
      .when(richMedia, (e) => e.child(renderMediaArtifactCard({
        idPrefix: isSidebar ? 'av-sb' : 'av-md', view, art, artMachine, t, cx, isSidebar, boxW,
        onOpenFull: isSidebar ? () => view.openArtifactViewer({ ...art, rel: rel || art.rel || '', session: reviewSession, machine: artMachine }) : null,
      })))
      .when(imgMode && Boolean(rel), (e) => e.child(
        v_flex().id('av-img-open').w_full().min_w(0).gap(6).p(8).rounded(8).cursor_pointer()
          .bg(t.surface).border(1).border_color(t.border).hover((st) => st.border_color(t.accent))
          .on_click(() => view.openArtifactViewer({ ...art, rel, session: reviewSession, machine: artMachine }))
          .child(div().id('av-img-wrap').w_full().min_w(0).overflow_x_scroll().flex().items_center().justify_center().child(image(rel).w(drawW).h(drawH).rounded(4)))
          .child(div().text_size(10).text_color(sem.subtleText).text_center().child('클릭하여 메인 패널 뎁스로 크게 보기'))
      ))
      .when(imgMode && !rel, (e) => e.child(h_flex().gap(6).items_center()
        .when(cached?.status !== 'error', (x) => x.child(uiSpinner(12, t.accent)))
        .child(div().text_size(12).text_color(cached?.status === 'error' ? sem.blocked : t.muted)
          .child(cached?.status === 'error' ? '이미지를 불러오지 못했습니다.' : '이미지 로딩 중…'))))
      .when(showHtmlRender, (e) => e.child(renderHtmlPreviewBody({
        idPrefix: isSidebar ? 'av-sb' : 'av-md', view, entry: htmlEntry, viewport: htmlVp, bodyText, t, boxW, maxH, zoom, isSidebar,
        onOpenFull: () => view.openArtifactViewer({ ...art, rel: htmlEntry?.rel || '', session: reviewSession, machine: artMachine }),
        onOpenBrowser: (nextCx) => openHtmlInBrowser(path, nextCx, { appHome, machine: artMachine, htmlContent: view.artifactContent || '', homeDir, exec }),
        renderSource: () => v_flex().w_full().min_w(0).overflow_hidden().child(renderMarkdownBlocks(mdId, renderBodyText, t, mdSelCtx)),
      })))
      .when(Boolean(path) && !imgMode && !richMedia && !showHtmlRender && view.artifactLoading, (e) => e.child(h_flex().gap(6).items_center()
        .child(uiSpinner(12, t.accent))
        .child(div().text_size(12).text_color(t.muted).child('아티팩트를 불러오는 중…'))))
      .when(Boolean(path) && !imgMode && !richMedia && !showHtmlRender && Boolean(view.artifactError), (e) => e.child(div().text_size(12).text_color(sem.blocked).child(view.artifactError)))
      .when(Boolean(path) && !imgMode && !richMedia && !showHtmlRender && !view.artifactLoading && !view.artifactError && Boolean(renderBodyText), (e) => e.child(
        v_flex().w_full().min_w(0).overflow_hidden().child(renderMarkdownBlocks(mdId, renderBodyText, t, mdSelCtx))
      ))
      .when(Boolean(path) && !imgMode && !richMedia && !showHtmlRender && !view.artifactLoading && !view.artifactError && !bodyText, (e) => e.child(
        div().text_size(12).text_color(sem.subtleText).child('빈 파일입니다.')
      )));
};
