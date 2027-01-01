import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultExec, isLocalMachineName, splitAddress } from './hc-bridge.mjs';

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

const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'pubspec.lock',
  'poetry.lock',
  'uv.lock',
  'go.sum',
  'Gemfile.lock',
]);

const TEST_DIR_NAMES = new Set(['tests', 'test', '__tests__', 'spec']);
const MONOREPO_SUBROOTS = ['services', 'apps', 'packages', 'core', 'crates', 'libs'];

const SECRET_PATTERNS = [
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
const PLACEHOLDER_SECRET_RE = /(?:[xX*0]{6,}|placeholder|example|redacted|changeme|your[_-]?key|dummy|sample|fake)/i;
const REPAIR_COMMIT_RE = /^(?:fix|hotfix|revert|bugfix|patch)\b|\b(?:fix|bugfix|revert|hotfix|repair|regression)\b/i;

const redactSecretsInString = (text) => {
  let out = String(text ?? '');
  for (const { re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, (token) => (PLACEHOLDER_SECRET_RE.test(token) ? token : '[REDACTED]'));
  }
  out = out.replace(QUOTED_KV_SECRET_RE, (m, pre, q, val) => (BENIGN_KEY_RE.test(pre) || PLACEHOLDER_SECRET_RE.test(val) ? m : `${pre}${q}[REDACTED]${q}`));
  return out.replace(UNQUOTED_KV_SECRET_RE, (m, pre, val) => (BENIGN_KEY_RE.test(pre) || PLACEHOLDER_SECRET_RE.test(val) ? m : `${pre}[REDACTED]`));
};

const redactSecretsDeep = (val, depth = 0) => {
  if (val == null) return val;
  if (typeof val === 'string') return redactSecretsInString(val);
  if (depth > 32) return '[TRUNCATED]';
  if (Array.isArray(val)) return val.map((item) => redactSecretsDeep(item, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      const cleanK = redactSecretsInString(k);
      if (SENSITIVE_KEY_RE.test(k) && !BENIGN_KEY_RE.test(k) && typeof v === 'string' && v.trim() && !PLACEHOLDER_SECRET_RE.test(v)) {
        out[cleanK] = '[REDACTED]';
      } else {
        out[cleanK] = redactSecretsDeep(v, depth + 1);
      }
    }
    return out;
  }
  return val;
};

const safeStat = (p) => {
  try { return fs.statSync(p); } catch { return null; }
};

const safeReaddir = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
};

const safeReadText = (filePath) => {
  const st = safeStat(filePath);
  if (!st || !st.isFile() || st.size > MAX_READ_BYTES) return null;
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return null; }
};

