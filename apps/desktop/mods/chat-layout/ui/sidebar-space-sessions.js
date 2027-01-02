import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { layout, run, setShared, shared } from 'herdr';
import { buildChannelItems, isRealAgent, mergeClassifyMeta } from '../lib/channels.js';
import { buildParentIndex } from '../lib/dori-visibility.js';
import { closeTabItem } from '../lib/composer-actions.js';
import { computeTabMoveTarget } from '../lib/drag-reorder.js';
import { emitFeedPulse } from '../lib/feed-sync.js';
import { alpha, bareAddr, semanticTokens } from '../lib/format.js';
import { resolveSessionPersona } from '../lib/personas.js';
import { formatSessionDisplayLabel } from '../lib/session-title.js';
import { getGlobalViewMode } from '../lib/settings-store.js';
import { isCollapsed, toggleCollapsed } from '../lib/sidebar-groups.js';
import { resolveAgentPersonaMemo } from '../lib/sidebar-render-cache.js';
import { beginTabDragPending, cancelTabDrag, getSidePanelDrag, updateTabDragMove } from '../lib/side-panel-tab.js';
import { consolidateMap, describeUnassignedTerminal, isDetachedSubagentTerminal, isInternalHiddenTerminal } from '../lib/unassigned-hc.js';
import { personaAvatar } from './persona-avatar.js';
import { dot, uiIcon } from './primitives.js';

export const shortMachineLabel = (raw) => {
  const clean = String(raw || '').trim().replace(/\.local$/i, '');
  if (!clean) return '';
  const parts = clean.split('-').filter(Boolean);
  return clean.length > 10 && parts.length >= 2 ? parts.slice(-2).join('-') : clean;
};

const normWsKey = (name) => String(name || '').trim().toLowerCase();
const cwdBase = (cwd) => String(cwd || '').trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.toLowerCase() || '';

export const collectSpaceChildSessions = (sp, allPanes, allAgents, liveTerminals, opts = null) => {
  if (!sp || sp.isUnassigned || !sp.space) return [];
  const hidden = opts?.hiddenAddrs || null;
  const { tabItems } = buildChannelItems(sp.space, allPanes, allAgents, liveTerminals, { ...(opts || {}), tabsOnly: true });
  return (Array.isArray(tabItems) ? tabItems : []).filter((s) => s && !s.isSubAgent && !hidden?.has?.(s.address));
};

