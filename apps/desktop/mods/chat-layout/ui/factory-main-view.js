import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { run, setShared, shared } from 'herdr';
import { INSPECTOR_DATA_KEY, SIDEBAR_PANEL_KEY, wantsTerminalView } from '../lib/channels.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { getGlobalViewMode, tStr } from '../lib/settings-store.js';
import { invalidateWorkspaceDag, probeWorkspaceDags } from '../providers/tui-probes.js';
import { renderAnswerCard, shouldRenderComposer } from './answer-card.js';
import { renderComposer } from './composer.js';
import { renderDagPanel } from './dag-panel.js';
import { renderPlanStrip } from './plan-strip.js';
import { badge, uiIcon } from './primitives.js';
import { renderFullscreenEdgeHandles } from './remote-view-bar.js';

const renderLiveResultStrip = (feedCtx, target, t) => {
  const sem = semanticTokens(t);
  const turns = Array.isArray(feedCtx?.turns) ? feedCtx.turns : [];
  const recent = turns.filter((item) => item && String(item.text || '').trim()).slice(-2);
  const isWorking = target?.status === 'working';
  const senderLabel = target?.name || 'Agent';

  return v_flex().id('feed-main-fac-result').w_full().min_w(0).max_h(120).overflow_y_scrollbar()
    .px(12).py(7).gap(5).bg(alpha(t.surface, 0.92)).border_b(1).border_color(alpha(t.border, 0.75))
    .child(h_flex().w_full().gap(6).items_center()
      .child(uiIcon('message', 10.5, isWorking ? sem.working : sem.done))
      .child(div().text_size(9.5).font_semibold().text_color(t.muted).child('최신 결과 · 대화'))
      .when(isWorking, (e) => e.child(badge('응답 중', t, true)))
      .child(div().flex_1())
      .when(turns.length > 0, (e) => e.child(div().text_size(9).text_color(t.dim).child(`${turns.length} turns`))))
    .when(recent.length === 0, (e) => e.child(
      div().text_size(10.5).text_color(t.muted).child(`${senderLabel}의 최신 응답이 이곳에 실시간 표시됩니다.`)
    ))
    .children(recent.map((turn, idx) => {
      const isUser = turn.role === 'user';
      const txt = String(turn.text || '').trim();
      const body = txt.length > 360 ? `${txt.slice(0, 360)}…` : txt;
      return h_flex().id(`fac-res-turn-${idx}`).w_full().min_w(0).gap(6).items_start()
        .child(div().flex_shrink(0).px(5).py(1).rounded(4)
          .bg(isUser ? alpha(t.foreground, 0.08) : alpha(sem.done, 0.14))
          .text_size(8.5).font_semibold().text_color(isUser ? t.muted : sem.done)
          .child(isUser ? 'You' : senderLabel.slice(0, 12)))
        .child(div().flex_1().min_w(0).text_size(10.5).text_color(isUser ? t.muted : t.foreground).child(body));
    }));
};

export const renderFactoryMainPanel = ({
  view,
  t,
  cx,
  target,
  feedCtx = null,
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
  const ioOpen = view.factoryIoOpen !== false;
  const planStripEl = feedCtx ? renderPlanStrip(feedCtx) : null;
  const ansEl = ioOpen && feedCtx?.pendingPrompt ? renderAnswerCard(feedCtx) : null;
  const composerEl = ioOpen && feedCtx && shouldRenderComposer(feedCtx.pendingPrompt, view.answerDrafts?.get?.(target?.address), view)
    ? renderComposer(feedCtx)
    : null;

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
      h_flex().id('feed-main-fac-hdr').h(42).px(14).gap(6).flex_shrink(0).items_center().bg(t.chrome).border_b(1).border_color(alpha(t.border, 0.55))
        .child(
          h_flex().id('feed-main-fac-back').h(26).px(8).gap(4).rounded(6).items_center().cursor_pointer()
            .text_size(11).font_medium().text_color(t.muted)
            .hover((s) => s.bg(alpha(t.foreground, 0.07)).text_color(t.foreground))
            .on_click((_e, ncx) => onCloseMain(ncx))
            .child(uiIcon('chevron-left', 11, t.muted))
            .child(backToTerm ? '터미널' : '대화')
        )
        .child(div().w(1).h(14).bg(alpha(t.border, 0.6)))
        .child(uiIcon('sparkles', 12.5, t.accent))
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground)
          .child(`${tStr('rs.factory')} · ${insp.name || insp.folder || '실시간 파이프라인'}`))
        .when(Boolean(feedCtx), (e) => e.child(
          h_flex().id('feed-main-fac-io').tooltip(ioOpen ? '하단 결과·입력창 접기' : '하단 결과·입력창 열기').h(26).px(8).gap(4).rounded(6).items_center().cursor_pointer()
            .bg(ioOpen ? alpha(t.accent, 0.14) : '#00000000')
            .text_size(10.5).font_semibold().text_color(ioOpen ? t.accent : t.muted)
            .hover((s) => s.bg(alpha(t.foreground, 0.07)).text_color(t.foreground))
            .on_click((_e, ncx) => { view.factoryIoOpen = !ioOpen; ncx.notify(); })
            .child(uiIcon('message', 11, ioOpen ? t.accent : t.muted))
            .child('결과 · 입력')
        ))
        .child(
          h_flex().id('feed-main-fac-fs').tooltip(view._mainPanelFull ? '사이드바 복원 (Esc)' : '사이드바 숨기고 꽉찬 화면').h(26).px(8).gap(4).rounded(6).items_center().cursor_pointer()
            .bg(view._mainPanelFull ? alpha(t.accent, 0.14) : '#00000000')
            .text_size(10.5).font_semibold().text_color(view._mainPanelFull ? t.accent : t.muted)
            .hover((s) => s.bg(alpha(t.foreground, 0.07)).text_color(t.foreground))
            .on_click((_e, ncx) => onToggleFullscreen(ncx))
            .child(uiIcon('maximize', 11, view._mainPanelFull ? t.accent : t.muted))
            .child(view._mainPanelFull ? '원래 크기' : '전체 화면')
        )
        .child(
          h_flex().id('feed-main-fac-dock-side').tooltip('우측 사이드바로 축소').h(26).px(8).gap(4).rounded(6).items_center().cursor_pointer()
            .text_size(10.5).font_semibold().text_color(t.muted)
            .hover((s) => s.bg(alpha(t.foreground, 0.07)).text_color(t.foreground))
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
          h_flex().id('feed-main-fac-close').tooltip('닫기 (Esc)').size(26).rounded(6).items_center().justify_center().cursor_pointer()
            .hover((s) => s.bg(alpha(t.foreground, 0.07)))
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
    .when(Boolean(ioOpen && feedCtx), (e) => e.child(
      v_flex().id('feed-main-fac-dock').w_full().min_w(0).flex_shrink(0).bg(t.chrome).border_t(1).border_color(alpha(t.border, 0.65))
        .when(Boolean(planStripEl), (x) => x.child(planStripEl))
        .child(renderLiveResultStrip(feedCtx, target, t))
        .when(Boolean(ansEl), (x) => x.child(ansEl))
        .when(Boolean(composerEl), (x) => x.child(composerEl))
    ))
    .when(Boolean(view._mainPanelFull), (e) => e.children(renderFullscreenEdgeHandles({
      t,
      onToggleSidebar,
      onToggleRightPanel,
    })));
};
