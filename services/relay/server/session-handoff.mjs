import path from 'node:path';
import { defaultExec } from './hc-bridge.mjs';
import { isInternalInfraTerminal } from './terminal-rules.mjs';

const HC_BIN = process.env.HERDR_HC_BIN || 'hc';
const MACHINE_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_HANDOFF_PROMPT_LEN = 1600;
const MAX_SCREEN_SUMMARY_LEN = 1000;
const MAX_SCREEN_SUMMARY_LINES = 16;

// CSI, OSC, and 2-byte ESC sequences.
const ANSI_ESCAPE_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const CTRL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

export const ALLOWED_HANDOFF_PROVIDERS = new Set(['agy', 'codex', 'claude', 'omo', 'grok', 'gemini']);

export const stripAnsi = (raw) =>
  String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(ANSI_ESCAPE_RE, '')
    .replace(CTRL_CHAR_RE, '');

const parseJsonFromStdout = (raw) => {
  const s = String(raw || '').trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch {}
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try { return JSON.parse(s.slice(first, last + 1)); } catch {}
  }
  return null;
};

const parseSpawnedAddr = (stdout) => {
  const obj = parseJsonFromStdout(stdout);
  if (obj && typeof obj === 'object') {
    const a = String(obj.address || obj.terminal || obj.id || '').trim();
    if (a) return a;
  }
  const m = String(stdout || '').match(/\b([A-Za-z0-9._-]+\/t[a-z0-9]+|t[a-z0-9]+)\b/i);
  return m ? m[1] : '';
};

const normalizeMachineArg = (raw) => {
  if (raw == null) return 'local';
  const s = String(raw).trim();
  if (!s || s === 'local' || s === '__local__') return 'local';
  return MACHINE_NAME_RE.test(s) ? s : '';
};

const isTerminalExited = (t) => {
  if (!t || typeof t !== 'object') return true;
  if (t.exited === true || t.finished_ms != null || t.finishedMs != null) return true;
  const rawStatus = typeof t.status === 'string' ? t.status : (t.status?.state || '');
  return String(rawStatus || '').trim().toLowerCase() === 'exited';
};

const isTerminalDoriInternal = (t) => {
  if (!t || typeof t !== 'object') return true;
  if (t.isDoriInternal === true) return true;
  return isInternalInfraTerminal(t);
};

