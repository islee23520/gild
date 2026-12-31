import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildWinDdagrabArgs, buildWinGdigrabArgs, probeWinCapture } from './rv-win-display.mjs';

function findStartCode(buf, from) {
  for (let i = from; i <= buf.length - 3; i++) {
    if (buf[i] !== 0 || buf[i + 1] !== 0) continue;
    if (buf[i + 2] === 1) return { pos: i, len: 3 };
    if (buf[i + 2] === 0 && i + 3 < buf.length && buf[i + 3] === 1) return { pos: i, len: 4 };
  }
  return null;
}

export function createAnnexBSplitter(onUnit) {
  let pending = Buffer.alloc(0), sps = null, pps = null, auParts = [], auIsKey = false, auType = 0;

  function emitAu() {
    if (auParts.length === 0) return;
    const data = Buffer.concat([...(auIsKey ? [sps, pps].filter(Boolean) : []), ...auParts]);
    const isKey = auIsKey;
    auParts = []; auIsKey = false; auType = 0;
    onUnit({ isKey, data });
  }

  function handleNal(nal, scLen) {
    if (nal.length <= scLen) return;
    const body = nal.subarray(scLen);
    const t = body[0] & 0x1f;
    if (t === 7 || t === 8) {
      emitAu();
      if (t === 7) sps = Buffer.from(nal); else pps = Buffer.from(nal);
    } else if (t === 6 || t === 9) {
      emitAu();
    } else if (t === 5 || t === 1) {
      if (auParts.length > 0 && ((body.length > 1 && (body[1] & 0x80) !== 0) || auType !== t)) emitAu();
      auParts.push(Buffer.from(nal));
      auType = t;
      if (t === 5) auIsKey = true;
    }
  }

  return {
    push(chunk) {
      if (!chunk || chunk.length === 0) return;
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      pending = pending.length === 0 ? part : Buffer.concat([pending, part]);
      if (pending.length > 16 * 1024 * 1024) { pending = Buffer.alloc(0); auParts = []; auIsKey = false; return; }
      let cur = findStartCode(pending, 0);
      if (!cur) return;
      if (cur.pos > 0) pending = pending.subarray(cur.pos);
      cur = { pos: 0, len: cur.len };
      let next;
      while ((next = findStartCode(pending, cur.len)) !== null) {
        handleNal(pending.subarray(0, next.pos), cur.len);
        pending = pending.subarray(next.pos);
        cur = { pos: 0, len: next.len };
      }
    },
    flush() {
      const cur = findStartCode(pending, 0);
      if (cur) handleNal(pending.subarray(cur.pos), cur.len);
      pending = Buffer.alloc(0);
      emitAu();
    },
    reset() { pending = Buffer.alloc(0); auParts = []; auIsKey = false; auType = 0; },
    getSpsPps() { return { sps, pps }; },
  };
}

function hasBin(bin, plat, env) {
  try { return spawnSync(plat === 'win32' ? 'where' : 'which', [bin], { stdio: 'ignore', timeout: 2000, env, windowsHide: true }).status === 0; }
  catch { return false; }
}

function discoverLinuxEnv() {
  const env = { ...process.env };
  const rt = env.XDG_RUNTIME_DIR || `/run/user/${typeof process.getuid === 'function' ? process.getuid() : 1000}`;
  if (fs.existsSync(rt)) {
    env.XDG_RUNTIME_DIR = rt;
    if (!env.WAYLAND_DISPLAY) {
      const s = fs.readdirSync(rt).filter((n) => n.startsWith('wayland-') && !n.endsWith('.lock')).sort();
      if (s.length) env.WAYLAND_DISPLAY = s[0];
    }
    if (!env.HYPRLAND_INSTANCE_SIGNATURE && fs.existsSync(path.join(rt, 'hypr'))) {
      const h = fs.readdirSync(path.join(rt, 'hypr'))
        .map((n) => ({ n, p: path.join(rt, 'hypr', n) }))
        .filter((it) => fs.existsSync(path.join(it.p, '.socket.sock')))
        .sort((a, b) => fs.statSync(b.p).mtimeMs - fs.statSync(a.p).mtimeMs);
      if (h.length) env.HYPRLAND_INSTANCE_SIGNATURE = h[0].n;
    }
  }
  if (!env.DISPLAY && fs.existsSync('/tmp/.X11-unix')) {
    const xs = fs.readdirSync('/tmp/.X11-unix').filter((n) => n.startsWith('X')).sort();
    if (xs.length) env.DISPLAY = `:${xs[0].slice(1)}`;
  }
  return env;
}

