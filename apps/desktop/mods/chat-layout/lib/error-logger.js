import * as fs from 'fs/promises';
import { div } from 'gpui-kit';
import { appHome, checking, readTextFile, setShared, shared, window as appWindow } from 'herdr';

export const ERRORS_SHARED_KEY = 'chat-layout:errors';
const MAX_SHARED_ENTRIES = 30;
const DEDUP_WINDOW_MS = 2000;

let nextId = 1;
let lastSig = '';
let lastTs = 0;
let lastRepeat = 1;
let dirReady = false;
let writeQueue = Promise.resolve();

const logFilePath = () => {
  const base = typeof appHome === 'function' ? String(appHome() || '') : '';
  return base ? `${base}/data/chat-layout/errors.jsonl` : '';
};

const enqueueAppend = (line) => {
  if (typeof checking === 'function' && checking()) return;
  const fp = logFilePath();
  if (!fp) return;
  writeQueue = writeQueue.then(async () => {
    if (!dirReady) {
      const dir = fp.slice(0, fp.lastIndexOf('/'));
      await fs.mkdir(dir, { recursive: true }).catch(() => {});
      dirReady = true;
    }
    const prev = await readTextFile(fp).catch(() => '');
    const lines = prev ? prev.split('\n').filter(Boolean) : [];
    lines.push(line);
    const trimmed = lines.length > 200 ? lines.slice(-200) : lines;
    await fs.writeFile(fp, `${trimmed.join('\n')}\n`, 'utf8').catch(() => {});
  }).catch(() => {});
};

export const recordLayoutError = (err, meta = {}) => {
  const msg = String(err?.message || err || 'Unknown error');
  const stack = String(err?.stack || '');
  const role = String(meta.role || 'feed');
  const scope = String(meta.scope || 'render');
  const address = String(meta.address || '');
  const now = Date.now();
  const sig = `${scope}|${role}|${msg}|${stack.split('\n')[0] || ''}`;
  if (sig === lastSig && (now - lastTs) < DEDUP_WINDOW_MS) {
    lastRepeat += 1;
    return null;
  }
  const entry = {
    id: nextId++,
    ts: new Date(now).toISOString(),
    level: String(meta.level || 'error'),
    scope,
    role,
    address,
    platform: String(appWindow?.()?.platform || ''),
    message: msg,
    repeat: lastRepeat,
    stack: stack.slice(0, 2000),
  };
  lastSig = sig;
  lastTs = now;
  lastRepeat = 1;
  enqueueAppend(JSON.stringify(entry));
  try {
    const prev = shared(ERRORS_SHARED_KEY);
    const prevEntries = Array.isArray(prev?.entries) ? prev.entries : [];
    const nextEntries = [...prevEntries.slice(-(MAX_SHARED_ENTRIES - 1)), entry];
    setShared(ERRORS_SHARED_KEY, {
      count: (Number(prev?.count) || 0) + 1,
      errorCount: (Number(prev?.errorCount) || 0) + (entry.level === 'warn' ? 0 : 1),
      warnCount: (Number(prev?.warnCount) || 0) + (entry.level === 'warn' ? 1 : 0),
      lastAt: entry.ts,
      logPath: logFilePath(),
      entries: nextEntries,
    });
  } catch {}
  return entry;
};

export const safeRender = (view, role, t, fn) => {
  try {
    const el = fn();
    return el ?? div();
  } catch (err) {
    const addr = String(view?.lastAddr || view?.lastRenderedAddr || '');
    recordLayoutError(err, { scope: 'render', role: role || 'feed', address: addr });
    const msg = String(err?.message || err || 'Render error').slice(0, 160);
    return div().w_full().p(8).text_size(11).text_color(t?.foreground || '#e6e8ec').child(`[chat-layout:${String(role || 'feed')}] ${msg}`);
  }
};
