import { alpha } from './format.js';

export const GLASS_MODE_KEY = 'chat-layout.glass-mode';

export const GLASS_PRESETS = Object.freeze([
  Object.freeze({ id: 'off', label: '불투명', windowBlur: false, terminalOpacity: 1.0, bgAlpha: 1.0, chromeAlpha: 1.0, surfaceAlpha: 1.0 }),
  Object.freeze({ id: 'subtle', label: '약', windowBlur: true, terminalOpacity: 0.90, bgAlpha: 0.98, chromeAlpha: 0.78, surfaceAlpha: 0.94 }),
  Object.freeze({ id: 'medium', label: '중', windowBlur: true, terminalOpacity: 0.84, bgAlpha: 0.96, chromeAlpha: 0.68, surfaceAlpha: 0.90 }),
  Object.freeze({ id: 'deep', label: '강', windowBlur: true, terminalOpacity: 0.74, bgAlpha: 0.92, chromeAlpha: 0.56, surfaceAlpha: 0.84 }),
]);

const PRESET_BY_ID = new Map(GLASS_PRESETS.map((p) => [p.id, p]));

export const normalizeGlassMode = (raw, fallback = 'medium') => {
  const key = String(raw || '').trim().toLowerCase();
  if (PRESET_BY_ID.has(key)) return key;
  return PRESET_BY_ID.has(fallback) ? fallback : 'off';
};

export const getGlassPreset = (raw, fallback = 'medium') =>
  PRESET_BY_ID.get(normalizeGlassMode(raw, fallback)) || GLASS_PRESETS[0];

export const applyGlassTheme = (t, rawMode) => {
  if (!t || typeof t !== 'object') return t;
  const mode = normalizeGlassMode(rawMode, 'off');
  if (mode === 'off') return t;
  const p = getGlassPreset(mode, 'off');
  const bgBase = t.background || '#0b0e14';
  const chromeBase = t.chrome || t.surface || bgBase;
  const canvasBase = t.canvas || chromeBase;
  const surfaceBase = t.surface || bgBase;
  const raisedBase = t.raised || surfaceBase;
  const popoverBase = t.popover || surfaceBase;
  return {
    ...t,
    background: alpha(bgBase, p.bgAlpha),
    canvas: alpha(canvasBase, p.chromeAlpha),
    chrome: alpha(chromeBase, p.chromeAlpha),
    surface: alpha(surfaceBase, p.surfaceAlpha),
    raised: alpha(raisedBase, Math.min(0.95, p.surfaceAlpha + 0.06)),
    popover: alpha(popoverBase, 0.94),
    glassMode: mode,
  };
};

const patchTerminalBlocks = (node, blurOn) => {
  if (!node || typeof node !== 'object') return;
  if (node.content && typeof node.content === 'object') {
    if (node.content.pane && typeof node.content.pane === 'object') {
      node.content.pane.background = blurOn ? '#00000000' : 'background';
    }
    if (node.content.terminal) {
      if (blurOn) node.background = '#00000000';
      else delete node.background;
    }
  }
  if (Array.isArray(node.children)) {
    for (const ch of node.children) patchTerminalBlocks(ch, blurOn);
  }
};

export const patchLayoutTreeForGlass = (tree, rawMode) => {
  if (!tree || typeof tree !== 'object') return null;
  const preset = getGlassPreset(rawMode, 'off');
  const next = JSON.parse(JSON.stringify(tree));
  next.window_blur = preset.windowBlur;
  next.terminal_opacity = preset.terminalOpacity;
  if (preset.windowBlur) next.background = '#00000000';
  else delete next.background;
  patchTerminalBlocks(next, preset.windowBlur);
  return next;
};

export const buildHerdrThemeFromTokens = (tokens) => {
  if (!tokens || typeof tokens !== 'object' || !tokens.background) return null;
  const bg = tokens.background;
  const fg = tokens.foreground || '#ececee';
  const ansi = [];
  for (let i = 0; i < 16; i += 1) {
    ansi.push(tokens[`ansi${i}`] || (i === 0 ? bg : (i === 7 || i === 15 ? fg : (tokens.accent || fg))));
  }
  return {
    background: bg,
    foreground: fg,
    selection: tokens.selected || tokens.border || '#27272a',
    cursor: tokens.accent || fg,
    ansi,
    colors: {
      canvas: bg,
      chrome: tokens.chrome || bg,
      surface: tokens.surface || tokens.raised || bg,
      popover: tokens.popover || tokens.surface || bg,
      raised: tokens.raised || tokens.surface || bg,
      hover: tokens.hover || tokens.border || bg,
      selected: tokens.selected || tokens.border || bg,
      border: tokens.border || '#222226',
      input: tokens.input || tokens.raised || bg,
      muted: tokens.muted || fg,
      dim: tokens.dim || tokens.muted || fg,
      accent: tokens.accent || '#60a5fa',
      accent_foreground: tokens.accentFg || bg,
      solid: fg,
      solid_foreground: bg,
      working: tokens.working || tokens.yellow || '#fcd34d',
      blocked: tokens.blocked || tokens.error || '#f87171',
      done: tokens.done || tokens.green || '#6ee7b7',
    },
  };
};

export const syncTerminalThemeFromTokens = async (tokens, { appHome, writeTextFile, run } = {}) => {
  const doc = buildHerdrThemeFromTokens(tokens);
  if (!doc || typeof appHome !== 'function' || typeof writeTextFile !== 'function') return false;
  const rawName = String(tokens?.name || 'gildd-live').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  const name = rawName && rawName !== 'default' ? rawName : 'gildd-live';
  const outPath = `${appHome().replace(/[\\/]+$/, '')}/themes/${name}.json`;
  try {
    await writeTextFile(outPath, JSON.stringify(doc, null, 2) + '\n');
    run?.('app.theme', { name });
    return true;
  } catch {
    return false;
  }
};
