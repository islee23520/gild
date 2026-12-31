import { spawn, spawnSync } from 'node:child_process';

let cachedProbe = null;

export function probeWinCapture(env = process.env) {
  if (cachedProbe) return cachedProbe;
  let encoder = 'libx264';
  let hasDdagrab = false;
  try {
    const encRes = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 4000, env, windowsHide: true });
    const encOut = `${encRes.stdout || ''}\n${encRes.stderr || ''}`;
    for (const cand of ['h264_nvenc', 'h264_amf', 'h264_qsv', 'libx264']) {
      if (new RegExp(`\\b${cand}\\b`).test(encOut)) { encoder = cand; break; }
    }
  } catch {}
  try {
    const fltRes = spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8', timeout: 4000, env, windowsHide: true });
    const fltOut = `${fltRes.stdout || ''}\n${fltRes.stderr || ''}`;
    hasDdagrab = /\bddagrab\b/.test(fltOut);
  } catch {}
  cachedProbe = { encoder, hasDdagrab };
  return cachedProbe;
}

export function buildWinDdagrabArgs({ display = {}, width = 1920, fps = 60, kbps = 14000, encoder = 'libx264', encArgs }) {
  const outIdx = Math.max(0, Number.isInteger(display?.index) ? display.index : (Number(display?.id) || 0));
  const ddaSrc = `ddagrab=output_idx=${outIdx}:framerate=${fps}:draw_mouse=1:output_fmt=bgra:allow_fallback=1`;
  const vf = `hwdownload,format=bgra,scale=min(${width}\\,iw):-2:flags=lanczos,format=yuv420p`;
  const gop = String(Math.max(15, Math.round(fps / 2)));
  return [
    '-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay',
    '-f', 'lavfi', '-i', ddaSrc,
    '-vf', vf,
    ...encArgs(encoder, kbps), '-bf', '0', '-g', gop, '-f', 'h264', 'pipe:1',
  ];
}

export function buildWinGdigrabArgs({ display = {}, width = 1920, fps = 60, kbps = 14000, encoder = 'libx264', encArgs }) {
  const ox = Math.round(Number(display?.x) || 0);
  const oy = Math.round(Number(display?.y) || 0);
  const sw = Math.round(Number(display?.width) || 0);
  const sh = Math.round(Number(display?.height) || 0);
  return [
    '-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay',
    '-f', 'gdigrab', '-framerate', String(fps), '-draw_mouse', '1',
    '-offset_x', String(ox), '-offset_y', String(oy),
    ...(sw > 0 && sh > 0 ? ['-video_size', `${sw}x${sh}`] : []),
    '-i', 'desktop',
    '-vf', `scale=min(${width}\\,iw):-2:flags=lanczos`, '-pix_fmt', 'yuv420p',
    ...encArgs(encoder, kbps), '-bf', '0', '-g', String(Math.max(15, Math.round(fps / 2))), '-f', 'h264', 'pipe:1',
  ];
}

export function wakeHostDisplay({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'darwin') {
    try { spawnSync('/usr/bin/caffeinate', ['-u', '-t', '2'], { stdio: 'ignore', timeout: 1500, env }); } catch {}
    let proc = null;
    try {
      proc = spawn('/usr/bin/caffeinate', ['-d', '-i', '-u', '-w', String(process.pid)], { stdio: 'ignore', env });
      proc.on('error', () => {});
      proc.unref?.();
    } catch {}
    return {
      stop() {
        try { if (proc && proc.exitCode === null && !proc.killed) proc.kill('SIGTERM'); } catch {}
        proc = null;
      },
    };
  }
  if (platform === 'win32') {
    try {
      const p = spawn('python', ['-B', '-c', 'import ctypes; ctypes.windll.kernel32.SetThreadExecutionState(0x00000003)'], { stdio: 'ignore', env: { ...env, PYTHONDONTWRITEBYTECODE: '1' }, windowsHide: true });
      p.on('error', () => {}); p.unref?.();
    } catch {}
    return { stop() {} };
  }
  if (platform === 'linux' && env.HYPRLAND_INSTANCE_SIGNATURE) {
    try { spawnSync('hyprctl', ['dispatch', 'dpms', 'on'], { stdio: 'ignore', timeout: 1000, env }); } catch {}
  }
  return { stop() {} };
}

export function createWinDisplayManager({ findProvider, pyBin = 'python', providersDir = '' } = {}) {
  let active = false, original = null, applied = null, awake = null;

  const runHelper = (args) => {
    if (!['win32', 'darwin', 'linux'].includes(process.platform)) return { ok: false, error: 'unsupported platform' };
    const script = typeof findProvider === 'function' ? (findProvider('rv_display_fit.py', providersDir) || findProvider('rv_win_display.py', providersDir)) : '';
    if (!script) return { ok: false, error: 'rv_display_fit.py missing' };
    try {
      const r = spawnSync(pyBin, ['-B', '-X', 'utf8', script, ...args], {
        encoding: 'utf8', timeout: 5000, windowsHide: true,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      });
      return JSON.parse(String(r.stdout || '').trim() || '{}');
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  };

  return {
    wake() {
      if (!awake) awake = wakeHostDisplay();
      return awake;
    },
    fit({ displayIdx = 0, viewportW = 1920, viewportH = 1080, maxWidth = 2560 } = {}) {
      const res = runHelper(['fit', String(displayIdx || 0), String(Math.round(viewportW)), String(Math.round(viewportH)), String(Math.round(maxWidth))]);
      if (res?.ok && res.changed) {
        active = true;
        if (res.original) original = res.original;
        if (res.applied) applied = res.applied;
      }
      return res;
    },
    restore(displayIdx = 0) {
      if (!active) return { ok: true, changed: false };
      const res = runHelper(['restore', String(displayIdx || 0)]);
      active = false;
      applied = null;
      return res;
    },
    cleanup(displayIdx = 0) {
      try { awake?.stop?.(); } catch {}
      awake = null;
      return this.restore(displayIdx);
    },
    applyCtrl(ctrl, { displayIdx = 0, maxWidth = 2560, stopCapture, refreshDisplays, sendInfo } = {}) {
      if (typeof ctrl?.fitViewport !== 'boolean') return false;
      if (ctrl.fitViewport && Number(ctrl.viewportW) >= 320 && Number(ctrl.viewportH) >= 200) {
        stopCapture?.();
        const res = this.fit({ displayIdx, viewportW: Number(ctrl.viewportW), viewportH: Number(ctrl.viewportH), maxWidth });
        refreshDisplays?.();
        if (res?.ok && res.changed && res.applied) sendInfo?.(`화면 맞춤: ${res.applied.width}×${res.applied.height}${res.original ? ` (종료 시 ${res.original.width}×${res.original.height} 자동 복원)` : ''}`);
        return Boolean(res?.ok && res.changed);
      }
      if (!ctrl.fitViewport && active) {
        stopCapture?.();
        const res = this.restore(displayIdx);
        refreshDisplays?.();
        if (res?.ok && res.changed && res.restored) sendInfo?.(`원래 해상도로 복원: ${res.restored.width}×${res.restored.height}`);
        return true;
      }
      return false;
    },
    getState() {
      return { active, original, applied };
    },
  };
}
