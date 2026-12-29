import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROBE_PATH = path.resolve(__dirname, '../probes/agent_browser_bridge.py');
const ALLOWED_ACTIONS = new Set([
  'status', 'frame', 'open', 'back', 'forward', 'reload',
  'click', 'scroll', 'type', 'press', 'snapshot', 'set-readonly',
  'bookmarks', 'pin-bookmark', 'unpin-bookmark',
]);

const parseJsonOut = (stdout, stderr) => {
  const raw = String(stdout || '').trim();
  const idx = raw.lastIndexOf('{');
  if (idx >= 0) {
    try { return JSON.parse(raw.slice(idx)); } catch {}
  }
  try { return JSON.parse(raw); } catch {}
  return { ok: false, code: 'bridge_error', error: String(stderr || raw || '브라우저 응답 파싱 실패').slice(0, 200) };
};

export const runRelayBrowserBridge = async (payload = {}, { env = process.env, probePath = PROBE_PATH } = {}) => {
  const action = String(payload?.action || 'status').trim().toLowerCase();
  if (!ALLOWED_ACTIONS.has(action)) {
    return { status: 400, payload: { ok: false, code: 'invalid_action', error: `지원하지 않는 브라우저 동작: ${action}` } };
  }
  const req = { ...payload, action };
  const needsFrame = ['open', 'frame', 'back', 'forward', 'reload', 'click', 'scroll', 'type', 'press'].includes(action);
  let tmpPng = '';
  if (needsFrame && !req.outPath) {
    const dir = path.join(os.tmpdir(), 'gild-relay-browser');
    await fs.mkdir(dir, { recursive: true });
    tmpPng = path.join(dir, `frame-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`);
    req.outPath = tmpPng;
  }
  try {
    const py = process.platform === 'win32' ? 'python' : 'python3';
    const { stdout, stderr } = await execFileAsync(py, ['-B', probePath, JSON.stringify(req)], {
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    const out = parseJsonOut(stdout, stderr);
    if (tmpPng && out.ok) {
      try {
        const buf = await fs.readFile(tmpPng);
        out.frameBase64 = buf.toString('base64');
        out.mimeType = 'image/png';
      } catch {}
    }
    const status = out.ok ? 200 : (out.code === 'read_only_locked' ? 423 : (out.code === 'invalid_url' ? 400 : 502));
    return { status, payload: out };
  } catch (err) {
    return { status: 502, payload: { ok: false, code: 'bridge_exec_failed', error: String(err?.message || err).slice(0, 200) } };
  } finally {
    if (tmpPng) { try { await fs.unlink(tmpPng); } catch {} }
  }
};

export const handleBrowserRoute = async ({ p, method, url, readBodyJson, sendJson, env = process.env, probePath = PROBE_PATH }) => {
  if (p === '/api/browser/state' && method === 'GET') {
    const scope = url.searchParams.get('scope') || 'global';
    const r = await runRelayBrowserBridge({ action: 'status', scope }, { env, probePath });
    sendJson(r.status, r.payload);
    return true;
  }
  if (p === '/api/browser/frame' && method === 'GET') {
    const scope = url.searchParams.get('scope') || 'global';
    const r = await runRelayBrowserBridge({ action: 'frame', scope }, { env, probePath });
    sendJson(r.status, r.payload);
    return true;
  }
  if (p === '/api/browser/bookmarks' && method === 'GET') {
    const r = await runRelayBrowserBridge({ action: 'bookmarks' }, { env, probePath });
    sendJson(r.status, r.payload);
    return true;
  }
  if (p === '/api/browser/action' && method === 'POST') {
    const body = await readBodyJson();
    const r = await runRelayBrowserBridge(body || {}, { env, probePath });
    sendJson(r.status, r.payload);
    return true;
  }
  return false;
};