export const mergeSpacesByWorkspace = ({ flatSpaces = [], allPanes = [], allAgents = [], liveTerminals = [], machineList = [], hiddenAddrs = null, pinnedAddrs = null }) => {
  const regular = flatSpaces.filter((s) => s && !s.isUnassigned);
  const unassigned = flatSpaces.filter((s) => s && s.isUnassigned);
  const panesByTab = new Map();
  for (const p of allPanes) {
    if (p?.tab && p.terminal) (panesByTab.get(p.tab) || panesByTab.set(p.tab, []).get(p.tab)).push(p);
  }
  const normA = (v) => String(v || '').trim();
  const agentByTerm = consolidateMap(allAgents, (a) => normA(a?.address));
  const termByAddr = consolidateMap(liveTerminals, (tm) => normA(tm?.address));
  const paneByTerm = consolidateMap(allPanes, (p) => normA(p?.terminal));
  const mergedTermByAddr = new Map();
  for (const [addr, tm] of termByAddr) mergedTermByAddr.set(addr, mergeClassifyMeta(agentByTerm.get(addr), tm, paneByTerm.get(addr)));
  for (const [addr, p] of paneByTerm) if (!mergedTermByAddr.has(addr)) mergedTermByAddr.set(addr, mergeClassifyMeta(agentByTerm.get(addr), null, p));
  const hid = hiddenAddrs?.size ? new Set([...hiddenAddrs].map((h) => normA(h)).filter(Boolean)) : null;
  const sharedMaps = {
    agentByTerm,
    termByAddr,
    paneByTerm,
    mergedTermByAddr,
    hid,
    paneTermSet: new Set(allPanes.map((p) => normA(p?.terminal)).filter(Boolean)),
    agentAddrSet: new Set([...agentByTerm.entries()].filter(([, a]) => isRealAgent(a)).map(([k]) => k)),
    panesByTab,
    parentIdx: buildParentIndex(liveTerminals, machineList),
  };
  const byKey = new Map();
  const order = [];
  for (const sp of regular) {
    const key = normWsKey(sp.name) || sp.id;
    let grp = byKey.get(key);
    if (!grp) { grp = { key, spaces: [] }; byKey.set(key, grp); order.push(grp); }
    grp.spaces.push(sp);
  }
  const workspaces = order.map((grp) => {
    const ranked = [...grp.spaces].sort((a, b) =>
      ((b.agentCount || 0) - (a.agentCount || 0))
      || (Number(Boolean(b.active)) - Number(Boolean(a.active)))
      || (Number(!b.machine) - Number(!a.machine))
    );
    const primary = ranked[0];
    const agentSessions = [], auxShells = [], seen = new Set();
    for (const sp of ranked) {
      for (const s of collectSpaceChildSessions(sp, allPanes, allAgents, liveTerminals, { sharedMaps, hiddenAddrs, pinnedAddrs })) {
        const addr = s?.address || '';
        if (!addr || seen.has(addr) || hiddenAddrs?.has?.(addr)) continue;
        seen.add(addr);
        const item = { ...s, spaceId: sp.id, spaceName: sp.name, machine: s.machine ?? sp.machine ?? null };
        if (item.isAgent === false) auxShells.push(item);
        else agentSessions.push(item);
      }
    }
    return { key: grp.key, primary, spaces: ranked, agentSessions, auxShells, seen };
  });
  const wsByKey = new Map(workspaces.map((w) => [w.key, w]));
  const unmatchedUnassigned = [];
  for (const u of unassigned) {
    if (hiddenAddrs?.has?.(u.unassignedAddress) || (u.unassignedTerminal && (isInternalHiddenTerminal(u.unassignedTerminal) || isDetachedSubagentTerminal(u.unassignedTerminal)))) continue;
    const hintKey = normWsKey(u.workspaceHint) || cwdBase(u.cwd || u.unassignedTerminal?.foreground?.cwd || u.unassignedTerminal?.cwd);
    const targetWs = hintKey ? wsByKey.get(hintKey) : null;
    if (targetWs && u.unassignedTerminal) {
      const item = describeUnassignedTerminal(u.unassignedTerminal);
      if (item.address && !targetWs.seen.has(item.address)) {
        targetWs.seen.add(item.address);
        const enriched = { ...item, spaceId: targetWs.primary.id, spaceName: targetWs.primary.name, isSubAgent: false };
        if (u.isUnassignedAgent) targetWs.agentSessions.push(enriched);
        else targetWs.auxShells.push(enriched);
      }
      continue;
    }
    unmatchedUnassigned.push(u);
  }
  for (const w of workspaces) {
    const src = w.agentSessions.length > 0 ? w.agentSessions : w.auxShells;
    const machSet = new Set(src.map((s) => String(s.machine || '').trim()));
    if (machSet.size === 0 && w.primary.machine) machSet.add(w.primary.machine);
    const nonEmpty = [...machSet].filter(Boolean);
    w.groupMachine = machSet.size === 1 && nonEmpty.length === 1 ? shortMachineLabel(nonEmpty[0]) : '';
    w.perRowMachine = machSet.size > 1;
    const auxMach = [...new Set(w.auxShells.map((s) => shortMachineLabel(s.machine)).filter(Boolean))];
    w.auxMachineHint = auxMach.length === 1 && auxMach[0] !== w.groupMachine ? auxMach[0] : '';
  }
  return { workspaces, unmatchedUnassigned };
};

