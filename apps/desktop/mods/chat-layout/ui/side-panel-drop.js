import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { alpha, bareAddr, semanticTokens } from '../lib/format.js';
import { dot, uiIcon } from './primitives.js';
import { renderFullscreenEdgeHandles } from './remote-view-bar.js';

const fill = () => div().absolute().top(0).left(0).right(0).bottom(0);

export const renderFeedSideDropOverlay = ({ view, drag, t, onDock, onCancel }) => {
  if (!drag) return null;
  const hover = Boolean(view?._sideDropHover);
  const cancel = (_e, cx) => {
    cx.stop_propagation();
    if (view) view._sideDropHover = false;
    onCancel(cx);
  };
  const dock = (_e, cx) => {
    cx.stop_propagation();
    if (view) view._sideDropHover = false;
    onDock(drag, cx);
  };
  return fill().id('feed-side-drop-overlay')
    .bg(alpha(t.background || '#000000', 0.16))
    .on_mouse_down('right', cancel)
    .child(h_flex().size_full()
      .child(div().flex_1().h_full().min_w(0)
        .on_mouse_move((_e, cx) => { if (view?._sideDropHover) { view._sideDropHover = false; cx.notify(); } })
        .on_mouse_up('left', cancel))
      .child(v_flex().id('feed-side-drop-zone').w(320).max_w(360).h_full().p(12).flex_shrink(0).cursor_pointer()
        .on_mouse_move((_e, cx) => { if (view && !view._sideDropHover) { view._sideDropHover = true; cx.notify(); } })
        .on_mouse_down('left', dock)
        .on_mouse_up('left', dock)
        .child(v_flex().size_full().rounded(10).items_center().justify_center().gap(8).px(16)
          .bg(alpha(t.accent, hover ? 0.24 : 0.14))
          .border(2).border_color(hover ? t.accent : alpha(t.accent, 0.7))
          .child(h_flex().size(36).rounded(99).items_center().justify_center()
            .bg(alpha(t.accent, hover ? 0.28 : 0.18))
            .child(uiIcon('panel-right', 16, t.accent)))
          .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child('사이드 패널로 보기'))
          .when(Boolean(drag.label), (e) => e.child(
            div().max_w(240).truncate().px(8).py(2).rounded(5).bg(t.raised).border(1).border_color(alpha(t.accent, 0.5))
              .text_size(11).font_medium().text_color(t.foreground).child(drag.label)
          ))
          .child(div().text_size(10.5).text_color(t.muted).child('여기에 놓아 오른쪽 사이드 패널에 고정')))))
    .child(h_flex().id('feed-side-drop-cancel').tooltip('이동 취소').absolute().top(8).right(18).size(22).rounded(6)
      .items_center().justify_center().cursor_pointer()
      .bg(t.raised).border(1).border_color(t.border)
      .hover((s) => s.bg(t.hover).border_color(t.accent))
      .on_mouse_down('left', cancel).on_mouse_up('left', cancel)
      .child(uiIcon('x', 11, t.muted)));
};

export const renderHeaderSideDropPill = ({ drag, t, onDock, onCancel }) => {
  if (!drag) return null;
  const dock = (_e, cx) => { cx.stop_propagation(); onDock(drag, cx); };
  const cancel = (_e, cx) => { cx.stop_propagation(); onCancel(cx); };
  return h_flex().id('hdr-side-drop-wrap').gap(4).flex_shrink(0).items_center()
    .child(h_flex().id('hdr-side-drop-pill').tooltip('여기에 놓거나 클릭해 오른쪽 사이드 패널로 열기')
      .h(26).px(9).gap(5).flex_shrink(0).items_center().rounded(6).cursor_pointer()
      .bg(alpha(t.accent, 0.2)).border(1).border_color(t.accent)
      .text_size(10.5).font_semibold().text_color(t.foreground)
      .hover((st) => st.bg(t.accent).text_color(t.solid_foreground || '#ffffff'))
      .on_mouse_down('left', dock).on_mouse_up('left', dock).on_click(dock)
      .child(uiIcon('panel-right', 11.5, t.accent))
      .child('사이드 패널에 놓기'))
    .child(h_flex().id('hdr-side-drop-cancel').tooltip('드래그 취소').size(22).flex_shrink(0).rounded(5)
      .items_center().justify_center().cursor_pointer()
      .bg(t.raised).border(1).border_color(t.border).hover((st) => st.bg(t.hover))
      .on_mouse_down('left', cancel).on_mouse_up('left', cancel)
      .child(uiIcon('x', 10.5, t.muted)));
};

