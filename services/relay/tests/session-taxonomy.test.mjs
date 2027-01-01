import assert from 'node:assert/strict';
import test from 'node:test';
import { createHcBridge, isAgentTerminal } from '../server/hc-bridge.mjs';
import { foldTerminalsAndWorkspaces, isDetachedSubagentTerminal, isInternalInfraTerminal } from '../server/terminal-rules.mjs';

test('Relay session taxonomy is idempotent across double-folding, hides bridges, prefers same-machine parents, and protects explicit primary agents', () => {
  const voiceBridge = {
    address: 'linuxbox/t9f', machine: 'linuxbox', name: 'voice-bridge', agent: 'antigravity',
    provider: 'agy', where: '', cwd: '/work/gild', parent: null, status: 'idle', isAgent: true, labels: {},
  };
  assert.equal(isInternalInfraTerminal(voiceBridge), true);
  assert.equal(isAgentTerminal(voiceBridge), false);

  const raw = [
    { address: 't1m1', machine: null, name: 'antigravity', provider: 'agy', where: 'gild / 1', cwd: '/work/gild', parent: null, status: 'working', isAgent: true },
    { address: 't1m3', machine: null, name: 'codex-revie-eb26e3', provider: 'codex', where: '', cwd: '/work/gild', parent: null, status: 'working', isAgent: true },
    // Generic name with label-only subagent provenance (must survive double-folding!)
    { address: 't1m9', machine: null, name: 'helper-lane', provider: 'codex', where: '', cwd: '/work/gild', parent: null, status: 'working', isAgent: true, labels: { 'omo.subagent': 'true' } },
    // Label-only infra bridge attached as child of t1m1 (must stay internal & NEVER appear in t1m1.children!)
    { address: 't1b0', machine: null, name: 'custom-worker', provider: 'agy', where: '', cwd: '/work/gild', parent: 't1m1', status: 'idle', isAgent: true, labels: { 'gild.role': 'bridge' } },
    // Orphaned detached subagent
    { address: 't1mb', machine: null, name: 'codex-revie-3cfa77', provider: 'codex', where: '', cwd: '/tmp/isolated', parent: null, status: 'idle', isAgent: true },
    // Descendant of orphaned detached subagent (must inherit isSubAgent=true recursively!)
    { address: 't1mc', machine: null, name: 'nested-grandchild', provider: 'codex', where: '', cwd: '/tmp/isolated', parent: 't1mb', status: 'idle', isAgent: true },
    // Ambiguous bare parent 't1' across two machines: 'a/t2' MUST resolve to same-machine 'a/t1'!
    { address: 'a/t1', machine: 'a', name: 'antigravity', provider: 'agy', where: 'proj-a / 1', cwd: '/work/a', parent: null, status: 'working', isAgent: true },
    { address: 'b/t1', machine: 'b', name: 'antigravity', provider: 'agy', where: 'proj-b / 1', cwd: '/work/b', parent: null, status: 'working', isAgent: true },
    { address: 'a/t2', machine: 'a', name: 'child-job', provider: 'codex', where: '', cwd: '/work/a', parent: 't1', status: 'working', isAgent: true },
    // Standalone generated-looking primary agent with explicit hc.role='primary' MUST stay primary across double-fold!
    { address: 't76', machine: null, name: 'architect-abcd', provider: 'codex', where: '', cwd: '/work/api', parent: null, status: 'working', isAgent: true, labels: { 'hc.role': 'primary', 'omo.category': 'architect' } },
    // Mixed local 't1' + remote 'm1/t1' collision: remote 'm1/t2' (parent: 't1') MUST attach to 'm1/t1', NOT local 't1'!
    { address: 't1', machine: null, name: 'antigravity', provider: 'agy', where: 'local-ws / 1', cwd: '/work/local', parent: null, status: 'idle', isAgent: true },
    { address: 'm1/t1', machine: 'm1', name: 'antigravity', provider: 'agy', where: 'm1-ws / 1', cwd: '/work/m1', parent: null, status: 'idle', isAgent: true },
    { address: 'm1/t2', machine: 'm1', name: 'worker-m1', provider: 'codex', where: '', cwd: '/work/m1', parent: 't1', status: 'working', isAgent: true },
    // 2-node parent cycle x <-> y must NOT produce self-children!
    { address: 'cyc-x', machine: null, name: 'antigravity', provider: 'agy', where: 'cyc / 1', cwd: '/work/cyc', parent: 'cyc-y', status: 'idle', isAgent: true },
    { address: 'cyc-y', machine: null, name: 'antigravity', provider: 'agy', where: 'cyc / 2', cwd: '/work/cyc', parent: 'cyc-x', status: 'idle', isAgent: true },
    voiceBridge,
  ];

  assert.equal(isDetachedSubagentTerminal(raw[1]), true);
  assert.equal(isDetachedSubagentTerminal(raw[9]), false, 'explicit hc.role=primary must override generated-looking name/category');

  // Simulate production double-folding: hc-bridge.mjs -> routes.mjs /api/state
  const foldedOnce = foldTerminalsAndWorkspaces(raw);
  const foldedTwice = foldTerminalsAndWorkspaces(foldedOnce);
  const byAddr = new Map(foldedTwice.map((t) => [t.address, t]));

  // Both voice-bridge and label-only bridge stay internal after double fold, and never leak into children
  assert.equal(byAddr.get('linuxbox/t9f').isDoriInternal, true);
  assert.equal(byAddr.get('t1b0').isDoriInternal, true);
  assert.equal(byAddr.get('t1m1').children.some((c) => c.address === 't1b0'), false);
  // Child objects strip raw labels
  for (const ch of byAddr.get('t1m1').children) {
    assert.equal('labels' in ch, false);
  }

  // Detached subagents (name-based AND label-only) stay folded & isSubAgent=true after double fold
  assert.equal(byAddr.get('t1m3').isSubAgent, true);
  assert.equal(byAddr.get('t1m9').isSubAgent, true);
  assert.deepEqual(byAddr.get('t1m1').children.map((c) => c.address).sort(), ['t1m3', 't1m9']);

  // Orphaned detached subagent AND its descendant stay isSubAgent=true
  assert.equal(byAddr.get('t1mb').isSubAgent, true);
  assert.equal(byAddr.get('t1mc').isSubAgent, true);

  // Ambiguous bare parent 't1' resolved to same-machine 'a/t1' and 'm1/t1' (NOT local 't1')
  assert.equal(byAddr.get('a/t2').isSubAgent, true);
  assert.deepEqual(byAddr.get('a/t1').children.map((c) => c.address), ['a/t2']);
  assert.deepEqual(byAddr.get('m1/t1').children.map((c) => c.address), ['m1/t2']);
  assert.deepEqual(byAddr.get('t1').children, []);

  // Parent cycles never emit self-children
  assert.equal(byAddr.get('cyc-x').children.some((c) => c.address === 'cyc-x'), false);
  assert.equal(byAddr.get('cyc-y').children.some((c) => c.address === 'cyc-y'), false);

  // Explicit hc.role=primary with generated-looking name stays root primary across double-fold!
  assert.equal(byAddr.get('t76').isSubAgent, false);
  assert.equal(byAddr.get('t76').isPrimaryAgent, true);

  // Visible rootAgents contain ONLY legitimate primary root agents
  const visible = foldedTwice.filter((t) => !t.isDoriInternal);
  const rootAgents = visible.filter((t) => t.isAgent && !t.isSubAgent);
  assert.deepEqual(rootAgents.map((t) => t.address), ['t1m1', 'a/t1', 'b/t1', 't76', 't1', 'm1/t1']);
});

