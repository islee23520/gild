import * as fs from 'fs/promises';
import { div } from 'gpui-kit';
import { appHome, checking, readTextFile, setShared, shared, window as appWindow, writeTextFile } from 'herdr';
import { DORI_FEED_KEY, DORI_FEED_REV_KEY, DORI_HC_KEY, SIDEBAR_STATE_REV_KEY } from './channels.js';
import { slimDoriAgentRoomForShared, slimDoriHcForShared, slimDoriHcLiteForShared, slimDoriTurnsForShared } from './shared-slim.js';

export const ERRORS_SHARED_KEY = 'chat-layout:errors';
export const ERROR_LOGGER_VERSION = '0.1.113';
const MAX_SHARED_ENTRIES = 12, MAX_FILE_LINES = 120, DEDUP_WINDOW_MS = 15000;
const SLOW_RENDER_WARN_MS = 110, SLOW_RENDER_COOLDOWN_MS = 20000, SHARED_FLUSH_MIN_MS = 5000;

let nextId = 1, lastSig = '', lastTs = 0, lastRepeat = 1, lastSharedFlushAt = 0;
let dirReady = false, versionSynced = false, doriSlimmed = false, flushing = false, sharedTimerArmed = false;
const pendingLines = [], pendingShared = [], inFlight = new Map(), lastSlowAtByRole = new Map(), interruptStreak = new Map();

export const errorLogFilePath = () => {
  const base = typeof appHome === 'function' ? String(appHome() || '').replace(/[\\/]+$/, '') : '';
  return base ? `${base}/data/chat-layout/errors.jsonl` : '';
};

const writeLogLines = async (fp, nextText, prevRaw) => {
  if (typeof writeTextFile === 'function') {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const curRaw = attempt === 0 ? prevRaw : await readTextFile(fp).catch(() => null);
      try { await writeTextFile(fp, nextText, curRaw ?? null); return true; } catch {}
    }
  }
  await fs.writeFile(fp, nextText, 'utf8');
  return true;
};

const flushSharedNow = () => {
  if (pendingShared.length === 0) return;
  const batch = pendingShared.splice(0, pendingShared.length);
  lastSharedFlushAt = Date.now();
  try {
    const rawPrev = shared(ERRORS_SHARED_KEY);
    const prev = rawPrev?.version === ERROR_LOGGER_VERSION ? rawPrev : emptySharedState();
    const prevEntries = Array.isArray(prev.entries) ? prev.entries : [];
    let errDelta = 0, warnDelta = 0;
    for (const e of batch) { if (e.level === 'warn') warnDelta += 1; else errDelta += 1; }
    setShared(ERRORS_SHARED_KEY, {
      version: ERROR_LOGGER_VERSION,
      count: (Number(prev.count) || 0) + batch.length,
      errorCount: (Number(prev.errorCount) || 0) + errDelta,
      warnCount: (Number(prev.warnCount) || 0) + warnDelta,
      lastAt: batch[batch.length - 1]?.ts || prev.lastAt || '',
      logPath: errorLogFilePath(),
      entries: [...prevEntries, ...batch].slice(-MAX_SHARED_ENTRIES),
    });
  } catch {}
};

const flushQueuedAsync = async (cx = null) => {
  if (flushing || (typeof checking === 'function' && checking())) return;
  flushing = true;
  try {
    if (pendingShared.length > 0) {
      const wait = SHARED_FLUSH_MIN_MS - (Date.now() - lastSharedFlushAt);
      if (wait <= 0) flushSharedNow();
      else if (!sharedTimerArmed && cx?.timer?.after) { sharedTimerArmed = true; cx.timer.after(wait, () => { sharedTimerArmed = false; flushSharedNow(); }); }
    }
    const fp = errorLogFilePath();
    while (fp && pendingLines.length > 0) {
      const batch = pendingLines.splice(0, pendingLines.length);
      if (!dirReady) { await fs.mkdir(fp.slice(0, fp.lastIndexOf('/')), { recursive: true }).catch(() => {}); dirReady = true; }
      const prev = await readTextFile(fp).catch(() => null);
      const lines = prev ? String(prev).split('\n').filter(Boolean) : [];
      lines.push(...batch);
      const trimmed = lines.length > MAX_FILE_LINES ? lines.slice(-MAX_FILE_LINES) : lines;
      await writeLogLines(fp, `${trimmed.join('\n')}\n`, prev).catch(() => {});
    }
  } finally { flushing = false; }
};

