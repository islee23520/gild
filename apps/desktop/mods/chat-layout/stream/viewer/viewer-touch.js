import { codeToHid } from './rv-keycodes.mjs';
import { createViewportZoom } from './viewer-zoom.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const KEY_DOWN = 1;
const MOBILE_KEYS = [
  ['한/영', 'ime'], ['Esc', 'Escape'], ['Tab', 'Tab'], ['⌫', 'Backspace'], ['Enter', 'Enter'],
  ['↑', 'ArrowUp'], ['↓', 'ArrowDown'], ['←', 'ArrowLeft'], ['→', 'ArrowRight'],
];

export const createTouchController = ({
  canvas, bar, cursorEl, kbdInput, getState, onMouseMove, onMouseButton, onMouseWheel, onKeyEvent, onTextCommit, onImeToggle, onToast,
}) => {
  const isTouchEnv = Boolean(window.__RV_CONFIG__?.mobile) || navigator.maxTouchPoints > 0;
  if (!isTouchEnv || !bar) return { dispose() {} };
  bar.classList.remove('is-hidden');

  const inputBar = document.getElementById('mobile-input-bar');
  const sendBtn = document.getElementById('mobile-send');
  const sendEnterBtn = document.getElementById('mobile-send-enter');
  const closeKbdBtn = document.getElementById('mobile-kbd-close');
  const zoom = createViewportZoom({ minScale: 1, maxScale: 4 });

  let mode = window.__RV_CONFIG__?.touchMode === 'direct_explicit' ? 'direct' : 'trackpad';
  let vx = 32767, vy = 32767, stickyMods = 0, hwMouseActive = false;
  let tapCount = 0, lastTapAt = 0, longTimer = 0, dragging = false, moved = false;
  let p0 = null, two = null;
  const offs = [];
  const on = (t, ev, fn, opts) => { if (!t) return; t.addEventListener(ev, fn, opts); offs.push(() => t.removeEventListener(ev, fn, opts)); };

  const viewBox = () => ({ vw: Math.max(1, window.innerWidth), vh: Math.max(1, window.innerHeight) });
  const mapPt = (cx, cy) => {
    const r = canvas.getBoundingClientRect();
    const rw = Math.max(1, r.width), rh = Math.max(1, r.height);
    const cw = canvas.width || rw, ch = canvas.height || rh;
    const s = Math.min(rw / cw, rh / ch), dw = cw * s, dh = ch * s;
    const lx = cx - r.left - (rw - dw) / 2, ly = cy - r.top - (rh - dh) / 2;
    return {
      xNorm: Math.round(clamp(lx / Math.max(1, dw), 0, 1) * 65535),
      yNorm: Math.round(clamp(ly / Math.max(1, dh), 0, 1) * 65535),
      dw: Math.max(1, dw), dh: Math.max(1, dh),
      ox: r.left + (rw - dw) / 2, oy: r.top + (rh - dh) / 2,
    };
  };

  let zoomBtn = null;
  const applyZoom = () => {
    canvas.style.transform = zoom.toCssTransform();
    const pct = Math.round(zoom.getState().scale * 100);
    if (zoomBtn) { zoomBtn.textContent = `${pct}%`; zoomBtn.setAttribute('aria-pressed', String(pct > 100)); }
    syncCursor();
  };

  const syncCursor = () => {
    if (!cursorEl) return;
    const show = mode === 'trackpad' && !hwMouseActive;
    cursorEl.classList.toggle('is-hidden', !show);
    if (!show) return;
    const m = mapPt(0, 0);
    cursorEl.style.left = `${m.ox + (vx / 65535) * m.dw}px`;
    cursorEl.style.top = `${m.oy + (vy / 65535) * m.dh}px`;
  };

  const clickAt = (xNorm, yNorm, btn = 0, count = 1) => {
    const st = getState();
    if (!st.controlEnabled) return;
    const d = st.displayIdx | 0;
    onMouseMove?.({ xNorm, yNorm, dispIdx: d, btnMask: 0 });
    for (let i = 0; i < count; i += 1) {
      onMouseButton?.({ xNorm, yNorm, dispIdx: d, btn, state: 1, modsMask: stickyMods });
      onMouseButton?.({ xNorm, yNorm, dispIdx: d, btn, state: 0, modsMask: stickyMods });
    }
  };
  const sendHidKey = (code) => {
    const hid = codeToHid(code);
    if (!hid) return;
    onKeyEvent?.({ hid, modsMask: stickyMods, flags: KEY_DOWN });
    onKeyEvent?.({ hid, modsMask: stickyMods, flags: 0 });
  };
  const clearLong = () => { if (longTimer) { clearTimeout(longTimer); longTimer = 0; } };

  on(canvas, 'pointermove', (e) => { if (e.pointerType === 'mouse') { hwMouseActive = true; syncCursor(); } });

  on(canvas, 'touchstart', (e) => {
    hwMouseActive = false;
    e.preventDefault(); clearLong();
    if (e.touches.length === 2) {
      p0 = null; dragging = false;
      const [a, b] = e.touches;
      const mx = (a.clientX + b.clientX) / 2, my = (a.clientY + b.clientY) / 2;
      two = { mx, my, prevX: mx, prevY: my, dist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY), startScale: zoom.getState().scale, gesture: '', moved: false };
      return;
    }
    if (e.touches.length !== 1) return;
    const t = e.touches[0], pt = mapPt(t.clientX, t.clientY);
    p0 = { x: t.clientX, y: t.clientY, xNorm: pt.xNorm, yNorm: pt.yNorm };
    moved = false; dragging = false;
    longTimer = setTimeout(() => {
      if (!p0 || moved || !getState().controlEnabled) return;
      if (mode === 'trackpad') {
        dragging = true;
        onMouseButton?.({ xNorm: vx, yNorm: vy, dispIdx: getState().displayIdx | 0, btn: 0, state: 1, modsMask: stickyMods });
        onToast?.('드래그 시작');
      } else {
        moved = true; clickAt(p0.xNorm, p0.yNorm, 1, 1); onToast?.('우클릭 전송');
      }
    }, 400);
  }, { passive: false });

  on(canvas, 'touchmove', (e) => {
    const st = getState();
    e.preventDefault();
    if (e.touches.length === 2 && two) {
      const [a, b] = e.touches;
      const mx = (a.clientX + b.clientX) / 2, my = (a.clientY + b.clientY) / 2;
      const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
      const { vw, vh } = viewBox();
      if (!two.gesture) {
        if (Math.abs(dist - two.dist) >= 10 || Math.abs(dist / Math.max(1, two.dist) - 1) >= 0.06) two.gesture = 'pinch';
        else if (Math.hypot(mx - two.mx, my - two.my) >= 8) two.gesture = zoom.getState().scale > 1.02 ? 'pan' : 'scroll';
      }
      if (two.gesture === 'pinch') {
        two.moved = true;
        zoom.zoomAt(two.startScale * (dist / Math.max(1, two.dist)), mx, my, vw, vh);
        zoom.panBy(mx - two.prevX, my - two.prevY, vw, vh);
        two.prevX = mx; two.prevY = my; applyZoom();
      } else if (two.gesture === 'pan') {
        two.moved = true;
        zoom.panBy(mx - two.prevX, my - two.prevY, vw, vh);
        two.prevX = mx; two.prevY = my; applyZoom();
      } else if (two.gesture === 'scroll' && st.controlEnabled) {
        const dx = Math.round(two.prevX - mx), dy = Math.round(two.prevY - my);
        if (Math.abs(dx) >= 4 || Math.abs(dy) >= 4) {
          two.moved = true; two.prevX = mx; two.prevY = my;
          const pt = mode === 'trackpad' ? { xNorm: vx, yNorm: vy } : mapPt(mx, my);
          onMouseWheel?.({ xNorm: pt.xNorm, yNorm: pt.yNorm, dispIdx: st.displayIdx | 0, flags: 1, dx: clamp(dx * 2, -600, 600), dy: clamp(dy * 2, -600, 600) });
        }
      }
      return;
    }
    if (e.touches.length !== 1 || !p0 || !st.controlEnabled) return;
    const t = e.touches[0], dx = t.clientX - p0.x, dy = t.clientY - p0.y;
    if (!moved && Math.hypot(dx, dy) < 6) return;
    moved = true; clearLong();
    const d = st.displayIdx | 0;
    if (mode === 'trackpad') {
      const m = mapPt(t.clientX, t.clientY), sc = zoom.getState().scale;
      const baseW = Math.max(1, m.dw / sc), baseH = Math.max(1, m.dh / sc);
      vx = clamp(Math.round(vx + (dx * 1.45 / baseW) * 65535), 0, 65535);
      vy = clamp(Math.round(vy + (dy * 1.45 / baseH) * 65535), 0, 65535);
      p0.x = t.clientX; p0.y = t.clientY;
      const { vw, vh } = viewBox();
      if (sc > 1.02 && zoom.ensurePointVisible(m.ox + (vx / 65535) * m.dw, m.oy + (vy / 65535) * m.dh, vw, vh)) applyZoom();
      else syncCursor();
      onMouseMove?.({ xNorm: vx, yNorm: vy, dispIdx: d, btnMask: dragging ? 1 : 0 });
    } else {
      const pt = mapPt(t.clientX, t.clientY);
      if (!dragging) {
        dragging = true;
        onMouseMove?.({ xNorm: p0.xNorm, yNorm: p0.yNorm, dispIdx: d, btnMask: 0 });
        onMouseButton?.({ xNorm: p0.xNorm, yNorm: p0.yNorm, dispIdx: d, btn: 0, state: 1, modsMask: stickyMods });
      }
      onMouseMove?.({ xNorm: pt.xNorm, yNorm: pt.yNorm, dispIdx: d, btnMask: 1 });
      p0.xNorm = pt.xNorm; p0.yNorm = pt.yNorm;
    }
  }, { passive: false });

  on(canvas, 'touchend', (e) => {
    const st = getState();
    clearLong();
    if (two && e.touches.length === 0) {
      if (!two.moved && st.controlEnabled) clickAt(vx, vy, 1, 1);
      two = null; return;
    }
    if (!p0 || e.touches.length > 0) return;
    const cur = p0; p0 = null;
    if (!st.controlEnabled) return;
    if (dragging) {
      dragging = false;
      const xN = mode === 'trackpad' ? vx : cur.xNorm, yN = mode === 'trackpad' ? vy : cur.yNorm;
      onMouseButton?.({ xNorm: xN, yNorm: yN, dispIdx: st.displayIdx | 0, btn: 0, state: 0, modsMask: stickyMods });
      return;
    }
    if (!moved) {
      const now = Date.now();
      tapCount = (now - lastTapAt) < 300 ? tapCount + 1 : 1;
      lastTapAt = now;
      clickAt(mode === 'trackpad' ? vx : cur.xNorm, mode === 'trackpad' ? vy : cur.yNorm, 0, tapCount >= 2 ? 2 : 1);
    }
  });

  const mkBtn = (label, onClick, toggle = false) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label;
    if (toggle) b.setAttribute('aria-pressed', 'false');
    b.onclick = () => onClick(b);
    return b;
  };
  const setInputOpen = (open) => {
    inputBar?.classList.toggle('is-hidden', !open);
    kbdBtn.setAttribute('aria-pressed', String(Boolean(open)));
    if (open && kbdInput) { kbdInput.focus(); } else kbdInput?.blur?.();
  };
  const kbdBtn = mkBtn('입력창', () => setInputOpen(inputBar?.classList.contains('is-hidden')), true);
  const modeBtn = mkBtn(mode === 'trackpad' ? '트랙패드' : '직접 탭', (b) => {
    mode = mode === 'direct' ? 'trackpad' : 'direct';
    b.textContent = mode === 'trackpad' ? '트랙패드' : '직접 탭';
    b.setAttribute('aria-pressed', String(mode === 'trackpad'));
    syncCursor(); onToast?.(mode === 'trackpad' ? '트랙패드 모드 (1손 이동·탭 클릭·핀치 줌)' : '직접 탭 모드 (탭 클릭·길게 우클릭·핀치 줌)');
  }, true);
  modeBtn.setAttribute('aria-pressed', String(mode === 'trackpad'));
  const stepZoom = (delta) => {
    const { vw, vh } = viewBox();
    const cur = zoom.getState().scale;
    const next = delta === 0 ? (cur > 1.05 ? 1 : 2) : clamp(cur + delta, 1, 4);
    if (next <= 1.03) zoom.reset(); else zoom.zoomAt(next, vw / 2, vh / 2, vw, vh);
    applyZoom();
  };
  zoomBtn = mkBtn('100%', () => stepZoom(0), true);
  const zInBtn = mkBtn('+', () => stepZoom(0.5));
  const zOutBtn = mkBtn('-', () => stepZoom(-0.5));
  const rclickBtn = mkBtn('우클릭', () => clickAt(vx, vy, 1, 1));
  const ctrlBtn = mkBtn('Ctrl', (b) => { stickyMods ^= 2; b.setAttribute('aria-pressed', String(Boolean(stickyMods & 2))); }, true);
  const metaBtn = mkBtn('⌘', (b) => { stickyMods ^= 8; b.setAttribute('aria-pressed', String(Boolean(stickyMods & 8))); }, true);
  const keyBtns = MOBILE_KEYS.map(([lbl, code]) => mkBtn(lbl, () => {
    if (code === 'ime') return onImeToggle?.();
    sendHidKey(code);
    if (stickyMods) { stickyMods = 0; ctrlBtn.setAttribute('aria-pressed', 'false'); metaBtn.setAttribute('aria-pressed', 'false'); }
  }));
  bar.replaceChildren(kbdBtn, modeBtn, zoomBtn, zInBtn, zOutBtn, rclickBtn, ctrlBtn, metaBtn, ...keyBtns);

  const commitInput = (withEnter = false) => {
    const txt = String(kbdInput?.value || '');
    if (kbdInput) kbdInput.value = '';
    if (txt) onTextCommit?.(txt);
    if (withEnter) sendHidKey('Enter');
    kbdInput?.focus?.();
  };
  on(sendBtn, 'click', () => commitInput(false));
  on(sendEnterBtn, 'click', () => commitInput(true));
  on(closeKbdBtn, 'click', () => setInputOpen(false));
  on(kbdInput, 'keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); commitInput(true); }
    else if (e.key === 'Backspace' && !kbdInput.value) sendHidKey('Backspace');
  });
  on(window, 'resize', () => { zoom.reset(); applyZoom(); });
  syncCursor();
  return { dispose: () => { clearLong(); zoom.reset(); canvas.style.transform = ''; for (const off of offs) off(); } };
};
