import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { layout, run, setShared, shared, spaces } from 'herdr';
import { TARGET_KEY } from '../lib/channels.js';
import { closeTabItem } from '../lib/composer-actions.js';
import { dragDirection, finishDrag, hoverDrag, startDrag, computeSpaceMoveTarget } from '../lib/drag-reorder.js';
import { emitFeedPulse } from '../lib/feed-sync.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { reorderSpaceIds } from '../lib/agent-order.js';
import { VISIBLE_WORKSPACE_ORDER_KEY, buildRenderedWorkspaceOrder, serializeVisibleWorkspaceOrderKey } from '../lib/nav-order.js';
import { PERSONAS_KEY, PERSONAS_REV_KEY } from '../lib/personas.js';
import { SESSION_DUTIES_KEY, SESSION_DUTIES_REV_KEY } from '../lib/session-duty.js';
import { getGlobalViewMode } from '../lib/settings-store.js';
import { setSpaceOrderAndSave } from '../lib/sidebar-archive.js';
import { isCollapsed, toggleCollapsed } from '../lib/sidebar-groups.js';
import { spaceMarkColor } from '../lib/sidebar-herdr-model.js';
import { resolveSharedRevMemo } from '../lib/sidebar-render-cache.js';
import { getSidePanelDrag } from '../lib/side-panel-tab.js';
import { formatSpaceRoleMeta, formatSpaceRoleTooltip } from '../lib/space-role.js';
import { switchWorkspaceLayout } from '../lib/workspace-layout.js';
import { describeUnassignedTerminal } from '../lib/unassigned-hc.js';
import { openLauncherOverlay } from './launcher.js';
import { dot, statusDot, uiIcon } from './primitives.js';
import { saveSidebarState } from './sidebar-projects.js';
import { mergeSpacesByWorkspace, renderSpaceChildRows, shortMachineLabel } from './sidebar-space-sessions.js';

const openHerdrSpace = (view, sp, cx, ws = null) => {
  if (sp.isUnassigned && sp.unassignedTerminal) {
    if (!sp.isUnassignedAgent) {
      if (sp.unassignedAddress) run('terminal.peek', { terminal: sp.unassignedAddress });
      return;
    }
    const target = describeUnassignedTerminal(sp.unassignedTerminal);
    view.selectItem(target, false, cx);
    emitFeedPulse(target.address, { focus: true });
    return;
  }
  const firstWsAgent = Array.isArray(ws?.agentSessions) ? (ws.agentSessions.find((s) => s?.status === 'blocked') || ws.agentSessions[0] || null) : null;
  if (firstWsAgent?.address) {
    view.selectItem(firstWsAgent, false, cx);
    emitFeedPulse(firstWsAgent.address, { focus: true });
    return;
  }
  if (sp.primaryAgent?.address) {
    view.selectItem({ address: sp.primaryAgent.address, machine: sp.machine, cwd: sp.cwd, spaceId: sp.id, tabId: sp.primaryAgent.tab, paneId: sp.primaryAgent.pane, name: sp.name, spaceName: sp.name, isAgent: true }, false, cx);
    emitFeedPulse(sp.primaryAgent.address, { focus: true });
    return;
  }
  const firstAux = (Array.isArray(ws?.auxShells) && ws.auxShells[0]) || null;
  if (firstAux?.address) { view.selectItem(firstAux, false, cx); return; }
  if (Array.isArray(sp.panes) && sp.panes.length > 0) {
    const p = sp.panes.find((x) => x?.terminal) || sp.panes[0];
    if (p?.terminal) { view.selectItem({ address: p.terminal, machine: sp.machine, cwd: p.cwd || sp.cwd, spaceId: sp.id, tabId: p.tab || null, paneId: p.pane || null, name: p.name || sp.name, spaceName: sp.name, isAgent: false }, false, cx); return; }
  }
  setShared(TARGET_KEY, null);
  run('space.select', { id: sp.id });
  run('chat-layout.refresh');
};