function withExtraPath(env, plat) {
  if (plat === 'win32') return env;
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  const cur = String(env.PATH || '').split(':').filter(Boolean);
  const merged = [...cur, ...extra.filter((d) => !cur.includes(d))].join(':');
  return { ...env, PATH: merged };
}

function detectMacAvIndex(display, env) {
  try {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''], { encoding: 'utf8', timeout: 4000, env });
    const screens = [...`${r.stderr || ''}\n${r.stdout || ''}`.matchAll(/\[(\d+)\]\s+Capture screen/gi)].map((m) => m[1]);
    if (!screens.length) return '';
    if (Number.isInteger(display?.index) && display.index >= 0 && display.index < screens.length) return screens[display.index];
    const want = Number(display?.id) - 1;
    return Number.isInteger(want) && want >= 0 && want < screens.length ? screens[want] : screens[0];
  } catch { return ''; }
}

function encArgs(enc, kbps) {
  const b = `${kbps}k`;
  if (enc === 'h264_nvenc') return ['-c:v', enc, '-preset', 'p1', '-tune', 'ull', '-zerolatency', '1', '-forced-idr', '1', '-no-scenecut', '1', '-b:v', b, '-maxrate', b, '-bufsize', b];
  if (enc === 'h264_amf') return ['-c:v', enc, '-usage', 'ultralowlatency', '-b:v', b];
  if (enc === 'h264_qsv') return ['-c:v', enc, '-preset', 'veryfast', '-b:v', b];
  return ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-b:v', b, '-maxrate', b, '-bufsize', b];
}

function targetSize(display, maxWidth) {
  const sw = Number(display?.width) || 0, sh = Number(display?.height) || 0;
  const cap = Math.max(320, Math.min(3840, Math.round(maxWidth || 1280))) & ~1;
  if (sw <= 0 || sh <= 0) return { width: cap, height: Math.max(180, Math.round((cap * 9) / 16)) & ~1 };
  const width = Math.min(cap, sw) & ~1; return { width, height: Math.max(2, Math.round((sh * width) / sw)) & ~1 };
}

function safeConnector(display) {
  const name = String(display?.name || '').trim();
  if (name && !/\s/.test(name) && name !== 'Primary') return name;
  const id = String(display?.id || '').trim();
  return id && !/^\d+$/.test(id) && !/\s/.test(id) ? id : '';
}

function killChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try { child.kill('SIGTERM'); } catch {}
  setTimeout(() => { try { if (child.exitCode === null) child.kill('SIGKILL'); } catch {} }, 1500).unref?.();
}

