import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildDoriReplyPayload, mergeDoriFeed } from '../server/dori-bridge.mjs';
import { foldTerminalsAndWorkspaces, isAgentTerminal, splitAddress } from '../server/hc-bridge.mjs';
import { startServer } from '../server/index.mjs';

test('foldTerminalsAndWorkspaces folds live child sub-lanes under root parent and excludes non-agents', () => {
  assert.equal(isAgentTerminal({ foreground: { name: 'mole' }, status: 'idle' }), false);
  assert.equal(isAgentTerminal({ foreground: { name: 'agy' }, status: 'working' }), true);
  assert.deepEqual(splitAddress('dori://host-a'), { machine: 'host-a', bare: 'dori://host-a', isDori: true });

  const folded = foldTerminalsAndWorkspaces([
    { address: 'host-a/t1', cwd: '/work/app-one', name: 'agy', isAgent: true, parent: null },
    { address: 'host-a/t2', cwd: '/work/app-one-wt', name: 'codex', isAgent: true, parent: 'host-a/t1' },
    { address: 'host-a/t3', cwd: '/work/app-two', name: 'agy', isAgent: true, parent: null },
  ]);
  const roots = folded.filter((t) => !t.isSubAgent);
  assert.deepEqual(roots.map((t) => [t.address, t.workspace, t.children.length]), [
    ['host-a/t1', 'app-one', 1],
    ['host-a/t3', 'app-two', 0],
  ]);
});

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

test('mobile gateway serves v0.0.1 state, chat, git, diff, files, config, dori, force-send, and Bearer auth', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-gw-test-'));
  const sentCalls = [];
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
    probeGit: async () => ({ isRepo: true, branch: 'main', commits: [{ hash: 'a1b2c3d', graph: '*', subject: 'init' }], worktrees: [], prs: [], issues: [] }),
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
    const unauth = await fetch(`${base}/api/state`);
    assert.equal(unauth.status, 401);

    const hdrs = { authorization: 'Bearer secret-tok', 'content-type': 'application/json' };
    const st = await (await fetch(`${base}/api/state`, { headers: hdrs })).json();
    assert.equal(st.version, '0.0.1');
    assert.equal(st.rootAgents.length, 1);
    assert.equal(st.rootAgents[0].children.length, 1);
    assert.equal(st.dori.label, 'TeamBot');

    const chat = await (await fetch(`${base}/api/chat?address=host-a/t1`, { headers: hdrs })).json();
    assert.equal(chat.native.model, 'Gemini Carbon (High)');
    assert.equal(chat.native.ulwArmed, true);
    assert.equal(chat.turns[1].workSummary, '1 edit');

    const doriChat = await (await fetch(`${base}/api/chat?address=dori://host-a`, { headers: hdrs })).json();
    assert.equal(doriChat.threads[0].channelName, '#eng');

    const git = await (await fetch(`${base}/api/git?address=host-a/t1`, { headers: hdrs })).json();
    assert.equal(git.branch, 'main');

    const files = await (await fetch(`${base}/api/files?address=host-a/t1&q=main`, { headers: hdrs })).json();
    assert.deepEqual(files.files, ['lib/main.dart']);

    const sendRes = await (await fetch(`${base}/api/send`, { method: 'POST', headers: hdrs, body: JSON.stringify({ address: 'host-a/t1', text: 'Hello' }) })).json();
    assert.equal(sendRes.ok, true);
    assert.deepEqual(sentCalls[0], { addr: 'host-a/t1', text: 'Hello', force: true });
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
