import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildLiveSessionRun, mergeLiveWorkspaceRuns } from '../mods/chat-layout/lib/live-workflow-projector.js';
import { layoutHorizontalPipeline } from '../mods/chat-layout/lib/dag-pipeline-layout.js';
import { chunkHcKeys, isRemotePutProtocolError, uploadFileToRemoteTerminal } from '../mods/chat-layout/lib/remote-file-upload.js';
import { createCanvasStore } from '../mods/chat-layout/studio/canvas-state.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('live-workflow-projector builds real session graph from subagents, hc lanes, and workspace peers with zero fake demo nodes', () => {
  assert.equal(buildLiveSessionRun({ insp: { address: 'm/t1', provider: 'agy' }, liveTerminals: [] }), null);

  const run = buildLiveSessionRun({
    insp: {
      address: 'm/t1',
      name: 'gild-main',
      provider: 'agy',
      model: 'Gemini Neon (High)',
      cwd: '/work/gild',
      status: 'working',
      liveSubagents: [{ name: 'explore-auth', role: 'explore', status: 'working', conversationId: 'conv-1' }],
      hcLanes: [{ name: 'codex-reviewer', address: 'm/t228', status: 'working', model: 'gpt-6.3-astra' }],
      recentSubagents: [{ name: 'qa-check', role: 'qa-executor', status: 'completed', conversationId: 'conv-2' }],
    },
    liveTerminals: [
      { address: 'm/t1', state: 'live', cwd: '/work/gild' },
      { address: 'm/t228', state: 'live', cwd: '/work/gild' },
      { address: 'm/t99', state: 'live', cwd: '/work/gild/apps/desktop', name: 'peer-worker', status: 'working', report: { app: 'omo' } },
      { address: 'm/other', state: 'live', cwd: '/work/unrelated', name: 'foreign' },
    ],
  });
  assert.ok(run);
  assert.equal(run.liveProjected, true);
  assert.equal(run.status, 'running');
  const ids = run.nodes.map((n) => n.id);
  assert.ok(ids.includes('gild-main'));
  assert.ok(ids.includes('explore-auth'));
  assert.ok(ids.includes('codex-reviewer'));
  assert.ok(ids.includes('peer-worker'));
  assert.ok(ids.includes('qa-check'));
  assert.equal(ids.includes('foreign'), false);

  const merged = mergeLiveWorkspaceRuns({
    dagRuns: [{ key: 'dag:done', name: 'Old DAG', status: 'completed', nodes: [{ id: 'a', status: 'completed', wave: 1 }] }],
    swarm: null,
    insp: { address: 'm/t1', name: 'gild-main', provider: 'agy', liveSubagents: [{ name: 'w1', status: 'working' }] },
    liveTerminals: [],
  });
  assert.equal(merged[0].key, 'live:m/t1');
  assert.equal(merged[1].key, 'dag:done');
});

