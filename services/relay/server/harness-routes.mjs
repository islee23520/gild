import { defaultExec } from './hc-bridge.mjs';

const HC_BIN = process.env.HERDR_HC_BIN || 'hc';
const GILD_CLI_BIN = process.env.GILD_CLI_BIN || process.env.GILD_AGY_OMO_BIN || 'gild';
const ALLOWED_TOOLS = new Set(['agy', 'codex', 'claude', 'omo', 'grok']);
const MACHINE_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_LOGIN_ARG_RE = /^(?:login|auth|--device-auth|--browser|--no-browser|--headless)$/;

const DEFAULT_LOCAL_LOGIN = {
  agy: ['agy', 'login'],
  codex: ['codex', 'login'],
  claude: ['claude', 'login'],
  omo: ['omo', 'login'],
  grok: ['grok', 'login'],
};

const DEFAULT_REMOTE_LOGIN = {
  agy: ['agy', 'login'],
  codex: ['codex', 'login', '--device-auth'],
  claude: ['claude', 'login'],
  omo: ['omo', 'login'],
  grok: ['grok', 'login', '--device-auth'],
};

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

export const normalizeMachineArg = (raw) => {
  const s = String(raw || '').trim();
  if (!s || s === 'local' || s === '__local__') return 'local';
  return MACHINE_NAME_RE.test(s) ? s : '';
};

export const resolveSafeLoginCommand = (tool, machine, requestedCommand) => {
  const t = String(tool || '').trim().toLowerCase();
  if (!ALLOWED_TOOLS.has(t)) return null;
  const isRemote = machine !== 'local';
  const fallback = isRemote ? DEFAULT_REMOTE_LOGIN[t] : DEFAULT_LOCAL_LOGIN[t];
  if (!Array.isArray(requestedCommand) || requestedCommand.length === 0) return [...fallback];
  const cleaned = requestedCommand.map((x) => String(x || '').trim()).filter(Boolean);
  if (cleaned.length === 0 || cleaned.length > 4) return null;
  if (cleaned[0] !== t) return null;
  for (let i = 1; i < cleaned.length; i += 1) {
    if (!SAFE_LOGIN_ARG_RE.test(cleaned[i])) return null;
  }
  return cleaned;
};

const PACE_RANK = { safe: 0, warn: 1, critical: 2 };

const toFiniteNumber = (val) => {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
};

const parseResetAtMs = (raw) => {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return null;
    if (/^\d+(?:\.\d+)?$/.test(s)) {
      const n = Number(s);
      if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
    }
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
};

export const computeQuotaPace = ({ usedPct, windowHours, resetAtMs, nowMs = Date.now() } = {}) => {
  const used = Math.max(0, Number(usedPct) || 0);
  const winHours = Number(windowHours) || 0;
  const remainingPct = Math.max(0, 100 - used);
  const resetMs = toFiniteNumber(resetAtMs);
  const hoursUntilReset = resetMs !== null && resetMs > nowMs ? (resetMs - nowMs) / 3_600_000 : null;
  const elapsedHours = hoursUntilReset !== null ? Math.max(0.1, winHours - hoursUntilReset) : null;

  if (used >= 100) {
    return { exhausted: true, lasts: false, etaHours: 0, paceStatus: 'critical' };
  }
  if (used > 0 && elapsedHours !== null && elapsedHours >= 0.25) {
    const burnRatePerHour = used / elapsedHours;
    const rawEtaHours = remainingPct / burnRatePerHour;
    const lasts = hoursUntilReset !== null && rawEtaHours >= hoursUntilReset;
    const paceStatus = lasts ? 'safe' : (rawEtaHours <= 2 ? 'critical' : 'warn');
    const etaHours = Number(rawEtaHours.toFixed(1));
    return {
      exhausted: false,
      lasts,
      etaHours,
      hoursUntilReset: Number(hoursUntilReset.toFixed(1)),
      burnRatePerHour: Number(burnRatePerHour.toFixed(2)),
      paceStatus,
    };
  }
  return {
    exhausted: false,
    lasts: used < 80,
    etaHours: null,
    hoursUntilReset: hoursUntilReset !== null ? Number(hoursUntilReset.toFixed(1)) : null,
    paceStatus: used >= 90 ? 'critical' : (used >= 75 ? 'warn' : 'safe'),
  };
};

