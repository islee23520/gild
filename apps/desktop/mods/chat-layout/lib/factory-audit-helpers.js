const MAX_READ_BYTES = 256 * 1024;
const MS_PER_DAY = 86_400_000;

export const FACTORY_SPEC_ROWS = Object.freeze([
  Object.freeze({ id: 'upkeep', station: 'find', title: 'Scheduled upkeep' }),
  Object.freeze({ id: 'tools', station: 'find', title: 'Connected tools (no inline keys)' }),
  Object.freeze({ id: 'principles', station: 'build', title: 'Product/Design/Security principles' }),
  Object.freeze({ id: 'instructions', station: 'build', title: 'Shared agent instructions' }),
  Object.freeze({ id: 'safety', station: 'build', title: 'Risky-action safety guardrails' }),
  Object.freeze({ id: 'fresh-copy', station: 'build', title: 'Git + lockfile + verify/CI' }),
  Object.freeze({ id: 'self-check', station: 'check', title: 'Automated tests & self-check' }),
  Object.freeze({ id: 'second-review', station: 'check', title: 'Independent second review' }),
  Object.freeze({ id: 'merge', station: 'ship', title: 'Merge & release decision rules' }),
]);

export const SECRET_PATTERNS = [
  { kind: 'sk-...', re: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'AIza...', re: /\bAIza[0-9A-Za-z_-]{16,}\b/g },
  { kind: 'ghp_...', re: /\bghp_[A-Za-z0-9_]{16,}\b/g },
  { kind: 'xoxb-...', re: /\bxoxb-[0-9A-Za-z-]{12,}\b/g },
  { kind: 'Bearer...', re: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi },
];
const SENSITIVE_KEY_RE = /(?:pass(?:word|wd)?|secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|refresh[_-]?token|private[_-]?key|credential|bearer|(?:^|[_-])token)$/i;
const BENIGN_KEY_RE = /(?:tokens?[_-]?(?:used|count|limit)|tokenCount|author)/i;
const QUOTED_KV_SECRET_RE = /(["']?(?:[A-Za-z0-9_-]*(?:pass(?:word|wd)?|secret|api[_-]?key|apikey|token|credential))["']?\s*[=:]\s*)(["'])((?:\\.|(?!\2)[^\\\r\n])+)(\2)/gi;
const UNQUOTED_KV_SECRET_RE = /(\b(?:[A-Za-z0-9_-]*(?:pass(?:word|wd)?|secret|api[_-]?key|apikey|token|credential))\s*[=:]\s*)([^\s,'"`\]{}]{4,})/gi;
const PLACEHOLDER_RE = /(?:[xX*0]{6,}|placeholder|example|redacted|changeme|your[_-]?key|dummy|sample|fake)/i;
const REPAIR_RE = /^(?:fix|hotfix|revert|bugfix|patch)\b|\b(?:fix|bugfix|revert|hotfix|repair|regression)\b/i;
const NEG_BEFORE_RE = /\b(?:no|not|never|without|skip|skipping|disable|disabled|don't|do\s+not|none|omit|bypass|bypassing)\b[^.!?\n]{0,40}$/i;
const NEG_AFTER_RE = /^[^.!?\n]{0,36}\b(?:(?:is|are)\s+)?(?:(?:not|never)\s+(?:required|needed|enforced|used|mandatory)|(?:isn't|aren't)\s+(?:required|needed|enforced|used)|unnecessary|disabled|skipped|omitted|none|n\/a)\b/i;

export const joinP = (base, rel) => `${String(base || '').replace(/[\\/]+$/, '')}/${String(rel || '').replace(/^[\\/]+/, '')}`;
export const baseP = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
const cleanTok = (s) => String(s || '').trim().replace(/^`+|`+$/g, '').trim();
export const isDirStat = (st) => Boolean(st && (typeof st.isDirectory === 'function' ? st.isDirectory() : (st.isDirectory ?? st.is_dir)));
export const isFileStat = (st) => Boolean(st && (typeof st.isFile === 'function' ? st.isFile() : (st.isFile ?? st.is_file)));

export const redactSecretsInString = (text) => {
  let out = String(text ?? '');
  for (const { re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, (tok) => (PLACEHOLDER_RE.test(tok) ? tok : '[REDACTED]'));
  }
  out = out.replace(QUOTED_KV_SECRET_RE, (m, pre, q, val) => (BENIGN_KEY_RE.test(pre) || PLACEHOLDER_RE.test(val) ? m : `${pre}${q}[REDACTED]${q}`));
  return out.replace(UNQUOTED_KV_SECRET_RE, (m, pre, val) => (BENIGN_KEY_RE.test(pre) || PLACEHOLDER_RE.test(val) ? m : `${pre}[REDACTED]`));
};

export const redactSecretsDeep = (val, depth = 0) => {
  if (val == null) return val;
  if (typeof val === 'string') return redactSecretsInString(val);
  if (depth > 32) return '[TRUNCATED]';
  if (Array.isArray(val)) return val.map((item) => redactSecretsDeep(item, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      const cleanK = redactSecretsInString(k);
      if (SENSITIVE_KEY_RE.test(k) && !BENIGN_KEY_RE.test(k) && typeof v === 'string' && v.trim() && !PLACEHOLDER_RE.test(v)) out[cleanK] = '[REDACTED]';
      else out[cleanK] = redactSecretsDeep(v, depth + 1);
    }
    return out;
  }
  return val;
};

export const parseWorkflowMarkdown = (content) => {
  const steps = [];
  let cur = null;
  for (const line of String(content || '').split(/\r?\n/)) {
    const h = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (h) {
      const name = h[1].replace(/\s+#+\s*$/, '').trim();
      if (name) steps.push((cur = { name, by: null, next: [], asks: null }));
      continue;
    }
    if (!cur) continue;
    const b = line.match(/^\s*[-*]\s+\*{0,2}(By|Next|Asks)\*{0,2}\s*:\s*(.+?)\s*$/i);
    if (!b) continue;
    const field = b[1].toLowerCase(), val = b[2].trim();
    if (!val) continue;
    if (field === 'by') cur.by = cleanTok(val);
    else if (field === 'asks') cur.asks = cur.asks ? `${cur.asks}; ${val}` : val;
    else {
      for (const p of val.split(/[,;|]|\s*->\s*|\s*→\s*/).map(cleanTok).filter((x) => x && !/^(?:none|n\/a|-)$/i.test(x))) {
        if (!cur.next.includes(p)) cur.next.push(p);
      }
    }
  }
  return steps;
};

export const findDocMatch = (docMap, re) => {
  for (const [f, txt] of docMap.entries()) if (re.test(txt)) return f;
  return null;
};

export const findPositiveDocMatch = (docMap, re) => {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  for (const [file, text] of docMap.entries()) {
    for (const line of String(text || '').split(/\r?\n/)) {
      const scan = new RegExp(re.source, flags);
      let m;
      while ((m = scan.exec(line)) !== null) {
        if (!NEG_BEFORE_RE.test(line.slice(0, m.index)) && !NEG_AFTER_RE.test(line.slice(m.index + m[0].length))) return file;
      }
    }
  }
  return null;
};

export const safeStat = async (fsApi, p) => { try { return fsApi?.stat ? await fsApi.stat(p) : null; } catch { return null; } };
export const safeList = async (fsApi, dir) => {
  if (!fsApi?.readdir) return [];
  try {
    const out = await fsApi.readdir(dir);
    return Array.isArray(out) ? out.map((e) => (typeof e === 'string' ? e : e?.name)).filter(Boolean).sort() : [];
  } catch { return []; }
};
export const safeRead = async (fsApi, p) => {
  const st = await safeStat(fsApi, p);
  if (!isFileStat(st) || (st.size && st.size > MAX_READ_BYTES)) return null;
  try { return await fsApi.readFile(p, 'utf8'); } catch { return null; }
};
export const safeJson = async (fsApi, p) => {
  const raw = await safeRead(fsApi, p);
  if (raw == null) return null;
  try { const obj = JSON.parse(raw); return obj && typeof obj === 'object' ? obj : null; } catch { return null; }
};

export const scanInlineSecrets = async (fsApi, root, hasFactory) => {
  const candidates = new Set([
    'AGENTS.md', 'CLAUDE.md', 'README.md', 'CONTRIBUTING.md', 'SECURITY.md',
    '.mcp.json', 'mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', '.openfactory.json',
  ]);
  const walk = async (relDir, depth) => {
    if (depth > 3) return;
    for (const name of await safeList(fsApi, joinP(root, relDir))) {
      const rel = `${relDir}/${name}`;
      if (isDirStat(await safeStat(fsApi, joinP(root, rel)))) await walk(rel, depth + 1);
      else candidates.add(rel);
    }
  };
  if (hasFactory) await walk('factory', 0);
  for (const rel of candidates) {
    const txt = await safeRead(fsApi, joinP(root, rel));
    if (!txt) continue;
    for (const { kind, re } of SECRET_PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(txt)) !== null) {
        if (!PLACEHOLDER_RE.test(m[0])) return { file: rel, kind };
      }
    }
  }
  return null;
};

export const computeDeliveryPace = async (root, execFn, nowMs, hasGit) => {
  const todayStart = Math.floor(nowMs / MS_PER_DAY) * MS_PER_DAY;
  const winStart = todayStart - 13 * MS_PER_DAY;
  const days = Array.from({ length: 14 }, (_, i) => ({
    date: new Date(winStart + i * MS_PER_DAY).toISOString().slice(0, 10), shipped: 0, repairs: 0, total: 0,
  }));
  const pace = { available: false, days, thisWeek: { shipped: 0, repairs: 0 }, lastWeek: { shipped: 0, repairs: 0 } };
  if (!hasGit || typeof execFn !== 'function') return pace;
  const res = await execFn('git', ['-C', root, 'log', '--since=14 days ago', '--format=%ct|%s'], { timeout: 8000 }).catch(() => null);
  if (!res || res.code !== 0) return pace;
  for (const line of String(res.stdout || '').split(/\r?\n/).filter(Boolean)) {
    const sep = line.indexOf('|');
    const sec = sep > 0 ? Number(line.slice(0, sep).trim()) : 0;
    if (!Number.isFinite(sec) || sec <= 0) continue;
    const idx = Math.floor(((Math.floor((sec * 1000) / MS_PER_DAY) * MS_PER_DAY) - winStart) / MS_PER_DAY);
    if (idx < 0 || idx >= 14) continue;
    if (REPAIR_RE.test(line.slice(sep + 1).trim())) days[idx].repairs += 1; else days[idx].shipped += 1;
    days[idx].total += 1;
  }
  for (let i = 0; i < 7; i += 1) { pace.lastWeek.shipped += days[i].shipped; pace.lastWeek.repairs += days[i].repairs; }
  for (let i = 7; i < 14; i += 1) { pace.thisWeek.shipped += days[i].shipped; pace.thisWeek.repairs += days[i].repairs; }
  pace.available = true;
  return pace;
};