const safeReadJson = (filePath) => {
  const raw = safeReadText(filePath);
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

const relPosix = (root, fullPath) => path.relative(root, fullPath).split(path.sep).join('/');

const cleanToken = (s) => String(s || '').trim().replace(/^`+|`+$/g, '').trim();

const parseWorkflowMarkdown = (content) => {
  const lines = String(content || '').split(/\r?\n/);
  const steps = [];
  let current = null;

  for (const rawLine of lines) {
    const headingMatch = rawLine.match(/^#{2,3}\s+(.+?)\s*$/);
    if (headingMatch) {
      const name = headingMatch[1].replace(/\s+#+\s*$/, '').trim();
      if (name) {
        current = { name, by: null, next: [], asks: null };
        steps.push(current);
      }
      continue;
    }
    if (!current) continue;
    const bulletMatch = rawLine.match(/^\s*[-*]\s+\*{0,2}(By|Next|Asks)\*{0,2}\s*:\s*(.+?)\s*$/i);
    if (!bulletMatch) continue;
    const field = bulletMatch[1].toLowerCase();
    const val = bulletMatch[2].trim();
    if (!val) continue;

    if (field === 'by') {
      current.by = cleanToken(val);
    } else if (field === 'next') {
      const parts = val
        .split(/[,;|]|\s*->\s*|\s*→\s*/)
        .map(cleanToken)
        .filter((item) => item && !/^(?:none|n\/a|-)$/i.test(item));
      for (const part of parts) {
        if (!current.next.includes(part)) current.next.push(part);
      }
    } else if (field === 'asks') {
      current.asks = current.asks ? `${current.asks}; ${val}` : val;
    }
  }

  return steps;
};

const extractFirstHeading = (content, fallback) => {
  const m = String(content || '').match(/^#\s+(.+?)\s*$/m);
  return m ? m[1].trim() : fallback;
};

export const readFactoryFolder = (repoRoot) => {
  const resolvedRoot = path.resolve(repoRoot || process.cwd());
  const factoryDir = path.join(resolvedRoot, 'factory');
  const openFactoryPath = path.join(resolvedRoot, '.openfactory.json');

  const factoryDirStat = safeStat(factoryDir);
  const hasFactoryDir = Boolean(factoryDirStat?.isDirectory());
  const openFactoryJson = safeReadJson(openFactoryPath);
  const hasOpenFactory = Boolean(openFactoryJson);

  const factoryJson = hasFactoryDir ? safeReadJson(path.join(factoryDir, 'factory.json')) : null;

  const roles = [];
  if (hasFactoryDir) {
    const rolesDir = path.join(factoryDir, 'roles');
    const roleEntries = safeReaddir(rolesDir)
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of roleEntries) {
      const full = path.join(rolesDir, entry.name);
      const text = safeReadText(full) || '';
      const name = entry.name.replace(/\.md$/i, '');
      roles.push({
        name,
        file: relPosix(resolvedRoot, full),
        title: extractFirstHeading(text, name),
      });
    }
  }

  const workflows = [];
  if (hasFactoryDir) {
    const workflowsDir = path.join(factoryDir, 'workflows');
    const wfEntries = safeReaddir(workflowsDir)
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of wfEntries) {
      const full = path.join(workflowsDir, entry.name);
      const text = safeReadText(full) || '';
      const name = entry.name.replace(/\.md$/i, '');
      workflows.push({
        name,
        file: relPosix(resolvedRoot, full),
        steps: parseWorkflowMarkdown(text),
      });
    }
  }

  const extensions = [];
  if (hasFactoryDir) {
    const extDir = path.join(factoryDir, 'extensions');
    const extEntries = safeReaddir(extDir).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of extEntries) {
      extensions.push({
        name: entry.name,
        file: relPosix(resolvedRoot, path.join(extDir, entry.name)),
      });
    }
  }

  const answers = openFactoryJson
    ? (openFactoryJson.answers && typeof openFactoryJson.answers === 'object' ? openFactoryJson.answers : openFactoryJson)
    : null;

  return {
    present: hasFactoryDir || hasOpenFactory,
    factoryJson: redactSecretsDeep(factoryJson),
    roles: redactSecretsDeep(roles),
    workflows: redactSecretsDeep(workflows),
    extensions,
    answers: redactSecretsDeep(answers),
  };
};

const normalizeNoodleStage = (raw, idx) => {
  if (typeof raw === 'string') {
    const name = raw.trim();
    return name ? { name, status: 'pending', role: '', model: '' } : null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name ?? raw.stage ?? raw.task ?? raw.skill ?? raw.id ?? `stage-${idx + 1}`).trim();
  const status = String(raw.status ?? raw.state ?? 'pending').trim() || 'pending';
  const role = String(raw.role ?? raw.skill ?? raw.provider ?? raw.agent ?? raw.by ?? '').trim();
  const model = String(raw.model ?? raw.runtime ?? '').trim();
  return { name, status, role, model };
};

const normalizeNoodleOrder = (raw, idx) => {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? raw.key ?? raw.slug ?? `order-${idx + 1}`).trim();
  const title = String(raw.title ?? raw.name ?? raw.summary ?? id).trim();
  const status = String(raw.status ?? raw.state ?? 'pending').trim() || 'pending';
  const branch = String(raw.branch ?? raw.worktree ?? raw.ref ?? '').trim();
  const rawStages = Array.isArray(raw.stages) ? raw.stages : (Array.isArray(raw.steps) ? raw.steps : []);
  const stages = rawStages.map((s, i) => normalizeNoodleStage(s, i)).filter(Boolean);
  return { id, title, status, branch, stages };
};

const normalizeNoodleReview = (raw, idx) => {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? raw.orderId ?? raw.pr ?? `review-${idx + 1}`).trim();
  const title = String(raw.title ?? raw.name ?? raw.summary ?? id).trim();
  const branch = String(raw.branch ?? raw.worktree ?? raw.head ?? '').trim();
  const status = String(raw.status ?? raw.state ?? 'pending').trim() || 'pending';
  return { id, title, branch, status };
};

const normalizeNoodleEvent = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  const ts = String(raw.ts ?? raw.timestamp ?? raw.at ?? raw.time ?? '').trim();
  const actor = String(raw.actor ?? raw.by ?? raw.agent ?? raw.role ?? raw.source ?? '').trim();
  const text = String(raw.text ?? raw.message ?? raw.summary ?? raw.event ?? raw.detail ?? '').trim();
  if (!text && !actor && !ts) return null;
  return { ts, actor, text };
};

export const readNoodleFolder = (resolvedRoot) => {
  const root = path.resolve(resolvedRoot || process.cwd());
  const noodleDir = path.join(root, '.noodle');
  const hasNoodleDir = Boolean(safeStat(noodleDir)?.isDirectory());

  const miseJson = hasNoodleDir ? safeReadJson(path.join(noodleDir, 'mise.json')) : null;
  const ordersJson = hasNoodleDir ? safeReadJson(path.join(noodleDir, 'orders.json')) : null;

  const rawOrders = [];
  if (Array.isArray(ordersJson)) {
    rawOrders.push(...ordersJson);
  } else if (ordersJson && typeof ordersJson === 'object') {
    if (Array.isArray(ordersJson.orders)) rawOrders.push(...ordersJson.orders);
    else if (Array.isArray(ordersJson.items)) rawOrders.push(...ordersJson.items);
  }
  if (miseJson && typeof miseJson === 'object' && Array.isArray(miseJson.orders)) {
    const seenIds = new Set(rawOrders.map((o) => String(o?.id ?? o?.key ?? '')).filter(Boolean));
    for (const o of miseJson.orders) {
      const oid = String(o?.id ?? o?.key ?? '');
      if (!oid || !seenIds.has(oid)) rawOrders.push(o);
    }
  }

  const rawReviews = [];
  for (const src of [miseJson, ordersJson]) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    const list = src.reviews ?? src.reviewQueue ?? src.pendingReviews;
    if (Array.isArray(list)) rawReviews.push(...list);
  }

  const rawEvents = [];
  for (const src of [miseJson, ordersJson]) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    const list = src.events ?? src.recentEvents ?? src.feed ?? src.activity;
    if (Array.isArray(list)) rawEvents.push(...list);
  }

  const orders = rawOrders.map((o, i) => normalizeNoodleOrder(o, i)).filter(Boolean);
  const reviews = rawReviews.map((r, i) => normalizeNoodleReview(r, i)).filter(Boolean);
  const events = rawEvents.map((e) => normalizeNoodleEvent(e)).filter(Boolean);

  return redactSecretsDeep({
    present: hasNoodleDir || Boolean(miseJson) || Boolean(ordersJson),
    orders,
    reviews,
    events,
  });
};

