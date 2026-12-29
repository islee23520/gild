import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DRAFTS_KEY,
  clearSessionDraft,
  extractTerminalDraft,
  removeSharedDraft,
  switchViewDraftState,
  syncExternalDraftClear,
  updateActiveAttachments,
  updateActiveDraft,
} from '../mods/chat-layout/lib/draft-sync.js';
import { COMPOSER_INSERT_KEY, TARGET_KEY } from '../mods/chat-layout/lib/channels.js';
import { COMPOSER_INSERT_TTL_MS, consumeComposerInsert, emitComposerInsert } from '../mods/chat-layout/lib/composer-insert.js';

test('drafts and attachments stay isolated per session across switches', () => {
  const bag = new Map();
  const shared = (k) => bag.get(k);
  const setShared = (k, v) => bag.set(k, v);
  const taLog = [];
  const view = {
    draft: '',
    attachments: [],
    syncingDraft: false,
    slashManualOpen: true,
    fileManualOpen: true,
    ta: { set_value: (v) => taLog.push({ v, syncing: view.syncingDraft }) },
  };

  updateActiveDraft(view, 't1', 'hello from t1', { setShared });
  view.attachments = [{ id: 1, name: 'a.png' }];
  updateActiveAttachments(view, 't1');
  assert.deepEqual(shared(DRAFTS_KEY), { t1: 'hello from t1' });

  switchViewDraftState(view, 't1', 't2', { shared, setShared });
  assert.equal(view.draft, '');
  assert.deepEqual(view.attachments, []);
  assert.equal(view.slashManualOpen, false);
  assert.equal(view.fileManualOpen, false);
  assert.equal(taLog.at(-1).syncing, true);
  assert.equal(taLog.at(-1).v, '');

  updateActiveDraft(view, 't2', 'draft for t2', { setShared });
  assert.deepEqual(shared(DRAFTS_KEY), { t1: 'hello from t1', t2: 'draft for t2' });

  switchViewDraftState(view, 't2', 't1', { shared, setShared });
  assert.equal(view.draft, 'hello from t1');
  assert.deepEqual(view.attachments, [{ id: 1, name: 'a.png' }]);

  clearSessionDraft(view, 't1', { setShared });
  assert.deepEqual(shared(DRAFTS_KEY), { t2: 'draft for t2' });
});

test('removeSharedDraft and syncExternalDraftClear synchronize Terminal clears back to Chat', () => {
  const bag = new Map();
  const shared = (k) => bag.get(k);
  const setShared = (k, v) => bag.set(k, v);
  let taValue = 'pending';
  const view = {
    draft: 'pending',
    draftsByAddr: new Map([['t1', 'pending']]),
    syncingDraft: false,
    ta: { set_value: (v) => { taValue = v; } },
  };
  bag.set(DRAFTS_KEY, { t1: 'pending', t2: 'other' });
  removeSharedDraft('t1', { shared, setShared });
  assert.deepEqual(shared(DRAFTS_KEY), { t2: 'other' });
  assert.equal(syncExternalDraftClear(view, 't1', shared(DRAFTS_KEY)), true);
  assert.equal(view.draft, '');
  assert.equal(taValue, '');
  assert.equal(syncExternalDraftClear(view, 't1', shared(DRAFTS_KEY)), false);
});

test('syncExternalDraftClear does not wipe locally typed debounced draft before flush', () => {
  const bag = new Map([[DRAFTS_KEY, {}]]);
  const shared = (k) => bag.get(k);
  const setShared = (k, v) => bag.set(k, v);
  let taValue = 'h';
  const view = {
    draft: 'h',
    _draftDirty: true,
    draftsByAddr: new Map([['t1', 'h']]),
    syncingDraft: false,
    ta: { value: () => taValue, set_value: (v) => { taValue = v; } },
  };
  // Before 300ms debounce publishes DRAFTS_KEY, render must NOT wipe the textarea
  assert.equal(syncExternalDraftClear(view, 't1', shared(DRAFTS_KEY)), false);
  assert.equal(view.draft, 'h');
  assert.equal(taValue, 'h');

  // Once debounced flush runs, DRAFTS_KEY contains the draft and _draftDirty clears
  updateActiveDraft(view, 't1', 'hello', { setShared });
  taValue = 'hello';
  assert.equal(view._draftDirty, false);
  assert.deepEqual(shared(DRAFTS_KEY), { t1: 'hello' });
  assert.equal(syncExternalDraftClear(view, 't1', shared(DRAFTS_KEY)), false);

  // External clear from Terminal bar still synchronizes cleanly afterward
  removeSharedDraft('t1', { shared, setShared });
  assert.equal(syncExternalDraftClear(view, 't1', shared(DRAFTS_KEY)), true);
  assert.equal(view.draft, '');
  assert.equal(taValue, '');
});

