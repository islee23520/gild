import { div } from 'gpui-kit';
import { InputState, h_flex, v_flex } from 'gpui-base';
import { layout, run, setShared, shared } from 'herdr';
import { FEED_ARTIFACT_KEY, FEED_MAIN_VIEW_KEY, INSPECTOR_DATA_KEY, SIDEBAR_PANEL_KEY, wantsTerminalView } from '../lib/channels.js';
import { alpha } from '../lib/format.js';
import { getGlobalViewMode, tStr } from '../lib/settings-store.js';
import { findFeedAreaRootId } from '../lib/split-layout.js';
import { initBrowserInputs, renderBrowserPanel } from './browser-panel.js';
import { uiIcon } from './primitives.js';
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
  setShared(FEED_ARTIFACT_KEY, null);
  setShared(FEED_MAIN_VIEW_KEY, {
    kind: 'remote-view',
    machine: machine || null,
    label: String(label || machine || 'This machine'),
    seq: Date.now(),
  });
  showFeedSurface();
};

export const closeMainPanelView = (view, cx, target = null) => {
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
    initBrowserInputs(view, InputState);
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
    return v_flex().id('feed-main-browser').flex_1().w_full().min_w(0).min_h(0).bg(t.background).text_color(t.foreground).overflow_hidden()
      .on_key_down((ev, ncx) => {
        if (String(ev.key || '').toLowerCase() === 'escape') {
          ncx.stop_propagation();
          closeMainPanelView(view, ncx, target);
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
            h_flex().id('feed-main-br-dock-side').tooltip('우측 사이드바로 축소').h(24).px(8).gap(4).rounded(6).items_center().cursor_pointer()
              .bg(t.raised).border(1).border_color(alpha(t.border, 0.8))
              .text_size(10).font_semibold().text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground).border_color(t.accent))
              .on_click((_e, ncx) => {
                setShared(SIDEBAR_PANEL_KEY, 'browser');
                run('layout.show', { id: 'artifact-pane' });
                closeMainPanelView(view, ncx, target);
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
      .child(renderBrowserPanel(view, insp, t, '', cx, { mainPanel: true }));
  }

  if (mv.kind === 'remote-view') {
    const wantKey = `${mv.machine || '__local__'}|${mv.seq || 0}`;
    if (!view._mainRvActive || view._mainRvSeq !== wantKey) {
      if (view._mainRvActive) releaseRemoteView(view);
      view._mainRvActive = true;
      view._mainRvSeq = wantKey;
      initRemoteView(view, cx, { machine: mv.machine || null, label: mv.label || mv.machine || 'This machine' });
    }
    return v_flex().id('feed-main-rv').flex_1().w_full().min_w(0).min_h(0).overflow_hidden()
      .child(renderRemoteView({
        view,
        t,
        mainPanel: true,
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
