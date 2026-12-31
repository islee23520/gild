import { SIDEBAR_PANEL_KEY } from './channels.js';
import { isDockedArtifactHidden, openRightPanel } from './right-drawer.js';
import { resolvePaneSessionTarget } from './split-resolve.js';

export const SIDE_PANEL_TAB_KEY = 'chat-layout:side-panel-tab';
export const SIDE_PANEL_DRAG_KEY = 'chat-layout:side-panel-drag';
export const SIDE_PANEL_TAB_ID = 'session';
export const SIDE_PANEL_TOP_ID = 'artifact-pane-top';
export const SIDE_PANEL_FEED_ID = 'artifact-pane-side-feed';
export const SIDE_PANEL_TERM_ID = 'artifact-pane-term';
export const DRAG_THRESHOLD_PX = 10;
const DRAG_TTL_MS = 30000;

export const getSidePanelTab = ({ shared } = {}) => {
  const raw = shared?.(SIDE_PANEL_TAB_KEY);
  if (!raw || typeof raw !== 'object' || !String(raw.address || '').trim()) return null;
  const isAgent = raw.isAgent !== false;
  return {
    address: String(raw.address).trim(),
    spaceId: String(raw.spaceId || ''),
    spaceName: String(raw.spaceName || ''),
    tabId: raw.tabId || null,
    paneId: raw.paneId || null,
    label: String(raw.label || ''),
    isAgent,
    mode: isAgent ? (raw.mode === 'terminal' ? 'terminal' : 'chat') : 'terminal',
    pinnedAt: Number(raw.pinnedAt) || 0,
  };
};

export const getSidePanelDrag = ({ shared } = {}, now = Date.now()) => {
  const drag = shared?.(SIDE_PANEL_DRAG_KEY);
  if (!drag || typeof drag !== 'object' || !drag.address) return null;
  return now - (Number(drag.startedAt) || 0) <= DRAG_TTL_MS ? drag : null;
};

export const isSidePanelSessionLive = (sideTab, { liveTerminals = [], allPanes = [], allAgents = [] } = {}) => {
  const addr = String(sideTab?.address || '').trim();
  if (!addr) return false;
  if (addr.startsWith('room://') || addr.startsWith('dori://')) return true;
  if (liveTerminals.some((tm) => tm?.address === addr && (!tm.state || tm.state === 'live'))) return true;
  if (allPanes.some((p) => p?.terminal === addr)) return true;
  if (allAgents.some((a) => a?.address === addr)) return true;
  return false;
};

export const setRightSidebarSidePanel = (tree, spec = null, opts = {}) => {
  if (!tree || typeof tree !== 'object') return null;
  const addr = String(spec?.address || '').trim();
  const mode = spec?.mode === 'terminal' ? 'terminal' : 'chat';
  let changed = false;
  const walk = (node) => {
    if (!node || typeof node !== 'object') return node;
    if (node.id === 'artifact-pane') {
      const nextHidden = opts.show === true ? false : (opts.hide === true ? true : Boolean(node.hidden));
      const base = {
        id: 'artifact-pane',
        size: node.size || { px: addr ? 440 : 400 },
        min: node.min || 320,
        max: Math.max(Number(node.max) || 0, addr ? 960 : 760),
        hidden: nextHidden,
      };
      if (addr) {
        const wantBodyId = mode === 'terminal' ? SIDE_PANEL_TERM_ID : SIDE_PANEL_FEED_ID;
        const bodyChild = node.type === 'column' && Array.isArray(node.children)
          ? node.children.find((c) => c?.id === wantBodyId)
          : null;
        const bodyMatches = mode === 'terminal'
          ? String(bodyChild?.content?.terminal || '').trim() === addr
          : bodyChild?.content?.props?.role === 'side-panel-feed';
        if (node.type === 'column' && bodyMatches && Boolean(node.hidden) === nextHidden) return node;
        changed = true;
        return {
          ...base,
          type: 'column',
          resizable: true,
          children: [
            { id: SIDE_PANEL_TOP_ID, type: 'block', size: { px: 76 }, min: 70, content: { mod: 'chat-layout', props: { role: 'artifact-sidebar' } } },
            mode === 'terminal'
              ? { id: SIDE_PANEL_TERM_ID, type: 'block', size: { weight: 1 }, min: 160, ...(tree.window_blur ? { background: '#00000000' } : {}), content: { terminal: addr } }
              : { id: SIDE_PANEL_FEED_ID, type: 'block', size: { weight: 1 }, min: 160, content: { mod: 'chat-layout', props: { role: 'side-panel-feed' } } },
          ],
        };
      }
      const isPlain = node.type === 'block' && node.content?.props?.role === 'artifact-sidebar' && !Array.isArray(node.children);
      if (isPlain && Boolean(node.hidden) === nextHidden) return node;
      changed = true;
      return {
        ...base,
        type: 'block',
        content: { mod: 'chat-layout', props: { role: 'artifact-sidebar' } },
      };
    }
    return Array.isArray(node.children) ? { ...node, children: node.children.map(walk) } : node;
  };
  const next = walk(JSON.parse(JSON.stringify(tree)));
  return changed ? next : null;
};

