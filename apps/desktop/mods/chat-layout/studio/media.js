import { createMarkupEngine } from './media-markup.js';

const cfg = window.__STUDIO__ || {}, $ = (id) => document.getElementById(id), isVideo = cfg.mode === 'video';
const media = isVideo ? $('vidEl') : $('imgEl'), canvas = $('drawCanvas'), frame = document.createElement('canvas');

let fps = 30, duration = 0, submitting = false, finalized = false, openingMarkup = false;
let rangeStart = null, rangeEnd = null, loopRange = false, activeTag = '', activeKf = '', markupTime = null, markupKf = '';
let reqSeq = 0;
const pendingNative = new Map(), assetUrl = cfg.assetUrl || '/asset', kfUrl = cfg.keyframesUrl || '/api/keyframes?count=10';

const fmtTime = (sec) => {
  const msTot = Math.round(Math.max(0, Number(sec) || 0) * 1000), ts = Math.floor(msTot / 1000);
  return `${String(Math.floor(ts / 60)).padStart(2, '0')}:${String(ts % 60).padStart(2, '0')}.${String(msTot % 1000).padStart(3, '0')}`;
};
const waitSeeked = () => {
  if (!isVideo) return Promise.resolve();
  if (!media.seeking) return media.readyState >= 2 ? Promise.resolve() : Promise.reject(new Error('비디오 프레임 미준비'));
  return new Promise((res, rej) => {
    const onSeek = () => { clearTimeout(tm); if (!media.seeking && media.readyState >= 2) res(); else rej(new Error('비디오 프레임 미준비')); };
    const tm = setTimeout(() => { media.removeEventListener('seeked', onSeek); rej(new Error('프레임 탐색 시간 초과')); }, 1200);
    media.addEventListener('seeked', onSeek, { once: true });
  });
};
window.__gildStudioAck = (id, ok, error) => {
  const p = pendingNative.get(id); if (!p) return;
  clearTimeout(p.t); pendingNative.delete(id);
  if (ok) p.resolve(); else p.reject(new Error(error || 'native submit failed'));
};
const fetchWithTimeout = async (url, opts = {}, ms = 25000, asJson = false) => {
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const t = ac ? setTimeout(() => ac.abort(), ms) : null;
  try {
    const r = await fetch(url, ac ? { ...opts, signal: ac.signal } : opts);
    return asJson ? (r.ok ? await r.json() : null) : r;
  } finally { if (t) clearTimeout(t); }
};
const postNative = (msg) => new Promise((resolve, reject) => {
  const requestId = `req-${++reqSeq}`;
  const t = setTimeout(() => { if (pendingNative.delete(requestId)) reject(new Error('응답 시간 초과')); }, 25000);
  pendingNative.set(requestId, { resolve, reject, t });
  try { window.GildStudio.postMessage(JSON.stringify({ requestId, ...msg })); }
  catch (err) { clearTimeout(t); pendingNative.delete(requestId); reject(err); }
});
const postStudioResult = async (payload) => {
  if (window.GildStudio?.postMessage) { await postNative({ type: 'submit', mode: cfg.mode || (isVideo ? 'video' : 'image'), source: cfg.source || '', ...payload }); finalized = true; return; }
  const res = await fetchWithTimeout(`/api/submit?token=${encodeURIComponent(cfg.token || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  finalized = true; window.close();
};
const postStudioClose = async () => {
  if (finalized || submitting) return;
  submitting = true; updateSaveState();
  try {
    if (window.GildStudio?.postMessage) { await postNative({ type: 'close' }); finalized = true; }
    else { const res = await fetchWithTimeout(`/api/close?token=${encodeURIComponent(cfg.token || '')}`, { method: 'POST' }); if (!res.ok) throw new Error(`HTTP ${res.status}`); finalized = true; window.close(); }
  } catch (err) { submitting = false; $('dims').textContent = `닫기 실패: ${err?.message || err}`; }
  updateSaveState();
};

const renderPinsPanel = (st) => {
  $('pinCount').textContent = `${st.items.length} pins`;
  $('zoomFit').textContent = `${Math.round(st.zoom * 100)}%`;
  canvas.classList.toggle('drawing', st.tool !== 'select');
  for (const [id, name] of [['selTool', 'select'], ['box', 'box'], ['arrow', 'arrow'], ['pen', 'pen']]) {
    $(id).setAttribute('aria-pressed', String(!canvas.hidden && st.tool === name));
  }
  const list = $('pinList');
  if (!st.items.length) {
    list.innerHTML = '<div style="padding:14px 12px;color:var(--muted);font-size:12px">휠로 확대·드래그로 이동한 뒤 사각형·화살표를 그려 핀별 수정 지시를 남기세요.</div>';
    $('axOut').textContent = 'AX bbox: 핀을 추가하면 정규화 좌표가 표시됩니다.';
    return;
  }
  const activeEl = document.activeElement?.dataset?.pinId;
  if (!activeEl || list.children.length !== st.items.length) {
    list.replaceChildren(...st.items.map((it, idx) => {
      const p = st.pins[idx], row = document.createElement('div');
      row.className = 'pin-row' + (it.id === st.selectedId ? ' active' : '');
      row.onclick = () => markup.select(it.id);
      const top = document.createElement('div'); top.className = 'pin-row-top';
      const dot = document.createElement('span'); dot.className = 'pin-dot'; dot.textContent = String(idx + 1);
      const lbl = document.createElement('strong'); lbl.textContent = it.kind.toUpperCase();
      const bb = document.createElement('span'); bb.className = 'pin-bbox'; bb.textContent = `[${p.bbox.join(', ')}]`;
      top.append(dot, lbl, bb);
      const inp = document.createElement('input');
      inp.className = 'pin-input'; inp.type = 'text'; inp.dataset.pinId = String(it.id);
      inp.placeholder = `#${idx + 1} 영역 수정 지시 입력…`; inp.value = it.note || '';
      inp.onclick = (ev) => { ev.stopPropagation(); markup.select(it.id); };
      inp.oninput = () => { markup.setNote(it.id, inp.value); $('axOut').textContent = JSON.stringify({ pins: markup.exportPins() }); updateSaveState(); };
      row.append(top, inp);
      return row;
    }));
  } else {
    [...list.children].forEach((row, idx) => {
      const it = st.items[idx], p = st.pins[idx];
      if (!it || !p) return;
      row.classList.toggle('active', it.id === st.selectedId);
      const bb = row.querySelector('.pin-bbox'); if (bb) bb.textContent = `[${p.bbox.join(', ')}]`;
    });
  }
  $('axOut').textContent = JSON.stringify({ pins: st.pins });
};

