import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_STREAM = path.resolve(HERE, '../../../apps/desktop/mods/chat-layout/stream');
const HOME_STREAM = path.join(os.homedir(), '.config', 'herdr-app', 'mods', 'chat-layout', 'stream');

const resolveStreamFile = (rel) => [REPO_STREAM, HOME_STREAM].map((d) => path.join(d, rel)).find((p) => fs.existsSync(p)) || '';

const ASSETS = {
  'viewer-app.js': ['viewer/viewer-app.js', 'text/javascript; charset=utf-8'],
  'viewer-audio.js': ['viewer/viewer-audio.js', 'text/javascript; charset=utf-8'],
  'viewer-decoder.js': ['viewer/viewer-decoder.js', 'text/javascript; charset=utf-8'],
  'viewer-input.js': ['viewer/viewer-input.js', 'text/javascript; charset=utf-8'],
  'viewer-touch.js': ['viewer/viewer-touch.js', 'text/javascript; charset=utf-8'],
  'viewer-zoom.js': ['viewer/viewer-zoom.js', 'text/javascript; charset=utf-8'],
  'rv-keycodes.mjs': ['rv-keycodes.mjs', 'text/javascript; charset=utf-8'],
};

const cfgScript = (cfg) =>
  `<script>window.__RV_CONFIG__=${JSON.stringify(cfg).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')};</script>`;

const appendTicketToImports = (code, q) => {
  if (!q) return code;
  return code
    .replace(/from\s+['"]\.\/(viewer-[a-z]+\.js|rv-keycodes\.mjs)['"]/g, `from './$1?${q}'`)
    .replace(/src="\.\/(viewer-app\.js)"/g, `src="./viewer/$1?${q}"`);
};

export const handleRemoteViewViewerRoute = ({ p, method, url, req, res, prefix = '', buildCorsHeaders }) => {
  if (method !== 'GET') return false;
  if (p !== '/api/remote-view/viewer' && !p.startsWith('/api/remote-view/viewer/')) return false;
  const ticket = String(url.searchParams.get('ticket') || '').trim();
  const q = ticket ? `ticket=${encodeURIComponent(ticket)}` : '';

  if (p === '/api/remote-view/viewer') {
    const htmlPath = resolveStreamFile('viewer/viewer.html');
    if (!htmlPath) {
      res.writeHead(404, { ...buildCorsHeaders(req), 'content-type': 'text/plain; charset=utf-8' });
      res.end('viewer.html not found');
      return true;
    }
    const machine = String(url.searchParams.get('machine') || '').trim();
    const label = String(url.searchParams.get('label') || machine || '로컬 화면').trim().slice(0, 80);
    const width = Math.max(480, Math.min(3840, Number(url.searchParams.get('maxWidth') || 1920) || 1920));
    const fps = Math.max(10, Math.min(60, Number(url.searchParams.get('fps') || 60) || 60));
    const bitrateKbps = Math.max(800, Math.min(24000, Number(url.searchParams.get('bitrate') || 10000) || 10000));
    const mobile = url.searchParams.get('mobile') === '1' || /iphone|ipad|android|mobile/i.test(String(req.headers['user-agent'] || ''));
    const touchMode = url.searchParams.get('touchMode') === 'direct_explicit' ? 'direct_explicit' : (mobile ? 'trackpad' : 'direct');
    const wsParams = new URLSearchParams();
    if (machine) wsParams.set('machine', machine);
    wsParams.set('maxWidth', String(width));
    wsParams.set('fps', String(fps));
    wsParams.set('bitrate', String(bitrateKbps));
    if (ticket) wsParams.set('ticket', ticket);
    const wsUrl = `${prefix}/api/remote-view/ws?${wsParams.toString()}`;
    const cfg = { wsUrl, label, machine: machine || '__local__', isLocal: !machine, width, fps, bitrateKbps, mobile, touchMode, bindTargetIme: false };
    let html = fs.readFileSync(htmlPath, 'utf8').replace('<!--__RV_CONFIG__-->', cfgScript(cfg));
    html = q ? appendTicketToImports(html, q) : html.replace('src="./viewer-app.js"', 'src="./viewer/viewer-app.js"');
    res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
    return true;
  }

  const name = p.slice('/api/remote-view/viewer/'.length);
  const spec = ASSETS[name];
  if (!spec) {
    res.writeHead(404, { ...buildCorsHeaders(req), 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return true;
  }
  const filePath = resolveStreamFile(spec[0]);
  if (!filePath) {
    res.writeHead(404, { ...buildCorsHeaders(req), 'content-type': 'text/plain; charset=utf-8' });
    res.end('Asset missing');
    return true;
  }
  const body = appendTicketToImports(fs.readFileSync(filePath, 'utf8'), q);
  res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': spec[1], 'cache-control': 'no-store' });
  res.end(body);
  return true;
};
