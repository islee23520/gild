export function createMarkupEngine({ canvas, frame, onChange }) {
  const ctx = canvas.getContext('2d');
  let items = [], selectedId = null, nextSeq = 1, tool = 'select', color = '#8c63f5', brushSize = 14;
  let zoom = 1, panX = 0, panY = 0, drag = null, spaceHeld = false;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const boxOf = (it) => {
    if (it.kind === 'box') {
      const [x0, y0, x1, y1] = it.rect;
      return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
    }
    if (it.kind === 'arrow') {
      const [x0, y0, x1, y1] = it.rect;
      return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of it.points || []) {
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
    }
    if (!Number.isFinite(x0)) return { x: 0, y: 0, w: 0, h: 0 };
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
  };

  const pinAnchor = (it) => {
    if (it.kind === 'arrow') return [it.rect[0], it.rect[1]];
    const b = boxOf(it);
    return [b.x, b.y];
  };

  const baseScale = () => {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height || !frame.width || !frame.height) return { r, s: 1, ox: 0, oy: 0 };
    const s = Math.min(r.width / frame.width, r.height / frame.height) * zoom;
    const ox = (r.width - frame.width * s) / 2 + panX;
    const oy = (r.height - frame.height * s) / 2 + panY;
    return { r, s, ox, oy };
  };

  const toImg = (clientX, clientY) => {
    const { r, s, ox, oy } = baseScale();
    return [(clientX - r.left - ox) / s, (clientY - r.top - oy) / s];
  };

  const syncCanvasSize = () => {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    return { r, dpr };
  };

  const drawArrowHead = (g, x0, y0, x1, y1, sw) => {
    const ang = Math.atan2(y1 - y0, x1 - x0), len = Math.max(10, sw * 3.2);
    g.beginPath();
    g.moveTo(x1 - len * Math.cos(ang - 0.45), y1 - len * Math.sin(ang - 0.45));
    g.lineTo(x1, y1);
    g.lineTo(x1 - len * Math.cos(ang + 0.45), y1 - len * Math.sin(ang + 0.45));
    g.stroke();
  };

  const drawItems = (g, scaleFactor, { maskOnly = false, showHandles = true } = {}) => {
    g.lineCap = g.lineJoin = 'round';
    items.forEach((it, idx) => {
      const num = idx + 1;
      const col = maskOnly ? '#fff' : (it.color || color);
      const sw = Math.max(2, (it.size || brushSize) * (it.kind === 'pen' ? 1 : 0.35));
      g.strokeStyle = col;
      g.lineWidth = sw;
      if (it.kind === 'box') {
        const b = boxOf(it);
        g.fillStyle = maskOnly ? '#fff' : `${col}2e`;
        g.fillRect(b.x, b.y, b.w, b.h);
        if (!maskOnly) g.strokeRect(b.x, b.y, b.w, b.h);
      } else if (it.kind === 'arrow') {
        const [x0, y0, x1, y1] = it.rect;
        g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        drawArrowHead(g, x0, y0, x1, y1, sw);
      } else if (it.points?.length) {
        g.beginPath();
        for (const [x, y] of it.points) g.lineTo(x, y);
        g.stroke();
      }
      if (!maskOnly) {
        const [px, py] = pinAnchor(it);
        const rad = Math.max(11 / scaleFactor, Math.min(frame.width, frame.height) * 0.016);
        g.fillStyle = col;
        g.beginPath(); g.arc(px, py, rad, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#fff';
        g.font = `700 ${Math.round(rad * 1.15)}px ui-monospace, SFMono-Regular, monospace`;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(String(num), px, py + 0.5);
        if (showHandles && it.id === selectedId && (it.kind === 'box' || it.kind === 'arrow')) {
          const hs = 8 / scaleFactor;
          const pts = it.kind === 'box'
            ? (() => { const b = boxOf(it); return [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]; })()
            : [[it.rect[0], it.rect[1]], [it.rect[2], it.rect[3]]];
          for (const [hx, hy] of pts) {
            g.fillStyle = '#fff'; g.strokeStyle = col; g.lineWidth = 1.6 / scaleFactor;
            g.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
            g.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
          }
        }
      }
    });
  };

  const render = () => {
    if (!frame.width || !frame.height || canvas.hidden) return;
    const { dpr } = syncCanvasSize();
    const { s, ox, oy } = baseScale();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#111114';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(s * dpr, 0, 0, s * dpr, ox * dpr, oy * dpr);
    ctx.drawImage(frame, 0, 0);
    drawItems(ctx, s, { maskOnly: false, showHandles: true });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };

  const hitTest = (ix, iy) => {
    const { s } = baseScale();
    const tol = 12 / Math.max(0.1, s);
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const it = items[i];
      if (it.kind === 'box') {
        const b = boxOf(it);
        const corners = [
          ['nw', b.x, b.y], ['ne', b.x + b.w, b.y], ['sw', b.x, b.y + b.h], ['se', b.x + b.w, b.y + b.h],
        ];
        for (const [h, cx, cy] of corners) {
          if (Math.hypot(ix - cx, iy - cy) <= tol) return { item: it, part: h };
        }
        if (ix >= b.x - tol * 0.5 && ix <= b.x + b.w + tol * 0.5 && iy >= b.y - tol * 0.5 && iy <= b.y + b.h + tol * 0.5) {
          return { item: it, part: 'move' };
        }
      } else if (it.kind === 'arrow') {
        const [x0, y0, x1, y1] = it.rect;
        if (Math.hypot(ix - x0, iy - y0) <= tol) return { item: it, part: 'p0' };
        if (Math.hypot(ix - x1, iy - y1) <= tol) return { item: it, part: 'p1' };
        const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy || 1;
        const t = clamp(((ix - x0) * dx + (iy - y0) * dy) / l2, 0, 1);
        if (Math.hypot(ix - (x0 + t * dx), iy - (y0 + t * dy)) <= tol) return { item: it, part: 'move' };
      }
    }
    return null;
  };

  const notify = () => { render(); onChange?.(getState()); };
  const setZoom = (nextZoom, cx = null, cy = null) => {
    const clamped = clamp(nextZoom, 0.5, 4.0);
    if (cx != null && cy != null) {
      const [ix, iy] = toImg(cx, cy);
      zoom = clamped;
      const { r, s } = baseScale();
      panX = (cx - r.left) - (r.width - frame.width * s) / 2 - ix * s;
      panY = (cy - r.top) - (r.height - frame.height * s) / 2 - iy * s;
    } else zoom = clamped;
    notify();
  };

  canvas.addEventListener('wheel', (e) => {
    if (canvas.hidden) return;
    e.preventDefault();
    setZoom(zoom * (e.deltaY < 0 ? 1.14 : 1 / 1.14), e.clientX, e.clientY);
  }, { passive: false });

  canvas.onpointerdown = (e) => {
    if (!e.isPrimary || canvas.hidden) return;
    canvas.setPointerCapture(e.pointerId);
    if (e.button === 1 || spaceHeld) { drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, px: panX, py: panY }; return; }
    if (e.button !== 0) return;
    const [ix, iy] = toImg(e.clientX, e.clientY);
    if (tool === 'select') {
      const hit = hitTest(ix, iy);
      if (hit) {
        selectedId = hit.item.id;
        drag = { kind: hit.part, item: hit.item, sx: ix, sy: iy, orig: [...hit.item.rect] };
      } else {
        selectedId = null;
        drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, px: panX, py: panY };
      }
      notify(); return;
    }
    const cx = clamp(ix, 0, frame.width), cy = clamp(iy, 0, frame.height);
    const id = nextSeq++;
    const it = tool === 'pen'
      ? { id, kind: 'pen', color, size: brushSize, points: [[cx, cy], [cx + 0.1, cy]], note: '' }
      : { id, kind: tool, color, size: brushSize, rect: [cx, cy, cx, cy], note: '' };
    items.push(it); selectedId = id;
    drag = { kind: 'draw', item: it };
    notify();
  };

  canvas.onpointermove = (e) => {
    if (!drag || !e.isPrimary) return;
    if (drag.kind === 'pan') { panX = drag.px + (e.clientX - drag.sx); panY = drag.py + (e.clientY - drag.sy); render(); return; }
    const [ix, iy] = toImg(e.clientX, e.clientY);
    const cx = clamp(ix, 0, frame.width), cy = clamp(iy, 0, frame.height);
    const it = drag.item;
    if (drag.kind === 'draw') {
      if (it.kind === 'pen') it.points.push([cx, cy]);
      else { it.rect[2] = cx; it.rect[3] = cy; }
    } else if (drag.kind === 'move') {
      const dx = ix - drag.sx, dy = iy - drag.sy, [x0, y0, x1, y1] = drag.orig;
      it.rect = [clamp(x0 + dx, 0, frame.width), clamp(y0 + dy, 0, frame.height), clamp(x1 + dx, 0, frame.width), clamp(y1 + dy, 0, frame.height)];
    } else if (drag.kind === 'p0') { it.rect[0] = cx; it.rect[1] = cy; }
    else if (drag.kind === 'p1') { it.rect[2] = cx; it.rect[3] = cy; }
    else {
      const [ox0, oy0, ox1, oy1] = drag.orig;
      const minX = Math.min(ox0, ox1), maxX = Math.max(ox0, ox1), minY = Math.min(oy0, oy1), maxY = Math.max(oy0, oy1);
      const x0 = drag.kind.includes('w') ? cx : minX, x1 = drag.kind.includes('e') ? cx : maxX;
      const y0 = drag.kind.includes('n') ? cy : minY, y1 = drag.kind.includes('s') ? cy : maxY;
      it.rect = [x0, y0, x1, y1];
    }
    notify();
  };

  const endDrag = () => {
    if (!drag) return;
    if (drag.kind === 'draw' && drag.item.kind !== 'pen') {
      const b = boxOf(drag.item);
      if (drag.item.kind === 'box' && (b.w < 4 || b.h < 4)) items = items.filter((x) => x.id !== drag.item.id);
      else if (drag.item.kind === 'arrow' && Math.hypot(b.w, b.h) < 6) items = items.filter((x) => x.id !== drag.item.id);
      else tool = 'select';
    }
    drag = null; notify();
  };
  canvas.onpointerup = endDrag;
  canvas.onlostpointercapture = endDrag;
  new ResizeObserver(() => render()).observe(canvas.parentElement);

  const exportPins = () => items.map((it, idx) => {
    const b = boxOf(it), r3 = (v) => Math.round(clamp(v, 0, 1) * 1000) / 1000;
    return { id: idx + 1, tool: it.kind, bbox: [r3(b.x / frame.width), r3(b.y / frame.height), r3(b.w / frame.width), r3(b.h / frame.height)], note: String(it.note || '').trim() };
  });

  const exportImages = () => {
    const out = document.createElement('canvas'); out.width = frame.width; out.height = frame.height;
    const g = out.getContext('2d');
    g.drawImage(frame, 0, 0);
    drawItems(g, 1, { maskOnly: false, showHandles: false });
    const png = out.toDataURL('image/png').split(',')[1];
    g.fillStyle = '#000'; g.fillRect(0, 0, out.width, out.height);
    drawItems(g, 1, { maskOnly: true, showHandles: false });
    const mask = out.toDataURL('image/png').split(',')[1];
    return { png, mask, pins: exportPins() };
  };

  const getState = () => ({ items, selectedId, tool, zoom, pins: exportPins() });
  return {
    render, getState, exportImages, exportPins, setZoom,
    fit: () => { zoom = 1; panX = 0; panY = 0; notify(); },
    setTool: (t) => { tool = t; notify(); },
    setSize: (s) => { brushSize = Number(s) || 14; },
    setSpace: (on) => { spaceHeld = Boolean(on); },
    select: (id) => { selectedId = id; notify(); },
    setNote: (id, text) => { const it = items.find((x) => x.id === id); if (it) { it.note = String(text || ''); onChange?.(getState()); } },
    removeSelected: () => { if (selectedId == null) return; items = items.filter((x) => x.id !== selectedId); selectedId = items.at(-1)?.id ?? null; notify(); },
    undo: () => { items.pop(); selectedId = items.at(-1)?.id ?? null; notify(); },
    clear: () => { items = []; selectedId = null; notify(); },
    count: () => items.length,
  };
}
