export const ALLOWED_HANDOFF_PROVIDERS = Object.freeze(['agy', 'codex', 'omo', 'grok', 'gemini']);

const ALLOWED_SET = new Set(ALLOWED_HANDOFF_PROVIDERS);
const MAX_HANDOFF_PROMPT_LEN = 1600;
const MAX_SCREEN_LINES = 16;
const MAX_SCREEN_CHARS = 1000;
const ANSI_ESCAPE_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const CTRL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
const HC_ADDR_RE = /^(?:[A-Za-z0-9._-]+\/)?t(?:-[A-Za-z0-9._-]{1,24}|[a-z0-9]*[0-9][a-z0-9]{0,11})$/i;
const SPAWN_ERR_TEXT_RE = /\b(?:error|failed|failure|cannot|unable|denied|invalid|not\s+created|not\s+found)\b/i;
const HANDOFF_TOKEN_RES = [
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{16,}\b/g,
  /\bghp_[A-Za-z0-9_]{16,}\b/g,
  /\bxoxb-[0-9A-Za-z-]{12,}\b/g,
];
const HANDOFF_QUOTED_KV_RE = /(["']?(?:[A-Za-z0-9_-]*(?:pass(?:word|wd)?|secret|api[_-]?key|apikey|token|credential))["']?\s*[=:]\s*)(["'])((?:\\.|(?!\2)[^\\\r\n])+)(\2)/gi;
const HANDOFF_UNQUOTED_KV_RE = /(\b(?:[A-Za-z0-9_-]*(?:pass(?:word|wd)?|secret|api[_-]?key|apikey|token|credential))\s*[=:]\s*)([^\s,'"`\]{}]{4,})/gi;
const redactHandoffSecrets = (raw) => {
  let out = String(raw || '');
  for (const re of HANDOFF_TOKEN_RES) { re.lastIndex = 0; out = out.replace(re, '[REDACTED]'); }
  out = out.replace(HANDOFF_QUOTED_KV_RE, (m, pre, q) => (/tokens?[_-]?(?:used|count|limit)/i.test(pre) ? m : `${pre}${q}[REDACTED]${q}`));
  return out.replace(HANDOFF_UNQUOTED_KV_RE, (m, pre) => (/tokens?[_-]?(?:used|count|limit)/i.test(pre) ? m : `${pre}[REDACTED]`));
};

export const stripAnsi = (raw) =>
  String(raw || '').replace(/\r\n?/g, '\n').replace(ANSI_ESCAPE_RE, '').replace(CTRL_CHAR_RE, '');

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
    if (obj.ok === false || obj.error) return '';
    const a = String(obj.address || obj.terminal || obj.id || '').trim();
    return HC_ADDR_RE.test(a) ? a : '';
  }
  const raw = String(stdout || '').trim();
  if (!raw || SPAWN_ERR_TEXT_RE.test(raw)) return '';
  const m = raw.match(/^(?:[A-Za-z0-9._-]+\/)?t[a-z0-9]*[0-9][a-z0-9]{0,11}$/i);
  return m ? m[0] : '';
};

const lookupChangedAt = (changedMap, address) => {
  if (!changedMap || !address) return 0;
  const entry = typeof changedMap.get === 'function' ? changedMap.get(address) : changedMap[address];
  if (typeof entry === 'number') return entry;
  return Number(entry?.at || entry?.lastActivityMs || 0) || 0;
};