const listRelativeFiles = (resolvedRoot, relDir, filterFn = () => true) => {
  const fullDir = path.join(resolvedRoot, relDir);
  return safeReaddir(fullDir)
    .filter((e) => e.isFile() && filterFn(e.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => relPosix(resolvedRoot, path.join(fullDir, e.name)));
};

const findLockfile = (resolvedRoot) => {
  for (const name of LOCKFILE_NAMES) {
    if (safeStat(path.join(resolvedRoot, name))?.isFile()) return name;
  }
  for (const sub of MONOREPO_SUBROOTS) {
    const subFull = path.join(resolvedRoot, sub);
    if (!safeStat(subFull)?.isDirectory()) continue;
    for (const name of LOCKFILE_NAMES) {
      const direct = path.join(subFull, name);
      if (safeStat(direct)?.isFile()) return relPosix(resolvedRoot, direct);
    }
    for (const child of safeReaddir(subFull)) {
      if (!child.isDirectory()) continue;
      for (const name of LOCKFILE_NAMES) {
        const nested = path.join(subFull, child.name, name);
        if (safeStat(nested)?.isFile()) return relPosix(resolvedRoot, nested);
      }
    }
  }
  return null;
};

const findTestSuite = (resolvedRoot) => {
  const checkDir = (dirFull) => {
    if (!safeStat(dirFull)?.isDirectory()) return null;
    const entries = safeReaddir(dirFull).filter((e) => !e.name.startsWith('.'));
    return { rel: relPosix(resolvedRoot, dirFull), hasFiles: entries.length > 0 };
  };

  let emptyDir = null;
  for (const name of TEST_DIR_NAMES) {
    const hit = checkDir(path.join(resolvedRoot, name));
    if (hit?.hasFiles) return hit;
    if (hit && !emptyDir) emptyDir = hit;
  }
  for (const sub of MONOREPO_SUBROOTS) {
    const subFull = path.join(resolvedRoot, sub);
    if (!safeStat(subFull)?.isDirectory()) continue;
    for (const child of safeReaddir(subFull)) {
      if (!child.isDirectory()) continue;
      for (const name of TEST_DIR_NAMES) {
        const hit = checkDir(path.join(subFull, child.name, name));
        if (hit?.hasFiles) return hit;
        if (hit && !emptyDir) emptyDir = hit;
      }
    }
  }
  return emptyDir;
};

const collectCandidateFilesForSecrets = (resolvedRoot) => {
  const candidates = [
    'AGENTS.md',
    'CLAUDE.md',
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    '.mcp.json',
    'mcp.json',
    '.cursor/mcp.json',
    '.vscode/mcp.json',
    '.openfactory.json',
  ];

  const factoryDir = path.join(resolvedRoot, 'factory');
  if (safeStat(factoryDir)?.isDirectory()) {
    const walk = (dir, depth = 0) => {
      if (depth > 3) return;
      for (const entry of safeReaddir(dir)) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, depth + 1);
        else if (entry.isFile()) candidates.push(relPosix(resolvedRoot, full));
      }
    };
    walk(factoryDir, 0);
  }

  return [...new Set(candidates)];
};

const scanInlineSecrets = (resolvedRoot) => {
  const files = collectCandidateFilesForSecrets(resolvedRoot);
  for (const rel of files) {
    const text = safeReadText(path.join(resolvedRoot, rel));
    if (!text) continue;
    for (const { kind, re } of SECRET_PATTERNS) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(text)) !== null) {
        const token = match[0];
        if (!PLACEHOLDER_SECRET_RE.test(token)) {
          return { file: rel, kind };
        }
      }
    }
  }
  return null;
};

const buildEmptyDeliveryPace = (nowMs) => {
  const todayUtcStart = Math.floor(nowMs / MS_PER_DAY) * MS_PER_DAY;
  const days = [];
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(todayUtcStart - i * MS_PER_DAY);
    days.push({ date: d.toISOString().slice(0, 10), shipped: 0, repairs: 0, total: 0 });
  }
  return {
    available: false,
    days,
    thisWeek: { shipped: 0, repairs: 0 },
    lastWeek: { shipped: 0, repairs: 0 },
  };
};

