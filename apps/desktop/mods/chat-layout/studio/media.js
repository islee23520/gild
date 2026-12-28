const cfg = window.__STUDIO__ || {};
const $ = (id) => document.getElementById(id);
const isVideo = cfg.mode === 'video';
const media = isVideo ? $('vidEl') : $('imgEl');
const canvas = $('drawCanvas');
const ctx = canvas.getContext('2d');
const frame = document.createElement('canvas');

let fps = 30, duration = 0, strokes = [], tool = 'pen', drawing = false;
let rangeStart = null, rangeEnd = null, loopRange = false, activeTag = '', activeKf = '';

const fmtTime = (sec) => {
  const n = Math.max(0, Number(sec) || 0);
  const ms = Math.round(n * 1000) % 1000;
  const ts = Math.floor(n);
  const m = Math.floor(ts / 60), s = ts % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
};

const assetUrl = cfg.assetUrl || '/asset';
const kfUrl = cfg.keyframesUrl || '/api/keyframes?count=10';
const postStudioResult = async (payload) => {
  if (window.GildStudio?.postMessage) {
    window.GildStudio.postMessage(JSON.stringify({ type: 'submit', mode: cfg.mode || (isVideo ? 'video' : 'image'), source: cfg.source || '', ...payload }));
    return;
  }
  await fetch(`/api/submit?token=${encodeURIComponent(cfg.token || '')}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  window.close();
};
const postStudioClose = async () => {
  if (window.GildStudio?.postMessage) {
    window.GildStudio.postMessage(JSON.stringify({ type: 'close' }));
    return;
  }
  await fetch(`/api/close?token=${encodeURIComponent(cfg.token || '')}`, { method: 'POST' }).catch(() => {});
  window.close();
};

$('title').textContent = cfg.fileName || 'Media Review Studio';
media.hidden = false;
if (isVideo) $('videoBar').hidden = false;

const updateSaveState = () => {
  const hasRange = rangeStart != null && rangeEnd != null && rangeEnd > rangeStart;
  $('undo').disabled = $('clear').disabled = !strokes.length;
  $('save').disabled = !(strokes.length || hasRange || $('note').value.trim() || activeTag);
};

const updateRangeUi = () => {
  const valid = rangeStart != null && rangeEnd != null && rangeEnd > rangeStart && duration > 0;
  $('rangeBand').hidden = !valid;
  $('rangePill').hidden = !valid;
  if (valid) {
    const l = Math.max(0, Math.min(100, (rangeStart / duration) * 100));
    const w = Math.max(0.8, Math.min(100 - l, ((rangeEnd - rangeStart) / duration) * 100));
    $('rangeBand').style.left = `${l}%`;
    $('rangeBand').style.width = `${w}%`;
    $('rangePill').textContent = `구간 ${fmtTime(rangeStart)} – ${fmtTime(rangeEnd)} (${(rangeEnd - rangeStart).toFixed(2)}s)`;
  }
  updateSaveState();
};

const paint = (mask = false) => {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!mask) ctx.drawImage(frame, 0, 0);
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = mask ? '#fff' : 'rgba(244,63,94,0.85)';
  ctx.fillStyle = mask ? '#fff' : 'rgba(244,63,94,0.18)';
  for (const st of strokes) {
    ctx.lineWidth = st.size;
    if (st.kind === 'box') {
      const [x0, y0, x1, y1] = st.rect;
      const rx = Math.min(x0, x1), ry = Math.min(y0, y1), rw = Math.abs(x1 - x0), rh = Math.abs(y1 - y0);
      if (mask) ctx.fillRect(rx, ry, rw, rh);
      else { ctx.fillRect(rx, ry, rw, rh); ctx.strokeRect(rx, ry, rw, rh); }
    } else {
      ctx.beginPath();
      for (const [x, y] of st.points) ctx.lineTo(x, y);
      ctx.stroke();
    }
  }
  updateSaveState();
};

const openMarkup = (nextTool) => {
  if (!canvas.hidden && tool === nextTool) {
    if (strokes.length && !confirm('그린 마크업을 지우고 재생으로 돌아갈까요?')) return;
    strokes = [];
    canvas.hidden = true;
    $('pen').setAttribute('aria-pressed', 'false');
    $('box').setAttribute('aria-pressed', 'false');
    updateSaveState();
    return;
  }
  tool = nextTool;
  if (canvas.hidden) {
    if (isVideo) media.pause();
    const fctx = frame.getContext('2d');
    fctx.clearRect(0, 0, frame.width, frame.height);
    fctx.drawImage(media, 0, 0, frame.width, frame.height);
    canvas.hidden = false;
  }
  $('pen').setAttribute('aria-pressed', String(tool === 'pen'));
  $('box').setAttribute('aria-pressed', String(tool === 'box'));
  paint();
};

const renderFilmstrip = (frames) => {
  if (!frames?.length) return;
  const strip = $('filmstrip');
  strip.hidden = false;
  strip.replaceChildren(...frames.map((kf) => {
    const btn = document.createElement('button');
    btn.className = 'kf-card';
    btn.type = 'button';
    btn.innerHTML = `<img src="${kf.dataUrl}" alt="KF ${kf.index}"><span>#${kf.index} · ${fmtTime(kf.time)}</span>`;
    btn.onclick = () => {
      if (!canvas.hidden) { canvas.hidden = true; $('pen').setAttribute('aria-pressed', 'false'); $('box').setAttribute('aria-pressed', 'false'); }
      media.pause();
      media.currentTime = kf.time;
      activeKf = `#${kf.index} (f${kf.frame})`;
      strip.querySelectorAll('.kf-card').forEach((el) => el.classList.remove('active'));
      btn.classList.add('active');
    };
    return btn;
  }));
};

