import { div } from 'gpui-kit';
import { InputState, h_flex, v_flex } from 'gpui-base';
import { closeOverlay, layout, openOverlay, run, setShared, shared } from 'herdr';
import { FEED_ARTIFACT_KEY, FEED_MAIN_VIEW_KEY, INSPECTOR_DATA_KEY, SIDEBAR_PANEL_KEY, findNode, wantsTerminalView } from '../lib/channels.js';
import { alpha } from '../lib/format.js';
import { RIGHT_DRAWER_KEY, closeRightPanel, getActiveDrawerOverlayId, toggleRightPanel } from '../lib/right-drawer.js';
import { getGlobalViewMode, tStr } from '../lib/settings-store.js';
import { findFeedAreaRootId } from '../lib/split-layout.js';
import { initBrowserInputs, renderBrowserPanel } from './browser-panel.js';
import { renderFactoryMainPanel } from './factory-main-view.js';
import { uiIcon } from './primitives.js';
import { renderFullscreenEdgeHandles } from './remote-view-bar.js';
import { initRemoteView, openRemoteViewOverlay, releaseRemoteView, renderRemoteView } from './remote-view.js';

const showFeedSurface = () => {
  const fid = findFeedAreaRootId(layout());
  run('layout.hide', { id: 'thread' });
  run('layout.show', { id: fid });
};

export const openMainBrowserView = ({ scopeMode = '' } = {}) => {
  setShared(FEED_ARTIFACT_KEY, null);
  setShared(FEED_MAIN_VIEW_KEY, { kind: 'browser', scopeMode: String(scopeMode || ''), seq: Date.now() });
  showFeedSurface();
};

export const openMainRemoteView = ({ machine = null, label = '' } = {}) => {
  const m = typeof machine === 'string' ? machine.trim() : '';
  if (!m || m === '__local__' || m === 'local') return;
  setShared(FEED_ARTIFACT_KEY, null);
  setShared(FEED_MAIN_VIEW_KEY, {
    kind: 'remote-view',
    machine: m,
    label: String(label || m),
    seq: Date.now(),
  });
  showFeedSurface();
};

export const toggleFullscreenPanel = (id, deps = {}) => {
  const layoutFn = deps.layout || layout;
  const runFn = deps.run || run;
  const sharedFn = deps.shared || shared;
  const setSharedFn = deps.setShared || setShared;
  const openOverlayFn = deps.openOverlay || openOverlay;
  const closeOverlayFn = deps.closeOverlay || closeOverlay;
  const toggleRpFn = deps.toggleRightPanel || toggleRightPanel;
  const panelDeps = { layout: layoutFn, run: runFn, shared: sharedFn, setShared: setSharedFn, openOverlay: openOverlayFn, closeOverlay: closeOverlayFn };
  if (id === 'sidebar') {
    const hidden = Boolean(findNode(layoutFn?.(), 'sidebar')?.hidden);
    runFn?.(hidden ? 'layout.show' : 'layout.hide', { id: 'sidebar' });
    return hidden ? 'shown' : 'hidden';
  }
  if (id === 'artifact-pane') return toggleRpFn(sharedFn?.(SIDEBAR_PANEL_KEY) || 'overview', panelDeps);
  return 'ignored';
};

export const ensureTopBarVisible = ({ view = null, layoutFn = layout, runFn = run, sharedFn = shared } = {}) => {
  if (view?._mainPanelFull || sharedFn?.(FEED_MAIN_VIEW_KEY)?.kind) return false;
  const topNode = findNode(layoutFn?.(), 'top');
  if (!topNode?.hidden) return false;
  runFn?.('layout.show', { id: 'top' });
  return true;
};

export const setMainPanelFullscreen = (view, on, cx = null) => {
  if (!view) return;
  const next = Boolean(on);
  const win = cx?.window || view._renderCx?.window || null;
  if (next) {
    if (!view._mainPanelFull) {
      const lt = layout();
      const wasOsFs = Boolean(win?.is_fullscreen?.());
      view._mainPanelPreFs = {
        topHidden: false,
        sbHidden: Boolean(findNode(lt, 'sidebar')?.hidden),
        artHidden: Boolean(findNode(lt, 'artifact-pane')?.hidden),
        wasOsFs,
      };
      view._mainPanelFull = true;
      if (!wasOsFs && typeof win?.toggle_fullscreen === 'function') {
        try { win.toggle_fullscreen(); } catch {}
      }
      run('layout.hide', { id: 'top' });
      run('layout.hide', { id: 'sidebar' });
      run('layout.hide', { id: 'artifact-pane' });
    }
  } else if (view._mainPanelFull) {
    view._mainPanelFull = false;
    const pre = view._mainPanelPreFs || {};
    view._mainPanelPreFs = null;
    run('layout.show', { id: 'top' });
    run(pre.sbHidden ? 'layout.hide' : 'layout.show', { id: 'sidebar' });
    const panelDeps = { shared, setShared, run, closeOverlay, layout };
    if (!pre.artHidden) {
      const ovId = getActiveDrawerOverlayId(shared);
      if (ovId) { setShared(RIGHT_DRAWER_KEY, null); closeOverlay(ovId); }
      run('layout.show', { id: 'artifact-pane' });
    } else {
      closeRightPanel(panelDeps);
    }
    if (!pre.wasOsFs && win?.is_fullscreen?.() && typeof win?.toggle_fullscreen === 'function') {
      try { win.toggle_fullscreen(); } catch {}
    }
  }
  cx?.notify?.();
};

