export const ALLOWED_HARNESS_TOOLS = Object.freeze(['agy', 'codex', 'claude', 'omo', 'grok']);

const ALLOWED_SET = new Set(ALLOWED_HARNESS_TOOLS);
const MACHINE_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_LOGIN_ARG_RE = /^(?:login|auth|--device-auth|--browser|--no-browser|--headless)$/;
const SEMVER_LIKE_RE = /^v?\d+\.(?:\d+|x)(?:\.(?:\d+|x))?(?:[-+][A-Za-z0-9._-]+)?$/i;
const PACE_RANK = { safe: 0, warn: 1, critical: 2 };
const LOCAL_LOGIN = { agy: ['agy', 'login'], codex: ['codex', 'login'], claude: ['claude', 'login'], omo: ['omo', 'login'], grok: ['grok', 'login'] };
const REMOTE_LOGIN = { ...LOCAL_LOGIN, codex: ['codex', 'login', '--device-auth'], grok: ['grok', 'login', '--device-auth'] };

const parseJsonFromStdout = (raw) => {
  const s = String(raw || '').trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch {}
  const first = s.indexOf('{'), last = s.lastIndexOf('}');
  if (first >= 0 && last > first) { try { return JSON.parse(s.slice(first, last + 1)); } catch {} }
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

const toNum = (v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v));

const parseResetAtMs = (raw) => {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw < 1e12 ? raw * 1000 : raw;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) { const n = Number(s); return Number.isFinite(n) && n > 0 ? (n < 1e12 ? n * 1000 : n) : null; }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

export const normalizeMachineArg = (raw) => {
  const s = String(raw || '').trim();
  return !s || s === 'local' || s === '__local__' ? 'local' : (MACHINE_NAME_RE.test(s) ? s : '');
};

export const sanitizeSemverVersion = (raw) => {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s || s.length > 48 || !SEMVER_LIKE_RE.test(s)) return null;
  return s.startsWith('v') || s.startsWith('V') ? s.slice(1) : s;
};

export const computeQuotaPace = ({ usedPct, windowHours, resetAtMs, nowMs = Date.now() } = {}) => {
  const used = Math.max(0, Number(usedPct) || 0);
  const winHours = Number(windowHours) || 0;
  const remainingPct = Math.max(0, 100 - used);
  const resetMs = toNum(resetAtMs);
  const hoursUntilReset = resetMs !== null && resetMs > nowMs ? (resetMs - nowMs) / 3_600_000 : null;
  const elapsedHours = hoursUntilReset !== null ? Math.max(0.1, winHours - hoursUntilReset) : null;
  if (used >= 100) return { exhausted: true, lasts: false, etaHours: 0, paceStatus: 'critical' };
  if (used > 0 && elapsedHours !== null && elapsedHours >= 0.25) {
    const burnRatePerHour = used / elapsedHours;
    const rawEtaHours = remainingPct / burnRatePerHour;
    const lasts = hoursUntilReset !== null && rawEtaHours >= hoursUntilReset;
    return {
      exhausted: false, lasts,
      etaHours: Number(rawEtaHours.toFixed(1)),
      hoursUntilReset: Number(hoursUntilReset.toFixed(1)),
      burnRatePerHour: Number(burnRatePerHour.toFixed(2)),
      paceStatus: lasts ? 'safe' : (rawEtaHours <= 2 ? 'critical' : 'warn'),
    };
  }
  return {
    exhausted: false, lasts: used < 80, etaHours: null,
    hoursUntilReset: hoursUntilReset !== null ? Number(hoursUntilReset.toFixed(1)) : null,
    paceStatus: used >= 90 ? 'critical' : (used >= 75 ? 'warn' : 'safe'),
  };
};

export const formatQuotaPaceLabel = (label, pace) => {
  if (!pace) return '';
  if (pace.exhausted) return `${label} 소진`;
  if (pace.lasts) return `${label} 리셋 전 여유`;
  return pace.etaHours != null ? `${label} ${pace.etaHours}h 후 소진` : `${label} 사용 주의`;
};

const pickSummary = (...wins) => wins.reduce((acc, w) => (w?.paceStatus && (PACE_RANK[w.paceStatus] ?? 0) > (PACE_RANK[acc] ?? 0) ? w.paceStatus : acc), 'safe');

