import { createWebAudioPlayer } from './viewer-audio.js';
import { createVideoDecoder } from './viewer-decoder.js';
import { createInputController } from './viewer-input.js';
import { createTouchController } from './viewer-touch.js';

const HDR_LEN = 16, VER = 0x01, MAX_PAYLOAD = 8 * 1024 * 1024;
const MSG = {
  HELLO: 0x01, STATUS: 0x02, VIDEO_H264_KEY: 0x10, VIDEO_H264_DELTA: 0x11, VIDEO_JPEG: 0x12, AUDIO_PCM: 0x13,
  REQ_KEYFRAME: 0x20, STREAM_CTRL: 0x21, MOUSE_MOVE: 0x30, MOUSE_BUTTON: 0x31,
  MOUSE_WHEEL: 0x32, KEY_EVENT: 0x33, TEXT_COMMIT: 0x34, IME_STATE: 0x40,
  IME_SET: 0x41, PING: 0x60, PONG: 0x61, CLOSE: 0x7f,
};
const $ = (id) => document.getElementById(id);
const cfg = window.__RV_CONFIG__ || {};
const td = new TextDecoder(), te = new TextEncoder();
const stage = $('stage'), hud = $('hud'), dot = $('status-dot'), labelEl = $('machine-label');
const fpsEl = $('stat-fps'), rttEl = $('stat-rtt'), encEl = $('stat-enc'), resEl = $('stat-res');
const imePill = $('ime-pill'), bindBtn = $('bind-ime-btn'), swapBtn = $('swap-cmd-btn');
const ctrlBtn = $('ctrl-btn'), dispSel = $('disp-sel'), fitBtn = $('fit-btn'), audioBtn = $('audio-btn'), qualSel = $('qual-sel'), fpsSel = $('fps-sel');
const clipBtn = $('clip-btn'), fsBtn = $('fs-btn'), overlay = $('overlay'), spinner = $('spinner');
const ovTitle = $('overlay-title'), ovDesc = $('overlay-desc'), ovHint = $('overlay-hint');
const retryBtn = $('retry-btn'), permOpenBtn = $('perm-open-btn'), permBar = $('perm-bar'), permBarMsg = $('perm-bar-msg'), permBarBtn = $('perm-bar-btn'), permBarClose = $('perm-bar-close'), toast = $('toast');

const isCrossOs = (c, h) => Boolean(c && h && (c === 'darwin') !== (h === 'darwin'));
const st = {
  controlEnabled: true, bindTargetIme: cfg.bindTargetIme !== false, swapCmdCtrl: typeof cfg.swapCmdCtrl === 'boolean' ? cfg.swapCmdCtrl : isCrossOs(cfg.clientOs, cfg.hostOs),
  userSwap: typeof cfg.swapCmdCtrl === 'boolean', rawAltRight: false, displayIdx: 0, displayId: '', canFitViewport: false,
  fitViewport: Boolean(!cfg.mobile && !cfg.isLocal), fitSent: false, audioOn: true, forceJpeg: typeof VideoDecoder !== 'function',
  maxWidth: Number(cfg.width) || 1920, fps: Number(cfg.fps) || 60, bitrateKbps: Number(cfg.bitrateKbps) || 14000, focused: document.hasFocus(), gotFrame: false, hostOs: cfg.hostOs || '',
};

let ws = null, seq = 1, frames = 0, lastFpsAt = performance.now();
let pingT = 0, hbT = 0, hudT = 0, toastT = 0, fitT = 0, permT = 0, lastRes = '';