const pickSummaryStatus = (...windows) => {
  let summary = 'safe';
  for (const w of windows) {
    const status = w?.paceStatus;
    if (status && (PACE_RANK[status] ?? 0) > (PACE_RANK[summary] ?? 0)) {
      summary = status;
    }
  }
  return summary;
};

const SEMVER_LIKE_RE = /^v?\d+\.(?:\d+|x)(?:\.(?:\d+|x))?(?:[-+][A-Za-z0-9._-]+)?$/i;

const sanitizeVersionString = (raw) => {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s || s.length > 48 || !SEMVER_LIKE_RE.test(s)) return null;
  return s.startsWith('v') || s.startsWith('V') ? s.slice(1) : s;
};

export const enrichHarnessQuotaPace = (payload, nowMs = Date.now()) => {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.machines)) {
    return payload;
  }
  const machines = payload.machines.map((m) => {
    if (!m || typeof m !== 'object' || !m.harnesses || typeof m.harnesses !== 'object') {
      return m;
    }
    let changed = false;
    const nextHarnesses = {};
    for (const [tool, entry] of Object.entries(m.harnesses)) {
      if (!entry || typeof entry !== 'object') {
        nextHarnesses[tool] = entry;
        continue;
      }
      let nextEntry = entry;
      if ('version' in entry && entry.version != null) {
        const cleanVer = sanitizeVersionString(entry.version);
        if (cleanVer !== entry.version) {
          nextEntry = { ...nextEntry, version: cleanVer };
          changed = true;
        }
      }
      if ('latest' in entry && entry.latest != null) {
        const cleanLatest = sanitizeVersionString(entry.latest);
        if (cleanLatest !== entry.latest) {
          nextEntry = { ...nextEntry, latest: cleanLatest };
          changed = true;
        }
      }
      const q = nextEntry.quota && typeof nextEntry.quota === 'object' ? nextEntry.quota : null;
      const pct5h = toFiniteNumber(q?.pct5h ?? nextEntry.quotaPct5h);
      const pct7d = toFiniteNumber(q?.pct7d ?? nextEntry.quotaPct7d);
      if (pct5h === null && pct7d === null) {
        nextHarnesses[tool] = nextEntry;
        continue;
      }
      const reset5hMs = parseResetAtMs(q?.reset5hAt ?? q?.reset5hAtMs ?? nextEntry.reset5hAt ?? nextEntry.reset5hAtMs);
      const reset7dMs = parseResetAtMs(q?.reset7dAt ?? q?.reset7dAtMs ?? nextEntry.reset7dAt ?? nextEntry.reset7dAtMs);
      const window5h = pct5h !== null
        ? computeQuotaPace({ usedPct: pct5h, windowHours: 5, resetAtMs: reset5hMs, nowMs })
        : null;
      const window7d = pct7d !== null
        ? computeQuotaPace({ usedPct: pct7d, windowHours: 168, resetAtMs: reset7dMs, nowMs })
        : null;
      const summaryStatus = pickSummaryStatus(window5h, window7d);
      nextHarnesses[tool] = {
        ...nextEntry,
        pace: { window5h, window7d, summaryStatus },
      };
      changed = true;
    }
    return changed ? { ...m, harnesses: nextHarnesses } : m;
  });
  return { ...payload, machines };
};

