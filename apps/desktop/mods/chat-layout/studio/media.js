const cfg = window.__STUDIO__ || {}, $ = (id) => document.getElementById(id), isVideo = cfg.mode === 'video';
const media = isVideo ? $('vidEl') : $('imgEl'), canvas = $('drawCanvas'), ctx = canvas.getContext('2d'), frame = document.createElement('canvas');

let fps = 30, duration = 0, strokes = [], tool = 'pen', drawing = false, submitting = false, finalized = false, openingMarkup = false;
let rangeStart = null, rangeEnd = null, loopRange = false, activeTag = '', activeKf = '', markupTime = null, markupKf = '';

const fmtTime = (sec) => {
  const totalMs = Math.round(Math.max(0, Number(sec) || 0) * 1000), ms = totalMs % 1000, ts = Math.floor(totalMs / 1000);
  return `${String(Math.floor(ts / 60)).padStart(2, '0')}:${String(ts % 60).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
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

const assetUrl = cfg.assetUrl || '/asset', kfUrl = cfg.keyframesUrl || '/api/keyframes?count=10';
let reqSeq = 0;
const pendingNative = new Map();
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

$('title').textContent = cfg.fileName || 'Media Review Studio';
media.hidden = false;
if (isVideo) $('videoBar').hidden = false;

const updateSaveState = () => {
  const hasRange = rangeStart != null && rangeEnd != null && rangeEnd > rangeStart;
  $('undo').disabled = $('clear').disabled = submitting || !strokes.length;
  $('closeBtn').disabled = submitting || finalized;
  $('save').disabled = submitting || finalized || !(strokes.length || hasRange || $('note').value.trim() || activeTag);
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

const paint = (mask = false) => {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!mask) ctx.drawImage(frame, 0, 0);
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = mask ? '#fff' : 'rgba(244,63,94,0.85)';
  ctx.fillStyle = mask ? '#fff' : 'rgba(244,63,94,0.18)';
  for (const st of strokes) {
    ctx.lineWidth = st.size;
    if (st.kind === 'box') {
      const [x0, y0, x1, y1] = st.rect, rx = Math.min(x0, x1), ry = Math.min(y0, y1), rw = Math.abs(x1 - x0), rh = Math.abs(y1 - y0);
      ctx.fillRect(rx, ry, rw, rh); if (!mask) ctx.strokeRect(rx, ry, rw, rh);
    } else {
      ctx.beginPath(); for (const [x, y] of st.points) ctx.lineTo(x, y); ctx.stroke();
    }
  }
  updateSaveState();
};

const discardMarkup = (msg = '그린 마크업을 지우고 이동할까요?') => {
  if (canvas.hidden) return true;
  if (strokes.length && !confirm(msg)) return false;
  drawing = false; strokes = []; markupTime = null; markupKf = ''; canvas.hidden = true;
  $('pen').setAttribute('aria-pressed', 'false'); $('box').setAttribute('aria-pressed', 'false');
  updateSaveState(); return true;
};

const openMarkup = async (nextTool) => {
  if (openingMarkup) return;
  if (!canvas.hidden && tool === nextTool) { discardMarkup('그린 마크업을 지우고 재생으로 돌아갈까요?'); return; }
  tool = nextTool;
  if (canvas.hidden) {
    openingMarkup = true;
    try {
      if (isVideo) { media.pause(); await waitSeeked(); markupTime = media.currentTime || 0; markupKf = activeKf; }
      const fctx = frame.getContext('2d'); fctx.clearRect(0, 0, frame.width, frame.height); fctx.drawImage(media, 0, 0, frame.width, frame.height);
      canvas.hidden = false;
    } catch (err) { $('dims').textContent = `프레임 캡처 실패: ${err?.message || err}`; return; } finally { openingMarkup = false; }
  }
  $('pen').setAttribute('aria-pressed', String(tool === 'pen')); $('box').setAttribute('aria-pressed', String(tool === 'box'));
  paint();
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
      if (loopRange && (rangeStart == null || rangeEnd == null || t < rangeStart || t >= rangeEnd)) { loopRange = false; $('loopBtn').setAttribute('aria-pressed', 'false'); }
      media.pause(); media.currentTime = t; activeKf = `#${num} (f${f})`;
      strip.querySelectorAll('.kf-card').forEach((el) => el.classList.remove('active')); btn.classList.add('active');
    };
    return btn;
  }));
  return true;
};

