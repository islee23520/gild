import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  SLIM_DRAFT_MAX_LEN,
  composerNeedsLayoutNotify,
  isSlimComposerMode,
  resolveComposerAutoGrow,
  syncComposerAutoGrow,
  toggleComposerExpanded,
} from '../mods/chat-layout/lib/composer-layout.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('isSlimComposerMode uses 1-row slim bar when idle/short and expands on newline, length, attachment, menu, or toggle', () => {
  assert.equal(isSlimComposerMode({ draft: '' }), true);
  assert.equal(isSlimComposerMode({ draft: '짧은 응답 메시지' }), true);
  assert.equal(isSlimComposerMode({ draft: 'a'.repeat(SLIM_DRAFT_MAX_LEN) }), false);
  assert.equal(isSlimComposerMode({ draft: 'line 1\nline 2' }), false);
  assert.equal(isSlimComposerMode({ draft: '', attachmentsCount: 1 }), false);
  assert.equal(isSlimComposerMode({ draft: '', anyMenu: true }), false);
  assert.equal(isSlimComposerMode({ draft: '', composerExpanded: true }), false);
});

test('composerNeedsLayoutNotify triggers on empty/non-empty and slim/expanded threshold crossings', () => {
  assert.equal(composerNeedsLayoutNotify('', 'a'), true);
  assert.equal(composerNeedsLayoutNotify('a', 'ab'), false);
  assert.equal(composerNeedsLayoutNotify('hello', 'hello\nworld'), true);
  assert.equal(composerNeedsLayoutNotify('a'.repeat(SLIM_DRAFT_MAX_LEN - 1), 'a'.repeat(SLIM_DRAFT_MAX_LEN)), true);
  assert.equal(composerNeedsLayoutNotify('a'.repeat(SLIM_DRAFT_MAX_LEN), 'a'.repeat(SLIM_DRAFT_MAX_LEN + 5)), false);
});

test('resolveComposerAutoGrow and toggleComposerExpanded switch cleanly between compact and expanded rows', () => {
  assert.deepEqual(resolveComposerAutoGrow({ feedHeight: 540, composerExpanded: false }), { minRows: 1, maxRows: 3 });
  assert.deepEqual(resolveComposerAutoGrow({ feedHeight: 800, composerExpanded: false }), { minRows: 1, maxRows: 4 });
  const exp = resolveComposerAutoGrow({ feedHeight: 900, composerExpanded: true });
  assert.equal(exp.minRows, 3);
  assert.ok(exp.maxRows >= 6 && exp.maxRows <= 10);

  const calls = [];
  let notified = 0;
  let focused = 0;
  const view = {
    feedHeight: 800,
    composerExpanded: false,
    ta: {
      set_auto_grow: (a, b) => calls.push([a, b]),
      focus: () => { focused += 1; },
    },
  };
  assert.equal(syncComposerAutoGrow(view), true);
  assert.equal(syncComposerAutoGrow(view), false); // idempotent
  assert.deepEqual(calls, [[1, 4]]);

  const persisted = [];
  assert.equal(toggleComposerExpanded(view, { notify: () => { notified += 1; } }, (v) => persisted.push(v)), true);
  assert.equal(focused, 1);
  assert.equal(notified, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0], 3);
  assert.deepEqual(persisted, [true]);
});

test('Desktop composer.js, composer-controls.js, settings-store.js, and main.js persist composerExpanded across clears, sends, and restarts', () => {
  const readMod = (rel) => fs.readFileSync(path.join(ROOT, 'mods', 'chat-layout', rel), 'utf8');
  const composerJs = readMod('ui/composer.js');
  const controlsJs = readMod('ui/composer-controls.js');
  const settingsJs = readMod('lib/settings-store.js');
  const mainJs = readMod('main.js');

  assert.equal(composerJs.includes('isSlimComposerMode'), true);
  assert.equal(composerJs.includes('renderComposerSlimRow'), true);
  assert.equal(composerJs.includes('isComposerExpanded'), true);
  assert.equal(controlsJs.includes('composer-slim-row'), true);
  assert.equal(controlsJs.includes('composer-expand-btn'), true);
  assert.equal(controlsJs.includes('setComposerExpanded'), true);
  assert.equal(settingsJs.includes('composerExpanded'), true);
  assert.equal(mainJs.includes('composerNeedsLayoutNotify'), true);
  assert.equal(mainJs.includes('syncComposerAutoGrow'), true);
  assert.equal(mainJs.includes('this.composerExpanded = false'), false);
});
