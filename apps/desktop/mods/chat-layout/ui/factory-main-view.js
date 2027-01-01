import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { run, setShared, shared } from 'herdr';
import { INSPECTOR_DATA_KEY, SIDEBAR_PANEL_KEY, wantsTerminalView } from '../lib/channels.js';
import { alpha } from '../lib/format.js';
import { getGlobalViewMode, tStr } from '../lib/settings-store.js';
import { invalidateWorkspaceDag, probeWorkspaceDags } from '../providers/tui-probes.js';
import { renderDagPanel } from './dag-panel.js';
import { uiIcon } from './primitives.js';
import { renderFullscreenEdgeHandles } from './remote-view-bar.js';

export const renderFactoryMainPanel = ({
  view,
  t,
  cx,
  target,
  onCloseMain,
  onToggleFullscreen,
  onToggleSidebar,
  onToggleRightPanel,
}) => {
  const insp = shared(INSPECTOR_DATA_KEY) || {
    address: target?.address || '',
    name: target?.name || '',
    provider: target?.provider || 'generic',
    cwd: target?.cwd || '',
    folder: target?.folder || '',
    machine: target?.machine || null,
  };
  const backToTerm = target ? wantsTerminalView(target, getGlobalViewMode()) : getGlobalViewMode() === 'terminal';

  return v_flex().id('feed-main-factory').relative().flex_1().w_full().min_w(0).min_h(0)
    .bg(t.background).text_color(t.foreground).overflow_hidden()
    .on_key_down((ev, ncx) => {
      if (String(ev.key || '').toLowerCase() === 'escape') {
        ncx.stop_propagation();
        if (view._mainPanelFull) onToggleFullscreen(ncx);
        else onCloseMain(ncx);
      }
    })
    .child(
      h_flex().id('feed-main-fac-hdr').h(38).px(12).gap(8).flex_shrink(0).items_center().bg(t.chrome).border_b(1).border_color(t.border)
        .child(
          h_flex().id('feed-main-fac-back').h(24).px(8).gap(4).rounded(6).items_center().cursor_pointer()
            .bg(t.raised).border(1).border_color(alpha(t.border, 0.8))
            .text_size(10.5).font_medium().text_color(t.foreground)
            .hover((s) => s.bg(t.hover).border_color(t.accent))
            .on_click((_e, ncx) => onCloseMain(ncx))
            .child(uiIcon('chevron-left', 11, t.foreground))
            .child(backToTerm ? '터미널' : '대화')
        )
        .child(uiIcon('sparkles', 13, t.accent))
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground)
          .child(`${tStr('rs.factory')} · ${insp.name || insp.folder || '실시간 파이프라인'}`))
        .child(
          h_flex().id('feed-main-fac-fs').tooltip(view._mainPanelFull ? '사이드바 복원 (Esc)' : '사이드바 숨기고 꽉찬 화면').h(24).px(8).gap(4).rounded(6).items_center().cursor_pointer()
            .bg(view._mainPanelFull ? alpha(t.accent, 0.18) : t.raised).border(1).border_color(view._mainPanelFull ? t.accent : alpha(t.border, 0.8))
            .text_size(10).font_semibold().text_color(view._mainPanelFull ? t.accent : t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground).border_color(t.accent))
            .on_click((_e, ncx) => onToggleFullscreen(ncx))
            .child(uiIcon('maximize', 11, view._mainPanelFull ? t.accent : t.muted))
            .child(view._mainPanelFull ? '원래 크기' : '전체 화면')
        )
        .child(
          h_flex().id('feed-main-fac-dock-side').tooltip('우측 사이드바로 축소').h(24).px(8).gap(4).rounded(6).items_center().cursor_pointer()
            .bg(t.raised).border(1).border_color(alpha(t.border, 0.8))
            .text_size(10).font_semibold().text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground).border_color(t.accent))
            .on_click((_e, ncx) => {
              onCloseMain(ncx);
              setShared(SIDEBAR_PANEL_KEY, 'dag');
              run('layout.show', { id: 'artifact-pane' });
              ncx?.notify?.();
            })
            .child(uiIcon('panel-right', 11, t.muted))
            .child('사이드바로')
        )
        .child(
          h_flex().id('feed-main-fac-close').tooltip('닫기 (Esc)').size(24).rounded(5).items_center().justify_center().cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, ncx) => onCloseMain(ncx))
            .child(uiIcon('x', 12, t.muted))
        )
    )
    .child(
      v_flex().id('feed-main-fac-scroll').flex_1().w_full().min_w(0).min_h(0).overflow_y_scrollbar()
        .child(renderDagPanel(view, insp, t, '', cx, {
          probeDags: probeWorkspaceDags,
          invalidateDag: invalidateWorkspaceDag,
          mainPanel: true,
        }))
    )
    .when(Boolean(view._mainPanelFull), (e) => e.children(renderFullscreenEdgeHandles({
      t,
      onToggleSidebar,
      onToggleRightPanel,
    })));
};