const computeDeliveryPace = async (resolvedRoot, { execFn, nowMs, hasGit }) => {
  const base = buildEmptyDeliveryPace(nowMs);
  if (!hasGit && execFn === defaultExec) return base;

  const res = await execFn(
    'git',
    ['-C', resolvedRoot, 'log', '--since=14 days ago', '--format=%ct|%s'],
    { timeout: 8_000 },
  ).catch(() => ({ code: 1, stdout: '', stderr: '' }));

  if (!res || res.code !== 0) return base;

  const todayUtcStart = Math.floor(nowMs / MS_PER_DAY) * MS_PER_DAY;
  const windowStart = todayUtcStart - 13 * MS_PER_DAY;
  const lines = String(res.stdout || '').split(/\r?\n/).filter(Boolean);

  for (const line of lines) {
    const sep = line.indexOf('|');
    if (sep <= 0) continue;
    const sec = Number(line.slice(0, sep).trim());
    if (!Number.isFinite(sec) || sec <= 0) continue;
    const subject = line.slice(sep + 1).trim();
    const dayStart = Math.floor((sec * 1000) / MS_PER_DAY) * MS_PER_DAY;
    const idx = Math.floor((dayStart - windowStart) / MS_PER_DAY);
    if (idx < 0 || idx >= 14) continue;
    const isRepair = REPAIR_COMMIT_RE.test(subject);
    if (isRepair) base.days[idx].repairs += 1;
    else base.days[idx].shipped += 1;
    base.days[idx].total += 1;
  }

  for (let i = 0; i < 7; i += 1) {
    base.lastWeek.shipped += base.days[i].shipped;
    base.lastWeek.repairs += base.days[i].repairs;
  }
  for (let i = 7; i < 14; i += 1) {
    base.thisWeek.shipped += base.days[i].shipped;
    base.thisWeek.repairs += base.days[i].repairs;
  }
  base.available = true;
  return base;
};

const readDocMap = (resolvedRoot, relPaths) => {
  const map = new Map();
  for (const rel of relPaths) {
    const text = safeReadText(path.join(resolvedRoot, rel));
    if (text != null && text.trim().length > 0) map.set(rel, text);
  }
  return map;
};

const findDocMatch = (docMap, re) => {
  for (const [file, text] of docMap.entries()) {
    if (re.test(text)) return file;
  }
  return null;
};

