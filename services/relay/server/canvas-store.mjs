import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TIMEOUT_MS = 30_000;

export class CanvasHttpError extends Error {
  constructor(status, code, message, details = null) {
    super(String(message || code || 'Canvas error'));
    this.name = 'CanvasHttpError';
    this.status = Number(status) || 500;
    this.code = String(code || 'CANVAS_ERROR');
    if (details !== null) this.details = details;
  }
}

export const mapCliErrorToStatus = (code) => {
  const c = String(code || '').trim().toUpperCase();
  if (
    c === 'REV_CONFLICT' ||
    c === 'STALE_STAGED_PATCH' ||
    c === 'SESSION_MISMATCH' ||
    c === 'ALREADY_EXISTS' ||
    c === 'ALREADY_RESOLVED' ||
    c === 'APPROVAL_PENDING' ||
    c === 'APPROVAL_DENIED' ||
    c === 'APPROVAL_EXPIRED' ||
    c === 'LOCK_TIMEOUT'
  ) {
    return 409;
  }
  if (c === 'INVALID_SIGNATURE') return 401;
  if (
    c === 'PATCH_TEST_FAILED' ||
    c === 'PORT_TYPE_MISMATCH' ||
    c === 'CYCLE_DETECTED' ||
    c === 'UNSUPPORTED_IN_PHASE' ||
    c === 'INVALID_JSON' ||
    c.startsWith('INVALID_') ||
    c.startsWith('PATCH_')
  ) {
    return 422;
  }
  if (c === 'NOT_FOUND' || c === 'CONTINUATION_NOT_FOUND' || c === 'CHALLENGE_NOT_FOUND' || c === 'CREDENTIAL_NOT_FOUND') return 404;
  if (c === 'FORBIDDEN' || c === 'SELF_REVIEW_FORBIDDEN' || c === 'BIOMETRIC_HARDWARE_REQUIRED' || c === 'ASSURANCE_INSUFFICIENT') return 403;
  if (c === 'CLI_NOT_FOUND' || c === 'CLI_ERROR' || c === 'CLI_TIMEOUT') return 500;
  return 400;
};

export const resolveCanvasCliPath = (explicitPath = '') => {
  const home = os.homedir();
  const candidates = [
    explicitPath,
    process.env.GILD_CANVAS_CLI_PY,
    path.resolve(HERE, '../../../agent/plugins/omo-native/scripts/canvas_cli.py'),
    path.join(home, '.gild-agent/plugins/omo-native/scripts/canvas_cli.py'),
    path.join(home, '.gemini/config/plugins/omo-native/scripts/canvas_cli.py'),
  ].filter((p) => typeof p === 'string' && p.trim().length > 0);

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate.trim());
    try {
      if (fs.statSync(resolved).isFile()) return resolved;
    } catch {}
  }
  throw new CanvasHttpError(500, 'CLI_NOT_FOUND', 'canvas_cli.py not found');
};

const normalizeAllowedRoots = (allowedRoots) => {
  let list = [];
  if (Array.isArray(allowedRoots)) {
    list = allowedRoots;
  } else if (typeof allowedRoots === 'string' && allowedRoots.trim()) {
    list = allowedRoots.split(path.delimiter);
  } else if (typeof process.env.GILD_CANVAS_ALLOWED_ROOTS === 'string' && process.env.GILD_CANVAS_ALLOWED_ROOTS.trim()) {
    list = process.env.GILD_CANVAS_ALLOWED_ROOTS.split(path.delimiter);
  }
  const out = [];
  for (const raw of list) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const abs = path.resolve(s);
    try {
      out.push(fs.realpathSync(abs));
    } catch {
      out.push(abs);
    }
  }
  return out;
};

const isWithinRoot = (targetPath, rootPath) => {
  if (targetPath === rootPath) return true;
  const prefix = rootPath.endsWith(path.sep) ? rootPath : `${rootPath}${path.sep}`;
  return targetPath.startsWith(prefix);
};

