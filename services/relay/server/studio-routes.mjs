import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCorsHeaders, sendJson } from './auth-routes.mjs';
import { isUnrealAutomationReportHtml, renderUnrealAutomationReportHtml } from './ue-report-render.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_CANDIDATES = [
  path.resolve(HERE, '../studio'),
  path.resolve(HERE, '../../../apps/desktop/mods/chat-layout/studio'),
];
const safeDecode = (s) => {
  try { return decodeURIComponent(String(s || '')); } catch { return ''; }
};

const safeJsonForHtml = (obj) =>
  JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

const HTML_ASSET_CSP = "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'self' data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

const STATIC_MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
};

const detectStudioMode = (filePath, explicit = '') => {
  const ex = String(explicit || '').trim().toLowerCase();
  if (ex === 'image' || ex === 'video' || ex === 'audio' || ex === 'model3d') return ex;
  const ext = path.posix.extname(String(filePath || '').replace(/\\/g, '/')).toLowerCase();
  if (['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.weba'].includes(ext)) return 'audio';
  if (['.mp4', '.webm', '.mov', '.m4v', '.mkv'].includes(ext)) return 'video';
  if (['.glb', '.gltf', '.fbx', '.obj', '.vrm'].includes(ext)) return 'model3d';
  return 'image';
};

const resolveStudioDir = async () => {
  for (const dir of STUDIO_CANDIDATES) {
    try {
      const st = await fs.stat(path.join(dir, 'audio.html'));
      if (st.isFile()) return dir;
    } catch {}
  }
  return '';
};