test('Relay taxonomy keeps explicit primary with live parent out of parent.children and blocks dead-known-machine cross-machine parent fallback', () => {
  const raw = [
    { address: 't1m1', machine: null, name: 'antigravity', provider: 'agy', where: 'gild / 1', cwd: '/work/gild', parent: null, status: 'working', isAgent: true },
    // Explicit primary that also has a live parent AND its own live child
    { address: 't77', machine: null, name: 'architect-77', provider: 'codex', where: '', cwd: '/work/gild', parent: 't1m1', status: 'working', isAgent: true, labels: { 'hc.role': 'primary' } },
    { address: 't77-child', machine: null, name: 'sub-77', provider: 'codex', where: '', cwd: '/work/gild', parent: 't77', status: 'working', isAgent: true },
    // Known machines m1 and m2: m1/t98's parent m1/t99 is DEAD on m1; must NOT redirect to m2/t99!
    { address: 'm1/t1', machine: 'm1', name: 'antigravity', provider: 'agy', where: 'm1 / 1', cwd: '/work/m1', parent: null, status: 'idle', isAgent: true },
    { address: 'm2/t99', machine: 'm2', name: 'antigravity', provider: 'agy', where: 'm2 / 1', cwd: '/work/m2', parent: null, status: 'idle', isAgent: true },
    { address: 'm1/t98', machine: 'm1', name: 'worker-m1', provider: 'codex', where: '', cwd: '/work/m1', parent: 'm1/t99', status: 'working', isAgent: true },
  ];
  const foldedTwice = foldTerminalsAndWorkspaces(foldTerminalsAndWorkspaces(raw));
  const byAddr = new Map(foldedTwice.map((t) => [t.address, t]));

  assert.equal(byAddr.get('t77').isPrimaryAgent, true);
  assert.equal(byAddr.get('t77').isSubAgent, false);
  assert.equal(byAddr.get('t1m1').children.some((c) => c.address === 't77'), false, 'explicit primary must not be duplicated inside live parent children');
  assert.deepEqual(byAddr.get('t77').children.map((c) => c.address), ['t77-child']);

  assert.equal(byAddr.get('m2/t99').children.some((c) => c.address === 'm1/t98'), false, 'dead known-machine parent m1/t99 must not redirect to m2/t99');
  assert.equal(byAddr.get('m1/t98').isSubAgent, true, 'unpinned dead-parent child m1/t98 must stay isSubAgent=true and never leak to rootAgents');
  const roots = foldedTwice.filter((t) => !t.isDoriInternal && t.isAgent && !t.isSubAgent).map((t) => t.address);
  assert.equal(roots.includes('m1/t98'), false);
});

