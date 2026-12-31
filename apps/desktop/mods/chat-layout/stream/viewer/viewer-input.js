import { codeToHid, isImeTriggerKey } from './rv-keycodes.mjs';

const MOD_SHIFT = 1, MOD_CTRL = 2, MOD_ALT = 4, MOD_META = 8, MOD_CAPS = 16;
const KEY_DOWN = 1, KEY_REPEAT = 2, KEY_RELEASE_ALL = 8;
const IME_CODES = new Set(['HangulMode', 'Lang1', 'KanaMode']);
const IME_KEYS = new Set(['HangulMode', 'KanjiMode', 'KanaMode']);
const DOM_BTN = { 0: 0, 1: 2, 2: 1 };
const SWAP = { MetaLeft: 'ControlLeft', ControlLeft: 'MetaLeft', MetaRight: 'ControlRight', ControlRight: 'MetaRight' };

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const readMods = (e, swap) => {
  let m = 0;
  if (e.shiftKey) m |= MOD_SHIFT;
  if (e.ctrlKey) m |= swap ? MOD_META : MOD_CTRL;
  if (e.altKey) m |= MOD_ALT;
  if (e.metaKey) m |= swap ? MOD_CTRL : MOD_META;
  if (e.getModifierState?.('CapsLock')) m |= MOD_CAPS;
  return m;
};

const isImeSwitch = (e, rawAltRight) => {
  if (IME_CODES.has(e.code) || IME_KEYS.has(e.key)) return true;
  if (e.code === 'AltRight' && !rawAltRight) return true;
  try { return Boolean(isImeTriggerKey?.(e.code, e, { ctrlSpace: true, shiftSpace: true })); } catch { return false; }
};

