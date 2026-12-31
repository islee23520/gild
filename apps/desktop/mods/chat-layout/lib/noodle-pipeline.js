import * as fs from 'fs/promises';
import { mergeSupersetRuns } from './dag-layout.js';

const MAX_DEPTH = 6, CACHE_TTL_MS = 8000, MAX_EVENTS = 30;
const SECRET_KEY_RE = /(?:^|[_-])(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|id[_-]?token|bearer|token|secret|password|passwd|private[_-]?key|credentials?|authorization|cookie|client[_-]?secret|signing[_-]?key|webhook[_-]?secret|dsn)(?:$|[_-])/i;
const PRIV_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._\-+/=]{8,}/gi;
const URL_CRED_RE = /([a-z][a-z0-9+.-]*:\/\/[^:/\s]+):([^@/\s]+)@/gi;
const TOKEN_PREFIX_RE = /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|glpat-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{16,})/g;
const INLINE_KV_RE = /\b([A-Za-z0-9_-]*(?:api[_-]?key|secret|password|passwd|token|authorization))\s*([:=])\s*["']?(?!\[REDACTED\]|(?:Bearer|Basic)\b)([^\s"',;]{6,})["']?/gi;
const TERMINAL_NEXT = new Set(['end', 'done', 'none', 'finish', 'complete', 'completed', '-']);

