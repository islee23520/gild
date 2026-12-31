import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const isFile = (p) => { try { return Boolean(p && fs.statSync(p).isFile()); } catch { return false; } };

export const findFfmpeg = () => {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const fromPath = String(process.env.PATH || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe));
  const extras = [
    '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe') : '',
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'scoop', 'shims', 'ffmpeg.exe') : '',
    'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
  ];
  return [...fromPath, ...extras].find(isFile) || null;
};

export function createFrameDecoder({ appHome, sid, outFps = 16, qv = 6, onFrame, onNoDecoder }) {
  let ffProc = null, fSeq = 0, lastHash = '', lastEmitAt = 0, fpsCnt = 0, fpsWinAt = Date.now(), liveFps = 0;
  let curOutFps = outFps, curQv = qv, stopped = false;
  const recentFiles = [];

  const emitJpeg = (jpgBuf, meta) => {
    if (stopped || !jpgBuf || jpgBuf.length < 32) return;
    const now = Date.now();
    const minMs = Math.max(16, Math.round(1000 / Math.max(1, curOutFps)));
    if (fSeq > 0 && (now - lastEmitAt) < minMs) return;
    const h = crypto.createHash('sha1').update(jpgBuf).digest('base64');
    if (h === lastHash && fSeq > 0) return;
    lastHash = h;
    lastEmitAt = now;
    fpsCnt += 1;
    if (now - fpsWinAt >= 1000) { liveFps = Math.round((fpsCnt * 1000) / Math.max(1, now - fpsWinAt)); fpsCnt = 0; fpsWinAt = now; }
    const seq = ++fSeq;
    const rel = `data/chat-layout/remote-view/ms_${sid}_${seq}.jpg`;
    const abs = path.join(appHome, rel);
    const tmp = `${abs}.tmp`;
    try {
      fs.writeFileSync(tmp, jpgBuf);
      fs.renameSync(tmp, abs);
      recentFiles.push({ abs, at: now });
      while ((recentFiles.length > 16 && (now - recentFiles[0].at) > 1500) || recentFiles.length > 90) {
        const old = recentFiles.shift();
        if (old?.abs) fs.unlink(old.abs, () => {});
      }
      onFrame?.({ seq, rel, fps: liveFps || curOutFps, ...meta });
    } catch {}
  };

  const stopFfmpeg = () => {
    if (!ffProc) return;
    const p = ffProc; ffProc = null;
    try { p.stdin?.end(); } catch {}
    try { p.kill('SIGTERM'); } catch {}
  };

  const ensureFfmpeg = (getMeta) => {
    if (ffProc || stopped) return Boolean(ffProc);
    const ff = findFfmpeg();
    if (!ff) { onNoDecoder?.(); return false; }
    const proc = spawn(ff, [
      '-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay',
      '-probesize', '32768', '-analyzeduration', '0',
      '-threads', '1', '-f', 'h264', '-i', 'pipe:0', '-fps_mode', 'passthrough', '-f', 'image2pipe',
      '-vcodec', 'mjpeg', '-q:v', String(curQv), '-flush_packets', '1', 'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    ffProc = proc;
    let carry = Buffer.alloc(0);
    const SOI = Buffer.from([0xff, 0xd8]), EOI = Buffer.from([0xff, 0xd9]);
    proc.stdout.on('data', (chunk) => {
      carry = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      for (;;) {
        const soi = carry.indexOf(SOI);
        if (soi < 0) { carry = Buffer.alloc(0); break; }
        if (soi > 0) carry = carry.subarray(soi);
        const eoi = carry.indexOf(EOI, 2);
        if (eoi < 0) break;
        const frame = Buffer.from(carry.subarray(0, eoi + 2));
        carry = carry.subarray(eoi + 2);
        emitJpeg(frame, getMeta());
      }
      if (carry.length > 8 * 1024 * 1024) carry = Buffer.alloc(0);
    });
    proc.on('exit', () => { if (ffProc === proc) ffProc = null; });
    proc.on('error', () => { if (ffProc === proc) ffProc = null; });
    return true;
  };

  return {
    pushH264(buf, isDelta, getMeta) {
      if (!ensureFfmpeg(getMeta) || !ffProc?.stdin?.writable) return;
      if (ffProc.stdin.writableLength > 2 * 1024 * 1024 && isDelta) return;
      try { ffProc.stdin.write(buf); } catch {}
    },
    pushJpeg(buf, meta) { emitJpeg(buf, meta); },
    reconfigure({ outFps: nf, qv: nq } = {}) {
      if (nf) curOutFps = Math.max(5, Math.min(60, Number(nf) || curOutFps));
      if (nq) curQv = Math.max(2, Math.min(12, Number(nq) || curQv));
      stopFfmpeg();
    },
    stop() {
      stopped = true;
      stopFfmpeg();
      for (const f of recentFiles) { try { if (f?.abs) fs.unlinkSync(f.abs); } catch {} }
      recentFiles.length = 0;
    },
  };
}