export const createInputController = ({
  canvas, getState, onMouseMove, onMouseButton, onMouseWheel,
  onKeyEvent, onTextCommit, onImeToggle, onFocusChange,
}) => {
  let activeBtns = 0, pendingMove = null, moveRaf = 0, lastNorm = { xNorm: 32767, yNorm: 32767 };
  const suppressed = new Set();
  const offs = [];
  const on = (t, ev, fn, opts) => { t.addEventListener(ev, fn, opts); offs.push(() => t.removeEventListener(ev, fn, opts)); };

  const mapPt = (cx, cy) => {
    const r = canvas.getBoundingClientRect();
    const rw = Math.max(1, r.width), rh = Math.max(1, r.height);
    const cw = canvas.width || rw, ch = canvas.height || rh;
    const s = Math.min(rw / cw, rh / ch);
    const dw = cw * s, dh = ch * s;
    const lx = cx - r.left - (rw - dw) / 2, ly = cy - r.top - (rh - dh) / 2;
    return {
      xNorm: Math.round(clamp(lx / Math.max(1, dw), 0, 1) * 65535),
      yNorm: Math.round(clamp(ly / Math.max(1, dh), 0, 1) * 65535),
      inside: lx >= 0 && lx <= dw && ly >= 0 && ly <= dh,
    };
  };

  const flushMove = () => {
    if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
    if (!pendingMove) return;
    const m = pendingMove; pendingMove = null;
    const st = getState();
    if (st.controlEnabled) onMouseMove?.({ ...m, dispIdx: st.displayIdx | 0 });
  };

  const releaseAllKeys = () => {
    suppressed.clear(); activeBtns = 0; pendingMove = null;
    if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
    onKeyEvent?.({ hid: 0, modsMask: 0, flags: KEY_RELEASE_ALL });
  };

  const sendBtn = (e, stateVal, checkInside) => {
    const st = getState();
    if (!st.controlEnabled) { activeBtns = 0; return; }
    const btn = DOM_BTN[e.button];
    if (btn === undefined) return;
    const pt = mapPt(e.clientX, e.clientY);
    if (checkInside && !pt.inside) return;
    if (stateVal === 1) { e.preventDefault(); try { canvas.setPointerCapture(e.pointerId); } catch {} }
    else { try { if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId); } catch {} }
    lastNorm = { xNorm: pt.xNorm, yNorm: pt.yNorm };
    activeBtns = e.buttons & 0x07;
    flushMove();
    onMouseButton?.({ xNorm: pt.xNorm, yNorm: pt.yNorm, dispIdx: st.displayIdx | 0, btn, state: stateVal, modsMask: readMods(e, st.swapCmdCtrl) });
  };

  on(canvas, 'pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const st = getState();
    if (!st.controlEnabled) return;
    const pt = mapPt(e.clientX, e.clientY);
    if (!pt.inside && activeBtns === 0) return;
    lastNorm = { xNorm: pt.xNorm, yNorm: pt.yNorm };
    activeBtns = e.buttons & 0x07;
    pendingMove = { xNorm: pt.xNorm, yNorm: pt.yNorm, btnMask: activeBtns };
    if (!moveRaf) moveRaf = requestAnimationFrame(flushMove);
  });
  on(canvas, 'pointerdown', (e) => { if (e.pointerType === 'touch') return; canvas.focus({ preventScroll: true }); sendBtn(e, 1, true); });
  on(canvas, 'pointerup', (e) => { if (e.pointerType === 'touch') return; sendBtn(e, 0, false); });
  on(canvas, 'pointercancel', (e) => { if (e.pointerType === 'touch') return; sendBtn(e, 0, false); });
  on(canvas, 'contextmenu', (e) => e.preventDefault());

  on(canvas, 'wheel', (e) => {
    const st = getState();
    if (!st.controlEnabled) return;
    const pt = mapPt(e.clientX, e.clientY);
    if (!pt.inside) return;
    e.preventDefault(); flushMove();
    const mult = e.deltaMode === 2 ? 800 : 1;
    const dx = clamp(Math.round((e.deltaX || 0) * mult), -32767, 32767);
    const dy = clamp(Math.round((e.deltaY || 0) * mult), -32767, 32767);
    if (dx || dy) onMouseWheel?.({ xNorm: pt.xNorm, yNorm: pt.yNorm, dispIdx: st.displayIdx | 0, flags: e.deltaMode === 1 ? 0 : 1, dx, dy });
  }, { passive: false });

  const isFormTarget = (el) => {
    const tag = String(el?.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  };

  on(window, 'keydown', (e) => {
    const st = getState();
    if (!st.controlEnabled || isFormTarget(e.target)) return;
    if (st.bindTargetIme && isImeSwitch(e, st.rawAltRight)) {
      e.preventDefault(); e.stopPropagation(); suppressed.add(e.code);
      if (!e.repeat) onImeToggle?.();
      return;
    }
    const hid = codeToHid(st.swapCmdCtrl ? (SWAP[e.code] || e.code) : e.code);
    if (!hid) return;
    e.preventDefault(); e.stopPropagation();
    onKeyEvent?.({ hid, modsMask: readMods(e, st.swapCmdCtrl), flags: KEY_DOWN | (e.repeat ? KEY_REPEAT : 0) });
  }, true);

  on(window, 'keyup', (e) => {
    if (suppressed.delete(e.code)) { e.preventDefault(); e.stopPropagation(); return; }
    const st = getState();
    if (!st.controlEnabled || isFormTarget(e.target)) return;
    const hid = codeToHid(st.swapCmdCtrl ? (SWAP[e.code] || e.code) : e.code);
    if (!hid) return;
    e.preventDefault(); e.stopPropagation();
    onKeyEvent?.({ hid, modsMask: readMods(e, st.swapCmdCtrl), flags: 0 });
  }, true);

  on(canvas, 'compositionend', (e) => {
    const st = getState();
    if (st.controlEnabled && !st.bindTargetIme && e.data) onTextCommit?.(String(e.data));
  });
  on(canvas, 'focus', () => onFocusChange?.(true));
  const lose = () => { releaseAllKeys(); onFocusChange?.(false); };
  on(canvas, 'blur', lose);
  on(window, 'blur', lose);
  on(document, 'visibilitychange', () => { if (document.hidden) lose(); });

  return { releaseAllKeys, getLastNorm: () => lastNorm, dispose: () => { releaseAllKeys(); for (const off of offs) off(); } };
};
