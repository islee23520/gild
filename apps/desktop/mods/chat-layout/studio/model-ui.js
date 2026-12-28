import { formatBoneSnapshot } from './model-rig.js';

export function renderBoneDetailPanel(detailEl, selectedRow, onFocusBone) {
  const snap = formatBoneSnapshot(selectedRow);
  if (!snap) {
    detailEl.innerHTML = '<span>본을 선택하면 위치·회전·스킨 웨이트가 표시됩니다.</span>';
    return;
  }
  detailEl.innerHTML = `
    <div style="display:flex;align-items:center;gap:6px">
      <strong>${snap.name}</strong>
      <button id="focusBoneBtn" style="margin-left:auto;padding:2px 6px;font-size:10px">Focus</button>
    </div>
    <div>Path: ${snap.path}</div>
    <div>Pos: ${snap.pos}</div>
    <div>Rot: ${snap.rot}</div>
    <div>Scale: ${snap.scale} · Verts: ${snap.verts} (max w ${snap.maxWeight})</div>`;
  const fb = detailEl.querySelector('#focusBoneBtn');
  if (fb) fb.onclick = () => onFocusBone(selectedRow);
}

export function renderBoneTreePanel(treeEl, rig, selectedRow, query, onSelectRow) {
  if (!rig?.rows?.length) {
    treeEl.innerHTML = '<div style="padding:8px;color:var(--dim)">이 모델에는 본(Rig)이 없습니다.</div>';
    return;
  }
  const needle = String(query || '').trim().toLowerCase();
  const rows = needle
    ? rig.rows.filter((r) => r.name.toLowerCase().includes(needle) || r.path.toLowerCase().includes(needle))
    : rig.rows;
  treeEl.replaceChildren(...rows.map((row) => {
    const el = document.createElement('div');
    el.className = 'bone-row' + (selectedRow?.bone === row.bone ? ' selected' : '');
    el.style.paddingLeft = `${6 + Math.min(8, row.depth) * 12}px`;
    el.textContent = `${row.stats.verts ? '◆' : '○'} ${row.name}${row.stats.verts ? ` (${row.stats.verts}v)` : ''}`;
    el.onclick = () => onSelectRow(row);
    return el;
  }));
}

export function renderKeyframeTicksBar(boxEl, { duration, keyframes, rangeStart, rangeEnd, onSeek }) {
  boxEl.replaceChildren();
  if (!duration) return;
  if (rangeStart != null && rangeEnd != null && rangeEnd > rangeStart) {
    const band = document.createElement('div');
    band.className = 'kf-range';
    band.style.left = `${(rangeStart / duration) * 100}%`;
    band.style.width = `${Math.max(1, ((rangeEnd - rangeStart) / duration) * 100)}%`;
    boxEl.appendChild(band);
  }
  const step = Math.max(1, Math.ceil(keyframes.length / 80));
  for (let i = 0; i < keyframes.length; i += step) {
    const t = keyframes[i];
    const el = document.createElement('div');
    el.className = 'kf-tick';
    el.style.left = `${Math.max(0.5, Math.min(99.5, (t / duration) * 100))}%`;
    el.title = `Keyframe @ ${t.toFixed(3)}s`;
    el.onclick = () => onSeek(t);
    boxEl.appendChild(el);
  }
}

export function createMarkupController({ glCanvas, markCanvas, penBtn, undoBtn, clearBtn, onFreeze }) {
  const mctx = markCanvas.getContext('2d');
  const frozen = document.createElement('canvas');
  let active = false, drawing = false, strokes = [];

  const paint = (mask = false) => {
    mctx.fillStyle = '#000';
    mctx.fillRect(0, 0, markCanvas.width, markCanvas.height);
    if (!mask) mctx.drawImage(frozen, 0, 0);
    mctx.lineCap = mctx.lineJoin = 'round';
    mctx.strokeStyle = mask ? '#fff' : 'rgba(244,63,94,0.88)';
    for (const st of strokes) {
      mctx.lineWidth = st.size;
      mctx.beginPath();
      for (const [x, y] of st.points) mctx.lineTo(x, y);
      mctx.stroke();
    }
  };

  penBtn.onclick = () => {
    active = !active;
    penBtn.setAttribute('aria-pressed', String(active));
    undoBtn.hidden = clearBtn.hidden = !active;
    if (active) {
      onFreeze();
      markCanvas.width = frozen.width = glCanvas.width;
      markCanvas.height = frozen.height = glCanvas.height;
      frozen.getContext('2d').drawImage(glCanvas, 0, 0);
      markCanvas.hidden = false;
      paint(false);
    } else {
      strokes = [];
      markCanvas.hidden = true;
    }
  };
  markCanvas.onpointerdown = (e) => {
    if (!active || e.button !== 0) return;
    markCanvas.setPointerCapture(e.pointerId);
    drawing = true;
    const r = markCanvas.getBoundingClientRect();
    const x = (e.clientX - r.left) * (markCanvas.width / r.width);
    const y = (e.clientY - r.top) * (markCanvas.height / r.height);
    strokes.push({ size: Math.max(4, markCanvas.width * 0.008), points: [[x, y], [x + 0.1, y]] });
    paint(false);
  };
  markCanvas.onpointermove = (e) => {
    if (!drawing) return;
    const r = markCanvas.getBoundingClientRect();
    strokes[strokes.length - 1].points.push([
      (e.clientX - r.left) * (markCanvas.width / r.width),
      (e.clientY - r.top) * (markCanvas.height / r.height),
    ]);
    paint(false);
  };
  markCanvas.onlostpointercapture = () => { drawing = false; };
  undoBtn.onclick = () => { strokes.pop(); paint(false); };
  clearBtn.onclick = () => { strokes = []; paint(false); };

  return {
    exportImages: (renderFresh) => {
      if (active && strokes.length > 0) {
        paint(false); const png = markCanvas.toDataURL('image/png').split(',')[1];
        paint(true); const mask = markCanvas.toDataURL('image/png').split(',')[1];
        paint(false);
        return { png, mask };
      }
      renderFresh();
      return { png: glCanvas.toDataURL('image/png').split(',')[1], mask: '' };
    },
  };
}
