import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const isFile = (p) => { try { return Boolean(p && fs.statSync(p).isFile()); } catch { return false; } };

function hasBin(bin, plat, env) {
  try { return spawnSync(plat === 'win32' ? 'where' : 'which', [bin], { stdio: 'ignore', timeout: 1500, env, windowsHide: true }).status === 0; }
  catch { return false; }
}

function withPath(env, plat) {
  if (plat === 'win32') return { ...env };
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  const cur = String(env.PATH || '').split(':').filter(Boolean);
  const out = { ...env, PATH: [...cur, ...extra.filter((d) => !cur.includes(d))].join(':') };
  if (plat === 'linux') {
    const rt = out.XDG_RUNTIME_DIR || `/run/user/${typeof process.getuid === 'function' ? process.getuid() : 1000}`;
    if (fs.existsSync(rt)) out.XDG_RUNTIME_DIR = rt;
  }
  return out;
}

function defaultLinuxMonitor(env) {
  try {
    const r = spawnSync('pactl', ['get-default-sink'], { encoding: 'utf8', timeout: 1500, env });
    const sink = String(r.stdout || '').trim();
    return sink ? `${sink}.monitor` : '';
  } catch { return ''; }
}

function findWinAudioScript(providersDir) {
  return [
    providersDir ? path.join(providersDir, 'rv_win_audio.py') : '',
    path.join(os.homedir(), '.local', 'share', 'gild-remote', 'rv_win_audio.py'),
    path.resolve(SCRIPT_DIR, '..', 'providers', 'rv_win_audio.py'),
  ].find(isFile) || '';
}

function findMacHostSock(env) {
  const sp = String(env.GILD_REMOTE_HOST_SOCK || '').trim() || path.join(os.homedir(), '.config', 'gild-remote', 'host.sock');
  return fs.existsSync(sp) ? sp : '';
}

