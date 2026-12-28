const cfg = window.__STUDIO__ || {};
const $ = (id) => document.getElementById(id);
const audio = $('audioEl');
const canvas = $('waveCanvas');
const ctx = canvas.getContext('2d');

let audioBuf = null, peaks = [], duration = 0, zoom = 1, viewOffset = 0;
let rangeStart = null, rangeEnd = null, dragAnchor = null, dragging = false;
let loopRange = false, activeTag = '', rafId = 0;

const fmtTime = (sec) => {
  const n = Math.max(0, Number(sec) || 0);
  const ms = Math.round(n * 1000) % 1000;
  const ts = Math.floor(n);
  const m = Math.floor(ts / 60), s = ts % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
};

$('title').textContent = cfg.fileName || 'Audio Waveform Studio';

const hasRange = () => rangeStart != null && rangeEnd != null && rangeEnd - rangeStart > 0.02;

const updateUi = () => {
  const ok = hasRange();
  $('rangePill').hidden = !ok;
  $('playSelBtn').disabled = !ok;
  if (ok) {
    $('rangePill').textContent = `구간 ${fmtTime(rangeStart)} – ${fmtTime(rangeEnd)} (${(rangeEnd - rangeStart).toFixed(2)}s)`;
  }
  $('playheadPill').textContent = `${fmtTime(audio.currentTime || 0)} / ${fmtTime(duration)}`;
  $('save').disabled = !(ok || $('note').value.trim() || activeTag);
};

const computePeaks = (buf, buckets = 1600) => {
  const ch0 = buf.getChannelData(0);
  const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
  const step = Math.max(1, Math.floor(ch0.length / buckets));
  const out = [];
  for (let i = 0; i < ch0.length; i += step) {
    let mx = 0, sq = 0, cnt = 0;
    const end = Math.min(ch0.length, i + step);
    for (let j = i; j < end; j += 1) {
      const v = ch1 ? (Math.abs(ch0[j]) + Math.abs(ch1[j])) * 0.5 : Math.abs(ch0[j]);
      if (v > mx) mx = v;
      sq += v * v;
      cnt += 1;
    }
    out.push({ peak: mx, rms: cnt ? Math.sqrt(sq / cnt) : 0 });
  }
  return out;
};

const visibleWindow = () => {
  const span = duration > 0 ? duration / zoom : 1;
  const maxStart = Math.max(0, duration - span);
  const start = Math.max(0, Math.min(viewOffset, maxStart));
  return { start, end: start + span, span };
};

const timeToX = (t, w) => {
  const { start, span } = visibleWindow();
  return ((t - start) / span) * w;
};

const xToTime = (x, w) => {
  const { start, span } = visibleWindow();
  return Math.max(0, Math.min(duration, start + (x / Math.max(1, w)) * span));
};

const draw = () => {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 900, h = canvas.clientHeight || 280;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0e121b';
  ctx.fillRect(0, 0, w, h);

  const rulerH = 22, midY = rulerH + (h - rulerH) / 2, ampH = (h - rulerH) * 0.43;
  const { start, end, span } = visibleWindow();
  ctx.fillStyle = '#141925';
  ctx.fillRect(0, 0, w, rulerH);
  ctx.strokeStyle = '#242c3c';
  ctx.beginPath(); ctx.moveTo(0, rulerH); ctx.lineTo(w, rulerH); ctx.moveTo(0, midY); ctx.lineTo(w, midY); ctx.stroke();

  const tickStep = span <= 5 ? 0.5 : (span <= 20 ? 1 : (span <= 90 ? 5 : 15));
  ctx.fillStyle = '#7e8ba3'; ctx.font = '10px system-ui';
  for (let t = Math.ceil(start / tickStep) * tickStep; t <= end; t += tickStep) {
    const x = timeToX(t, w);
    ctx.strokeStyle = '#1d2433'; ctx.beginPath(); ctx.moveTo(x, rulerH); ctx.lineTo(x, h); ctx.stroke();
    ctx.fillText(fmtTime(t).slice(0, 5), x + 3, 14);
  }

  if (peaks.length > 0 && duration > 0) {
    const n = peaks.length;
    const i0 = Math.max(0, Math.floor((start / duration) * n));
    const i1 = Math.min(n, Math.ceil((end / duration) * n));
    const count = Math.max(1, i1 - i0);
    const barW = Math.max(1.2, w / count);
    for (let i = i0; i < i1; i += 1) {
      const t = (i / n) * duration;
      const x = timeToX(t, w);
      const inSel = hasRange() && t >= rangeStart && t <= rangeEnd;
      const pkH = Math.max(2, peaks[i].peak * ampH);
      const rmsH = Math.max(1, peaks[i].rms * ampH);
      ctx.fillStyle = inSel ? 'rgba(245, 158, 11, 0.42)' : 'rgba(91, 155, 255, 0.35)';
      ctx.fillRect(x, midY - pkH, Math.max(1, barW - 0.5), pkH * 2);
      ctx.fillStyle = inSel ? '#fbbf24' : '#60a5fa';
      ctx.fillRect(x, midY - rmsH, Math.max(1, barW - 0.5), rmsH * 2);
    }
  }

  if (hasRange()) {
    const x0 = Math.max(0, timeToX(rangeStart, w));
    const x1 = Math.min(w, timeToX(rangeEnd, w));
    ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
    ctx.fillRect(x0, rulerH, Math.max(2, x1 - x0), h - rulerH);
    ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x0, rulerH); ctx.lineTo(x0, h); ctx.moveTo(x1, rulerH); ctx.lineTo(x1, h); ctx.stroke();
    ctx.lineWidth = 1;
  }

  const px = timeToX(audio.currentTime || 0, w);
  if (px >= 0 && px <= w) {
    ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
    ctx.lineWidth = 1;
  }
};