const ANSI_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const AUTH_URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/gi;
const DEVICE_CODE_RE = /\b(?:code|enter|one-time|verification)[^\n\r]{0,32}?\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/i;
const STANDALONE_CODE_RE = /^\s*([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\s*$/m;
const AUTH_URL_HINT_RE = /(?:oauth|login|auth|device|authorize|verify|signin|sign-in|accounts\.google|openai\.com|anthropic\.com|claude\.ai|x\.ai|omo\.dev|127\.0\.0\.1|localhost)/i;

export const extractLoginPromptInfo = (rawScreen) => {
  const clean = String(rawScreen || '').replace(/\r\n?/g, '\n').replace(ANSI_RE, '');
  const urls = [];
  for (const m of clean.matchAll(AUTH_URL_RE)) {
    const u = String(m[0] || '').replace(/[.,;:!?]+$/, '');
    if (/^https?:\/\//i.test(u) && !urls.includes(u)) urls.push(u);
  }
  const authUrl = urls.find((u) => AUTH_URL_HINT_RE.test(u)) || urls[0] || '';
  const codeMatch = clean.match(DEVICE_CODE_RE) || clean.match(STANDALONE_CODE_RE);
  const deviceCode = codeMatch ? String(codeMatch[1] || '').toUpperCase() : '';
  return { authUrl, deviceCode };
};

const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));

const probeLoginPrompt = async (address, { execFn, bridge, maxAttempts = 8, intervalMs = 450 } = {}) => {
  if (!address) return { authUrl: '', deviceCode: '' };
  for (let i = 0; i < maxAttempts; i += 1) {
    if (i > 0 && intervalMs > 0) await waitMs(intervalMs);
    try {
      let text = '';
      if (typeof bridge?.readScreen === 'function') {
        const raw = await bridge.readScreen(address, 80);
        text = typeof raw === 'string' ? raw : String(raw?.stdout || '');
      } else {
        const r = await execFn(HC_BIN, ['read', address], { timeout: 3000 });
        if (!r || r.code !== 0) return { authUrl: '', deviceCode: '' };
        text = String(r.stdout || '');
      }
      const info = extractLoginPromptInfo(text);
      if (info.authUrl) return info;
    } catch {
      return { authUrl: '', deviceCode: '' };
    }
  }
  return { authUrl: '', deviceCode: '' };
};

export const createHarnessRouteHandler = ({
  bridge = null,
  execFn = defaultExec,
  cacheTtlMs = 12_000,
  loginProbeMaxAttempts = 8,
  loginProbeIntervalMs = 450,
} = {}) => {
  const statusCache = new Map();
  const clearCache = () => statusCache.clear();

  const fetchStatus = async ({ refresh = false, fleet = true } = {}) => {
    const now = Date.now();
    const cacheKey = fleet ? 'fleet' : 'local';
    const hit = statusCache.get(cacheKey);
    if (!refresh && hit && now - hit.at < cacheTtlMs) {
      return { status: 200, body: { ...hit.payload, cached: true } };
    }
    const args = [
      'harnesses',
      'status',
      ...(fleet ? ['--fleet'] : []),
      '--json',
      ...(refresh ? ['--refresh'] : []),
    ];
    const res = await execFn(GILD_CLI_BIN, args, { timeout: 25_000 }).catch((err) => ({
      code: 1,
      stdout: '',
      stderr: String(err?.message || err),
    }));
    const parsed = parseJsonFromStdout(res?.stdout);
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.machines) && (res?.code === 0 || parsed.machines.length > 0)) {
      const partial = res?.code !== 0 || parsed.ok === false;
      const normalized = enrichHarnessQuotaPace({
        ok: true,
        ...(partial ? { partial: true } : {}),
        schemaVersion: Number(parsed.schemaVersion) || 1,
        checkedAt: Number(parsed.checkedAt) || Math.floor(now / 1000),
        machines: parsed.machines,
      }, now);
      statusCache.set(cacheKey, { payload: normalized, at: now });
      return { status: 200, body: normalized };
    }
    const errText = String(res?.stderr || res?.stdout || 'gild harnesses status failed').trim().slice(0, 300);
    return {
      status: 200,
      body: {
        ok: false,
        schemaVersion: 1,
        checkedAt: Math.floor(now / 1000),
        error: errText || 'gild harnesses CLI를 찾지 못했습니다 (gild/agent v5.0.0 이상 설치 필요).',
        machines: [],
      },
    };
  };

  return async ({ req, res, url, readBodyJson, sendJson }) => {
    const p = url.pathname;
    if (p === '/api/harnesses/status' && req.method === 'GET') {
      const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
      const fleetParam = url.searchParams.get('fleet');
      const fleet = !(fleetParam === '0' || fleetParam === 'false');
      const out = await fetchStatus({ refresh, fleet });
      sendJson(res, out.status, out.body);
      return true;
    }

    if (p === '/api/harnesses/login' && req.method === 'POST') {
      const b = await readBodyJson(req);
      const tool = String(b?.tool || '').trim().toLowerCase();
      const machine = normalizeMachineArg(b?.machine);
      if (!ALLOWED_TOOLS.has(tool)) {
        sendJson(res, 400, { ok: false, error: `unsupported tool: ${tool || 'empty'}` });
        return true;
      }
      if (!machine) {
        sendJson(res, 400, { ok: false, error: 'invalid machine name' });
        return true;
      }
      const argv = resolveSafeLoginCommand(tool, machine, b?.command);
      if (!argv) {
        sendJson(res, 400, { ok: false, error: 'disallowed login command' });
        return true;
      }
      const remoteMachine = machine === 'local' ? null : machine;
      let address = '';
      let ok = false;
      let stderr = '';
      if (bridge?.launchAgent) {
        const out = await bridge.launchAgent({ machine: remoteMachine, cwd: '', argv }).catch((e) => ({
          code: 1,
          stderr: String(e?.message || e),
        }));
        ok = out?.code === 0;
        address = String(out?.address || '').trim();
        stderr = String(out?.stderr || '').trim();
      } else {
        const hcArgs = [
          'run', '--bg', '--name', `login-${tool}`, '--json',
          ...(remoteMachine ? ['--on', remoteMachine] : []),
          '--', ...argv,
        ];
        const out = await execFn(HC_BIN, hcArgs, { timeout: 12_000 }).catch((e) => ({
          code: 1,
          stdout: '',
          stderr: String(e?.message || e),
        }));
        ok = out?.code === 0;
        address = parseSpawnedAddr(out?.stdout);
        stderr = String(out?.stderr || '').trim();
      }
      clearCache();
      let authUrl = '';
      let deviceCode = '';
      if (ok && address && loginProbeMaxAttempts > 0) {
        const probed = await probeLoginPrompt(address, {
          execFn,
          bridge,
          maxAttempts: loginProbeMaxAttempts,
          intervalMs: loginProbeIntervalMs,
        });
        authUrl = probed.authUrl;
        deviceCode = probed.deviceCode;
      }
      sendJson(res, ok ? 200 : 502, {
        ok,
        machine,
        tool,
        address,
        command: argv,
        ...(authUrl ? { authUrl } : {}),
        ...(deviceCode ? { deviceCode } : {}),
        ...(ok ? {} : { error: stderr || '로그인 터미널 실행에 실패했습니다.' }),
      });
      return true;
    }

    if (p === '/api/harnesses/action' && req.method === 'POST') {
      const b = await readBodyJson(req);
      const tool = String(b?.tool || '').trim().toLowerCase();
      const action = String(b?.action || '').trim().toLowerCase();
      const machine = normalizeMachineArg(b?.machine);
      if (!ALLOWED_TOOLS.has(tool)) {
        sendJson(res, 400, { ok: false, error: `unsupported tool: ${tool || 'empty'}` });
        return true;
      }
      if (action !== 'install' && action !== 'update') {
        sendJson(res, 400, { ok: false, error: 'action must be install or update' });
        return true;
      }
      if (!machine) {
        sendJson(res, 400, { ok: false, error: 'invalid machine name' });
        return true;
      }
      const args = action === 'install'
        ? ['harnesses', 'install', tool, ...(machine !== 'local' ? ['--on', machine] : []), '--json']
        : ['harnesses', 'update', tool, ...(machine !== 'local' ? ['--on', machine] : []), '--json'];
      const out = await execFn(GILD_CLI_BIN, args, { timeout: 90_000 }).catch((e) => ({
        code: 1,
        stdout: '',
        stderr: String(e?.message || e),
      }));
      const parsed = parseJsonFromStdout(out?.stdout);
      const ok = out?.code === 0 && (parsed ? parsed.ok !== false : true);
      clearCache();
      sendJson(res, ok ? 200 : 502, {
        ok,
        machine,
        tool,
        action,
        ...(parsed && typeof parsed === 'object' ? { result: parsed } : {}),
        ...(ok ? {} : { error: String(out?.stderr || out?.stdout || `${action} failed`).trim().slice(0, 300) }),
      });
      return true;
    }

    return false;
  };
};