test('Relay taxonomy enforces infra role precedence across namespaces and blocks remote bare self-parent cross-machine leak', () => {
  const raw = [
    { address: 't1', machine: null, name: 'antigravity', provider: 'agy', where: 'local / 1', cwd: '/work/local', parent: null, status: 'idle', isAgent: true },
    // Remote bare self-parent 't1' on 'm1/t1' MUST NOT attach to local 't1'!
    { address: 'm1/t1', machine: 'm1', name: 'antigravity', provider: 'agy', where: 'm1 / 1', cwd: '/work/m1', parent: 't1', status: 'idle', isAgent: true },
    // Conflicting namespaces: herdr-chat.role=primary + gild.role=bridge -> infra MUST win!
    { address: 't-conflict', machine: null, name: 'agent-x', provider: 'agy', where: 'gild / 2', cwd: '/work/gild', parent: null, status: 'idle', isAgent: true, labels: { 'herdr-chat.role': 'primary', 'gild.role': 'bridge' } },
  ];
  assert.equal(isInternalInfraTerminal(raw[2]), true);
  const foldedTwice = foldTerminalsAndWorkspaces(foldTerminalsAndWorkspaces(raw));
  const byAddr = new Map(foldedTwice.map((t) => [t.address, t]));

  assert.equal(byAddr.get('t1').children.some((c) => c.address === 'm1/t1'), false, 'remote bare self-parent must not attach to local t1');
  assert.equal(byAddr.get('m1/t1').isSubAgent, false);
  assert.equal(byAddr.get('t-conflict').isDoriInternal, true);
  assert.equal(byAddr.get('t-conflict').isAgent, false);
});