const encodePkt = (type, bytes, flags = 0) => {
  const pl = bytes instanceof Uint8Array ? bytes : new Uint8Array(0);
  const out = new Uint8Array(HDR_LEN + pl.byteLength), dv = new DataView(out.buffer);
  dv.setUint8(0, VER); dv.setUint8(1, type); dv.setUint16(2, flags & 0xffff, false);
  dv.setUint32(4, seq >>> 0, false); dv.setUint32(8, Date.now() >>> 0, false);
  dv.setUint32(12, pl.byteLength >>> 0, false);
  seq = (seq + 1) >>> 0;
  if (pl.byteLength) out.set(pl, HDR_LEN);
  return out;
};
const decodePkt = (buf) => {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < HDR_LEN) return null;
  const dv = new DataView(buf), len = dv.getUint32(12, false);
  if (dv.getUint8(0) !== VER || len > MAX_PAYLOAD || HDR_LEN + len > buf.byteLength) return null;
  return { type: dv.getUint8(1), flags: dv.getUint16(2, false), payload: new Uint8Array(buf, HDR_LEN, len) };
};
const sendBin = (type, pl, flags = 0) => { if (ws?.readyState === WebSocket.OPEN) ws.send(encodePkt(type, pl, flags)); };
const sendJson = (type, obj) => sendBin(type, te.encode(JSON.stringify(obj)));
const sendLocal = (local) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ local, bindTargetIme: st.bindTargetIme })); };
const showToast = (m) => { toast.textContent = m; toast.classList.remove('is-hidden'); clearTimeout(toastT); toastT = setTimeout(() => toast.classList.add('is-hidden'), 1800); };
const focusStage = () => stage.focus({ preventScroll: true });

const setOverlay = (show, kind = 'connecting', title = '', desc = '', hint = '', retry = false) => {
  dot.dataset.state = kind;
  overlay.classList.toggle('is-hidden', !show);
  if (!show) return;
  spinner.classList.toggle('is-hidden', kind !== 'connecting');
  ovTitle.textContent = title; ovDesc.textContent = desc;
  ovHint.textContent = hint; ovHint.classList.toggle('is-hidden', !hint);
  retryBtn.classList.toggle('is-hidden', !retry);
};

const syncButtons = () => {
  bindBtn.setAttribute('aria-pressed', String(st.bindTargetIme)); bindBtn.textContent = st.bindTargetIme ? '대상 입력소스 연결' : '로컬 입력';
  swapBtn.setAttribute('aria-pressed', String(st.swapCmdCtrl)); ctrlBtn.setAttribute('aria-pressed', String(st.controlEnabled)); ctrlBtn.textContent = st.controlEnabled ? '제어 ON' : '보기 전용';
  if (qualSel) qualSel.value = st.maxWidth >= 2560 ? '3840:20000' : (st.maxWidth >= 1600 ? '1920:14000' : '1280:5000');
  fpsSel.value = st.fps >= 50 ? '60' : '30';
};

const sendStreamCtrl = () => {
  const dpr = window.devicePixelRatio || 1;
  sendJson(MSG.STREAM_CTRL, { displayId: st.displayId, maxWidth: st.maxWidth, fps: st.fps, bitrateKbps: st.bitrateKbps, ...(st.forceJpeg ? { codec: 'jpeg' } : {}), ...(st.canFitViewport ? { fitViewport: st.fitViewport, viewportW: Math.round(window.innerWidth * dpr), viewportH: Math.round(window.innerHeight * dpr) } : {}) });
};

const updateDisplays = (list) => {
  if (!Array.isArray(list) || !list.length) return;
  const cur = st.displayId;
  dispSel.replaceChildren(...list.map((d, i) => {
    const opt = document.createElement('option'), id = String(d.id ?? i);
    opt.value = id; opt.textContent = d.label || d.name || `화면 ${i + 1}`; opt.dataset.idx = String(i);
    if (cur ? id === cur : Boolean(d.primary) || i === 0) { opt.selected = true; st.displayId = id; st.displayIdx = i; }
    return opt;
  }));
};

const updateIme = (info) => {
  const lang = String(info?.lang || '').toLowerCase() === 'ko' ? 'ko' : 'en';
  const badge = lang === 'ko' ? '한' : 'EN';
  imePill.dataset.lang = lang; imePill.textContent = badge;
  imePill.title = `대상 입력소스: ${info?.label || info?.sourceId || badge} (클릭하여 전환)`;
  imePill.setAttribute('aria-label', `대상 입력소스: ${badge}`);
};

