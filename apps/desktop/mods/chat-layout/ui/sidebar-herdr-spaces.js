import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { layout, run, setShared, shared, spaces } from 'herdr';
import { TARGET_KEY } from '../lib/channels.js';
import { dragDirection, finishDrag, hoverDrag, startDrag, computeSpaceMoveTarget } from '../lib/drag-reorder.js';
import { emitFeedPulse } from '../lib/feed-sync.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { reorderSpaceIds } from '../lib/agent-order.js';
import { PERSONAS_KEY, PERSONAS_REV_KEY } from '../lib/personas.js';
import { selectProjectRoom } from '../lib/room-actions.js';
import { SESSION_DUTIES_KEY, SESSION_DUTIES_REV_KEY } from '../lib/session-duty.js';
import { setSpaceOrderAndSave } from '../lib/sidebar-archive.js';
import { isCollapsed, toggleCollapsed } from '../lib/sidebar-groups.js';
import { spaceMarkColor } from '../lib/sidebar-herdr-model.js';
import { resolveSharedRevMemo } from '../lib/sidebar-render-cache.js';
import { formatSpaceRoleMeta, formatSpaceRoleTooltip } from '../lib/space-role.js';
import { switchWorkspaceLayout } from '../lib/workspace-layout.js';
import { describeUnassignedTerminal } from '../lib/unassigned-hc.js';
import { openLauncherOverlay } from './launcher.js';
import { dot, statusDot, uiIcon } from './primitives.js';
import { saveSidebarState } from './sidebar-projects.js';
import { collectSpaceChildSessions, renderSpaceChildRows } from './sidebar-space-sessions.js';

const openHerdrSpace = (view, sp, cx) => {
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
  if (sp.primaryAgent?.address && sp.agentCount === 1) {
    view.selectItem({
      address: sp.primaryAgent.address,
      machine: sp.machine,
      cwd: sp.cwd,
      spaceId: sp.id,
      tabId: sp.primaryAgent.tab,
      paneId: sp.primaryAgent.pane,
      name: sp.name,
      spaceName: sp.name,
      isAgent: true,
    }, false, cx);
    emitFeedPulse(sp.primaryAgent.address, { focus: true });
    return;
  }
  if (sp.agentCount === 0 && Array.isArray(sp.panes) && sp.panes.length > 0) {
    const p = sp.panes.find((x) => x?.terminal) || sp.panes[0];
    if (p?.terminal) {
      view.selectItem({
        address: p.terminal,
        machine: sp.machine,
        cwd: p.cwd || sp.cwd,
        spaceId: sp.id,
        tabId: p.tab || null,
        paneId: p.pane || null,
        name: p.name || sp.name,
        spaceName: sp.name,
        isAgent: false,
      }, false, cx);
      return;
    }
  }
  if (sp.space) {
    selectProjectRoom(view, sp.space, cx, {
      setShared, shared, layout, run, TARGET_KEY, emitFeedPulse, switchWorkspaceLayout,
      workspaceCwd: sp.cwd || '',
    });
    return;
  }
  run('space.select', { id: sp.id });
};

