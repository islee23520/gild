import { CanvasHttpError, createCanvasEventBus, createCanvasStore } from './canvas-store.mjs';
import { normalizeCanvasSelectionContext } from './voice-protocol.mjs';
export { createCanvasEventBus };

const decodeSegment = (seg) => {
  try {
    return decodeURIComponent(String(seg || ''));
  } catch {
    throw new CanvasHttpError(422, 'INVALID_ID', 'Malformed URI segment');
  }
};

const parseCanvasId = (rawSeg) => {
  const id = decodeSegment(rawSeg).trim();
  if (!id || id.includes('/') || id.includes('\\') || id.includes('..') || id.includes('\0')) {
    throw new CanvasHttpError(422, 'INVALID_ID', 'Invalid canvas identifier');
  }
  return id;
};

const readJsonOrEmpty = async (req, readBodyJson) => {
  try {
    const body = await readBodyJson(req);
    return body && typeof body === 'object' ? body : {};
  } catch (err) {
    throw new CanvasHttpError(400, 'INVALID_JSON', String(err?.message || 'Invalid JSON body'));
  }
};

const resolveCwdParam = (body, url) => {
  const fromBody = typeof body?.cwd === 'string' ? body.cwd.trim() : '';
  if (fromBody) return fromBody;
  return String(url.searchParams.get('cwd') || '').trim();
};

const MAX_DELTA_FORMATTED_LEN = 240;
const MAX_DELTA_SUMMARY_LEN = 160;
const MAX_DELTA_IDS = 64;
const DELTA_ALLOWED_KEYS = ['addedNodes', 'modifiedNodes', 'removedNodes', 'addedEdges', 'removedEdges'];

const cleanSingleLine = (val) => String(val ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();

const parseSafeRev = (val) => (typeof val === 'number' && Number.isSafeInteger(val) && val >= 0 ? val : null);

const boundText = (text, maxLen) => (
  text.length <= maxLen ? text : `${text.slice(0, Math.max(0, maxLen - 3))}...`
);

const sanitizeDelta = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let hasAny = false;
  for (const key of DELTA_ALLOWED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const val = raw[key];
    if (Array.isArray(val)) {
      out[key] = val.slice(0, MAX_DELTA_IDS).map((item) => boundText(cleanSingleLine(item), 80)).filter(Boolean);
      hasAny = true;
    } else if (typeof val === 'number' && Number.isSafeInteger(val) && val >= 0) {
      out[key] = Math.min(val, MAX_DELTA_IDS);
      hasAny = true;
    }
  }
  return hasAny ? out : null;
};

const countDeltaField = (val) => {
  if (Array.isArray(val)) return val.length;
  return typeof val === 'number' && Number.isSafeInteger(val) && val > 0 ? val : 0;
};

const formatCanvasDeltaCounts = (delta) => {
  if (!delta || typeof delta !== 'object') return '';
  const parts = [];
  const addN = countDeltaField(delta.addedNodes);
  const modN = countDeltaField(delta.modifiedNodes);
  const remN = countDeltaField(delta.removedNodes);
  const addE = countDeltaField(delta.addedEdges);
  const remE = countDeltaField(delta.removedEdges);
  if (addN) parts.push(`+${addN} nodes`);
  if (modN) parts.push(`~${modN} nodes`);
  if (remN) parts.push(`-${remN} nodes`);
  if (addE) parts.push(`+${addE} edges`);
  if (remE) parts.push(`-${remE} edges`);
  return parts.join(', ');
};

export const buildCanvasDeltaEvent = ({
  canvasId = 'canvas',
  baseRev = null,
  rev = null,
  patch = null,
  delta = null,
  source = 'ui',
  summary = '',
} = {}) => {
  const cid = boundText(cleanSingleLine(canvasId || 'canvas') || 'canvas', 64);
  const normRev = parseSafeRev(rev);
  const normBaseRev = parseSafeRev(baseRev);
  const normDelta = sanitizeDelta(delta);
  const normPatch = Array.isArray(patch) ? patch : null;
  const cleanSource = boundText(cleanSingleLine(source || 'ui') || 'ui', 32);
  const rawSummary = cleanSingleLine(summary);
  const cleanSummary = boundText(rawSummary.startsWith('[Canvas Delta]') ? '' : rawSummary, MAX_DELTA_SUMMARY_LEN);
  const revToken = normRev !== null ? String(normRev) : '?';
  const counts = formatCanvasDeltaCounts(normDelta);
  let line = `[Canvas Delta] ${cid} rev=${revToken}`;
  if (counts) line += ` (${counts})`;
  if (cleanSummary) line += ` — ${cleanSummary}`;
  return {
    type: 'canvas.delta',
    canvasId: cid,
    baseRev: normBaseRev,
    rev: normRev,
    patch: normPatch,
    delta: normDelta,
    source: cleanSource,
    summary: cleanSummary,
    formatted: boundText(line, MAX_DELTA_FORMATTED_LEN),
    at: new Date().toISOString(),
  };
};

