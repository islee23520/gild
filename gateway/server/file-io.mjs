import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const IMG_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' };
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

export const normalizeArtifactPath = (raw) => {
  let s = String(raw || '').trim();
  if (/^file:\/\//i.test(s)) {
    s = s.slice(7);
    try { s = decodeURIComponent(s); } catch {}
  }
  if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
  return s;
};

export const createFileIoHelper = ({ execFn, runPy, splitAddress }) => {
  const putFile = async (address, name, dataBase64) => {
    const safeName = path.basename(String(name || 'upload.bin')).replace(/[^A-Za-z0-9._-]+/g, '_') || 'upload.bin';
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'herdr-mob-up-'));
    const localPath = path.join(tmpDir, safeName);
    await fs.writeFile(localPath, Buffer.from(dataBase64, 'base64'));
    const { machine } = splitAddress(address);
    if (!machine) return { ok: true, path: localPath };
    const res = await execFn('hc', ['put', '--json', address, localPath]);
    if (res.code !== 0) return { ok: false, error: (res.stderr || res.stdout || 'hc put failed').trim() };
    try {
      return { ok: true, path: JSON.parse(res.stdout).path || localPath };
    } catch {
      return { ok: true, path: res.stdout.trim() || localPath };
    }
  };

  const readArtifact = async (filePath, machine) => {
    const clean = normalizeArtifactPath(filePath);
    if (!clean) return { ok: false, error: 'Missing path' };
    if (!machine) {
      try {
        const stat = await fs.stat(clean);
        if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return { ok: false, error: 'File unavailable or too large' };
        return { ok: true, content: await fs.readFile(clean, 'utf8') };
      } catch {
        return { ok: false, error: 'File not found' };
      }
    }
    const res = await execFn('hc', ['file', 'read', '--on', machine, clean]);
    return res.code === 0 ? { ok: true, content: res.stdout } : { ok: false, error: (res.stderr || 'Read failed').trim() };
  };

  const readImage = async (filePath, machine) => {
    const clean = normalizeArtifactPath(filePath);
    const mime = IMG_MIME[path.posix.extname(clean.replace(/\\/g, '/')).toLowerCase()];
    if (!clean || !mime) return { ok: false, error: 'Unsupported image' };
    if (!machine) {
      try {
        const stat = await fs.stat(clean);
        if (!stat.isFile() || stat.size > MAX_MEDIA_BYTES) return { ok: false, error: 'Image unavailable or too large' };
        return { ok: true, mime, data: await fs.readFile(clean) };
      } catch {
        return { ok: false, error: 'Image not found' };
      }
    }
    const py = 'import base64,os,sys;p=os.path.expanduser(sys.argv[1]);b=open(p,"rb").read() if os.path.isfile(p) and os.path.getsize(p)<=10485760 else b"";print(base64.b64encode(b).decode())';
    const out = await runPy(machine, py, [clean], 25000);
    return out ? { ok: true, mime, data: Buffer.from(out, 'base64') } : { ok: false, error: 'Remote image read failed' };
  };

  return { putFile, readArtifact, readImage };
};