test('Relay double-fold restores pinned dead-parent orphan, honors gild.role primary/worker, stops internal inheritance on explicit primary, and blocks machine-id local fallback', () => {
  const machines = [{ id: '2bd8912b3765d52159296713641ab30c', name: 'remote-a' }];
  const raw = [
    { address: 't1', machine: null, name: 'antigravity', provider: 'agy', where: 'local / 1', cwd: '/work/local', parent: null, status: 'idle', isAgent: true },
    // Pinned orphan whose parent is dead: pass 1 runs without pins, pass 2 runs WITH pins -> MUST be restored as root!
    { address: 't-orph-pin', machine: null, name: 'orphan-pinned', provider: 'codex', where: 'local / 2', cwd: '/work/orph', parent: 'dead/t0', status: 'idle', isAgent: true },
    // Genuine detached subagent via gild.role='worker' -> stays isSubAgent=true across double-fold even if pinned!
    { address: 't-gild-sub', machine: null, name: 'helper-gild', provider: 'codex', where: '', cwd: '/work/other', parent: null, status: 'idle', isAgent: true, labels: { 'gild.role': 'worker' } },
    // Internal bridge parent + explicit gild.role='primary' child -> child MUST NOT inherit isDoriInternal=true!
    { address: 't-bridge', machine: null, name: 'svc-bridge', provider: 'agy', where: '', cwd: '/work/local', parent: null, status: 'idle', isAgent: true, labels: { 'gild.role': 'bridge' } },
    { address: 't-prim-child', machine: null, name: 'primary-from-gild', provider: 'codex', where: '', cwd: '/work/p', parent: 't-bridge', status: 'working', isAgent: true, labels: { 'gild.role': 'primary' } },
    // Remote terminal whose parent is <remoteMachineId>/t1 (missing on remote-a) -> MUST NOT bind to local 't1'!
    { address: 'remote-a/t9', machine: 'remote-a', name: 'remote-child', provider: 'codex', where: '', cwd: '/work/r', parent: '2bd8912b3765d52159296713641ab30c/t1', status: 'idle', isAgent: true },
  ];

  // Simulate hc-bridge pass 1 (no pins) -> routes.mjs pass 2 (with pins + machines)
  const pass1 = foldTerminalsAndWorkspaces(raw, { machines });
  assert.equal(pass1.find((t) => t.address === 't-orph-pin').isSubAgent, true);
  const pass2 = foldTerminalsAndWorkspaces(pass1, { pins: [{ kind: 'item', id: 't-orph-pin' }], machines });
  const byAddr = new Map(pass2.map((t) => [t.address, t]));

  assert.equal(byAddr.get('t-orph-pin').isSubAgent, false, 'pinned dead-parent orphan must be restored on pass 2 with pins');
  assert.equal(byAddr.get('t-gild-sub').isSubAgent, true, 'gild.role=worker must stay detached subagent across double-fold');
  assert.equal(byAddr.get('t-prim-child').isPrimaryAgent, true);
  assert.equal(byAddr.get('t-prim-child').isDoriInternal, false, 'explicit primary must NOT inherit isDoriInternal from internal parent');
  assert.equal(byAddr.get('t1').children.some((c) => c.address === 'remote-a/t9'), false, 'missing machine-id remote parent must not attach to local t1');
});