export function startCapturePipe({ platform = process.platform, display = {}, maxWidth = 1920, fps = 60, bitrateKbps = 14000, onFrame, onError } = {}) {
  const targetFps = Math.max(1, Math.min(120, Math.round(fps || 60)));
  const kbps = Math.max(500, Math.min(50000, Math.round(bitrateKbps || 14000)));
  const { width, height } = targetSize(display, maxWidth);
  const env = withExtraPath(platform === 'linux' ? discoverLinuxEnv() : { ...process.env }, platform);
  const emitErr = (err) => { if (onError) onError(err); };
  let stopped = false, child = null, timer = null, encoder = 'none', lastKey = null, gotFrame = false, deltasSinceKey = 0;

  const emitH264 = (unit) => {
    gotFrame = true;
    if (unit.isKey) { lastKey = unit.data; deltasSinceKey = 0; }
    else deltasSinceKey += 1;
    if (onFrame) onFrame({ kind: unit.isKey ? 'h264-key' : 'h264-delta', data: unit.data, width, height, encoder });
  };

  function spawnH264(bin, args, encName, onEarlyExit) {
    encoder = encName; gotFrame = false;
    const splitter = createAnnexBSplitter(emitH264);
    const proc = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child = proc;
    let errBuf = '', fellBack = false;
    const fallbackOnce = (e) => { if (fellBack || stopped || !onEarlyExit) return; fellBack = true; killChild(proc); onEarlyExit(e); };
    const stall = onEarlyExit ? setTimeout(() => { if (!gotFrame && !stopped) fallbackOnce(new Error(`${bin} first-frame timeout`)); }, 3200) : null;
    stall?.unref?.();
    proc.stdout.on('data', (c) => { if (!stopped) { splitter.push(c); if (gotFrame && stall) clearTimeout(stall); } });
    proc.stderr.on('data', (c) => { if (errBuf.length < 4096) errBuf += c.toString('utf8'); });
    proc.on('error', (e) => { if (stall) clearTimeout(stall); if (!stopped) { if (onEarlyExit && !gotFrame) fallbackOnce(e); else emitErr(e); } });
    proc.on('exit', (code) => {
      if (stall) clearTimeout(stall);
      if (stopped || fellBack) return;
      const err = new Error(`${bin} exited ${code}: ${errBuf.trim()}`);
      if (onEarlyExit && !gotFrame) fallbackOnce(err);
      else if (code !== 0) emitErr(err);
    });
  }

  function startGrimLoop() {
    encoder = 'grim-jpeg';
    const out = safeConnector(display);
    const interval = Math.max(80, Math.round(1000 / Math.min(targetFps, 15)));
    const tick = () => {
      if (stopped) return;
      const t0 = Date.now();
      const proc = spawn('grim', ['-t', 'jpeg', '-q', '62', ...(out ? ['-o', out] : []), '-'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      child = proc;
      const chunks = [];
      proc.stdout.on('data', (c) => chunks.push(c));
      proc.on('error', (e) => { if (!stopped) emitErr(e); });
      proc.on('exit', (code) => {
        if (stopped) return;
        const data = Buffer.concat(chunks);
        if (code === 0 && data.length > 2 && data[0] === 0xff && data[1] === 0xd8) {
          gotFrame = true;
          if (onFrame) onFrame({ kind: 'jpeg', data, width, height, encoder });
        }
        timer = setTimeout(tick, Math.max(30, interval - (Date.now() - t0)));
      });
    };
    tick();
  }

  function startLinuxFallback() {
    const ox = Math.round(Number(display?.x) || 0), oy = Math.round(Number(display?.y) || 0);
    if (env.DISPLAY && !env.WAYLAND_DISPLAY && hasBin('ffmpeg', platform, env)) {
      const sw = Math.round(Number(display?.width) || width), sh = Math.round(Number(display?.height) || height);
      spawnH264('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay', '-f', 'x11grab', '-framerate', String(targetFps), '-draw_mouse', '1', '-video_size', `${sw}x${sh}`, '-i', `${env.DISPLAY}+${ox},${oy}`, '-vf', `scale=min(${width}\\,iw):-2`, ...encArgs('libx264', kbps), '-bf', '0', '-g', String(Math.max(15, Math.round(targetFps / 2))), '-f', 'h264', 'pipe:1'], 'libx264-x11grab');
    } else if (hasBin('grim', platform, env)) startGrimLoop();
    else emitErr(new Error('no supported linux capture backend found'));
  }

  function startMacFallbackLoop(reason) {
    encoder = 'mac-screencapture';
    const interval = Math.max(90, Math.round(1000 / Math.min(targetFps, 12)));
    const tmp = path.join(os.tmpdir(), `gild-rv-mac-${process.pid}.jpg`);
    let fails = 0;
    const tick = () => {
      if (stopped) return;
      const t0 = Date.now();
      const proc = spawn('screencapture', ['-x', '-C', '-t', 'jpg', tmp], { env, stdio: ['ignore', 'ignore', 'pipe'] });
      child = proc;
      proc.on('error', (e) => { if (!stopped) emitErr(e); });
      proc.on('exit', (code) => {
        if (stopped) return;
        let data = null; try { if (code === 0) data = fs.readFileSync(tmp); } catch {}
        if (data && data.length > 2 && data[0] === 0xff && data[1] === 0xd8) {
          fails = 0; gotFrame = true;
          if (onFrame) onFrame({ kind: 'jpeg', data, width, height, encoder });
          timer = setTimeout(tick, Math.max(30, interval - (Date.now() - t0)));
        } else if (++fails >= 3) emitErr(new Error(reason || 'macOS 화면 기록(Screen Recording) 권한이 필요합니다.'));
        else timer = setTimeout(tick, 250);
      });
    };
    tick();
  }

  if (platform === 'linux') {
    if (env.WAYLAND_DISPLAY && hasBin('gpu-screen-recorder', platform, env)) {
      const sizeArgs = Number(maxWidth) >= 2560 ? [] : ['-s', `${width}x${height}`];
      spawnH264('gpu-screen-recorder', ['-w', safeConnector(display) || 'screen', ...sizeArgs, '-f', String(targetFps), '-k', 'h264', '-c', 'h264', '-keyint', '1', '-bm', 'cbr', '-q', String(kbps), '-cr', 'full', '-cursor', 'yes', '-o', 'pipe:1'], 'gpu-screen-recorder', startLinuxFallback);
    } else startLinuxFallback();
  } else if (platform === 'darwin') {
    const avIdx = detectMacAvIndex(display, env);
    if (!avIdx) startMacFallbackLoop('macOS 화면 기록(Screen Recording) 권한이 필요합니다.');
    else spawnH264('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay', '-f', 'avfoundation', '-pixel_format', 'uyvy422', '-capture_cursor', '1', '-framerate', String(targetFps), '-i', `${avIdx}:none`, '-fps_mode', 'passthrough', '-vf', `setpts=PTS-STARTPTS,scale=min(${width}\\,iw):-2:flags=lanczos`, '-pix_fmt', 'yuv420p', '-c:v', 'h264_videotoolbox', '-profile:v', 'high', '-realtime', '1', '-allow_sw', '1', '-bf', '0', '-g', String(Math.max(15, Math.round(targetFps / 2))), '-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.4)}k`, '-bufsize', `${kbps}k`, '-f', 'h264', 'pipe:1'], 'h264_videotoolbox', () => startMacFallbackLoop('macOS avfoundation 캡처 실패'));
  } else if (platform === 'win32') {
    const { encoder: enc, hasDdagrab } = probeWinCapture(env);
    const startWinGdigrab = () => spawnH264('ffmpeg', buildWinGdigrabArgs({ display, width, fps: targetFps, kbps, encoder: enc, encArgs }), `${enc}-gdigrab`);
    if (hasDdagrab) spawnH264('ffmpeg', buildWinDdagrabArgs({ display, width, fps: targetFps, kbps, encoder: enc, encArgs }), `${enc}-ddagrab`, startWinGdigrab);
    else startWinGdigrab();
  } else emitErr(new Error(`unsupported platform: ${platform}`));

  return {
    stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; killChild(child); child = null; },
    forceKeyframe() { if (lastKey && deltasSinceKey === 0 && onFrame && !stopped) onFrame({ kind: 'h264-key', data: lastKey, width, height, encoder }); },
    get encoder() { return encoder; }, get width() { return width; }, get height() { return height; },
  };
}