const sendBufferWithRange = (req, res, buf, mime) => {
  const size = buf.length;
  const range = String(req.headers.range || '');
  const baseHeaders = {
    ...buildCorsHeaders(req),
    'content-type': mime,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=60',
  };
  if (range.startsWith('bytes=') && size > 0) {
    const [sRaw, eRaw] = range.slice(6).split('-', 2);
    const start = sRaw ? Number.parseInt(sRaw, 10) : 0;
    const end = eRaw ? Math.min(Number.parseInt(eRaw, 10), size - 1) : size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
      res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${size}` });
      res.end();
      return;
    }
    const slice = buf.subarray(start, end + 1);
    res.writeHead(206, { ...baseHeaders, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(slice.length) });
    res.end(slice);
    return;
  }
  res.writeHead(200, { ...baseHeaders, 'content-length': String(size) });
  res.end(buf);
};

const ensureThreeDir = (studioDir, dataDir) =>
  new Promise((resolve, reject) => {
    const py = `import sys; sys.path.insert(0, ${JSON.stringify(studioDir)}); from studio_assets import ensure_three_assets; print(ensure_three_assets(${JSON.stringify(dataDir)}))`;
    execFile('python3', ['-B', '-c', py], { timeout: 60000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message || err).trim()));
      else resolve(String(stdout || '').trim());
    });
  });

export const handlePublicStudioAssets = async ({ req, res, pathname, dataDir }) => {
  if (pathname.startsWith('/api/studio/static/') && req.method === 'GET') {
    const studioDir = await resolveStudioDir();
    const rel = safeDecode(pathname.slice('/api/studio/static/'.length));
    if (!studioDir || !rel || rel.includes('..') || rel.includes('\\') || rel.includes('/')) {
      sendJson(res, 404, { error: 'Not found' }); return true;
    }
    const ext = path.extname(rel).toLowerCase();
    const mime = STATIC_MIME[ext];
    if (!mime) { sendJson(res, 403, { error: 'Forbidden' }); return true; }
    try {
      const buf = await fs.readFile(path.join(studioDir, rel));
      res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': mime, 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=300' });
      res.end(buf);
    } catch {
      sendJson(res, 404, { error: 'Not found' });
    }
    return true;
  }

  if (pathname.startsWith('/api/studio/three/') && req.method === 'GET') {
    const studioDir = await resolveStudioDir();
    const rel = safeDecode(pathname.slice('/api/studio/three/'.length));
    if (!studioDir || !rel || rel.includes('..') || rel.includes('\\') || !rel.endsWith('.js')) {
      sendJson(res, 404, { error: 'Not found' }); return true;
    }
    try {
      const threeDir = await ensureThreeDir(studioDir, dataDir);
      const buf = await fs.readFile(path.join(threeDir, ...rel.split('/')));
      res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' });
      res.end(buf);
    } catch (err) {
      sendJson(res, 502, { error: String(err?.message || err) });
    }
    return true;
  }

  return false;
};

export const handleMediaAndStudioRoutes = async ({ req, res, url, pathname, bridge, prefix = '' }) => {
  if (pathname.startsWith('/api/html-asset/') && req.method === 'GET') {
    const rest = pathname.slice('/api/html-asset/'.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) { sendJson(res, 404, { error: 'Not found' }); return true; }
    const b64Dir = rest.slice(0, slash);
    const relRaw = safeDecode(rest.slice(slash + 1));
    if (!relRaw || relRaw.split('/').some((seg) => seg === '..' || seg === '.' || seg.includes('\\'))) {
      sendJson(res, 403, { error: 'Forbidden' }); return true;
    }
    let dir = '';
    try { dir = Buffer.from(b64Dir, 'base64url').toString('utf8'); } catch { dir = ''; }
    if (!dir) { sendJson(res, 400, { error: 'Invalid base dir' }); return true; }
    const fullPath = `${dir.replace(/[\\/]+$/, '')}/${relRaw}`;
    const cookies = Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => {
      const i = c.indexOf('=');
      return i > 0 ? [c.slice(0, i).trim(), safeDecode(c.slice(i + 1).trim())] : [];
    }).filter((kv) => kv.length >= 2));
    const machine = String(url.searchParams.get('machine') || cookies.gild_asset_mach || '').trim() || null;
    const ticket = String(url.searchParams.get('ticket') || '').trim();
    const out = bridge.readMedia ? await bridge.readMedia(fullPath, machine) : { ok: false, error: 'Unsupported' };
    if (!out?.ok) { sendJson(res, 404, { error: out?.error || 'Asset not found' }); return true; }
    const isHttps = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
    const secAttr = isHttps ? '; Secure' : '';
    const setCookies = [];
    if (ticket) setCookies.push(`gild_asset_tkt=${encodeURIComponent(ticket)}; Path=${prefix}/api/html-asset; HttpOnly; SameSite=Lax; Max-Age=300${secAttr}`);
    if (url.searchParams.has('machine')) setCookies.push(`gild_asset_mach=${encodeURIComponent(machine || '')}; Path=${prefix}/api/html-asset; HttpOnly; SameSite=Lax; Max-Age=300${secAttr}`);
    const isHtmlResp = String(out.mime || '').toLowerCase().startsWith('text/html');
    let bodyBuf = out.data;
    if (isHtmlResp && Buffer.isBuffer(bodyBuf)) {
      const htmlStr = bodyBuf.toString('utf8').replace(/^\uFEFF/, '');
      if (isUnrealAutomationReportHtml(htmlStr) && bridge.readMedia) {
        const jsonOut = await bridge.readMedia(`${dir.replace(/[\\/]+$/, '')}/index.json`, machine).catch(() => null);
        if (jsonOut?.ok && jsonOut.data) {
          const adapted = renderUnrealAutomationReportHtml(jsonOut.data.toString('utf8'), { fileName: relRaw });
          if (adapted) bodyBuf = Buffer.from(adapted, 'utf8');
        }
      }
    }
    res.writeHead(200, {
      ...buildCorsHeaders(req),
      'content-type': out.mime || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      ...(isHtmlResp ? { 'content-security-policy': HTML_ASSET_CSP } : {}),
      ...(setCookies.length ? { 'set-cookie': setCookies } : {}),
    });
    res.end(bodyBuf);
    return true;
  }

  if (pathname === '/api/media' && req.method === 'GET') {
    const filePath = String(url.searchParams.get('path') || '');
    const machine = url.searchParams.get('machine') || null;
    const out = bridge.readMedia ? await bridge.readMedia(filePath, machine) : await bridge.readImage(filePath, machine);
    if (!out?.ok) { sendJson(res, 404, { error: out?.error || 'Media not found' }); return true; }
    sendBufferWithRange(req, res, out.data, out.mime || 'application/octet-stream');
    return true;
  }

  if (pathname === '/api/studio' && req.method === 'GET') {
    const studioDir = await resolveStudioDir();
    if (!studioDir) { sendJson(res, 404, { error: 'Studio assets not installed' }); return true; }
    const filePath = String(url.searchParams.get('path') || '').trim();
    if (!filePath) { sendJson(res, 400, { error: 'path required' }); return true; }
    const machine = String(url.searchParams.get('machine') || '').trim();
    const ticket = String(url.searchParams.get('ticket') || '').trim();
    const mode = detectStudioMode(filePath, url.searchParams.get('mode') || '');
    const page = mode === 'audio' ? 'audio.html' : (mode === 'model3d' ? 'model.html' : 'media.html');
    const rawHtml = await fs.readFile(path.join(studioDir, page), 'utf8');
    const assetQs = new URLSearchParams({ path: filePath, ...(machine ? { machine } : {}), ...(ticket ? { ticket } : {}) });
    const baseDir = path.posix.dirname(filePath.replace(/\\/g, '/'));
    const relQs = new URLSearchParams({ ...(machine ? { machine } : {}), ...(ticket ? { ticket } : {}) });
    const cfg = {
      mode,
      token: ticket,
      fileName: path.posix.basename(filePath.replace(/\\/g, '/')),
      source: filePath,
      ext: path.posix.extname(filePath.replace(/\\/g, '/')).toLowerCase().replace(/^\./, ''),
      assetUrl: `${prefix}/api/media?${assetQs.toString()}`,
      keyframesUrl: '',
      relBase: `${prefix}/api/media?${relQs.toString()}${relQs.toString() ? '&' : ''}path=${encodeURIComponent(`${baseDir}/`)}`,
    };
    const html = rawHtml
      .replaceAll('"/static/', `"${prefix}/api/studio/static/`)
      .replaceAll("'/static/", `'${prefix}/api/studio/static/`)
      .replaceAll('"/three/', `"${prefix}/api/studio/three/`)
      .replace('__STUDIO_CONFIG__', safeJsonForHtml(cfg));
    res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    res.end(html);
    return true;
  }

  return false;
};
