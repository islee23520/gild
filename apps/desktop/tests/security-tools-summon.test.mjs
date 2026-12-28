import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { HTML_BUNDLE_PY, HTML_RENDER_PY } from '../mods/chat-layout/lib/html-render-py.js';

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import { parseCrossAgentSummon } from '../mods/chat-layout/lib/agent-summon.js';
import { buildHerdrAgentsModel } from '../mods/chat-layout/lib/sidebar-herdr-model.js';
import { collectWorkspaceToolTerminals, setRightSidebarToolTerminal } from '../mods/chat-layout/lib/workspace-tools.js';

test('HTML_BUNDLE_PY blocks parent directory traversal and symlink escapes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-sec-bundle-'));
  const sub = path.join(tmp, 'artifact');
  fs.mkdirSync(sub, { recursive: true });
  const secretFile = path.join(tmp, 'secret.txt');
  fs.writeFileSync(secretFile, 'SUPER_SECRET_TOKEN_12345', 'utf8');
  fs.writeFileSync(path.join(sub, 'ok.css'), 'body { color: #34d399; }', 'utf8');
  try { fs.symlinkSync(secretFile, path.join(sub, 'link-secret.js')); } catch {}
  const htmlPath = path.join(sub, 'index.html');
  fs.writeFileSync(
    htmlPath,
    '<!doctype html><link rel="stylesheet" href="ok.css"><script src="../secret.txt"></script><script src="link-secret.js"></script><img src="../secret.txt">',
    'utf8',
  );
  try {
    const out = execFileSync('python3', ['-B', '-c', HTML_BUNDLE_PY, htmlPath], { encoding: 'utf8' });
    assert.ok(out.startsWith('HTML_B64:'));
    const decoded = Buffer.from(out.slice(9).trim(), 'base64').toString('utf8');
    assert.match(decoded, /#34d399/);
    assert.doesNotMatch(decoded, /SUPER_SECRET_TOKEN_12345/);
    assert.doesNotMatch(decoded, /U1VQRVJfU0VDUkVUX1RPS0VO/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HTML_RENDER_PY enforces realpath commonpath without wildcard CORS', () => {
  assert.doesNotMatch(HTML_RENDER_PY, /Access-Control-Allow-Origin/);
  assert.match(HTML_RENDER_PY, /X-Content-Type-Options/);
  assert.match(HTML_RENDER_PY, /os\.path\.commonpath\(\[root_real,cand\]\)==root_real/);
});

test('voice.js avoids shell=True for custom STT commands', () => {
  const src = fs.readFileSync(path.join(DESKTOP_ROOT, 'mods/chat-layout/lib/voice.js'), 'utf8');
  assert.doesNotMatch(src, /shell=True/);
  assert.match(src, /shlex\.split/);
});

test('agy_discover.py excludes shared daemon PID owning multiple conversations', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-agy-disc-'));
  try {
    for (const [dirName, cid] of [['c1', 'conv-1'], ['c2', 'conv-2']]) {
      const d = path.join(tmp, dirName);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'resume_state.json'), JSON.stringify({ lastParentPid: process.pid }));
      fs.writeFileSync(path.join(d, 'active_keyword.json'), JSON.stringify({ convId: cid }));
    }
    const d3 = path.join(tmp, 'c3');
    fs.mkdirSync(d3, { recursive: true });
    fs.writeFileSync(path.join(d3, 'resume_state.json'), JSON.stringify({ lastParentPid: 9999991 }));
    fs.writeFileSync(path.join(d3, 'active_keyword.json'), JSON.stringify({ convId: 'conv-3' }));

    const py = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(path.join(DESKTOP_ROOT, 'mods/chat-layout/providers'))})`,
      'import agy_discover as d',
      `owners = d.collect_pid_owners(${JSON.stringify(tmp)})`,
      'print(json.dumps({k: sorted(list(v)) for k, v in owners.items()}))',
    ].join('\n');
    const out = JSON.parse(execFileSync('python3', ['-B', '-c', py], { encoding: 'utf8' }));
    assert.equal(out['conv-1'], undefined);
    assert.equal(out['conv-2'], undefined);
    assert.deepEqual(out['conv-3'], [9999991]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('non-agent tools are excluded from Agents model and collected with workspace affiliation', () => {
  const spaceList = [{ id: 'sp1', name: 'gild', machine: null }];
  const allPanes = [
    { pane: 'p1', space: 'sp1', tab: 'tb1', terminal: 't1', program: { name: 'Antigravity', key: 'agy', agent: true }, cwd: '/work/gild' },
    { pane: 'p2', space: 'sp1', tab: 'tb2', terminal: 't2', program: { name: 'mo', key: 'mo', agent: false }, name: 'mo', cwd: '/work/gild' },
    { pane: 'p3', space: 'sp2', tab: 'tb3', terminal: 't3', program: { name: 'zsh', key: 'zsh', agent: false }, name: 'zsh', cwd: '/work/other' },
  ];
  const allAgents = [
    { address: 't1', pane: 'p1', space: 'sp1', space_name: 'gild', status: 'working', program: { name: 'Antigravity', agent: true } },
    { address: 't2', pane: 'p2', space: 'sp1', space_name: 'gild', status: 'idle', program: { name: 'mo', agent: false } },
  ];
  const liveTerminals = [
    { address: 't1', state: 'live', agent: 'antigravity', cwd: '/work/gild', status: 'working' },
    { address: 't2', state: 'live', agent: 'mo', cwd: '/work/gild', foreground: { name: 'mo', cwd: '/work/gild' } },
    { address: 't3', state: 'live', agent: 'zsh', cwd: '/work/other', foreground: { name: 'zsh', cwd: '/work/other' } },
  ];
  const agentsModel = buildHerdrAgentsModel({ chatAgents: allAgents, liveTerminals, paneMap: new Map(allPanes.map((p) => [p.pane, p])) });
  assert.equal(agentsModel.totalAgents, 1);
  assert.equal(agentsModel.groups[0].items[0].address, 't1');

  const tools = collectWorkspaceToolTerminals({ spaceList, allPanes, allAgents, liveTerminals, activeSpaceId: 'sp1' });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].address, 't2');
  assert.equal(tools[0].programName, 'mo');
  assert.equal(tools[0].workspaceName, 'gild');
  assert.equal(tools[0].isCurrentWorkspace, true);

  const baseLayout = {
    id: 'root', type: 'row', children: [
      { id: 'feed', type: 'block', content: { mod: 'chat-layout', props: { role: 'feed' } } },
      { id: 'artifact-pane', type: 'block', size: { px: 420 }, min: 300, hidden: false, content: { mod: 'chat-layout', props: { role: 'artifact-sidebar' } } },
    ],
  };
  const mounted = setRightSidebarToolTerminal(baseLayout, 't2');
  assert.ok(mounted);
  const paneMounted = mounted.children.find((c) => c.id === 'artifact-pane');
  assert.equal(paneMounted.type, 'column');
  assert.deepEqual(paneMounted.children[1].content, { terminal: 't2' });
  assert.equal(setRightSidebarToolTerminal(mounted, 't2'), null);
  const restored = setRightSidebarToolTerminal(mounted, '');
  assert.ok(restored);
  assert.equal(restored.children.find((c) => c.id === 'artifact-pane').type, 'block');
});

test('parseCrossAgentSummon matches #workspace, #address, and @address while ignoring non-agents and files', () => {
  const spaceList = [
    { id: 'sp1', name: 'gild', machine: null, tabs: [{ id: 'tb1', active: true }] },
    { id: 'sp2', name: 'cura-platform', machine: 'macbook', tabs: [{ id: 'tb2', active: true }] },
  ];
  const allPanes = [
    { pane: 'p1', space: 'sp1', tab: 'tb1', terminal: 't8d', program: { name: 'Antigravity', agent: true }, cwd: '/work/gild' },
    { pane: 'p2', space: 'sp2', tab: 'tb2', terminal: 'macbook/t150', program: { name: 'Antigravity', agent: true }, cwd: '/work/cura-platform' },
    { pane: 'p3', space: 'sp1', tab: 'tb3', terminal: 't99', program: { name: 'mo', agent: false }, cwd: '/work/gild' },
  ];
  const allAgents = [
    { address: 't8d', pane: 'p1', space: 'sp1', space_name: 'gild', status: 'working', program: { name: 'Antigravity', agent: true } },
    { address: 'macbook/t150', pane: 'p2', space: 'sp2', space_name: 'cura-platform', status: 'idle', program: { name: 'Antigravity', agent: true } },
  ];
  const liveTerminals = [
    { address: 't8d', state: 'live', agent: 'antigravity', cwd: '/work/gild', where: 'gild / 1', status: 'working' },
    { address: 'macbook/t150', state: 'live', agent: 'antigravity', cwd: '/work/cura-platform', where: 'cura-platform / 1', status: 'idle' },
    { address: 't99', state: 'live', agent: 'mo', cwd: '/work/gild', where: 'gild / mo' },
  ];
  const ctx = { spaceList, allPanes, allAgents, liveTerminals, currentAddress: 't8d' };

  const byWs = parseCrossAgentSummon('#macbook/cura-platform 현재 배포 상태 알려줘', ctx);
  assert.ok(byWs);
  assert.equal(byWs.targetAddress, 'macbook/t150');
  assert.equal(byWs.prompt, '현재 배포 상태 알려줘');

  const byAt = parseCrossAgentSummon('@macbook/t150 테스트 결과 공유해줘', ctx);
  assert.ok(byAt);
  assert.equal(byAt.targetAddress, 'macbook/t150');

  assert.equal(parseCrossAgentSummon('#t8d 자기 자신 호출', ctx), null);
  assert.equal(parseCrossAgentSummon('#t99 논에이전트 호출', ctx), null);
  assert.equal(parseCrossAgentSummon('@src/app.js 이 파일 봐줘', ctx), null);
});

test('Windows runtime hygiene: no cmd/sh regressions on Windows and history_probe handles missing args', () => {
  const modDir = path.join(DESKTOP_ROOT, 'mods', 'chat-layout');
  const readMod = (rel) => fs.readFileSync(path.join(modDir, rel), 'utf8');
  const fleet = readMod('lib/fleet-sessions.js');
  const media = readMod('lib/media.js');
  const settings = readMod('lib/settings-store.js');
  const avatar = readMod('lib/user-avatar.js');
  assert.equal(fleet.includes("win ? 'cmd'"), false, 'fleet-sessions must not invoke cmd /c on Windows');
  assert.equal(media.includes('isWindowsTarget(ref.machine)'), true, 'media must skip sh -c on Windows remote hosts');
  assert.equal(settings.includes('isWindowsTarget(m.name)'), true, 'settings-store must detect Windows machines by name');
  assert.equal(avatar.includes('"--", "python3"'), true, 'user-avatar must pass -- separator to hc exec');

  const out = execFileSync('python3', ['-B', path.join(modDir, 'providers', 'history_probe.py')], { encoding: 'utf8' });
  assert.equal(out.trim(), '[]');
});