test('createHcBridge retains machine IDs in listMachines and passes them into listTerminals folding', async () => {
  const execFn = async (_bin, args) => {
    if (args[0] === 'machine') {
      return { code: 0, stdout: JSON.stringify([{ id: '2bd8912b3765d52159296713641ab30c', name: 'remote-a', state: 'connected' }]), stderr: '' };
    }
    if (args[0] === 'ls') {
      return {
        code: 0,
        stdout: JSON.stringify([
          { address: 't1', name: 'antigravity', agent: 'antigravity', where: 'local / 1', cwd: '/work/local', parent: null, status: 'idle', foreground: { pid: 100 } },
          { address: 'remote-a/t9', name: 'codex', agent: 'codex', where: 'remote / 1', cwd: '/work/r', parent: '2bd8912b3765d52159296713641ab30c/t1', status: 'idle', foreground: { pid: 200 } },
        ]),
        stderr: '',
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const bridge = createHcBridge(execFn);
  // Cold listTerminals BEFORE listMachines must NOT poison subsequent machine-aware folding within TTL!
  await bridge.listTerminals(false);
  const machines = await bridge.listMachines(true);
  assert.equal(machines.find((m) => m.name === 'remote-a')?.id, '2bd8912b3765d52159296713641ab30c');
  const terms = await bridge.listTerminals(false, { machines });
  assert.equal(terms.find((t) => t.address === 't1')?.children?.some((c) => c.address === 'remote-a/t9'), false, 'cached unfolded terminals must fold with current machines');

  // POSIX CWD case-sensitivity preserved (/work/repo != /work/Repo) while Windows drive paths fold case
  const caseFold = foldTerminalsAndWorkspaces([
    { address: 'lin-1', machine: null, name: 'antigravity', provider: 'agy', where: 'Repo / 1', cwd: '/work/Repo', parent: null, status: 'idle', isAgent: true },
    { address: 'lin-sub', machine: null, name: 'codex-revie-111111', provider: 'codex', where: '', cwd: '/work/repo', parent: null, status: 'idle', isAgent: true },
    { address: 'win/w1', machine: 'win', name: 'antigravity', provider: 'agy', where: 'App / 1', cwd: 'C:\\Work\\App', parent: null, status: 'idle', isAgent: true },
    { address: 'win/wsub', machine: 'win', name: 'codex-revie-222222', provider: 'codex', where: '', cwd: 'c:/work/app', parent: null, status: 'idle', isAgent: true },
  ]);
  const cMap = new Map(caseFold.map((t) => [t.address, t]));
  assert.deepEqual(cMap.get('lin-1').children, [], 'POSIX /work/repo detached subagent must NOT attach to /work/Repo');
  assert.deepEqual(cMap.get('win/w1').children.map((c) => c.address), ['win/wsub'], 'Windows drive CWD matching must remain case-insensitive');

  // Ambiguous bare-parent workspace fallback (2 remote candidates with same bare ID & same workspace name) must NOT depend on array order!
  const ambOrder1 = foldTerminalsAndWorkspaces([
    { address: 'a/t1', machine: 'a', name: 'antigravity', provider: 'agy', where: 'shared / 1', cwd: '/work/a', parent: null, status: 'idle', isAgent: true },
    { address: 'b/t1', machine: 'b', name: 'antigravity', provider: 'agy', where: 'shared / 1', cwd: '/work/b', parent: null, status: 'idle', isAgent: true },
    { address: 'c/t2', machine: 'c', name: 'worker', provider: 'codex', where: 'shared / 2', cwd: '/work/c', parent: 't1', status: 'idle', isAgent: true },
  ]);
  assert.deepEqual(ambOrder1.find((t) => t.address === 'a/t1').children, [], 'ambiguous bare-parent workspace match must remain unresolved');
  assert.deepEqual(ambOrder1.find((t) => t.address === 'b/t1').children, []);

  // Space-attached codex-revie-* without parent stays classified as detached subagent unless explicit primary; ordinary stems & pane-attached generated names stay root
  const spRevFolded = foldTerminalsAndWorkspaces([
    { address: 'windows/t2nk', name: 'codex-revie-55615d', where: 'seoul-dengoku / Codex', parent: null, isAgent: true, cwd: 'C:\\work\\seoul', labels: {} },
    { address: 'windows/t2np', name: 'codex-revie-999999', where: 'seoul-dengoku / Codex', parent: null, isAgent: true, cwd: 'C:\\work\\seoul', labels: { 'gild.role': 'primary' } },
    { address: 't-ws', name: 'claude-workspace', where: 'ws / 1', parent: null, isAgent: true, labels: {} },
    { address: 't-ar', name: 'claude-archive', where: 'ar / 1', parent: null, isAgent: true, labels: {} },
    { address: 't-rb', name: 'codex-reviewboard', where: 'rb / 1', parent: null, isAgent: true, labels: {} },
    { address: 't-pa', name: 'architect-1234', where: '', paneId: 'p-1', parent: null, isAgent: true, labels: {} },
    { address: 'windows/t2r9', name: 'blind-critic-b-untangled', template: 'codex-reviewer', where: 'seoul-dengoku / 캐릭터 만들기', parent: null, isAgent: true, labels: {} },
  ]);
  assert.equal(spRevFolded.find((t) => t.address === 'windows/t2nk').isSubAgent, true);
  assert.equal(spRevFolded.find((t) => t.address === 'windows/t2nk').isDetachedSubagent, true);
  assert.equal(spRevFolded.find((t) => t.address === 'windows/t2np').isSubAgent, false);
  assert.equal(spRevFolded.find((t) => t.address === 't-ws').isSubAgent, false);
  assert.equal(spRevFolded.find((t) => t.address === 't-ar').isSubAgent, false);
  assert.equal(spRevFolded.find((t) => t.address === 't-rb').isSubAgent, false);
  assert.equal(spRevFolded.find((t) => t.address === 't-pa').isSubAgent, false, 'paneId-attached architect-1234 matches desktop hasSpace predicate');
  assert.equal(spRevFolded.find((t) => t.address === 'windows/t2r9').isSubAgent, true, 'subagent template codex-reviewer classifies custom-named lane as subagent');

  // Truncated 6-hex generated subagent names like codex-imple-4378bf / codex-x-abc123 stay subagents while ordinary user names stay root
  const genFolded = foldTerminalsAndWorkspaces([
    { address: 't1px', name: 'codex-imple-4378bf', provider: 'codex', where: '', cwd: 'demo/work', parent: null, isAgent: true, labels: {} },
    { address: 't1py', name: 'claude-debug-1a2b3c', provider: 'claude', where: '', cwd: 'demo/work', parent: null, isAgent: true, labels: {} },
    { address: 't1p1', name: 'codex-x-abc123', provider: 'codex', where: '', cwd: 'demo/work', parent: null, isAgent: true, labels: {} },
    { address: 't1ok', name: 'codex-main', provider: 'codex', where: 'gild / 1', cwd: 'demo/gild', parent: null, isAgent: true, labels: {} },
    { address: 't1dt', name: 'codex-debug-tools', provider: 'codex', where: 'gild / 2', cwd: 'demo/gild', parent: null, isAgent: true, labels: {} },
    { address: 't1an', name: 'claude-audit-notes', provider: 'claude', where: 'gild / 3', cwd: 'demo/gild', parent: null, isAgent: true, labels: {} },
    { address: 't1ar', name: 'codex-architect', provider: 'codex', where: 'gild / 4', cwd: 'demo/gild', parent: null, isAgent: true, labels: {} },
  ]);
  assert.equal(genFolded.find((t) => t.address === 't1px').isSubAgent, true);
  assert.equal(genFolded.find((t) => t.address === 't1py').isSubAgent, true);
  assert.equal(genFolded.find((t) => t.address === 't1p1').isSubAgent, true);
  assert.equal(genFolded.find((t) => t.address === 't1ok').isSubAgent, false);
  assert.equal(genFolded.find((t) => t.address === 't1dt').isSubAgent, false);
  assert.equal(genFolded.find((t) => t.address === 't1an').isSubAgent, false);
  assert.equal(genFolded.find((t) => t.address === 't1ar').isSubAgent, false);
});

test('foldTerminalsAndWorkspaces promotes root status to working when any folded child subagent is working', () => {
  const folded = foldTerminalsAndWorkspaces([
    { address: 't-root-1', name: 'agy-main', provider: 'agy', status: 'done', where: 'gild / 1', cwd: 'demo/gild', parent: null, isAgent: true, labels: {} },
    { address: 't-sub-1', name: 'codex-worker-1', provider: 'codex', status: 'working', where: '', cwd: 'demo/gild', parent: 't-root-1', isAgent: true, labels: {} },
    { address: 't-root-2', name: 'agy-blocked', provider: 'agy', status: 'blocked', where: 'gild / 2', cwd: 'demo/gild', parent: null, isAgent: true, labels: {} },
    { address: 't-sub-2', name: 'codex-worker-2', provider: 'codex', status: 'working', where: '', cwd: 'demo/gild', parent: 't-root-2', isAgent: true, labels: {} },
    { address: 't-root-3', name: 'agy-idle', provider: 'agy', status: 'done', where: 'gild / 3', cwd: 'demo/gild', parent: null, isAgent: true, labels: {} },
    { address: 't-sub-3', name: 'codex-worker-3', provider: 'codex', status: 'done', where: '', cwd: 'demo/gild', parent: 't-root-3', isAgent: true, labels: {} },
  ]);
  assert.equal(folded.find((t) => t.address === 't-root-1').status, 'working');
  assert.equal(folded.find((t) => t.address === 't-root-1').workingChildCount, 1);
  assert.equal(folded.find((t) => t.address === 't-root-2').status, 'blocked');
  assert.equal(folded.find((t) => t.address === 't-root-3').status, 'done');
});
