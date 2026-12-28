import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EMPTY_COMPOSER_MENUS,
  isComposerMenuIdle,
  resolveComposerMenuMemo,
  resolveSidebarDoriThreadsMemo,
  resolveSidebarModelsMemo,
} from '../mods/chat-layout/lib/sidebar-render-cache.js';

test('resolveSidebarModelsMemo reuses cached spaces/agents models within TTL and invalidates on state change', () => {
  const view = {};
  const base = {
    activeTab: 'spaces',
    machineList: [],
    spaceList: [{ id: 's1', name: 'gild', active: true }],
    allPanes: [{ pane: 'p1', space: 's1', terminal: 't1' }],
    liveTerminals: [{ address: 't1', state: 'live', status: 'idle', agent: 'agy' }],
    allAgents: [{ address: 't1', space: 's1', pane: 'p1', status: 'idle', program: { name: 'agy', agent: true } }],
    paneMap: new Map([['p1', { pane: 'p1', space: 's1', terminal: 't1' }]]),
    hiddenAddrs: new Set(),
    spaceOrder: [],
    archivedSet: new Set(),
    pins: [],
    pinOverrides: null,
    query: '',
    changedMap: {},
    now: 1000,
  };
  const r1 = resolveSidebarModelsMemo(view, base);
  const r2 = resolveSidebarModelsMemo(view, { ...base, now: 1200 });
  assert.equal(r1, r2);

  // Status change invalidates immediately even within TTL
  const r3 = resolveSidebarModelsMemo(view, {
    ...base,
    allAgents: [{ address: 't1', space: 's1', pane: 'p1', status: 'working', program: { name: 'agy', agent: true } }],
    now: 1250,
  });
  assert.notEqual(r3, r2);
  assert.equal(r3.chatAgents[0].status, 'working');
});

test('resolveSidebarDoriThreadsMemo caches Dori thread extraction by array reference', () => {
  const view = {};
  const turns = [{ role: 'user', source: 'slack', channel: 'C1', thread: '1.1', external: true, text: 'hi' }];
  const lanes = [];
  let calls = 0;
  const collect = () => { calls += 1; return [{ key: 'slack|C1|1.1' }]; };
  const attach = (ths) => ths;
  const a = resolveSidebarDoriThreadsMemo(view, { turns, hc: { lanes } }, 'host-a', collect, attach, (x) => x);
  const b = resolveSidebarDoriThreadsMemo(view, { turns, hc: { lanes } }, 'host-a', collect, attach, (x) => x);
  assert.equal(a, b);
  assert.equal(calls, 1);
});

test('isComposerMenuIdle fast-paths empty drafts and resolveComposerMenuMemo caches open menu results', () => {
  assert.equal(isComposerMenuIdle({ draft: '' }), true);
  assert.equal(isComposerMenuIdle({ draft: '@' }), false);
  assert.equal(isComposerMenuIdle({ draft: '', slashManualOpen: true }), false);
  assert.equal(EMPTY_COMPOSER_MENUS.slashOpen, false);

  const view = {};
  let runs = 0;
  const v1 = resolveComposerMenuMemo(view, 'sig-a', () => ({ n: ++runs }), 2000);
  const v2 = resolveComposerMenuMemo(view, 'sig-a', () => ({ n: ++runs }), 2100);
  const v3 = resolveComposerMenuMemo(view, 'sig-b', () => ({ n: ++runs }), 2120);
  assert.equal(v1, v2);
  assert.equal(runs, 2);
  assert.equal(v3.n, 2);
});