export const renderSpaceChildRows = ({
  sp, sessions, auxShells = [], auxMachineHint = '', perRowMachine = false,
  sideDrag = null, isTermMode = false,
  view, t, sem, col, activeTarget, doriSelected, paneCountByTab, personaStore, dutyMap,
}) => {
  const list = Array.isArray(sessions) ? sessions : [];
  const aux = Array.isArray(auxShells) ? auxShells : [];
  if (list.length === 0 && aux.length === 0) return null;
  const dragDeps = { layout, run, shared, setShared };
  const stop = (_e, cx) => cx.stop_propagation();

  const renderRow = (s) => {
    const isShell = s.isAgent === false;
    const persona = isShell ? null : resolveAgentPersonaMemo(view, { address: s.address, spaceName: s.spaceName || sp.name, detail: s.name || s.tabName || '', tabLabel: s.tabLabel || s.tabName || '', title: s.title || '', agent: s }, personaStore, dutyMap, resolveSessionPersona);
    const active = !doriSelected && !activeTarget?.isRoom && Boolean(
      activeTarget?.address && (activeTarget.address === s.address || activeTarget.parentAddress === s.address)
    );
    const label = isShell
      ? String(s.name || s.tabName || bareAddr(s.address) || 'terminal')
      : formatSessionDisplayLabel(s, persona);
    const shortId = bareAddr(s.address);
    const rowMach = perRowMachine ? shortMachineLabel(s.machine) : '';
    const canClose = Boolean(s.tabId || s.paneId || s.address);
    const closeKey = `sb-close-${s.address}`;
    const closing = view.isConfirming(closeKey);
    const isDragged = Boolean(sideDrag && sideDrag.address === s.address);
    const isDropPeer = Boolean(sideDrag && sideDrag.address !== s.address && sideDrag.tabId && s.tabId && sideDrag.spaceId === s.spaceId);

    return h_flex().id(`hsp-sess-${s.address}`)
      .tooltip(`${label}${rowMach ? ` (${rowMach})` : ''}${shortId ? ` · ${shortId}` : ''} · 드래그해 우측 사이드 패널 이동 · 우클릭 메뉴`)
      .h(30).px(8).gap(7).items_center().min_w(0).overflow_hidden().rounded(10).cursor_pointer()
      .bg(active ? (sem.dark ? alpha(t.foreground, 0.12) : t.background) : '#00000000')
      .when(isDragged, (e) => e.opacity(0.45).border(1).border_color(t.accent))
      .when(isDropPeer, (e) => e.border(1).border_color(alpha(t.accent, 0.45)))
      .hover((st) => st.bg(active ? (sem.dark ? alpha(t.foreground, 0.12) : t.background) : alpha(t.foreground, 0.05)))
      .on_mouse_down('right', (_e, cx) => {
        cx.stop_propagation();
        if (s.tabId) view.openMenu('tab', { id: s.tabId, space: s.spaceId || sp.id }, cx);
      })
      .on_mouse_down('left', (ev, cx) => {
        cx.stop_propagation();
        beginTabDragPending(view, { ...s, spaceId: s.spaceId || sp.id, spaceName: sp.name }, ev, {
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
          if (activeDrag.address !== s.address && activeDrag.tabId && s.tabId && activeDrag.spaceId === s.spaceId) {
            const mv = computeTabMoveTarget(sp.space?.tabs, activeDrag.tabId, s.tabId);
            if (mv) run('tab.move', mv);
          }
          cancelTabDrag(view, { ...dragDeps, cx });
          return;
        }
        view._tabDragPending = null;
        if (isShell && !s.paneId && s.address) { run('terminal.peek', { terminal: s.address }); return; }
        view.selectItem({ ...s, spaceId: s.spaceId || sp.id, spaceName: sp.name }, false, cx);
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
      .when(Boolean(rowMach), (e) => e.child(div().max_w(52).truncate().flex_shrink(0).text_size(9).text_color(t.dim).child(rowMach)))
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
  };

  const rows = list.slice(0, 16).map(renderRow);
  if (aux.length > 0) {
    if (list.length === 0) {
      for (const a of aux.slice(0, 12)) rows.push(renderRow(a));
    } else {
      const auxKey = `hsp-aux:${sp.id}`;
      const auxOpen = col ? !isCollapsed(col, auxKey, true) : false;
      rows.push(
        h_flex().id(`hsp-aux-toggle-${sp.id}`).h(22).px(6).gap(5).items_center().min_w(0).rounded(5).cursor_pointer()
          .text_size(10).text_color(t.dim).hover((st) => st.bg(alpha(t.foreground, 0.05)).text_color(t.muted))
          .on_click((_e, cx) => { cx.stop_propagation(); if (col) { toggleCollapsed(col, auxKey, true); cx.notify(); } })
          .child(uiIcon(auxOpen ? 'chevron-down' : 'chevron-right', 9, t.dim))
          .child(uiIcon('terminal', 10, t.dim))
          .child(div().flex_1().min_w(0).truncate().child(`보조 셸 ${aux.length}${auxMachineHint ? ` · ${auxMachineHint}` : ''}`))
      );
      if (auxOpen) for (const a of aux.slice(0, 12)) rows.push(renderRow(a));
    }
  }
  return v_flex().id(`hsp-children-${sp.id}`).ml(16).mr(6).pl(8).py(1).gap(1)
    .border_l(1).border_color(alpha(t.border, 0.55)).children(rows);
};
