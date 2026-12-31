import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_CLIP_BYTES = 131072;

function hasBin(bin, plat, env) {
  try { return spawnSync(plat === 'win32' ? 'where' : 'which', [bin], { stdio: 'ignore', timeout: 1500, env, windowsHide: true }).status === 0; }
  catch { return false; }
}

function linuxClipEnv(env) {
  const out = { ...env };
  const rt = out.XDG_RUNTIME_DIR || `/run/user/${typeof process.getuid === 'function' ? process.getuid() : 1000}`;
  if (fs.existsSync(rt)) {
    out.XDG_RUNTIME_DIR = rt;
    if (!out.WAYLAND_DISPLAY) {
      const s = fs.readdirSync(rt).filter((n) => n.startsWith('wayland-') && !n.endsWith('.lock')).sort();
      if (s.length) out.WAYLAND_DISPLAY = s[0];
    }
  }
  if (!out.DISPLAY && fs.existsSync('/tmp/.X11-unix')) {
    const xs = fs.readdirSync('/tmp/.X11-unix').filter((n) => n.startsWith('X')).sort();
    if (xs.length) out.DISPLAY = `:${xs[0].slice(1)}`;
  }
  return out;
}

export function readClipboard(env = process.env, plat = process.platform) {
  const e = plat === 'linux' ? linuxClipEnv(env) : env;
  try {
    let r;
    if (plat === 'darwin') r = spawnSync('pbpaste', [], { encoding: 'utf8', timeout: 1200, env: e, maxBuffer: MAX_CLIP_BYTES * 2 });
    else if (plat === 'win32') r = spawnSync('powershell', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw'], { encoding: 'utf8', timeout: 1800, env: e, windowsHide: true, maxBuffer: MAX_CLIP_BYTES * 2 });
    else if (e.WAYLAND_DISPLAY && hasBin('wl-paste', plat, e)) r = spawnSync('wl-paste', ['--no-newline'], { encoding: 'utf8', timeout: 1200, env: e, maxBuffer: MAX_CLIP_BYTES * 2 });
    else if (e.DISPLAY && hasBin('xclip', plat, e)) r = spawnSync('xclip', ['-o', '-selection', 'clipboard'], { encoding: 'utf8', timeout: 1200, env: e, maxBuffer: MAX_CLIP_BYTES * 2 });
    else return '';
    if (r?.status !== 0 || typeof r.stdout !== 'string') return '';
    return Buffer.byteLength(r.stdout, 'utf8') <= MAX_CLIP_BYTES ? r.stdout : r.stdout.slice(0, 65536);
  } catch { return ''; }
}

export function writeClipboard(text, env = process.env, plat = process.platform) {
  const str = String(text ?? '');
  if (!str || Buffer.byteLength(str, 'utf8') > MAX_CLIP_BYTES) return false;
  const e = plat === 'linux' ? linuxClipEnv(env) : env;
  try {
    let p;
    if (plat === 'darwin') p = spawn('pbcopy', [], { env: e, stdio: ['pipe', 'ignore', 'ignore'] });
    else if (plat === 'win32') p = spawn('powershell', ['-NoProfile', '-Command', '[Console]::InputEncoding=[Text.Encoding]::UTF8; $t=[Console]::In.ReadToEnd(); Set-Clipboard -Value $t'], { env: e, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    else if (e.WAYLAND_DISPLAY && hasBin('wl-copy', plat, e)) p = spawn('wl-copy', [], { env: e, stdio: ['pipe', 'ignore', 'ignore'] });
    else if (e.DISPLAY && hasBin('xclip', plat, e)) p = spawn('xclip', ['-selection', 'clipboard'], { env: e, stdio: ['pipe', 'ignore', 'ignore'] });
    else return false;
    p.on('error', () => {});
    p.stdin?.end(str, 'utf8');
    p.unref?.();
    return true;
  } catch { return false; }
}

const sha1 = (s) => crypto.createHash('sha1').update(String(s || ''), 'utf8').digest('hex');

export function createClipboardSync({ onLocalChange, env = process.env, pollMs = 900, plat = process.platform } = {}) {
  let stopped = false;
  let lastHash = sha1(readClipboard(env, plat));
  let lastRemoteHash = '';

  const timer = setInterval(() => {
    if (stopped) return;
    const cur = readClipboard(env, plat);
    if (!cur) return;
    const h = sha1(cur);
    if (h === lastHash || h === lastRemoteHash) return;
    lastHash = h;
    onLocalChange?.(cur);
  }, Math.max(400, pollMs));
  timer.unref?.();

  return {
    applyRemote(text) {
      const str = String(text ?? '');
      if (!str || stopped) return false;
      const h = sha1(str);
      if (h === lastHash) return true;
      lastHash = h;
      lastRemoteHash = h;
      return writeClipboard(str, env, plat);
    },
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
