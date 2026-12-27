const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SAFE_SID_RE = /^[a-z0-9][a-z0-9._-]{2,80}$/i;
const RESUME_PROVIDERS = new Set(['agy', 'codex', 'claude']);

export const isValidSessionId = (id) => typeof id === 'string' && UUID_RE.test(id.trim());

export const extractResumeIdFromArgv = (argv) => {
  if (!Array.isArray(argv)) return '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i] || '').trim();
    const sidEq = /^--session-id=(.+)$/i.exec(a);
    if (sidEq && SAFE_SID_RE.test(sidEq[1].trim())) return sidEq[1].trim().toLowerCase();
    if (/^--session-id$/i.test(a) && SAFE_SID_RE.test(String(argv[i + 1] || '').trim())) return String(argv[i + 1]).trim().toLowerCase();
    const eq = /^(?:--resume|--conversation|-r)=(.+)$/i.exec(a);
    if (eq && isValidSessionId(eq[1])) return eq[1].trim().toLowerCase();
    if (/^(?:--resume|--conversation|-r)$/i.test(a) && isValidSessionId(argv[i + 1])) return String(argv[i + 1]).trim().toLowerCase();
    if (a.toLowerCase() === 'resume') {
      const cand = argv[i + 1] === '--all' ? argv[i + 2] : argv[i + 1];
      if (isValidSessionId(cand)) return String(cand).trim().toLowerCase();
    }
  }
  return '';
};

export const extractSessionDirFromArgv = (argv) => {
  if (!Array.isArray(argv)) return '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i] || '').trim();
    const eq = /^--session-dir=(.+)$/i.exec(a);
    if (eq && eq[1].trim()) return eq[1].trim();
    if (/^--session-dir$/i.test(a) && String(argv[i + 1] || '').trim()) return String(argv[i + 1]).trim();
  }
  return '';
};

export const extractScreenHint = (rawScreenText) => {
  const raw = String(rawScreenText || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  if (!raw.trim()) return '';
  const skip = /^(?:[─━═│┌┐└┘├┤┬┴┼▀▄█░▒▓\s>❯$#•·*+\-=~|⚠⎿⚡▸▶◌●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏↓↑?↳]+|\.\.\.\s*\(\d+\s+(?:earlier|later)\s+tasks?\)|\[hc\]|Antigravity(?:\s+CLI)?|Gemini\s|Claude\s|GPT-|Codex|OpenAI|Google AI|Statusline|Full logs at|command failed:|exit status\s+\d|Used\s+\d+\s+tools?|Used\s+[A-Z]\w+\s*\(|Ran\s+\d+\s+commands?|Thought\s+for\s|Spawned\s+\d+|Swarm\(|Agent\(|READY\b|WORKING\b|BLOCKED\b|IDLE\b|ctrl\+|alt\+|shift\+|esc\s|Type\s|Ask\s|Try\s|Use\s|Press\s|Tip:|Todo$|Welcome|MCP|accept-edits|Ctx\s+\d|G5h\s|G7d\s|3P\d|codex\s+7d|claude\s+7d|mem:|dag\s+\d|goal\s+G\d|todo\s+\d|ultrawork|\/(?:help|plan|goal|boost|compact|resume|model|clear))/i;
  const chromeSub = /(?:⚠|⎿|↳|Statusline|exit status \d|ctrl\+o to expand|for shortcuts|accept-edits|kibitz:|\[hc\] only its screen|esc to interrupt|Pursuing goal|category:|tok\/s|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b)/i;
  const pathLike = /(?:^~?\/(?:home|Users|tmp|var|opt|usr|etc)\/|[A-Za-z]:\\|https?:\/\/)/;
  const lines = raw.split(/\r?\n/)
    .map((s) => s.replace(/^[│┃\s•·>❯]+/, '').replace(/^\[[✓•xX ]\]\s+/, '').trim())
    .filter((s) => s.length >= 12 && s.length <= 90 && !skip.test(s) && !chromeSub.test(s) && !pathLike.test(s) && /[A-Za-z가-힣]{4}/.test(s));
  const picked = [];
  for (let i = lines.length - 1; i >= 0 && picked.length < 6; i -= 1) {
    const clean = lines[i].slice(0, 56).trim();
    if (clean.length >= 12 && !picked.includes(clean)) picked.push(clean);
  }
  return picked.length ? picked.join('\n') : '__BLANK__';
};

export const buildResumeArgv = (provider, id, cwd = '') => {
  const prov = String(provider || '').trim().toLowerCase();
  const sid = String(id || '').trim();
  if (!RESUME_PROVIDERS.has(prov) || !isValidSessionId(sid)) return null;
  if (prov === 'codex') return cwd ? ['codex', 'resume', '--all', sid, '-C', cwd] : ['codex', 'resume', '--all', sid];
  if (prov === 'claude') return ['claude', '--resume', sid];
  return ['agy', '--resume', sid];
};

export const parseLaunchedAddress = (stdout) => {
  const txt = String(stdout || '').trim();
  if (!txt) return '';
  try {
    const obj = JSON.parse(txt);
    if (typeof obj?.address === 'string' && obj.address.trim()) return obj.address.trim();
  } catch {}
  const m = /\b(?:[a-z0-9._-]+\/)?t[0-9a-z]{1,8}\b/i.exec(txt);
  return m ? m[0] : '';
};

export const createSessionHistoryHelper = ({ runPy, loadProbe, execFn, hcBin, cache }) => {
  const probeHistory = async ({ machine = null, cwd = '', provider = 'all' } = {}) => {
    const mach = machine ? String(machine).trim() || null : null;
    const scopeCwd = String(cwd || '').trim();
    const out = await runPy(mach, await loadProbe('history_probe'), ['recent', scopeCwd], 12000);
    let items = [];
    try {
      const parsed = out ? JSON.parse(out) : [];
      if (Array.isArray(parsed)) items = parsed;
    } catch {}
    const prov = String(provider || 'all').trim().toLowerCase();
    const filtered = prov && prov !== 'all' ? items.filter((it) => String(it?.provider || '').toLowerCase() === prov) : items;
    return { ok: true, machine: mach, cwd: scopeCwd, items: filtered.slice(0, 40) };
  };

  const resumeSession = async ({ provider, id, machine = null, cwd = '' } = {}) => {
    const argv = buildResumeArgv(provider, id, String(cwd || '').trim());
    if (!argv) return { ok: false, status: 400, error: '유효하지 않은 프로바이더 또는 세션 UUID입니다.' };
    const mach = machine ? String(machine).trim() || null : null;
    const folder = String(cwd || '').trim();
    const args = ['run', '--json', '--bg', '--keep', '--no-parent', ...(mach ? ['--on', mach] : []), ...(folder ? ['--cwd', folder] : []), '--', ...argv];
    cache?.invalidatePrefix?.('terminals');
    const res = await execFn(hcBin, args, { timeout: 15000 });
    const address = parseLaunchedAddress(res.stdout);
    return {
      ok: res.code === 0,
      status: res.code === 0 ? 200 : 502,
      address,
      provider: String(provider).toLowerCase(),
      id: String(id).trim(),
      stdout: res.stdout,
      stderr: res.stderr,
      error: res.code === 0 ? '' : (res.stderr || res.stdout || `hc run exited with ${res.code}`).trim(),
    };
  };

  return { probeHistory, resumeSession };
};
