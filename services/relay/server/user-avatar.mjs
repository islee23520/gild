import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MIN_BYTES = 12;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_BASE64_LEN = 2_900_000;
const ALLOWED_EXTS = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp'],
]);

const sanitizeUserKey = (raw) => {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 64);
  if (!cleaned || cleaned === '.' || cleaned === '..') return '__local__';
  return cleaned;
};

const detectImageFormat = (buf) => {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { ext: '.png', mime: 'image/png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }
  return null;
};

export const createUserAvatarStore = (dataDir) => {
  const rootDir = path.resolve(dataDir, 'user-avatars');

  const resolveUserDir = (userKey) => {
    const safeKey = sanitizeUserKey(userKey);
    const userDir = path.resolve(rootDir, safeKey);
    if (!userDir.startsWith(`${rootDir}${path.sep}`)) {
      return path.join(rootDir, '__local__');
    }
    return userDir;
  };

  const readMeta = async (userDir) => {
    try {
      const raw = await fs.readFile(path.join(userDir, 'custom-avatar.json'), 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      const ext = String(parsed.ext || '');
      if (!ALLOWED_EXTS.has(ext)) return null;
      return {
        version: Number(parsed.version || 0),
        sha256: String(parsed.sha256 || ''),
        ext,
        mime: String(parsed.mime || ALLOWED_EXTS.get(ext) || 'image/png'),
      };
    } catch {
      return null;
    }
  };

  const cleanupOldFiles = async (userDir) => {
    try {
      const entries = await fs.readdir(userDir);
      await Promise.all(
        entries
          .filter((name) => name.startsWith('custom-avatar.'))
          .map((name) => fs.unlink(path.join(userDir, name)).catch(() => {})),
      );
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  };

  const fetchUserAvatar = async (userKey) => {
    const userDir = resolveUserDir(userKey);
    const meta = await readMeta(userDir);
    if (!meta) return { ok: false, error: 'user avatar not set' };
    try {
      const data = await fs.readFile(path.join(userDir, `custom-avatar${meta.ext}`));
      if (!data.length) return { ok: false, error: 'user avatar not set' };
      return { ok: true, version: meta.version, mime: meta.mime, data };
    } catch {
      return { ok: false, error: 'user avatar not set' };
    }
  };

  const fetchUserAvatarMeta = async (userKey) => {
    const userDir = resolveUserDir(userKey);
    const meta = await readMeta(userDir);
    if (!meta) return { ok: true, hasCustom: false, version: 0 };
    try {
      await fs.access(path.join(userDir, `custom-avatar${meta.ext}`));
      return { ok: true, hasCustom: true, version: meta.version };
    } catch {
      return { ok: true, hasCustom: false, version: 0 };
    }
  };

  const uploadUserAvatar = async (userKey, rawBase64) => {
    const stripped = String(rawBase64 || '')
      .replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
      .replace(/\s+/g, '');
    if (!stripped) return { ok: false, error: 'image data required' };
    if (stripped.length > MAX_BASE64_LEN) return { ok: false, error: 'image exceeds 2MB limit' };
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(stripped)) {
      return { ok: false, error: 'invalid base64 payload' };
    }
    const buf = Buffer.from(stripped, 'base64');
    if (buf.length < MIN_BYTES || buf.length > MAX_BYTES) {
      return { ok: false, error: 'invalid image size (must be 12B..2MB)' };
    }
    const fmt = detectImageFormat(buf);
    if (!fmt) return { ok: false, error: 'unsupported image format (PNG, JPEG, or WEBP required)' };

    const userDir = resolveUserDir(userKey);
    const prev = await readMeta(userDir);
    await fs.mkdir(userDir, { recursive: true });
    await cleanupOldFiles(userDir);

    const version = Math.max(Date.now(), Number(prev?.version || 0) + 1);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const meta = { version, sha256, ext: fmt.ext, mime: fmt.mime };
    await fs.writeFile(path.join(userDir, `custom-avatar${fmt.ext}`), buf);
    await fs.writeFile(path.join(userDir, 'custom-avatar.json'), JSON.stringify(meta), 'utf8');
    return { ok: true, version, mime: fmt.mime, sha256 };
  };

  const deleteUserAvatar = async (userKey) => {
    const userDir = resolveUserDir(userKey);
    await cleanupOldFiles(userDir);
    return { ok: true, version: 0 };
  };

  return { fetchUserAvatar, fetchUserAvatarMeta, uploadUserAvatar, deleteUserAvatar };
};