export const closeMainPanelView = (view, cx, target = null) => {
  setMainPanelFullscreen(view, false, null);
  if (view?._mainRvActive) {
    releaseRemoteView(view);
    view._mainRvActive = false;
    view._mainRvSeq = 0;
  }
  setShared(FEED_MAIN_VIEW_KEY, null);
  const tgt = target || view?.ownTarget?.() || null;
  if (tgt ? wantsTerminalView(tgt, getGlobalViewMode()) : getGlobalViewMode() === 'terminal') {
    run('layout.hide', { id: findFeedAreaRootId(layout()) });
    run('layout.show', { id: 'thread' });
    if (tgt?.address) run('pane.focus', { terminal: tgt.address });
  }
  cx?.notify?.();
};

export const renderFeedMainPanel = (ctx) => {
  const { view, t, cx, target } = ctx;
  const mv = shared(FEED_MAIN_VIEW_KEY);
  if (!mv?.kind) {
    if (view?._mainPanelFull) setMainPanelFullscreen(view, false, null);
    if (!view?._topHealQueued && findNode(layout(), 'top')?.hidden && cx?.timer?.after) {
      view._topHealQueued = true;
      cx.timer.after(0, () => { view._topHealQueued = false; ensureTopBarVisible({ view }); });
    }
    if (view?._mainRvActive) {
      releaseRemoteView(view);
      view._mainRvActive = false;
      view._mainRvSeq = 0;
    }
    return null;
  }

  if (mv.kind === 'browser') {
    if (view?._mainRvActive) {
      releaseRemoteView(view);
      view._mainRvActive = false;
      view._mainRvSeq = 0;
    }
    if ((!view.browserUrlInput || !view.browserTypeInput) && cx?.timer?.after && !view._brInputInitQueued) {
      view._brInputInitQueued = true;
      cx.timer.after(0, (ncx) => { view._brInputInitQueued = false; initBrowserInputs(view, InputState); ncx?.notify?.(); });
    }
    if (mv.scopeMode && view._mainBrSeq !== mv.seq && view.browserState) {
      view._mainBrSeq = mv.seq;
      view.browserState.scopeMode = mv.scopeMode;
    }
    const insp = shared(INSPECTOR_DATA_KEY) || {
      address: target?.address || '',
      isDori: Boolean(target?.isDori),
      spaceName: target?.spaceName || '',
      cwd: target?.cwd || '',
      machine: target?.machine || null,
    };
    const backToTerm = target ? wantsTerminalView(target, getGlobalViewMode()) : getGlobalViewMode() === 'terminal';
    return v_flex().id('feed-main-browser').relative().flex_1().w_full().min_w(0).min_h(0).bg(t.background).text_color(t.foreground).overflow_hidden()
      .on_key_down((ev, ncx) => {
        if (String(ev.key || '').toLowerCase() === 'escape') {
          ncx.stop_propagation();
          if (view._mainPanelFull) setMainPanelFullscreen(view, false, ncx);
          else closeMainPanelView(view, ncx, target);
        }
      })
      .child(
        h_flex().id('feed-main-br-hdr').h(38).px(12).gap(8).flex_shrink(0).items_center().bg(t.chrome).border_b(1).border_color(t.border)
          .child(
            h_flex().id('feed-main-br-back').h(24).px(8).gap(4).rounded(6).items_center().cursor_pointer()
              .bg(t.raised).border(1).border_color(alpha(t.border, 0.8))
              .text_size(10.5).font_medium().text_color(t.foreground)
              .hover((s) => s.bg(t.hover).border_color(t.accent))
              .on_click((_e, ncx) => closeMainPanelView(view, ncx, target))
              .child(uiIcon('chevron-left', 11, t.foreground))
              .child(backToTerm ? '터미널' : '대화')
          )
          .child(uiIcon('globe', 13, t.accent))
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground)
            .child(view.browserState?.title ? `${tStr('rs.browser')} · ${view.browserState.title}` : tStr('rs.browser')))
          .child(
            h_flex().id('feed-main-br-fs').tooltip(view._mainPanelFull ? '사이드바 복원 (Esc)' : '사이드바 숨기고 꽉찬 화면').h(24).px(8).gap(4).rounded(6).items_center().cursor_pointer()
              .bg(view._mainPanelFull ? alpha(t.accent, 0.18) : t.raised).border(1).border_color(view._mainPanelFull ? t.accent : alpha(t.border, 0.8))
              .text_size(10).font_semibold().text_color(view._mainPanelFull ? t.accent : t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground).border_color(t.accent))
              .on_click((_e, ncx) => setMainPanelFullscreen(view, !view._mainPanelFull, ncx))
              .child(uiIcon('maximize', 11, view._mainPanelFull ? t.accent : t.muted))
              .child(view._mainPanelFull ? '원래 크기' : '전체 화면')
          )
          .child(
            h_flex().id('feed-main-br-dock-side').tooltip('우측 사이드바로 축소').h(24).px(8).gap(4).rounded(6).items_center().cursor_pointer()
              .bg(t.raised).border(1).border_color(alpha(t.border, 0.8))
              .text_size(10).font_semibold().text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground).border_color(t.accent))
              .on_click((_e, ncx) => {
                closeMainPanelView(view, ncx, target);
                setShared(SIDEBAR_PANEL_KEY, 'browser');
                run('layout.show', { id: 'artifact-pane' });
                ncx?.notify?.();
              })
              .child(uiIcon('panel-right', 11, t.muted))
              .child('사이드바로')
          )
          .child(
            h_flex().id('feed-main-br-close').tooltip('닫기 (Esc)').size(24).rounded(5).items_center().justify_center().cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, ncx) => closeMainPanelView(view, ncx, target))
              .child(uiIcon('x', 12, t.muted))
          )
      )
      .child(renderBrowserPanel(view, insp, t, '', cx, { mainPanel: true }))
      .when(Boolean(view._mainPanelFull), (e) => e.children(renderFullscreenEdgeHandles({
        t,
        onToggleSidebar: (ncx) => { toggleFullscreenPanel('sidebar'); ncx?.notify?.(); },
        onToggleRightPanel: (ncx) => { toggleFullscreenPanel('artifact-pane'); ncx?.notify?.(); },
      })));
  }

  if (mv.kind === 'factory') {
    if (view?._mainRvActive) { releaseRemoteView(view); view._mainRvActive = false; view._mainRvSeq = 0; }
    return renderFactoryMainPanel({ view, t, cx, target, feedCtx: ctx, onCloseMain: (ncx) => closeMainPanelView(view, ncx, target), onToggleFullscreen: (ncx) => setMainPanelFullscreen(view, !view._mainPanelFull, ncx), onToggleSidebar: (ncx) => { toggleFullscreenPanel('sidebar'); ncx?.notify?.(); }, onToggleRightPanel: (ncx) => { toggleFullscreenPanel('artifact-pane'); ncx?.notify?.(); } });
  }

  if (mv.kind === 'remote-view') {
    const wantKey = `${mv.machine || '__local__'}|${mv.seq || 0}`;
    if (!view._mainRvActive || view._mainRvSeq !== wantKey) {
      if (view._mainRvActive) releaseRemoteView(view);
      view._mainRvActive = true;
      view._mainRvSeq = wantKey;
      initRemoteView(view, cx, { machine: mv.machine || null, label: mv.label || mv.machine || 'This machine' }, { fromRender: true });
    }
    return v_flex().id('feed-main-rv').flex_1().w_full().min_w(0).min_h(0).overflow_hidden()
      .child(renderRemoteView({
        view,
        t,
        mainPanel: true,
        isFullscreen: Boolean(view._mainPanelFull),
        onToggleFullscreen: (ncx) => setMainPanelFullscreen(view, !view._mainPanelFull, ncx),
        onToggleSidebar: (ncx) => { toggleFullscreenPanel('sidebar'); ncx?.notify?.(); },
        onToggleRightPanel: (ncx) => { toggleFullscreenPanel('artifact-pane'); ncx?.notify?.(); },
        onCloseMain: (ncx) => closeMainPanelView(view, ncx, target),
        onPopOut: (ncx) => {
          const m = view.rvMachine, lbl = view.rvLabel;
          closeMainPanelView(view, ncx, target);
          openRemoteViewOverlay({ machine: m, label: lbl });
        },
      }));
  }

  return null;
};