const asArr = (x) => (Array.isArray(x) ? x : []);
const joinPath = (a, b) => `${String(a || '').replace(/[\\/]+$/, '')}/${String(b || '').replace(/^[\\/]+/, '')}`;
const isSecretKey = (k) => SECRET_KEY_RE.test(String(k || '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase());
const slugId = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'step';
const splitList = (raw) => String(raw || '').split(/[,;|]+/).map((s) => s.replace(/^[`'"\s]+|[`'"\s]+$/g, '').trim()).filter((s) => s && !TERMINAL_NEXT.has(s.toLowerCase()));

export const redactText = (text) => String(text ?? '')
  .replace(PRIV_KEY_RE, '[REDACTED]').replace(URL_CRED_RE, '$1:[REDACTED]@').replace(BEARER_RE, '$1 [REDACTED]')
  .replace(TOKEN_PREFIX_RE, '[REDACTED]').replace(INLINE_KV_RE, '$1$2[REDACTED]');

export const redactValue = (val, depth = 0, seen = new WeakSet()) => {
  if (val === null || val === undefined || typeof val === 'number' || typeof val === 'boolean') return val;
  if (typeof val === 'string') return redactText(val);
  if (depth > MAX_DEPTH || typeof val !== 'object' || seen.has(val)) return depth > MAX_DEPTH || seen.has(val) ? '[TRUNCATED]' : String(val);
  seen.add(val);
  const out = Array.isArray(val)
    ? val.map((item) => redactValue(item, depth + 1, seen))
    : Object.fromEntries(Object.entries(val).map(([k, v]) => [k, isSecretKey(k) ? '[REDACTED]' : redactValue(v, depth + 1, seen)]));
  seen.delete(val);
  return out;
};

const applyStepField = (step, rawKey, rawVal) => {
  const k = rawKey.toLowerCase(), v = String(rawVal || '').trim().replace(/^["'`]|["'`]$/g, '');
  if (k === 'by' || k === 'role' || k === 'model') step.by = step.by || v;
  else if (k === 'next') step.next.push(...splitList(v));
  else if (/^(dep|deps|need|needs)$/.test(k)) step.deps.push(...splitList(v));
  else if (/^asks?$/.test(k)) step.asks = v;
  else if (k === 'prompt' || k === 'description') step.preview = step.preview || v;
};

const parseWorkflowMarkdown = (fileName, rawText) => {
  const base = String(fileName || 'workflow.md').replace(/\.md$/i, '');
  let title = base, description = '', inFront = false, cur = null;
  const lines = redactText(rawText || '').split(/\r?\n/), body = [], steps = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (i === 0 && line.trim() === '---') { inFront = true; continue; }
    if (inFront) {
      if (line.trim() === '---') { inFront = false; continue; }
      const fm = line.match(/^(name|title|description)\s*:\s*(.+)$/i);
      if (fm) { const v = fm[2].trim().replace(/^["']|["']$/g, ''); if (fm[1].toLowerCase() === 'description') description = v; else title = v; }
      continue;
    }
    body.push(line);
  }
  const flush = () => { if (cur?.name) steps.push(cur); cur = null; };
  const newStep = (name) => { cur = { name: name.trim(), by: '', next: [], deps: [], asks: '', preview: '' }; };
  for (const raw of body) {
    const line = raw.trim();
    if (!line) continue;
    const h1 = !cur && !steps.length && line.match(/^#\s+(.+)$/);
    if (h1) { title = h1[1].trim(); continue; }
    const sh = line.match(/^#{2,4}\s+(?:step\s*\d*\s*[:.-]?\s*)?(.+)$/i);
    if (sh) { flush(); if (!/^(overview|notes|summary|context|steps)$/i.test(sh[1].trim())) newStep(sh[1]); continue; }
    const bl = line.match(/^(?:\d+[.)]|[-*])\s+\*{0,2}([A-Za-z0-9][A-Za-z0-9 _./-]{0,48})\*{0,2}(?:\s+[—–-]\s+(.+))?$/);
    if (bl && !/^(?:by|next|deps?|needs?|asks?|model|role|prompt|notes?)$/i.test(bl[1].trim()) && (/^\d+[.)]\s/.test(line) || /\b(?:by|next|asks?)\s*:/i.test(bl[2] || '') || !cur)) {
      flush(); newStep(bl[1]);
      for (const seg of (bl[2] || '').split(/,\s*(?=[A-Za-z]+\s*:)/)) {
        const kv = seg.match(/^(by|next|deps?|needs?|asks?|model|role)\s*:\s*(.+)$/i);
        if (kv) applyStepField(cur, kv[1], kv[2]);
      }
      continue;
    }
    const kv = cur && line.match(/^(?:[-*]\s+)?\*{0,2}(by|next|deps?|needs?|asks?|model|role|prompt|description)\*{0,2}\s*:\s*(.+)$/i);
    if (kv) { applyStepField(cur, kv[1], kv[2]); continue; }
    if (cur) cur.preview = (cur.preview ? `${cur.preview} ${line}` : line).slice(0, 260);
    else if (!description && !line.startsWith('#')) description = line.slice(0, 180);
  }
  flush();
  return redactValue({ name: slugId(base), file: String(fileName || ''), title, description, steps });
};

const readJsonSafe = async (fsApi, fp) => {
  try { const raw = await fsApi.readFile(fp, 'utf8'); return raw ? redactValue(JSON.parse(String(raw))) : null; }
  catch { return null; }
};

export const readNoodleWorkspace = async (cwd, { fs: fsApi = fs } = {}) => {
  const root = String(cwd || '').trim();
  if (!root || !fsApi?.readFile) return { cwd: root, present: false, mise: null, orders: null, workflows: [] };
  const mise = await readJsonSafe(fsApi, joinPath(root, '.noodle/mise.json'));
  const orders = await readJsonSafe(fsApi, joinPath(root, '.noodle/orders.json'));
  const wfDir = joinPath(root, 'factory/workflows'), workflows = [];
  if (typeof fsApi.readdir === 'function') {
    const entries = await fsApi.readdir(wfDir).catch(() => []);
    const files = (Array.isArray(entries) ? entries : []).map((e) => (typeof e === 'string' ? e : String(e?.name || ''))).filter((n) => n.endsWith('.md')).sort();
    for (const file of files) {
      const txt = await fsApi.readFile(joinPath(wfDir, file), 'utf8').catch(() => null);
      if (txt) workflows.push(parseWorkflowMarkdown(file, txt));
    }
  }
  return { cwd: root, present: Boolean(mise || orders || workflows.length), mise, orders, workflows };
};

export const projectFactoryWorkflowAsDagRun = (workflow, index = 0) => {
  if (!workflow || typeof workflow !== 'object') return null;
  const wfName = slugId(workflow.name || workflow.title || `workflow-${index + 1}`);
  const steps = Array.isArray(workflow.steps) ? workflow.steps.filter((s) => s?.name) : [];
  const ids = steps.map((s) => String(s.name).trim());
  const byLower = new Map(ids.map((id) => [id.toLowerCase(), id]));
  const depMap = new Map(ids.map((id) => [id, new Set()]));
  for (const s of steps) {
    const id = String(s.name).trim();
    for (const d of Array.isArray(s.deps) ? s.deps : splitList(s.deps)) {
      const hit = byLower.get(String(d).toLowerCase());
      if (hit && hit !== id) depMap.get(id).add(hit);
    }
    for (const nx of Array.isArray(s.next) ? s.next : splitList(s.next)) {
      const hit = byLower.get(String(nx).toLowerCase());
      if (hit && hit !== id) depMap.get(hit).add(id);
    }
  }
  const memo = new Map(), visiting = new Set();
  const waveOf = (id) => {
    if (memo.has(id)) return memo.get(id);
    if (visiting.has(id)) return 1;
    visiting.add(id);
    let w = 1;
    for (const d of depMap.get(id) || []) if (!visiting.has(d)) w = Math.max(w, waveOf(d) + 1);
    visiting.delete(id); memo.set(id, w);
    return w;
  };
  const nodes = steps.map((s) => {
    const id = String(s.name).trim(), w = waveOf(id);
    const acyclicDeps = [...(depMap.get(id) || [])].filter((d) => waveOf(d) < w);
    return { id, wave: w, status: 'pending', route: String(s.by || ''), deps: acyclicDeps, asks: String(s.asks || ''), preview: String(s.preview || s.asks || '') };
  }).sort((a, b) => a.wave - b.wave || ids.indexOf(a.id) - ids.indexOf(b.id));
  return {
    key: `factory:${wfName}`, name: `Factory · ${workflow.title || wfName}`, kind: 'factory',
    status: 'idle', phase: String(workflow.description || ''), total: nodes.length,
    counts: { total: nodes.length, completed: 0, running: 0, pending: nodes.length, failed: 0, skipped: 0, paused: 0 },
    nodes,
  };
};

const toStageStatus = (raw) => {
  const s = String(raw || '').toLowerCase();
  if (/^(completed|complete|done|passed|merged|skipped)$/.test(s)) return 'completed';
  if (/^(merging|merge|integrating|land|landing)$/.test(s)) return 'merging';
  if (/^(active|running|working|in[_-]?progress|paused|review)$/.test(s)) return 'active';
  if (/^(failed|fail|error|blocked|aborted|cancelled)$/.test(s)) return 'failed';
  return 'pending';
};
const toDagStatus = (st) => (st === 'active' || st === 'merging' ? 'running' : (st === 'completed' || st === 'failed' ? st : 'pending'));
const countStatuses = (nodes) => nodes.reduce((c, n) => { c[n.status] = (c[n.status] || 0) + 1; return c; }, { total: nodes.length, completed: 0, running: 0, pending: 0, failed: 0, skipped: 0, paused: 0 });

const mapNoodleOrder = (o, idx) => ({
  id: String(o?.id || `order-${idx + 1}`), title: String(o?.title || o?.name || o?.id || `Order ${idx + 1}`),
  sourceKind: 'noodle', status: toStageStatus(o?.status || o?.state), branch: String(o?.branch || ''),
  worktree: String(o?.worktree || ''), rationale: String(o?.rationale || o?.summary || o?.description || ''),
  stages: (Array.isArray(o?.stages) ? o.stages : (Array.isArray(o?.steps) ? o.steps : [])).map((rawS, si) => {
    const s = typeof rawS === 'string' ? { name: rawS } : (rawS && typeof rawS === 'object' ? rawS : {});
    return {
      id: String(s.id || s.task_key || s.name || `s${si + 1}`), name: String(s.name || s.task_key || s.id || `Stage ${si + 1}`),
      status: toStageStatus(s.status || s.state), role: String(s.role || s.skill || s.by || ''),
      model: String(s.model || s.runtime || ''), sessionAddr: String(s.sessionAddr || s.session || s.laneAddress || s.conversationId || ''),
      elapsedSec: Number.isFinite(Number(s.elapsedSec ?? s.elapsed_sec)) ? Number(s.elapsedSec ?? s.elapsed_sec) : null, asks: String(s.asks || ''),
    };
  }),
});

const buildTopologyRun = (orders) => {
  if (!orders.length) return null;
  const anyActive = orders.some((o) => o.status === 'active' || o.status === 'merging');
  const anyFailed = orders.some((o) => o.status === 'failed');
  const allCompleted = orders.every((o) => o.status === 'completed');
  const topoStatus = anyActive ? 'running' : (anyFailed ? 'failed' : (allCompleted ? 'completed' : 'pending'));
  const nodes = [{ id: 'orchestrator', wave: 1, status: topoStatus, deps: [], route: 'orchestrator', model: '', preview: `${orders.length} pipelines` }];
  const picked = orders.slice(0, 6);
  for (const o of picked) nodes.push({ id: o.id, wave: 2, status: toDagStatus(o.status), deps: ['orchestrator'], route: o.sourceKind, model: '', preview: o.title });
  let sCount = 0;
  for (const o of picked) {
    const act = o.stages.filter((s) => s.status === 'active' || s.status === 'merging' || s.status === 'failed');
    for (const s of (act.length ? act : o.stages.slice(0, 1)).slice(0, 2)) {
      if (sCount++ >= 8) break;
      nodes.push({ id: `${o.id}:${s.id}`, wave: 3, status: toDagStatus(s.status), deps: [o.id], route: s.role, model: s.model, laneAddress: s.sessionAddr, preview: s.asks || s.name });
    }
  }
  return { key: 'noodle:topology', name: 'Noodle · Topology', kind: 'noodle', status: topoStatus, total: nodes.length, counts: countStatuses(nodes), nodes };
};

export const projectNoodleOrders = (noodleData, { dagRuns = [], swarm = null, gitWorktrees = [], ulwGoals = null } = {}) => {
  const nd = noodleData && typeof noodleData === 'object' ? noodleData : {};
  const orders = [], reviews = [], events = [], workflowRuns = [];
  const orderListA = Array.isArray(nd.orders) ? nd.orders : (Array.isArray(nd.orders?.orders) ? nd.orders.orders : []);
  const orderListB = Array.isArray(nd.mise?.orders) ? nd.mise.orders : [];
  const seenO = new Set();
  const rawOrders = [...orderListA, ...orderListB].filter((o) => {
    const explicitId = typeof o?.id === 'string' || typeof o?.id === 'number' ? String(o.id).trim() : '';
    if (!explicitId) return true;
    if (seenO.has(explicitId)) return false;
    seenO.add(explicitId);
    return true;
  });
  let genSeq = 1;
  rawOrders.forEach((o) => {
    let oid = typeof o?.id === 'string' || typeof o?.id === 'number' ? String(o.id).trim() : '';
    if (!oid) { while (seenO.has(`order-${genSeq}`)) genSeq += 1; oid = `order-${genSeq++}`; seenO.add(oid); }
    orders.push(mapNoodleOrder({ ...o, id: oid }, orders.length));
  });
  for (const r of [...asArr(nd.orders?.reviews), ...asArr(nd.mise?.reviews)]) reviews.push({ id: String(r?.id || `rev-${reviews.length + 1}`), title: String(r?.title || r?.summary || 'Review'), branch: String(r?.branch || ''), status: String(r?.status || 'pending'), address: String(r?.address || r?.session || ''), summary: String(r?.summary || '') });
  for (const ev of [...asArr(nd.orders?.events), ...asArr(nd.mise?.events)]) events.push({ id: String(ev?.id || `ev-${events.length + 1}`), ts: String(ev?.ts || ev?.time || ''), actor: String(ev?.actor || ev?.source || 'noodle'), kind: String(ev?.kind || 'event'), text: String(ev?.text || ev?.message || '') });
  const mergedRuns = mergeSupersetRuns(Array.isArray(dagRuns) ? dagRuns : [], swarm);
  for (const run of mergedRuns) {
    const nodes = Array.isArray(run?.nodes) ? run.nodes : [];
    orders.push({ id: String(run.key || run.name), title: String(run.name || run.key), sourceKind: run.kind === 'swarm' ? 'swarm' : 'dag', status: toStageStatus(run.status), branch: String(run.branch || ''), worktree: String(run.worktree || ''), rationale: String(run.phase || ''), stages: nodes.slice(0, 8).map((n) => ({ id: String(n.id), name: String(n.id), status: toStageStatus(n.status), role: String(n.route || n.mode || ''), model: String(n.model || ''), sessionAddr: String(n.laneAddress || n.conversationId || ''), elapsedSec: n.elapsedSec ?? null, asks: String(n.asks || '') })) });
    for (const n of nodes) if (n.status === 'failed' || (n.status === 'paused' && n.asks)) reviews.push({ id: `dag-rev-${run.key}-${n.id}`, title: `${run.name} · ${n.id}`, branch: '', status: n.status, address: String(n.laneAddress || n.conversationId || ''), summary: String(n.error || n.asks || 'Needs attention') });
    for (const b of run.boardTail || []) events.push({ id: `b-${run.key}-${b.seq ?? events.length}`, ts: String(b.ts || ''), actor: String(b.sender || b.channel || 'board'), kind: 'board', text: String(b.preview || b.text || '') });
  }
  const gArr = Array.isArray(ulwGoals) ? ulwGoals : (Array.isArray(ulwGoals?.goals) ? ulwGoals.goals : (ulwGoals?.id ? [ulwGoals] : []));
  if (gArr.length) {
    const stages = gArr.slice(0, 8).map((g, i) => ({ id: String(g?.id || `G00${i + 1}`), name: String(g?.id || `G00${i + 1}`), status: g?.status === 'complete' || g?.status === 'completed' ? 'completed' : toStageStatus(g?.status || 'active'), role: 'goal', model: '', sessionAddr: '', elapsedSec: null, asks: String(g?.title || '') }));
    const done = stages.filter((s) => s.status === 'completed').length;
    orders.push({ id: 'ulw-goals', title: String(gArr[0]?.title || 'ULW Goal Loop'), sourceKind: 'ulw', status: done === stages.length ? 'completed' : 'active', branch: '', worktree: '', rationale: `${done}/${stages.length} goals complete`, stages });
  }
  const wfs = Array.isArray(nd.workflows) ? nd.workflows : [];
  wfs.forEach((wf, i) => {
    const dag = projectFactoryWorkflowAsDagRun(wf, i);
    if (!dag) return;
    workflowRuns.push(dag);
    orders.push({ id: dag.key, title: dag.name, sourceKind: 'factory', status: 'pending', branch: '', worktree: '', rationale: dag.phase, stages: dag.nodes.map((n) => ({ id: n.id, name: n.id, status: 'pending', role: n.route, model: '', sessionAddr: '', elapsedSec: null, asks: n.asks })) });
  });
  for (const wt of Array.isArray(gitWorktrees) ? gitWorktrees : []) if (!wt?.isCurrent && (wt?.branch || wt?.name)) reviews.push({ id: `wt-${wt.name || wt.branch}`, title: String(wt.name || wt.branch), branch: String(wt.branch || ''), status: wt.prunable ? 'prunable' : (wt.locked ? 'locked' : 'worktree'), address: '', summary: String(wt.path || wt.head || '') });
  events.sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')));
  const source = rawOrders.length || nd.mise ? 'noodle' : (mergedRuns.length || gArr.length ? 'dag+factory' : (wfs.length ? 'factory' : 'empty'));
  return { present: Boolean(orders.length || reviews.length || events.length || workflowRuns.length), source, orders, reviews, events: events.slice(0, MAX_EVENTS), workflowRuns, topologyRun: buildTopologyRun(orders) };
};

export const ensureNoodlePipelineLoaded = (view, insp, cx, force = false) => {
  const cwd = String(insp?.cwd || insp?.folder || '').trim(), key = `${insp?.machine || 'local'}|${cwd}`;
  const st = view.noodleState || (view.noodleState = { key: '', loading: false, data: null, error: null, lastAt: 0 });
  if (!cwd || (insp?.machine && insp.machine !== 'local')) {
    if (st.key !== key || st.data || st.loading) Object.assign(st, { key, loading: false, data: null, error: null, lastAt: 0 });
    return st;
  }
  if (!force && st.key === key && (st.loading || (st.data && Date.now() - (st.lastAt || 0) < CACHE_TTL_MS))) return st;
  if (st.key !== key) Object.assign(st, { data: null, error: null, lastAt: 0 });
  st.key = key; st.loading = true;
  if (!cx?.spawn) return st;
  cx.spawn(async (nextCx) => {
    try {
      const data = await readNoodleWorkspace(cwd);
      if (view.noodleState?.key === key) Object.assign(view.noodleState, { loading: false, lastAt: Date.now(), data, error: null });
    } catch (err) {
      if (view.noodleState?.key === key) Object.assign(view.noodleState, { loading: false, error: String(err?.message || err) });
    } finally { nextCx?.notify?.(); }
  });
  return st;
};
