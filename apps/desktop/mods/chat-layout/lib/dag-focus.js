// Consumer arbitration for unified Swarm × DAG × Workflow focus (v4.5.0 contract).
// 3-state policy: follow (default) / non-stealing offer (recent input <3s) / manualPin.
export const RECENT_INPUT_MS = 3000;

const runFreshness = (r) => {
  const seq = Number(r?.seq || 0);
  const iso = Date.parse(String(r?.updatedAtIso || r?.updatedAt || '')) || 0;
  const mt = Number(r?.mtime || 0) * 1000;
  return { seq, ts: Math.max(iso, mt) };
};

export const snapshotFreshness = (data) => {
  const runs = Array.isArray(data?.runs) ? data.runs : [];
  let maxSeq = Number(data?.maxSeq || 0);
  let maxTs = 0;
  for (const r of runs) {
    const f = runFreshness(r);
    if (f.seq > maxSeq) maxSeq = f.seq;
    if (f.ts > maxTs) maxTs = f.ts;
  }
  return { maxSeq, maxTs };
};

// Monotonic freshness gate: slower polls never clobber newer (seq, updated_at) snapshots.
export const chooseNewerDagSnapshot = (prev, next) => {
  if (!next || typeof next !== 'object') return prev || { activeCount: 0, runs: [], library: [] };
  if (!prev || typeof prev !== 'object') return next;
  const pf = snapshotFreshness(prev);
  const nf = snapshotFreshness(next);
  if (pf.maxSeq > 0 && nf.maxSeq > 0 && nf.maxSeq < pf.maxSeq) return prev;
  if (pf.maxSeq === nf.maxSeq && pf.maxTs > 0 && nf.maxTs > 0 && nf.maxTs < pf.maxTs) return prev;
  return next;
};

export const pickLatestFocusHint = (runs = []) => {
  let best = null;
  for (const r of Array.isArray(runs) ? runs : []) {
    const fh = r?.focusHint;
    if (!fh || typeof fh !== 'object') continue;
    const seq = Number(fh.seq || r.seq || 0);
    if (!best || seq > best.seq) {
      best = {
        seq,
        targetKey: String(fh.target_key || r.key || ''),
        targetNode: String(fh.target_node || ''),
        kind: String(fh.kind || ''),
        runName: String(r.name || r.key || ''),
        runStatus: String(r.status || ''),
      };
    }
  }
  return best;
};

export const pickPreferredActiveRun = (runs = [], hint = null) => {
  const list = Array.isArray(runs) ? runs : [];
  const active = list.filter((r) => r?.status === 'running' || r?.status === 'paused' || (r?.counts?.running || 0) > 0);
  if (active.length === 0) return list[0] || null;
  if (hint?.targetKey) {
    const hit = active.find((r) => r.key === hint.targetKey);
    if (hit) return hit;
  }
  return [...active].sort((a, b) => {
    const fa = runFreshness(a);
    const fb = runFreshness(b);
    if (fb.seq !== fa.seq) return fb.seq - fa.seq;
    return fb.ts - fa.ts;
  })[0];
};

export const resolveDagFocus = ({ runs = [], st = {}, nowMs = Date.now(), mayTakeFocus = true } = {}) => {
  const list = Array.isArray(runs) ? runs : [];
  const follow = st.follow !== false;
  const hint = pickLatestFocusHint(list);
  const preferred = pickPreferredActiveRun(list, hint);
  const pinned = st.selectedRun ? list.find((r) => r.key === st.selectedRun) : null;
  const hasActive = list.some((r) => r?.status === 'running' || (r?.counts?.running || 0) > 0);

  if (st.seenHintSeq == null) {
    st.seenHintSeq = hint ? hint.seq : 0;
  }
  const hasNewHint = Boolean(hint && hint.seq > (st.seenHintSeq || 0) && (hint.kind === 'started' || hint.kind === 'running' || hint.kind === 'blocked' || hint.kind === 'failed'));
  const recentInput = (nowMs - Number(st.lastUserInputAt || 0)) < RECENT_INPUT_MS;

  let curRun = null;
  let offer = null;
  let focusNodeId = '';

  if (follow) {
    if (hasNewHint && (!mayTakeFocus || recentInput) && pinned && pinned.key !== preferred?.key) {
      curRun = pinned;
      offer = { key: preferred.key, node: hint.targetNode || '', label: preferred.name || preferred.key, seq: hint.seq };
    } else {
      curRun = preferred || pinned || list[0] || null;
      if (hasNewHint) st.seenHintSeq = hint.seq;
      if (curRun && hint && hint.targetKey === curRun.key && hint.targetNode) {
        focusNodeId = hint.targetNode;
      }
    }
  } else {
    curRun = pinned || preferred || list[0] || null;
    if (hasActive && preferred && curRun && preferred.key !== curRun.key) {
      offer = { key: preferred.key, node: hint?.targetKey === preferred.key ? hint.targetNode : '', label: preferred.name || preferred.key, seq: hint?.seq || 0 };
    }
  }

  return { curRun, follow, offer, focusNodeId, preferredActive: hasActive ? preferred : null };
};