const handleStatus = (s) => {
  if (s.encoder) encEl.textContent = String(s.encoder);
  if (s.displays) updateDisplays(s.displays);
  if (typeof s.hasAudio === 'boolean') audioBtn?.classList.toggle('is-hidden', !s.hasAudio);
  if (typeof s.canFitViewport === 'boolean') {
    st.canFitViewport = s.canFitViewport; fitBtn?.classList.toggle('is-hidden', !st.canFitViewport);
    if (st.canFitViewport && st.fitViewport && !st.fitSent) { st.fitSent = true; fitBtn?.setAttribute('aria-pressed', 'true'); sendStreamCtrl(); }
  }
  if (st.fitSent && typeof s.fitViewport === 'boolean') { st.fitViewport = s.fitViewport; fitBtn?.setAttribute('aria-pressed', String(st.fitViewport)); }
  const osName = String(s.platform || s.hostOs || '').toLowerCase();
  if (osName) {
    st.hostOs = osName.includes('darwin') || osName.includes('mac') ? 'darwin' : osName;
    if (!st.userSwap) { st.swapCmdCtrl = isCrossOs(cfg.clientOs, st.hostOs); syncButtons(); }
  }
  const code = String(s.code || s.state || '');
  if (code === 'info' && s.message) return showToast(String(s.message));
  if (code === 'control_disabled') return showToast('대상 머신에서 원격 제어가 꺼져 있습니다.');
  if (s.state === 'input_error' || code === 'input_error') {
    if (s.code === 'permission_missing' && st.hostOs === 'darwin' && permBar) {
      if (permBarMsg) permBarMsg.textContent = s.message || '대상 Mac의 손쉬운 사용 권한이 필요합니다.';
      permBar.classList.remove('is-hidden');
      clearTimeout(permT); permT = setTimeout(() => permBar.classList.add('is-hidden'), 6000);
    }
    return showToast(s.message || '원격 입력 오류: 대상 OS 권한을 확인하세요.');
  }
  const consent = Boolean(s.consentRequired || code === 'consent_required');
  const perm = Boolean(s.permissionMissing || code === 'permission_missing' || /권한|Screen Recording|Accessibility/i.test(String(s.message || s.error || '')));
  if (code === 'error' || code === 'capture_error' || s.error || consent || perm) {
    const hint = s.hint || (consent ? '대상 머신에서 원격 화면 공유 동의를 승인해 주세요.' : perm ? '대상 OS의 화면 기록/접근성 권한을 허용한 뒤 다시 연결하세요.' : '');
    if (permOpenBtn) permOpenBtn.classList.toggle('is-hidden', !perm);
    setOverlay(true, 'error', s.title || '원격 화면을 열 수 없습니다', s.error || s.message || '호스트 권한 또는 연결 상태를 확인하세요.', hint, true);
  } else if ((code === 'streaming' || code === 'ready') && st.gotFrame) dot.dataset.state = 'live';
};

const audio = createWebAudioPlayer();
const decoder = createVideoDecoder({
  canvas: stage,
  onFrame: ({ width, height, encoder }) => {
    frames += 1;
    if (encoder) encEl.textContent = encoder;
    const res = `${width}×${height}`;
    if (res !== lastRes) { lastRes = res; resEl.textContent = res; }
    if (!st.gotFrame) { st.gotFrame = true; setOverlay(false, 'live'); hud.classList.add('hud-hidden'); focusStage(); }
  },
  onNeedKeyframe: () => sendBin(MSG.REQ_KEYFRAME),
  onNeedJpegFallback: () => { if (st.forceJpeg) return; st.forceJpeg = true; sendJson(MSG.STREAM_CTRL, { codec: 'jpeg', maxWidth: Math.min(st.maxWidth, 1280), fps: Math.min(st.fps, 24) }); },
  onError: showToast,
});

const pack = (len, fill) => { const b = new Uint8Array(len); fill(new DataView(b.buffer)); return b; };
const inputHandlers = {
  onMouseMove: (m) => sendBin(MSG.MOUSE_MOVE, pack(6, (dv) => {
    dv.setUint16(0, m.xNorm, false); dv.setUint16(2, m.yNorm, false); dv.setUint8(4, m.dispIdx); dv.setUint8(5, m.btnMask);
  })),
  onMouseButton: (m) => sendBin(MSG.MOUSE_BUTTON, pack(8, (dv) => {
    dv.setUint16(0, m.xNorm, false); dv.setUint16(2, m.yNorm, false);
    dv.setUint8(4, m.dispIdx); dv.setUint8(5, m.btn); dv.setUint8(6, m.state); dv.setUint8(7, m.modsMask);
  })),
  onMouseWheel: (m) => sendBin(MSG.MOUSE_WHEEL, pack(10, (dv) => {
    dv.setUint16(0, m.xNorm, false); dv.setUint16(2, m.yNorm, false);
    dv.setUint8(4, m.dispIdx); dv.setUint8(5, m.flags); dv.setInt16(6, m.dx, false); dv.setInt16(8, m.dy, false);
  })),
  onKeyEvent: (k) => sendBin(MSG.KEY_EVENT, pack(4, (dv) => {
    dv.setUint16(0, k.hid, false); dv.setUint8(2, k.modsMask); dv.setUint8(3, 0);
  }), k.flags),
  onTextCommit: (text) => sendBin(MSG.TEXT_COMMIT, te.encode(text)),
  onImeToggle: () => sendJson(MSG.IME_SET, { action: 'toggle' }),
};
const input = createInputController({
  canvas: stage, getState: () => st, ...inputHandlers,
  onFocusChange: (f) => { st.focused = f; sendLocal(f ? 'focus' : 'blur'); },
});
const touch = createTouchController({
  canvas: stage, bar: $('mobile-bar'), cursorEl: $('touch-cursor'), kbdInput: $('mobile-kbd'),
  getState: () => st, ...inputHandlers, onToast: showToast,
});

