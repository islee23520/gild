const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const safeSid = /^[a-z0-9][a-z0-9._-]{2,80}$/i;
export const validId = (id, prov = '') => {
  if (typeof id !== 'string') return false;
  const s = id.trim();
  if (!s) return false;
  const p = String(prov || '').trim().toLowerCase();
  return (p === 'omo' || p === 'opencode') ? (uuid.test(s) || safeSid.test(s)) : uuid.test(s);
};
const local = (tm) => /^t[0-9a-z]+$/.test(tm.address) && !tm.machine;
const keyOf = (tm) => tm.address + '-' + tm.created_ms;
const executable = (path) => String(path || '').split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat)$/, '');

export const RESUME_PROVIDERS = ['claude', 'codex', 'agy', 'omo', 'opencode'];

const VALUE_FLAGS = new Set([
  '--model', '-m', '--effort', '--agent', '--project', '--profile', '--cwd', '--dir', '-c', '-C',
  '--add-dir', '--settings', '--log-file', '--mode', '--hub-port', '--output-format',
  '--input-format', '--json-schema', '--print-timeout', '--session-dir', '--permission-mode',
]);

function extractLeadingResumeId(provider, argv) {
  if (provider === 'codex') {
    for (let i = 1; i < argv.length; i += 1) {
      const a = String(argv[i] || '');
      if (a === 'resume') return argv[i + 1] === '--all' ? argv[i + 2] : argv[i + 1];
      if (!a.startsWith('-')) return '';
      if (VALUE_FLAGS.has(a) && !a.includes('=')) i += 1;
    }
    return '';
  }
  if (provider === 'claude' && argv.includes('--fork-session')) return '';
  const matchFlags = provider === 'claude'
    ? ['--resume', '-r', '--session-id']
    : (provider === 'agy' ? ['--resume', '-r', '--conversation'] : ['--session', '-s']);
  for (let i = 1; i < argv.length; i += 1) {
    const a = String(argv[i] || '');
    if (!a.startsWith('-')) return '';
    for (const f of matchFlags) {
      if (a === f) return argv[i + 1] || '';
      if (a.startsWith(f + '=')) return a.slice(f.length + 1);
    }
    if (VALUE_FLAGS.has(a) && !a.includes('=')) i += 1;
  }
  return '';
}

function identify(tm) {
  for (const argv of [tm.argv, tm.foreground?.argv]) {
    if (!Array.isArray(argv)) continue;
    const provider = executable(argv[0]);
    if (!RESUME_PROVIDERS.includes(provider)) continue;
    const id = extractLeadingResumeId(provider, argv);
    return { provider, id: validId(id, provider) ? id.toLowerCase() : '' };
  }
  const app = tm.report?.app || tm.program?.key || tm.template || '';
  const provider = /^(claude|codex|agy|omo|opencode)(?:-|$)/.exec(app)?.[1];
  return provider ? { provider, id: '' } : null;
}

export function buildContinueArgv(provider, cwd = '') {
  const prov = String(provider || '').trim().toLowerCase();
  if (prov === 'agy') return ['agy', '--continue'];
  if (prov === 'claude') return ['claude', '--continue'];
  if (prov === 'codex') return cwd ? ['codex', 'resume', '--last', '-C', cwd] : ['codex', 'resume', '--last'];
  return null;
}

export function buildResumeArgv(provider, id, cwd = '', sessionFile = '') {
  const prov = String(provider || '').trim().toLowerCase();
  const sid = String(id || '').trim();
  if (!validId(sid, prov) || !RESUME_PROVIDERS.includes(prov)) return null;
  if (prov === 'codex') return cwd ? ['codex', 'resume', '--all', sid, '-C', cwd] : ['codex', 'resume', '--all', sid];
  if (prov === 'claude') return ['claude', '--resume', sid];
  if (prov === 'omo') {
    const sf = String(sessionFile || '').trim();
    return ['omo', '--session', sf && !/[\r\n\0]/.test(sf) ? sf : sid];
  }
  if (prov === 'opencode') return ['opencode', '--session', sid];
  return ['agy', '--resume', sid];
}

export function updateHistory(saved, terminals, now = Date.now()) {
  const entries = new Map(saved.map(row => [row.key, row]));
  const seen = new Set();
  for (const tm of terminals) {
    if (!local(tm) || !tm.created_ms) continue;
    const key = keyOf(tm), old = entries.get(key);
    const info = identify(tm);
    if (!old && !info) continue;
    seen.add(key);
    const state = tm.state === 'live' ? 'live' : tm.state === 'finished' ? 'finished' : 'missing';
    const reason = state === 'finished' ? String(tm.reason || 'exit') +
      (tm.exit_code == null ? '' : ' (' + tm.exit_code + ')') : '';
    entries.set(key, {
      key, address: tm.address, provider: info?.provider || old.provider,
      id: info?.id || (old?.provider === (info?.provider || old?.provider) ? old?.id : '') || '', name: tm.name || old?.name || tm.address,
      cwd: tm.cwd || old?.cwd || '', created: tm.created_ms, state, reason,
      changed: tm.finished_ms || (old?.state === state ? old.changed : now),
    });
  }
  for (const [key, row] of entries) {
    if (!seen.has(key) && row.state === 'live') entries.set(key, { ...row, state: 'missing', changed: now });
  }
  return [...entries.values()].sort((a,b) => b.changed - a.changed || b.created - a.created).slice(0, 100);
}

