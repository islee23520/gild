import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { switchViewDraftState, syncExternalDraftClear } from '../mods/chat-layout/lib/draft-sync.js';
import { loadFleetSessions } from '../mods/chat-layout/lib/fleet-sessions.js';

const MOD_DIR = fileURLToPath(new URL('../mods/chat-layout/', import.meta.url));

test('switchViewDraftState and syncExternalDraftClear defer ta.set_value out of render phase when defer is provided', () => {
  let inRender = true;
  let taVal = 'draft A';
  const calls = [];
  const timers = [];
  const defer = (fn) => timers.push(fn);

  const view = {
    draft: 'draft A',
    attachments: [],
    draftsByAddr: new Map([['t2', 'draft B']]),
    attachmentsByAddr: new Map(),
    ta: {
      value: () => taVal,
      set_value: (v) => {
        if (inRender) throw new Error('set_value cannot run during render or layout');
        calls.push(v);
        taVal = v;
      },
    },
  };

  switchViewDraftState(view, 't1', 't2', { setShared: () => {}, shared: () => ({ t2: 'draft B' }), defer });
  assert.equal(view.draft, 'draft B');
  assert.deepEqual(calls, []);
  assert.equal(timers.length, 1);

  inRender = false;
  timers.shift()();
  assert.deepEqual(calls, ['draft B']);
  assert.equal(taVal, 'draft B');

  inRender = true;
  const cleared = syncExternalDraftClear(view, 't2', {}, { defer });
  assert.equal(cleared, true);
  assert.equal(view.draft, '');
  assert.deepEqual(calls, ['draft B']);
  assert.equal(timers.length, 1);

  inRender = false;
  timers.shift()();
  assert.deepEqual(calls, ['draft B', '']);
  assert.equal(taVal, '');
});

test('back-to-back agent switches only apply the latest draft to TextareaState', () => {
  let taVal = '';
  const calls = [];
  const timers = [];
  const view = {
    draft: '',
    attachments: [],
    draftsByAddr: new Map([['a1', 'old draft'], ['a2', 'latest draft']]),
    attachmentsByAddr: new Map(),
    ta: {
      value: () => taVal,
      set_value: (v) => { calls.push(v); taVal = v; },
    },
  };
  const shared = () => ({ a1: 'old draft', a2: 'latest draft' });
  switchViewDraftState(view, 'a0', 'a1', { setShared: () => {}, shared, defer: (fn) => timers.push(fn) });
  switchViewDraftState(view, 'a1', 'a2', { setShared: () => {}, shared, defer: (fn) => timers.push(fn) });
  for (const fn of timers) fn();
  assert.deepEqual(calls, ['latest draft']);
  assert.equal(taVal, 'latest draft');
});

test('render-phase modules do not synchronously mutate TextareaState/InputState or create InputState during render', async () => {
  const feedSync = await fs.readFile(`${MOD_DIR}lib/feed-sync.js`, 'utf8');
  assert.match(feedSync, /switchViewDraftState\([^\n]*\{[^}\n]*defer/);
  assert.match(feedSync, /syncExternalDraftClear\([^\n]*\{[^}\n]*defer/);

  const composerInsert = await fs.readFile(`${MOD_DIR}lib/composer-insert.js`, 'utf8');
  assert.match(composerInsert, /if \(cx\?\.timer\?\.after\) cx\.timer\.after\(0, apply\)/);

  const answerCard = await fs.readFile(`${MOD_DIR}ui/answer-card.js`, 'utf8');
  assert.match(answerCard, /view\._renderCx\.timer\.after\(0, applyAns\)/);

  const rightSb = await fs.readFile(`${MOD_DIR}ui/right-sidebar.js`, 'utf8');
  assert.match(rightSb, /if \(deferCx\?\.timer\?\.after\) deferCx\.timer\.after\(0, syncVal\)/);
  assert.match(rightSb, /getTabSearchInput\(view, activeTab, cx\)/);

  const artViewer = await fs.readFile(`${MOD_DIR}ui/artifact-viewer.js`, 'utf8');
  assert.doesNotMatch(artViewer, /const reviewInput = canApprove && view\.artReviewOpen \? ensureReviewInput\(view\)/);

  const depthViewer = await fs.readFile(`${MOD_DIR}ui/feed-artifact-depth.js`, 'utf8');
  assert.doesNotMatch(depthViewer, /const reviewInput = canApprove && view\.artReviewOpen \? ensureDepthReviewInput\(view\)/);

  const doriCards = await fs.readFile(`${MOD_DIR}ui/dori-slack-cards.js`, 'utf8');
  assert.match(doriCards, /if \(force\) cx\.notify\(\)/);
});

test('loadFleetSessions does not call cx.notify() synchronously during initial render load (force=false)', async () => {
  let syncNotified = 0;
  let asyncNotified = 0;
  let spawnedTask = null;
  const view = {};
  const cx = {
    notify: () => { syncNotified += 1; },
    spawn: (fn) => { spawnedTask = fn; },
  };
  const ok = loadFleetSessions(view, cx, {
    checking: () => false,
    machines: () => [],
    appHome: () => '/tmp',
    exec: async () => ({ code: 0, stdout: '[]' }),
  }, { force: false });
  assert.equal(ok, true);
  assert.equal(syncNotified, 0);
  assert.equal(typeof spawnedTask, 'function');
  await spawnedTask({ notify: () => { asyncNotified += 1; } });
  assert.ok(asyncNotified >= 1);
  assert.equal(view.fleetSessions.loading, false);
});
