import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GATEWAY_ROOT = path.resolve(__dirname, '..');
const resolveSiteDir = () => {
  const candidates = [
    process.env.HERDR_SITE_DIR ? path.resolve(process.env.HERDR_SITE_DIR) : '',
    path.resolve(GATEWAY_ROOT, '..', '..', 'apps', 'web'),
    path.join(GATEWAY_ROOT, 'site'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  return path.join(GATEWAY_ROOT, 'site');
};
const SITE_DIR = resolveSiteDir();
const INSTALLERS_DIR = path.join(GATEWAY_ROOT, 'installers');

const readAppVersion = () => {
  const candidates = [
    path.resolve(GATEWAY_ROOT, '..', '..', 'VERSION'),
    path.resolve(GATEWAY_ROOT, '..', 'VERSION'),
    path.join(GATEWAY_ROOT, 'VERSION'),
  ];
  for (const file of candidates) {
    try {
      const raw = readFileSync(file, 'utf8').trim();
      if (raw) return raw.replace(/^v/i, '');
    } catch {}
  }
  try {
    const pkg = JSON.parse(readFileSync(path.join(GATEWAY_ROOT, 'package.json'), 'utf8'));
    if (pkg?.version) return String(pkg.version).trim().replace(/^v/i, '');
  } catch {}
  return '0.0.0';
};

export const APP_VERSION = readAppVersion();

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const HOST_BUNDLE_FILES = [
  'package.json',
  'host/gild-host.mjs',
  'server/e2ee.mjs',
  'server/hc-bridge.mjs',
  'server/hc-bridge-helpers.mjs',
  'server/hc-client.mjs',
  'server/probe-cache.mjs',
  'server/routes.mjs',
  'server/file-io.mjs',
  'server/dori-client.mjs',
  'server/desktop-sync.mjs',
  'server/terminal-rules.mjs',
  'server/session-close.mjs',
  'server/session-history.mjs',
  'server/session-titles.mjs',
  'server/artifact-tui.mjs',
  'server/artifact-review.mjs',
  'server/auth-routes.mjs',
  'server/security-tickets.mjs',
  'server/tenant-proxy.mjs',
  'server/pty-bridge.mjs',
  'server/pty-host.py',
  'server/device-control.mjs',
  'server/probes',
];

let cachedHostBundle = null;
const assetHashCache = new Map();

async function getAssetHash(relFile) {
  const fullPath = path.resolve(SITE_DIR, relFile);
  if (!fullPath.startsWith(SITE_DIR + path.sep)) return '0';
  try {
    const st = await fs.stat(fullPath);
    const cached = assetHashCache.get(relFile);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.hash;
    const buf = await fs.readFile(fullPath);
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
    assetHashCache.set(relFile, { mtimeMs: st.mtimeMs, size: st.size, hash });
    return hash;
  } catch {
    return '0';
  }
}

export const resolvePublicBaseUrl = (req, configuredBase = '') => {
  const envBase = String(configuredBase || process.env.HERDR_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (envBase) return envBase;
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1:4178').split(',')[0].trim();
  return `${proto}://${host}`;
};

const STRICT_APK_VERSION_RE = /^v?\d{1,9}\.\d{1,9}\.\d{1,9}(?:\+\d{1,9})?$/;

export const resolveDesktopInfo = async (dataDir = '') => {
  const candidates = [
    process.env.HERDR_DESKTOP_TGZ_PATH || '',
    dataDir ? path.join(dataDir, 'downloads', 'gild-desktop.tgz') : '',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      const st = await fs.stat(p);
      if (st.isFile() && st.size > 1024) {
        let metaVer = '', metaSha = '';
        try {
          const meta = JSON.parse(await fs.readFile(path.join(path.dirname(p), 'gild-desktop.json'), 'utf8'));
          const rawVer = meta && typeof meta.version === 'string' ? meta.version.trim() : '';
          if (STRICT_APK_VERSION_RE.test(rawVer)) metaVer = rawVer.replace(/^v/i, '');
          if (meta && typeof meta.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(meta.sha256.trim())) metaSha = meta.sha256.trim().toLowerCase();
        } catch {}
        const version = metaVer || String(process.env.HERDR_DESKTOP_VERSION || '').trim().replace(/^v/i, '') || APP_VERSION;
        return { available: true, path: p, size: st.size, version, sha256: metaSha };
      }
    } catch {}
  }
  return { available: false, path: '', size: 0, version: String(process.env.HERDR_DESKTOP_VERSION || '').trim().replace(/^v/i, '') || APP_VERSION, sha256: '' };
};

export const resolveApkInfo = async (dataDir = '') => {
  const candidates = [
    process.env.HERDR_APK_PATH || '',
    dataDir ? path.join(dataDir, 'downloads', 'gild-android.apk') : '',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      const st = await fs.stat(p);
      if (st.isFile() && st.size > 1024) {
        const envVer = String(process.env.HERDR_APK_VERSION || '').trim();
        let metaVer = '';
        let metaSha = '';
        try {
          const metaRaw = await fs.readFile(path.join(path.dirname(p), 'gild-android.json'), 'utf8');
          const meta = JSON.parse(metaRaw);
          const rawMeta = meta && typeof meta.version === 'string' ? meta.version.trim() : '';
          if (STRICT_APK_VERSION_RE.test(rawMeta)) metaVer = rawMeta;
          if (meta && typeof meta.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(meta.sha256.trim())) metaSha = meta.sha256.trim().toLowerCase();
        } catch {}
        const validEnv = STRICT_APK_VERSION_RE.test(envVer) ? envVer : '';
        const version = metaVer || validEnv || `v${APP_VERSION}`;
        return { available: true, path: p, size: st.size, version, sha256: metaSha };
      }
    } catch {}
  }
  return { available: false, path: '', size: 0, version: '', sha256: '' };
};

async function buildHostBundleTgz() {
  if (cachedHostBundle) return cachedHostBundle;
  const existing = [];
  for (const rel of HOST_BUNDLE_FILES) {
    try {
      await fs.access(path.join(GATEWAY_ROOT, rel));
      existing.push(rel);
    } catch {}
  }
  const { stdout } = await execFileAsync('tar', ['-czf', '-', '-C', GATEWAY_ROOT, ...existing], {
    encoding: 'buffer',
    maxBuffer: 20 * 1024 * 1024,
  });
  const sha256 = crypto.createHash('sha256').update(stdout).digest('hex');
  cachedHostBundle = { buf: stdout, sha256 };
  return cachedHostBundle;
}

export async function handleSiteRequest(req, res, pathname, { dataDir = '', basePath = '' } = {}) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;

  const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
  const rawUrlPath = parsedUrl.pathname;
  const usedBase = Boolean(basePath && (rawUrlPath === basePath || rawUrlPath.startsWith(`${basePath}/`)));
  const relPath = pathname || '/';

  if (usedBase && rawUrlPath === basePath) {
    res.writeHead(302, {
      location: `${basePath}/${parsedUrl.search || ''}`,
      'cache-control': 'no-cache',
    });
    res.end();
    return true;
  }

  if (relPath === '/install.sh' || relPath === '/install.ps1') {
    const file = path.join(INSTALLERS_DIR, relPath.slice(1));
    try {
      const raw = await fs.readFile(file, 'utf8');
      const relayUrl = resolvePublicBaseUrl(req) + (usedBase ? basePath : '');
      const layoutRepo = String(process.env.HERDR_LAYOUT_REPO || 'https://github.com/islee23520/gild.git').trim();
      const body = raw.replaceAll('{{RELAY_URL}}', relayUrl).replaceAll('{{LAYOUT_REPO}}', layoutRepo);
      res.writeHead(200, {
        'content-type': relPath.endsWith('.ps1') ? 'text/plain; charset=utf-8' : 'text/x-shellscript; charset=utf-8',
        'cache-control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? '' : body);
      return true;
    } catch {
      return false;
    }
  }

  if (relPath === '/download/gild-host.tgz') {
    try {
      const { buf, sha256 } = await buildHostBundleTgz();
      res.writeHead(200, {
        'content-type': 'application/gzip',
        'content-disposition': 'attachment; filename="gild-host.tgz"',
        'content-length': String(buf.length),
        'x-content-sha256': sha256,
        'cache-control': 'public, max-age=300',
      });
      res.end(req.method === 'HEAD' ? '' : buf);
      return true;
    } catch (err) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err?.message || 'bundle_error' }));
      return true;
    }
  }

  if (relPath === '/download/gild-desktop.tgz') {
    const desk = await resolveDesktopInfo(dataDir);
    if (!desk.available) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'desktop_not_published' }));
      return true;
    }
    const buf = await fs.readFile(desk.path);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    res.writeHead(200, {
      'content-type': 'application/gzip',
      'content-disposition': 'attachment; filename="gild-desktop.tgz"',
      'content-length': String(buf.length),
      'x-content-sha256': sha256,
      'cache-control': 'no-store, no-cache, must-revalidate',
    });
    res.end(req.method === 'HEAD' ? '' : buf);
    return true;
  }

  if (relPath === '/download/gild-android.apk') {
    const apk = await resolveApkInfo(dataDir);
    if (!apk.available) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'apk_not_published' }));
      return true;
    }
    const buf = await fs.readFile(apk.path);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    res.writeHead(200, {
      'content-type': 'application/vnd.android.package-archive',
      'content-disposition': 'attachment; filename="gild-android.apk"',
      'content-length': String(buf.length),
      'x-content-sha256': sha256,
      'cache-control': 'no-store, no-cache, must-revalidate',
    });
    res.end(req.method === 'HEAD' ? '' : buf);
    return true;
  }

  const staticTarget = (relPath === '/' || relPath === '/index.html')
    ? 'index.html'
    : (relPath === '/style.css' || relPath === '/app.js' || relPath === '/i18n.js' ? relPath.slice(1) : (relPath.startsWith('/assets/') ? relPath.slice(1) : ''));
  if (!staticTarget) return false;

  const fullPath = path.resolve(SITE_DIR, staticTarget);
  if (!fullPath.startsWith(SITE_DIR + path.sep)) return false;
  try {
    let buf = await fs.readFile(fullPath);
    const ext = path.extname(fullPath).toLowerCase();
    let cacheControl = 'no-cache, must-revalidate';
    if (staticTarget === 'index.html') {
      const [cssHash, i18nHash, jsHash] = await Promise.all([getAssetHash('style.css'), getAssetHash('i18n.js'), getAssetHash('app.js')]);
      const html = buf
        .toString('utf8')
        .replace('href="style.css"', `href="style.css?v=${cssHash}"`)
        .replace('src="i18n.js"', `src="i18n.js?v=${i18nHash}"`)
        .replace('src="app.js"', `src="app.js?v=${jsHash}"`);
      buf = Buffer.from(html, 'utf8');
      cacheControl = 'no-cache, no-store, must-revalidate';
    } else if (ext === '.css' || ext === '.js') {
      cacheControl = parsedUrl.searchParams.get('v')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache, must-revalidate';
    } else if (ext === '.png' || ext === '.svg' || ext === '.ico') {
      cacheControl = 'public, max-age=86400';
    }
    res.writeHead(200, {
      'content-type': MIME_BY_EXT[ext] || 'application/octet-stream',
      'content-length': String(buf.length),
      'cache-control': cacheControl,
    });
    res.end(req.method === 'HEAD' ? '' : buf);
    return true;
  } catch {
    return false;
  }
}