export const renderHerdrSpacesSection = ({
  view, t, cx = null, col, model, activeTarget, doriSelected, spaceColors, allPanes = [], allAgents = [], liveTerminals = [], machineList = [], hiddenAddrs = null, pinnedAddrs = null, paneCountByTab = null, spaceList = [], query = '',
}) => {
  const sem = semanticTokens(t);
  const sbW = view.sidebarWidth || 240;
  const compactSb = sbW < 235;
  const veryCompactSb = sbW < 205;
  const spDrag = view.drag?.kind === 'space' ? view.drag : null;
  const allSpIds = model.groups.flatMap((g) => g.spaces.map((s) => s.id));
  const now = Date.now();
  const personaStore = resolveSharedRevMemo(view, 'personas', () => shared(PERSONAS_KEY), shared(PERSONAS_REV_KEY), 5000, now);
  const dutyMap = resolveSharedRevMemo(view, 'duties', () => shared(SESSION_DUTIES_KEY), shared(SESSION_DUTIES_REV_KEY), 5000, now);
  const sideDrag = view._tabDragPending ? getSidePanelDrag({ shared }) : resolveSharedRevMemo(view, 'sb-side-drag', () => getSidePanelDrag({ shared }), null, 600, now);
  const isTermMode = getGlobalViewMode() === 'terminal';
  const hiddenKey = hiddenAddrs?.size ? [...hiddenAddrs].sort().join(',') : '';
  const pinnedKey = pinnedAddrs?.size ? [...pinnedAddrs].sort().join(',') : '';
  const wsSig = `${allPanes.length}|${allAgents.length}|${liveTerminals.length}|${machineList.length}|${model.totalSpaces}|${hiddenKey}|${pinnedKey}`;
  const wsHit = view._sbWsMemo && view._sbWsMemo.model === model && view._sbWsMemo.sig === wsSig && (now - view._sbWsMemo.at) < 4000;
  let wsData;
  if (wsHit) {
    wsData = view._sbWsMemo.val;
  } else if (cx?.timer?.after && view._sbWsMemo?.val) {
    wsData = view._sbWsMemo.val;
    if (!view._sbWsPending || (now - (view._sbWsPendingAt || 0)) >= 3000) {
      view._sbWsPending = true; view._sbWsPendingAt = now;
      cx.timer.after(0, (ncx) => {
        try {
          view._sbWsMemo = { model, sig: wsSig, at: Date.now(), val: mergeSpacesByWorkspace({ flatSpaces: model.groups.flatMap((g) => g.spaces), allPanes, allAgents, liveTerminals, machineList, hiddenAddrs, pinnedAddrs }) };
        } catch {} finally { view._sbWsPending = false; view._sbWsPendingAt = 0; }
        ncx?.notify?.();
      });
    }
  } else {
    wsData = (view._sbWsMemo = { model, sig: wsSig, at: now, val: mergeSpacesByWorkspace({ flatSpaces: model.groups.flatMap((g) => g.spaces), allPanes, allAgents, liveTerminals, machineList, hiddenAddrs, pinnedAddrs }) }).val;
  }
  const { workspaces, unmatchedUnassigned } = wsData;
  const renderedWsOrder = buildRenderedWorkspaceOrder(workspaces, unmatchedUnassigned);
  const knownSpaceIds = (Array.isArray(spaceList) ? spaceList : []).map((s) => s?.id).filter(Boolean);
  const renderedWsKey = `${query ? 'f:' : 'u:'}${knownSpaceIds.join(',')}|${serializeVisibleWorkspaceOrderKey(renderedWsOrder)}`;
  if (view._lastVisibleWorkspaceOrderKey !== renderedWsKey) {
    view._lastVisibleWorkspaceOrderKey = renderedWsKey;
    setShared(VISIBLE_WORKSPACE_ORDER_KEY, { items: renderedWsOrder, filtered: Boolean(query), knownSpaceIds });
  }
  const rows = [];

  if (workspaces.length === 0 && unmatchedUnassigned.length === 0) {
    rows.push(
      h_flex().id('hsp-empty-all').h(26).mx(8).px(8).gap(6).items_center().rounded(7).cursor_pointer()
        .text_size(11).text_color(t.dim).hover((s) => s.bg(alpha(t.foreground, 0.05)).text_color(t.foreground))
        .on_click(() => openLauncherOverlay({ machine: null, spaceId: '' }))
        .child(uiIcon('plus', 11, t.dim))
        .child('New space')
    );
    return v_flex().w_full().min_w(0).gap(1).children(rows);
  }

  const pushWorkspace = (ws) => {
    const sp = ws.primary;
    const customColor = spaceColors?.[sp.id] ? spaceMarkColor(sp.id, sp.name, spaceColors) : null;
    const dir = spDrag ? dragDirection(allSpIds, spDrag.fromId, sp.id) : null;
    const isDragged = Boolean(spDrag && spDrag.fromId === sp.id && spDrag.overId && spDrag.overId !== sp.id);
    const showLine = Boolean(spDrag && spDrag.overId === sp.id && spDrag.fromId !== sp.id && dir);
    const isShellOnly = ws.agentSessions.length === 0 && ws.auxShells.length > 0;
    const roleMeta = formatSpaceRoleMeta(sp.role, { compact: compactSb, veryCompact: veryCompactSb });
    const allChildAddrs = [...ws.agentSessions, ...ws.auxShells].map((c) => c.address);
    const wsSpaceIds = new Set(ws.spaces.map((x) => x.id));
    const isSelected = Boolean(!doriSelected && (
      (activeTarget?.spaceId && wsSpaceIds.has(activeTarget.spaceId))
      || (activeTarget?.address && allChildAddrs.includes(activeTarget.address))
      || (activeTarget?.isRoom && ws.spaces.some((x) => String(activeTarget.address || '').startsWith(`room://${x.id}`)))
      || (!activeTarget?.spaceId && ws.spaces.some((x) => x.active))
    ));
    const hasTreeChildren = ws.agentSessions.length >= 1 || ws.auxShells.length >= 2;
    const treeKey = `hsp-tree:${ws.key || sp.id}`;
    const defaultFolded = false;
    const treeExpanded = hasTreeChildren && !isCollapsed(col, treeKey, defaultFolded);
    const showRole = Boolean(!treeExpanded && roleMeta && (isShellOnly || roleMeta.tone === 'working' || roleMeta.tone === 'blocked' || ws.agentSessions.length >= 1));
    const roleColor = roleMeta?.tone === 'blocked' ? sem.blocked : (roleMeta?.tone === 'working' ? sem.working : t.dim);
    const shortMach = ws.groupMachine || '';

    rows.push(
      h_flex().id(`hsp-row-${sp.id}`).tooltip(formatSpaceRoleTooltip(sp)).relative().h(sp.isWorktree ? 28 : 32).mx(8).px(9).gap(6).items_center().min_w(0).overflow_hidden().rounded(10).cursor_pointer()
        .bg(isSelected && !treeExpanded ? (sem.dark ? alpha(t.foreground, 0.11) : t.background) : (isSelected ? alpha(t.foreground, 0.04) : '#00000000'))
        .hover((s) => s.bg(isSelected ? (sem.dark ? alpha(t.foreground, 0.11) : t.background) : alpha(t.foreground, 0.05)))
        .when(isDragged, (e) => e.opacity(0.45))
        .when(showLine, (e) => e.child(div().absolute().left(0).right(0).h(2).bg(t.accent).when(dir === 'before', (b) => b.top(0)).when(dir === 'after', (b) => b.bottom(0))))
        .on_mouse_down('right', (_e, cx) => { cx.stop_propagation(); view.openMenu('space', { id: sp.id }, cx); })
        .on_mouse_down('left', (_e, cx) => { cx.stop_propagation(); startDrag(view, 'space', sp.id); })
        .on_mouse_move((_ev, cx) => hoverDrag(view, 'space', sp.id, cx))
        .on_mouse_up('left', (_e, cx) => {
          cx.stop_propagation();
          const res = finishDrag(view, 'space', sp.id, cx);
          if (res?.moved) {
            const nextOrder = reorderSpaceIds(allSpIds, res.fromId, sp.id);
            if (nextOrder) saveSidebarState(cx, (d) => setSpaceOrderAndSave(nextOrder, d));
            const mv = computeSpaceMoveTarget(spaces(), res.fromId, sp.id);
            if (mv) run('space.move', mv);
            return;
          }
          openHerdrSpace(view, sp, cx, ws);
        })
        .when(hasTreeChildren, (e) => e.child(
          h_flex().id(`hsp-fold-${sp.id}`).size(15).flex_shrink(0).rounded(4).items_center().justify_center()
            .hover((s) => s.bg(alpha(t.foreground, 0.09)))
            .on_mouse_down('left', (_ev, cx) => cx.stop_propagation())
            .on_mouse_up('left', (_ev, cx) => cx.stop_propagation())
            .on_click((_ev, cx) => { cx.stop_propagation(); toggleCollapsed(col, treeKey, defaultFolded); cx.notify(); })
            .child(uiIcon(treeExpanded ? 'chevron-down' : 'chevron-right', 9.5, t.dim))
        ))
        .when(isShellOnly, (e) => e.child(uiIcon('terminal', 11.5, t.muted)))
        .when(!isShellOnly && sp.isWorktree, (e) => e.pl(hasTreeChildren ? 6 : 22).child(uiIcon('git-branch', 11.5, t.dim)))
        .when(!isShellOnly && !sp.isWorktree, (e) => e.child(
          div().w(11).flex_shrink(0).text_size(12.5).font_semibold().text_color(customColor || (isSelected ? t.foreground : t.dim)).child('#')
        ))
        .child(div().flex_1().min_w(0).truncate().text_size(12).when(isSelected, (e) => e.font_semibold()).when(!isSelected, (e) => e.font_medium()).text_color(isSelected ? t.foreground : ((sp.isWorktree || isShellOnly) ? t.muted : t.foreground)).child(sp.name))
        .when(Boolean(shortMach) && !veryCompactSb && !showRole, (e) => e.child(
          div().max_w(62).truncate().flex_shrink(0).text_size(9.5).text_color(t.dim).child(shortMach)
        ))
        .when(showRole, (e) => e.child(
          h_flex().id(`hsp-role-${sp.id}`).gap(4).flex_shrink(0).items_center()
            .when(roleMeta.tone === 'working', (x) => x.child(statusDot(sem.working, 6)))
            .when(roleMeta.tone === 'blocked', (x) => x.child(dot('blocked', t, 6)))
            .when(roleMeta.tone === 'done', (x) => x.child(statusDot(sem.done, 6)))
            .when(!shortMach, (x) => x.child(div().text_size(10).font_medium().text_color(roleColor).child(roleMeta.label)))
            .when(Boolean(shortMach), (x) => x.child(div().max_w(58).truncate().text_size(9.5).text_color(t.dim).child(shortMach)))
        ))
        .child(
          h_flex().id(`hsp-add-${sp.id}`).tooltip(`${sp.name}에 새 세션 열기`).size(18).flex_shrink(0).rounded(4).items_center().justify_center()
            .hover((s) => s.bg(alpha(t.foreground, 0.1)).text_color(t.foreground))
            .on_mouse_down('left', (_ev, cx) => cx.stop_propagation())
            .on_mouse_up('left', (_ev, cx) => cx.stop_propagation())
            .on_click((_ev, cx) => { cx.stop_propagation(); openLauncherOverlay({ machine: sp.machine, spaceId: sp.id, folder: sp.cwd || '' }); })
            .child(uiIcon('plus', 10.5, t.dim))
        )
    );
    if (treeExpanded) {
      const childBlock = renderSpaceChildRows({
        sp, sessions: ws.agentSessions, auxShells: ws.auxShells, auxMachineHint: ws.auxMachineHint,
        perRowMachine: ws.perRowMachine, sideDrag, isTermMode,
        view, t, sem, col, activeTarget, doriSelected, paneCountByTab, personaStore, dutyMap,
      });
      if (childBlock) rows.push(childBlock);
    }
  };

  for (const ws of workspaces) pushWorkspace(ws);
  if (unmatchedUnassigned.length > 0) {
    rows.push(
      h_flex().id('hsp-unassigned-hdr').h(22).mt(6).px(12).items_center()
        .child(div().text_size(10).font_semibold().text_color(t.dim).child(`미배정 ${unmatchedUnassigned.length}`))
    );
    for (const sp of unmatchedUnassigned) {
      const isSelected = Boolean(!doriSelected && activeTarget?.address && activeTarget.address === sp.unassignedAddress);
      const uMach = shortMachineLabel(sp.machine), closeKey = `sb-close-${sp.unassignedAddress}`, closing = Boolean(sp.unassignedAddress && view.isConfirming?.(closeKey));
      rows.push(
        h_flex().id(`hsp-row-${sp.id}`).tooltip('미배정 HC 세션 · 클릭해 열기').h(27).mx(6).px(8).gap(5).items_center().min_w(0).overflow_hidden().rounded(7).cursor_pointer()
          .bg(isSelected ? alpha(t.foreground, 0.09) : '#00000000')
          .hover((s) => s.bg(isSelected ? alpha(t.foreground, 0.09) : alpha(t.foreground, 0.05)))
          .on_click((_e, cx) => openHerdrSpace(view, sp, cx))
          .child(uiIcon(sp.isUnassignedAgent ? 'bot' : 'terminal', 11.5, sp.isUnassignedAgent ? t.accent : t.muted))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(isSelected ? t.foreground : t.muted).child(sp.name))
          .when(Boolean(uMach), (e) => e.child(div().max_w(52).truncate().flex_shrink(0).text_size(9.5).text_color(t.dim).child(uMach)))
          .child(div().flex_shrink(0).text_size(9.5).font_medium().text_color(t.dim).child(sp.isUnassignedAgent ? 'HC' : '도구'))
          .when(Boolean(sp.unassignedAddress), (e) => e.child(
            h_flex().id(`hsp-unassigned-close-${sp.unassignedAddress}`).tooltip(closing ? '한 번 더 클릭해 세션 종료' : '미배정 세션 종료')
              .px(3).py(1).rounded(4).flex_shrink(0).items_center().justify_center().cursor_pointer()
              .bg(closing ? alpha(sem.blocked, 0.18) : '#00000000').text_color(closing ? sem.blocked : t.dim)
              .hover((st) => st.bg(alpha(sem.blocked, 0.16)).text_color(sem.blocked))
              .on_mouse_down('left', (_ev, cx) => cx.stop_propagation()).on_mouse_up('left', (_ev, cx) => cx.stop_propagation())
              .on_click((_ev, cx) => { cx.stop_propagation(); view.requestClose(closeKey, () => closeTabItem({ address: sp.unassignedAddress, isUnassigned: true }, 1), cx); })
              .child(closing ? div().text_size(9.5).child('?') : uiIcon('x', 10, t.dim))
          ))
      );
    }
  }

  return v_flex().w_full().min_w(0).gap(1).children(rows);
};