const markup = createMarkupEngine({ canvas, frame, onChange: (st) => { renderPinsPanel(st); updateSaveState(); } });

const updateSaveState = () => {
  const st = markup.getState(), hasRange = rangeStart != null && rangeEnd != null && rangeEnd > rangeStart;
  const hasPins = st.items.length > 0;
  $('undo').disabled = $('clear').disabled = submitting || !hasPins;
  $('delPin').disabled = submitting || st.selectedId == null;
  $('closeBtn').disabled = submitting || finalized;
  $('save').disabled = submitting || finalized || !(hasPins || hasRange || $('note').value.trim() || activeTag);
};

const updateRangeUi = () => {
  const valid = rangeStart != null && rangeEnd != null && rangeEnd > rangeStart && duration > 0;
  $('rangeBand').hidden = $('rangePill').hidden = !valid;
  if (valid) {
    const l = Math.max(0, Math.min(100, (rangeStart / duration) * 100));
    const w = Math.max(0.8, Math.min(100 - l, ((rangeEnd - rangeStart) / duration) * 100));
    $('rangeBand').style.left = `${l}%`; $('rangeBand').style.width = `${w}%`;
    $('rangePill').textContent = `구간 ${fmtTime(rangeStart)} – ${fmtTime(rangeEnd)} (${(rangeEnd - rangeStart).toFixed(2)}s)`;
  }
  updateSaveState();
};

const discardMarkup = (msg = '그린 마크업을 지우고 이동할까요?') => {
  if (canvas.hidden) return true;
  if (markup.count() && !confirm(msg)) return false;
  markup.clear(); markupTime = null; markupKf = ''; canvas.hidden = true; updateSaveState(); return true;
};

const openMarkup = async (nextTool) => {
  if (openingMarkup) return;
  if (canvas.hidden) {
    openingMarkup = true;
    try {
      if (isVideo) { media.pause(); await waitSeeked(); markupTime = media.currentTime || 0; markupKf = activeKf; }
      const fctx = frame.getContext('2d'); fctx.clearRect(0, 0, frame.width, frame.height); fctx.drawImage(media, 0, 0, frame.width, frame.height);
      canvas.hidden = false; markup.fit();
    } catch (err) { $('dims').textContent = `프레임 캡처 실패: ${err?.message || err}`; return; } finally { openingMarkup = false; }
  }
  markup.setTool(nextTool);
};

