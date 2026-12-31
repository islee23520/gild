import { CanvasHttpError, createCanvasEventBus, createCanvasStore } from './canvas-store.mjs';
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
          bus?.emit({
            type: 'canvas.delta',
            canvasId: id,
            baseRev: body.baseRev,
            rev: out.canvas?.rev,
            patch: ops,
            delta: out.delta || null,
            source: body.source || 'ui',
            summary: body.summary || '',
          });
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
          bus?.emit({
            type: 'canvas.delta',
            canvasId: id,
            rev: out.canvas?.rev,
            delta: out.delta || null,
            resolved: out.resolved || null,
            source: 'staged',
          });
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
        bus?.emit({
          type: 'canvas.delta',
          canvasId: id,
          rev: out.canvas?.rev,
          delta: out.delta || null,
          source: parts[1],
        });
        const { cwd: _dropCwd, ...payload } = out;
        sendJson(res, 200, { ok: true, ...payload }, req);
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