export const renderHerdrSpacesSection = ({
  view, t, col, model, activeTarget, doriSelected, spaceColors, allPanes = [], allAgents = [], liveTerminals = [], paneCountByTab = null,
}) => {
  const sem = semanticTokens(t);
  const sbW = view.sidebarWidth || 240;
  const compactSb = sbW < 235;
  const veryCompactSb = sbW < 205;
  const spDrag = view.drag?.kind === 'space' ? view.drag : null;
  const allSpIds = model.groups.flatMap((g) => g.spaces.map((s) => s.id));
  const now = Date.now();
  const personaStore = resolveSharedRevMemo(view, 'personas', () => shared(PERSONAS_KEY), shared(PERSONAS_REV_KEY), 1500, now);
  const dutyMap = resolveSharedRevMemo(view, 'duties', () => shared(SESSION_DUTIES_KEY), shared(SESSION_DUTIES_REV_KEY), 1500, now);
  const flatSpaces = model.groups.flatMap((g) => g.spaces);
  const regularSpaces = flatSpaces.filter((s) => !s.isUnassigned);
  const unassignedSpaces = flatSpaces.filter((s) => s.isUnassigned);
  const nameCounts = new Map();
  for (const s of regularSpaces) nameCounts.set(s.name, (nameCounts.get(s.name) || 0) + 1);
  const rows = [];

  if (flatSpaces.length === 0) {
    rows.push(
      h_flex().id('hsp-empty-all').h(26).mx(8).px(8).gap(6).items_center().rounded(7).cursor_pointer()
        .text_size(11).text_color(t.dim).hover((s) => s.bg(alpha(t.foreground, 0.05)).text_color(t.foreground))
        .on_click(() => openLauncherOverlay({ machine: null, spaceId: '' }))
        .child(uiIcon('plus', 11, t.dim))
        .child('New space')
    );
    return v_flex().w_full().min_w(0).gap(1).children(rows);
  }

  const pushSpaceRow = (sp) => {
    const customColor = spaceColors?.[sp.id] ? spaceMarkColor(sp.id, sp.name, spaceColors) : null;
    const dir = spDrag ? dragDirection(allSpIds, spDrag.fromId, sp.id) : null;
    const isDragged = Boolean(spDrag && spDrag.fromId === sp.id && spDrag.overId && spDrag.overId !== sp.id);
    const showLine = Boolean(spDrag && spDrag.overId === sp.id && spDrag.fromId !== sp.id && dir);
    const roleKind = sp.role?.roleKind || 'empty';
    const isShellOnly = !sp.isUnassigned && (roleKind === 'child-shell' || roleKind === 'shell');
    const roleMeta = !sp.isUnassigned ? formatSpaceRoleMeta(sp.role, { compact: compactSb, veryCompact: veryCompactSb }) : null;
    const childSessions = collectSpaceChildSessions(sp, allPanes, allAgents, liveTerminals);
    const isSelected = Boolean(!doriSelected && (
      (activeTarget?.spaceId && activeTarget.spaceId === sp.id)
      || (activeTarget?.address && childSessions.some((c) => c.address === activeTarget.address))
      || (sp.isUnassigned && activeTarget?.address && activeTarget.address === sp.unassignedAddress)
      || (activeTarget?.isRoom && String(activeTarget.address || '').startsWith(`room://${sp.id}`))
      || (!activeTarget?.spaceId && sp.active)
    ));
    const hasTreeChildren = !sp.isUnassigned && (childSessions.length >= 2 || (childSessions.length === 1 && !isShellOnly));
    const treeKey = `hsp-tree:${sp.id}`;
    const defaultFolded = !(isSelected || childSessions.length >= 2);
    const treeExpanded = hasTreeChildren && !isCollapsed(col, treeKey, defaultFolded);
    const showRole = Boolean(!treeExpanded && roleMeta && (isShellOnly || roleMeta.tone === 'working' || roleMeta.tone === 'blocked' || sp.agentCount >= 1));
    const roleColor = roleMeta?.tone === 'blocked' ? sem.blocked : (roleMeta?.tone === 'working' ? sem.working : t.dim);
    const dupName = (nameCounts.get(sp.name) || 0) > 1;
    const machineTag = !sp.isUnassigned && (sp.machine || dupName) ? (sp.machine || 'local') : '';
    const cleanMach = machineTag.replace(/\.local$/i, '');
    const machParts = cleanMach.split('-').filter(Boolean);
    const shortMach = cleanMach.length > 10 && machParts.length >= 2 ? machParts.slice(-2).join('-') : cleanMach;

    rows.push(
      h_flex().id(`hsp-row-${sp.id}`).tooltip(sp.isUnassigned ? '미배정 HC 세션 · 클릭해 열기' : formatSpaceRoleTooltip(sp)).relative().h(sp.isWorktree ? 26 : 29).mx(6).px(8).gap(5).items_center().min_w(0).overflow_hidden().rounded(7).cursor_pointer()
        .bg(isSelected && !treeExpanded ? alpha(t.foreground, 0.09) : (isSelected ? alpha(t.foreground, 0.04) : '#00000000'))
        .hover((s) => s.bg(isSelected ? alpha(t.foreground, 0.09) : alpha(t.foreground, 0.05)))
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
          openHerdrSpace(view, sp, cx);
        })
        .when(hasTreeChildren, (e) => e.child(
          h_flex().id(`hsp-fold-${sp.id}`).size(15).flex_shrink(0).rounded(4).items_center().justify_center()
            .hover((s) => s.bg(alpha(t.foreground, 0.09)))
            .on_mouse_down('left', (_ev, cx) => cx.stop_propagation())
            .on_mouse_up('left', (_ev, cx) => cx.stop_propagation())
            .on_click((_ev, cx) => { cx.stop_propagation(); toggleCollapsed(col, treeKey, defaultFolded); cx.notify(); })
            .child(uiIcon(treeExpanded ? 'chevron-down' : 'chevron-right', 9.5, t.dim))
        ))
        .when(sp.isUnassigned, (e) => e.child(uiIcon(sp.isUnassignedAgent ? 'bot' : 'terminal', 11.5, sp.isUnassignedAgent ? t.accent : t.muted)))
        .when(!sp.isUnassigned && isShellOnly, (e) => e.child(uiIcon('terminal', 11.5, roleKind === 'child-shell' ? t.muted : t.dim)))
        .when(!sp.isUnassigned && !isShellOnly && sp.isWorktree, (e) => e.pl(hasTreeChildren ? 6 : 22).child(uiIcon('git-branch', 11.5, t.dim)))
        .when(!sp.isUnassigned && !isShellOnly && !sp.isWorktree, (e) => e.child(
          div().w(11).flex_shrink(0).text_size(12.5).font_semibold().text_color(customColor || (isSelected ? t.foreground : t.dim)).child('#')
        ))
        .child(div().flex_1().min_w(0).truncate().text_size(12).when(isSelected, (e) => e.font_semibold()).when(!isSelected, (e) => e.font_medium()).text_color(isSelected ? t.foreground : ((sp.isWorktree || isShellOnly) ? t.muted : t.foreground)).child(sp.name))
        .when(Boolean(shortMach) && !veryCompactSb && !showRole, (e) => e.child(
          div().max_w(62).truncate().flex_shrink(0).text_size(9.5).text_color(t.dim).child(shortMach)
        ))
        .when(sp.isUnassigned, (e) => e.child(
          div().flex_shrink(0).text_size(9.5).font_medium().text_color(t.dim).child(sp.isUnassignedAgent ? 'HC' : (sp.workspaceHint ? `#${sp.workspaceHint}` : '도구'))
        ))
        .when(showRole, (e) => e.child(
          h_flex().id(`hsp-role-${sp.id}`).gap(4).flex_shrink(0).items_center()
            .when(roleMeta.tone === 'working', (x) => x.child(statusDot(sem.working, 6)))
            .when(roleMeta.tone === 'blocked', (x) => x.child(dot('blocked', t, 6)))
            .when(roleMeta.tone === 'done', (x) => x.child(statusDot(sem.done, 6)))
            .when(!shortMach, (x) => x.child(div().text_size(10).font_medium().text_color(roleColor).child(roleMeta.label)))
            .when(Boolean(shortMach), (x) => x.child(div().max_w(58).truncate().text_size(9.5).text_color(t.dim).child(shortMach)))
        ))
        .when(!sp.isUnassigned, (e) => e.child(
          h_flex().id(`hsp-add-${sp.id}`).tooltip(`${sp.name}에 새 세션 열기`).size(18).flex_shrink(0).rounded(4).items_center().justify_center()
            .hover((s) => s.bg(alpha(t.foreground, 0.1)).text_color(t.foreground))
            .on_mouse_down('left', (_ev, cx) => cx.stop_propagation())
            .on_mouse_up('left', (_ev, cx) => cx.stop_propagation())
            .on_click((_ev, cx) => { cx.stop_propagation(); openLauncherOverlay({ machine: sp.machine, spaceId: sp.id, folder: sp.cwd || '' }); })
            .child(uiIcon('plus', 10.5, t.dim))
        ))
    );
    if (treeExpanded) {
      const childBlock = renderSpaceChildRows({
        sp, sessions: childSessions, view, t, sem, activeTarget, doriSelected, paneCountByTab, personaStore, dutyMap,
      });
      if (childBlock) rows.push(childBlock);
    }
  };

  for (const sp of regularSpaces) pushSpaceRow(sp);
  if (unassignedSpaces.length > 0) {
    rows.push(
      h_flex().id('hsp-unassigned-hdr').h(22).mt(6).px(12).items_center()
        .child(div().text_size(10).font_semibold().text_color(t.dim).child(`미배정 ${unassignedSpaces.length}`))
    );
    for (const sp of unassignedSpaces) pushSpaceRow(sp);
  }

  return v_flex().w_full().min_w(0).gap(1).children(rows);
};