const scheduleFlush = (cx) => {
  if (typeof checking === 'function' && checking()) return;
  const runFlush = (ncx) => (ncx?.spawn ? ncx.spawn(async (scx) => { await flushQueuedAsync(scx); }) : Promise.resolve().then(() => flushQueuedAsync(ncx)));
  if (cx?.timer?.after) cx.timer.after(0, runFlush);
  else runFlush(cx);
};

const topStackFrame = (stack) => String(stack || '').split('\n').map((s) => s.trim()).find((s) => s && !s.startsWith('Error')) || '';
const emptySharedState = () => ({ version: ERROR_LOGGER_VERSION, count: 0, errorCount: 0, warnCount: 0, lastAt: '', logPath: errorLogFilePath(), entries: [] });

export const slimOversizedSharedOnce = (cx = null) => {
  if (doriSlimmed || (typeof checking === 'function' && checking())) return;
  doriSlimmed = true;
  const run = () => {
    try {
      const nowRev = Date.now();
      if (!shared(SIDEBAR_STATE_REV_KEY)) setShared(SIDEBAR_STATE_REV_KEY, nowRev);
      const cur = shared(DORI_FEED_KEY);
      if (cur && typeof cur === 'object') {
        if (!shared(DORI_HC_KEY) && cur.hc) setShared(DORI_HC_KEY, slimDoriHcLiteForShared(cur.hc));
        const bigTurns = Array.isArray(cur.turns) && (cur.turns.length > 12 || cur.turns.some((tn) => (tn?.threadRootText?.length || 0) > 160));
        const bigRoom = Array.isArray(cur.agentRoom?.messages) && cur.agentRoom.messages.length > 16;
        const bigLanes = Array.isArray(cur.hc?.lanes) && (cur.hc.lanes.length > 8 || cur.hc.lanes.some((ln) => (ln?.checkpoints?.length || 0) > 1 || (ln?.reports?.length || 0) > 1));
        if (bigTurns || bigLanes || bigRoom) {
          setShared(DORI_FEED_KEY, { ...cur, turns: slimDoriTurnsForShared(cur.turns), agentRoom: slimDoriAgentRoomForShared(cur.agentRoom), hc: slimDoriHcForShared(cur.hc) });
          setShared(DORI_FEED_REV_KEY, nowRev);
          if (cur.hc) setShared(DORI_HC_KEY, slimDoriHcLiteForShared(cur.hc));
        } else if (!shared(DORI_FEED_REV_KEY)) {
          setShared(DORI_FEED_REV_KEY, nowRev);
        }
      }
      const duties = shared('chat-layout.session-duties');
      if (duties && typeof duties === 'object') {
        const entries = Object.entries(duties);
        if (entries.length > 24) {
          entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
          setShared('chat-layout.session-duties', Object.fromEntries(entries.slice(0, 24)));
        }
      }
    } catch {}
  };
  if (cx?.timer?.after) cx.timer.after(0, run);
  else run();
};

const syncVersionOnce = (cx) => {
  if (versionSynced || (typeof checking === 'function' && checking())) return;
  versionSynced = true;
  const run = () => {
    let bumped = false;
    try { const prev = shared(ERRORS_SHARED_KEY); if (!prev || prev.version !== ERROR_LOGGER_VERSION) { bumped = Boolean(prev?.version); setShared(ERRORS_SHARED_KEY, emptySharedState()); } } catch {}
    const fp = bumped ? errorLogFilePath() : '';
    if (fp) {
      const prune = async () => {
        const raw = await readTextFile(fp).catch(() => null);
        if (!raw) return;
        const kept = String(raw).split('\n').filter((l) => l.includes(`"version":"${ERROR_LOGGER_VERSION}"`));
        if (kept.length !== String(raw).split('\n').filter(Boolean).length) await writeLogLines(fp, kept.length ? `${kept.join('\n')}\n` : '', raw).catch(() => {});
      };
      if (cx?.spawn) cx.spawn(prune); else Promise.resolve().then(prune);
    }
    slimOversizedSharedOnce(null);
  };
  if (cx?.timer?.after) cx.timer.after(0, run); else Promise.resolve().then(run);
};

export const markRenderStage = (role, stage) => {
  const cur = inFlight.get(role || 'feed');
  if (!cur) return;
  const now = Date.now();
  if (cur.stage && cur.stages.length < 14) cur.stages.push(`${cur.stage}:${Math.max(0, now - cur.stageAt)}ms`);
  cur.stage = String(stage || '');
  cur.stageAt = now;
};

const formatStages = (cur, endMs) => {
  const list = [...(cur?.stages || [])];
  if (cur?.stage) list.push(`${cur.stage}:${Math.max(0, endMs - (cur.stageAt || cur.startedAt || endMs))}ms`);
  return list.join(',');
};