export const createCanvasRouteHandler = ({
  store = null,
  events = null,
  allowedRoots = null,
  cliPath = '',
  defaultCwd = process.cwd(),
} = {}) => {
  const canvasStore = store || createCanvasStore({ cliPath, allowedRoots, defaultCwd, eventBus: events });
  const bus = events || canvasStore.events;

  return async ({ req, res, url, pathname, readBodyJson, sendJson }) => {
    if (pathname !== '/api/canvas' && !pathname.startsWith('/api/canvas/')) return false;

    const respondError = (err) => {
      if (err instanceof CanvasHttpError) {
        sendJson(res, err.status, { ok: false, code: err.code, error: err.message }, req);
      } else {
        sendJson(res, 500, { ok: false, code: 'CANVAS_ERROR', error: String(err?.message || err) }, req);
      }
      return true;
    };

    try {
      const method = String(req.method || 'GET').toUpperCase();

      if (pathname === '/api/canvas' && method === 'POST') {
        const body = await readJsonOrEmpty(req, readBodyJson);
        const out = await canvasStore.create({
          id: body.id,
          title: body.title || '',
          template: body.template || 'default',
          nodes: body.nodes ?? null,
          edges: body.edges ?? null,
          cwd: resolveCwdParam(body, url),
        });
        sendJson(res, 201, { ok: true, canvas: out.canvas }, req);
        return true;
      }

      if (pathname === '/api/canvas/list' && method === 'GET') {
        const out = await canvasStore.list({ cwd: String(url.searchParams.get('cwd') || '').trim() });
        sendJson(res, 200, { ok: true, items: out.items || [] }, req);
        return true;
      }

      if (pathname === '/api/canvas/selection' && method === 'GET') {
        const cwd = String(url.searchParams.get('cwd') || '').trim();
        const sessionId = String(url.searchParams.get('sessionId') || url.searchParams.get('session') || '').trim();
        const canvasId = String(url.searchParams.get('canvasId') || url.searchParams.get('id') || '').trim();
        sendJson(res, 200, { ok: true, selection: bus?.getSelection?.({ cwd, sessionId, canvasId }) || null }, req);
        return true;
      }

      if (pathname === '/api/canvas/selection' && method === 'POST') {
        const body = await readJsonOrEmpty(req, readBodyJson);
        const rawCwd = resolveCwdParam(body, url);
        const sessionId = String(body.sessionId || body.session || url.searchParams.get('sessionId') || '').trim().slice(0, 64);
        const sel = normalizeCanvasSelectionContext({ ...body, cwd: rawCwd });
        if (!sel) {
          throw new CanvasHttpError(422, 'INVALID_ID', 'Valid canvasId is required for selection');
        }
        const stored = bus?.setSelection?.(sel, { cwd: sel.cwd, sessionId }) || sel;
        bus?.emit?.({ type: 'canvas.selection', canvasId: sel.canvasId, cwd: stored.cwd || sel.cwd || '', sessionId, selection: stored });
        sendJson(res, 200, { ok: true, selection: stored }, req);
        return true;
      }

      const rest = pathname.slice('/api/canvas/'.length);
      const parts = rest.split('/').filter((s) => s.length > 0);
      if (parts.length === 0) {
        sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Not found' }, req);
        return true;
      }

      const id = parseCanvasId(parts[0]);

      if (parts.length === 1 && method === 'GET') {
        const out = await canvasStore.get({
          id,
          cwd: String(url.searchParams.get('cwd') || '').trim(),
          session: String(url.searchParams.get('session') || '').trim(),
        });
        sendJson(res, 200, {
          ok: true,
          canvas: out.canvas,
          staged: out.staged ?? null,
          stagedPatch: out.staged ?? null,
          runSummary: out.runSummary ?? null,
          pendingApprovals: Array.isArray(out.pendingApprovals) ? out.pendingApprovals : [],
        }, req);
        return true;
      }

      if (parts.length === 2 && parts[1] === 'patch' && method === 'POST') {
        const body = await readJsonOrEmpty(req, readBodyJson);
        const ops = body.patch ?? body.ops;
        const out = await canvasStore.patch({
          id,
          baseRev: body.baseRev,
          patch: ops,
          stageOnly: Boolean(body.stageOnly),
          source: body.source || 'ui',
          sessionId: body.sessionId || 'default',
          summary: body.summary || '',
          cwd: resolveCwdParam(body, url),
        });
        if (out.stageOnly) {
          bus?.emit({
            type: 'canvas.staged',
            canvasId: id,
            rev: out.canvas?.rev,
            staged: out.staged || null,
            delta: out.delta || null,
            source: out.staged?.source || body.source || 'ui',
            sessionId: out.staged?.sessionId || body.sessionId || 'default',
          });
        } else {
          bus?.emit(buildCanvasDeltaEvent({
            canvasId: id,
            baseRev: body.baseRev,
            rev: out.canvas?.rev,
            patch: ops,
            delta: out.delta || null,
            source: body.source || 'ui',
            summary: body.summary || '',
          }));
        }
        const { cwd: _dropCwd, ...payload } = out;
        sendJson(res, 200, { ok: true, ...payload }, req);
        return true;
      }

      if (parts.length === 3 && parts[1] === 'staged' && parts[2] === 'resolve' && method === 'POST') {
        const body = await readJsonOrEmpty(req, readBodyJson);
        const out = await canvasStore.resolveStaged({
          id,
          stagedId: body.stagedId,
          action: body.action,
          sessionId: body.sessionId || 'default',
          cwd: resolveCwdParam(body, url),
        });
        if (String(body.action || '').trim().toLowerCase() === 'confirm') {
          const evt = buildCanvasDeltaEvent({
            canvasId: id,
            baseRev: out.resolved?.baseRev ?? null,
            rev: out.canvas?.rev,
            patch: out.resolved?.patch ?? null,
            delta: out.delta || null,
            source: 'staged',
            summary: out.resolved?.summary || body.summary || '',
          });
          if (out.resolved !== undefined) evt.resolved = out.resolved;
          bus?.emit(evt);
        }
        const { cwd: _dropCwd, ...payload } = out;
        sendJson(res, 200, { ok: true, ...payload }, req);
        return true;
      }

      if (parts.length === 2 && (parts[1] === 'undo' || parts[1] === 'redo') && method === 'POST') {
        const body = await readJsonOrEmpty(req, readBodyJson);
        const out = parts[1] === 'undo'
          ? await canvasStore.undo({ id, cwd: resolveCwdParam(body, url) })
          : await canvasStore.redo({ id, cwd: resolveCwdParam(body, url) });
        bus?.emit(buildCanvasDeltaEvent({
          canvasId: id,
          baseRev: null,
          rev: out.canvas?.rev,
          patch: null,
          delta: out.delta || null,
          source: parts[1],
          summary: body.summary || '',
        }));
        const { cwd: _dropCwd, ...payload } = out;
        sendJson(res, 200, { ok: true, ...payload }, req);
        return true;
      }

      if (parts.length === 2 && parts[1] === 'send-to-chat' && method === 'POST') {
        const body = await readJsonOrEmpty(req, readBodyJson);
        const evt = buildCanvasDeltaEvent({
          canvasId: id,
          baseRev: body.baseRev,
          rev: body.rev,
          patch: null,
          delta: body.delta,
          source: 'chat-handoff',
          summary: body.summary,
        });
        bus?.emit(evt);
        sendJson(res, 200, {
          ok: true,
          canvasId: id,
          summary: evt.summary || evt.formatted,
          formatted: evt.formatted,
          delta: evt.delta,
        }, req);
        return true;
      }

      if (parts.length === 2 && parts[1] === 'compile' && method === 'POST') {
        const body = await readJsonOrEmpty(req, readBodyJson);
        const out = await canvasStore.compile({
          id,
          pureDag: Boolean(body.pureDag),
          cwd: resolveCwdParam(body, url),
        });
        const { cwd: _dropCwd, ...payload } = out;
        sendJson(res, 200, { ok: true, ...payload }, req);
        return true;
      }

      if (parts.length === 2 && parts[1] === 'run' && method === 'POST') {
        const body = await readJsonOrEmpty(req, readBodyJson);
        const out = await canvasStore.run({
          id,
          dryRun: Boolean(body.dryRun),
          timeout: body.timeout ?? 300,
          cwd: resolveCwdParam(body, url),
        });
        const { cwd: _dropCwd, ...payload } = out;
        bus?.emit({
          type: 'canvas.run_update',
          canvasId: id,
          dryRun: Boolean(body.dryRun),
          run: payload,
          overlay: payload.overlay || {},
        });
        sendJson(res, 200, { ok: true, ...payload }, req);
        return true;
      }

      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Not found' }, req);
      return true;
    } catch (err) {
      return respondError(err);
    }
  };
};
