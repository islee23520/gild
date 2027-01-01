import { mergeSupersetRuns } from './dag-layout.js';

const toNodeStatus = (raw) => {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'working' || s === 'running' || s === 'active' || s === 'in_progress') return 'running';
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'verified' || s === 'ready' || s === 'idle') return 'completed';
  if (s === 'failed' || s === 'error' || s === 'blocked') return 'failed';
  if (s === 'paused' || s === 'waiting') return 'paused';
  return 'pending';
};

const countRunNodes = (nodes) => {
  const c = { running: 0, completed: 0, failed: 0, pending: 0, skipped: 0, paused: 0 };
  for (const n of nodes) {
    const st = n?.status || 'pending';
    c[st in c ? st : 'pending'] += 1;
  }
  return c;
};

const normCwd = (raw) => String(raw || '').trim().replace(/[\\/]+$/, '');

export const buildLiveSessionRun = ({ insp = null, liveTerminals = [] } = {}) => {
  if (!insp || typeof insp !== 'object') return null;
  const selfAddr = String(insp.address || '').trim();
  const selfCwd = normCwd(insp.cwd || insp.folder);
  const liveSubs = Array.isArray(insp.liveSubagents) ? insp.liveSubagents : [];
  const hcLanes = Array.isArray(insp.hcLanes) ? insp.hcLanes : [];
  const recentSubs = Array.isArray(insp.recentSubagents) ? insp.recentSubagents : [];
  const todos = Array.isArray(insp.todos) ? insp.todos : [];

  const peerTerms = [];
  const seenAddr = new Set(selfAddr ? [selfAddr] : []);
  for (const lane of hcLanes) if (lane?.address) seenAddr.add(String(lane.address));
  for (const sub of liveSubs) if (sub?.address) seenAddr.add(String(sub.address));
  for (const tm of (Array.isArray(liveTerminals) ? liveTerminals : [])) {
    if (!tm || tm.state !== 'live' || !tm.address || seenAddr.has(String(tm.address))) continue;
    const tmCwd = normCwd(tm.foreground?.cwd || tm.cwd);
    const sameParent = selfAddr && String(tm.parent || '') === selfAddr;
    const sameWs = selfCwd && tmCwd && (tmCwd === selfCwd || tmCwd.startsWith(`${selfCwd}/`));
    if (!sameParent && !sameWs) continue;
    seenAddr.add(String(tm.address));
    peerTerms.push(tm);
  }

  const hasWorkers = liveSubs.length > 0 || hcLanes.length > 0 || recentSubs.length > 0 || peerTerms.length > 0;
  const hasSteps = Boolean(insp.goal || insp.plan || todos.length > 0);
  if (!hasWorkers && !hasSteps) return null;

  const nodes = [];
  const usedIds = new Set();
  const uniqId = (raw) => {
    const base = String(raw || 'node').trim().slice(0, 36) || 'node';
    let id = base, i = 2;
    while (usedIds.has(id)) { id = `${base}-${i}`; i += 1; }
    usedIds.add(id);
    return id;
  };

  const rootId = uniqId(insp.name || insp.provider || 'session');
  const rootStatus = toNodeStatus(insp.status || (insp.agentState === 'working' ? 'working' : (hasWorkers && liveSubs.some((s) => toNodeStatus(s.status) === 'running') ? 'running' : 'completed')));
  nodes.push({
    id: rootId,
    label: String(insp.name || insp.convTitle || insp.provider || 'Orchestrator').slice(0, 48),
    status: rootStatus,
    wave: 1,
    route: String(insp.provider || 'orchestrator'),
    model: String(insp.model || ''),
    mode: 'agent',
    deps: [],
    laneAddress: selfAddr,
    conversationId: String(insp.convId || ''),
    preview: String(insp.goal?.title || insp.plan?.name || insp.activeTodoPreview || insp.convTitle || ''),
  });

  const wave2Ids = [];
  for (const sub of liveSubs.slice(0, 8)) {
    const id = uniqId(sub.name || sub.role || sub.address || 'subagent');
    wave2Ids.push(id);
    nodes.push({
      id,
      label: String(sub.name || sub.role || id),
      status: toNodeStatus(sub.status || 'working'),
      wave: 2,
      route: String(sub.role || sub.kind || 'subagent'),
      model: String(sub.model || ''),
      mode: sub.kind === 'swarm' ? 'swarm_group' : (sub.address ? 'hc_lane' : 'agent'),
      deps: [rootId],
      laneAddress: String(sub.address || ''),
      conversationId: String(sub.conversationId || ''),
      elapsedSec: Number.isFinite(Number(sub.elapsedSec)) ? Number(sub.elapsedSec) : null,
      preview: String(sub.task || sub.preview || sub.role || ''),
    });
  }

  for (const lane of hcLanes.slice(0, 8)) {
    const id = uniqId(lane.name || lane.address || 'hc-lane');
    wave2Ids.push(id);
    nodes.push({
      id,
      label: String(lane.name || lane.address || id),
      status: toNodeStatus(lane.status || 'working'),
      wave: 2,
      route: String(lane.role || lane.provider || 'hc_lane'),
      model: String(lane.model || ''),
      mode: 'hc_lane',
      deps: [rootId],
      laneAddress: String(lane.address || ''),
      conversationId: String(lane.conversationId || ''),
      preview: String(lane.title || lane.task || lane.address || ''),
    });
  }

  for (const tm of peerTerms.slice(0, 6)) {
    const id = uniqId(tm.name || tm.address || 'peer');
    wave2Ids.push(id);
    const st = typeof tm.status === 'string' ? tm.status : (tm.status?.state || 'idle');
    nodes.push({
      id,
      label: String(tm.name || tm.title || tm.address || id),
      status: toNodeStatus(st),
      wave: 2,
      route: String(tm.report?.app || tm.agent || tm.program?.key || 'peer'),
      model: '',
      mode: 'hc_lane',
      deps: [rootId],
      laneAddress: String(tm.address || ''),
      conversationId: '',
      preview: String(tm.title || tm.cwd || ''),
    });
  }

  if (recentSubs.length > 0) {
    const parentDeps = wave2Ids.length > 0 ? [rootId] : [rootId];
    const wave = wave2Ids.length > 0 ? 3 : 2;
    for (const h of recentSubs.slice(0, 6)) {
      const id = uniqId(h.name || h.role || 'recent-sub');
      nodes.push({
        id,
        label: String(h.name || h.role || id),
        status: toNodeStatus(h.status || 'completed'),
        wave,
        route: String(h.role || 'subagent'),
        model: String(h.model || ''),
        mode: 'agent',
        deps: parentDeps,
        laneAddress: String(h.address || ''),
        conversationId: String(h.conversationId || ''),
        preview: String(h.summary || h.task || h.role || ''),
      });
    }
  } else if (!hasWorkers && todos.length > 0) {
    let prev = rootId;
    todos.slice(0, 8).forEach((td, idx) => {
      const id = uniqId(td.title || `step-${idx + 1}`);
      nodes.push({
        id,
        label: String(td.title || id),
        status: toNodeStatus(td.status || 'pending'),
        wave: idx + 2,
        route: 'step',
        model: '',
        mode: 'agent',
        deps: [prev],
        preview: String(td.title || ''),
      });
      prev = id;
    });
  }

  const counts = countRunNodes(nodes);
  const overall = counts.running > 0 ? 'running' : (counts.failed > 0 ? 'failed' : (counts.completed === nodes.length ? 'completed' : 'pending'));
  return {
    key: `live:${selfAddr || insp.convId || 'session'}`,
    name: `Live · ${String(insp.name || insp.convTitle || insp.provider || 'Active Session').slice(0, 36)}`,
    kind: (liveSubs.length || hcLanes.length || peerTerms.length) ? 'hybrid' : 'workflow',
    phase: insp.goal?.title || insp.plan?.name || (counts.running > 0 ? `${counts.running} active` : 'live runtime'),
    status: overall,
    liveProjected: true,
    updatedAt: '',
    counts,
    total: nodes.length,
    boardTail: [],
    nodes,
  };
};

export const mergeLiveWorkspaceRuns = ({ dagRuns = [], swarm = null, insp = null, liveTerminals = [], noodleModel = null } = {}) => {
  const base = mergeSupersetRuns(Array.isArray(dagRuns) ? dagRuns : [], swarm);
  const liveRun = buildLiveSessionRun({ insp, liveTerminals });
  const extra = [
    ...(liveRun ? [liveRun] : []),
    ...(noodleModel?.topologyRun ? [noodleModel.topologyRun] : []),
    ...(Array.isArray(noodleModel?.workflowRuns) ? noodleModel.workflowRuns : []),
  ];
  const merged = [...base];
  for (const r of extra) {
    if (r?.key && !merged.some((b) => b.key === r.key)) merged.push(r);
  }
  const rank = (r) => (r?.status === 'running' ? 0 : (r?.status === 'paused' ? 1 : (r?.liveProjected ? 2 : (r?.status === 'failed' ? 3 : 4))));
  return merged.sort((a, b) => rank(a) - rank(b));
};