const clearActiveKf = () => { if (!activeKf) return; activeKf = ''; $('filmstrip').querySelectorAll('.kf-card').forEach((el) => el.classList.remove('active')); };
const IMG_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const renderFilmstrip = (frames) => {
  const valid = (Array.isArray(frames) ? frames : []).filter((kf) => kf && typeof kf === 'object' && typeof kf.dataUrl === 'string' && IMG_DATA_URL_RE.test(kf.dataUrl.trim()));
  if (!valid.length) return false;
  const strip = $('filmstrip'); strip.hidden = false;
  strip.replaceChildren(...valid.map((kf, idx) => {
    const btn = document.createElement('button'); btn.className = 'kf-card'; btn.type = 'button';
    const num = Number.isFinite(Number(kf.index)) ? Number(kf.index) : idx + 1, t = Math.max(0, Number(kf.time) || 0), f = Math.round(Number(kf.frame) || t * fps);
    const img = document.createElement('img'); img.src = kf.dataUrl.trim(); img.alt = `KF ${num}`;
    const span = document.createElement('span'); span.textContent = `#${num} · ${fmtTime(t)}`; btn.append(img, span);
    btn.onclick = () => {
      if (!discardMarkup('그린 마크업을 지우고 키프레임으로 이동할까요?')) return;
      media.pause(); media.currentTime = t; activeKf = `#${num} (f${f})`;
      strip.querySelectorAll('.kf-card').forEach((el) => el.classList.remove('active')); btn.classList.add('active');
    };
    return btn;
  }));
  return true;
};

$('title').textContent = cfg.fileName || 'Media Review Studio';
media.hidden = false;
if (isVideo) $('videoBar').hidden = false;

const onReady = async () => {
  const w = isVideo ? media.videoWidth : media.naturalWidth, h = isVideo ? media.videoHeight : media.naturalHeight;
  const scale = Math.min(1, 3840 / Math.max(w || 1, h || 1));
  frame.width = Math.max(1, Math.round(w * scale)); frame.height = Math.max(1, Math.round(h * scale));
  for (const id of ['selTool', 'box', 'arrow', 'pen']) $(id).disabled = false;
  $('dims').textContent = `${w} × ${h}`;
  if (isVideo) {
    duration = media.duration || 0; $('scrubber').max = String(duration || 1); $('timeLbl').textContent = `${fmtTime(0)} / ${fmtTime(duration)}`;
    const kf = cfg.keyframesUrl === '' ? null : await fetchWithTimeout(kfUrl, {}, 12000, true).catch(() => null);
    if (!finalized && kf?.fps) fps = kf.fps;
    if (!finalized && kf?.available) renderFilmstrip(kf.frames);
  } else { await openMarkup('box'); }
  updateSaveState();
};
window.addEventListener('pagehide', () => { if (!finalized && !submitting && !window.GildStudio?.postMessage && navigator.sendBeacon) navigator.sendBeacon(`/api/close?token=${encodeURIComponent(cfg.token || '')}`); });
media.addEventListener(isVideo ? 'loadeddata' : 'load', () => { onReady().catch(() => {}); });
media.onerror = () => { $('dims').textContent = '미디어를 디코딩할 수 없습니다'; };
media.src = assetUrl;