const normalizeSigMsg = (scope, msg) => (
  scope === 'interrupted' || scope === 'slow-render'
    ? String(msg || '').replace(/\(\d+ms ago\)/g, '').replace(/\[[^\]]*\]/g, '').trim()
    : String(msg || '')
);

export const recordLayoutError = (err, meta = {}, cx = null) => {
  const msg = String(err?.message || err || 'Unknown error');
  const stack = String(err?.stack || '');
  const role = String(meta.role || 'feed');
  const scope = String(meta.scope || 'render');
  const level = String(meta.level || 'error');
  const now = Date.now();
  const sig = `${scope}|${role}|${normalizeSigMsg(scope, msg)}|${topStackFrame(stack)}`;
  if (sig === lastSig && (now - lastTs) < DEDUP_WINDOW_MS) { lastRepeat += 1; return null; }
  const entry = {
    id: nextId++, version: ERROR_LOGGER_VERSION, ts: new Date(now).toISOString(),
    level, scope, role, address: String(meta.address || ''), machine: String(meta.machine || ''),
    platform: String(appWindow?.()?.platform || ''), message: msg.slice(0, 420), repeat: lastRepeat,
    stack: stack.slice(0, 1200),
  };
  lastSig = sig; lastTs = now; lastRepeat = 1;
  pendingLines.push(JSON.stringify(entry));
  if (meta.fileOnly !== true && level !== 'warn') pendingShared.push({ ...entry, stack: topStackFrame(stack).slice(0, 240) });
  scheduleFlush(cx);
  return entry;
};

export const runSafely = (scope, role, cx, fn, fallback = undefined) => {
  try { return fn(); } catch (err) { recordLayoutError(err, { scope, role }, cx); return fallback; }
};

export const clearLayoutErrors = (cx = null) => {
  lastSig = ''; lastTs = 0; lastRepeat = 1;
  pendingLines.length = 0; pendingShared.length = 0;
  try { setShared(ERRORS_SHARED_KEY, emptySharedState()); } catch {}
  if (typeof checking === 'function' && checking()) return;
  const fp = errorLogFilePath();
  if (!fp) return;
  const run = async () => { const prev = await readTextFile(fp).catch(() => null); await writeLogLines(fp, '', prev).catch(() => {}); };
  if (cx?.spawn) cx.spawn(run);
  else Promise.resolve().then(run);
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

export const safeRender = (view, role, t, fn, cx = null) => {
  const r = String(role || 'feed');
  const addr = String(view?.lastAddr || view?.lastRenderedAddr || '');
  syncVersionOnce(cx);
  const prev = inFlight.get(r);
  if (prev) {
    inFlight.delete(r);
    const hungMs = Math.max(0, Date.now() - prev.startedAt), streak = (interruptStreak.get(r) || 0) + 1;
    interruptStreak.set(r, streak);
    const stInfo = prev.stages?.length ? ` [${prev.stages.join(',')}]` : '';
    const persistent = streak >= 3;
    recordLayoutError(
      new Error(`QuickJS interrupted in render(${r}) at stage=${prev.stage} (${hungMs}ms ago)${stInfo}`),
      { scope: 'interrupted', role: r, address: prev.address || addr, level: persistent ? 'error' : 'warn', fileOnly: !persistent },
      cx,
    );
  }
  const startedAt = Date.now();
  inFlight.set(r, { stage: 'start', address: addr, startedAt, stageAt: startedAt, stages: [] });
  try {
    const el = fn();
    const cur = inFlight.get(r);
    inFlight.delete(r);
    interruptStreak.delete(r);
    const endMs = Date.now(), elapsed = endMs - startedAt;
    if (elapsed >= SLOW_RENDER_WARN_MS && !(typeof checking === 'function' && checking())) {
      const prevSlow = lastSlowAtByRole.get(r) || 0;
      if (endMs - prevSlow >= SLOW_RENDER_COOLDOWN_MS) {
        lastSlowAtByRole.set(r, endMs);
        recordLayoutError(
          new Error(`Slow render(${r}): ${elapsed}ms [${formatStages(cur, endMs)}]`),
          { scope: 'slow-render', role: r, address: addr, level: 'warn', fileOnly: true },
          cx,
        );
      }
    }
    return el ?? div();
  } catch (err) {
    const cur = inFlight.get(r);
    inFlight.delete(r);
    recordLayoutError(err, { scope: `render:${cur?.stage || 'unknown'}`, role: r, address: addr }, cx);
    const msg = String(err?.message || err || 'Render error').slice(0, 160);
    return div().w_full().p(8).text_size(11).text_color(t?.foreground || '#e6e8ec').child(`[chat-layout:${r}] ${msg}`);
  }
};
