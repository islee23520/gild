const ART_LINKS_CACHE_MAX = 128;
const artLinksCache = new Map();

export const shouldSkipNoopTranscript = ({ resCode, raw, prev, forceScroll = false }) =>
  resCode === 0
  && !forceScroll
  && Boolean(prev)
  && !prev.loading
  && !prev.error
  && String(raw ?? '') === String(prev.raw ?? '');

const capMemSig = (cm) => {
  if (!cm || typeof cm !== 'object') return '';
  try {
    const raw = JSON.stringify(cm, (_k, v) => (
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
        : v
    ));
    if (raw.length <= 8192) return raw;
    let h = 2166136261;
    for (let i = 0; i < raw.length; i += 1) h = Math.imul(h ^ raw.charCodeAt(i), 16777619);
    return `${raw.length}:${(h >>> 0).toString(36)}:${raw.slice(0, 256)}:${raw.slice(-256)}`;
  } catch { return ''; }
};

export const nativeSnapshotSig = (st) => {
  if (!st || typeof st !== 'object') return '';
  const turns = Array.isArray(st.turns) ? st.turns : [];
  const turnsSig = turns.map((t) => {
    const lw = t?.work?.length ? t.work[t.work.length - 1] : null;
    return `${t?.role || ''}:${t?.at || ''}:${t?.text?.length || 0}:${t?.text ? t.text.slice(-24) : ''}:${t?.work?.length || 0}:${lw?.name || ''}:${lw?.summary || ''}`;
  }).join(';');
  const quotas = Array.isArray(st.quotas) ? st.quotas.map((q) => `${q?.label || ''}=${q?.pct ?? ''}:${q?.reset || ''}`).join(',') : '';
  const arts = Array.isArray(st.artifacts) ? st.artifacts.map((a) => `${a?.path || ''}:${a?.kind || ''}`).join(',') : '';
  const dags = Array.isArray(st.dags) ? st.dags.map((d) => `${d?.key || ''}:${d?.running || 0}:${d?.completed || 0}`).join(',') : '';
  const sw = st.swarm?.counts || {};
  const pp = st.pendingPrompt || {};
  const subs = Array.isArray(st.hcLanes) ? st.hcLanes.length : 0;
  const liveSubs = Array.isArray(st.liveSubagents) ? st.liveSubagents.length : 0;
  return [
    st.provider || '', st.convId || '', st.convTitle || '', st.model || '', st.cycleMode || '', st.agentState || '',
    st.dbStatus || '', st.turnSettled ? 1 : 0,
    st.ctxPct ?? '', st.ulwArmed ? 1 : 0, st.todoDone ?? 0, st.todoTotal ?? 0,
    st.activeTodoPreview || '', st.goal?.id || '', st.goal?.done ?? '', st.goal?.total ?? '',
    turns.length, turnsSig, pp.kind || '', pp.title || '', pp.artifact?.path || '', pp.artifacts?.length || 0, pp.questions?.length || 0, subs, liveSubs,
    sw.working ?? '', sw.live ?? '', quotas, arts, dags, capMemSig(st.capabilitiesMemory), capMemSig(st.cockpitTelemetry),
  ].join('|');
};

const artifactListSig = (b) => {
  if (!b || typeof b !== 'object') return '';
  const items = Array.isArray(b.items) ? b.items : [];
  return `${b.address || ''}|${b.machine || ''}|${b.provider || ''}|${b.loading ? 1 : 0}|${items.length}|${items.map((a) => `${a?.path || ''}:${a?.name || ''}:${a?.kind || ''}`).join(',')}`;
};

export const sameArtifactBundle = (prev, next) => artifactListSig(prev) === artifactListSig(next);

const inspectorSig = (b) => {
  if (!b || typeof b !== 'object') return '';
  const todos = Array.isArray(b.todos) ? b.todos.map((x) => `${x?.status || ''}:${x?.title || ''}`).join(',') : '';
  const quotas = Array.isArray(b.quotas) ? b.quotas.map((q) => `${q?.label || ''}=${q?.pct ?? ''}:${q?.reset || ''}`).join(',') : '';
  const dags = Array.isArray(b.dags) ? b.dags.map((d) => `${d?.key || ''}:${d?.running || 0}:${d?.completed || 0}`).join(',') : '';
  const hcLanes = Array.isArray(b.hcLanes) ? b.hcLanes.map((l) => `${l?.address || ''}:${l?.status || ''}`).join(',') : '';
  const sw = b.swarm?.counts || {};
  return [
    b.address || '', b.machine || '', b.provider || '', b.isDori ? 1 : 0, b.loading ? 1 : 0,
    b.model || '', b.cycleMode || '', b.agentState || '', b.ctxPct ?? '',
    b.todoDone ?? 0, b.todoTotal ?? 0, b.activeTodoPreview || '', b.ulwArmed ? 1 : 0,
    b.goal?.id || '', b.goal?.done ?? '', b.goal?.total ?? '',
    sw.working ?? '', sw.live ?? '', todos, quotas, dags, hcLanes, capMemSig(b.capabilitiesMemory), capMemSig(b.cockpitTelemetry),
  ].join('|');
};

export const sameInspectorBundle = (prev, next) => inspectorSig(prev) === inspectorSig(next);

export const memoExtractArtifactLinks = (text, targetMachine, extractFn) => {
  const src = String(text || '');
  if (!src) return [];
  const key = `${targetMachine || ''}\0${src.length}\0${src}`;
  const hit = artLinksCache.get(key);
  if (hit) {
    artLinksCache.delete(key);
    artLinksCache.set(key, hit);
    return hit;
  }
  const links = extractFn(src, targetMachine);
  if (artLinksCache.size >= ART_LINKS_CACHE_MAX) artLinksCache.delete(artLinksCache.keys().next().value);
  artLinksCache.set(key, links);
  return links;
};

export const memoDetectPendingPrompt = (view, { status, nativePrompt, rawScreen }, detectFn) => {
  if (!view) return detectFn({ status, nativePrompt, rawScreen });
  const cache = view._promptMemoMap instanceof Map ? view._promptMemoMap : (view._promptMemoMap = new Map());
  const raw = String(rawScreen || ''), tail = raw.length > 1024 ? raw.slice(-1024) : raw;
  const key = `${status || ''}|${nativePrompt?.kind || ''}|${raw.length}|${tail}`;
  const hit = cache.get(key);
  if (hit && hit.nativePrompt === nativePrompt) return hit.result;
  const result = detectFn({ status, nativePrompt, rawScreen });
  if (cache.size >= 8) cache.delete(cache.keys().next().value);
  cache.set(key, { nativePrompt, result });
  return result;
};
