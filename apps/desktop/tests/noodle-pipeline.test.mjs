import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { layoutDagGraph2D } from '../mods/chat-layout/lib/dag-layout.js';
import {
  ensureNoodlePipelineLoaded,
  projectFactoryWorkflowAsDagRun,
  projectNoodleOrders,
  readNoodleWorkspace,
  redactValue,
} from '../mods/chat-layout/lib/noodle-pipeline.js';

test('projectFactoryWorkflowAsDagRun computes topological waves/deps for By/Next/Asks workflows and lays out via layoutDagGraph2D', () => {
  const wf = {
    name: 'release-ship',
    title: 'Release Ship',
    description: 'Plan, build in parallel, verify, and ship.',
    steps: [
      { name: 'plan', by: 'architect', next: ['api', 'ui'], asks: 'Confirm scope' },
      { name: 'api', by: 'backend', next: ['gate'], asks: '' },
      { name: 'ui', by: 'frontend', next: ['gate'], asks: '' },
      { name: 'gate', by: 'reviewer', next: ['done'], asks: 'Approve release' },
    ],
  };
  const run = projectFactoryWorkflowAsDagRun(wf, 0);
  assert.equal(run.key, 'factory:release-ship');
  assert.equal(run.name, 'Factory · Release Ship');
  assert.equal(run.kind, 'factory');
  assert.equal(run.status, 'idle');
  assert.equal(run.total, 4);
  assert.equal(run.counts.pending, 4);

  const byId = new Map(run.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get('plan').wave, 1);
  assert.deepEqual(byId.get('plan').deps, []);
  assert.equal(byId.get('api').wave, 2);
  assert.deepEqual(byId.get('api').deps, ['plan']);
  assert.equal(byId.get('ui').wave, 2);
  assert.deepEqual(byId.get('ui').deps, ['plan']);
  assert.equal(byId.get('gate').wave, 3);
  assert.deepEqual(byId.get('gate').deps.sort(), ['api', 'ui']);
  assert.equal(byId.get('gate').asks, 'Approve release');
  assert.equal(byId.get('plan').route, 'architect');

  const graph = layoutDagGraph2D(run.nodes, 384);
  assert.equal(graph.rows.length, 3);
  assert.deepEqual(graph.rows.map((r) => r.nodes.map((n) => n.id)), [['plan'], ['api', 'ui'], ['gate']]);
  assert.equal(graph.rows[1].incomingEdges.length, 2);
  assert.equal(graph.rows[2].incomingEdges.length, 2);
  const planX = graph.rows[0].nodes[0].centerX;
  assert.ok(graph.rows[1].incomingEdges.every((e) => e.fromX === planX));

  // Cycle guard terminates without overflowing stack
  const cyclic = projectFactoryWorkflowAsDagRun({
    name: 'cyclic',
    steps: [
      { name: 'a', by: 'w1', next: ['b'] },
      { name: 'b', by: 'w2', next: ['a'] },
    ],
  });
  assert.equal(cyclic.nodes.length, 2);
  assert.ok(cyclic.nodes.every((n) => n.wave >= 1));
});