export function startAudioCapture({ platform = process.platform, env = process.env, providersDir = '', onChunk } = {}) {
  const e = withPath(env, platform);
  const CHUNK = 3840;
  let stopped = false, carry = Buffer.alloc(0);
  const pushPcm = (c) => {
    if (stopped || !c?.length) return;
    carry = carry.length ? Buffer.concat([carry, c]) : c;
    while (carry.length >= CHUNK) {
      const slice = Buffer.from(carry.subarray(0, CHUNK));
      carry = carry.subarray(CHUNK);
      onChunk?.(slice);
    }
  };
  if (platform === 'darwin') {
    const sp = findMacHostSock(e);
    if (!sp) return { active: false, stop() {}, reason: 'no_macos_host_sock' };
    let headerDone = false, hdrBuf = Buffer.alloc(0);
    const sock = net.createConnection(sp, () => { try { sock.write('{"cmd":"audio_stream"}\n'); } catch {} });
    sock.on('data', (c) => {
      if (stopped) return;
      if (headerDone) return pushPcm(c);
      hdrBuf = hdrBuf.length ? Buffer.concat([hdrBuf, c]) : c;
      const nl = hdrBuf.indexOf(0x0a);
      if (nl < 0) return;
      const line = hdrBuf.subarray(0, nl).toString('utf8').trim();
      const rest = hdrBuf.subarray(nl + 1);
      hdrBuf = Buffer.alloc(0);
      try { if (!JSON.parse(line)?.ok) { sock.destroy(); return; } } catch { sock.destroy(); return; }
      headerDone = true;
      if (rest.length) pushPcm(rest);
    });
    sock.on('error', () => {});
    return { active: true, stop() { stopped = true; try { sock.destroy(); } catch {} } };
  }
  let proc = null;
  if (platform === 'linux') {
    const mon = defaultLinuxMonitor(e);
    if (mon && hasBin('parecord', platform, e)) {
      proc = spawn('parecord', ['--raw', '--rate=48000', '--channels=2', '--format=s16le', '--latency-msec=40', '-d', mon], { env: e, stdio: ['ignore', 'pipe', 'ignore'] });
    } else if (mon && hasBin('pw-record', platform, e)) {
      proc = spawn('pw-record', ['--raw', '--rate', '48000', '--channels', '2', '--format', 's16', '--target', mon, '-'], { env: e, stdio: ['ignore', 'pipe', 'ignore'] });
    } else {
      return { active: false, stop() {}, reason: 'no_linux_audio_loopback' };
    }
  } else if (platform === 'win32') {
    const script = findWinAudioScript(providersDir);
    if (!script) return { active: false, stop() {}, reason: 'no_win_audio_script' };
    proc = spawn('python', ['-B', '-u', script], { env: { ...e, PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  } else {
    return { active: false, stop() {}, reason: 'unsupported_platform' };
  }
  proc.stdout.on('data', pushPcm);
  proc.on('error', () => {});
  return {
    active: true,
    stop() {
      stopped = true;
      if (proc && proc.exitCode === null && !proc.killed) { try { proc.kill('SIGTERM'); } catch {} }
      proc = null;
    },
  };
}

export function startAudioPlayer({ platform = process.platform, env = process.env } = {}) {
  const e = withPath(env, platform);
  let proc = null, muted = false, stopped = false, failed = false, legacyAc = false, startedAt = 0;

  const spawnFfplay = () => {
    const chArgs = legacyAc ? ['-ac', '2'] : ['-ch_layout', 'stereo'];
    startedAt = Date.now();
    const p = spawn('ffplay', ['-nodisp', '-autoexit', '-loglevel', 'quiet', '-fflags', 'nobuffer', '-flags', 'low_delay', '-f', 's16le', '-ar', '48000', ...chArgs, '-i', 'pipe:0'], { env: e, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    p.on('error', () => { if (proc === p) { proc = null; failed = true; } });
    p.on('exit', (code) => {
      if (proc !== p) return;
      proc = null;
      if (code && !stopped && !muted && !legacyAc && (Date.now() - startedAt) < 1200) {
        legacyAc = true;
      } else if (code && !stopped && !muted && (Date.now() - startedAt) < 1200) {
        failed = true;
      }
    });
    return p;
  };

  const ensure = () => {
    if (proc || stopped || failed) return Boolean(proc);
    if (platform === 'linux' && hasBin('pw-play', platform, e)) {
      proc = spawn('pw-play', ['--raw', '--rate', '48000', '--channels', '2', '--format', 's16', '--latency', '40ms', '-'], { env: e, stdio: ['pipe', 'ignore', 'ignore'] });
      proc.on('error', () => { proc = null; failed = true; });
      proc.on('exit', () => { proc = null; });
    } else if (platform === 'linux' && hasBin('paplay', platform, e)) {
      proc = spawn('paplay', ['--raw', '--rate=48000', '--channels=2', '--format=s16le', '--latency-msec=40'], { env: e, stdio: ['pipe', 'ignore', 'ignore'] });
      proc.on('error', () => { proc = null; failed = true; });
      proc.on('exit', () => { proc = null; });
    } else if (hasBin('ffplay', platform, e)) {
      proc = spawnFfplay();
    } else {
      failed = true; return false;
    }
    return true;
  };

  return {
    write(buf) {
      if (stopped || muted || !buf || !buf.length) return;
      if (!ensure() || !proc?.stdin?.writable) return;
      if (proc.stdin.writableLength > 65536) return;
      try { proc.stdin.write(buf); } catch {}
    },
    setMuted(m) {
      muted = Boolean(m);
      if (muted && proc) { try { proc.stdin?.end(); proc.kill('SIGTERM'); } catch {} proc = null; }
    },
    stop() {
      stopped = true;
      if (proc && proc.exitCode === null && !proc.killed) { try { proc.stdin?.end(); proc.kill('SIGTERM'); } catch {} }
      proc = null;
    },
  };
}
