const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SAFE_SID_RE = /^[a-z0-9][a-z0-9._-]{2,80}$/i;
const RESUME_PROVIDERS = new Set(['agy', 'codex', 'claude', 'omo', 'opencode']);

export const isValidSessionId = (id, provider = '') => {
  if (typeof id !== 'string') return false;
  const s = id.trim();
  if (!s) return false;
  const prov = String(provider || '').trim().toLowerCase();
  if (prov === 'omo' || prov === 'opencode') return UUID_RE.test(s) || SAFE_SID_RE.test(s);
  return UUID_RE.test(s);
};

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

export const buildResumeArgv = (provider, id, cwd = '', sessionFile = '') => {
  const prov = String(provider || '').trim().toLowerCase();
  const sid = String(id || '').trim();
  if (!RESUME_PROVIDERS.has(prov) || !isValidSessionId(sid, prov)) return null;
  if (prov === 'codex') return cwd ? ['codex', 'resume', '--all', sid, '-C', cwd] : ['codex', 'resume', '--all', sid];
  if (prov === 'claude') return ['claude', '--resume', sid];
  if (prov === 'omo') {
    const sf = String(sessionFile || '').trim();
    return ['omo', '--session', sf && !/[\r\n\0]/.test(sf) ? sf : sid];
  }
  if (prov === 'opencode') return ['opencode', '--session', sid];
  return ['agy', '--resume', sid];
};

export const wrapHcDirectArgv = (argv, { machine = '', cwd = '' } = {}) => {
  if (!Array.isArray(argv) || !argv.length) return argv;
  const isWin = /^[a-z]:[\\/]/i.test(String(cwd || '').trim())
    || (!machine && typeof process !== 'undefined' && process.platform === 'win32')
    || /\bwin(?:dows|32|64)?\b/i.test(String(machine || ''));
  return isWin ? ['cmd.exe', '/c', ...argv] : ['sh', '-lc', 'exec "$@"', '_', ...argv];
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

export const createSessionHistoryHelper = ({ runPy, loadProbe, execFn, hcBin, cache, listMachines = null, listTerminals = null }) => {
  const probeHistory = async ({ machine = null, cwd = '', provider = 'all' } = {}) => {
    const rawMach = machine ? String(machine).trim() : '';
    const prov = String(provider || 'all').trim().toLowerCase();
    const scopeCwd = String(cwd || '').trim();

    if (rawMach.toLowerCase() === 'all' && typeof listMachines === 'function') {
      const [machinesRaw, liveRaw] = await Promise.all([
        listMachines().catch(() => []),
        typeof listTerminals === 'function' ? listTerminals().catch(() => []) : Promise.resolve([]),
      ]);
      const targets = [];
      const seenMach = new Set();
      for (const m of (Array.isArray(machinesRaw) ? machinesRaw : [])) {
        if (!m || m.online === false) continue;
        const isLocal = Boolean(m.local || m.isLocal);
        const key = isLocal ? '' : String(m.name || m.id || '').trim();
        const label = String(m.name || m.id || 'local').trim();
        if (seenMach.has(key)) continue;
        seenMach.add(key);
        targets.push({ key: key || null, label, isLocal });
      }
      if (!targets.length) targets.push({ key: null, label: 'local', isLocal: true });

      const liveByResumeId = new Map();
      const liveByMachineCwd = new Map();
      for (const tm of (Array.isArray(liveRaw) ? liveRaw : [])) {
        if (!tm?.address || tm.isDoriInternal) continue;
        const mKey = String(tm.machine || 'local').toLowerCase();
        const rid = String(tm.resumeId || '').trim().toLowerCase();
        if (rid) liveByResumeId.set(`${mKey}:${rid}`, tm);
        const cleanCwd = String(tm.cwd || '').replace(/[\\/]+$/, '').toLowerCase();
        if (cleanCwd && !liveByMachineCwd.has(`${mKey}:${cleanCwd}:${tm.provider || ''}`)) {
          liveByMachineCwd.set(`${mKey}:${cleanCwd}:${tm.provider || ''}`, tm);
        }
      }

      const script = await loadProbe('history_probe');
      const perMachine = await Promise.all(targets.map(async (t) => {
        try {
          const out = await runPy(t.key, script, ['recent', scopeCwd], 10000);
          const parsed = out ? JSON.parse(out) : [];
          if (!Array.isArray(parsed)) return [];
          const mKey = String(t.key || 'local').toLowerCase();
          return parsed.map((it) => {
            const sid = String(it?.id || '').trim().toLowerCase();
            const itemProv = String(it?.provider || 'agy').toLowerCase();
            const itemCwd = String(it?.cwd || '').trim();
            const cleanCwd = itemCwd.replace(/[\\/]+$/, '').toLowerCase();
            const live = (sid && liveByResumeId.get(`${mKey}:${sid}`))
              || (cleanCwd && liveByMachineCwd.get(`${mKey}:${cleanCwd}:${itemProv}`))
              || null;
            const folderParts = itemCwd.replace(/\\/g, '/').split('/').filter(Boolean);
            return {
              ...it,
              provider: itemProv,
              machine: t.key,
              machineName: t.label,
              isLocal: t.isLocal,
              spaceName: live?.workspace || (folderParts.length ? folderParts[folderParts.length - 1] : ''),
              liveAddress: live?.address || '',
              liveStatus: live?.status || '',
            };
          });
        } catch {
          return [];
        }
      }));

      const merged = perMachine
        .flat()
        .filter((it) => !prov || prov === 'all' || String(it?.provider || '').toLowerCase() === prov)
        .sort((a, b) => (Number(b?.time) || 0) - (Number(a?.time) || 0));

      return {
        ok: true,
        machine: 'all',
        cwd: scopeCwd,
        machines: targets.map((t) => ({ name: t.label, key: t.key, isLocal: t.isLocal })),
        items: merged.slice(0, 120),
      };
    }

    const mach = rawMach || null;
    const out = await runPy(mach, await loadProbe('history_probe'), ['recent', scopeCwd], 12000);
    let items = [];
    try {
      const parsed = out ? JSON.parse(out) : [];
      if (Array.isArray(parsed)) items = parsed;
    } catch {}
    const filtered = prov && prov !== 'all' ? items.filter((it) => String(it?.provider || '').toLowerCase() === prov) : items;
    return { ok: true, machine: mach, cwd: scopeCwd, items: filtered.slice(0, 40) };
  };

  const resumeSession = async ({ provider, id, machine = null, cwd = '', sessionFile = '' } = {}) => {
    const argv = buildResumeArgv(provider, id, String(cwd || '').trim(), String(sessionFile || '').trim());
    if (!argv) return { ok: false, status: 400, error: '유효하지 않은 프로바이더 또는 세션 UUID입니다.' };
    const mach = machine ? String(machine).trim() || null : null;
    const folder = String(cwd || '').trim();
    const launchArgv = wrapHcDirectArgv(argv, { machine: mach || '', cwd: folder });
    const args = ['run', '--json', '--bg', '--keep', '--no-parent', ...(mach ? ['--on', mach] : []), ...(folder ? ['--cwd', folder] : []), '--', ...launchArgv];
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