export function resumeArgs(row, cwd, history, binary) {
  if (!validId(row.id, row.provider) || !RESUME_PROVIDERS.includes(row.provider)) throw Error('세션 ID를 확인하세요.');
  if (!/^(?:[a-z]:[\\/]|\/)/i.test(cwd) || /[\r\n\0]/.test(cwd)) throw Error('작업 폴더를 선택하세요.');
  if (row.state === 'live' || history.some(other => other.state === 'live' && other.provider === row.provider && other.id === row.id))
    throw Error('이미 실행 중인 세션입니다.');
  if (!/^(?:[a-z]:[\\/]|\/)/i.test(binary) || executable(binary) !== row.provider) throw Error('CLI 경로를 확인하세요.');
  const env = globalThis.process?.env || {};
  const agyFullPerm = row.provider === 'agy' && (row.fullPermissions === true
    || ['1', 'true'].includes(String(env.AGY_DANGEROUSLY_SKIP_PERMISSIONS || env.AGY_OMO_FULL_PERMISSIONS || '').toLowerCase()));
  const args = row.provider === 'codex'
    ? [binary, 'resume', '--all', row.id, '-C', cwd]
    : (row.provider === 'omo' || row.provider === 'opencode')
      ? [binary, '--session', row.provider === 'omo' && row.sessionFile ? row.sessionFile : row.id]
      : (agyFullPerm ? [binary, '--dangerously-skip-permissions', '--resume', row.id] : [binary, '--resume', row.id]);
  return ['run', '--json', '--bg', '--keep', '--no-parent', '--name', 'resume-' + row.id.slice(0, 18), '--cwd', cwd, '--', ...args];
}

export async function waitForTerminal(address, list, delay) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const tm = list().find(item => item.address === address);
    if (tm?.state === 'live') return;
    if (tm?.state === 'finished') throw Error(address + ' 실행이 종료되었습니다. 세션 기록을 확인하세요.');
    await delay(100);
  }
  throw Error(address + ' 연결 대기 시간이 지났습니다. 세션 기록에서 실행 상태를 확인하세요.');
}

export function codexReconnectId(text) {
  const lines = String(text || '').trim().split(/\r?\n/).map(s => s.trim());
  const usage = /^Token usage: total=[\d,]+/;
  const disconnected = lines.length === 4 && lines[0] === 'Disconnected. No turn is running.' &&
    lines[1] === 'To reconnect, run:' && usage.test(lines[3]);
  const ended = usage.test(lines[0]) && lines[1] === 'To continue this session, run:' &&
    (lines.length === 3 || (lines.length === 4 && lines[3].startsWith('Or run codex resume --all and select ')));
  if (!disconnected && !ended) return '';
  const id = /^codex resume (\S+)$/.exec(lines[2])?.[1];
  return validId(id) ? id.toLowerCase() : '';
}

export async function lookupCodexId(row, hc, candidates) {
  if (row.provider !== 'codex' || row.state !== 'finished' || row.id || !row.cwd) return '';
  const info = await hc(['get', row.address, '--json']);
  if (info.code !== 0) return '';
  const tm = JSON.parse(info.stdout);
  if (tm.created_ms !== row.created || tm.state !== 'finished' || tm.exit_code !== 0) return '';
  const result = await hc(['read', row.address, '--json']);
  if (result.code !== 0) return '';
  const screen = JSON.parse(result.stdout);
  const id = screen.complete && codexReconnectId(screen.text);
  if (!id) return '';
  const entries = await candidates('codex', row.cwd);
  return entries.some(entry => entry.id === id) ? id : '';
}

export function uniqueLaunchId(row, matches, history) {
  if (row.id || !row.cwd || !Array.isArray(matches) || matches.length !== 1) return '';
  const id = matches[0].id;
  if (!validId(id)) return '';
  const normalize = path => /^[a-z]:/i.test(path) ? path.replace(/\\/g, '/').toLowerCase() : path;
  const conflict = history.some(other => other.key !== row.key && other.provider === row.provider &&
    (other.id === id || (normalize(other.cwd) === normalize(row.cwd) &&
      Math.abs(other.created - row.created) <= 15000)));
  return conflict ? '' : id.toLowerCase();
}

export function historyJobs(limit = 2) {
  const active = new Set();
  return (cx, key, work) => {
    if (active.size >= limit || active.has(key)) return false;
    active.add(key);
    cx.spawn(async () => {
      try { await work(); }
      finally { active.delete(key); }
    });
    return true;
  };
}
