import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildDoriReplyPayload, mergeDoriFeed } from '../server/dori-bridge.mjs';
import { createGithubAuth } from '../server/github-auth.mjs';
import { createHcBridge, foldTerminalsAndWorkspaces } from '../server/hc-bridge.mjs';
import { startServer } from '../server/index.mjs';

test('mergeDoriFeed and buildDoriReplyPayload isolate Slack threads with real channel/sender names', () => {
  const feed = mergeDoriFeed({
    inbound: [JSON.stringify({ id: 'm1', at: '2026-01-01T00:01:00Z', text: 'Direct hello' })],
    outbox: [JSON.stringify({ replyTo: 'm1', at: '2026-01-01T00:01:05Z', text: 'Direct answer' })],
    external: [{
      role: 'user', source: 'slack', sourceKind: 'mention', channel: 'C001', channelName: '#ops-alert',
      thread: '1700000000.100', threadTime: '11/15 07:13', threadRootText: 'Deploy status thread', threadRootAuthor: 'Alice',
      sender: 'U001', senderName: 'Bob', text: 'Is staging green?', at: '2026-01-01T00:02:00Z',
    }],
  }, 'TeamBot');
  assert.equal(feed.waiting, false);
  assert.equal(feed.threads.length, 1);
  assert.equal(feed.threads[0].channelName, '#ops-alert');
  assert.equal(feed.threads[0].topic, 'Deploy status thread');
  const payload = buildDoriReplyPayload('Staging is green', { source: 'slack', channel: 'C001', channelName: '#ops-alert', thread: '1700000000.100', mode: 'external' });
  assert.match(payload, /외부메신저 회신요청 \| slack · #ops-alert · 1700000000\.100/);
});

test('mobile gateway serves v0.0.2 state, chat, git (scope/remotes/commit), dags, diff, files, config, dori, and Bearer auth', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-gw-test-'));
  const sentCalls = [];
  const gitCalls = [];
  const dagInvalidations = [];
  const fakeBridge = {
    listMachines: async () => [{ name: null, label: 'This machine (local)', status: 'ready' }, { name: 'host-a', label: 'host-a', status: 'ready' }],
    listTerminals: async () => foldTerminalsAndWorkspaces([
      { address: 'host-a/t1', machine: 'host-a', name: 'Antigravity', cwd: '/work/proj-a', provider: 'agy', status: 'working', isAgent: true, parent: null },
      { address: 'host-a/t2', machine: 'host-a', name: 'Codex Worker', cwd: '/work/proj-a-wt', provider: 'codex', status: 'working', isAgent: true, parent: 'host-a/t1' },
    ]),
    getDori: async () => ({ detected: true, label: 'TeamBot', machine: 'host-a', address: 'dori://host-a', inbox: '/tmp/in', outbox: '/tmp/out' }),
    fetchDoriFeed: async () => ({ turns: [{ role: 'user', source: 'slack', channelName: '#eng', sender: 'Alice', text: 'Ping', at: '2026-01-01T00:00:00Z' }], threads: [{ key: 'slack|C1|1.0', channelName: '#eng', topic: 'Ping', externalCount: 1, followupCount: 0 }], waiting: false }),
    sendDori: async (_d, text, rt) => ({ ok: true, echoed: text, rt }),
    readScreen: async () => '> hi\nworking...',
    probeNative: async () => ({
      provider: 'agy', model: 'Gemini Carbon (High)', cycleMode: 'accept-edits', ctxPct: 38.5, ulwArmed: true, keywords: ['ULW'],
      quotas: [{ label: 'G5h', pct: 84, reset: '42m' }], activeTodoPreview: 'Ship mobile app',
      turns: [{ role: 'user', text: 'Build mobile', work: [] }, { role: 'agent', text: 'Building now', work: [{ name: 'edit_file', summary: 'main.dart' }] }],
    }),
    probeGit: async (_tm, opts) => {
      gitCalls.push(opts);
      return {
        isRepo: true, branch: 'main', headHash: 'a1b2c3d4', dirtyCount: 2,
        commits: [{ hash: 'a1b2c3d', fullHash: 'a1b2c3d4', parents: ['00112233'], head: true, refItems: [{ kind: 'branch', name: 'main', head: true }], subject: 'init' }],
        worktrees: [], prs: [], issues: [],
      };
    },
    probeGitCommit: async (_tm, sha) => ({ hash: sha, author: 'dev', date: '2026-12-24', message: 'feat: vector git', statLines: [' a.dart | 4 ++'] }),
    probeDags: async () => ({
      root: '/work/proj-a', activeCount: 1,
      runs: [{ key: 'wave2-run', name: 'Wave 2 Parity', kind: 'dag', status: 'running', total: 2, counts: { running: 1, completed: 1, failed: 0 }, nodes: [{ id: 'mobile', wave: 1, status: 'running', deps: [] }] }],
      library: [{ name: 'release-dag', description: 'Build & verify', nodeCount: 3 }],
    }),
    invalidateDag: async (_tm, key, target) => {
      dagInvalidations.push({ key, target });
      return { ok: true, removed: ['failed-node'] };
    },
    probeDiff: async () => ({ isRepo: true, files: [{ path: 'lib/main.dart', status: 'M', additions: 10, deletions: 2, patch: '@@ -1 +1 @@\n+ok' }] }),
    probeFiles: async () => ['lib/main.dart', 'pubspec.yaml'],
    probeSlash: async () => [{ name: '/goal', description: 'Run durable goal' }],
    readConfig: async () => ({ provider: 'agy', fields: [{ key: 'model', label: 'Model', value: 'Gemini Carbon (High)', options: ['Gemini Carbon (High)'] }] }),
    writeConfig: async (_tm, key, value) => ({ ok: true, key, value }),
    sendText: async (addr, text, force) => { sentCalls.push({ addr, text, force }); return { code: 0, stdout: 'ok', stderr: '' }; },
    sendKeys: async () => ({ code: 0, stdout: '', stderr: '' }),
  };

  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: fakeBridge, dataDir: tmp, authToken: 'secret-tok' });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.match(String(health.version), /^0\.[23]\./);

    const unauth = await fetch(`${base}/api/state`);
    assert.equal(unauth.status, 401);

    const hdrs = { authorization: 'Bearer secret-tok', 'content-type': 'application/json' };
    const st = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(st.version, '0.2.6');
    assert.equal(st.rootAgents.length, 1);

    const git = await (await fetch(`${base}/api/git?address=host-a/t1&scope=current&remotes=0`, { headers: hdrs })).json();
    assert.equal(git.branch, 'main');
    assert.equal(git.dirtyCount, 2);
    assert.deepEqual(git.commits[0].parents, ['00112233']);
    assert.equal(git.commits[0].refItems[0].name, 'main');
    assert.deepEqual(gitCalls[0], { scope: 'current', remotes: '0' });

    const cm = await (await fetch(`${base}/api/git/commit?address=host-a/t1&sha=a1b2c3d`, { headers: hdrs })).json();
    assert.equal(cm.hash, 'a1b2c3d');
    assert.equal(cm.statLines.length, 1);

    const dags = await (await fetch(`${base}/api/dags?address=host-a/t1`, { headers: hdrs })).json();
    assert.equal(dags.activeCount, 1);
    assert.equal(dags.runs[0].key, 'wave2-run');

    const inv = await (await fetch(`${base}/api/dags/invalidate`, {
      method: 'POST', headers: hdrs, body: JSON.stringify({ address: 'host-a/t1', key: 'wave2-run', target: 'failed' }),
    })).json();
    assert.equal(inv.ok, true);
    assert.deepEqual(dagInvalidations[0], { key: 'wave2-run', target: 'failed' });

    const sendRes = await (await fetch(`${base}/api/send`, { method: 'POST', headers: hdrs, body: JSON.stringify({ address: 'host-a/t1', text: 'Hello' }) })).json();
    assert.equal(sendRes.ok, true);
    assert.deepEqual(sentCalls[0], { addr: 'host-a/t1', text: 'Hello', force: true });
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('git_probe.py and dag_probe.py extract parents/dirtyCount/refItems and invalidate failed DAG cache via createHcBridge', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-probes-test-'));
  try {
    const g = (...args) => execFileSync('git', args, { cwd: tmp, env: { ...process.env, GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.com' } });
    g('init', '-b', 'main');
    fs.writeFileSync(path.join(tmp, '.git', 'empty-excludes'), '');
    g('config', 'core.excludesFile', path.join(tmp, '.git', 'empty-excludes'));
    fs.writeFileSync(path.join(tmp, 'a.txt'), 'one\n');
    g('add', 'a.txt');
    g('commit', '-m', 'base commit');
    g('checkout', '-b', 'feat/vec');
    fs.writeFileSync(path.join(tmp, 'b.txt'), 'two\n');
    g('add', 'b.txt');
    g('commit', '-m', 'feature commit');
    g('checkout', 'main');
    fs.writeFileSync(path.join(tmp, 'c.txt'), 'three\n');
    g('add', 'c.txt');
    g('commit', '-m', 'mainline commit');
    g('merge', '--no-ff', 'feat/vec', '-m', 'merge feature');
    fs.writeFileSync(path.join(tmp, 'dirty.txt'), 'untracked\n');

    const runsDir = path.join(tmp, '.omo', 'dags', 'runs');
    fs.mkdirSync(runsDir, { recursive: true });
    fs.writeFileSync(path.join(runsDir, 'sample-run.json'), JSON.stringify({
      key: 'sample-run', name: 'Sample DAG', kind: 'dag',
      nodes: {
        n1: { status: 'completed', wave: 1, route: 'quick', deps: [] },
        n2: { status: 'failed', wave: 2, route: 'deep-low', deps: ['n1'], error: 'boom' },
      },
    }));

    const bridge = createHcBridge();
    const tm = { address: 't-local', provider: 'generic', cwd: tmp };
    const gitOut = await bridge.probeGit(tm, { scope: 'all', remotes: '1' });
    assert.equal(gitOut.isRepo, true);
    assert.equal(gitOut.dirtyCount, 2);
    const mergeRow = gitOut.commits.find((c) => !c.graphOnly);
    assert.equal(mergeRow.parents.length, 2);
    assert.equal(mergeRow.refItems.some((r) => r.kind === 'branch' && r.name === 'main' && r.head), true);

    const detail = await bridge.probeGitCommit(tm, mergeRow.hash);
    assert.equal(detail.message.includes('merge feature'), true);

    const dagBefore = await bridge.probeDags(tm);
    assert.equal(dagBefore.runs.length, 1);
    assert.equal(dagBefore.runs[0].counts.failed, 1);

    const inv = await bridge.invalidateDag(tm, 'sample-run', 'failed');
    assert.equal(inv.ok, true);
    assert.deepEqual(inv.removed, ['n2']);

    const dagAfter = await bridge.probeDags(tm);
    assert.equal(dagAfter.runs[0].total, 1);
    assert.equal(dagAfter.runs[0].counts.failed, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('git_probe.py discovers Git submodules (VS Code style) and probeGit(subRepo) switches safely', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-submod-test-'));
  const subSrc = path.join(base, 'sub-origin');
  const superDir = path.join(base, 'super');
  fs.mkdirSync(subSrc, { recursive: true });
  fs.mkdirSync(superDir, { recursive: true });
  try {
    const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.com' };
    const runG = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv });
    runG(subSrc, 'init', '-b', 'main');
    fs.writeFileSync(path.join(subSrc, 'lib.txt'), 'sub v1\n');
    runG(subSrc, 'add', 'lib.txt');
    runG(subSrc, 'commit', '-m', 'submodule initial commit');

    runG(superDir, 'init', '-b', 'main');
    fs.writeFileSync(path.join(superDir, 'root.txt'), 'root\n');
    runG(superDir, 'add', 'root.txt');
    runG(superDir, 'commit', '-m', 'superproject initial commit');
    runG(superDir, '-c', 'protocol.file.allow=always', 'submodule', 'add', subSrc, 'libs/sub');
    runG(superDir, 'commit', '-m', 'add libs/sub submodule');

    const bridge = createHcBridge();
    const tm = { address: 't-submod', provider: 'generic', cwd: superDir };
    const rootOut = await bridge.probeGit(tm, { scope: 'all', remotes: '0' });
    assert.equal(rootOut.isRepo, true);
    assert.equal(Array.isArray(rootOut.submodules), true);
    assert.equal(rootOut.submodules.length, 1);
    assert.equal(rootOut.submodules[0].relPath, 'libs/sub');
    assert.equal(rootOut.submodules[0].branch, 'main');
    assert.equal(rootOut.submodules[0].status, 'clean');

    const subOut = await bridge.probeGit(tm, { scope: 'all', remotes: '0', subRepo: 'libs/sub' });
    assert.equal(subOut.isRepo, true);
    assert.equal(subOut.repoName, 'sub');
    assert.equal(subOut.commits.some((c) => String(c.subject || '').includes('submodule initial commit')), true);

    // R5-M02: terminal opened in nested subdirectory (super/src) still resolves libs/sub relative to superproject root for overview AND commit detail
    const nestedDir = path.join(superDir, 'src');
    fs.mkdirSync(nestedDir, { recursive: true });
    const tmNested = { address: 't-submod-nested', provider: 'generic', cwd: nestedDir };
    const nestedSubOut = await bridge.probeGit(tmNested, { scope: 'all', remotes: '0', subRepo: 'libs/sub' });
    assert.equal(nestedSubOut.isRepo, true);
    assert.equal(nestedSubOut.repoName, 'sub');
    const subCommit = nestedSubOut.commits.find((c) => String(c.subject || '').includes('submodule initial commit'));
    assert.ok(subCommit?.hash);
    const nestedDetail = await bridge.probeGitCommit(tmNested, subCommit.hash, 'libs/sub');
    assert.equal(String(nestedDetail.message || '').includes('submodule initial commit'), true);

    const traversalOut = await bridge.probeGit(tm, { scope: 'all', remotes: '0', subRepo: '../../etc' });
    assert.equal(traversalOut.repoName, 'super');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('createHcBridge coalesces concurrent listTerminals and probeNative calls within TTL', async () => {
  let lsCalls = 0;
  let pyCalls = 0;
  const mockExec = async (cmd, args) => {
    await new Promise((r) => setTimeout(r, 15));
    if (cmd === 'hc' && args[0] === 'ls') {
      lsCalls += 1;
      return { code: 0, stdout: JSON.stringify([{ address: 't1', name: 'agy', cwd: '/work/a', status: 'working', foreground: { name: 'agy', cwd: '/work/a', pid: 10 } }]), stderr: '' };
    }
    pyCalls += 1;
    return { code: 0, stdout: JSON.stringify({ provider: 'agy', resolvedCwd: '/work/a', convId: 'c1', turns: [] }), stderr: '' };
  };
  const bridge = createHcBridge(mockExec);
  const [l1, l2, l3] = await Promise.all([bridge.listTerminals(), bridge.listTerminals(), bridge.listTerminals()]);
  assert.equal(lsCalls, 1);
  assert.equal(l1.length, 1);
  assert.equal(l2.length, 1);
  assert.equal(l3.length, 1);

  const tm = { address: 't1', provider: 'agy', cwd: '/work/a', fgPid: 10, createdMs: 1, workspace: 'a' };
  const [p1, p2, p3] = await Promise.all([bridge.probeNative(tm), bridge.probeNative(tm), bridge.probeNative(tm)]);
  assert.equal(pyCalls, 1);
  assert.equal(p1.convId, 'c1');
  assert.equal(p2.convId, 'c1');
  assert.equal(p3.convId, 'c1');
});

test('Ovis-style GitHub App Device Flow enforces manifest setup, verifier, slow_down, allowlist, and per-device revocation', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-gh-auth-'));
  let pollStep = 0;
  let userLogin = 'owner-dev';
  const mockFetch = async (url) => {
    const s = String(url);
    if (s.includes('/app-manifests/')) return { ok: true, json: async () => ({ client_id: 'Iv23liTestApp0001', slug: 'herdr-test-app' }) };
    if (s.includes('/login/device/code')) return { ok: true, json: async () => ({ device_code: 'dc_1', user_code: 'ABCD-1234', interval: 5, expires_in: 600 }) };
    if (s.includes('/login/oauth/access_token')) {
      pollStep += 1;
      if (pollStep === 1) return { ok: true, json: async () => ({ error: 'authorization_pending' }) };
      if (pollStep === 2) return { ok: true, json: async () => ({ error: 'slow_down' }) };
      return { ok: true, json: async () => ({ access_token: 'ghu_mock_tok' }) };
    }
    if (s.includes('api.github.com/user')) return { ok: true, json: async () => ({ login: userLogin }) };
    return { ok: false, json: async () => ({ error: 'unexpected' }) };
  };
  const githubAuth = createGithubAuth({ dataDir: tmp, allowedUsers: ['owner-dev'], fetchFn: mockFetch, detectOwnerFn: async () => 'owner-dev' });
  const stubBridge = { listMachines: async () => [], listTerminals: async () => [], getDori: async () => null };
  const server = await startServer({ host: '127.0.0.1', port: 0, bridge: stubBridge, dataDir: tmp, authToken: '', githubAuth });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const startBefore = await fetch(`${base}/api/auth/github/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(startBefore.status, 503);

    const setupHtml = await (await fetch(`${base}/setup/github-app`)).text();
    assert.match(setupHtml, /github\.com\/settings\/apps\/new/);

    const cbRes = await fetch(`${base}/setup/github-app/callback?code=man_code_1`);
    assert.equal(cbRes.status, 200);
    assert.equal((await (await fetch(`${base}/api/health`)).json()).githubAuthEnabled, true);
    assert.equal((await fetch(`${base}/api/state`)).status, 401);

    const hijack = await fetch(`${base}/setup/github-app/client-id`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: 'Iv23liHijack9999' }) });
    assert.equal(hijack.status, 403);

    const started = await (await fetch(`${base}/api/auth/github/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceName: 'Test Flip' }) })).json();
    assert.equal(started.ok, true);
    assert.equal(started.userCode, 'ABCD-1234');

    const badVer = await fetch(`${base}/api/auth/github/poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flowId: started.flowId, verifier: 'wrong' }) });
    assert.equal(badVer.status, 403);

    const p1 = await (await fetch(`${base}/api/auth/github/poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flowId: started.flowId, verifier: started.verifier }) })).json();
    assert.equal(p1.status, 'pending');
    const p2 = await (await fetch(`${base}/api/auth/github/poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flowId: started.flowId, verifier: started.verifier }) })).json();
    assert.equal(p2.interval, 10);
    const p3 = await (await fetch(`${base}/api/auth/github/poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flowId: started.flowId, verifier: started.verifier }) })).json();
    assert.equal(p3.status, 'authorized');
    assert.equal(p3.login, 'owner-dev');
    assert.match(p3.token, /^hcm_/);

    const authed = { authorization: `Bearer ${p3.token}`, 'content-type': 'application/json' };
    assert.equal((await fetch(`${base}/api/state`, { headers: authed })).status, 200);
    const devs = await (await fetch(`${base}/api/auth/devices`, { headers: authed })).json();
    assert.equal(devs.devices.length, 1);
    assert.equal(devs.devices[0].current, true);

    assert.equal((await fetch(`${base}/api/auth/devices/revoke`, { method: 'POST', headers: authed, body: JSON.stringify({ id: p3.deviceId }) })).status, 200);
    assert.equal((await fetch(`${base}/api/state`, { headers: authed })).status, 401);

    userLogin = 'intruder-user';
    pollStep = 3;
    const s2 = await (await fetch(`${base}/api/auth/github/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
    const denied = await fetch(`${base}/api/auth/github/poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flowId: s2.flowId, verifier: s2.verifier }) });
    assert.equal(denied.status, 403);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
