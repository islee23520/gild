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

export const formatCanvasDeltaSnippet = (result) => {
  if (!result || typeof result !== 'object') return '';
  const id = String(result.canvasId || 'canvas').trim();
  const summary = String(result.summary || '').trim();
  const delta = result.delta && typeof result.delta === 'object' ? result.delta : null;
  const counts = [];
  if (delta) {
    const addN = Array.isArray(delta.addedNodes) ? delta.addedNodes.length : 0;
    const modN = Array.isArray(delta.modifiedNodes) ? delta.modifiedNodes.length : 0;
    const remN = Array.isArray(delta.removedNodes) ? delta.removedNodes.length : 0;
    const addE = Array.isArray(delta.addedEdges) ? delta.addedEdges.length : 0;
    const remE = Array.isArray(delta.removedEdges) ? delta.removedEdges.length : 0;
    if (addN) counts.push(`+${addN} nodes`);
    if (modN) counts.push(`~${modN} nodes`);
    if (remN) counts.push(`-${remN} nodes`);
    if (addE) counts.push(`+${addE} edges`);
    if (remE) counts.push(`-${remE} edges`);
  }
  const head = summary || `[Canvas Delta] ${id}`;
  return counts.length ? `${head} (${counts.join(', ')})` : head;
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

export const openCanvasStudio = (opts = {}, cx = null) => {
  const { cwd = '', canvasId = '', addr = '', appHome, exec, shared, setShared, targetKey, notify } = opts;
  const run = async (nextCx) => {
    try {
      const result = await launchCanvasStudio({ cwd, canvasId, appHome, exec });
      if (result) applyCanvasDeltaToComposer(result, addr, nextCx, { shared, setShared, targetKey, notify });
    } catch (error) {
      notify?.({ level: 'error', title: 'Canvas Studio', body: String(error?.message || error) });
    }
  };
  if (cx?.spawn) cx.spawn(run);
  else return run(cx);
};
