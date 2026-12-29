import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleSidebarArtifactKey } from '../mods/chat-layout/lib/artifact-sidebar-nav.js';
import { FEED_ARTIFACT_KEY, VIEW_MODE_KEY, findNode } from '../mods/chat-layout/lib/channels.js';
import { startWorkspaceWatcher, stopWorkspaceWatcher } from '../mods/chat-layout/lib/workspace-sync.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('handleSidebarArtifactKey Escape restores thread pane when closing main-panel artifact in Terminal mode', () => {
  const store = new Map([
    [FEED_ARTIFACT_KEY, { path: '/tmp/plan.md', ownerAddr: 't1' }],
    [VIEW_MODE_KEY, 'terminal'],
  ]);
  const runs = [];
  const handled = handleSidebarArtifactKey({
    ev: { key: 'Escape', modifiers: {} },
    view: { artReviewOpen: false },
    filteredItems: [],
    currentPath: '/tmp/plan.md',
    currentArt: null,
    rel: '',
    reviewSession: 't1',
    artMachine: null,
    listBundle: null,
    listMachine: null,
    nextCx: { stop_propagation() {}, notify() {} },
    shared: (k) => store.get(k),
    setShared: (k, v) => store.set(k, v),
    run: (cmd, args) => runs.push([cmd, args]),
  });
  assert.equal(handled, true);
  assert.equal(store.get(FEED_ARTIFACT_KEY), null);
  assert.deepEqual(runs, [
    ['layout.hide', { id: 'feed' }],
    ['layout.show', { id: 'thread' }],
  ]);
});

test('startWorkspaceWatcher skips target probing when right panel is closed and resumes when opened', () => {
  let panelOpen = false;
  let targetCalls = 0;
  let tickFn = null;
  const view = {};
  const cx = {
    timer: {
      every(ms, fn) {
        assert.equal(ms, 2000);
        tickFn = fn;
      },
      after() {},
    },
    spawn() {},
  };
  startWorkspaceWatcher(view, cx, {
    getTarget: () => {
      targetCalls += 1;
      return { address: 't1', cwd: '/tmp/proj' };
    },
    isPanelOpen: () => panelOpen,
    isVisible: () => true,
    checking: () => false,
    shared: () => null,
    setShared: () => {},
  });
  tickFn(cx);
  assert.equal(targetCalls, 0);
  panelOpen = true;
  tickFn(cx);
  assert.equal(targetCalls, 1);
  stopWorkspaceWatcher(view);
});

test('layouts/chat.json uses full-height left sidebar layout, aligns thread-title (66px), and sets pane header hover', () => {
  const layout = JSON.parse(fs.readFileSync(path.join(ROOT, 'layouts', 'chat.json'), 'utf8'));
  assert.equal(layout.type, 'row');
  assert.equal(layout.children?.[0]?.id, 'sidebar');
  assert.equal(layout.children?.[1]?.id, 'workspace-shell');
  assert.equal(layout.children?.[1]?.children?.[0]?.id, 'top');
  assert.equal(layout.children?.[1]?.children?.[1]?.id, 'body');
  const threadTitle = findNode(layout, 'thread-title');
  const terminalsNode = findNode(layout, 'terminals');
  assert.equal(threadTitle?.size?.px, 66);
  assert.equal(terminalsNode?.content?.pane?.header?.reveal, 'hover');
});