export const enrichHarnessQuotaPace = (payload, nowMs = Date.now()) => {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.machines)) return payload;
  return {
    ...payload,
    machines: payload.machines.map((m) => {
      if (!m || typeof m !== 'object' || !m.harnesses || typeof m.harnesses !== 'object') return m;
      const nextHarnesses = {};
      for (const [tool, entry] of Object.entries(m.harnesses)) {
        if (!entry || typeof entry !== 'object') { nextHarnesses[tool] = entry; continue; }
        const next = { ...entry };
        if ('version' in entry && entry.version != null) next.version = sanitizeSemverVersion(entry.version);
        if ('latest' in entry && entry.latest != null) next.latest = sanitizeSemverVersion(entry.latest);
        const q = next.quota && typeof next.quota === 'object' ? next.quota : null;
        const pct5h = toNum(q?.pct5h ?? next.quotaPct5h), pct7d = toNum(q?.pct7d ?? next.quotaPct7d);
        if (pct5h !== null || pct7d !== null) {
          const r5 = parseResetAtMs(q?.reset5hAt ?? q?.reset5hAtMs ?? next.reset5hAt ?? next.reset5hAtMs);
          const r7 = parseResetAtMs(q?.reset7dAt ?? q?.reset7dAtMs ?? next.reset7dAt ?? next.reset7dAtMs);
          const window5h = pct5h !== null ? computeQuotaPace({ usedPct: pct5h, windowHours: 5, resetAtMs: r5, nowMs }) : null;
          const window7d = pct7d !== null ? computeQuotaPace({ usedPct: pct7d, windowHours: 168, resetAtMs: r7, nowMs }) : null;
          next.pace = { window5h, window7d, summaryStatus: pickSummary(window5h, window7d) };
        }
        nextHarnesses[tool] = next;
      }
      return { ...m, harnesses: nextHarnesses };
    }),
  };
};

export const resolveSafeLoginCommand = (tool, machine, requestedCommand) => {
  const t = String(tool || '').trim().toLowerCase();
  if (!ALLOWED_SET.has(t)) return null;
  if (!Array.isArray(requestedCommand) || requestedCommand.length === 0) return [...(machine !== 'local' ? REMOTE_LOGIN[t] : LOCAL_LOGIN[t])];
  const cleaned = requestedCommand.map((x) => String(x || '').trim()).filter(Boolean);
  if (cleaned.length === 0 || cleaned.length > 4 || cleaned[0] !== t) return null;
  return cleaned.slice(1).every((arg) => SAFE_LOGIN_ARG_RE.test(arg)) ? cleaned : null;
};

export const loadHarnessesStatus = (view, cx, { exec, checking } = {}, force = false) => {
  if (!view || checking?.() || (view.harnessesLoading && !force) || typeof exec !== 'function') return null;
  view.harnessesLoading = true;
  view.harnessesError = '';
  if (force) cx?.notify?.();
  const runTask = async (nextCx) => {
    try {
      const res = await exec('agy-omo', ['harnesses', 'status', '--fleet', '--json', ...(force ? ['--refresh'] : [])], { timeout: 25000 });
      const parsed = parseJsonFromStdout(res?.stdout);
      if (parsed && Array.isArray(parsed.machines) && (res?.code === 0 || parsed.machines.length > 0)) {
        const partial = res?.code !== 0 || parsed.ok === false;
        view.harnessesData = enrichHarnessQuotaPace({
          ok: true, ...(partial ? { partial: true } : {}),
          schemaVersion: Number(parsed.schemaVersion) || 1,
          checkedAt: Number(parsed.checkedAt) || Math.floor(Date.now() / 1000),
          machines: parsed.machines,
        }, Date.now());
        view.harnessesError = partial ? '일부 머신 상태 조회 실패로 부분 결과만 표시합니다.' : '';
      } else {
        view.harnessesError = String(res?.stderr || res?.stdout || 'agy-omo harnesses 상태 조회 실패').trim().slice(0, 180);
      }
    } catch (err) {
      view.harnessesError = String(err?.message || err).slice(0, 180);
    } finally {
      view.harnessesLoading = false;
      nextCx?.notify?.();
    }
  };
  return cx?.spawn ? cx.spawn(runTask) : runTask(cx);
};

