import fs from 'node:fs/promises';
import path from 'node:path';
import { detectPendingPrompt } from './prompt-detect.mjs';
import { groupTurnParts, parseScreenTranscript, summarizeWorkBlock } from './transcript.mjs';

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
};

const sendJson = (res, status, data) => {
  res.writeHead(status, { ...CORS_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
};

const readBodyJson = async (req, limit = 16 * 1024 * 1024) => {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
};

const enrichTurns = (turns) =>
  (Array.isArray(turns) ? turns : []).map((tn) => {
    const { work, text } = groupTurnParts(tn);
    return {
      ...tn,
      role: tn.role,
      text,
      at: tn.at || '',
      model: tn.model || '',
      media: Array.isArray(tn.media) ? tn.media : [],
      work,
      workSummary: summarizeWorkBlock(work),
    };
  });

export const createRouter = ({ bridge, dataDir, authToken = '' }) => {
  const prefsPath = path.join(dataDir, 'prefs.json');

  const loadPrefs = async () => {
    try {
      const parsed = JSON.parse(await fs.readFile(prefsPath, 'utf8'));
      return { theme: 'system', defaultAgent: null, verbose: true, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err instanceof SyntaxError)) return { theme: 'system', defaultAgent: null, verbose: true };
      throw err;
    }
  };

  const savePrefs = async (patch) => {
    const next = { ...(await loadPrefs()), ...patch };
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(prefsPath, JSON.stringify(next, null, 2), 'utf8');
    return next;
  };

  const checkAuth = (req, url) => {
    if (!authToken) return true;
    const hdr = String(req.headers.authorization || '');
    return hdr === `Bearer ${authToken}` || url.searchParams.get('token') === authToken;
  };

  const resolveTerminal = async (address) => {
    const list = await bridge.listTerminals();
    return list.find((x) => x.address === address) || { address, provider: 'generic', status: null, cwd: '', fgPid: 0, createdMs: 0, workspace: '' };
  };

  return async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      return res.end();
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;

    if (p === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, version: '0.0.2', authRequired: Boolean(authToken), authorized: checkAuth(req, url) });
    }

    if (!p.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });
    if (!checkAuth(req, url)) return sendJson(res, 401, { error: 'Unauthorized' });

    try {
      if (p === '/api/state' && req.method === 'GET') {
        const [machines, terminals, prefs] = await Promise.all([bridge.listMachines(), bridge.listTerminals(), loadPrefs()]);
        const dori = await bridge.getDori(machines);
        const agents = terminals.filter((t) => t.isAgent);
        const rootAgents = agents.filter((t) => !t.isSubAgent);
        const blocked = agents.filter((t) => t.status === 'blocked');
        return sendJson(res, 200, { version: '0.0.2', machines, terminals, agents, rootAgents, blocked, dori, prefs, ts: Date.now() });
      }

      if (p === '/api/chat' && req.method === 'GET') {
        const address = String(url.searchParams.get('address') || '').trim();
        if (!address) return sendJson(res, 400, { error: 'address required' });
        if (address.startsWith('dori://')) {
          const dori = await bridge.getDori(await bridge.listMachines());
          const feed = await bridge.fetchDoriFeed(dori);
          return sendJson(res, 200, {
            terminal: { address, name: dori?.label || 'Direct Bot', isDori: true, isAgent: true, status: feed.waiting ? 'working' : 'idle', machine: dori?.machine || null },
            dori,
            turns: enrichTurns(feed.turns),
            threads: feed.threads,
            waiting: feed.waiting,
            usingNative: true,
            rawScreen: '',
            pendingPrompt: null,
            ts: Date.now(),
          });
        }
        const tm = await resolveTerminal(address);
        const [rawScreen, native] = await Promise.all([bridge.readScreen(address, 140), bridge.probeNative(tm)]);
        const usingNative = Boolean(native?.turns?.length);
        const turns = enrichTurns(usingNative ? native.turns : parseScreenTranscript(rawScreen));
        const pendingPrompt = detectPendingPrompt({ status: tm.status, nativePrompt: native?.pendingPrompt, rawScreen });
        return sendJson(res, 200, { terminal: tm, native, turns, usingNative, rawScreen, pendingPrompt, ts: Date.now() });
      }

      if (p === '/api/git' && req.method === 'GET') {
        const address = String(url.searchParams.get('address') || '').trim();
        const scope = url.searchParams.get('scope') === 'current' ? 'current' : 'all';
        const remotes = url.searchParams.get('remotes') === '0' ? '0' : '1';
        return sendJson(res, 200, await bridge.probeGit(await resolveTerminal(address), { scope, remotes }));
      }

      if (p === '/api/git/commit' && req.method === 'GET') {
        const address = String(url.searchParams.get('address') || '').trim();
        const sha = String(url.searchParams.get('sha') || '').trim();
        if (!sha) return sendJson(res, 400, { error: 'sha required' });
        return sendJson(res, 200, await bridge.probeGitCommit(await resolveTerminal(address), sha));
      }

      if (p === '/api/dags' && req.method === 'GET') {
        const address = String(url.searchParams.get('address') || '').trim();
        return sendJson(res, 200, await bridge.probeDags(await resolveTerminal(address)));
      }

      if (p === '/api/dags/invalidate' && req.method === 'POST') {
        const body = await readBodyJson(req);
        if (!body.key) return sendJson(res, 400, { error: 'key required' });
        const out = await bridge.invalidateDag(await resolveTerminal(String(body.address || '')), String(body.key), String(body.target || 'failed'));
        return sendJson(res, out?.ok === false ? 502 : 200, out);
      }

      if (p === '/api/diff' && req.method === 'GET') {
        const address = String(url.searchParams.get('address') || '').trim();
        return sendJson(res, 200, await bridge.probeDiff(await resolveTerminal(address)));
      }

      if (p === '/api/files' && req.method === 'GET') {
        const address = String(url.searchParams.get('address') || '').trim();
        const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
        const all = await bridge.probeFiles(await resolveTerminal(address));
        const files = q ? all.filter((f) => String(f).toLowerCase().includes(q)).slice(0, 60) : all.slice(0, 60);
        return sendJson(res, 200, { files });
      }

      if (p === '/api/slash' && req.method === 'GET') {
        const address = String(url.searchParams.get('address') || '').trim();
        return sendJson(res, 200, { commands: await bridge.probeSlash(await resolveTerminal(address)) });
      }

      if (p === '/api/config') {
        if (req.method === 'GET') {
          const address = String(url.searchParams.get('address') || '').trim();
          return sendJson(res, 200, await bridge.readConfig(await resolveTerminal(address)));
        }
        if (req.method === 'POST') {
          const body = await readBodyJson(req);
          if (!body.address || !body.key) return sendJson(res, 400, { error: 'address and key required' });
          const out = await bridge.writeConfig(await resolveTerminal(String(body.address)), body.key, body.value, body.scope || 'user');
          return sendJson(res, out?.ok === false ? 502 : 200, out);
        }
      }

      if (p === '/api/send' && req.method === 'POST') {
        const body = await readBodyJson(req);
        if (!body.address || typeof body.text !== 'string') return sendJson(res, 400, { error: 'address and text required' });
        const addr = String(body.address);
        if (addr.startsWith('dori://')) {
          const dori = await bridge.getDori(await bridge.listMachines());
          const out = await bridge.sendDori(dori, body.text, body.replyTarget || null);
          return sendJson(res, out.ok ? 200 : 502, out);
        }
        const force = body.force === undefined ? true : Boolean(body.force);
        const out = await bridge.sendText(addr, body.text, force);
        return sendJson(res, out.code === 0 ? 200 : 502, { ok: out.code === 0, stdout: out.stdout, stderr: out.stderr });
      }

      if (p === '/api/keys' && req.method === 'POST') {
        const body = await readBodyJson(req);
        if (!body.address || !Array.isArray(body.keys) || body.keys.length === 0) return sendJson(res, 400, { error: 'address and keys required' });
        const out = await bridge.sendKeys(String(body.address), body.keys.map(String));
        return sendJson(res, out.code === 0 ? 200 : 502, { ok: out.code === 0, stdout: out.stdout, stderr: out.stderr });
      }

      if (p === '/api/upload' && req.method === 'POST') {
        const body = await readBodyJson(req);
        if (!body.address || !body.name || !body.dataBase64) return sendJson(res, 400, { error: 'address, name, dataBase64 required' });
        const out = await bridge.putFile(String(body.address), String(body.name), String(body.dataBase64));
        return sendJson(res, out.ok ? 200 : 502, out);
      }

      if (p === '/api/artifact' && req.method === 'GET') {
        const out = await bridge.readArtifact(String(url.searchParams.get('path') || ''), url.searchParams.get('machine') || null);
        return sendJson(res, out.ok ? 200 : 404, out);
      }

      if (p === '/api/image' && req.method === 'GET') {
        const out = await bridge.readImage(String(url.searchParams.get('path') || ''), url.searchParams.get('machine') || null);
        if (!out.ok) return sendJson(res, 404, { error: out.error });
        res.writeHead(200, { ...CORS_HEADERS, 'content-type': out.mime, 'cache-control': 'private, max-age=120' });
        return res.end(out.data);
      }

      if (p === '/api/launch' && req.method === 'POST') {
        const body = await readBodyJson(req);
        const out = await bridge.launchAgent({ machine: body.machine || null, cwd: body.cwd || '', argv: body.argv || null });
        return sendJson(res, out.code === 0 ? 200 : 502, { ok: out.code === 0, stdout: out.stdout, stderr: out.stderr });
      }

      if (p === '/api/prefs') {
        if (req.method === 'GET') return sendJson(res, 200, await loadPrefs());
        if (req.method === 'POST') {
          const body = await readBodyJson(req);
          const patch = {};
          if (['system', 'dark', 'light'].includes(body.theme)) patch.theme = body.theme;
          if ('defaultAgent' in body) patch.defaultAgent = body.defaultAgent;
          if (typeof body.verbose === 'boolean') patch.verbose = body.verbose;
          return sendJson(res, 200, await savePrefs(patch));
        }
      }

      if (p === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { ...CORS_HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        let running = false;
        let timer = null;
        const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
        const emit = async () => {
          if (running || res.writableEnded || res.destroyed || res.writableLength > 65536) return;
          running = true;
          try {
            const terminals = await bridge.listTerminals();
            if (res.writableEnded || res.destroyed) return;
            const blocked = terminals.filter((t) => t.isAgent && t.status === 'blocked').map((t) => ({ address: t.address, name: t.name, workspace: t.workspace }));
            res.write(`data: ${JSON.stringify({ type: 'state', count: terminals.length, blockedCount: blocked.length, blocked, ts: Date.now() })}\n\n`);
          } catch {
            if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify({ type: 'ping', ts: Date.now() })}\n\n`);
          } finally {
            running = false;
          }
        };
        emit();
        timer = setInterval(emit, 3000);
        req.on('close', stop);
        res.on('close', stop);
        res.on('error', stop);
        return undefined;
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 500, { error: String(err?.message || err) });
    }
  };
};
