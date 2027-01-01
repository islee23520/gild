import { emitComposerInsert } from './composer-insert.js';
import { parseStudioResult, studioServerScriptPath } from './media-studio.js';
import { execPythonProbe } from './py-transport.js';

const resolveBase = (appHome) => String(typeof appHome === 'function' ? appHome() : (appHome || '')).replace(/[\\/]+$/, '');

export const launchCanvasStudio = async ({
  cwd = '',
  canvasId = '',
  appHome,
  exec,
  timeout = 1800000,
}) => {
  const base = resolveBase(appHome);
  const scriptPath = studioServerScriptPath(base);
  const args = ['--mode', 'canvas', '--cwd', String(cwd || '.'), '--app-home', base];
  if (canvasId) args.push('--canvas-id', String(canvasId));
  const res = await execPythonProbe({ exec, scriptPath, args, machine: null, timeout, appHomePath: base });
  if (!res) throw new Error('Canvas Studio 실행에 실패했습니다.');
  if (res.code !== 0) {
    throw new Error(String(res.stderr || `Canvas Studio exited with code ${res.code}`).trim().slice(0, 260));
  }
  return parseStudioResult(res.stdout);
};

const countField = (val) => (Array.isArray(val) ? val.length : (Number.isFinite(Number(val)) && Number(val) > 0 ? Math.floor(Number(val)) : 0));

export const formatCanvasDeltaSnippet = (result) => {
  if (!result || typeof result !== 'object') return '';
  const preformatted = typeof result.formatted === 'string'
    ? result.formatted.replace(/[\r\n]+/g, ' ').trim()
    : '';
  if (preformatted.startsWith('[Canvas Delta]')) return preformatted;

  const id = String(result.canvasId || 'canvas').trim() || 'canvas';
  const rev = result.rev;
  const hasRev = rev !== undefined && rev !== null && String(rev).trim() !== '';
  const summary = String(result.summary || '').replace(/[\r\n]+/g, ' ').trim();
  const delta = result.delta && typeof result.delta === 'object' ? result.delta : null;
  const counts = [];
  if (delta) {
    const addN = countField(delta.addedNodes);
    const modN = countField(delta.modifiedNodes);
    const remN = countField(delta.removedNodes);
    const addE = countField(delta.addedEdges);
    const remE = countField(delta.removedEdges);
    if (addN) counts.push(`+${addN} nodes`);
    if (modN) counts.push(`~${modN} nodes`);
    if (remN) counts.push(`-${remN} nodes`);
    if (addE) counts.push(`+${addE} edges`);
    if (remE) counts.push(`-${remE} edges`);
  }

  if (summary.startsWith('[Canvas Delta]')) {
    return counts.length && !summary.includes('(') ? `${summary} (${counts.join(', ')})` : summary;
  }
  const head = hasRev ? `[Canvas Delta] ${id} rev=${rev}` : `[Canvas Delta] ${id}`;
  const withCounts = counts.length ? `${head} (${counts.join(', ')})` : head;
  return summary ? `${withCounts} — ${summary}` : withCounts;
};

export const applyCanvasDeltaToComposer = (result, addr, cx, {
  shared = null,
  setShared = null,
  targetKey = '',
  notify = null,
} = {}) => {
  const snippet = formatCanvasDeltaSnippet(result);
  if (!snippet) return false;
  const targetAddr = String(addr || shared?.(targetKey) || '').trim();
  if (targetAddr && emitComposerInsert(setShared, targetAddr, snippet, { sharedFn: shared })) {
    cx?.notify?.();
    return true;
  }
  notify?.({ level: 'warning', title: 'Canvas Delta', body: snippet });
  return false;
};

const normWsCwd = (raw) => String(raw || '').trim().replace(/[\\/]+$/, '');

export const matchCanvasSelectionForTarget = (sel, target) => {
  if (!sel || typeof sel !== 'object' || !String(sel.canvasId || '').trim()) return null;
  const tCwd = normWsCwd(target?.cwd);
  const sCwd = normWsCwd(sel.cwd);
  if (tCwd && sCwd && tCwd !== sCwd) return null;
  return sel;
};

export const readLiveCanvasSelection = async (target, deps = {}) => {
  const cwd = normWsCwd(target?.cwd || deps?.cwd);
  if (cwd && typeof deps?.readTextFile === 'function') {
    const raw = await deps.readTextFile(`${cwd}/.omo/canvas/.selection.json`).catch(() => null);
    if (raw) {
      try {
        const parsed = JSON.parse(String(raw));
        if (parsed && typeof parsed === 'object' && typeof parsed.canvasId === 'string' && parsed.canvasId.trim()) {
          const scoped = { ...parsed, cwd: normWsCwd(parsed.cwd) || cwd };
          deps.setShared?.('canvas_selection', scoped);
          return scoped;
        }
      } catch {}
    }
  }
  const fallback = deps?.shared?.('canvas_selection') || deps?.canvasSelection || null;
  return matchCanvasSelectionForTarget(fallback, target);
};

export const openCanvasStudio = (opts = {}, cx = null) => {
  const { cwd = '', canvasId = '', addr = '', appHome, exec, shared, setShared, targetKey, notify } = opts;
  const run = async (nextCx) => {
    try {
      const result = await launchCanvasStudio({ cwd, canvasId, appHome, exec });
      if (result?.selection?.canvasId) setShared?.('canvas_selection', result.selection);
      if (result) applyCanvasDeltaToComposer(result, addr, nextCx, { shared, setShared, targetKey, notify });
    } catch (error) {
      notify?.({ level: 'error', title: 'Canvas Studio', body: String(error?.message || error) });
    }
  };
  if (cx?.spawn) cx.spawn(run);
  else return run(cx);
};
