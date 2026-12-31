import {
  FACTORY_SPEC_ROWS, baseP, computeDeliveryPace, findDocMatch, findPositiveDocMatch,
  isDirStat, isFileStat, joinP, parseWorkflowMarkdown, redactSecretsDeep, redactSecretsInString,
  safeJson, safeList, safeRead, safeStat, scanInlineSecrets,
} from './factory-audit-helpers.js';

export { FACTORY_SPEC_ROWS, findPositiveDocMatch, parseWorkflowMarkdown, redactSecretsDeep, redactSecretsInString };

const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'Cargo.lock', 'pubspec.lock', 'poetry.lock', 'uv.lock', 'go.sum', 'Gemfile.lock'];
const TEST_DIRS = ['tests', 'test', '__tests__', 'spec'];
const SUBROOTS = ['services', 'apps', 'packages', 'core', 'crates', 'libs'];
const DOC_FILES = ['AGENTS.md', 'CLAUDE.md', 'README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'PRINCIPLES.md', 'docs/PRINCIPLES.md', 'DESIGN.md', 'ARCHITECTURE.md', 'factory/principles.md', 'factory/upkeep.md', 'factory/tools.md'];

const findLockfile = async (fs, root) => {
  for (const n of LOCKFILES) if (isFileStat(await safeStat(fs, joinP(root, n)))) return n;
  for (const sub of SUBROOTS) {
    if (!isDirStat(await safeStat(fs, joinP(root, sub)))) continue;
    for (const ch of await safeList(fs, joinP(root, sub))) {
      for (const n of LOCKFILES) if (isFileStat(await safeStat(fs, joinP(root, `${sub}/${ch}/${n}`)))) return `${sub}/${ch}/${n}`;
    }
  }
  return null;
};

const findTestSuite = async (fs, root) => {
  let emptyDir = null;
  const probe = async (rel) => {
    if (!isDirStat(await safeStat(fs, joinP(root, rel)))) return null;
    const hit = { rel, hasFiles: (await safeList(fs, joinP(root, rel))).some((n) => !n.startsWith('.')) };
    if (!hit.hasFiles && !emptyDir) emptyDir = hit;
    return hit.hasFiles ? hit : null;
  };
  for (const n of TEST_DIRS) { const h = await probe(n); if (h) return h; }
  for (const sub of SUBROOTS) {
    if (!isDirStat(await safeStat(fs, joinP(root, sub)))) continue;
    for (const ch of await safeList(fs, joinP(root, sub))) {
      for (const n of TEST_DIRS) { const h = await probe(`${sub}/${ch}/${n}`); if (h) return h; }
    }
  }
  return emptyDir;
};

export const auditDesktopFactory = async (cwd, { fs, exec, nowMs = Date.now() } = {}) => {
  const root = String(cwd || '').trim().replace(/[\\/]+$/, '');
  const hasGit = Boolean(await safeStat(fs, joinP(root, '.git')));
  const hasFactory = isDirStat(await safeStat(fs, joinP(root, 'factory')));
  const openJson = await safeJson(fs, joinP(root, '.openfactory.json'));
  const factoryJson = hasFactory ? await safeJson(fs, joinP(root, 'factory/factory.json')) : null;
  const roles = [], workflows = [], extensions = [], docs = new Map();

  for (const rel of DOC_FILES) {
    const txt = await safeRead(fs, joinP(root, rel));
    if (txt && txt.trim()) docs.set(rel, txt);
  }
  if (hasFactory) {
    for (const f of (await safeList(fs, joinP(root, 'factory/roles'))).filter((n) => /\.md$/i.test(n))) {
      const rel = `factory/roles/${f}`, txt = (await safeRead(fs, joinP(root, rel))) || '';
      const name = f.replace(/\.md$/i, ''), m = txt.match(/^#\s+(.+?)\s*$/m);
      roles.push({ name, file: rel, title: m ? m[1].trim() : name });
      if (txt.trim()) docs.set(rel, txt);
    }
    for (const f of (await safeList(fs, joinP(root, 'factory/workflows'))).filter((n) => /\.md$/i.test(n))) {
      const rel = `factory/workflows/${f}`, txt = (await safeRead(fs, joinP(root, rel))) || '';
      workflows.push({ name: f.replace(/\.md$/i, ''), file: rel, steps: parseWorkflowMarkdown(txt) });
      if (txt.trim()) docs.set(rel, txt);
    }
    for (const f of await safeList(fs, joinP(root, 'factory/extensions'))) extensions.push({ name: f, file: `factory/extensions/${f}` });
  }

  const secretHit = await scanInlineSecrets(fs, root, hasFactory);
  const ghWfs = (await safeList(fs, joinP(root, '.github/workflows'))).filter((n) => /\.ya?ml$/i.test(n)).map((n) => `.github/workflows/${n}`);
  const pkg = await safeJson(fs, joinP(root, 'package.json'));
  const hasPkgTest = Boolean(pkg?.scripts?.test && !/no test specified/i.test(String(pkg.scripts.test)));
  const existsFile = async (list) => { for (const f of list) if (isFileStat(await safeStat(fs, joinP(root, f)))) return f; return null; };
  let verifyFile = await existsFile(['scripts/verify-local.sh', 'scripts/verify.sh', 'Makefile', '.gitlab-ci.yml']);
  if (!verifyFile && ghWfs.length) verifyFile = ghWfs[0];
  if (!verifyFile && (pkg?.scripts?.verify || pkg?.scripts?.check || pkg?.scripts?.lint || hasPkgTest)) verifyFile = 'package.json';

  const lockfile = await findLockfile(fs, root);
  const testSuite = await findTestSuite(fs, root);
  const answers = openJson?.answers && typeof openJson.answers === 'object' ? openJson.answers : openJson;
  const factory = redactSecretsDeep({ present: hasFactory || Boolean(openJson), factoryJson, roles, workflows, extensions, answers: answers || null });
  const gild = {
    hasAutoUpdates: Boolean(await existsFile(['agent/plugins/omo-native/scripts/plugin_self_update.py', 'agent/plugins/omo-native/scripts/tool_updates.py'])),
    hasEmbeddedMcp: Boolean(await existsFile(['agent/plugins/omo-native/mcp_config.json'])),
    hasGateReviewer: Boolean(await existsFile(['agent/plugins/omo-native/agents/gate-reviewer.md'])),
    hasUlwLoop: isDirStat(await safeStat(fs, joinP(root, '.omo/ulw-loop'))),
    hasDags: isDirStat(await safeStat(fs, joinP(root, '.omo/dags'))),
    hasPlans: isDirStat(await safeStat(fs, joinP(root, '.omo/plans'))),
  };
  const anySig = hasGit || factory.present || docs.size > 0 || Boolean(verifyFile) || Boolean(lockfile);

  const evalRow = async (spec) => {
    switch (spec.id) {
      case 'upkeep': {
        const f = await existsFile(['.github/dependabot.yml', '.github/dependabot.yaml', 'renovate.json', '.renovaterc.json', 'factory/upkeep.md']);
        if (f) return { status: 'pass', evidence: { file: f, reason: 'Scheduled upkeep configured' } };
        for (const g of ghWfs) if (/\b(?:schedule|cron)\s*:/i.test((await safeRead(fs, joinP(root, g))) || '')) return { status: 'pass', evidence: { file: g, reason: 'Scheduled cron detected' } };
        const wf = workflows.find((w) => /upkeep|schedule|maint/i.test(w.name));
        if (wf) return { status: 'pass', evidence: { file: wf.file, reason: 'Upkeep workflow defined' } };
        if (factory.factoryJson?.upkeep || factory.factoryJson?.schedule || factory.answers?.upkeep) return { status: 'pass', evidence: { file: factory.factoryJson ? 'factory/factory.json' : '.openfactory.json', reason: 'Upkeep declared in config' } };
        if (gild.hasAutoUpdates) return { status: 'pass', evidence: { file: 'agent/plugins/omo-native/scripts/plugin_self_update.py', reason: 'Gild agent auto-update configured' } };
        if (gild.hasUlwLoop || gild.hasDags) return { status: 'pass', evidence: { file: gild.hasUlwLoop ? '.omo/ulw-loop' : '.omo/dags', reason: 'Gild durable loop/DAG configured' } };
        return { status: anySig ? 'ask' : 'missing', evidence: { file: null, reason: anySig ? 'No upkeep file found' : 'No upkeep config' } };
      }
      case 'tools': {
        if (secretHit) return { status: 'problem', evidence: { file: secretHit.file, reason: `Inline secret (${secretHit.kind}) detected` } };
        const f = await existsFile(['.mcp.json', 'mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', 'factory/tools.json', 'factory/tools.md']);
        if (f) return { status: 'pass', evidence: { file: f, reason: 'Tool config without inline keys' } };
        if (gild.hasEmbeddedMcp) return { status: 'pass', evidence: { file: 'agent/plugins/omo-native/mcp_config.json', reason: 'Gild MCP config (no inline keys)' } };
        if (extensions.length) return { status: 'pass', evidence: { file: extensions[0].file, reason: 'Factory extensions present' } };
        const doc = findDocMatch(docs, /\bmcp\b|\btools?\b|\bcli\b|\bscripts\/|\bflutter\b|\bnode\b|\bcargo\b/i);
        return doc ? { status: 'pass', evidence: { file: doc, reason: 'Tooling documented (no inline keys)' } } : { status: 'missing', evidence: { file: null, reason: 'No tool config or doc' } };
      }
      case 'principles': {
        const d = ['PRINCIPLES.md', 'docs/PRINCIPLES.md', 'SECURITY.md', 'DESIGN.md', 'ARCHITECTURE.md', 'factory/principles.md'].find((x) => docs.has(x))
          || findDocMatch(docs, /\b(?:principles?|guardrails?|security|neutrality|hygiene|architecture|design|conventions?)\b/i);
        return d ? { status: 'pass', evidence: { file: d, reason: 'Principles documented' } } : (docs.has('README.md') ? { status: 'warn', evidence: { file: 'README.md', reason: 'README only' } } : { status: 'missing', evidence: { file: null, reason: 'No principles doc' } });
      }
      case 'instructions': {
        const d = ['AGENTS.md', 'CLAUDE.md'].find((x) => docs.has(x));
        if (d) return { status: 'pass', evidence: { file: d, reason: 'Shared instructions present' } };
        if (roles.length) return { status: 'pass', evidence: { file: roles[0].file, reason: `${roles.length} role file(s)` } };
        if (gild.hasPlans) return { status: 'pass', evidence: { file: '.omo/plans', reason: 'Gild workspace plans present' } };
        return docs.has('README.md') || docs.has('CONTRIBUTING.md') ? { status: 'warn', evidence: { file: docs.has('CONTRIBUTING.md') ? 'CONTRIBUTING.md' : 'README.md', reason: 'Human docs only' } } : { status: 'missing', evidence: { file: null, reason: 'No agent instructions' } };
      }
      case 'safety': {
        const wf = workflows.find((w) => w.steps.some((s) => Boolean(s.asks)));
        if (wf) return { status: 'pass', evidence: { file: wf.file, reason: 'Workflow approval gates defined' } };
        const d = findDocMatch(docs, /\b(?:guardrails?|never\s+(?:commit|hardcode|flip|push|force|run)|do\s+not|forbidden|destructive|secret|approval|compliance|safety)\b/i);
        return d ? { status: 'pass', evidence: { file: d, reason: 'Safety guardrails documented' } } : { status: anySig ? 'ask' : 'missing', evidence: { file: null, reason: anySig ? 'Confirm risky-action rules' : 'No safety rules' } };
      }
      case 'fresh-copy': {
        const miss = [!hasGit && '.git', !lockfile && 'lockfile', !verifyFile && 'verify/CI'].filter(Boolean);
        if (!miss.length) return { status: 'pass', evidence: { file: lockfile, reason: `git + ${lockfile} + ${verifyFile}` } };
        return miss.length < 3 ? { status: 'warn', evidence: { file: lockfile || verifyFile, reason: `Missing: ${miss.join(', ')}` } } : { status: 'missing', evidence: { file: null, reason: 'Missing .git, lockfile, verify/CI' } };
      }
      case 'self-check': {
        if (testSuite?.hasFiles) return { status: 'pass', evidence: { file: testSuite.rel, reason: 'Test suite present' } };
        if (verifyFile && (verifyFile.includes('verify') || hasPkgTest)) return { status: 'pass', evidence: { file: verifyFile, reason: 'Self-check script present' } };
        return testSuite || verifyFile ? { status: 'warn', evidence: { file: testSuite?.rel || verifyFile, reason: 'No active tests' } } : { status: 'missing', evidence: { file: null, reason: 'No test suite' } };
      }
      case 'second-review': {
        const f = await existsFile(['CODEOWNERS', '.github/CODEOWNERS', '.github/pull_request_template.md']);
        if (f) return { status: 'pass', evidence: { file: f, reason: 'Review config present' } };
        if (gild.hasGateReviewer) return { status: 'pass', evidence: { file: 'agent/plugins/omo-native/agents/gate-reviewer.md', reason: 'Gild gate-reviewer configured' } };
        const r = roles.find((x) => /review|audit|qa|gate/i.test(x.name));
        if (r) return { status: 'pass', evidence: { file: r.file, reason: 'Reviewer role defined' } };
        const wf = workflows.find((w) => w.steps.some((s) => /review|audit|check|gate/i.test(s.name) || /review|audit|gate/i.test(s.by || '')));
        if (wf) return { status: 'pass', evidence: { file: wf.file, reason: 'Review workflow step defined' } };
        const d = findPositiveDocMatch(docs, /\b(?:second\s+review|code\s+review|peer\s+review|reviewer|gate-reviewer|pull\s+request\s+review)\b/i);
        if (d) return { status: 'pass', evidence: { file: d, reason: 'Review rule documented' } };
        if (factory.answers?.secondReview || factory.answers?.['second-review']) return { status: 'pass', evidence: { file: '.openfactory.json', reason: 'Review policy in config' } };
        return { status: anySig ? 'ask' : 'missing', evidence: { file: null, reason: anySig ? 'Confirm second-review policy' : 'No second-review rule' } };
      }
      default: {
        const wf = workflows.find((w) => /ship|merge|release|deploy/i.test(w.name) || w.steps.some((s) => /ship|merge|release|deploy/i.test(s.name)));
        if (wf) return { status: 'pass', evidence: { file: wf.file, reason: 'Ship/merge workflow defined' } };
        const rel = ghWfs.find((f) => /release|deploy|publish/i.test(f));
        if (rel) return { status: 'pass', evidence: { file: rel, reason: 'Release workflow configured' } };
        const d = findPositiveDocMatch(docs, /\b(?:merge|release|deploy|before\s+pushing|testflight|shipping|publish)\b/i);
        if (d) return { status: 'pass', evidence: { file: d, reason: 'Merge/release rule documented' } };
        if (factory.answers?.merge) return { status: 'pass', evidence: { file: '.openfactory.json', reason: 'Merge rule in config' } };
        return { status: anySig ? 'ask' : 'missing', evidence: { file: null, reason: anySig ? 'Confirm merge/release rules' : 'No merge rule' } };
      }
    }
  };

  const summary = { pass: 0, warn: 0, missing: 0, ask: 0, problem: 0, total: FACTORY_SPEC_ROWS.length };
  const stations = { find: { pass: 0, total: 0 }, build: { pass: 0, total: 0 }, check: { pass: 0, total: 0 }, ship: { pass: 0, total: 0 } };
  const rows = [];
  for (const spec of FACTORY_SPEC_ROWS) {
    const res = await evalRow(spec);
    summary[res.status] = (summary[res.status] || 0) + 1;
    stations[spec.station].total += 1;
    if (res.status === 'pass') stations[spec.station].pass += 1;
    rows.push({ ...spec, ...res });
  }
  const deliveryPace = await computeDeliveryPace(root, exec, nowMs, hasGit);
  return { ok: true, schemaVersion: 1, checkedAt: Math.floor(nowMs / 1000), repoName: baseP(root), summary, stations, rows, gild, factory, deliveryPace };
};

export const ensureFactoryAuditLoaded = (view, insp, cx, force = false, deps = {}) => {
  const cwd = String(insp?.cwd || insp?.folder || '').trim();
  const machine = insp?.machine && insp.machine !== 'local' ? String(insp.machine).trim() : '';
  const key = `${machine || 'local'}|${cwd}`;
  const st = view.factoryAuditState || (view.factoryAuditState = { key: '', loading: false, data: null, error: '', loadedAt: 0 });
  if (!cwd) { st.key = key; st.loading = false; st.data = null; st.error = ''; return st; }
  if (machine) { st.key = key; st.loading = false; st.data = null; st.error = '로컬 저장소만 감사 가능'; return st; }
  if (!force && st.key === key && (st.loading || (st.data && (Date.now() - st.loadedAt) < 60000))) return st;
  st.key = key; st.loading = true; st.error = '';
  const task = async (nextCx) => {
    try {
      const report = await auditDesktopFactory(cwd, { fs: deps.fs, exec: deps.exec });
      if (view.factoryAuditState?.key === key) { st.data = report; st.loadedAt = Date.now(); st.error = ''; }
    } catch (err) {
      if (view.factoryAuditState?.key === key) st.error = String(err?.message || err).slice(0, 140);
    } finally {
      if (view.factoryAuditState?.key === key) st.loading = false;
      nextCx?.notify?.();
    }
  };
  if (cx?.spawn) cx.spawn(task);
  return st;
};