const sampleBrowserKeyframes = async () => {
  if (!isVideo || !duration || duration <= 0) return;
  const v = document.createElement('video');
  v.src = assetUrl; v.muted = true; v.preload = 'auto';
  await new Promise((res) => { v.onloadeddata = res; v.onerror = res; });
  if (!v.videoWidth) return;
  const tmp = document.createElement('canvas');
  tmp.width = 160; tmp.height = Math.max(60, Math.round(160 * (v.videoHeight / v.videoWidth)));
  const tctx = tmp.getContext('2d');
  const count = 8, frames = [];
  for (let i = 0; i < count; i += 1) {
    const t = count === 1 ? 0 : (duration * i / (count - 1)) * 0.96;
    v.currentTime = t;
    await new Promise((res) => { v.onseeked = res; setTimeout(res, 600); });
    tctx.drawImage(v, 0, 0, tmp.width, tmp.height);
    frames.push({ index: i + 1, time: t, frame: Math.round(t * fps), dataUrl: tmp.toDataURL('image/jpeg', 0.72) });
  }
  renderFilmstrip(frames);
};

const onReady = async () => {
  const w = isVideo ? media.videoWidth : media.naturalWidth;
  const h = isVideo ? media.videoHeight : media.naturalHeight;
  const scale = Math.min(1, 3840 / Math.max(w || 1, h || 1));
  canvas.width = frame.width = Math.max(1, Math.round(w * scale));
  canvas.height = frame.height = Math.max(1, Math.round(h * scale));
  $('pen').disabled = $('box').disabled = false;
  $('dims').textContent = `${w} × ${h}`;
  if (isVideo) {
    duration = media.duration || 0;
    $('scrubber').max = String(duration || 1);
    $('timeLbl').textContent = `${fmtTime(0)} / ${fmtTime(duration)}`;
    const kf = cfg.keyframesUrl === '' ? null : await fetch(kfUrl).then((r) => r.json()).catch(() => null);
    if (kf?.fps) fps = kf.fps;
    if (kf?.available && kf.frames?.length) renderFilmstrip(kf.frames);
    else sampleBrowserKeyframes();
  }
  updateSaveState();
};

media.addEventListener(isVideo ? 'loadeddata' : 'load', onReady);
media.onerror = () => { $('dims').textContent = '미디어를 디코딩할 수 없습니다'; };
media.src = assetUrl;