test('readNoodleWorkspace parses .noodle/mise.json, .noodle/orders.json, and factory/workflows/ship.md with recursive secret redaction and depth cap', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-noodle-ws-'));
  try {
    await fs.mkdir(path.join(tmp, '.noodle'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'factory', 'workflows'), { recursive: true });

    const deepObj = { l1: { l2: { l3: { l4: { l5: { l6: { l7: { secretLeaf: 'should-be-truncated' } } } } } } } };
    await fs.writeFile(path.join(tmp, '.noodle', 'mise.json'), JSON.stringify({
      version: 1,
      tokens_used: 4200,
      author: 'lead-eng',
      api_key: 'super-secret-top',
      nested: {
        deep: {
          clientSecret: 'nested-secret-camel',
          note: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456',
          url: 'https://alice:hunter2@example.internal/repo.git',
          tokenLeak: 'ghp_1234567890abcdefghijklmnop',
        },
        arr: [{ password: 'pw-in-array' }, 'use sk-proj-1234567890abcdefghijkl'],
      },
      deepObj,
      events: [{ id: 'e1', ts: '2026-12-31T08:00:00Z', actor: 'scheduler', text: 'Dispatched order-1' }],
    }));

    await fs.writeFile(path.join(tmp, '.noodle', 'orders.json'), JSON.stringify({
      orders: [
        {
          id: 'order-1',
          title: 'Refactor auth flow',
          status: 'active',
          branch: 'feat/auth-v2',
          worktree: 'wt-auth-v2',
          rationale: 'Reduce latency',
          stages: [
            { id: 'plan', name: 'plan', status: 'completed', skill: 'architect', elapsed_sec: 12 },
            { id: 'build', name: 'build', status: 'active', skill: 'coder', model: 'neon', session: 'conv-build-1' },
            { id: 'land', name: 'land', status: 'merging', skill: 'integrator', asks: 'Merge PR?' },
          ],
        },
      ],
      reviews: [{ id: 'r1', title: 'Approve PR #12', branch: 'feat/auth-v2', status: 'pending', summary: 'Check diff' }],
    }));

    await fs.writeFile(path.join(tmp, 'factory', 'workflows', 'ship.md'), [
      '---',
      'name: ship',
      'title: Ship Pipeline',
      'description: Build and ship safely',
      '---',
      '',
      '## Plan',
      '- **By**: architect',
      '- **Next**: Build, Verify',
      '- **Asks**: Confirm API_KEY=topsecretvalue123 rotation',
      '',
      '## Build',
      '- By: worker',
      '- Next: Ship',
      '- Prompt: Implement feature using sk-proj-1234567890abcdefghijkl',
      '',
      '## Verify',
      '- By: reviewer',
      '- Next: Ship',
      '',
      '## Ship',
      '- By: release',
      '- Next: done',
      '- Asks: Approve production deploy',
    ].join('\n'));

    const ws = await readNoodleWorkspace(tmp, { fs });
    assert.equal(ws.present, true);
    assert.equal(ws.mise.tokens_used, 4200);
    assert.equal(ws.mise.author, 'lead-eng');
    assert.equal(ws.mise.api_key, '[REDACTED]');
    assert.equal(ws.mise.nested.deep.clientSecret, '[REDACTED]');
    assert.equal(ws.mise.nested.deep.note, 'Authorization: Bearer [REDACTED]');
    assert.equal(ws.mise.nested.deep.url, 'https://alice:[REDACTED]@example.internal/repo.git');
    assert.equal(ws.mise.nested.deep.tokenLeak, '[REDACTED]');
    assert.equal(ws.mise.nested.arr[0].password, '[REDACTED]');
    assert.equal(ws.mise.nested.arr[1], 'use [REDACTED]');
    assert.equal(ws.mise.deepObj.l1.l2.l3.l4.l5.l6, '[TRUNCATED]');

    assert.equal(ws.workflows.length, 1);
    const ship = ws.workflows[0];
    assert.equal(ship.name, 'ship');
    assert.equal(ship.title, 'Ship Pipeline');
    assert.equal(ship.steps.length, 4);
    assert.ok(!JSON.stringify(ship).includes('topsecretvalue123'));
    assert.ok(!JSON.stringify(ship).includes('sk-proj-1234567890abcdefghijkl'));
    assert.equal(ship.steps[0].by, 'architect');
    assert.deepEqual(ship.steps[0].next, ['Build', 'Verify']);

    const emptyWs = await readNoodleWorkspace(path.join(tmp, 'missing'), { fs });
    assert.equal(emptyWs.present, false);
    assert.deepEqual(emptyWs.workflows, []);

    const circ = { name: 'ok' };
    circ.self = circ;
    assert.equal(redactValue(circ).self, '[TRUNCATED]');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('projectNoodleOrders unifies .noodle orders, DAG/Swarm runs, ulw goals, worktrees, and factory workflows into topologyRun', () => {
  const empty = projectNoodleOrders(null, {});
  assert.equal(empty.present, false);
  assert.equal(empty.source, 'empty');
  assert.equal(empty.topologyRun, null);

  const noodleData = {
    mise: { events: [{ id: 'ev-m1', ts: '2026-12-31T09:00:00Z', actor: 'mise', text: 'Loop ticked' }] },
    orders: {
      orders: [{
        id: 'ord-1',
        title: 'API Cleanup',
        status: 'active',
        branch: 'feat/api',
        worktree: 'wt-api',
        rationale: 'Simplify handlers',
        stages: [
          { id: 'design', name: 'design', status: 'completed', role: 'architect' },
          { id: 'impl', name: 'impl', status: 'active', role: 'coder', sessionAddr: 'conv-impl' },
        ],
      }],
      reviews: [{ id: 'rev-1', title: 'Gate review', branch: 'feat/api', status: 'pending', address: 'conv-rev', summary: 'Awaiting sign-off' }],
    },
    workflows: [{
      name: 'ship',
      title: 'Ship',
      description: 'Release pipeline',
      steps: [
        { name: 'build', by: 'worker', next: ['verify'], asks: '' },
        { name: 'verify', by: 'reviewer', next: [], asks: 'Approve?' },
      ],
    }],
  };

  const dagRuns = [{
    key: 'dag-1',
    name: 'Nightly Checks',
    kind: 'dag',
    status: 'running',
    phase: 'Wave 2',
    nodes: [
      { id: 'lint', status: 'completed', route: 'quick' },
      { id: 'e2e', status: 'failed', route: 'tester', error: 'timeout' },
    ],
    boardTail: [{ seq: 3, ts: '2026-12-31T09:05:00Z', sender: 'tester', channel: 'qa', preview: 'e2e timed out' }],
  }];

  const swarm = {
    swarmId: 'sw-9',
    title: 'Swarm Polish',
    counts: { live: 1, working: 1 },
    members: [{ name: 'worker-a', role: 'worker', phase: 'working', conversationId: 'conv-wa' }],
  };

  const ulwGoals = {
    goals: [
      { id: 'G001', title: 'Pipeline engine', status: 'complete' },
      { id: 'G002', title: 'Pipeline UI', status: 'active' },
    ],
  };

  const gitWorktrees = [
    { name: 'main', branch: 'main', isCurrent: true, path: '/repo' },
    { name: 'wt-stale', branch: 'old-exp', isCurrent: false, prunable: true, path: '/repo-wt' },
  ];

  const model = projectNoodleOrders(noodleData, { dagRuns, swarm, gitWorktrees, ulwGoals });
  assert.equal(model.present, true);
  assert.equal(model.source, 'noodle');
  assert.deepEqual(model.orders.map((o) => o.sourceKind), ['noodle', 'swarm', 'dag', 'ulw', 'factory']);
  assert.equal(model.orders[0].stages[1].sessionAddr, 'conv-impl');
  assert.equal(model.workflowRuns.length, 1);
  assert.equal(model.workflowRuns[0].key, 'factory:ship');
  assert.ok(model.reviews.some((r) => r.id === 'rev-1'));
  assert.ok(model.reviews.some((r) => r.status === 'failed' && r.summary === 'timeout'));
  assert.ok(model.reviews.some((r) => r.id === 'wt-wt-stale' && r.status === 'prunable'));
  assert.equal(model.events[0].actor, 'tester'); // sorted newest-first

  assert.ok(model.topologyRun);
  assert.equal(model.topologyRun.kind, 'noodle');
  const topoGraph = layoutDagGraph2D(model.topologyRun.nodes, 420);
  assert.equal(topoGraph.rows[0].nodes[0].id, 'orchestrator');
  assert.ok(topoGraph.allEdges.some((e) => e.fromId === 'orchestrator' && e.toId === 'ord-1'));
  assert.ok(topoGraph.allEdges.some((e) => e.fromId === 'ord-1' && e.toId === 'ord-1:impl'));

  // mise.orders + string-valued stages + pending-only topology status + strictly acyclic cycle projection
  const pendingModel = projectNoodleOrders({
    mise: { orders: [{ id: 'm1', title: 'Queued', status: 'pending', stages: ['plan', 'code'] }] },
  });
  assert.equal(pendingModel.orders.length, 1);
  assert.deepEqual(pendingModel.orders[0].stages.map((s) => s.name), ['plan', 'code']);
  assert.equal(pendingModel.topologyRun.status, 'pending');

  const cyc = projectFactoryWorkflowAsDagRun({
    name: 'cyc',
    steps: [
      { name: 'a', by: 'w', next: ['b'] },
      { name: 'b', by: 'w', next: ['a'] },
    ],
  });
  for (const n of cyc.nodes) {
    for (const d of n.deps) {
      const depNode = cyc.nodes.find((x) => x.id === d);
      assert.ok(depNode.wave < n.wave, 'projected workflow DAG must have strictly forward acyclic deps');
    }
  }
});

test('ensureNoodlePipelineLoaded caches within 8s TTL, skips remote machines, and avoids sync notify on initial load', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-noodle-cache-'));
  try {
    await fs.mkdir(path.join(tmp, '.noodle'), { recursive: true });
    await fs.writeFile(path.join(tmp, '.noodle', 'orders.json'), JSON.stringify({ orders: [{ id: 'o1', title: 'One', status: 'active' }] }));

    let syncNotify = 0, asyncNotify = 0, task = null;
    const view = {};
    const cx = { notify: () => { syncNotify += 1; }, spawn: (fn) => { task = fn; } };
    ensureNoodlePipelineLoaded(view, { cwd: tmp }, cx, false);
    assert.equal(syncNotify, 0);
    assert.equal(typeof task, 'function');
    await task({ notify: () => { asyncNotify += 1; } });
    assert.equal(asyncNotify, 1);
    assert.equal(view.noodleState.loading, false);
    assert.equal(view.noodleState.data.present, true);

    // Second call within TTL does not re-spawn
    task = null;
    ensureNoodlePipelineLoaded(view, { cwd: tmp }, cx, false);
    assert.equal(task, null);

    // Force reloads
    ensureNoodlePipelineLoaded(view, { cwd: tmp }, cx, true);
    assert.equal(typeof task, 'function');
    await task({ notify: () => {} });

    // Remote machine skips local fs read
    task = null;
    ensureNoodlePipelineLoaded(view, { cwd: '/remote/path', machine: 'peer-a' }, cx, true);
    assert.equal(task, null);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