const NEGATION_BEFORE_RE = /\b(?:no|not|never|without|skip|skipping|disable|disabled|don't|do\s+not|none|omit|bypass|bypassing)\b[^.!?\n]{0,40}$/i;
const NEGATION_AFTER_RE = /^[^.!?\n]{0,36}\b(?:(?:is|are)\s+)?(?:(?:not|never)\s+(?:required|needed|enforced|used|mandatory)|(?:isn't|aren't)\s+(?:required|needed|enforced|used)|unnecessary|disabled|skipped|omitted|none|n\/a)\b/i;

const findPositiveDocMatch = (docMap, re) => {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  for (const [file, text] of docMap.entries()) {
    for (const line of String(text || '').split(/\r?\n/)) {
      const scan = new RegExp(re.source, flags);
      let m;
      while ((m = scan.exec(line)) !== null) {
        const before = line.slice(0, m.index);
        const after = line.slice(m.index + m[0].length);
        if (!NEGATION_BEFORE_RE.test(before) && !NEGATION_AFTER_RE.test(after)) {
          return file;
        }
      }
    }
  }
  return null;
};

const readGildSignals = (resolvedRoot) => {
  const isFile = (rel) => Boolean(safeStat(path.join(resolvedRoot, rel))?.isFile());
  const isDir = (rel) => Boolean(safeStat(path.join(resolvedRoot, rel))?.isDirectory());
  const hasPlans = isDir('.omo/plans') && safeReaddir(path.join(resolvedRoot, '.omo/plans')).some((e) => e.isFile() && e.name.endsWith('.md'));
  const hasDags = isDir('.omo/dags') && safeReaddir(path.join(resolvedRoot, '.omo/dags')).some((e) => !e.name.startsWith('.'));
  const hasUlwLoop = isDir('.omo/ulw-loop') && safeReaddir(path.join(resolvedRoot, '.omo/ulw-loop')).some((e) => !e.name.startsWith('.'));
  const hasBoulder = isFile('.omo/boulder.json');
  const hasEmbeddedAgent = isFile('agent/plugins/omo-native/plugin.json');
  const hasEmbeddedMcp = isFile('agent/plugins/omo-native/mcp_config.json');
  const hasGateReviewer = isFile('agent/plugins/omo-native/agents/gate-reviewer.md');
  const hasAutoUpdates = isFile('agent/plugins/omo-native/scripts/tool_updates.py') || isFile('agent/plugins/omo-native/scripts/plugin_self_update.py');
  return {
    omoPresent: Boolean(hasPlans || hasDags || hasUlwLoop || hasBoulder || hasEmbeddedAgent),
    hasPlans,
    hasDags,
    hasUlwLoop,
    hasBoulder,
    hasEmbeddedAgent,
    hasEmbeddedMcp,
    hasGateReviewer,
    hasAutoUpdates,
  };
};

export const auditRepositoryFactory = async (
  repoRoot,
  { execFn = defaultExec, nowMs = Date.now() } = {},
) => {
  const resolvedRoot = path.resolve(repoRoot || process.cwd());
  const factory = readFactoryFolder(resolvedRoot);
  const gild = readGildSignals(resolvedRoot);
  const hasGit = Boolean(safeStat(path.join(resolvedRoot, '.git')));

  const docs = readDocMap(resolvedRoot, [
    'AGENTS.md',
    'CLAUDE.md',
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'PRINCIPLES.md',
    'docs/PRINCIPLES.md',
    'DESIGN.md',
    'ARCHITECTURE.md',
    'factory/principles.md',
    'factory/upkeep.md',
    'factory/tools.md',
  ]);
  for (const role of factory.roles) {
    const text = safeReadText(path.join(resolvedRoot, role.file));
    if (text && text.trim()) docs.set(role.file, text);
  }
  for (const wf of factory.workflows) {
    const text = safeReadText(path.join(resolvedRoot, wf.file));
    if (text && text.trim()) docs.set(wf.file, text);
  }

  const ghWorkflows = listRelativeFiles(
    resolvedRoot,
    '.github/workflows',
    (n) => /\.ya?ml$/i.test(n),
  );
  const rootPkg = safeReadJson(path.join(resolvedRoot, 'package.json'));
  const hasPkgTestScript = Boolean(
    rootPkg?.scripts?.test && !/no test specified/i.test(String(rootPkg.scripts.test)),
  );
  const hasPkgVerifyScript = Boolean(
    rootPkg?.scripts?.verify || rootPkg?.scripts?.check || rootPkg?.scripts?.lint || hasPkgTestScript,
  );

  const verifyCandidates = ['scripts/verify-local.sh', 'scripts/verify.sh', 'Makefile', '.gitlab-ci.yml'];
  let verifyFile = verifyCandidates.find((f) => safeStat(path.join(resolvedRoot, f))?.isFile()) || null;
  if (!verifyFile && ghWorkflows.length > 0) verifyFile = ghWorkflows[0];
  if (!verifyFile && hasPkgVerifyScript) verifyFile = 'package.json';

  const lockfile = findLockfile(resolvedRoot);
  const testSuite = findTestSuite(resolvedRoot);
  const secretHit = scanInlineSecrets(resolvedRoot);
  const hasAnyRepoSignal = hasGit || factory.present || docs.size > 0 || Boolean(verifyFile) || Boolean(lockfile);

  const evaluateRow = (spec) => {
    switch (spec.id) {
      case 'upkeep': {
        for (const depFile of ['.github/dependabot.yml', '.github/dependabot.yaml', 'renovate.json', '.renovaterc.json', 'factory/upkeep.md']) {
          if (safeStat(path.join(resolvedRoot, depFile))?.isFile()) {
            return { status: 'pass', evidence: { file: depFile, reason: 'Scheduled upkeep or dependency automation configured' } };
          }
        }
        for (const wfFile of ghWorkflows) {
          const txt = safeReadText(path.join(resolvedRoot, wfFile)) || '';
          if (/\bschedule\s*:|\bcron\s*:/i.test(txt)) {
            return { status: 'pass', evidence: { file: wfFile, reason: 'Scheduled workflow cron detected' } };
          }
        }
        const upkeepWf = factory.workflows.find((w) => /upkeep|schedule|maint/i.test(w.name));
        if (upkeepWf) {
          return { status: 'pass', evidence: { file: upkeepWf.file, reason: 'Upkeep workflow defined in factory/workflows' } };
        }
        if (factory.factoryJson?.upkeep || factory.factoryJson?.schedule || factory.answers?.upkeep) {
          return {
            status: 'pass',
            evidence: {
              file: factory.factoryJson ? 'factory/factory.json' : '.openfactory.json',
              reason: 'Upkeep schedule declared in factory config',
            },
          };
        }
        if (gild.hasAutoUpdates) {
          return { status: 'pass', evidence: { file: 'agent/plugins/omo-native/scripts/plugin_self_update.py', reason: 'Gild agent auto-update and CLI maintenance configured' } };
        }
        if (gild.hasUlwLoop || gild.hasDags) {
          return { status: 'pass', evidence: { file: gild.hasUlwLoop ? '.omo/ulw-loop' : '.omo/dags', reason: 'Gild durable loop/DAG maintenance configured' } };
        }
        if (hasAnyRepoSignal) {
          return { status: 'ask', evidence: { file: null, reason: 'No scheduled upkeep file found; confirm if scheduled externally' } };
        }
        return { status: 'missing', evidence: { file: null, reason: 'No scheduled upkeep or dependency maintenance config found' } };
      }

      case 'tools': {
        if (secretHit) {
          return {
            status: 'problem',
            evidence: {
              file: secretHit.file,
              reason: `Inline secret pattern (${secretHit.kind}) detected; move keys to environment or secret manager`,
            },
          };
        }
        for (const mcpFile of ['.mcp.json', 'mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', 'factory/tools.json', 'factory/tools.md']) {
          if (safeStat(path.join(resolvedRoot, mcpFile))?.isFile()) {
            return { status: 'pass', evidence: { file: mcpFile, reason: 'Connected tool/MCP config present with no inline secrets' } };
          }
        }
        if (gild.hasEmbeddedMcp) {
          return { status: 'pass', evidence: { file: 'agent/plugins/omo-native/mcp_config.json', reason: 'Gild embedded MCP tool config present with no inline secrets' } };
        }
        if (factory.extensions.length > 0) {
          return { status: 'pass', evidence: { file: factory.extensions[0].file, reason: 'Factory extensions present with no inline secrets' } };
        }
        const toolDoc = findDocMatch(docs, /\bmcp\b|\btools?\b|\bcli\b|\bscripts\/|\bflutter\b|\bnode\b|\bcargo\b/i);
        if (toolDoc) {
          return { status: 'pass', evidence: { file: toolDoc, reason: 'Tooling documented with no inline secrets detected' } };
        }
        return { status: 'missing', evidence: { file: null, reason: 'No MCP/tool config or tool documentation found' } };
      }

      case 'principles': {
        for (const pFile of ['PRINCIPLES.md', 'docs/PRINCIPLES.md', 'SECURITY.md', 'DESIGN.md', 'ARCHITECTURE.md', 'factory/principles.md']) {
          if (docs.has(pFile)) {
            return { status: 'pass', evidence: { file: pFile, reason: 'Dedicated principles/design/security doc present' } };
          }
        }
        const docHit = findDocMatch(docs, /\b(?:principles?|guardrails?|security|neutrality|hygiene|architecture|design|conventions?)\b/i);
        if (docHit) {
          return { status: 'pass', evidence: { file: docHit, reason: 'Product, design, or security principles documented' } };
        }
        if (docs.has('README.md')) {
          return { status: 'warn', evidence: { file: 'README.md', reason: 'README present, but explicit design/security principles were not detected' } };
        }
        return { status: 'missing', evidence: { file: null, reason: 'No product, design, or security principles document found' } };
      }

      case 'instructions': {
        for (const instFile of ['AGENTS.md', 'CLAUDE.md']) {
          if (docs.has(instFile)) {
            return { status: 'pass', evidence: { file: instFile, reason: 'Shared agent instructions file present' } };
          }
        }
        if (gild.hasPlans) {
          return { status: 'pass', evidence: { file: '.omo/plans', reason: 'Gild workspace plan instructions present' } };
        }
        if (factory.roles.length > 0) {
          return { status: 'pass', evidence: { file: factory.roles[0].file, reason: `${factory.roles.length} factory role instruction file(s) present` } };
        }
        if (docs.has('README.md') || docs.has('CONTRIBUTING.md')) {
          const fallbackFile = docs.has('CONTRIBUTING.md') ? 'CONTRIBUTING.md' : 'README.md';
          return { status: 'warn', evidence: { file: fallbackFile, reason: 'Human docs found, but no AGENTS.md/CLAUDE.md or factory/roles/*.md' } };
        }
        return { status: 'missing', evidence: { file: null, reason: 'No AGENTS.md, CLAUDE.md, or factory role instructions found' } };
      }

      case 'safety': {
        const wfWithAsks = factory.workflows.find((w) => w.steps.some((s) => Boolean(s.asks)));
        if (wfWithAsks) {
          return { status: 'pass', evidence: { file: wfWithAsks.file, reason: 'Workflow defines explicit human ask/approval gates' } };
        }
        const safetyDoc = findDocMatch(
          docs,
          /\b(?:guardrails?|never\s+(?:commit|hardcode|flip|push|force|run)|do\s+not|forbidden|destructive|secret|approval|compliance|safety)\b/i,
        );
        if (safetyDoc) {
          return { status: 'pass', evidence: { file: safetyDoc, reason: 'Risky-action safety guardrails documented' } };
        }
        if (docs.has('AGENTS.md') || docs.has('CLAUDE.md') || factory.present) {
          const refFile = docs.has('AGENTS.md') ? 'AGENTS.md' : (docs.has('CLAUDE.md') ? 'CLAUDE.md' : null);
          return { status: 'ask', evidence: { file: refFile, reason: 'Instructions exist, but explicit risky-action guardrails were not detected' } };
        }
        return { status: 'missing', evidence: { file: null, reason: 'No safety guardrail rules or approval gates found' } };
      }

      case 'fresh-copy': {
        const presentParts = [];
        const missingParts = [];
        if (hasGit) presentParts.push('.git'); else missingParts.push('.git');
        if (lockfile) presentParts.push(lockfile); else missingParts.push('lockfile');
        if (verifyFile) presentParts.push(verifyFile); else missingParts.push('verify/CI');

        if (missingParts.length === 0) {
          return {
            status: 'pass',
            evidence: { file: lockfile, reason: `Git repo, ${lockfile}, and ${verifyFile} present` },
          };
        }
        if (presentParts.length > 0) {
          return {
            status: 'warn',
            evidence: {
              file: lockfile || verifyFile || null,
              reason: `Present: ${presentParts.join(', ')}; missing: ${missingParts.join(', ')}`,
            },
          };
        }
        return { status: 'missing', evidence: { file: null, reason: 'Missing .git, lockfile, and verify/CI script' } };
      }

      case 'self-check': {
        if (testSuite?.hasFiles) {
          return { status: 'pass', evidence: { file: testSuite.rel, reason: 'Automated test suite present' } };
        }
        if (verifyFile && (verifyFile.includes('verify') || hasPkgTestScript)) {
          return { status: 'pass', evidence: { file: verifyFile, reason: 'Automated self-check/test script present' } };
        }
        if (testSuite || verifyFile) {
          return { status: 'warn', evidence: { file: testSuite?.rel || verifyFile, reason: 'Test directory or build script found, but no active test files detected' } };
        }
        return { status: 'missing', evidence: { file: null, reason: 'No automated test suite or self-check script found' } };
      }

      case 'second-review': {
        for (const revFile of ['CODEOWNERS', '.github/CODEOWNERS', '.github/pull_request_template.md']) {
          if (safeStat(path.join(resolvedRoot, revFile))?.isFile()) {
            return { status: 'pass', evidence: { file: revFile, reason: 'Code review ownership/template configured' } };
          }
        }
        if (gild.hasGateReviewer) {
          return { status: 'pass', evidence: { file: 'agent/plugins/omo-native/agents/gate-reviewer.md', reason: 'Gild independent cross-model gate-reviewer configured' } };
        }
        const reviewRole = factory.roles.find((r) => /review|audit|qa|gate/i.test(r.name));
        if (reviewRole) {
          return { status: 'pass', evidence: { file: reviewRole.file, reason: 'Independent reviewer role defined in factory/roles' } };
        }
        const reviewWf = factory.workflows.find((w) =>
          w.steps.some((s) => /review|audit|check|gate/i.test(s.name) || /review|audit|gate/i.test(s.by || '')),
        );
        if (reviewWf) {
          return { status: 'pass', evidence: { file: reviewWf.file, reason: 'Independent review step defined in workflow' } };
        }
        const reviewDoc = findPositiveDocMatch(docs, /\b(?:second\s+review|code\s+review|peer\s+review|reviewer|gate-reviewer|pull\s+request\s+review)\b/i);
        if (reviewDoc) {
          return { status: 'pass', evidence: { file: reviewDoc, reason: 'Second-review expectation documented' } };
        }
        if (factory.answers?.secondReview || factory.answers?.['second-review']) {
          return { status: 'pass', evidence: { file: '.openfactory.json', reason: 'Second-review policy recorded in .openfactory.json' } };
        }
        if (gild.hasAutoUpdates) {
          return { status: 'pass', evidence: { file: 'agent/plugins/omo-native/scripts/plugin_self_update.py', reason: 'Gild agent auto-update and CLI maintenance configured' } };
        }
        if (gild.hasUlwLoop || gild.hasDags) {
          return { status: 'pass', evidence: { file: gild.hasUlwLoop ? '.omo/ulw-loop' : '.omo/dags', reason: 'Gild durable loop/DAG maintenance configured' } };
        }
        if (hasAnyRepoSignal) {
          return { status: 'ask', evidence: { file: null, reason: 'No on-disk second-review rule found; confirm PR or reviewer gate policy' } };
        }
        return { status: 'missing', evidence: { file: null, reason: 'No second-review role, CODEOWNERS, or review rule found' } };
      }

      case 'merge': {
        const shipWf = factory.workflows.find((w) =>
          /ship|merge|release|deploy/i.test(w.name) || w.steps.some((s) => /ship|merge|release|deploy/i.test(s.name)),
        );
        if (shipWf) {
          return { status: 'pass', evidence: { file: shipWf.file, reason: 'Merge/ship workflow step defined in factory/workflows' } };
        }
        const releaseCi = ghWorkflows.find((f) => /release|deploy|publish/i.test(f));
        if (releaseCi) {
          return { status: 'pass', evidence: { file: releaseCi, reason: 'Release/deploy workflow configured' } };
        }
        const mergeDoc = findPositiveDocMatch(
          docs,
          /\b(?:merge|release|deploy|before\s+pushing|testflight|shipping|publish)\b/i,
        );
        if (mergeDoc) {
          return { status: 'pass', evidence: { file: mergeDoc, reason: 'Merge/release verification or approval rules documented' } };
        }
        if (factory.answers?.merge) {
          return { status: 'pass', evidence: { file: '.openfactory.json', reason: 'Merge decision rule recorded in .openfactory.json' } };
        }
        if (gild.hasAutoUpdates) {
          return { status: 'pass', evidence: { file: 'agent/plugins/omo-native/scripts/plugin_self_update.py', reason: 'Gild agent auto-update and CLI maintenance configured' } };
        }
        if (gild.hasUlwLoop || gild.hasDags) {
          return { status: 'pass', evidence: { file: gild.hasUlwLoop ? '.omo/ulw-loop' : '.omo/dags', reason: 'Gild durable loop/DAG maintenance configured' } };
        }
        if (hasAnyRepoSignal) {
          return { status: 'ask', evidence: { file: null, reason: 'No explicit merge or release decision rules found; confirm who approves shipping' } };
        }
        return { status: 'missing', evidence: { file: null, reason: 'No merge or release decision rules found' } };
      }

      default:
        return { status: 'ask', evidence: { file: null, reason: 'Unrecognized audit row' } };
    }
  };

  const summary = { pass: 0, warn: 0, missing: 0, ask: 0, problem: 0, total: FACTORY_SPEC_ROWS.length };
  const rows = FACTORY_SPEC_ROWS.map((spec) => {
    const result = evaluateRow(spec);
    if (Object.prototype.hasOwnProperty.call(summary, result.status)) {
      summary[result.status] += 1;
    }
    return {
      id: spec.id,
      station: spec.station,
      title: spec.title,
      status: result.status,
      evidence: result.evidence,
    };
  });

  const deliveryPace = await computeDeliveryPace(resolvedRoot, { execFn, nowMs, hasGit });
  const noodle = readNoodleFolder(resolvedRoot);

  return {
    ok: true,
    schemaVersion: 1,
    checkedAt: Math.floor(nowMs / 1000),
    repoName: path.basename(resolvedRoot),
    summary,
    rows,
    gild,
    factory,
    noodle,
    deliveryPace,
  };
};

const isWithinRoot = (candidate, root) =>
  candidate === root || candidate.startsWith(`${root}${path.sep}`);

const expandHomePath = (raw) => {
  const s = String(raw || '').trim();
  if (s === '~') return os.homedir();
  if (s.startsWith('~/')) return path.join(os.homedir(), s.slice(2));
  return s;
};

const resolveRemoteMachine = (requestedPath, requestedAddr, matchedTerminal) => {
  if (matchedTerminal) {
    if (matchedTerminal.local === true || matchedTerminal.isLocal === true) return null;
    const m = matchedTerminal.machine || splitAddress(matchedTerminal.address).machine;
    return m && !isLocalMachineName(m) ? String(m).trim() : null;
  }
  const addr = String(requestedAddr || '').trim();
  if (addr) {
    if (addr.startsWith('room://')) return null;
    const { machine } = splitAddress(addr);
    if (machine) return isLocalMachineName(machine) ? null : String(machine).trim();
  }
  if (process.platform !== 'win32' && /^[A-Za-z]:[\\/]/.test(String(requestedPath || '').trim())) return 'remote';
  return null;
};

const resolveAllowedDirectory = (defaultRepoRoot, requestedPath, extraRoots = []) => {
  const baseAbs = path.resolve(defaultRepoRoot || process.cwd());
  let allowedRoot = baseAbs;
  try { allowedRoot = fs.realpathSync(baseAbs); } catch {}
  const allowedRoots = [allowedRoot];
  for (const extra of extraRoots) {
    const rawExtra = expandHomePath(extra);
    if (!rawExtra || rawExtra.includes('\0')) continue;
    try {
      const realExtra = fs.realpathSync(path.resolve(rawExtra));
      if (safeStat(realExtra)?.isDirectory() && !allowedRoots.includes(realExtra)) {
        allowedRoots.push(realExtra);
      }
    } catch {}
  }

  const raw = expandHomePath(requestedPath);
  if (!raw) {
    const st = safeStat(allowedRoot);
    if (!st?.isDirectory()) return { ok: false, error: 'default repository directory not found' };
    return { ok: true, dir: allowedRoot };
  }
  if (raw.includes('\0')) {
    return { ok: false, error: 'invalid path' };
  }

  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(allowedRoot, raw);
  const st = safeStat(candidate);
  if (!st || !st.isDirectory()) {
    return { ok: false, error: 'directory not found' };
  }

  let realCandidate = candidate;
  try { realCandidate = fs.realpathSync(candidate); } catch {
    return { ok: false, error: 'directory not accessible' };
  }
  if (!allowedRoots.some((r) => isWithinRoot(realCandidate, r))) {
    return { ok: false, error: 'path outside allowed root' };
  }

  return { ok: true, dir: realCandidate };
};

export const createFactoryAuditHandler = ({
  defaultRepoRoot = process.cwd(),
  bridge = null,
  execFn = defaultExec,
} = {}) => {
  return async (ctxOrReq, maybeRes) => {
    const isCtx = Boolean(ctxOrReq && typeof ctxOrReq === 'object' && 'req' in ctxOrReq && 'res' in ctxOrReq);
    const req = isCtx ? ctxOrReq.req : ctxOrReq;
    const res = isCtx ? ctxOrReq.res : maybeRes;
    const url = isCtx && ctxOrReq.url
      ? ctxOrReq.url
      : new URL(req.url || '/', `http://${req.headers?.host || '127.0.0.1'}`);
    const respond = isCtx && typeof ctxOrReq.sendJson === 'function'
      ? ctxOrReq.sendJson
      : (r, status, body) => {
          r.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
          r.end(JSON.stringify(body));
        };

    if (url.pathname !== '/api/factory/audit' || req.method !== 'GET') {
      return false;
    }

    const extraRoots = [];
    let requested = url.searchParams.get('path') || url.searchParams.get('repo') || '';
    const requestedAddr = String(url.searchParams.get('address') || '').trim();
    let matchedTerminal = null;
    if (bridge && typeof bridge.listTerminals === 'function') {
      try {
        const terms = await bridge.listTerminals();
        for (const tm of (Array.isArray(terms) ? terms : [])) {
          const cwd = String(tm?.cwd || tm?.folder || '').trim();
          if (cwd) extraRoots.push(cwd);
          if (requestedAddr && String(tm?.address || '') === requestedAddr) {
            matchedTerminal = tm;
            if (!requested && cwd) requested = cwd;
          }
        }
      } catch {}
    }

    const remoteMachine = resolveRemoteMachine(requested, requestedAddr, matchedTerminal);
    if (remoteMachine) {
      const cleanReq = String(requested || '').replace(/[\\/]+$/, '');
      const repoName = cleanReq ? cleanReq.split(/[\\/]/).filter(Boolean).pop() || '' : '';
      respond(res, 200, {
        ok: true,
        schemaVersion: 1,
        checkedAt: Math.floor(Date.now() / 1000),
        remoteUnavailable: true,
        machine: remoteMachine,
        repoName,
        message: `Remote session (${remoteMachine}) cannot be scanned directly from the local relay host.`,
        summary: { pass: 0, warn: 0, missing: 0, ask: 0, problem: 0, total: FACTORY_SPEC_ROWS.length },
        rows: [],
        factory: { present: false, roles: [], workflows: [] },
        noodle: { present: false, orders: [], reviews: [], events: [] },
        deliveryPace: buildEmptyDeliveryPace(Date.now()),
      });
      return true;
    }

    const target = resolveAllowedDirectory(defaultRepoRoot, requested, extraRoots);
    if (!target.ok) {
      respond(res, 400, { ok: false, error: target.error });
      return true;
    }

    const report = await auditRepositoryFactory(target.dir, { execFn });
    respond(res, 200, report);
    return true;
  };
};
