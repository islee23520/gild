import { execPythonProbe, parseProbeJson } from './py-transport.js';
import { swapViewerMods } from './remote-keylock.js';

const loadWsConnect = async () => {
  try { const m = await import('websocket'); return typeof m?.WebSocket?.connect === 'function' ? m.WebSocket.connect : null; } catch { return null; }
};

const SPAWN_DAEMON_PY = [
  'import json,os,shutil,subprocess,sys',
  'script,mach,home,mw,fps,ofps,br=sys.argv[1:8]',
  'if not os.path.isfile(script): print(json.dumps({"ok":False,"error":"rv-main-daemon.mjs 미설치"})); sys.exit(0)',
  'cands=[shutil.which("node"),os.path.expanduser("~/opt/node24/bin/node"),os.path.expanduser("~/.local/share/mise/shims/node"),"/opt/homebrew/bin/node","/usr/local/bin/node",os.path.join(os.environ.get("NVM_SYMLINK",""),"node.exe"),r"C:\\Program Files\\nodejs\\node.exe"]',
  'node=next((p for p in cands if p and os.path.isfile(p)),None)',
  'if not node: print(json.dumps({"ok":False,"error":"Node.js 없음"})); sys.exit(0)',
  'cmd=[node,script,"--machine",mach,"--app-home",home,"--width",mw,"--fps",fps,"--out-fps",ofps,"--bitrate",br]',
  'kw={"stdin":subprocess.DEVNULL,"stdout":subprocess.PIPE,"stderr":subprocess.DEVNULL}',
  'if os.name=="nt": kw["creationflags"]=0x00000008|0x00000200',
  'else: kw["start_new_session"]=True',
  'p=subprocess.Popen(cmd,**kw)',
  'line=p.stdout.readline().decode("utf-8","replace").strip() if p.stdout else ""',
  'try: p.stdout.close()',
  'except Exception: pass',
  'print(line if line.startswith("{") else json.dumps({"ok":False,"error":"스트림 브리지 시작 실패"}))',
].join('\n');

const KEY_TO_HID = {
  enter: 0x28, return: 0x28, escape: 0x29, backspace: 0x2a, tab: 0x2b, space: 0x2c,
  '-': 0x2d, '=': 0x2e, '[': 0x2f, ']': 0x30, '\\': 0x31, ';': 0x33, "'": 0x34, '`': 0x35, ',': 0x36, '.': 0x37, '/': 0x38,
  capslock: 0x39, insert: 0x49, home: 0x4a, pageup: 0x4b, delete: 0x4c, end: 0x4d, pagedown: 0x4e,
  right: 0x4f, arrowright: 0x4f, left: 0x50, arrowleft: 0x50, down: 0x51, arrowdown: 0x51, up: 0x52, arrowup: 0x52,
};
for (let i = 0; i < 26; i += 1) KEY_TO_HID[String.fromCharCode(97 + i)] = 0x04 + i;
for (let i = 0; i < 9; i += 1) KEY_TO_HID[String(i + 1)] = 0x1e + i;
KEY_TO_HID['0'] = 0x27;
for (let i = 1; i <= 12; i += 1) KEY_TO_HID[`f${i}`] = 0x39 + i;