test('dag_probe.py + dag_live_sources.py collect real .omo/canvas and .omo/ulw-loop runs without demo mocks', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-dag-live-'));
  try {
    await fs.mkdir(path.join(tmp, '.omo', 'canvas'), { recursive: true });
    await fs.mkdir(path.join(tmp, '.omo', 'ulw-loop', 'sess-123456'), { recursive: true });
    await fs.writeFile(path.join(tmp, '.omo', 'canvas', 'real-flow.json'), JSON.stringify({
      schema: 'gild-canvas-v1',
      id: 'real-flow',
      title: 'Real Deploy Flow',
      rev: 3,
      nodes: {
        plan: { id: 'plan', kind: 'agent', label: 'Plan', status: 'completed', role: 'architect' },
        ship: { id: 'ship', kind: 'hc_lane', label: 'Ship', status: 'running', role: 'ops' },
      },
      edges: {
        e1: { id: 'e1', kind: 'data', from: { nodeId: 'plan' }, to: { nodeId: 'ship' } },
      },
    }));
    await fs.writeFile(path.join(tmp, '.omo', 'ulw-loop', 'sess-123456', 'state.json'), JSON.stringify({
      active: true,
      goal: 'Ship unified factory',
      iteration: 2,
      goals: [
        { id: 'G1', title: 'Wire projector', status: 'completed' },
        { id: 'G2', title: 'Verify Desktop', status: 'in_progress' },
      ],
    }));

    const out = execFileSync('python3', ['-B', path.join(ROOT, 'mods/chat-layout/providers/dag_probe.py'), tmp, 'list', 'sess-123456'], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    const parsed = JSON.parse(out);
    const keys = (parsed.runs || []).map((r) => r.key);
    assert.ok(keys.includes('canvas:real-flow'));
    assert.ok(keys.includes('ulw:sess-123456'));
    const canvasRun = parsed.runs.find((r) => r.key === 'canvas:real-flow');
    assert.equal(canvasRun.nodes.find((n) => n.id === 'plan').wave, 1);
    assert.equal(canvasRun.nodes.find((n) => n.id === 'ship').wave, 2);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('canvas-state live transport starts with honest empty state (no fake demo nodes or approvals)', () => {
  const liveStore = createCanvasStore(null, { apiBase: '/api/canvas' }, null);
  const st = liveStore.getState();
  assert.deepEqual(Object.keys(st.doc.nodes), []);
  assert.deepEqual(st.runOverlay.pendingApprovals, []);
  assert.deepEqual(st.runOverlay.boardTail, []);
});

test('Desktop unified Factory panel is default top-level side tab with native main-panel expansion and character avatars', async () => {
  const layoutJson = JSON.parse(await fs.readFile(path.join(ROOT, 'layouts/chat.json'), 'utf8'));
  const findById = (n, id) => (n?.id === id ? n : (n?.children || []).map((c) => findById(c, id)).find(Boolean));
  assert.equal(findById(layoutJson, 'artifact-pane')?.hidden, false);

  const rs = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/right-sidebar.js'), 'utf8');
  assert.ok(rs.includes("tabBtn('dag', cntTab(tStr('rs.factory')"));
  assert.ok(rs.includes("iconTabBtn('browser'") && rs.includes("iconTabBtn('config'"));
  assert.equal(rs.includes("tabBtn('overview', cntTab(tStr('rs.work')"), false, 'Right sidebar must be streamlined to 3 core tabs without redundant Work text tab');
  assert.equal(rs.includes("'dag', 'members'"), false, 'Factory/dag must be a top-level tab, not a work sub-tab');

  const dp = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/dag-panel.js'), 'utf8');
  assert.ok(dp.includes('openMainFactoryView') && !dp.includes('openCanvasStudio'));
  assert.ok(dp.includes('renderUnifiedLiveBoardAndThreads') && !dp.includes('renderOverviewFactoryCard'));
  assert.ok(dp.includes('renderFactoryInspectorTabs') && dp.includes('renderFactoryInlineProgress') && dp.includes('inspTabs.length > 1'));
  assert.equal(dp.includes('renderTodoPanel'), false, 'TODO belongs in main-panel plan-strip, not inside Factory node inspector');
  assert.equal(dp.includes('dag-sw-start'), false, 'Factory header must not show redundant /swarm button');
  assert.equal(dp.includes('dag-new-btn'), false, 'Factory header must not show redundant New DAG button');
  assert.equal(dp.includes('dag-tab-runs'), false, 'Fragmented 5-subtab bar must be replaced by unified single stream');

  const dgv = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/dag-graph-view.js'), 'utf8');
  assert.ok(dgv.includes('personaAvatar('));
  assert.ok(dgv.includes('layoutHorizontalPipeline('));
  assert.equal(dgv.includes('dag-mtag-'), false, 'Canvas must not render colliding @mention pill tags on top of edges');
  assert.ok(dgv.includes("replace(/^#+/, '')"), 'Channel badge must not emit duplicate ## prefix');
});

test('layoutHorizontalPipeline organizes flat live Swarm workers into L->R columns with cluster box, horizontal edges, and loop pills', () => {
  const nodes = [
    { id: 'facial-pilot', mode: 'swarm_group', route: 'swarm', status: 'running', wave: 1, channel: '#default' },
    { id: 'hair-builder', mode: 'swarm_group', route: 'swarm', status: 'running', wave: 1, channel: '#default' },
    { id: 'hair-concept-prep', mode: 'swarm_group', route: 'swarm', status: 'running', wave: 1, channel: '#default' },
    { id: 'verifier', mode: 'swarm_group', route: 'swarm', status: 'running', wave: 1, model: 'Gemini Carbon (High)', channel: '#default' },
    { id: 'monitor', mode: 'swarm_group', route: 'swarm', status: 'running', wave: 1, channel: '#default' },
  ];
  const pipe = layoutHorizontalPipeline(nodes, { kind: 'swarm' });
  assert.equal(pipe.columns.length, 3);
  assert.equal(pipe.columns[0].nodes[0].id, 'hair-concept-prep');
  assert.equal(pipe.columns[1].isSwarmCluster, true);
  assert.deepEqual(pipe.columns[1].nodes.map((n) => n.id), ['facial-pilot', 'hair-builder']);
  assert.deepEqual(pipe.columns[2].nodes.map((n) => n.id), ['verifier', 'monitor']);
  assert.equal(pipe.columns[2].nodes[0].showPills, true);
  assert.ok(pipe.edges.length >= 4);
  assert.ok(pipe.edges.every((e) => e.fromX < e.toX));
  assert.ok(pipe.busTransitions.length >= 1, 'Multi-node adjacent Swarm columns must route cleanly via busTransitions');
  assert.ok(pipe.feedbackRail && pipe.feedbackRail.railY > 0);
  assert.equal(pipe.columns[1].workspaceBadge, 'workspace: share');

  const board = [
    { agent: 'facial-pilot', text: 'UI wired, @verifier please check and @hair-builder sync.' },
  ];
  const hybridPipe = layoutHorizontalPipeline(nodes, { kind: 'hybrid' }, { board, mode: 'hybrid' });
  assert.equal(hybridPipe.mentionEdges.length, 2);
  assert.ok(hybridPipe.mentionEdges.some((e) => e.toId === 'verifier' && e.label === '@verifier'));
  assert.ok(hybridPipe.mentionEdges.some((e) => e.toId === 'hair-builder' && e.sameCol === true));

  const dagOnlyPipe = layoutHorizontalPipeline(nodes, { kind: 'dag' }, { board, mode: 'dag' });
  assert.equal(dagOnlyPipe.mentionEdges.length, 0);
});

test('Theme-native Factory chrome, live result/composer dock, and agy quick-continue are wired cleanly', async () => {
  const chrome = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/factory-canvas-chrome.js'), 'utf8');
  const dgv = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/dag-graph-view.js'), 'utf8');
  assert.ok(chrome.includes('factoryCanvasPalette') && chrome.includes('renderFactoryInlineProgress') && chrome.includes('renderFactoryInspectorTabs'));
  for (const hex of ['#090A0D', '#101217', '#15181F', '#222732', '#34D399', '#FBBF24']) {
    assert.equal(chrome.includes(hex), false, `factory-canvas-chrome.js must respect active herdr theme without hardcoded ${hex}`);
    assert.equal(dgv.includes(hex), false, `dag-graph-view.js must respect active herdr theme without hardcoded ${hex}`);
  }

  const mainView = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/factory-main-view.js'), 'utf8');
  assert.ok(mainView.includes('renderComposer(feedCtx)') && mainView.includes('renderAnswerCard(feedCtx)') && mainView.includes('feed-main-fac-result'));

  const resumeUi = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/launcher-resume.js'), 'utf8');
  assert.ok(resumeUi.includes('buildContinueArgv') && resumeUi.includes('ln-res-agy-continue'));

  const planStrip = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/plan-strip.js'), 'utf8');
  assert.ok(planStrip.includes('plan-strip-timeline') && !planStrip.includes("openRightPanel('todos'"));

  const rs = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/right-sidebar.js'), 'utf8');
  assert.equal(rs.includes('rs-back-work'), false, 'Legacy rs-back-work bar must be removed');
  assert.equal(rs.includes('renderOverviewPanel'), false, 'Legacy overview-panel route must be removed');
  for (const dead of ['overview-panel.js', 'overview-config-card.js', 'right-sidebar-panels.js']) {
    await assert.rejects(fs.access(path.join(ROOT, 'mods/chat-layout/ui', dead)), `${dead} must be deleted`);
  }
});

test('layoutHorizontalPipeline adapts cleanly across narrow (<450px), medium (450..759px), and wide (>=760px) widths', () => {
  const nodes = [
    { id: 'hair-concept-prep', mode: 'swarm_group', route: 'swarm', status: 'running', wave: 1, channel: '#default' },
    { id: 'facial-pilot', mode: 'swarm_group', route: 'swarm', status: 'running', wave: 1, channel: '#default' },
    { id: 'hair-builder', mode: 'swarm_group', route: 'swarm', status: 'running', wave: 1, channel: '#default' },
    { id: 'verifier', mode: 'swarm_group', route: 'swarm', status: 'running', wave: 1, channel: '#default' },
    { id: 'monitor', mode: 'swarm_group', route: 'swarm', status: 'running', wave: 1, channel: '#default' },
  ];
  const narrow = layoutHorizontalPipeline(nodes, { kind: 'swarm' }, { canvasW: 340 });
  assert.equal(narrow.orientation, 'vertical');
  assert.equal(narrow.stageW, 340);
  assert.equal(narrow.verticalLinks.length, 2);

  const medium = layoutHorizontalPipeline(nodes, { kind: 'swarm' }, { canvasW: 580 });
  assert.equal(medium.orientation, 'horizontal');
  assert.ok(medium.stageW <= 580);
  assert.ok(medium.columns[0].w <= 172);

  const wide = layoutHorizontalPipeline(nodes, { kind: 'swarm' }, { canvasW: 960 });
  assert.equal(wide.orientation, 'horizontal');
  assert.ok(wide.busTransitions.length >= 1);
  assert.ok(wide.feedbackRail);
});

test('uploadFileToRemoteTerminal falls back to hc exec chunked upload on doriface-host invalid_request and chunkHcKeys bounds batches', async () => {
  assert.equal(isRemotePutProtocolError('{"error":{"kind":"invalid_request","message":"a call from another machine names its params and its terminal, and has at most 64 keys, each a word"}}'), true);
  assert.equal(chunkHcKeys(Array.from({ length: 100 }, (_, i) => `k${i}`), 32).length, 4);

  const calls = [];
  const fakeHc = async (argv) => {
    calls.push(argv);
    if (argv[0] === 'put') {
      return { code: 1, stderr: '{"error":{"hint":"","kind":"invalid_request","message":"a call from another machine names its params and its terminal, and has at most 64 keys, each a word"}}' };
    }
    if (argv[0] === 'exec' && argv[4] === 'python3') return { code: 127, stderr: 'not found' };
    return { code: 0, stdout: 'C:\\Temp\\gild-uploads\\t2mw\\1-shot.png' };
  };
  const fakeFs = { readFile: async () => Buffer.from('hello-png-bytes') };
  const res = await uploadFileToRemoteTerminal({ hcFn: fakeHc, fsMod: fakeFs, address: 'win-box/t2mw', filePath: '/tmp/shot.png' });
  assert.equal(res.ok, true);
  assert.equal(res.path, 'C:\\Temp\\gild-uploads\\t2mw\\1-shot.png');
  assert.ok(calls.some((a) => a[0] === 'exec' && a[1] === '--on' && a[2] === 'win-box' && a[4] === 'python'));
});
