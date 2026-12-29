import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { layout, run, setShared, shared } from 'herdr';
import { buildChannelItems } from '../lib/channels.js';
import { closeTabItem } from '../lib/composer-actions.js';
import { computeTabMoveTarget } from '../lib/drag-reorder.js';
import { emitFeedPulse } from '../lib/feed-sync.js';
import { alpha, bareAddr, semanticTokens } from '../lib/format.js';
import { resolveSessionPersona } from '../lib/personas.js';
import { formatSessionDisplayLabel } from '../lib/session-title.js';
import { getGlobalViewMode } from '../lib/settings-store.js';
import { beginTabDragPending, cancelTabDrag, getSidePanelDrag, updateTabDragMove } from '../lib/side-panel-tab.js';
import { personaAvatar } from './persona-avatar.js';
import { dot, uiIcon } from './primitives.js';

export const collectSpaceChildSessions = (sp, allPanes, allAgents, liveTerminals) => {
  if (!sp || sp.isUnassigned || !sp.space) return [];
  const { tabItems } = buildChannelItems(sp.space, allPanes, allAgents, liveTerminals);
  return (Array.isArray(tabItems) ? tabItems : []).filter((s) => s && !s.isSubAgent);
};

export const renderSpaceChildRows = ({
  sp, sessions, view, t, sem, activeTarget, doriSelected, paneCountByTab, personaStore, dutyMap,
}) => {
  if (!Array.isArray(sessions) || sessions.length === 0) return null;
  const sideDrag = getSidePanelDrag({ shared });
  const dragDeps = { layout, run, shared, setShared };
  const isTermMode = getGlobalViewMode() === 'terminal';
  const stop = (_e, cx) => cx.stop_propagation();

  return v_flex().id(`hsp-children-${sp.id}`).ml(16).mr(6).pl(8).py(1).gap(1)
    .border_l(1).border_color(alpha(t.border, 0.55))
    .children(sessions.slice(0, 16).map((s) => {
      const isShell = s.isAgent === false;
      const persona = isShell ? null : resolveSessionPersona(s, personaStore, null, null, dutyMap);
      const active = !doriSelected && !activeTarget?.isRoom && Boolean(
        activeTarget?.address && (activeTarget.address === s.address || activeTarget.parentAddress === s.address)
      );
      const label = isShell
        ? String(s.name || s.tabName || bareAddr(s.address) || 'terminal')
        : formatSessionDisplayLabel(s, persona);
      const shortId = bareAddr(s.address);
      const canClose = Boolean(s.tabId || s.paneId || s.address);
      const closeKey = `sb-close-${s.address}`;
      const closing = view.isConfirming(closeKey);
      const isDragged = Boolean(sideDrag && sideDrag.address === s.address);
      const isDropPeer = Boolean(sideDrag && sideDrag.address !== s.address && sideDrag.tabId && s.tabId && sideDrag.spaceId === sp.id);

      return h_flex().id(`hsp-sess-${s.address}`)
        .tooltip(`${label}${shortId ? ` · ${shortId}` : ''} · 드래그해 우측 사이드 패널 이동 · 우클릭 메뉴`)
        .h(26).px(6).gap(6).items_center().min_w(0).overflow_hidden().rounded(6).cursor_pointer()
        .bg(active ? alpha(t.foreground, 0.1) : '#00000000')
        .when(isDragged, (e) => e.opacity(0.45).border(1).border_color(t.accent))
        .when(isDropPeer, (e) => e.border(1).border_color(alpha(t.accent, 0.45)))
        .hover((st) => st.bg(active ? alpha(t.foreground, 0.1) : alpha(t.foreground, 0.05)))
        .on_mouse_down('right', (_e, cx) => {
          cx.stop_propagation();
          if (s.tabId) view.openMenu('tab', { id: s.tabId, space: sp.id }, cx);
        })
        .on_mouse_down('left', (ev, cx) => {
          cx.stop_propagation();
          beginTabDragPending(view, { ...s, spaceId: sp.id, spaceName: sp.name }, ev, {
            label,
            mode: isTermMode || isShell ? 'terminal' : 'chat',
            isTerminalBar: isTermMode,
          });
        })
        .on_mouse_move((ev, cx) => updateTabDragMove(view, ev, { ...dragDeps, cx }))
        .on_mouse_up('left', (_ev, cx) => {
          cx.stop_propagation();
          const activeDrag = getSidePanelDrag({ shared });
          if (activeDrag) {
            if (activeDrag.address !== s.address && activeDrag.tabId && s.tabId && activeDrag.spaceId === sp.id) {
              const mv = computeTabMoveTarget(sp.space?.tabs, activeDrag.tabId, s.tabId);
              if (mv) run('tab.move', mv);
            }
            cancelTabDrag(view, { ...dragDeps, cx });
            return;
          }
          view._tabDragPending = null;
          view.selectItem({ ...s, spaceId: sp.id, spaceName: sp.name }, false, cx);
          emitFeedPulse(s.address, { focus: true });
        })
        .when(isShell, (e) => e.child(uiIcon('terminal', 11, active ? t.foreground : t.dim)))
        .when(!isShell, (e) => e
          .child(dot(s.status, t, 5))
          .child(personaAvatar(persona, s.status, t, { size: 15, showPresence: false, showTool: false, bgCutout: t.chrome })))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5)
          .when(active, (e) => e.font_semibold()).when(!active, (e) => e.font_medium())
          .text_color(active ? t.foreground : (isShell ? t.muted : alpha(t.foreground, 0.86)))
          .child(label))
        .when(Boolean(shortId), (e) => e.child(div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(shortId)))
        .when(canClose, (e) => e.child(
          h_flex().id(`hsp-close-${s.address}`).tooltip(closing ? '한 번 더 클릭해 탭 닫기' : '탭 닫기')
            .px(3).py(1).rounded(4).flex_shrink(0).items_center().justify_center().cursor_pointer()
            .bg(closing ? alpha(sem.blocked, 0.18) : '#00000000')
            .text_color(closing ? sem.blocked : t.dim)
            .hover((st) => st.bg(alpha(sem.blocked, 0.16)).text_color(sem.blocked))
            .on_mouse_down('left', stop).on_mouse_up('left', stop)
            .on_click((_e, cx) => {
              cx.stop_propagation();
              view.requestClose(closeKey, () => closeTabItem(s, paneCountByTab?.get(s.tabId) || 1), cx);
            })
            .child(closing ? div().text_size(9.5).child('?') : uiIcon('x', 10, t.dim))
        ));
    }));
};
