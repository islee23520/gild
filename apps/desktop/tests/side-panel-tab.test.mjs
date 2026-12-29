import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SIDEBAR_PANEL_KEY } from '../mods/chat-layout/lib/channels.js';
import { WINDOW_WIDTH_KEY, openRightPanel, reconcileRightPanelForResize } from '../mods/chat-layout/lib/right-drawer.js';
import {
  DRAG_THRESHOLD_PX,
  SIDE_PANEL_DRAG_KEY,
  SIDE_PANEL_FEED_ID,
  SIDE_PANEL_TAB_ID,
  SIDE_PANEL_TAB_KEY,
  SIDE_PANEL_TERM_ID,
  beginTabDragPending,
  cancelTabDrag,
  dockTabToSidePanel,
  getSidePanelDrag,
  getSidePanelTab,
  reconcileSidePanelLayout,
  resolveSidePanelFeedTarget,
  setRightSidebarSidePanel,
  switchSidePanelMode,
  undockSidePanelTab,
  updateTabDragMove,
} from '../mods/chat-layout/lib/side-panel-tab.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const baseTree = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'layouts', 'chat.json'), 'utf8'));
const findNode = (node, id) => (node?.id === id ? node : (node?.children || []).map((c) => findNode(c, id)).find(Boolean) || null);

const makeEnv = ({ windowWidth = 960, hidden = true } = {}) => {
  const store = new Map([[WINDOW_WIDTH_KEY, windowWidth]]);
  let tree = baseTree();
  findNode(tree, 'artifact-pane').hidden = hidden;
  const runs = [];
  const opened = [];
  const closed = [];
  const deps = {
    shared: (k) => store.get(k),
    setShared: (k, v) => { if (v === null || v === undefined) store.delete(k); else store.set(k, v); },
    layout: () => tree,
    run: (cmd, args) => {
      runs.push([cmd, args]);
      if (cmd === 'layout.set' && args?.layout) tree = args.layout;
      if (cmd === 'layout.show' && args?.id) { const n = findNode(tree, args.id); if (n) n.hidden = false; }
      if (cmd === 'layout.hide' && args?.id) { const n = findNode(tree, args.id); if (n) n.hidden = true; }
    },
    openOverlay: (spec) => { opened.push(spec); return `ov-${opened.length}`; },
    closeOverlay: (id) => closed.push(id),
    checking: () => false,
    cx: { notify() {} },
  };
  return { store, getTree: () => tree, runs, opened, closed, deps };
};

test('setRightSidebarSidePanel mounts chat feed or terminal in artifact-pane and restores cleanly', () => {
  const tree = baseTree();
  const chatMounted = setRightSidebarSidePanel(tree, { mode: 'chat', address: 't1' }, { show: true });
  assert.ok(chatMounted);
  const apChat = findNode(chatMounted, 'artifact-pane');
  assert.equal(apChat.type, 'column');
  assert.equal(apChat.hidden, false);
  assert.equal(apChat.children[1].id, SIDE_PANEL_FEED_ID);
  assert.equal(apChat.children[1].content.props.role, 'side-panel-feed');
  // Idempotent when already mounted with same mode/visibility
  assert.equal(setRightSidebarSidePanel(chatMounted, { mode: 'chat', address: 't1' }, { show: true }), null);

  const termMounted = setRightSidebarSidePanel(chatMounted, { mode: 'terminal', address: 'remote/t2' }, { show: true });
  assert.ok(termMounted);
  const apTerm = findNode(termMounted, 'artifact-pane');
  assert.equal(apTerm.children[1].id, SIDE_PANEL_TERM_ID);
  assert.equal(apTerm.children[1].content.terminal, 'remote/t2');

  const restored = setRightSidebarSidePanel(termMounted, null, { hide: true });
  assert.ok(restored);
  const apPlain = findNode(restored, 'artifact-pane');
  assert.equal(apPlain.type, 'block');
  assert.equal(apPlain.hidden, true);
  assert.equal(apPlain.content.props.role, 'artifact-sidebar');
});