const SHIFT_MAP = {
  '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '~': '`', '<': ',', '>': '.', '?': '/',
};

const decodeText = (frame) => {
  if (typeof frame === 'string') return frame;
  if (!(frame instanceof Uint8Array)) return '';
  if (typeof TextDecoder === 'function') return new TextDecoder('utf-8').decode(frame);
  let out = '';
  for (let i = 0; i < frame.length; i += 1) out += String.fromCharCode(frame[i]);
  return out;
};

const SPACE_NAV_KEYS = new Set(['up', 'down', 'arrowup', 'arrowdown', 'pageup', 'pagedown']);
export const mapGpuiWheelDelta = (e) => ({
  dx: (e?.delta?.x || 0) < 0 ? 2 : ((e?.delta?.x || 0) > 0 ? -2 : 0),
  dy: (e?.delta?.y || 0) < 0 ? 3 : ((e?.delta?.y || 0) > 0 ? -3 : 0),
});
export const isSpaceSwitchKey = (e) => {
  const low = String(e?.key || '').toLowerCase(), m = e?.modifiers || {};
  if (!m.control || m.alt || m.meta || m.platform) return false;
  if (!m.shift && /^[1-9]$/.test(low)) return true;
  return Boolean(m.shift && SPACE_NAV_KEYS.has(low));
};

export const mapGpuiKeyToStreamEvent = (e, isDown = true, { swapCmdCtrl = false } = {}) => {
  const raw = String(e?.key || '').trim(), low = raw.toLowerCase(), m = e?.modifiers || {};
  const rawMods = (m.shift ? 1 : 0) | (m.control ? 2 : 0) | (m.alt ? 4 : 0) | ((m.platform || m.meta) ? 8 : 0);
  if (low === 'hangulmode' || low === 'lang1' || low === 'altright') return isDown ? { t: 'ime', action: 'toggle' } : null;
  if ((rawMods & 2 || rawMods & 1) && !(rawMods & 4) && !(rawMods & 8) && (low === 'space' || low === ' ')) {
    return isDown ? { t: 'ime', action: 'toggle' } : null;
  }
  let mods = swapViewerMods(rawMods, swapCmdCtrl);
  const kc = typeof e?.key_char === 'string' ? e.key_char : '';
  if (isDown && kc && !(mods & 2) && !(mods & 4) && !(mods & 8) && /[^\x00-\x7F]/.test(kc)) {
    return { t: 'text', text: kc };
  }
  let base = low;
  if (SHIFT_MAP[raw]) { base = SHIFT_MAP[raw]; mods |= 1; }
  else if (raw.length === 1 && raw >= 'A' && raw <= 'Z') { base = low; mods |= 1; }
  const hid = KEY_TO_HID[base] || 0;
  if (hid) return { t: 'key', action: isDown ? 'down' : 'up', hid, mods };
  if (isDown && kc && !(mods & 2) && !(mods & 4) && !(mods & 8)) return { t: 'text', text: kc };
  return null;
};

export const sendMainStreamMsg = (view, msg) => {
  const st = view?._rvStream;
  if (!st?.ws || st.closed) return false;
  if (msg?.t === 'move') {
    const now = Date.now();
    if (now - (st.lastMoveAt || 0) < 25) return true;
    st.lastMoveAt = now;
  }
  try {
    const p = st.ws.write(JSON.stringify(msg));
    if (p && typeof p.catch === 'function') p.catch(() => {});
    return true;
  } catch { return false; }
};

export const stopMainStreamSession = (view) => {
  const st = view?._rvStream;
  if (!st) return;
  st.closed = true;
  st.hbTimer?.cancel?.(); st.hbTimer = null;
  st.startTimer?.cancel?.(); st.startTimer = null;
  try { st.ws?.write?.(JSON.stringify({ t: 'close' }))?.catch?.(() => {}); } catch {}
  try { st.ws?.close?.()?.catch?.(() => {}); } catch {}
  st.ws = null;
  view._rvStream = null;
  view.rvStreamMode = false;
};

export const pushRemoteFrameState = (view, rel, now = Date.now()) => {
  if (!view || !rel || rel === view.rvFrameRel) return;
  const seq = (view._rvFrameOrd = (view._rvFrameOrd || 0) + 1);
  const item = { rel, seq, at: now };
  const hist = Array.isArray(view._rvFrameHist) ? view._rvFrameHist : (view._rvFrameHist = []);
  hist.push(item);
  if (hist.length > 80) hist.splice(0, hist.length - 80);
  if (!view.rvAnchorFrame) view.rvAnchorFrame = item;
  else {
    for (let i = hist.length - 2; i >= 0; i -= 1) {
      if ((now - hist[i].at) >= 300) { view.rvAnchorFrame = hist[i]; break; }
    }
  }
  view.rvBackFrameRel = view.rvPrevFrameRel || '';
  view.rvPrevFrameRel = view.rvFrameRel || '';
  view.rvFrameRel = rel;
  const recent = [];
  for (let i = Math.max(0, hist.length - 3); i < hist.length; i += 1) {
    if (!view.rvAnchorFrame || hist[i].rel !== view.rvAnchorFrame.rel) recent.push(hist[i]);
  }
  view.rvRecentFrames = recent;
};

export const clearRemoteFrameState = (view) => {
  if (!view) return;
  view.rvFrameRel = ''; view.rvPrevFrameRel = ''; view.rvBackFrameRel = '';
  view.rvAnchorFrame = null; view.rvRecentFrames = []; view._rvFrameHist = [];
};

export const startMainStreamSession = (view, cx, {
  exec, appHomePath, machine = null, maxWidth = 1920, outFps = 60, bitrateKbps = 14000, onFallback = null, isWindowActive = null,
}) => {
  stopMainStreamSession(view);
  const tok = view._rvToken;
  const base = String(appHomePath || '').replace(/[\\/]+$/, '');
  const daemonPath = `${base}/mods/chat-layout/stream/rv-main-daemon.mjs`;
  const st = { ws: null, closed: false, hbTimer: null, lastMoveAt: 0, connected: false, gotFrame: false, fitSent: false };
  view._rvStream = st;
  view.rvStreamMode = true;

  const fallback = (reason) => {
    if (st.closed || view.rvClosed || view._rvToken !== tok) return;
    stopMainStreamSession(view);
    if (typeof onFallback === 'function') onFallback(reason);
  };

  cx.spawn(async (ncx) => {
    const spawned = await execPythonProbe({
      exec, source: SPAWN_DAEMON_PY,
      args: [daemonPath, String(machine || '__local__'), base, String(maxWidth), '60', String(outFps), String(bitrateKbps)],
      machine: null, timeout: 7000, appHomePath: base,
    });
    const info = parseProbeJson(spawned?.stdout);
    if (st.closed || view.rvClosed || view._rvToken !== tok) return;
    if (!info?.ok || !info.port || !info.token) return fallback(info?.error || 'daemon_failed');

    let ws;
    try {
      const wsConnect = await loadWsConnect();
      if (!wsConnect) return fallback('ws_unavailable');
      ws = await wsConnect(`ws://127.0.0.1:${info.port}/ws?token=${encodeURIComponent(info.token)}`, {});
    } catch (e) {
      return fallback(String(e?.message || e || 'ws_connect_failed'));
    }
    if (st.closed || view.rvClosed || view._rvToken !== tok) { try { await ws.close(); } catch {} return; }
    st.ws = ws;
    st.connected = true;
    sendMainStreamMsg(view, { t: 'local', local: 'focus' });
    st.startTimer = ncx.timer.after(12000, () => {
      if (!st.closed && !st.gotFrame && !view.rvClosed && view._rvToken === tok) fallback('first_frame_timeout');
    });
    st.hbTimer = ncx.timer.every(1000, () => {
      if (st.closed || view.rvClosed || view._rvToken !== tok) return;
      const active = typeof isWindowActive === 'function' ? Boolean(isWindowActive()) : true;
      if (!active && view.rvKeyLock && typeof view._rvSetKeyLock === 'function') view._rvSetKeyLock(false, ncx);
      sendMainStreamMsg(view, { t: 'local', local: (view.rvControlOn && active) ? 'heartbeat' : 'blur' });
    });

    try {
      while (!st.closed && !view.rvClosed && view._rvToken === tok) {
        const raw = await ws.read();
        if (raw == null) break;
        let msg; try { msg = JSON.parse(decodeText(raw)); } catch { continue; }
        if (!msg || typeof msg !== 'object') continue;
        if (msg.t === 'frame') {
          st.gotFrame = true;
          pushRemoteFrameState(view, msg.rel);
          if (msg.width) view.rvImgW = msg.width;
          if (msg.height) view.rvImgH = msg.height;
          if (msg.fps) view.rvFps = msg.fps;
          if (msg.rttMs) view.rvLatencyMs = msg.rttMs;
          if (msg.encoder) view.rvCapBackend = msg.encoder;
          view.rvError = '';
          view.rvCode = 'ready';
          view.rvLastAt = Date.now();
          ncx.notify();
        } else if (msg.t === 'hello') {
          if (msg.platform) { view.rvPlatform = msg.platform; if (view._rvSwapUserSet !== true && typeof view._rvDefaultSwap === 'function') view.rvSwapCmdCtrl = view._rvDefaultSwap(msg.platform); }
          if (msg.encoder) view.rvCapBackend = msg.encoder;
          if (Array.isArray(msg.displays) && msg.displays.length) view.rvDisplays = msg.displays;
          if (msg.displayId) view.rvDisplayId = String(msg.displayId);
          if (typeof msg.hasAudio === 'boolean') view.rvHasAudio = msg.hasAudio;
          if (typeof msg.canFitViewport === 'boolean') view.rvCanFitViewport = msg.canFitViewport;
          if (view.rvCanFitViewport && view.rvFitViewport && !st.fitSent && typeof view._rvSendFit === 'function') {
            st.fitSent = true;
            view._rvSendFit(true);
          } else if (st.fitSent && typeof msg.fitViewport === 'boolean') {
            view.rvFitViewport = msg.fitViewport;
          }
          view.rvInpBackend = msg.hasInput ? 'direct-rv' : 'none';
          view.rvConsent = { ...(view.rvConsent || {}), screenShareEnabled: true, remoteControlEnabled: Boolean(msg.remoteControlEnabled) };
          if (msg.remoteControlEnabled && !view._rvManualCtrlOff) { view.rvControlOn = true; view.rvFocus?.focus?.(); }
          ncx.notify();
        } else if (msg.t === 'ime') {
          view.rvIme = msg;
          ncx.notify();
        } else if (msg.t === 'keylock' && typeof msg.locked === 'boolean') {
          if (!msg.locked && view.rvKeyLock && typeof view._rvSetKeyLock === 'function') view._rvSetKeyLock(false, ncx);
        } else if (msg.t === 'status') {
          const c = String(msg.code || msg.state || '');
          if (c === 'no_local_decoder' || (c === 'error' && !st.gotFrame)) return fallback(msg.message || c);
          if (c === 'consent_required' || msg.consentRequired) { view.rvCode = 'consent_required'; view.rvError = msg.message || '화면 공유 허락이 필요합니다.'; clearRemoteFrameState(view); return fallback('consent_required'); }
          if (c === 'input_error') {
            const m = String(msg.message || '입력 전달 실패');
            view.rvInputStatus = m;
            if (/accessib|손쉬운|권한|permission|screen\s*record|화면\s*기록/i.test(m)) view.rvPermMissing = true;
          } else if (c === 'capture_error') {
            const m = String(msg.message || '화면 캡처 오류');
            view.rvError = m;
            if (/screen\s*record|화면\s*기록|permission|권한/i.test(m)) view.rvPermMissing = true;
          } else if (c === 'control_disabled') {
            view.rvControlOn = false;
            view.rvInputStatus = '대상 머신에서 원격 제어가 꺼져 있습니다.';
          } else if (c === 'info' && msg.message) {
            view.rvInputStatus = String(msg.message);
          }
          ncx.notify();
        }
      }
    } catch {
      if (!st.gotFrame) return fallback('ws_read_error');
    } finally {
      if (view._rvStream === st) stopMainStreamSession(view);
      ncx.notify();
    }
  });
};