const sampleBrowserKeyframes = async () => {
  if (!isVideo || !duration || duration <= 0 || finalized) return;
  const v = document.createElement('video'); v.src = assetUrl; v.muted = true; v.preload = 'auto';
  try {
    await new Promise((res) => { const tm = setTimeout(res, 4000); v.onloadeddata = v.onerror = () => { clearTimeout(tm); res(); }; });
    if (!v.videoWidth || finalized) return;
    const tmp = document.createElement('canvas'); tmp.width = 160; tmp.height = Math.max(60, Math.round(160 * (v.videoHeight / v.videoWidth)));
    const tctx = tmp.getContext('2d'), count = 8, frames = [];
    for (let i = 0; i < count && !finalized; i += 1) {
      const t = count === 1 ? 0 : (duration * i / (count - 1)) * 0.96;
      v.currentTime = t;
      await new Promise((res) => { const tm = setTimeout(res, 600); v.onseeked = () => { clearTimeout(tm); res(); }; });
      tctx.drawImage(v, 0, 0, tmp.width, tmp.height);
      frames.push({ index: i + 1, time: t, frame: Math.round(t * fps), dataUrl: tmp.toDataURL('image/jpeg', 0.72) });
    }
    if (!finalized) renderFilmstrip(frames);
  } finally { v.src = ''; v.load(); }
};

const onReady = async () => {
  const w = isVideo ? media.videoWidth : media.naturalWidth, h = isVideo ? media.videoHeight : media.naturalHeight;
  const scale = Math.min(1, 3840 / Math.max(w || 1, h || 1));
  canvas.width = frame.width = Math.max(1, Math.round(w * scale)); canvas.height = frame.height = Math.max(1, Math.round(h * scale));
  $('pen').disabled = $('box').disabled = false; $('dims').textContent = `${w} × ${h}`;
  if (isVideo) {
    duration = media.duration || 0; $('scrubber').max = String(duration || 1); $('timeLbl').textContent = `${fmtTime(0)} / ${fmtTime(duration)}`;
    const kf = cfg.keyframesUrl === '' ? null : await fetchWithTimeout(kfUrl, {}, 12000, true).catch(() => null);
    if (finalized) return;
    if (kf?.fps) fps = kf.fps;
    if (!(kf?.available && renderFilmstrip(kf.frames))) sampleBrowserKeyframes().catch(() => {});
  } else { await openMarkup('pen'); }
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
  media.addEventListener('play', () => { clearActiveKf(); $('playBtn').textContent = '⏸ Pause'; }); media.addEventListener('pause', () => { $('playBtn').textContent = '▶ Play'; });
  $('playBtn').onclick = () => { if (media.paused) { if (!discardMarkup()) return; clearActiveKf(); media.play().catch(() => {}); } else media.pause(); }; $('rate').onchange = () => { media.playbackRate = Number($('rate').value) || 1; };
  $('scrubber').oninput = () => { if (!discardMarkup()) { $('scrubber').value = String(media.currentTime || 0); return; } clearActiveKf(); media.pause(); media.currentTime = Number($('scrubber').value) || 0; syncTime(); };
  const stepFrame = (d) => { if (!discardMarkup()) return; clearActiveKf(); media.pause(); media.currentTime = Math.max(0, Math.min(duration, (media.currentTime || 0) + d / fps)); syncTime(); };
  $('prevFrame').onclick = () => stepFrame(-1); $('nextFrame').onclick = () => stepFrame(1);
  $('setIn').onclick = () => { rangeStart = Number(media.currentTime.toFixed(3)); if (rangeEnd != null && rangeEnd <= rangeStart) rangeEnd = null; updateRangeUi(); };
  $('setOut').onclick = () => { rangeEnd = Number(media.currentTime.toFixed(3)); if (rangeStart == null || rangeStart >= rangeEnd) rangeStart = 0; updateRangeUi(); };
  $('loopBtn').onclick = () => { loopRange = !loopRange; $('loopBtn').setAttribute('aria-pressed', String(loopRange)); };
  $('clearRange').onclick = () => { rangeStart = rangeEnd = null; loopRange = false; $('loopBtn').setAttribute('aria-pressed', 'false'); updateRangeUi(); };
  window.addEventListener('keydown', (ev) => {
    if (document.activeElement === $('note')) return;
    const k = ev.key.toLowerCase();
    if (ev.code === 'Space') { ev.preventDefault(); $('playBtn').click(); }
    else if (ev.key === ',' || ev.key === '.') stepFrame(ev.key === ',' ? -1 : 1);
    else if (k === 'i') $('setIn').click(); else if (k === 'o') $('setOut').click(); else if (k === 'l') $('loopBtn').click();
  });
}