export const classifyAgentRadar = (
  terminals,
  { nowMs = Date.now(), quietThresholdMin = 5, recentWindowMs = 86_400_000 } = {},
) => {
  const refNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const quietMin = Number.isFinite(Number(quietThresholdMin)) && Number(quietThresholdMin) >= 0
    ? Math.floor(Number(quietThresholdMin))
    : 5;
  const recentWin = Number.isFinite(Number(recentWindowMs)) && Number(recentWindowMs) > 0
    ? Number(recentWindowMs)
    : 86_400_000;

  const buckets = { needs: [], quiet: [], work: [], done: [] };
  const list = Array.isArray(terminals) ? terminals : [];

  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const address = String(t.address || '').trim();
    if (!address || isTerminalExited(t) || isTerminalDoriInternal(t)) continue;

    const rawStatus = typeof t.status === 'string' ? t.status : (t.status?.state || '');
    const status = String(rawStatus || '').trim().toLowerCase();
    const rawLast = Number(t.lastActivityMs || t.updatedMs || t.createdMs || 0);
    const lastActiveMs = Number.isFinite(rawLast) && rawLast > 0 ? rawLast : 0;
    const idleMinutes = lastActiveMs > 0 ? Math.max(0, Math.floor((refNow - lastActiveMs) / 60000)) : 0;

    let kind = '';
    if (status === 'blocked' || status === 'needs_input' || t.waiting === true || Boolean(t.pendingPrompt)) {
      kind = 'needs';
    } else if (status === 'working' && idleMinutes >= quietMin) {
      kind = 'quiet';
    } else if (status === 'working') {
      kind = 'work';
    } else if (status === 'done' || status === 'idle' || !status) {
      if (lastActiveMs === 0 || refNow - lastActiveMs < recentWin) {
        kind = 'done';
      }
    }

    if (!kind) continue;

    buckets[kind].push({
      kind,
      address,
      machine: t.machine ?? null,
      name: String(t.displayName || t.name || address).trim(),
      workspace: String(t.workspace || '').trim(),
      provider: String(t.provider || 'generic').trim().toLowerCase() || 'generic',
      status: status || 'idle',
      title: String(t.sessionTitle || t.title || t.statusTitle || '').trim(),
      cwd: String(t.cwd || '').trim(),
      lastActiveMs,
      idleMinutes,
      waiting: t.waiting === true,
      hasPendingPrompt: Boolean(t.pendingPrompt),
    });
  }

  const byIdleDesc = (a, b) => (b.idleMinutes - a.idleMinutes) || a.address.localeCompare(b.address);
  const byRecentDesc = (a, b) => (b.lastActiveMs - a.lastActiveMs) || a.address.localeCompare(b.address);

  buckets.needs.sort(byIdleDesc);
  buckets.quiet.sort(byIdleDesc);
  buckets.work.sort(byRecentDesc);
  buckets.done.sort(byRecentDesc);

  const items = [...buckets.needs, ...buckets.quiet, ...buckets.work, ...buckets.done];

  return {
    ok: true,
    checkedAt: Math.floor(refNow / 1000),
    quietThresholdMin: quietMin,
    counts: {
      needs: buckets.needs.length,
      quiet: buckets.quiet.length,
      work: buckets.work.length,
      done: buckets.done.length,
    },
    buckets,
    items,
  };
};

export const extractScreenSummary = (rawScreen, { maxLines = MAX_SCREEN_SUMMARY_LINES, maxChars = MAX_SCREEN_SUMMARY_LEN } = {}) => {
  const cleaned = stripAnsi(rawScreen);
  const lines = cleaned
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) return '';
  const tail = lines.slice(-maxLines).join('\n').trim();
  if (tail.length <= maxChars) return tail;
  return tail.slice(tail.length - maxChars).trimStart();
};