test('tab drag threshold ignores clicks, activates on drag, auto-previews pane in terminal mode, and cancels cleanly', () => {
  const env = makeEnv({ hidden: true });
  const view = {};
  const item = { address: 't1', spaceId: 'sp1', spaceName: 'gild', tabId: 'tab1', paneId: 'p1', isAgent: true };
  beginTabDragPending(view, item, { position: { x: 100, y: 20 } }, { label: 'Codex', mode: 'terminal', isTerminalBar: true });

  // Sub-threshold movement does not trigger shared drag state
  assert.equal(updateTabDragMove(view, { position: { x: 100 + DRAG_THRESHOLD_PX - 3, y: 20 } }, env.deps), false);
  assert.equal(getSidePanelDrag(env.deps), null);

  // Crossing threshold starts drag; dragging downward/right in terminal mode previews hidden artifact-pane
  assert.equal(updateTabDragMove(view, { position: { x: 140, y: 42 } }, env.deps), true);
  const drag = getSidePanelDrag(env.deps);
  assert.equal(drag?.address, 't1');
  assert.equal(drag?.openedPreviewPane, true);
  assert.equal(findNode(env.getTree(), 'artifact-pane').hidden, false);

  // Cancelling restores hidden artifact-pane
  assert.equal(cancelTabDrag(view, env.deps), true);
  assert.equal(getSidePanelDrag(env.deps), null);
  assert.equal(findNode(env.getTree(), 'artifact-pane').hidden, true);
});

test('dockTabToSidePanel docks even on narrow windows, switches active main tab to sibling, toggles mode, and undocks', () => {
  const env = makeEnv({ windowWidth: 960, hidden: true });
  const view = {};
  const switchedMain = [];
  const roomSessions = [
    { address: 't1', spaceId: 'sp1', tabId: 'tab1', isAgent: true },
    { address: 't2', spaceId: 'sp1', tabId: 'tab2', isAgent: true },
  ];
  const tab = dockTabToSidePanel(
    { address: 't1', spaceId: 'sp1', spaceName: 'gild', tabId: 'tab1', label: 'Agent 1', isAgent: true, mode: 'chat' },
    { ...env.deps, view, currentMainAddr: 't1', roomSessions, onSelectMain: (alt) => switchedMain.push(alt.address) },
  );
  assert.equal(tab.address, 't1');
  assert.equal(tab.mode, 'chat');
  assert.equal(env.store.get(SIDEBAR_PANEL_KEY), SIDE_PANEL_TAB_ID);
  assert.equal(env.opened.length, 0, 'docked side panel must not open narrow slide-in overlay');
  assert.equal(findNode(env.getTree(), 'artifact-pane').hidden, false);
  assert.equal(findNode(env.getTree(), 'artifact-pane').type, 'column');
  assert.deepEqual(switchedMain, ['t2']);

  // Resize reconciliation preserves docked side-panel session instead of moving to slide-in drawer
  assert.equal(reconcileRightPanelForResize({ windowWidth: 900 }, env.deps), 'unchanged');
  assert.equal(openRightPanel(SIDE_PANEL_TAB_ID, env.deps), 'docked');

  // Toggle agent side panel between chat and terminal
  assert.equal(switchSidePanelMode('terminal', env.deps), true);
  assert.equal(getSidePanelTab(env.deps).mode, 'terminal');
  assert.equal(findNode(env.getTree(), SIDE_PANEL_TERM_ID).content.terminal, 't1');

  // Undocking restores single-block artifact-pane and returns to overview tab
  undockSidePanelTab(env.deps);
  assert.equal(getSidePanelTab(env.deps), null);
  assert.equal(env.store.get(SIDEBAR_PANEL_KEY), 'overview');
  assert.equal(findNode(env.getTree(), 'artifact-pane').type, 'block');
});