export const formatRadarIdle = (minutes) => {
  const m = Math.floor(Number(minutes) || 0);
  if (m <= 0) return '방금';
  if (m < 60) return `${m}분 무응답`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h}시간 무응답` : `${h}시간 ${rem}분 무응답`;
};

export const classifyDesktopAgentRadar = (
  chatAgents,
  changedMap = {},
  { nowMs = Date.now(), quietThresholdMin = 5 } = {},
) => {
  const refNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const quietMin = Number.isFinite(Number(quietThresholdMin)) && Number(quietThresholdMin) >= 0
    ? Math.floor(Number(quietThresholdMin))
    : 5;
  const buckets = { needs: [], quiet: [], work: [], done: [] };
  const list = Array.isArray(chatAgents) ? chatAgents : [];

  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    const address = String(a.address || '').trim();
    if (!address || a.exited === true) continue;
    const rawStatus = typeof a.status === 'string' ? a.status : (a.status?.state || '');
    const status = String(rawStatus || '').trim().toLowerCase();
    if (status === 'exited') continue;

    const explicitMs = Number(a.lastActivityMs || a.updatedMs || a.createdMs || 0);
    const lastActiveMs = Number.isFinite(explicitMs) && explicitMs > 0 ? explicitMs : lookupChangedAt(changedMap, address);
    const idleMinutes = lastActiveMs > 0 ? Math.max(0, Math.floor((refNow - lastActiveMs) / 60000)) : 0;

    let kind = 'done';
    if (status === 'blocked' || status === 'needs_input' || a.waiting === true || Boolean(a.pendingPrompt)) kind = 'needs';
    else if (status === 'working' && idleMinutes >= quietMin) kind = 'quiet';
    else if (status === 'working') kind = 'work';

    buckets[kind].push({
      kind,
      address,
      machine: a.machine || null,
      name: String(a.displayName || a.name || address).trim(),
      workspace: String(a.workspace || a.spaceName || '').trim(),
      cwd: String(a.cwd || a.folder || '').trim(),
      provider: String(a.provider || 'generic').trim().toLowerCase() || 'generic',
      status: status || 'idle',
      title: String(a.title || a.sessionTitle || '').trim(),
      lastActiveMs,
      idleMinutes,
      idleLabel: formatRadarIdle(idleMinutes),
      waiting: a.waiting === true,
      hasPendingPrompt: Boolean(a.pendingPrompt),
    });
  }

  const byIdleDesc = (a, b) => (b.idleMinutes - a.idleMinutes) || a.address.localeCompare(b.address);
  const byRecentDesc = (a, b) => (b.lastActiveMs - a.lastActiveMs) || a.address.localeCompare(b.address);
  buckets.needs.sort(byIdleDesc);
  buckets.quiet.sort(byIdleDesc);
  buckets.work.sort(byRecentDesc);
  buckets.done.sort(byRecentDesc);

  const attentionItems = [...buckets.needs, ...buckets.quiet];
  const counts = {
    needs: buckets.needs.length,
    quiet: buckets.quiet.length,
    work: buckets.work.length,
    done: buckets.done.length,
  };
  const total = counts.needs + counts.quiet + counts.work + counts.done;
  return { counts, buckets, attentionItems, total };
};

export const extractScreenSummary = (rawScreen, { maxLines = MAX_SCREEN_LINES, maxChars = MAX_SCREEN_CHARS } = {}) => {
  const lines = redactHandoffSecrets(stripAnsi(rawScreen)).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return '';
  const tail = lines.slice(-maxLines).join('\n').trim();
  return tail.length <= maxChars ? tail : tail.slice(tail.length - maxChars).trimStart();
};

export const buildHandoffPrompt = ({ fromAddress = '', workspace = '', summary = '', note = '' } = {}) => {
  const from = stripAnsi(fromAddress).replace(/\s+/g, ' ').trim();
  const ws = stripAnsi(workspace).replace(/\s+/g, ' ').trim();
  const cleanNote = redactHandoffSecrets(stripAnsi(note)).trim();
  const cleanSummary = redactHandoffSecrets(stripAnsi(summary)).trim();
  const header = `[Session Handoff] Continue work from ${from || 'previous session'}${ws ? ` (workspace: ${ws})` : ''}.`;
  const footer = 'Review the current workspace state and continue from where the previous agent stopped.';
  const fixed = [header, cleanNote ? `Note: ${cleanNote}` : '', footer].filter(Boolean);
  if (!cleanSummary) return fixed.join('\n\n').slice(0, MAX_HANDOFF_PROMPT_LEN).trim();
  const prefix = 'Recent context:\n';
  const avail = MAX_HANDOFF_PROMPT_LEN - (fixed.join('\n\n').length + 2 + prefix.length);
  if (avail <= 0) return fixed.join('\n\n').slice(0, MAX_HANDOFF_PROMPT_LEN).trim();
  const bounded = cleanSummary.length > avail ? cleanSummary.slice(cleanSummary.length - avail).trimStart() : cleanSummary;
  return [header, cleanNote ? `Note: ${cleanNote}` : '', `${prefix}${bounded}`, footer]
    .filter(Boolean).join('\n\n').slice(0, MAX_HANDOFF_PROMPT_LEN).trim();
};

export const handoffDesktopSession = async (item, targetProvider, { hc, notify } = {}) => {
  const fromAddress = String(item?.address || '').trim();
  const provider = String(targetProvider || '').trim().toLowerCase();
  if (!fromAddress || /^room:\/\//i.test(fromAddress) || /[\r\n\0]/.test(fromAddress)) {
    const error = '핸드오프할 세션 주소가 유효하지 않습니다.';
    notify?.(error, 'error');
    return { ok: false, error };
  }
  if (!ALLOWED_SET.has(provider)) {
    const error = `지원하지 않는 핸드오프 프로바이더: ${provider || 'empty'}`;
    notify?.(error, 'error');
    return { ok: false, fromAddress, error };
  }
  if (typeof hc !== 'function') {
    const error = 'hc 실행기를 찾을 수 없습니다.';
    notify?.(error, 'error');
    return { ok: false, fromAddress, error };
  }

  let summary = '';
  try {
    const readRes = await hc(['read', fromAddress, '--lines', '80'], { timeout: 10000 });
    if (readRes?.code !== 0) {
      const error = String(readRes?.stderr || readRes?.stdout || '세션 화면을 읽지 못했습니다.').trim().slice(0, 180);
      notify?.(`핸드오프 중단: ${error}`, 'error');
      return { ok: false, fromAddress, error };
    }
    summary = extractScreenSummary(readRes?.stdout);
  } catch (err) {
    const error = String(err?.message || err).slice(0, 180);
    notify?.(`핸드오프 중단: ${error}`, 'error');
    return { ok: false, fromAddress, error };
  }

  const cwd = stripAnsi(item?.cwd || item?.folder || '').trim();
  const workspace = stripAnsi(item?.workspace || item?.spaceName || '').trim();
  if (!summary && !workspace && !cwd) {
    const error = '화면 내용과 워크스페이스 정보가 비어 있어 핸드오프를 중단했습니다.';
    notify?.(error, 'error');
    return { ok: false, fromAddress, error };
  }

  const remoteMachine = item?.machine && item.machine !== 'local' && item.machine !== '__local__' ? String(item.machine).trim() : '';
  const runArgs = [
    'run', '--bg', '--name', `handoff-${provider}`, '--json',
    ...(remoteMachine ? ['--on', remoteMachine] : []),
    ...(cwd ? ['--cwd', cwd] : []),
    '--', provider,
  ];
  let toAddress = '';
  try {
    const spawnRes = await hc(runArgs, { timeout: 15000 });
    toAddress = spawnRes?.code === 0 ? parseSpawnedAddr(spawnRes?.stdout) : '';
    if (!toAddress) {
      const error = String(spawnRes?.stderr || spawnRes?.stdout || '핸드오프 세션 생성 실패').trim().slice(0, 180);
      notify?.(`핸드오프 실패: ${error}`, 'error');
      return { ok: false, fromAddress, targetProvider: provider, error };
    }
  } catch (err) {
    const error = String(err?.message || err).slice(0, 180);
    notify?.(`핸드오프 실패: ${error}`, 'error');
    return { ok: false, fromAddress, targetProvider: provider, error };
  }

  const prompt = buildHandoffPrompt({ fromAddress, workspace, summary, note: item?.note || '' });
  try {
    const sent = await hc(['send', '--force', toAddress, prompt], { timeout: 10000 });
    if (sent?.code === 0) {
      notify?.(`핸드오프 완료: ${provider} (${toAddress})`, 'info');
      return { ok: true, fromAddress, toAddress, targetProvider: provider, promptSent: true };
    }
    const promptError = String(sent?.stderr || sent?.stdout || '프롬프트 전달 실패').trim().slice(0, 180);
    notify?.(`세션 생성됨 (${toAddress}), 프롬프트 전달 실패: ${promptError}`, 'warn');
    return { ok: true, fromAddress, toAddress, targetProvider: provider, promptSent: false, promptError };
  } catch (err) {
    const promptError = String(err?.message || err).slice(0, 180);
    notify?.(`세션 생성됨 (${toAddress}), 프롬프트 전달 실패: ${promptError}`, 'warn');
    return { ok: true, fromAddress, toAddress, targetProvider: provider, promptSent: false, promptError };
  }
};