export const validateWorkspaceCwd = (rawCwd, { allowedRoots = null, defaultCwd = process.cwd() } = {}) => {
  const input = String(rawCwd ?? '').trim();
  const candidate = input || String(defaultCwd || process.cwd());
  if (candidate.includes('\0')) {
    throw new CanvasHttpError(403, 'FORBIDDEN', 'Invalid null byte in workspace path');
  }
  const segments = candidate.split(/[\\/]+/);
  if (segments.includes('..')) {
    throw new CanvasHttpError(403, 'FORBIDDEN', 'Path traversal rejected');
  }
  const abs = path.resolve(candidate);
  const roots = normalizeAllowedRoots(allowedRoots);

  let real;
  try {
    real = fs.realpathSync(abs);
  } catch (err) {
    if (roots.length > 0 && !roots.some((r) => isWithinRoot(abs, r))) {
      throw new CanvasHttpError(403, 'FORBIDDEN', 'Workspace path outside allowed roots');
    }
    throw new CanvasHttpError(404, 'NOT_FOUND', `Workspace directory not found: ${err?.code || 'ENOENT'}`);
  }

  let st;
  try {
    st = fs.statSync(real);
  } catch {
    throw new CanvasHttpError(404, 'NOT_FOUND', 'Workspace directory not accessible');
  }
  if (!st.isDirectory()) {
    throw new CanvasHttpError(422, 'INVALID_CWD', 'Workspace path must be a directory');
  }

  if (roots.length > 0 && !roots.some((r) => isWithinRoot(real, r))) {
    throw new CanvasHttpError(403, 'FORBIDDEN', 'Workspace path escapes allowed roots');
  }
  return real;
};

export const createCanvasEventBus = () => {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  const selections = new Map();
  const normScopeCwd = (raw) => {
    const s = String(raw || '').trim();
    if (!s) return '';
    try { return fs.realpathSync(path.resolve(s)); } catch { return path.resolve(s); }
  };
  const emit = (evt) => {
    const payload = { ...(evt && typeof evt === 'object' ? evt : {}), ts: Number(evt?.ts) || Date.now() };
    emitter.emit('canvas', payload);
    return payload;
  };
  const subscribe = (fn) => {
    if (typeof fn !== 'function') return () => {};
    const wrapped = (evt) => {
      try { fn(evt); } catch {}
    };
    emitter.on('canvas', wrapped);
    return () => { emitter.off('canvas', wrapped); };
  };
  const setSelection = (sel, { cwd = '', sessionId = '' } = {}) => {
    if (!sel || typeof sel !== 'object') return null;
    const normCwd = normScopeCwd(cwd || sel.cwd);
    const sid = String(sessionId || '').trim();
    const record = { ...sel, ...(normCwd ? { cwd: normCwd } : {}), ...(sid ? { sessionId: sid } : {}) };
    if (sid) {
      selections.set(`sid:${sid}`, record);
    } else if (normCwd) {
      selections.set(`cwd:${normCwd}`, record);
      if (sel.canvasId) selections.set(`cwd:${normCwd}|cid:${sel.canvasId}`, record);
    } else if (sel.canvasId) {
      selections.set(`cid:${sel.canvasId}`, record);
    }
    while (selections.size > 128) selections.delete(selections.keys().next().value);
    return { ...record };
  };
  const matchesScope = (rec, { normCwd, sid, cid }) => {
    if (!rec) return false;
    if (rec.sessionId && rec.sessionId !== sid) return false;
    if (normCwd && rec.cwd && rec.cwd !== normCwd) return false;
    if (normCwd && !rec.cwd && !sid) return false;
    if (cid && rec.canvasId && rec.canvasId !== cid) return false;
    return true;
  };
  const getSelection = ({ cwd = '', sessionId = '', canvasId = '' } = {}) => {
    const sid = String(sessionId || '').trim();
    const normCwd = normScopeCwd(cwd);
    const cid = String(canvasId || '').trim();
    const candidates = [];
    if (sid) candidates.push(selections.get(`sid:${sid}`));
    if (normCwd && cid) candidates.push(selections.get(`cwd:${normCwd}|cid:${cid}`));
    if (normCwd) candidates.push(selections.get(`cwd:${normCwd}`));
    if (!normCwd && !sid && cid) candidates.push(selections.get(`cid:${cid}`));
    for (const rec of candidates) {
      if (matchesScope(rec, { normCwd, sid, cid })) return { ...rec };
    }
    return null;
  };
  return { emit, subscribe, setSelection, getSelection };
};

