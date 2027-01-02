import { div } from 'gpui-kit';
import { InputState, h_flex, v_flex } from 'gpui-base';
import { layout, machines, openOverlay, run, setAgentOrder, setShared, settings, shared, spaces, window as appWindow } from 'herdr';
import { DEFAULT_AGENT_KEY, DORI_FEED_KEY, DORI_HC_KEY, INSPECTOR_DATA_KEY, SIDEBAR_PANEL_KEY, SIDEBAR_STATE_KEY, SIDEBAR_STATE_REV_KEY } from '../lib/channels.js';
import { buildDoriHcSessionsState, formatDoriHcPillText } from '../lib/dori-hc-sessions.js';
import { DORI_INFO_KEY, makeDoriTarget } from '../lib/dori-state.js';
import { collectDoriManagedAddresses } from '../lib/dori-visibility.js';
import { clearDrag } from '../lib/drag-reorder.js';
import { markRenderStage } from '../lib/error-logger.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { VISIBLE_AGENT_ORDER_KEY, VISIBLE_WORKSPACE_ORDER_KEY, serializeVisibleWorkspaceOrderKey } from '../lib/nav-order.js';
import { computeTopBarChrome } from '../lib/overview-state.js';
import { PINNED_KEY } from '../lib/pins.js';
import { SIDEBAR_WIDTH_KEY } from '../lib/right-drawer.js';
import { tStr } from '../lib/settings-store.js';
import { hydrateSidebarState, normalizeSidebarState } from '../lib/sidebar-archive.js';
import { effectiveSidebarWidth } from '../lib/sidebar-groups.js';
import { resolveSharedRevMemo, resolveSidebarMachinesMemo, resolveSidebarModelsMemo, resolveSidebarStateMemo } from '../lib/sidebar-render-cache.js';
import { buildScrubTargets } from '../lib/sidebar-scrub.js';
import { renderGrokQuickNav, renderGrokSidebarDock, renderGrokSidebarHero, renderOpenFactoryAccountsWidget } from './grok-sidebar-chrome.js';
import { openLauncherOverlay } from './launcher.js';
import { openMachinesOverlay } from './machines-page.js';
import { dot, statusDot, uiIcon, withChild } from './primitives.js';
import { renderSidebarDoriSection } from './sidebar-dori.js';
import { renderHerdrAgentsSection } from './sidebar-herdr-agents.js';
import { renderHerdrSpacesSection } from './sidebar-herdr-spaces.js';
import { renderNeedsYouSection } from './sidebar-needs-you.js';
import { SEARCH_PLACEHOLDER, renderSearchBar, sidebarDeps } from './sidebar-projects.js';
import { handleSidebarWheelFocus } from './sidebar-scrub.js';
import { renderSidebarSessionsTab } from './sidebar-sessions-tab.js';

export const initSidebarControls = (view, cx, deps = {}) => {
  if (!view.sidebarHydrated) {
    view.sidebarHydrated = true;
    hydrateSidebarState(sidebarDeps());
  }
  if (view.sidebarSearchInput || !deps.InputState) return;
  const input = deps.InputState.new({ placeholder: SEARCH_PLACEHOLDER });
  input.on('change', (_e, nextCx) => {
    view.sidebarQuery = input.value();
    nextCx.notify();
  });
  view.sidebarSearchInput = input;
};

const toggleSearch = (view, cx) => {
  const open = !(view.sidebarSearchOpen || view.sidebarQuery);
  initSidebarControls(view, cx, { InputState });
  view.sidebarSearchOpen = open;
  if (open) view.sidebarSearchInput?.focus?.();
  else { view.sidebarQuery = ''; view.sidebarSearchInput?.set_value?.(''); }
  cx.notify();
};

const trackAgentChanges = (view, list) => {
  const map = view.agentChangedAt || (view.agentChangedAt = {});
  const now = Date.now();
  for (const a of list) {
    const norm = a.status === 'done' ? 'idle' : (a.status || 'idle');
    if (map[a.address]?.s !== norm) { map[a.address] = { s: norm, at: now }; view._changedRev = (view._changedRev || 0) + 1; }
  }
  return map;
};

