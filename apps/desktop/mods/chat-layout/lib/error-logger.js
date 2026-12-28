import * as fs from 'fs/promises';
import { div } from 'gpui-kit';
import { appHome, checking, readTextFile, setShared, shared, window as appWindow, writeTextFile } from 'herdr';

export const ERRORS_SHARED_KEY = 'chat-layout:errors';
export const ERROR_LOGGER_VERSION = '0.1.39';
const MAX_SHARED_ENTRIES = 40;
const MAX_FILE_LINES = 200;
const DEDUP_WINDOW_MS = 2000;
const SLOW_RENDER_WARN_MS = 220;

let nextId = 1;
let lastSig = '';
let lastTs = 0;
let lastRepeat = 1;
let dirReady = false;
let versionSynced = false;
let writeQueue = Promise.resolve();

export const errorLogFilePath = () => {
  const base = typeof appHome === 'function' ? String(appHome() || '').replace(/[\\/]+$/, '') : '';
  return base ? `${base}/data/chat-layout/errors.jsonl` : '';
};

const writeLogLines = async (fp, nextText, prevRaw) => {
  if (typeof writeTextFile === 'function') {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const curRaw = attempt === 0 ? prevRaw : await readTextFile(fp).catch(() => null);
      try {
        await writeTextFile(fp, nextText, curRaw ?? null);
        return true;
      } catch {}
    }
  }
  await fs.writeFile(fp, nextText, 'utf8');
  return true;
};

const enqueueAppend = (line) => {
  if (typeof checking === 'function' && checking()) return;
  const fp = errorLogFilePath();
  if (!fp) return;
  writeQueue = writeQueue.then(async () => {
    if (!dirReady) {
      const dir = fp.slice(0, fp.lastIndexOf('/'));
      await fs.mkdir(dir, { recursive: true }).catch(() => {});
      dirReady = true;
    }
    const prev = await readTextFile(fp).catch(() => null);
    const lines = prev ? String(prev).split('\n').filter(Boolean) : [];
    lines.push(line);
    const trimmed = lines.length > MAX_FILE_LINES ? lines.slice(-MAX_FILE_LINES) : lines;
    await writeLogLines(fp, `${trimmed.join('\n')}\n`, prev).catch(() => {});
  }).catch(() => {});
};

const topStackFrame = (stack) => String(stack || '')
  .split('\n')
  .map((s) => s.trim())
  .find((s) => s && !s.startsWith('Error')) || '';

const emptySharedState = () => ({
  version: ERROR_LOGGER_VERSION,
  count: 0,
  errorCount: 0,
  warnCount: 0,
  lastAt: '',
  logPath: errorLogFilePath(),
  entries: [],
});

const syncVersionOnce = () => {
  if (versionSynced || (typeof checking === 'function' && checking())) return;
  versionSynced = true;
  Promise.resolve().then(() => {
    try {
      const prev = shared(ERRORS_SHARED_KEY);
      if (prev && prev.version !== ERROR_LOGGER_VERSION) {
        setShared(ERRORS_SHARED_KEY, emptySharedState());
      }
    } catch {}
  });
};

export const recordLayoutError = (err, meta = {}) => {
  const msg = String(err?.message || err || 'Unknown error');
  const stack = String(err?.stack || '');
  const role = String(meta.role || 'feed');
  const scope = String(meta.scope || 'render');
  const address = String(meta.address || '');
  const machine = String(meta.machine || '');
  const now = Date.now();
  const sig = `${scope}|${role}|${msg}|${topStackFrame(stack)}`;
  if (sig === lastSig && (now - lastTs) < DEDUP_WINDOW_MS) {
    lastRepeat += 1;
    return null;
  }
  const entry = {
    id: nextId++,
    version: ERROR_LOGGER_VERSION,
    ts: new Date(now).toISOString(),
    level: String(meta.level || 'error'),
    scope,
    role,
    address,
    machine,
    platform: String(appWindow?.()?.platform || ''),
    message: msg,
    repeat: lastRepeat,
    stack: stack.slice(0, 2000),
  };
  lastSig = sig;
  lastTs = now;
  lastRepeat = 1;
  enqueueAppend(JSON.stringify(entry));
  Promise.resolve().then(() => {
    try {
      const rawPrev = shared(ERRORS_SHARED_KEY);
      const prev = rawPrev?.version === ERROR_LOGGER_VERSION ? rawPrev : emptySharedState();
      const prevEntries = Array.isArray(prev.entries) ? prev.entries : [];
      const nextEntries = [...prevEntries.slice(-(MAX_SHARED_ENTRIES - 1)), entry];
      setShared(ERRORS_SHARED_KEY, {
        version: ERROR_LOGGER_VERSION,
        count: (Number(prev.count) || 0) + 1,
        errorCount: (Number(prev.errorCount) || 0) + (entry.level === 'warn' ? 0 : 1),
        warnCount: (Number(prev.warnCount) || 0) + (entry.level === 'warn' ? 1 : 0),
        lastAt: entry.ts,
        logPath: errorLogFilePath(),
        entries: nextEntries,
      });
    } catch {}
  });
  return entry;
};

export const clearLayoutErrors = () => {
  lastSig = '';
  lastTs = 0;
  lastRepeat = 1;
  try { setShared(ERRORS_SHARED_KEY, emptySharedState()); } catch {}
  if (typeof checking === 'function' && checking()) return;
  const fp = errorLogFilePath();
  if (!fp) return;
  writeQueue = writeQueue.then(async () => {
    const prev = await readTextFile(fp).catch(() => null);
    await writeLogLines(fp, '', prev).catch(() => {});
  }).catch(() => {});
};

export const formatErrorReport = (state) => {
  const entries = Array.isArray(state?.entries) ? state.entries : [];
  if (!entries.length) return 'No chat-layout errors recorded.';
  return entries.slice(-15).map((e) => {
    const head = `[${e.ts || ''}] (${e.scope || 'render'}:${e.role || 'feed'}${e.repeat > 1 ? ` x${e.repeat}` : ''}) ${e.message || ''}`;
    const frame = topStackFrame(e.stack);
    return frame ? `${head}\n  ${frame}` : head;
  }).join('\n');
};

export const safeRender = (view, role, t, fn) => {
  syncVersionOnce();
  const startedAt = Date.now();
  try {
    const el = fn();
    const elapsed = Date.now() - startedAt;
    if (elapsed >= SLOW_RENDER_WARN_MS && !(typeof checking === 'function' && checking())) {
      recordLayoutError(new Error(`Slow render (${elapsed}ms)`), {
        scope: 'slow-render', role: role || 'feed', level: 'warn',
        address: String(view?.lastAddr || view?.lastRenderedAddr || ''),
      });
    }
    return el ?? div();
  } catch (err) {
    const addr = String(view?.lastAddr || view?.lastRenderedAddr || '');
    recordLayoutError(err, { scope: 'render', role: role || 'feed', address: addr });
    const msg = String(err?.message || err || 'Render error').slice(0, 160);
    return div().w_full().p(8).text_size(11).text_color(t?.foreground || '#e6e8ec').child(`[chat-layout:${String(role || 'feed')}] ${msg}`);
  }
};