export const createCanvasStore = ({
  cliPath = '',
  allowedRoots = null,
  defaultCwd = process.cwd(),
  eventBus = null,
  pythonBin = process.env.GILD_PYTHON_BIN || 'python3',
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) => {
  const events = eventBus || createCanvasEventBus();

  const execCli = (args, { cwd = '', stdinText = null, timeout = timeoutMs } = {}) => {
    const validCwd = validateWorkspaceCwd(cwd, { allowedRoots, defaultCwd });
    const cli = resolveCanvasCliPath(cliPath);
    const argv = ['-I', '-B', cli, ...args, '--cwd', validCwd, '--json'];

    return new Promise((resolve, reject) => {
      const child = spawn(pythonBin, argv, {
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const outChunks = [];
      const errChunks = [];
      let settled = false;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(val);
      };
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        done(reject, new CanvasHttpError(500, 'CLI_TIMEOUT', `canvas_cli.py timed out after ${timeout}ms`));
      }, Math.max(1000, Number(timeout) || DEFAULT_TIMEOUT_MS));
      timer.unref?.();

      child.stdout.on('data', (c) => outChunks.push(c));
      child.stderr.on('data', (c) => errChunks.push(c));
      child.on('error', (err) => {
        done(reject, new CanvasHttpError(500, 'CLI_ERROR', `Failed to invoke canvas_cli.py: ${err.message}`));
      });
      child.on('close', (code) => {
        const stdout = Buffer.concat(outChunks).toString('utf8').trim();
        const stderr = Buffer.concat(errChunks).toString('utf8').trim();
        let parsed = null;
        if (stdout) {
          try { parsed = JSON.parse(stdout); } catch {}
        }
        if (parsed && typeof parsed === 'object') {
          if (parsed.ok === false) {
            const errCode = String(parsed.code || 'CLI_ERROR');
            return done(reject, new CanvasHttpError(mapCliErrorToStatus(errCode), errCode, parsed.error || errCode));
          }
          if (code === 0) {
            return done(resolve, { result: parsed, cwd: validCwd });
          }
        }
        done(reject, new CanvasHttpError(500, 'CLI_ERROR', stderr || stdout || `canvas_cli.py exited with code ${code}`));
      });

      if (stdinText !== null && stdinText !== undefined) {
        child.stdin.end(String(stdinText), 'utf8');
      } else {
        child.stdin.end();
      }
    });
  };

  const list = async ({ cwd = '' } = {}) => {
    const { result, cwd: validCwd } = await execCli(['list'], { cwd });
    return { ...result, cwd: validCwd };
  };

  const get = async ({ id, cwd = '', session = '' } = {}) => {
    const args = ['show', String(id || '')];
    if (session) args.push('--session', String(session));
    const { result, cwd: validCwd } = await execCli(args, { cwd });
    return { ...result, cwd: validCwd };
  };

  const create = async ({ id, title = '', template = 'default', nodes = null, edges = null, cwd = '' } = {}) => {
    const cid = String(id || '').trim();
    if (!cid) throw new CanvasHttpError(422, 'INVALID_ID', 'Canvas id is required');
    const args = ['create', cid, '--template', String(template || 'default')];
    if (title) args.push('--title', String(title));
    if (nodes !== null && nodes !== undefined) args.push('--nodes-json', JSON.stringify(nodes));
    if (edges !== null && edges !== undefined) args.push('--edges-json', JSON.stringify(edges));
    const { result, cwd: validCwd } = await execCli(args, { cwd });
    return { ...result, cwd: validCwd };
  };

  const patch = async ({
    id,
    baseRev,
    patch: ops,
    stageOnly = false,
    source = 'ui',
    sessionId = 'default',
    summary = '',
    cwd = '',
  } = {}) => {
    if (!Number.isInteger(baseRev)) {
      throw new CanvasHttpError(422, 'INVALID_SCHEMA', 'baseRev must be an integer');
    }
    if (!Array.isArray(ops)) {
      throw new CanvasHttpError(422, 'INVALID_SCHEMA', 'patch must be an array of RFC 6902 ops');
    }
    const effSource = String(source || 'ui').trim().toLowerCase();
    if (!['ui', 'voice', 'mcp', 'cli'].includes(effSource)) {
      throw new CanvasHttpError(422, 'INVALID_SCHEMA', `Unsupported patch source: ${effSource}`);
    }
    const args = [
      'patch',
      String(id || ''),
      '--base-rev',
      String(baseRev),
      '--stdin',
      '--source',
      effSource,
      '--session',
      String(sessionId || 'default'),
    ];
    if (stageOnly) args.push('--stage-only');
    if (summary) args.push('--summary', String(summary));
    const { result, cwd: validCwd } = await execCli(args, { cwd, stdinText: JSON.stringify(ops) });
    return { ...result, cwd: validCwd };
  };

  const resolveStaged = async ({ id, stagedId, action, sessionId = 'default', cwd = '' } = {}) => {
    const sid = String(stagedId || '').trim();
    const act = String(action || '').trim().toLowerCase();
    if (!sid) throw new CanvasHttpError(422, 'INVALID_SCHEMA', 'stagedId is required');
    if (act !== 'confirm' && act !== 'cancel') {
      throw new CanvasHttpError(422, 'INVALID_SCHEMA', 'action must be confirm or cancel');
    }
    const args = [
      'staged-resolve',
      String(id || ''),
      '--staged-id',
      sid,
      '--action',
      act,
      '--session',
      String(sessionId || 'default'),
    ];
    const { result, cwd: validCwd } = await execCli(args, { cwd });
    return { ...result, cwd: validCwd };
  };

  const undo = async ({ id, cwd = '' } = {}) => {
    const { result, cwd: validCwd } = await execCli(['undo', String(id || '')], { cwd });
    return { ...result, cwd: validCwd };
  };

  const redo = async ({ id, cwd = '' } = {}) => {
    const { result, cwd: validCwd } = await execCli(['redo', String(id || '')], { cwd });
    return { ...result, cwd: validCwd };
  };

  const compile = async ({ id, pureDag = false, cwd = '' } = {}) => {
    const args = ['compile', String(id || '')];
    if (pureDag) args.push('--pure-dag');
    const { result, cwd: validCwd } = await execCli(args, { cwd });
    return { ...result, cwd: validCwd };
  };

  const run = async ({ id, dryRun = false, timeout = 300, initiator = '', cwd = '' } = {}) => {
    const sec = Number.isFinite(Number(timeout)) ? Math.max(1, Math.min(570, Math.floor(Number(timeout)))) : 300;
    const args = ['run', String(id || ''), '--timeout', String(sec)];
    if (dryRun) args.push('--dry-run');
    const cleanInit = String(initiator || '').replace(/[\x00-\x1f\x7f]+/g, '').trim().slice(0, 128);
    if (cleanInit) args.push(`--initiator=${cleanInit}`);
    const { result, cwd: validCwd } = await execCli(args, { cwd, timeout: Math.max(timeoutMs, (sec + 15) * 1000) });
    return { ...result, cwd: validCwd };
  };

  const resume = async ({ id, timeout = 300, cwd = '' } = {}) => {
    const sec = Number.isFinite(Number(timeout)) ? Math.max(1, Math.min(570, Math.floor(Number(timeout)))) : 300;
    const args = ['resume', String(id || ''), '--timeout', String(sec)];
    const { result, cwd: validCwd } = await execCli(args, { cwd, timeout: Math.max(timeoutMs, (sec + 15) * 1000) });
    return { ...result, cwd: validCwd };
  };

  const approvals = async ({ id, cwd = '' } = {}) => {
    const { result, cwd: validCwd } = await execCli(['approvals', String(id || '')], { cwd });
    return { ...result, cwd: validCwd };
  };

  return {
    events,
    validateCwd: (cwd) => validateWorkspaceCwd(cwd, { allowedRoots, defaultCwd }),
    list,
    get,
    create,
    patch,
    resolveStaged,
    undo,
    redo,
    compile,
    run,
    resume,
    approvals,
  };
};