export const renderSidebar = (ctx) => {
  const { view, t, channel, allAgents, allPanes, paneMap, paneCountByTab, liveTerminals, activeTarget } = ctx;
  initSidebarControls(view, null);
  const sem = semanticTokens(t);
  const dori = ctx.doriInfo !== undefined ? ctx.doriInfo : shared(DORI_INFO_KEY);
  const doriHcData = ctx.doriHcData !== undefined ? ctx.doriHcData : (shared(DORI_HC_KEY) || null);
  const now = Date.now();
  const machineList = Array.isArray(ctx.machineList) ? ctx.machineList : resolveSidebarMachinesMemo(view, machines, now);
  const hiddenDoriAddrs = ctx.hiddenAddrs instanceof Set
    ? ctx.hiddenAddrs
    : collectDoriManagedAddresses({ doriInfo: dori, hcData: doriHcData, liveTerminals, machineList });
  const spaceList = ctx.allSpaces || spaces();
  const { sidebarState, archivedSet } = resolveSidebarStateMemo(view, () => shared(SIDEBAR_STATE_KEY), normalizeSidebarState, now, shared(SIDEBAR_STATE_REV_KEY));
  const spaceOrder = sidebarState.spaceOrder || [];
  const hasDef = Boolean(resolveSharedRevMemo(view, 'def-agent', () => shared(DEFAULT_AGENT_KEY), null, 8000, now)?.run?.length);
  const doriTarget = dori?.detected ? makeDoriTarget(dori) : null;
  const doriSelected = Boolean(activeTarget?.isDori);
  const doriHcSig = `${doriTarget?.machine || ''}|${liveTerminals.length}|${doriHcData?.lanes?.length || 0}|${doriHcData?.rolesMtimeMs || 0}`;
  const doriHc = doriTarget
    ? ((view._sbDoriHcMemo?.sig === doriHcSig && (now - view._sbDoriHcMemo.at) < 6000)
        ? view._sbDoriHcMemo.val
        : (view._sbDoriHcMemo = { sig: doriHcSig, at: now, val: buildDoriHcSessionsState({ hcData: doriHcData, liveTerminals, doriMachine: doriTarget.machine || null }) }).val)
    : null;
  const doriHcText = doriHc ? formatDoriHcPillText(doriHc.counts) : '';
  const doriHcColor = doriHc?.counts?.blockedCount > 0 ? sem.blocked : (doriHc?.counts?.workingCount > 0 ? sem.working : t.accent);
  const pins = resolveSharedRevMemo(view, 'pins', () => shared(PINNED_KEY), null, 4000, now) || [];
  const spaceColors = resolveSharedRevMemo(view, 'space-colors', () => shared('space.colors'), null, 8000, now);
  const col = view.collapsed || (view.collapsed = new Map());
  const machineCount = Math.max(1, new Set(['local', ...machineList.map((m) => m?.name || m?.id).filter(Boolean)]).size);

  const query = view.sidebarQuery || '';
  const searchOpen = Boolean(view.sidebarSearchInput && (view.sidebarSearchOpen || query));
  const rawTab = resolveSharedRevMemo(view, 'sb-tab', () => shared('chat-layout.sidebar-tab'), null, 600, now);
  const activeTab = rawTab === 'sessions' ? 'sessions' : ((rawTab === 'priority' || rawTab === 'agents') ? 'priority' : 'spaces');
  const changedMap = trackAgentChanges(view, allAgents);
  markRenderStage('sidebar', 'sb:models');
  const sbModels = resolveSidebarModelsMemo(view, {
    activeTab, machineList, spaceList, allPanes, liveTerminals, allAgents, paneMap,
    hiddenAddrs: hiddenDoriAddrs, spaceOrder, archivedSet, pins, pinOverrides: view.pinOverrides, query, changedMap, changedRev: view._changedRev || 0, snapRef: ctx.snapRef || null, collapsedMap: col, cx: ctx.cx, now,
  });
  const { chatAgents, spacesModel, agentsModel, visibleOrder, visibleWorkspaceOrder, pinnedAddrs } = sbModels;
  markRenderStage('sidebar', 'sb:body');
  const blockedAgents = chatAgents.filter((a) => a.status === 'blocked');
  const workingCount = chatAgents.filter((a) => a.status === 'working').length;
  const priorityCount = blockedAgents.length + workingCount;
  const visibleOrderStrict = activeTab === 'priority' || Boolean(query);
  const visibleOrderKey = `${visibleOrderStrict ? 's:' : 'n:'}${visibleOrder.join('\n')}`;
  if (view._lastVisibleOrderKey !== visibleOrderKey) {
    view._lastVisibleOrderKey = visibleOrderKey;
    setAgentOrder(visibleOrder);
    setShared(VISIBLE_AGENT_ORDER_KEY, { items: visibleOrder, strict: visibleOrderStrict });
  }
  if (activeTab === 'priority') {
    const knownSpaceIds = spaceList.map((s) => s?.id).filter(Boolean);
    const visibleWsKey = `${query ? 'f:' : 'u:'}${knownSpaceIds.join(',')}|${serializeVisibleWorkspaceOrderKey(visibleWorkspaceOrder)}`;
    if (view._lastVisibleWorkspaceOrderKey !== visibleWsKey) {
      view._lastVisibleWorkspaceOrderKey = visibleWsKey;
      setShared(VISIBLE_WORKSPACE_ORDER_KEY, { items: visibleWorkspaceOrder, filtered: Boolean(query), knownSpaceIds });
    }
  }
  const scrubDoriKey = `${doriTarget?.address || ''}|${doriTarget?.name || ''}|${doriTarget?.status || ''}`;
  const scrubEntries = (view._sbScrubMemo?.models === sbModels && view._sbScrubMemo?.doriKey === scrubDoriKey)
    ? view._sbScrubMemo.val
    : (view._sbScrubMemo = { models: sbModels, doriKey: scrubDoriKey, val: buildScrubTargets({ visibleOrder, doriTarget, chatAgents, agentsModel, paneMap }) }).val;
  const scrubActiveAddr = doriSelected ? (doriTarget?.address || '') : (activeTarget?.address || '');
  const aggStatus = blockedAgents.length > 0 ? 'blocked' : (workingCount > 0 ? 'working' : 'done');
  const tightSb = (view.sidebarWidth || 220) < 215;
  const stopDrag = (_e, cx) => cx.stop_propagation();
  const sbChrome = view._sbChrome || (view._sbChrome = computeTopBarChrome({ win: appWindow(), trafficLights: layout()?.traffic_lights, zoom: settings()?.zoom, basePad: 10 }));
  const inspQuotas = resolveSharedRevMemo(view, 'sb-quotas', () => shared(INSPECTOR_DATA_KEY)?.quotas, null, 3000, now) || [];
  const switchTab = (nextTab, cx) => {
    setShared('chat-layout.sidebar-tab', nextTab);
    if (view._sharedRevMemo) delete view._sharedRevMemo['sb-tab'];
    cx.notify();
  };

  return v_flex().id('sidebar-root').size_full().bg(t.chrome).text_color(t.foreground).text_size(13).overflow_hidden()
    .border_r(1).border_color(alpha(t.border, 0.4))
    .on_mouse_up('left', (_e, cx) => { clearDrag(view, cx); cx.notify(); })
    .on_size_change((sz, cx) => {
      const rawW = Math.round(Number(sz?.width) || 0);
      const w = effectiveSidebarWidth(sz?.width, settings()?.zoom);
      if (rawW > 0 && Math.abs((view.rawSidebarWidth || 0) - rawW) >= 4) { view.rawSidebarWidth = rawW; setShared(SIDEBAR_WIDTH_KEY, rawW); }
      if (w > 0 && Math.abs((view.sidebarWidth || 0) - w) >= 2) { view.sidebarWidth = w; cx.notify(); }
    })
    .child(renderGrokSidebarHero({
      chatAgents, machineCount, t, sbChrome, stopDrag,
      ids: { newTab: 'sidebar-new-tab', hide: 'sidebar-hide-btn' },
      onOpenLauncher: () => openLauncherOverlay(channel),
      onHideSidebar: () => run('layout.toggle', { id: 'sidebar' }),
    }))
    .when(searchOpen, (e) => withChild(e, renderSearchBar(view.sidebarSearchInput, t, (cx) => toggleSearch(view, cx))))
    .child(
      div().on_scroll_wheel((ev, cx) => handleSidebarWheelFocus(view, ev, cx, scrubEntries, scrubActiveAddr))
        .child(renderGrokQuickNav({
          activeTab, spacesCount: spacesModel.totalSpaces, priorityCount, blockedCount: blockedAgents.length, searchOpen,
          ids: { search: 'sidebar-search-btn', spaces: 'sb-tab-spaces', priority: 'sb-tab-priority', sessions: 'sb-tab-sessions', history: 'sidebar-history' },
          t, sem, onSearch: (_e, cx) => toggleSearch(view, cx), onTab: switchTab,
          onResume: () => openLauncherOverlay(channel, { mode: 'resume' }),
        }))
    )
    .child(v_flex().id('sidebar-scroll').track_scroll(view.sidebarScroll).flex_1().min_h(0).w_full().min_w(0).overflow_hidden().overflow_y_scrollbar().pb(8)
      .when(Boolean(doriTarget), (el) => withChild(el, renderSidebarDoriSection({
        view, t, sem, col, doriTarget, doriSelected, doriHc, doriHcText, doriHcColor, activeTarget, tightSb,
      })))
      .when(blockedAgents.length > 0, (el) => {
        const needs = renderNeedsYouSection({ view, t, blockedAgents, paneMap, liveTerminals, activeTarget, doriSelected });
        return needs ? el.child(needs) : el;
      })
      .when(activeTab === 'spaces', (x) => withChild(
        x.child(h_flex().id('sec-spaces-hdr').h(24).mt(6).px(20).gap(5).items_center()
          .child(div().text_size(10.5).font_semibold().text_color(t.dim).child(tStr('sb.spacesHdr')))
          .child(div().flex_1())),
        renderHerdrSpacesSection({
          view, t, cx: ctx.cx, col, model: spacesModel, activeTarget, doriSelected, spaceColors,
          allPanes, allAgents, liveTerminals, machineList, hiddenAddrs: hiddenDoriAddrs, pinnedAddrs, paneCountByTab, spaceList, query,
        }),
      ))
      .when(activeTab === 'priority', (x) => withChild(
        x.child(h_flex().id('sec-priority-hdr').h(24).mt(6).px(20).gap(5).items_center()
          .child(div().text_size(10.5).font_semibold().text_color(t.dim).child(tStr('sb.priorityHdr')))
          .child(div().flex_1())),
        renderHerdrAgentsSection({ view, t, col, model: agentsModel, activeTarget, doriSelected, paneMap, priorityOnly: true }),
      ))
      .when(activeTab === 'sessions', (x) => withChild(x, renderSidebarSessionsTab({
        view, t, cx: view._renderCx, col, liveTerminals, query, activeTarget, sidebarState, archivedSet,
      }))))
    .when(inspQuotas.length > 0, (e) => withChild(e, renderOpenFactoryAccountsWidget({
      quotas: inspQuotas, t, sem,
      onOpenConfig: () => { setShared(SIDEBAR_PANEL_KEY, 'config'); run('layout.show', { id: 'artifact-pane' }); },
    })))
    .child(renderGrokSidebarDock({
      t, sem, aggStatus, machineCount, workingCount, blockedCount: blockedAgents.length,
      ids: { machinesFooter: 'sidebar-machines-footer' },
      onTheme: () => openOverlay({ mod: 'chat-layout', props: { role: 'switcher', tab: 'theme' }, kind: 'popup', width: 320, height: 520 }),
      onMachines: () => openMachinesOverlay(),
      onFactory: () => { setShared(SIDEBAR_PANEL_KEY, 'dag'); run('layout.show', { id: 'artifact-pane' }); },
      onAlerts: () => openOverlay({ mod: 'chat-layout', props: { role: 'switcher', tab: 'alerts' }, kind: 'popup', width: 340, height: 420 }),
      onWheel: (ev, cx) => handleSidebarWheelFocus(view, ev, cx, scrubEntries, scrubActiveAddr),
    }));
};
