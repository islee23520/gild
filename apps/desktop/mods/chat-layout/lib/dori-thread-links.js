import { qualifyDoriHcAddress } from './dori-hc-sessions.js';

export const parseLaneThreadKey = (raw) => {
  const s = String(raw || '').trim();
  const m = /^([A-Za-z0-9_-]+):([^/\s]+)\/([^\s]+)$/.exec(s);
  if (!m) return null;
  const source = m[1].trim();
  const channel = m[2].trim();
  const thread = m[3].trim();
  if (!source || source === 'direct' || !channel || !thread) return null;
  return { source, channel, thread, key: `${source}|${channel}|${thread}` };
};

export const attachLinkedLanesToThreads = (threads = [], hcLanes = [], doriMachine = null, labelFn = null) => {
  const list = Array.isArray(threads) ? threads.map((th) => ({ ...th })) : [];
  const byKey = new Map(list.map((th) => [th.key, th]));
  for (const ln of Array.isArray(hcLanes) ? hcLanes : []) {
    if (!ln || typeof ln !== 'object') continue;
    const st = String(ln.status || '').toLowerCase();
    if (st === 'closed' || st === 'done') continue;
    const parsed = parseLaneThreadKey(ln.thread);
    if (!parsed) continue;
    const linkedLane = {
      key: String(ln.key || ''),
      title: String(ln.title || ln.key || ''),
      address: qualifyDoriHcAddress(ln.rawId || ln.address || '', doriMachine),
      status: st || 'open',
    };
    const existing = byKey.get(parsed.key);
    if (existing) {
      if (!existing.linkedLane) existing.linkedLane = linkedLane;
      const laneAt = String(ln.updatedAt || ln.openedAt || '');
      if (laneAt && (!existing.lastAt || Date.parse(laneAt) > Date.parse(existing.lastAt))) existing.lastAt = laneAt;
      continue;
    }
    const synthetic = {
      key: parsed.key,
      source: parsed.source,
      sourceKind: '',
      channel: parsed.channel,
      channelName: parsed.channel,
      channelDisplay: parsed.channel,
      thread: parsed.thread,
      threadDisplay: `#${parsed.thread.slice(-6)}`,
      threadTime: '',
      rootAuthor: '',
      sourceLabel: labelFn ? labelFn(parsed.source, '') : parsed.source,
      topic: String(ln.title || ln.key || parsed.channel),
      locationLabel: `${parsed.channel} · ${ln.key || 'HC'}`,
      count: 0,
      externalCount: 0,
      followupCount: 0,
      lastAt: String(ln.updatedAt || ln.openedAt || ''),
      lastOrd: -1,
      sender: '',
      senderName: '',
      linkedLane,
      replyRef: {
        source: parsed.source,
        sourceKind: '',
        channel: parsed.channel,
        channelName: parsed.channel,
        thread: parsed.thread,
        threadTime: '',
        sender: '',
        senderName: '',
        preview: String(ln.title || ln.key || parsed.channel),
      },
    };
    list.push(synthetic);
    byKey.set(parsed.key, synthetic);
  }
  list.sort((a, b) => {
    const ma = a.lastAt ? Date.parse(a.lastAt) : Number.NaN;
    const mb = b.lastAt ? Date.parse(b.lastAt) : Number.NaN;
    if (Number.isFinite(ma) && Number.isFinite(mb) && ma !== mb) return mb - ma;
    if (Number.isFinite(mb) && !Number.isFinite(ma)) return 1;
    if (Number.isFinite(ma) && !Number.isFinite(mb)) return -1;
    return (b.lastOrd ?? -1) - (a.lastOrd ?? -1);
  });
  return list;
};

export const formatThreadChipLabel = (th, maxTopic = 18) => {
  const ch = String(th?.channelDisplay || th?.channelName || th?.channel || '').trim();
  const rawTopic = String(th?.topic || '').trim();
  const topic = rawTopic && rawTopic !== ch
    ? (rawTopic.length > maxTopic ? `${rawTopic.slice(0, maxTopic - 1).trimEnd()}…` : rawTopic)
    : '';
  return [ch, topic].filter(Boolean).join(' · ') || '스레드';
};