const ANSI_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const AUTH_URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/gi;
const AUTH_HINT_RE = /(?:oauth|login|auth|device|authorize|verify|signin|accounts\.google|openai\.com|anthropic\.com|claude\.ai|x\.ai|omo\.dev|127\.0\.0\.1|localhost)/i;
const CODE_RE = /\b(?:code|enter|one-time|verification)[^\n\r]{0,32}?\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/i;
const SOLO_CODE_RE = /^\s*([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\s*$/m;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const extractLoginPromptInfo = (raw) => {
  const clean = String(raw || '').replace(/\r\n?/g, '\n').replace(ANSI_RE, '');
  const urls = [];
  for (const m of clean.matchAll(AUTH_URL_RE)) {
    const u = String(m[0] || '').replace(/[.,;:!?]+$/, '');
    if (/^https?:\/\//i.test(u) && !urls.includes(u)) urls.push(u);
  }
  const authUrl = urls.find((u) => AUTH_HINT_RE.test(u)) || urls[0] || '';
  const cm = clean.match(CODE_RE) || clean.match(SOLO_CODE_RE);
  return { authUrl, deviceCode: cm ? String(cm[1] || '').toUpperCase() : '' };
};

export const openExternalLoginUrl = async (url, execFn) => {
  const clean = String(url || '').trim();
  if (!/^https?:\/\//i.test(clean) || typeof execFn !== 'function') return false;
  const plat = String(globalThis.process?.platform || '');
  const tries = plat === 'win32'
    ? [['cmd', ['/c', 'start', '', clean]]]
    : (plat === 'linux' ? [['xdg-open', [clean]], ['open', [clean]]] : [['open', [clean]], ['xdg-open', [clean]]]);
  for (const [bin, argv] of tries) {
    try { const r = await execFn(bin, argv, { timeout: 5000 }); if (r?.code === 0) return true; } catch {}
  }
  return false;
};

export const launchHarnessLogin = async (tool, machine, info = {}, { exec, hc, notify, openUrl, copyText, probeAttempts = 6, probeIntervalMs = 450 } = {}) => {
  const t = String(tool || '').trim().toLowerCase();
  const norm = normalizeMachineArg(machine);
  const reqCmd = norm !== 'local' ? (info?.remoteLoginCommand || info?.loginCommand) : info?.loginCommand;
  const argv = norm ? resolveSafeLoginCommand(t, norm, reqCmd) : null;
  if (!argv) {
    const error = !ALLOWED_SET.has(t) ? `지원하지 않는 CLI: ${t || 'empty'}` : (!norm ? '잘못된 머신 이름' : '허용되지 않은 로그인 명령');
    notify?.(error, 'error');
    return { ok: false, tool: t, machine: norm, error };
  }
  const args = ['run', '--bg', '--name', `login-${t}`, '--json', ...(norm !== 'local' ? ['--on', norm] : []), '--', ...argv];
  try {
    const runHc = (a, o) => (typeof hc === 'function' ? hc(a, o) : exec?.('hc', a, o));
    const res = await runHc(args, { timeout: 12000 });
    const ok = res?.code === 0, address = parseSpawnedAddr(res?.stdout);
    const error = ok ? '' : String(res?.stderr || res?.stdout || '로그인 터미널 실행 실패').trim().slice(0, 200);
    let authUrl = '', deviceCode = '', browserOpened = false;
    if (ok && address && probeAttempts > 0) {
      for (let i = 0; i < probeAttempts; i += 1) {
        if (i > 0 && probeIntervalMs > 0) await sleep(probeIntervalMs);
        try {
          const rd = await runHc(['read', address], { timeout: 3000 });
          const found = extractLoginPromptInfo(rd?.stdout || '');
          if (found.authUrl) { authUrl = found.authUrl; deviceCode = found.deviceCode; break; }
        } catch { break; }
      }
      if (deviceCode) try { await copyText?.(deviceCode); } catch {}
      if (authUrl) browserOpened = Boolean(await (openUrl ? openUrl(authUrl) : openExternalLoginUrl(authUrl, exec)));
    }
    const okMsg = browserOpened
      ? `${t} 로그인 페이지를 열었습니다${deviceCode ? ` (코드: ${deviceCode})` : ''}`
      : `${t} 로그인 터미널 실행${address ? ` (${address})` : ''}${deviceCode ? ` · 코드 ${deviceCode}` : ''}`;
    notify?.(ok ? okMsg : `${t} 로그인 실행 실패: ${error}`, ok ? 'info' : 'error');
    return { ok, tool: t, machine: norm, address, command: argv, ...(authUrl ? { authUrl } : {}), ...(deviceCode ? { deviceCode } : {}), browserOpened, ...(ok ? {} : { error }) };
  } catch (err) {
    const error = String(err?.message || err).slice(0, 200);
    notify?.(`${t} 로그인 실행 실패: ${error}`, 'error');
    return { ok: false, tool: t, machine: norm, error };
  }
};

export const runHarnessAction = async (action, tool, machine, { exec, notify } = {}) => {
  const act = String(action || '').trim().toLowerCase(), t = String(tool || '').trim().toLowerCase(), norm = normalizeMachineArg(machine);
  if ((act !== 'install' && act !== 'update') || !ALLOWED_SET.has(t) || !norm) {
    notify?.('잘못된 설치/업데이트 요청', 'error');
    return { ok: false, action: act, tool: t, machine: norm, error: '잘못된 설치/업데이트 요청' };
  }
  const verb = act === 'install' ? '설치' : '업데이트';
  try {
    const res = await exec?.('agy-omo', ['harnesses', act, t, ...(norm !== 'local' ? ['--on', norm] : []), '--json'], { timeout: 90000 });
    const parsed = parseJsonFromStdout(res?.stdout);
    const ok = res?.code === 0 && (parsed ? parsed.ok !== false : true);
    const error = ok ? '' : String(res?.stderr || res?.stdout || `${t} ${verb} 실패`).trim().slice(0, 220);
    notify?.(ok ? `${t} ${verb} 완료 (${norm})` : `${t} ${verb} 실패: ${error}`, ok ? 'info' : 'error');
    return { ok, action: act, tool: t, machine: norm, ...(parsed ? { result: parsed } : {}), ...(ok ? {} : { error }) };
  } catch (err) {
    const error = String(err?.message || err).slice(0, 220);
    notify?.(`${t} 작업 실패: ${error}`, 'error');
    return { ok: false, action: act, tool: t, machine: norm, error };
  }
};