if (isVideo) {
  const syncTime = () => {
    const cur = media.currentTime || 0;
    if (loopRange && rangeStart != null && rangeEnd != null && rangeEnd > rangeStart && cur >= rangeEnd) { clearActiveKf(); media.currentTime = rangeStart; }
    $('scrubber').value = String(cur); $('timeLbl').textContent = `${fmtTime(cur)} · f${Math.round(cur * fps)}`;
  };
  media.addEventListener('timeupdate', syncTime);
  media.addEventListener('play', () => { clearActiveKf(); $('playBtn').textContent = '⏸ Pause'; });
  media.addEventListener('pause', () => { $('playBtn').textContent = '▶ Play'; });
  $('playBtn').onclick = () => { if (media.paused) { if (!discardMarkup()) return; clearActiveKf(); media.play().catch(() => {}); } else media.pause(); };
  $('rate').onchange = () => { media.playbackRate = Number($('rate').value) || 1; };
  $('scrubber').oninput = () => { if (!discardMarkup()) { $('scrubber').value = String(media.currentTime || 0); return; } clearActiveKf(); media.pause(); media.currentTime = Number($('scrubber').value) || 0; syncTime(); };
  const stepFrame = (d) => { if (!discardMarkup()) return; clearActiveKf(); media.pause(); media.currentTime = Math.max(0, Math.min(duration, (media.currentTime || 0) + d / fps)); syncTime(); };
  $('prevFrame').onclick = () => stepFrame(-1); $('nextFrame').onclick = () => stepFrame(1);
  $('setIn').onclick = () => { rangeStart = Number(media.currentTime.toFixed(3)); if (rangeEnd != null && rangeEnd <= rangeStart) rangeEnd = null; updateRangeUi(); };
  $('setOut').onclick = () => { rangeEnd = Number(media.currentTime.toFixed(3)); if (rangeStart == null || rangeStart >= rangeEnd) rangeStart = 0; updateRangeUi(); };
  $('loopBtn').onclick = () => { loopRange = !loopRange; $('loopBtn').setAttribute('aria-pressed', String(loopRange)); };
  $('clearRange').onclick = () => { rangeStart = rangeEnd = null; loopRange = false; $('loopBtn').setAttribute('aria-pressed', 'false'); updateRangeUi(); };
}

window.addEventListener('keydown', (ev) => {
  if (ev.target?.tagName === 'INPUT') return;
  if (ev.code === 'Space') { markup.setSpace(true); if (isVideo) { ev.preventDefault(); $('playBtn').click(); } }
  else if (ev.key === 'Backspace' || ev.key === 'Delete') markup.removeSelected();
  else if (ev.key === '0') markup.fit();
});
window.addEventListener('keyup', (ev) => { if (ev.code === 'Space') markup.setSpace(false); });
$('selTool').onclick = () => { openMarkup('select').catch(() => {}); };
$('box').onclick = () => { openMarkup('box').catch(() => {}); };
$('arrow').onclick = () => { openMarkup('arrow').catch(() => {}); };
$('pen').onclick = () => { openMarkup('pen').catch(() => {}); };
$('size').oninput = () => markup.setSize($('size').value);
$('zoomIn').onclick = () => markup.setZoom(markup.getState().zoom * 1.25);
$('zoomOut').onclick = () => markup.setZoom(markup.getState().zoom / 1.25);
$('zoomFit').onclick = () => markup.fit();
$('undo').onclick = () => markup.undo();
$('delPin').onclick = () => markup.removeSelected();
$('clear').onclick = () => markup.clear();
$('note').oninput = updateSaveState;
$('closeBtn').onclick = postStudioClose;
$('tags').querySelectorAll('.chip').forEach((btn) => {
  btn.onclick = () => {
    activeTag = activeTag === btn.dataset.tag ? '' : btn.dataset.tag;
    $('tags').querySelectorAll('.chip').forEach((el) => el.classList.toggle('active', el.dataset.tag === activeTag));
    updateSaveState();
  };
});
$('save').onclick = async () => {
  if (submitting || finalized || openingMarkup) return;
  submitting = true; updateSaveState();
  try {
    let png = '', mask = '', pins = [], exportSec = media.currentTime || 0, exportKf = activeKf;
    if (!canvas.hidden) {
      exportSec = markupTime ?? exportSec; exportKf = markupKf;
      if (markup.count() > 0) ({ png, mask, pins } = markup.exportImages());
      else if (frame.width > 0) png = frame.toDataURL('image/png').split(',')[1];
    } else if (isVideo && frame.width > 0) {
      await waitSeeked(); exportSec = media.currentTime || 0; exportKf = activeKf;
      frame.getContext('2d').drawImage(media, 0, 0, frame.width, frame.height); png = frame.toDataURL('image/png').split(',')[1];
    }
    const validRange = rangeStart != null && rangeEnd != null && rangeEnd > rangeStart;
    await postStudioResult({ png, mask, pins, time: isVideo ? fmtTime(exportSec) : '', rangeStart: validRange ? rangeStart : null, rangeEnd: validRange ? rangeEnd : null, keyframe: exportKf, actionTag: activeTag, note: $('note').value.trim() });
  } catch (err) {
    submitting = false; $('dims').textContent = `저장 실패: ${err?.message || err}`; updateSaveState();
  }
};
