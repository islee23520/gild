import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { hc, layout, notify, props, run, setShared, settings, shared } from 'herdr';
import { sendWithForceRetry } from '../lib/answer-dispatch.js';
import { INSPECTOR_DATA_KEY } from '../lib/channels.js';
import { DRAFTS_KEY, removeSharedDraft } from '../lib/draft-sync.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { PERSONAS_KEY, resolveProjectPersonas } from '../lib/personas.js';
import { SESSION_DUTIES_KEY } from '../lib/session-duty.js';
import { syncMeasuredWidth } from '../lib/sidebar-groups.js';
import { cancelTabDrag, getSidePanelDrag, updateTabDragMove } from '../lib/side-panel-tab.js';
import { detectProvider } from '../providers/index.js';
import { renderFeedHeader, renderFeedTitleBar } from './feedbar.js';
import { canPreview, openPreview } from './preview.js';
import { badge, dot, icon, miniBtn, uiIcon } from './primitives.js';

export const renderThreadBar = (ctx) => {
  const { view, t, activeTarget, tabItems, subItems } = ctx;
  const personaMap = resolveProjectPersonas([...tabItems, ...subItems], shared(PERSONAS_KEY), shared(SESSION_DUTIES_KEY));
  const liveDraft = activeTarget?.address ? String(shared(DRAFTS_KEY)?.[activeTarget.address] || '').trim() : '';
  const draftPreview = liveDraft.replace(/\s+/g, ' ').slice(0, 28) + (liveDraft.length > 28 ? '…' : '');
  const insp = shared(INSPECTOR_DATA_KEY);
  const nativeState = insp?.address === activeTarget?.address ? insp : null;

  const extraRight = [];
  if (liveDraft && activeTarget?.address) {
    extraRight.push(
      h_flex().id('th-live-draft').h(26).flex_shrink(0).px(6).gap(4).items_center().rounded(6)
        .bg(alpha(t.accent, 0.14)).border(1).border_color(alpha(t.accent, 0.5))
        .child(uiIcon('pencil', 10, t.accent))
        .child(div().max_w(130).truncate().text_size(10).text_color(t.foreground).child(draftPreview))
        .child(h_flex().id('th-draft-send').tooltip('채팅 초안을 터미널로 즉시 전송').h(18).px(5).rounded(4).items_center().justify_center().cursor_pointer().bg(t.solid).text_size(9.5).font_semibold().text_color(t.solid_foreground)
          .on_click((_e, cx) => {
            cx.stop_propagation();
            const txt = liveDraft;
            removeSharedDraft(activeTarget.address, { shared, setShared });
            cx.notify();
            cx.spawn(async () => {
              const r = await sendWithForceRetry(hc, activeTarget.address, txt, { status: activeTarget.status });
              if (r.code !== 0) notify({ title: '전송 실패', body: (r.stderr || r.stdout || '').trim(), level: 'error' });
            });
          }).child('전송'))
        .child(h_flex().id('th-draft-clear').tooltip('초안 지우기').size(18).rounded(4).items_center().justify_center().cursor_pointer()
          .hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); removeSharedDraft(activeTarget.address, { shared, setShared }); cx.notify(); })
          .child(uiIcon('x', 10, t.muted)))
    );
  }
  if (canPreview()) {
    extraRight.push(miniBtn('terminal-preview', 'Preview', false, t, (_ev, cx) => openPreview(view, cx), 'Windows 미디어/문서 미리보기'));
  }

  const sharedCtx = {
    ...ctx,
    paneId: 'thread',
    target: activeTarget,
    roomSessions: tabItems,
    roomPersonas: personaMap,
    activePersona: activeTarget?.address ? personaMap.get(activeTarget.address) : null,
    nativeState,
    provider: activeTarget?.isDori || activeTarget?.isRoom ? 'generic' : detectProvider(activeTarget),
    isTerminalBar: true,
    extraRight,
  };
  const header = renderFeedHeader(sharedCtx);
  const titleBar = renderFeedTitleBar(sharedCtx);

  return v_flex().size_full().min_w(0).overflow_hidden().bg(t.background)
    .on_size_change((sz, cx) => syncMeasuredWidth(view, 'feedWidth', sz?.width, settings()?.zoom, cx))
    .on_mouse_move((ev, cx) => updateTabDragMove(view, ev, { layout, run, shared, setShared, cx }))
    .on_mouse_up('left', (_ev, cx) => { if (view._tabDragPending || getSidePanelDrag({ shared })) cancelTabDrag(view, { layout, run, shared, setShared, cx }); })
    .when(Boolean(header), (e) => e.child(header))
    .when(Boolean(titleBar), (e) => e.child(titleBar));
};

export const renderPaneHeader = (ctx) => {
  const { view, t, allPanes } = ctx;
  const sem = semanticTokens(t);
  const p = allPanes.find((x) => x.pane === props().pane);
  const paneCloseKey = `pane-close-${p?.pane || 'x'}`;
  const paneClosing = view.isConfirming(paneCloseKey);
  return h_flex().size_full().min_w(0).px(10).gap(8).items_center().bg(t.surface).border_b(1).border_color(t.border).text_color(t.foreground).text_size(11)
    .child(icon(p?.program, t, 22))
    .child(div().min_w(0).truncate().font_semibold().child(p?.name || p?.program?.name || 'Terminal'))
    .when(Boolean(p?.terminal), (e) => e.child(badge(p.terminal, t, false)))
    .when(Boolean(p?.branch), (e) => e.child(div().min_w(0).truncate().text_size(10).text_color(t.muted).child(p.branch)))
    .child(div().flex_1().min_w(4))
    .child(dot(p?.status, t))
    .when(Boolean(p?.pane), (e) => e.child(
      h_flex().id('close-pane-' + p.pane).tooltip(paneClosing ? '한 번 더 클릭해 닫기' : '터미널 팬 닫기').h(20).px(4).rounded(4).flex_shrink(0).items_center().justify_center().cursor_pointer()
        .bg(paneClosing ? alpha(sem.blocked, 0.25) : '#00000000').text_color(paneClosing ? sem.blocked : t.dim)
        .hover((st) => st.bg(alpha(sem.blocked, 0.2)).text_color(sem.blocked))
        .on_click((_e, cx) => { cx.stop_propagation(); view.requestClose(paneCloseKey, () => run('pane.close', { pane: p.pane }), cx); })
        .child(paneClosing ? div().text_size(10).child('닫기?') : uiIcon('x', 11, t.dim))
    ));
};