const point = (e) => {
  const r = canvas.getBoundingClientRect();
  const s = Math.min(r.width / canvas.width, r.height / canvas.height);
  return [(e.clientX - r.left - r.width / 2) / s + canvas.width / 2, (e.clientY - r.top - r.height / 2) / s + canvas.height / 2];
};

canvas.onpointerdown = (e) => {
  const [x, y] = point(e);
  if (!e.isPrimary || e.button !== 0 || x < 0 || y < 0 || x > canvas.width || y > canvas.height) return;
  canvas.setPointerCapture(e.pointerId);
  drawing = true;
  if (tool === 'box') strokes.push({ kind: 'box', size: Math.max(3, +$('size').value / 2), rect: [x, y, x, y] });
  else strokes.push({ kind: 'pen', size: +$('size').value, points: [[x, y], [x + 0.01, y]] });
  paint();
};
canvas.onpointermove = (e) => {
  if (!drawing || !e.isPrimary) return;
  const [x, y] = point(e), cur = strokes[strokes.length - 1];
  if (!cur) { drawing = false; return; }
  if (cur.kind === 'box') { cur.rect[2] = x; cur.rect[3] = y; }
  else cur.points.push([x, y]);
  paint();
};
canvas.onlostpointercapture = () => { drawing = false; };
$('pen').onclick = () => { openMarkup('pen').catch(() => {}); }; $('box').onclick = () => { openMarkup('box').catch(() => {}); };
$('undo').onclick = () => { strokes.pop(); paint(); }; $('clear').onclick = () => { drawing = false; strokes = []; paint(); };
$('note').oninput = updateSaveState; $('closeBtn').onclick = postStudioClose;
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
    let png = '', mask = '', exportSec = media.currentTime || 0, exportKf = activeKf;
    if (!canvas.hidden) {
      exportSec = markupTime ?? exportSec; exportKf = markupKf;
      if (strokes.length > 0) { paint(false); png = canvas.toDataURL('image/png').split(',')[1]; paint(true); mask = canvas.toDataURL('image/png').split(',')[1]; paint(false); }
      else if (frame.width > 0) { png = frame.toDataURL('image/png').split(',')[1]; }
    } else if (isVideo && frame.width > 0) {
      await waitSeeked(); exportSec = media.currentTime || 0; exportKf = activeKf;
      frame.getContext('2d').drawImage(media, 0, 0, frame.width, frame.height); png = frame.toDataURL('image/png').split(',')[1];
    }
    const validRange = rangeStart != null && rangeEnd != null && rangeEnd > rangeStart;
    await postStudioResult({ png, mask, time: isVideo ? fmtTime(exportSec) : '', rangeStart: validRange ? rangeStart : null, rangeEnd: validRange ? rangeEnd : null, keyframe: exportKf, actionTag: activeTag, note: $('note').value.trim() });
  } catch (err) {
    submitting = false; $('dims').textContent = `저장 실패: ${err?.message || err}`; updateSaveState();
  }
};