if (isVideo) {
  const syncTime = () => {
    const cur = media.currentTime || 0;
    if (loopRange && rangeStart != null && rangeEnd != null && rangeEnd > rangeStart && cur >= rangeEnd) {
      media.currentTime = rangeStart;
    }
    $('scrubber').value = String(cur);
    $('timeLbl').textContent = `${fmtTime(cur)} · f${Math.round(cur * fps)}`;
  };
  media.addEventListener('timeupdate', syncTime);
  media.addEventListener('play', () => { $('playBtn').textContent = '⏸ Pause'; });
  media.addEventListener('pause', () => { $('playBtn').textContent = '▶ Play'; });
  $('playBtn').onclick = () => { if (media.paused) media.play(); else media.pause(); };
  $('rate').onchange = () => { media.playbackRate = Number($('rate').value) || 1; };
  $('scrubber').oninput = () => { media.pause(); media.currentTime = Number($('scrubber').value) || 0; syncTime(); };
  const stepFrame = (d) => { media.pause(); media.currentTime = Math.max(0, Math.min(duration, (media.currentTime || 0) + d / fps)); syncTime(); };
  $('prevFrame').onclick = () => stepFrame(-1);
  $('nextFrame').onclick = () => stepFrame(1);
  $('setIn').onclick = () => { rangeStart = Number(media.currentTime.toFixed(3)); if (rangeEnd != null && rangeEnd <= rangeStart) rangeEnd = null; updateRangeUi(); };
  $('setOut').onclick = () => { rangeEnd = Number(media.currentTime.toFixed(3)); if (rangeStart == null || rangeStart >= rangeEnd) rangeStart = 0; updateRangeUi(); };
  $('loopBtn').onclick = () => { loopRange = !loopRange; $('loopBtn').setAttribute('aria-pressed', String(loopRange)); };
  $('clearRange').onclick = () => { rangeStart = rangeEnd = null; loopRange = false; $('loopBtn').setAttribute('aria-pressed', 'false'); updateRangeUi(); };
  window.addEventListener('keydown', (ev) => {
    if (document.activeElement === $('note')) return;
    if (ev.code === 'Space') { ev.preventDefault(); $('playBtn').click(); }
    else if (ev.key === ',') stepFrame(-1);
    else if (ev.key === '.') stepFrame(1);
    else if (ev.key.toLowerCase() === 'i') $('setIn').click();
    else if (ev.key.toLowerCase() === 'o') $('setOut').click();
    else if (ev.key.toLowerCase() === 'l') $('loopBtn').click();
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
  if (cur.kind === 'box') { cur.rect[2] = x; cur.rect[3] = y; }
  else cur.points.push([x, y]);
  paint();
};
canvas.onlostpointercapture = () => { drawing = false; };
$('pen').onclick = () => openMarkup('pen');
$('box').onclick = () => openMarkup('box');
$('undo').onclick = () => { strokes.pop(); paint(); };
$('clear').onclick = () => { strokes = []; paint(); };
$('note').oninput = updateSaveState;
$('tags').querySelectorAll('.chip').forEach((btn) => {
  btn.onclick = () => {
    activeTag = activeTag === btn.dataset.tag ? '' : btn.dataset.tag;
    $('tags').querySelectorAll('.chip').forEach((el) => el.classList.toggle('active', el.dataset.tag === activeTag));
    updateSaveState();
  };
});
$('closeBtn').onclick = postStudioClose;
$('save').onclick = async () => {
  $('save').disabled = true;
  let png = '', mask = '';
  if (strokes.length > 0 && !canvas.hidden) {
    paint(false); png = canvas.toDataURL('image/png').split(',')[1];
    paint(true); mask = canvas.toDataURL('image/png').split(',')[1];
    paint(false);
  } else if (isVideo && frame.width > 0) {
    const fctx = frame.getContext('2d');
    fctx.drawImage(media, 0, 0, frame.width, frame.height);
    png = frame.toDataURL('image/png').split(',')[1];
  }
  const payload = {
    png, mask,
    time: isVideo ? fmtTime(media.currentTime || 0) : '',
    rangeStart: rangeStart != null && rangeEnd != null && rangeEnd > rangeStart ? rangeStart : null,
    rangeEnd: rangeStart != null && rangeEnd != null && rangeEnd > rangeStart ? rangeEnd : null,
    keyframe: activeKf, actionTag: activeTag, note: $('note').value.trim(),
  };
  await postStudioResult(payload);
};
