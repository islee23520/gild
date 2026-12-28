import { alpha } from './format.js';

export const GLASS_MODE_KEY = 'chat-layout.glass-mode';

export const GLASS_PRESETS = Object.freeze([
  Object.freeze({ id: 'off', label: '불투명', windowBlur: false, terminalOpacity: 1.0, bgAlpha: 1.0, chromeAlpha: 1.0, surfaceAlpha: 1.0 }),
  Object.freeze({ id: 'subtle', label: '약', windowBlur: true, terminalOpacity: 0.90, bgAlpha: 0.88, chromeAlpha: 0.84, surfaceAlpha: 0.90 }),
  Object.freeze({ id: 'medium', label: '중', windowBlur: true, terminalOpacity: 0.84, bgAlpha: 0.78, chromeAlpha: 0.72, surfaceAlpha: 0.84 }),
  Object.freeze({ id: 'deep', label: '강', windowBlur: true, terminalOpacity: 0.74, bgAlpha: 0.64, chromeAlpha: 0.58, surfaceAlpha: 0.74 }),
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

export const patchLayoutTreeForGlass = (tree, rawMode) => {
  if (!tree || typeof tree !== 'object') return null;
  const preset = getGlassPreset(rawMode, 'off');
  const next = JSON.parse(JSON.stringify(tree));
  next.window_blur = preset.windowBlur;
  next.terminal_opacity = preset.terminalOpacity;
  if (preset.windowBlur) next.background = '#00000000';
  else delete next.background;
  return next;
};