test('non-agent terminals stay terminal-only in side panel and dead sessions never mount terminal block', () => {
  const env = makeEnv({ windowWidth: 1440, hidden: true });
  const tab = dockTabToSidePanel(
    { address: 't-sh', spaceId: 'sp1', label: 'zsh', isAgent: false, mode: 'chat' },
    env.deps,
  );
  assert.equal(tab.mode, 'terminal');
  assert.equal(switchSidePanelMode('chat', env.deps), false);
  assert.equal(findNode(env.getTree(), SIDE_PANEL_TERM_ID).content.terminal, 't-sh');

  // Switching right sidebar to another tab collapses artifact-pane back to normal sidebar block
  const onGit = reconcileSidePanelLayout({
    activeTab: 'git',
    sideTab: getSidePanelTab(env.deps),
    liveTerminals: [{ address: 't-sh', state: 'live' }],
    ...env.deps,
  });
  assert.equal(onGit.mounted, false);
  assert.equal(findNode(env.getTree(), 'artifact-pane').type, 'block');

  // Returning to session tab when terminal is no longer live must NOT mount dead terminal block
  const dead = reconcileSidePanelLayout({
    activeTab: SIDE_PANEL_TAB_ID,
    sideTab: getSidePanelTab(env.deps),
    liveTerminals: [],
    allPanes: [],
    allAgents: [],
    ...env.deps,
  });
  assert.equal(dead.live, false);
  assert.equal(dead.mounted, false);
  assert.equal(findNode(env.getTree(), 'artifact-pane').type, 'block');
});

test('resolveSidePanelFeedTarget resolves docked session independently from active space', () => {
  const store = new Map([[SIDE_PANEL_TAB_KEY, { address: 't2', spaceId: 'sp2', label: 'Worker', isAgent: true, mode: 'chat' }]]);
  const hit = resolveSidePanelFeedTarget({
    shared: (k) => store.get(k),
    allSpaces: [
      { id: 'sp1', name: 'main', active: true, tabs: [{ id: 'tab1', index: 1, name: 'agy', active: true }] },
      { id: 'sp2', name: 'side', active: false, tabs: [{ id: 'tab2', index: 1, name: 'codex', active: true }] },
    ],
    allPanes: [
      { pane: 'p1', tab: 'tab1', terminal: 't1', cwd: '/main', program: { name: 'agy', agent: true } },
      { pane: 'p2', tab: 'tab2', terminal: 't2', cwd: '/side', program: { name: 'codex', agent: true } },
    ],
    allAgents: [
      { address: 't1', space: 'sp1', tab: 'tab1', pane: 'p1', space_name: 'main', program: { name: 'agy', agent: true } },
      { address: 't2', space: 'sp2', tab: 'tab2', pane: 'p2', space_name: 'side', program: { name: 'codex', agent: true } },
    ],
    liveTerminals: [
      { address: 't1', state: 'live', cwd: '/main' },
      { address: 't2', state: 'live', cwd: '/side' },
    ],
  });
  assert.equal(hit?.target?.address, 't2');
  assert.equal(hit?.channel?.id, 'sp2');
});

test('feedbar shows horizontal workspace tabs only when sidebar is hidden and keeps single-focus chip + drag when sidebar is open', () => {
  const feedbar = fs.readFileSync(path.join(ROOT, 'mods', 'chat-layout', 'ui', 'feedbar.js'), 'utf8');
  assert.match(feedbar, /hasAgents\s*=\s*mainSessions\.length\s*>=\s*1/);
  assert.match(feedbar, /showTopTabs\s*=\s*Boolean/);
  assert.match(feedbar, /\.when\(hasAgents && showTopTabs,\s*\(e\)\s*=>\s*e\.child\(\s*h_flex\(\)\.id\(`feed-hdr-agents-/);
  assert.match(feedbar, /\.when\(hasAgents && !showTopTabs && Boolean\(focusedSession\)/);
  assert.match(feedbar, /id\(`hdr-close-chip-\$\{pid\}-\$\{s\.address\}`\)/);
  assert.match(feedbar, /beginTabDragPending/);
  assert.match(feedbar, /renderHeaderSideDropPill/);
  const sbChild = fs.readFileSync(path.join(ROOT, 'mods', 'chat-layout', 'ui', 'sidebar-space-sessions.js'), 'utf8');
  assert.match(sbChild, /beginTabDragPending/);
  assert.match(sbChild, /hsp-close-/);
});