export const beginTabDragPending = (view, item, ev, opts = {}) => {
  if (!view || !item?.address) return;
  view._tabDragPending = {
    item,
    startX: Number(ev?.position?.x) || 0,
    startY: Number(ev?.position?.y) || 0,
    mode: opts.mode || (item.isAgent === false ? 'terminal' : 'chat'),
    isTerminalBar: Boolean(opts.isTerminalBar),
    label: String(opts.label || item.name || item.address),
  };
};

export const updateTabDragMove = (view, ev, { layout, run, shared, setShared, cx } = {}) => {
  const pending = view?._tabDragPending;
  if (!pending?.item?.address) return false;
  const curX = Number(ev?.position?.x);
  const curY = Number(ev?.position?.y);
  if (!Number.isFinite(curX) || !Number.isFinite(curY)) return false;
  const dx = curX - pending.startX;
  const dy = curY - pending.startY;
  if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return false;

  const existing = getSidePanelDrag({ shared });
  const wantPreview = pending.isTerminalBar && isDockedArtifactHidden(layout?.()) && (Math.abs(dy) >= 16 || dx >= 28);
  if (!existing || existing.address !== pending.item.address) {
    const payload = {
      address: String(pending.item.address),
      spaceId: String(pending.item.spaceId || ''),
      spaceName: String(pending.item.spaceName || ''),
      tabId: pending.item.tabId || null,
      paneId: pending.item.paneId || null,
      label: pending.label,
      isAgent: pending.item.isAgent !== false,
      mode: pending.mode,
      startedAt: Date.now(),
      openedPreviewPane: Boolean(wantPreview),
    };
    setShared?.(SIDE_PANEL_DRAG_KEY, payload);
    if (wantPreview) run?.('layout.show', { id: 'artifact-pane' });
    cx?.notify?.();
    return true;
  }
  if (wantPreview && !existing.openedPreviewPane) {
    setShared?.(SIDE_PANEL_DRAG_KEY, { ...existing, openedPreviewPane: true });
    run?.('layout.show', { id: 'artifact-pane' });
    cx?.notify?.();
  }
  return true;
};

export const cancelTabDrag = (view, { shared, setShared, run, cx } = {}) => {
  if (view) {
    view._tabDragPending = null;
    view._sideDropHover = false;
  }
  const drag = getSidePanelDrag({ shared });
  if (!drag) return false;
  setShared?.(SIDE_PANEL_DRAG_KEY, null);
  if (drag.openedPreviewPane) run?.('layout.hide', { id: 'artifact-pane' });
  cx?.notify?.();
  return true;
};