const sendPing = () => sendBin(MSG.PING, pack(8, (dv) => dv.setBigUint64(0, BigInt(Date.now()), false)));

const connect = () => {
  clearInterval(pingT); clearInterval(hbT);
  try { ws?.close(); } catch {}
  st.gotFrame = false; decoder.reset(); permBar?.classList.add('is-hidden');
  setOverlay(true, 'connecting', `${cfg.label || '원격 머신'} 연결 중…`, '고속 WebCodecs 스트림을 초기화하고 있습니다.');
  const tok = cfg.token || new URLSearchParams(location.search).get('token') || '';
  const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const targetWs = cfg.wsUrl ? `${wsProto}//${location.host}${cfg.wsUrl}` : `${wsProto}//${location.host}/ws?token=${encodeURIComponent(tok)}`;
  ws = new WebSocket(targetWs);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    sendStreamCtrl(); sendBin(MSG.REQ_KEYFRAME); sendPing();
    if (document.hasFocus()) sendLocal('focus');
    pingT = setInterval(() => {
      sendPing();
      const now = performance.now();
      fpsEl.textContent = String(Math.round(frames / Math.max(0.25, (now - lastFpsAt) / 1000)));
      frames = 0; lastFpsAt = now;
    }, 1000);
    hbT = setInterval(() => { if (st.focused && st.bindTargetIme) sendLocal('heartbeat'); }, 1500);
  };
  ws.onmessage = (ev) => {
    const pkt = decodePkt(ev.data);
    if (!pkt) return;
    if (pkt.type === MSG.VIDEO_H264_KEY) decoder.decodeH264(pkt.payload, true);
    else if (pkt.type === MSG.VIDEO_H264_DELTA) decoder.decodeH264(pkt.payload, false);
    else if (pkt.type === MSG.VIDEO_JPEG) decoder.decodeJpeg(pkt.payload);
    else if (pkt.type === MSG.AUDIO_PCM && st.audioOn) audio.push(pkt.payload);
    else if (pkt.type === MSG.IME_STATE) { try { updateIme(JSON.parse(td.decode(pkt.payload))); } catch {} }
    else if (pkt.type === MSG.HELLO || pkt.type === MSG.STATUS) { try { handleStatus(JSON.parse(td.decode(pkt.payload))); } catch {} }
    else if (pkt.type === MSG.PONG) {
      let rtt = -1;
      if (pkt.payload.byteLength >= 8 && pkt.payload[0] !== 0x7b) rtt = Math.max(0, Date.now() - Number(new DataView(pkt.payload.buffer, pkt.payload.byteOffset, 8).getBigUint64(0, false)));
      else {
        try {
          const j = JSON.parse(td.decode(pkt.payload));
          if (Number(j.ts) > 0) rtt = Math.max(0, Date.now() - Number(j.ts));
          else if (Number(j.t) > 0) rtt = ((Date.now() >>> 0) - (Number(j.t) >>> 0)) >>> 0;
        } catch {}
      }
      if (rtt >= 0 && rtt < 60000) rttEl.textContent = String(rtt);
    } else if (pkt.type === MSG.CLOSE) setOverlay(true, 'error', '연결이 종료되었습니다', '원격 스트림 세션이 닫혔습니다.', '', true);
  };
  ws.onclose = () => {
    clearInterval(pingT); clearInterval(hbT);
    setOverlay(true, 'error', '연결이 끊어졌습니다', '네트워크 또는 호스트 상태를 확인하세요.', '', true);
  };
  ws.onerror = () => { dot.dataset.state = 'error'; };
};