test('extractTerminalDraft detects active prompt text inside input rules and ignores submitted messages', () => {
  const withDraft = [
    'Previous reply line',
    '──────────────────────────',
    '\x1b[36m> checking build status\x1b[0m',
    '──────────────────────────',
    '● READY · ? for shortcuts · ctx 21%',
  ].join('\n');
  assert.equal(extractTerminalDraft(withDraft, 'older prompt'), 'checking build status');
  assert.equal(extractTerminalDraft(withDraft, 'checking build status right now'), '');

  const noBox = [
    '> submitted prompt in scrollback',
    '● WORKING · esc to cancel',
  ].join('\n');
  assert.equal(extractTerminalDraft(noBox, 'other'), '');

  const placeholder = [
    '──────────────────────────',
    '❯ Type your message',
    '──────────────────────────',
    'esc to cancel',
  ].join('\n');
  assert.equal(extractTerminalDraft(placeholder), '');

  const empty = ['──────────────────────────', '>   ', '──────────────────────────', '● WORKING'].join('\n');
  assert.equal(extractTerminalDraft(empty), '');
});

test('emitComposerInsert and consumeComposerInsert enforce strict addr matching, consume-and-clear, TTL expiry, and render-order draft isolation', () => {
  const bag = new Map();
  const shared = (k) => bag.get(k);
  const setShared = (k, v) => bag.set(k, v);

  // Rejects empty addr when TARGET_KEY is also unset
  assert.equal(emitComposerInsert(setShared, '', 'browser ctx', { sharedFn: shared, now: 1000 }), false);
  assert.equal(shared(COMPOSER_INSERT_KEY), undefined);

  // Falls back to TARGET_KEY when explicit addr omitted
  bag.set(TARGET_KEY, 't1');
  assert.equal(emitComposerInsert(setShared, '', 'browser ctx', { sharedFn: shared, now: 1000 }), true);
  assert.equal(shared(COMPOSER_INSERT_KEY).addr, 't1');
  assert.equal(shared(COMPOSER_INSERT_KEY).createdAt, 1000);

  // Wrong session does NOT consume or pollute its own draft
  const view = { draft: 'draft-t2', draftsByAddr: new Map([['t2', 'draft-t2']]), ta: { set_value() {} }, focusComposer() {} };
  assert.equal(consumeComposerInsert(view, null, { address: 't2' }, shared(COMPOSER_INSERT_KEY), {
    setSharedFn: setShared, updateDraftFn: updateActiveDraft, now: 2000,
  }), false);
  assert.equal(view.draft, 'draft-t2');
  assert.equal(shared(COMPOSER_INSERT_KEY).addr, 't1');

  // Switching to t1 runs switchViewDraftState BEFORE consumeComposerInsert -> preserves t2 draft & clears COMPOSER_INSERT_KEY
  switchViewDraftState(view, 't2', 't1', { shared, setShared });
  assert.equal(view.draft, '');
  assert.equal(consumeComposerInsert(view, null, { address: 't1' }, shared(COMPOSER_INSERT_KEY), {
    setSharedFn: setShared, updateDraftFn: updateActiveDraft, now: 2000,
  }), true);
  assert.equal(view.draft, 'browser ctx ');
  assert.equal(view.draftsByAddr.get('t2'), 'draft-t2');
  assert.equal(shared(COMPOSER_INSERT_KEY), null);

  // Brand new remounted view sees null -> zero replay
  const remounted = { draft: '', ta: { set_value() {} } };
  assert.equal(consumeComposerInsert(remounted, null, { address: 't1' }, shared(COMPOSER_INSERT_KEY), {
    setSharedFn: setShared, updateDraftFn: updateActiveDraft, now: 2500,
  }), false);
  assert.equal(remounted.draft, '');

  // Stale TTL payload is purged without injecting
  emitComposerInsert(setShared, 't1', 'stale ctx', { now: 1000 });
  assert.equal(consumeComposerInsert(remounted, null, { address: 't1' }, shared(COMPOSER_INSERT_KEY), {
    setSharedFn: setShared, updateDraftFn: updateActiveDraft, now: 1000 + COMPOSER_INSERT_TTL_MS + 1,
  }), false);
  assert.equal(remounted.draft, '');
  assert.equal(shared(COMPOSER_INSERT_KEY), null);

  // Wildcard empty-addr payload is purged without injecting
  setShared(COMPOSER_INSERT_KEY, { seq: 999, addr: '', text: 'wildcard', createdAt: 3000 });
  assert.equal(consumeComposerInsert(remounted, null, { address: 't1' }, shared(COMPOSER_INSERT_KEY), {
    setSharedFn: setShared, updateDraftFn: updateActiveDraft, now: 3001,
  }), false);
  assert.equal(remounted.draft, '');
  assert.equal(shared(COMPOSER_INSERT_KEY), null);
});