export const buildHandoffPrompt = ({ fromAddress = '', workspace = '', summary = '', note = '' } = {}) => {
  const cleanFrom = stripAnsi(fromAddress).replace(/\s+/g, ' ').trim();
  const cleanWs = stripAnsi(workspace).replace(/\s+/g, ' ').trim();
  const cleanNote = stripAnsi(note).trim();
  const cleanSummary = stripAnsi(summary).trim();

  const header = `[Session Handoff] Continue work from ${cleanFrom || 'previous session'}${cleanWs ? ` (workspace: ${cleanWs})` : ''}.`;
  const footer = 'Review the current workspace state and continue from where the previous agent stopped.';
  const noteBlock = cleanNote ? `Note: ${cleanNote}` : '';

  const fixedParts = [header, noteBlock, footer].filter(Boolean);
  if (!cleanSummary) {
    return fixedParts.join('\n\n').slice(0, MAX_HANDOFF_PROMPT_LEN).trim();
  }

  const contextPrefix = 'Recent context:\n';
  const baseOverhead = fixedParts.join('\n\n').length + 2 + contextPrefix.length;
  const availableForSummary = MAX_HANDOFF_PROMPT_LEN - baseOverhead;

  if (availableForSummary <= 0) {
    return fixedParts.join('\n\n').slice(0, MAX_HANDOFF_PROMPT_LEN).trim();
  }

  const boundedSummary = cleanSummary.length > availableForSummary
    ? cleanSummary.slice(cleanSummary.length - availableForSummary).trimStart()
    : cleanSummary;

  const full = [header, noteBlock, `${contextPrefix}${boundedSummary}`, footer].filter(Boolean).join('\n\n');
  return full.length <= MAX_HANDOFF_PROMPT_LEN ? full : full.slice(0, MAX_HANDOFF_PROMPT_LEN).trim();
};

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const createSessionHandoffHandler = ({
  bridge = null,
  execFn = defaultExec,
  promptDelayMs = 0,
  nowFn = Date.now,
} = {}) => {
  const waitMs = Number.isFinite(Number(promptDelayMs)) && Number(promptDelayMs) > 0
    ? Math.floor(Number(promptDelayMs))
    : 0;
  const observedActivity = new Map();

  return async ({ req, res, url, readBodyJson, sendJson }) => {
    const p = url.pathname;

    if (p === '/api/sessions/radar' && req.method === 'GET') {
      const rawQuiet = url.searchParams.get('quietMin');
      const parsedQuiet = rawQuiet != null && rawQuiet !== '' ? Number(rawQuiet) : 5;
      const quietThresholdMin = Number.isFinite(parsedQuiet) && parsedQuiet >= 0
        ? Math.min(1440, Math.floor(parsedQuiet))
        : 5;

      let terminals = [];
      if (bridge?.listTerminals) {
        try {
          const listed = await bridge.listTerminals();
          terminals = Array.isArray(listed) ? listed : [];
        } catch (err) {
          sendJson(res, 502, { ok: false, error: String(err?.message || err || 'failed to list terminals') });
          return true;
        }
      }

      const nowMs = nowFn();
      const seen = new Set();
      const enriched = terminals.map((t) => {
        if (!t || typeof t !== 'object') return t;
        const addr = String(t.address || '').trim();
        if (!addr) return t;
        seen.add(addr);
        const rawStatus = typeof t.status === 'string' ? t.status : (t.status?.state || '');
        const sig = `${String(rawStatus || '').trim().toLowerCase()}|${String(t.statusTitle || t.title || t.sessionTitle || '').trim()}|${Number(t.fgPid || 0)}`;
        const explicitLast = Number(t.lastActivityMs || t.updatedMs || 0);
        if (Number.isFinite(explicitLast) && explicitLast > 0) {
          observedActivity.set(addr, { sig, lastActivityMs: explicitLast });
          return t;
        }
        const prev = observedActivity.get(addr);
        if (!prev || prev.sig !== sig) {
          observedActivity.set(addr, { sig, lastActivityMs: nowMs });
        }
        return { ...t, lastActivityMs: observedActivity.get(addr).lastActivityMs };
      });
      for (const k of observedActivity.keys()) {
        if (!seen.has(k)) observedActivity.delete(k);
      }

      sendJson(res, 200, classifyAgentRadar(enriched, { nowMs, quietThresholdMin }));
      return true;
    }

    if (p === '/api/sessions/handoff' && req.method === 'POST') {
      let b = null;
      try {
        b = await readBodyJson(req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err?.message || 'invalid json body') });
        return true;
      }

      const fromAddress = String(b?.fromAddress || '').trim();
      if (!fromAddress || /^room:\/\//i.test(fromAddress) || /[\r\n\0]/.test(fromAddress)) {
        sendJson(res, 400, { ok: false, error: 'invalid fromAddress' });
        return true;
      }

      const targetProvider = String(b?.targetProvider || '').trim().toLowerCase();
      if (!ALLOWED_HANDOFF_PROVIDERS.has(targetProvider)) {
        sendJson(res, 400, { ok: false, error: `unsupported targetProvider: ${targetProvider || 'empty'}` });
        return true;
      }

      const targetMachine = normalizeMachineArg(b?.targetMachine);
      if (!targetMachine) {
        sendJson(res, 400, { ok: false, error: 'invalid targetMachine' });
        return true;
      }

      const note = String(b?.note || '').trim();
      const cleanNote = stripAnsi(note).trim();
      const remoteMachine = targetMachine === 'local' ? null : targetMachine;

      let cwd = '';
      let explicitWorkspace = '';
      let workspace = '';
      if (bridge?.listTerminals) {
        let list;
        try {
          list = await bridge.listTerminals();
        } catch (err) {
          sendJson(res, 502, {
            ok: false,
            error: `failed to inspect source session: ${String(err?.message || err)}`,
          });
          return true;
        }
        const meta = Array.isArray(list) ? list.find((item) => item?.address === fromAddress) : null;
        if (!meta) {
          sendJson(res, 404, {
            ok: false,
            fromAddress,
            error: `source session not found: ${fromAddress}`,
          });
          return true;
        }
        cwd = stripAnsi(meta.cwd || '').trim();
        explicitWorkspace = stripAnsi(meta.workspace || (cwd ? path.basename(cwd.replace(/[\\/]+$/, '')) : '')).trim();
        workspace = explicitWorkspace || stripAnsi(meta.name || '').trim();
      }

      let summary = '';
      if (bridge?.readScreen) {
        try {
          const rawScreen = await bridge.readScreen(fromAddress, 80);
          summary = extractScreenSummary(rawScreen);
        } catch (err) {
          sendJson(res, 502, {
            ok: false,
            fromAddress,
            error: `failed to read source session screen: ${String(err?.message || err)}`,
          });
          return true;
        }
        if (!summary && !explicitWorkspace && !cwd && !cleanNote) {
          sendJson(res, 422, {
            ok: false,
            fromAddress,
            error: 'source session has no readable screen, workspace, or note context to hand off',
          });
          return true;
        }
      }

      let ok = false;
      let toAddress = '';
      let stderr = '';
      if (bridge?.launchAgent) {
        const out = await bridge.launchAgent({ machine: remoteMachine, cwd, argv: [targetProvider] }).catch((err) => ({
          code: 1,
          stderr: String(err?.message || err),
        }));
        ok = out?.code === 0;
        toAddress = String(out?.address || '').trim();
        stderr = String(out?.stderr || '').trim();
      } else {
        const hcArgs = [
          'run', '--bg', '--name', `handoff-${targetProvider}`, '--json',
          ...(remoteMachine ? ['--on', remoteMachine] : []),
          ...(cwd ? ['--cwd', cwd] : []),
          '--', targetProvider,
        ];
        const out = await execFn(HC_BIN, hcArgs, { timeout: 15_000 }).catch((err) => ({
          code: 1,
          stdout: '',
          stderr: String(err?.message || err),
        }));
        ok = out?.code === 0;
        toAddress = parseSpawnedAddr(out?.stdout);
        stderr = String(out?.stderr || '').trim();
      }

      if (!ok || !toAddress) {
        sendJson(res, 502, {
          ok: false,
          fromAddress,
          targetProvider,
          targetMachine,
          error: stderr || 'failed to launch handoff session',
        });
        return true;
      }

      const prompt = buildHandoffPrompt({ fromAddress, workspace, summary, note });
      let promptSent = false;
      let promptError = '';
      if (waitMs > 0) await sleepMs(waitMs);
      try {
        if (bridge?.sendText) {
          const sent = await bridge.sendText(toAddress, prompt);
          promptSent = sent === undefined || sent === true || sent?.code === 0 || sent?.ok === true;
          if (!promptSent) {
            promptError = String(sent?.stderr || sent?.error || 'failed to deliver handoff prompt').trim();
          }
        } else {
          const sent = await execFn(HC_BIN, ['send', '--force', toAddress, prompt], { timeout: 10_000 });
          promptSent = sent?.code === 0;
          if (!promptSent) {
            promptError = String(sent?.stderr || sent?.stdout || 'failed to deliver handoff prompt').trim();
          }
        }
      } catch (err) {
        promptSent = false;
        promptError = String(err?.message || err || 'failed to deliver handoff prompt').trim();
      }

      sendJson(res, 200, {
        ok: true,
        fromAddress,
        toAddress,
        targetProvider,
        targetMachine,
        promptSent,
        ...(!promptSent && promptError ? { promptError: promptError.slice(0, 240) } : {}),
      });
      return true;
    }

    return false;
  };
};
