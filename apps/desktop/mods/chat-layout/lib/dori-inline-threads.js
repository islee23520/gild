import { formatDoriSourceLabel, parseDoriReplyPrefix } from './dori-state.js';
import { attachLinkedLanesToThreads } from './dori-thread-links.js';
import { collectDoriThreads, doriTurnThreadKey } from './dori-threads.js';

const parseTimeMs = (raw) => {
  const s = String(raw || '').trim();
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
};

export const cleanInlineReplyText = (turn) => {
  const raw = String(turn?.text || '');
  const parsed = turn?.role === 'user' ? parseDoriReplyPrefix(raw) : null;
  return {
    text: parsed ? parsed.body : raw,
    replyMode: parsed?.mode || '',
  };
};

export const buildDirectTimelineWithInlineThreads = (
  turns = [],
  hcLanes = [],
  doriMachine = null,
  labelFn = formatDoriSourceLabel,
) => {
  const list = Array.isArray(turns) ? turns : [];
  const metaList = attachLinkedLanesToThreads(
    collectDoriThreads(list, labelFn),
    hcLanes,
    doriMachine,
    labelFn,
  );
  const metaByKey = new Map(metaList.map((m) => [m.key, m]));
  const threadBuckets = new Map();
  const entries = [];

  for (let i = 0; i < list.length; i += 1) {
    const tn = list[i];
    const tKey = doriTurnThreadKey(tn);
    if (!tKey) {
      entries.push({ item: tn, ms: parseTimeMs(tn?.at), ord: i });
      continue;
    }
    let bucket = threadBuckets.get(tKey);
    if (!bucket) {
      bucket = { key: tKey, turns: [], lastMs: null, lastOrd: i };
      threadBuckets.set(tKey, bucket);
    }
    bucket.turns.push(tn);
    const ms = parseTimeMs(tn?.at);
    if (ms !== null && (bucket.lastMs === null || ms >= bucket.lastMs)) bucket.lastMs = ms;
    bucket.lastOrd = i;
  }

  for (const [key, bucket] of threadBuckets.entries()) {
    const meta = metaByKey.get(key) || null;
    const first = bucket.turns[0];
    const rootTextHint = String(first?.threadRootText || '').trim();
    const firstClean = cleanInlineReplyText(first).text.trim();
    const hasDistinctRoot = Boolean(rootTextHint && rootTextHint !== firstClean);
    const parentText = hasDistinctRoot ? rootTextHint : firstClean;
    const parentAuthor = hasDistinctRoot
      ? String(first?.threadRootAuthor || meta?.rootAuthor || meta?.senderName || first?.senderName || first?.sender || 'Slack')
      : (first?.role === 'agent'
          ? String(first?.model || 'Direct Bot')
          : String(first?.senderName || first?.sender || (first?.external ? 'Slack' : 'You')));
    const parentAt = hasDistinctRoot ? String(first?.threadTime || first?.at || '') : String(first?.at || '');
    const replies = hasDistinctRoot ? bucket.turns : bucket.turns.slice(1);
    const lastTurn = bucket.turns[bucket.turns.length - 1] || first;
    const lastAt = String(meta?.lastAt || lastTurn?.at || '');
    const laneMs = parseTimeMs(lastAt);
    const sortMs = laneMs !== null && (bucket.lastMs === null || laneMs > bucket.lastMs) ? laneMs : bucket.lastMs;

    entries.push({
      ms: sortMs,
      ord: bucket.lastOrd,
      item: {
        kind: 'dori-inline-thread',
        threadKey: key,
        meta: meta || {
          key,
          source: String(first?.source || 'slack'),
          sourceKind: String(first?.sourceKind || ''),
          sourceLabel: labelFn ? labelFn(first?.source, first?.sourceKind) : String(first?.source || 'Slack'),
          channel: String(first?.channel || ''),
          channelDisplay: String(first?.channelName || first?.channel || ''),
          thread: String(first?.thread || ''),
          threadTime: String(first?.threadTime || ''),
          topic: parentText.slice(0, 48),
          linkedLane: null,
          replyRef: first?.replyRef || null,
        },
        rootTurn: first,
        parentText,
        parentAuthor,
        parentAt,
        replies,
        lastAt,
        lastTurn,
      },
    });
  }

  entries.sort((a, b) => {
    if (a.ms !== null && b.ms !== null && a.ms !== b.ms) return a.ms - b.ms;
    return a.ord - b.ord;
  });
  return entries.map((e) => e.item);
};

export const resolveDoriDirectTimeline = (view, turns, hcLanes, doriMachine, filterFn) => {
  const sf = view?.doriSourceFilter || 'direct';
  const tk = String(view?.doriThreadKey || '').trim();
  const m = view?._doriInlineMemo;
  if (m && m.turns === turns && m.hcLanes === hcLanes && m.sf === sf && m.tk === tk) return m.val;
  const val = (sf === 'direct' && !tk)
    ? buildDirectTimelineWithInlineThreads(turns, hcLanes, doriMachine, formatDoriSourceLabel)
    : filterFn(turns, view);
  if (view) view._doriInlineMemo = { turns, hcLanes, sf, tk, val };
  return val;
};
