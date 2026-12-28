import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GLASS_PRESETS,
  applyGlassTheme,
  normalizeGlassMode,
  patchLayoutTreeForGlass,
} from '../mods/chat-layout/lib/glass-mode.js';
import { detectCursorIndex } from '../mods/chat-layout/lib/answer-screen.js';

test('glass-mode presets apply translucent surfaces while preserving opaque foreground text', () => {
  assert.equal(GLASS_PRESETS.length, 4);
  assert.equal(normalizeGlassMode('medium'), 'medium');
  assert.equal(normalizeGlassMode('unknown', 'off'), 'off');

  const base = {
    background: '#05182e',
    canvas: '#031222',
    chrome: '#031222',
    surface: '#0a2540',
    raised: '#0d2e4f',
    popover: '#0a2540',
    foreground: '#f6dcac',
    accent: '#faa968',
  };
  assert.deepEqual(applyGlassTheme(base, 'off'), base);

  const glass = applyGlassTheme(base, 'medium');
  assert.equal(glass.foreground, '#f6dcac');
  assert.equal(glass.accent, '#faa968');
  assert.equal(glass.background.length, 9);
  assert.equal(glass.chrome.length, 9);
  assert.equal(glass.glassMode, 'medium');

  const patched = patchLayoutTreeForGlass({ id: 'root', type: 'column' }, 'medium');
  assert.equal(patched.window_blur, true);
  assert.equal(patched.terminal_opacity, 0.84);
  assert.equal(patched.background, '#00000000');

  const opaque = patchLayoutTreeForGlass(patched, 'off');
  assert.equal(opaque.window_blur, false);
  assert.equal(opaque.terminal_opacity, 1.0);
  assert.equal('background' in opaque, false);
});

test('detectCursorIndex handles boxed borders and filled radio markers in TUI prompts', () => {
  const boxed = [
    '│ Choose an option:',
    '│   1. First option',
    '│ ❯ 2. Second option',
    '│   3. Third option',
  ].join('\n');
  assert.equal(detectCursorIndex(boxed), 1);

  const radio = [
    '  ○ 1. Alpha',
    '  ○ 2. Beta',
    '  ● 3. Gamma',
  ].join('\n');
  assert.equal(detectCursorIndex(radio), 2);
});