export const renderRightSidebarDropOverlay = ({ drag, t, onDock, onCancel }) => {
  if (!drag) return null;
  const dock = (_e, cx) => { cx.stop_propagation(); onDock(drag, cx); };
  const cancel = (_e, cx) => { cx.stop_propagation(); onCancel(cx); };
  return fill().id('rs-side-drop-overlay').p(10)
    .bg(alpha(t.background || '#000000', 0.72))
    .on_mouse_down('right', cancel)
    .on_mouse_down('left', dock)
    .on_mouse_up('left', dock)
    .child(v_flex().size_full().rounded(10).items_center().justify_center().gap(8).px(14).cursor_pointer()
      .bg(alpha(t.accent, 0.18)).border(2).border_color(t.accent)
      .child(uiIcon('panel-right', 18, t.accent))
      .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child('여기에 놓아 사이드 패널로 보기'))
      .when(Boolean(drag.label), (e) => e.child(
        div().max_w(260).truncate().px(8).py(2).rounded(5).bg(t.raised).border(1).border_color(alpha(t.accent, 0.55))
          .text_size(11).font_medium().text_color(t.foreground).child(drag.label)
      )))
    .child(h_flex().id('rs-side-drop-cancel').tooltip('이동 취소').absolute().top(14).right(14).size(22).rounded(6)
      .items_center().justify_center().cursor_pointer()
      .bg(t.raised).border(1).border_color(t.border).hover((s) => s.bg(t.hover))
      .on_mouse_down('left', cancel).on_mouse_up('left', cancel)
      .child(uiIcon('x', 11, t.muted)));
};

export const renderSidePanelSessionBar = ({ sideTab, status = 'idle', live = true, t, onModeChange, onFocusMain, onUndock }) => {
  if (!sideTab) return null;
  const sem = semanticTokens(t);
  const shortId = bareAddr(sideTab.address);
  const label = sideTab.label || shortId || 'Session';
  const mode = sideTab.isAgent === false ? 'terminal' : (sideTab.mode === 'terminal' ? 'terminal' : 'chat');
  const isTerm = mode === 'terminal';
  const nextMode = isTerm ? 'chat' : 'terminal';
  return h_flex().id('rs-side-session-bar').w_full().min_w(0).h(34).flex_shrink(0).px(10).gap(6).items_center()
    .bg(t.surface).border_b(1).border_color(alpha(t.border, 0.65))
    .child(dot(live ? status : 'idle', t, 6))
    .child(div().min_w(0).flex_1().truncate().text_size(11).font_semibold().text_color(t.foreground).child(label))
    .when(Boolean(shortId), (e) => e.child(div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(shortId)))
    .when(Boolean(sideTab.spaceName), (e) => e.child(
      div().max_w(72).truncate().flex_shrink(0).px(5).py(1).rounded(4).bg(t.raised)
        .text_size(9).text_color(t.muted).child(`#${sideTab.spaceName}`)
    ))
    .when(live && sideTab.isAgent !== false, (e) => e.child(
      h_flex().id('rs-sp-mode-toggle').tooltip(isTerm ? '채팅 모드로 전환' : '터미널 모드로 전환')
        .h(22).px(7).gap(3).rounded(5).flex_shrink(0).items_center().justify_center().cursor_pointer()
        .bg(t.background).border(1).border_color(alpha(t.border, 0.7))
        .text_size(9.5).font_semibold().text_color(t.foreground)
        .hover((st) => st.bg(t.hover).border_color(t.accent))
        .on_click((_e, cx) => { cx.stop_propagation(); onModeChange?.(nextMode, cx); })
        .child(uiIcon(isTerm ? 'message' : 'terminal', 10, t.muted))
        .child(isTerm ? 'Chat' : 'Term')
    ))
    .when(live && sideTab.isAgent === false, (e) => e.child(
      div().px(5).py(1).rounded(4).bg(t.raised).text_size(9).font_medium().text_color(t.muted).child('터미널')
    ))
    .when(!live, (e) => e.child(
      div().px(5).py(1).rounded(4).bg(alpha(sem.blocked, 0.15)).text_size(9).font_semibold().text_color(sem.blocked).child('종료됨')
    ))
    .when(live, (e) => e.child(
      h_flex().id('rs-sp-focus-main').tooltip('메인 화면으로 이동').size(22).rounded(5).flex_shrink(0)
        .items_center().justify_center().cursor_pointer().hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); onFocusMain?.(cx); })
        .child(uiIcon('corner-up-right', 11, t.muted))
    ))
    .child(h_flex().id('rs-sp-undock').tooltip('사이드 패널에서 빼기').size(22).rounded(5).flex_shrink(0)
      .items_center().justify_center().cursor_pointer().hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); onUndock?.(cx); })
      .child(uiIcon('x', 11, t.muted)));
};