const bumpHud = () => {
  hud.classList.remove('hud-hidden'); clearTimeout(hudT);
  hudT = setTimeout(() => { if (!hud.matches(':hover')) hud.classList.add('hud-hidden'); }, 2000);
};
document.addEventListener('mousemove', (e) => { if (e.clientY <= 8) bumpHud(); });
hud.addEventListener('mouseenter', bumpHud);
hud.addEventListener('mouseleave', () => { clearTimeout(hudT); hudT = setTimeout(() => { if (!hud.matches(':hover')) hud.classList.add('hud-hidden'); }, 400); });
document.addEventListener('fullscreenchange', () => { fsBtn.setAttribute('aria-pressed', String(Boolean(document.fullscreenElement))); bumpHud(); focusStage(); });

imePill.onclick = () => { sendJson(MSG.IME_SET, { action: 'toggle' }); focusStage(); };
bindBtn.onclick = () => { st.bindTargetIme = !st.bindTargetIme; syncButtons(); sendLocal(st.bindTargetIme && st.focused ? 'focus' : 'blur'); focusStage(); };
swapBtn.onclick = () => { st.swapCmdCtrl = !st.swapCmdCtrl; st.userSwap = true; syncButtons(); focusStage(); };
ctrlBtn.onclick = () => { st.controlEnabled = !st.controlEnabled; if (!st.controlEnabled) input.releaseAllKeys(); syncButtons(); focusStage(); };
dispSel.onchange = () => { st.displayId = dispSel.value; st.displayIdx = Number(dispSel.selectedOptions[0]?.dataset.idx || 0); sendStreamCtrl(); focusStage(); };
if (fitBtn) fitBtn.onclick = () => { st.fitViewport = !st.fitViewport; fitBtn.setAttribute('aria-pressed', String(st.fitViewport)); sendStreamCtrl(); focusStage(); };
if (audioBtn) audioBtn.onclick = () => { st.audioOn = !st.audioOn; audio.setMuted(!st.audioOn); audioBtn.setAttribute('aria-pressed', String(st.audioOn)); audioBtn.textContent = st.audioOn ? '소리 ON' : '음소거'; sendJson(MSG.STREAM_CTRL, { audio: st.audioOn }); focusStage(); };
for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(ev, () => audio.unlock(), { passive: true });
window.addEventListener('resize', () => { if (!st.fitViewport) return; clearTimeout(fitT); fitT = setTimeout(() => { if (st.fitViewport) sendStreamCtrl(); }, 450); });
if (qualSel) qualSel.onchange = () => { const [w, br] = String(qualSel.value || '1920:14000').split(':').map(Number); st.maxWidth = w || 1920; st.bitrateKbps = br || 14000; sendStreamCtrl(); focusStage(); };
fpsSel.onchange = () => { st.fps = Number(fpsSel.value) || 60; sendStreamCtrl(); focusStage(); };
fsBtn.onclick = () => { (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}); };
retryBtn.onclick = connect;
const openTargetPerms = (scope) => { sendJson(MSG.STREAM_CTRL, { openPermissions: scope }); showToast('대상 Mac 권한 설정 창을 요청했습니다.'); };
if (permOpenBtn) permOpenBtn.onclick = () => openTargetPerms('all');
if (permBarBtn) permBarBtn.onclick = () => openTargetPerms('accessibility');
if (permBarClose) permBarClose.onclick = () => permBar?.classList.add('is-hidden');
clipBtn.onclick = async () => {
  let txt = '';
  try { txt = await navigator.clipboard.readText(); } catch { txt = window.prompt('원격 머신에 붙여넣을 텍스트') || ''; }
  if (txt) { sendBin(MSG.TEXT_COMMIT, te.encode(txt)); showToast(`붙여넣기 전송 (${txt.length}자)`); }
  focusStage();
};
window.addEventListener('beforeunload', () => { sendLocal('blur'); audio.dispose(); touch.dispose(); input.dispose(); decoder.dispose(); });

labelEl.textContent = cfg.label || cfg.machine || '로컬 화면';
document.title = `Gild Remote View — ${labelEl.textContent}`;
syncButtons();
connect();