const tick = () => {
  if (!audio.paused) {
    if (loopRange && hasRange() && audio.currentTime >= rangeEnd) audio.currentTime = rangeStart;
    draw(); updateUi();
    rafId = requestAnimationFrame(tick);
  }
};

const assetUrl = cfg.assetUrl || '/asset';
const postStudioResult = async (payload) => {
  if (window.GildStudio?.postMessage) {
    window.GildStudio.postMessage(JSON.stringify({ type: 'submit', mode: 'audio', source: cfg.source || '', ...payload }));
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

const initAudio = async () => {
  audio.src = assetUrl;
  try {
    const arr = await fetch(assetUrl).then((r) => r.arrayBuffer());
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    audioBuf = await ac.decodeAudioData(arr);
    duration = audioBuf.duration || 0;
    peaks = computePeaks(audioBuf, 1400);
    $('metaPill').textContent = `${fmtTime(duration)} · ${audioBuf.sampleRate} Hz · ${audioBuf.numberOfChannels}ch`;
    await ac.close().catch(() => {});
    draw(); updateUi();
  } catch {
    audio.onloadedmetadata = () => {
      duration = audio.duration || 0;
      $('metaPill').textContent = `${fmtTime(duration)} (파형 폴백)`;
      draw(); updateUi();
    };
  }
};

canvas.onpointerdown = (e) => {
  if (!duration || e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  const r = canvas.getBoundingClientRect();
  const t = xToTime(e.clientX - r.left, r.width);
  dragAnchor = t; dragging = true;
  audio.currentTime = t;
  rangeStart = rangeEnd = null;
  draw(); updateUi();
};
canvas.onpointermove = (e) => {
  if (!dragging || dragAnchor == null) return;
  const r = canvas.getBoundingClientRect();
  const t = xToTime(e.clientX - r.left, r.width);
  if (Math.abs(t - dragAnchor) > 0.03) {
    rangeStart = Math.min(dragAnchor, t);
    rangeEnd = Math.max(dragAnchor, t);
  }
  draw(); updateUi();
};
canvas.onlostpointercapture = () => { dragging = false; };
canvas.onwheel = (e) => {
  if (!duration || zoom <= 1) return;
  e.preventDefault();
  const span = duration / zoom;
  viewOffset = Math.max(0, Math.min(duration - span, viewOffset + (e.deltaY > 0 ? 1 : -1) * span * 0.15));
  draw();
};

audio.onplay = () => { $('playBtn').textContent = '⏸ Pause'; cancelAnimationFrame(rafId); rafId = requestAnimationFrame(tick); };
audio.onpause = () => { $('playBtn').textContent = '▶ Play'; cancelAnimationFrame(rafId); draw(); updateUi(); };
$('playBtn').onclick = () => { if (audio.paused) audio.play(); else audio.pause(); };
$('playSelBtn').onclick = () => { if (!hasRange()) return; audio.currentTime = rangeStart; audio.play(); };
$('loopBtn').onclick = () => { loopRange = !loopRange; $('loopBtn').setAttribute('aria-pressed', String(loopRange)); };
$('setIn').onclick = () => { rangeStart = Number((audio.currentTime || 0).toFixed(3)); if (rangeEnd != null && rangeEnd <= rangeStart) rangeEnd = null; draw(); updateUi(); };
$('setOut').onclick = () => { rangeEnd = Number((audio.currentTime || 0).toFixed(3)); if (rangeStart == null || rangeStart >= rangeEnd) rangeStart = 0; draw(); updateUi(); };
$('clearRange').onclick = () => { rangeStart = rangeEnd = null; loopRange = false; $('loopBtn').setAttribute('aria-pressed', 'false'); draw(); updateUi(); };
$('rate').onchange = () => { audio.playbackRate = Number($('rate').value) || 1; };
$('zoom').oninput = () => { zoom = Number($('zoom').value) || 1; draw(); };
$('note').oninput = updateUi;
$('tags').querySelectorAll('.chip').forEach((btn) => {
  btn.onclick = () => {
    activeTag = activeTag === btn.dataset.tag ? '' : btn.dataset.tag;
    $('tags').querySelectorAll('.chip').forEach((el) => el.classList.toggle('active', el.dataset.tag === activeTag));
    updateUi();
  };
});
window.addEventListener('keydown', (ev) => {
  if (document.activeElement === $('note')) return;
  if (ev.code === 'Space') { ev.preventDefault(); $('playBtn').click(); }
  else if (ev.key.toLowerCase() === 'i') $('setIn').click();
  else if (ev.key.toLowerCase() === 'o') $('setOut').click();
  else if (ev.key.toLowerCase() === 'l') $('loopBtn').click();
});
window.addEventListener('resize', draw);
$('closeBtn').onclick = postStudioClose;
$('save').onclick = async () => {
  $('save').disabled = true;
  draw();
  const png = canvas.toDataURL('image/png').split(',')[1];
  const payload = {
    png, mask: '', time: fmtTime(audio.currentTime || 0),
    rangeStart: hasRange() ? Number(rangeStart.toFixed(3)) : null,
    rangeEnd: hasRange() ? Number(rangeEnd.toFixed(3)) : null,
    actionTag: activeTag, note: $('note').value.trim(),
  };
  await postStudioResult(payload);
};

initAudio();
