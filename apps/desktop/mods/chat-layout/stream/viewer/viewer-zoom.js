const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export const createViewportZoom = ({ minScale = 1, maxScale = 4 } = {}) => {
  let scale = 1, panX = 0, panY = 0;

  const clampPan = (s, x, y, vw, vh) => {
    if (s <= 1.01) return { x: 0, y: 0 };
    const minX = Math.min(0, vw * (1 - s));
    const minY = Math.min(0, vh * (1 - s));
    return { x: clamp(x, minX, 0), y: clamp(y, minY, 0) };
  };

  const reset = () => {
    scale = 1; panX = 0; panY = 0;
    return { scale, panX, panY };
  };

  const zoomAt = (nextScale, focalX, focalY, vw, vh) => {
    const ns = clamp(Number(nextScale) || 1, minScale, maxScale);
    if (ns <= 1.03) return reset();
    const ratio = ns / scale;
    const nx = focalX - (focalX - panX) * ratio;
    const ny = focalY - (focalY - panY) * ratio;
    const c = clampPan(ns, nx, ny, vw, vh);
    scale = ns; panX = c.x; panY = c.y;
    return { scale, panX, panY };
  };

  const panBy = (dx, dy, vw, vh) => {
    if (scale <= 1.01) return { scale, panX, panY };
    const c = clampPan(scale, panX + (Number(dx) || 0), panY + (Number(dy) || 0), vw, vh);
    panX = c.x; panY = c.y;
    return { scale, panX, panY };
  };

  const ensurePointVisible = (sx, sy, vw, vh, margin = 48) => {
    if (scale <= 1.01 || vw <= 0 || vh <= 0) return false;
    let dx = 0, dy = 0;
    if (sx < margin) dx = margin - sx;
    else if (sx > vw - margin) dx = (vw - margin) - sx;
    if (sy < margin) dy = margin - sy;
    else if (sy > vh - margin) dy = (vh - margin) - sy;
    if (!dx && !dy) return false;
    panBy(dx, dy, vw, vh);
    return true;
  };

  const toCssTransform = () =>
    (scale <= 1.01 ? '' : `translate3d(${panX.toFixed(1)}px, ${panY.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`);

  return {
    zoomAt, panBy, ensurePointVisible, reset, toCssTransform,
    getState: () => ({ scale, panX, panY }),
  };
};