export const dockTabToSidePanel = (item, deps = {}) => {
  const { view, layout, run, shared, setShared, openOverlay, closeOverlay, cx, currentMainAddr = '', roomSessions = [], onSelectMain = null } = deps;
  if (view) {
    view._tabDragPending = null;
    view._sideDropHover = false;
  }
  setShared?.(SIDE_PANEL_DRAG_KEY, null);
  const addr = String(item?.address || '').trim();
  if (!addr) { cx?.notify?.(); return null; }
  const isAgent = item.isAgent !== false;
  const mode = isAgent ? (item.mode === 'terminal' ? 'terminal' : 'chat') : 'terminal';
  const tab = {
    address: addr,
    spaceId: String(item.spaceId || ''),
    spaceName: String(item.spaceName || ''),
    tabId: item.tabId || null,
    paneId: item.paneId || null,
    label: String(item.label || item.name || addr),
    isAgent,
    mode,
    pinnedAt: Date.now(),
  };
  setShared?.(SIDE_PANEL_TAB_KEY, tab);
  setShared?.(SIDEBAR_PANEL_KEY, SIDE_PANEL_TAB_ID);
  openRightPanel(SIDE_PANEL_TAB_ID, { shared, setShared, run, openOverlay, closeOverlay, layout, forceDocked: true });
  const next = setRightSidebarSidePanel(layout?.(), { mode, address: addr }, { show: true });
  if (next) run?.('layout.set', { layout: next });
  if (currentMainAddr === addr && Array.isArray(roomSessions) && typeof onSelectMain === 'function') {
    const alt = roomSessions.find((s) => s?.address && !s.isSubAgent && s.address !== addr);
    if (alt) onSelectMain(alt);
  }
  cx?.notify?.();
  return tab;
};

export const undockSidePanelTab = ({ layout, run, shared, setShared, cx, closePanel = false, fallbackTab = 'overview' } = {}) => {
  setShared?.(SIDE_PANEL_TAB_KEY, null);
  if (shared?.(SIDEBAR_PANEL_KEY) === SIDE_PANEL_TAB_ID) setShared?.(SIDEBAR_PANEL_KEY, fallbackTab);
  const next = setRightSidebarSidePanel(layout?.(), null, { hide: closePanel });
  if (next) run?.('layout.set', { layout: next });
  else if (closePanel) run?.('layout.hide', { id: 'artifact-pane' });
  cx?.notify?.();
  return true;
};

export const switchSidePanelMode = (mode, { layout, run, shared, setShared, cx } = {}) => {
  const cur = getSidePanelTab({ shared });
  if (!cur) return false;
  const nextMode = cur.isAgent ? (mode === 'terminal' ? 'terminal' : 'chat') : 'terminal';
  if (cur.mode === nextMode) return false;
  const updated = { ...cur, mode: nextMode };
  setShared?.(SIDE_PANEL_TAB_KEY, updated);
  const next = setRightSidebarSidePanel(layout?.(), { mode: nextMode, address: cur.address }, { show: true });
  if (next) run?.('layout.set', { layout: next });
  cx?.notify?.();
  return true;
};

export const reconcileSidePanelLayout = ({ view = null, activeTab, sideTab, liveTerminals = [], allPanes = [], allAgents = [], isDrawerOverlay = false, layout, run, checking } = {}) => {
  const live = isSidePanelSessionLive(sideTab, { liveTerminals, allPanes, allAgents });
  const wanted = !isDrawerOverlay && activeTab === SIDE_PANEL_TAB_ID && sideTab?.address && live
    ? { mode: sideTab.isAgent === false ? 'terminal' : sideTab.mode, address: sideTab.address }
    : null;
  const sig = wanted ? `${wanted.mode}:${wanted.address}` : 'none';
  if (view && view._rsSideLayoutSig === sig) return { mounted: Boolean(wanted), live };
  if (!checking?.() && typeof layout === 'function' && typeof run === 'function') {
    const next = setRightSidebarSidePanel(layout(), wanted);
    if (next) run('layout.set', { layout: next });
    if (view) view._rsSideLayoutSig = sig;
  }
  return { mounted: Boolean(wanted), live };
};

export const resolveSidePanelFeedTarget = ({
  shared, allSpaces = [], allPanes = [], allAgents = [], liveTerminals = [],
  doriInfo = null, doriHcData = null, makeDoriTarget = null, resolveRoomForAddr = null, enrichDoriHcTarget = null,
} = {}) => {
  const sideTab = getSidePanelTab({ shared });
  if (!sideTab?.address) return null;
  const hit = resolvePaneSessionTarget(sideTab.address, {
    allSpaces, allPanes, allAgents, liveTerminals, doriInfo, makeDoriTarget, resolveRoomForAddr,
  });
  if (!hit?.target) return null;
  const target = typeof enrichDoriHcTarget === 'function'
    ? (enrichDoriHcTarget(hit.target, doriHcData, liveTerminals, doriInfo?.machine || null) || hit.target)
    : hit.target;
  return { ...hit, target, sideTab };
};