export const renderSidePanelSessionShell = ({ sideTab, liveTerms, allAgents, sideSync, tabBar, sideDropOverlay, measureWidth, t, layout, run, shared, setShared, emitFeedPulse, switchSidePanelMode, undockSidePanelTab, TARGET_KEY }) => {
  const liveAg = allAgents.find((a) => a?.address === sideTab.address);
  const liveTm = liveTerms.find((tm) => tm?.address === sideTab.address);
  const status = liveAg?.status || (typeof liveTm?.status === 'string' ? liveTm.status : liveTm?.status?.state) || 'idle';
  const spDeps = { layout, run, shared, setShared };
  const subBar = renderSidePanelSessionBar({
    sideTab, status, live: sideSync.live, t,
    onModeChange: (m, nextCx) => switchSidePanelMode(m, { ...spDeps, cx: nextCx }),
    onFocusMain: (nextCx) => {
      setShared(TARGET_KEY, sideTab.address);
      if (sideTab.spaceId) run('space.select', { id: sideTab.spaceId });
      if (sideTab.tabId) run('tab.select', { id: sideTab.tabId });
      emitFeedPulse(sideTab.address, { focus: true });
      undockSidePanelTab({ ...spDeps, cx: nextCx, closePanel: false });
    },
    onUndock: (nextCx) => undockSidePanelTab({ ...spDeps, cx: nextCx, closePanel: false }),
  });
  return v_flex().relative().size_full().bg(t.background).text_color(t.foreground).border_l(1).border_color(alpha(t.border, 0.75)).overflow_hidden().on_size_change(measureWidth)
    .child(tabBar)
    .when(Boolean(subBar), (e) => e.child(subBar))
    .when(!sideSync.mounted, (e) => e.child(renderSidePanelEndedCard({ sideTab, t, onUndock: (nextCx) => undockSidePanelTab({ ...spDeps, cx: nextCx, closePanel: false }) })))
    .when(Boolean(sideDropOverlay), (e) => e.child(sideDropOverlay));
};

export const renderFeedRootShell = ({
  view, isSideFeed, t, hdrEl, titleEl, guestBarEl, callBanner, doriSubBar, depthArt,
  feedChildren, ansEl, composerEl, inspEl, sideDropEl, topHidden = false, onToggleSidebar = null, onToggleRightPanel = null, onResize, onMouseMove, onMouseUp, onDrop, onScrollSize, onWheel,
}) => {
  const fsMain = Boolean(depthArt && !isSideFeed && view?._mainPanelFull);
  const edgeHandles = (topHidden && !isSideFeed && !depthArt)
    ? renderFullscreenEdgeHandles({ t, onToggleSidebar, onToggleRightPanel })
    : [];
  return v_flex().id(isSideFeed ? 'side-feed-root' : 'feed-root').relative().size_full().bg(t.background).text_color(t.foreground).overflow_hidden()
    .on_size_change(onResize).on_mouse_move(onMouseMove).on_mouse_up('left', onMouseUp).on_drop(onDrop)
    .when(!fsMain && Boolean(hdrEl), (el) => el.child(hdrEl)).when(!fsMain && Boolean(titleEl), (el) => el.child(titleEl))
    .when(!fsMain && Boolean(guestBarEl), (el) => el.child(guestBarEl)).when(!fsMain && Boolean(callBanner), (el) => el.child(callBanner))
    .when(!fsMain && Boolean(doriSubBar), (el) => el.child(doriSubBar)).when(Boolean(depthArt), (el) => el.child(depthArt))
    .when(!depthArt, (el) => el
      .child(v_flex().id(isSideFeed ? 'side-feed-scroll' : 'feed-scroll').track_scroll(view.scroll)
        .on_size_change(onScrollSize)
        .flex_1().w_full().min_w(0).min_h(0).items_center().overflow_y_scrollbar()
        .px(isSideFeed ? 14 : 24).pt(isSideFeed ? 12 : 18).pb(isSideFeed ? 18 : 26).gap(isSideFeed ? 12 : 18)
        .on_scroll_wheel(onWheel)
        .children(feedChildren))
      .when(Boolean(ansEl), (x) => x.child(ansEl))
      .when(Boolean(composerEl), (x) => x.child(composerEl)))
    .when(!fsMain, (el) => el.child(inspEl))
    .when(edgeHandles.length > 0, (el) => el.children(edgeHandles))
    .when(Boolean(sideDropEl), (el) => el.child(sideDropEl));
};

export const renderSidePanelEndedCard = ({ sideTab, t, onUndock }) =>
  v_flex().flex_1().w_full().items_center().justify_center().gap(8).p(16).bg(t.background)
    .child(uiIcon('panel-right', 20, t.dim))
    .child(div().text_size(12).font_semibold().text_color(t.foreground).child(`${sideTab?.label || '세션'}이(가) 종료되었습니다.`))
    .child(div().text_size(10.5).text_color(t.muted).child('다른 탭을 드래그해 사이드 패널에 고정할 수 있습니다.'))
    .child(h_flex().id('rs-sp-ended-close').mt(4).h(26).px(10).rounded(6).items_center().justify_center().cursor_pointer()
      .bg(t.raised).border(1).border_color(t.border).text_size(11).font_medium().text_color(t.foreground)
      .hover((st) => st.bg(t.hover).border_color(t.accent))
      .on_click((_e, cx) => { cx.stop_propagation(); onUndock?.(cx); })
      .child('사이드 패널 비우기'));
