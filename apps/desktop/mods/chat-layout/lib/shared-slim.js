const clip = (v, max = 240) => {
  const s = String(v ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

const slimTextList = (arr, limit, maxChars) => (Array.isArray(arr) ? arr.slice(-limit) : []).map((it) => {
  if (typeof it === 'string') return clip(it, maxChars);
  if (!it || typeof it !== 'object') return it;
  const out = { ...it };
  for (const k of ['text', 'summary', 'body', 'message', 'note', 'output', 'detail', 'result', 'step']) {
    if (typeof out[k] === 'string') out[k] = clip(out[k], maxChars);
  }
  return out;
});

export const slimDoriHcForShared = (hc) => {
  if (!hc || typeof hc !== 'object') return null;
  const lanes = Array.isArray(hc.lanes)
    ? hc.lanes.slice(0, 8).map((ln) => {
        if (!ln || typeof ln !== 'object') return ln;
        const out = { ...ln };
        if (typeof out.brief === 'string') out.brief = clip(out.brief, 120);
        if (typeof out.done === 'string') out.done = clip(out.done, 120);
        if (typeof out.claimEvidence === 'string') out.claimEvidence = clip(out.claimEvidence, 120);
        if (typeof out.lastCheckpoint === 'string') out.lastCheckpoint = clip(out.lastCheckpoint, 140);
        else if (out.lastCheckpoint && typeof out.lastCheckpoint === 'object') out.lastCheckpoint = slimTextList([out.lastCheckpoint], 1, 120)[0];
        if (typeof out.lastReport === 'string') out.lastReport = clip(out.lastReport, 140);
        else if (out.lastReport && typeof out.lastReport === 'object') out.lastReport = slimTextList([out.lastReport], 1, 120)[0];
        if (Array.isArray(out.checkpoints)) out.checkpoints = slimTextList(out.checkpoints, 1, 100);
        if (Array.isArray(out.reports)) out.reports = slimTextList(out.reports, 1, 100);
        return out;
      })
    : [];
  return { ...hc, lanes };
};

export const slimDoriHcLiteForShared = (hc) => {
  if (!hc || typeof hc !== 'object') return null;
  const lanes = Array.isArray(hc.lanes)
    ? hc.lanes.slice(0, 24).map((ln) => (ln && typeof ln === 'object' ? {
        key: ln.key || '', title: clip(ln.title || '', 80), runtime: ln.runtime || 'hc',
        rawId: ln.rawId || '', group: ln.group || '', status: ln.status || 'open',
        model: ln.model || '', cwd: ln.cwd || '', thread: ln.thread || '', managed: ln.managed, internal: ln.internal,
        createdMs: ln.createdMs || 0, openedAt: ln.openedAt || '', updatedAt: ln.updatedAt || '',
      } : ln))
    : [];
  return { roles: Array.isArray(hc.roles) ? hc.roles : [], counts: hc.counts || {}, rolesMtimeMs: hc.rolesMtimeMs || 0, lanes };
};

export const slimDoriAgentRoomForShared = (agentRoom) => {
  if (!agentRoom || typeof agentRoom !== 'object') return null;
  const messages = Array.isArray(agentRoom.messages)
    ? agentRoom.messages.slice(-16).map((m) => (m && typeof m === 'object' ? { ...m, text: clip(m.text || '', 240) } : m))
    : [];
  return { ...agentRoom, messages };
};

export const slimDoriTurnsForShared = (turns) => {
  const list = Array.isArray(turns) ? turns : [];
  const direct = list.filter((tn) => (!tn?.source || tn.source === 'direct') && !tn?.boundThreadKey).slice(-12);
  const ext = list.filter((tn) => Boolean(tn?.external || tn?.boundThreadKey || (tn?.source && tn.source !== 'direct'))).slice(-40);
  const keep = new Set([...direct, ...ext]);
  return list.filter((tn) => keep.has(tn)).map((tn) => {
    if (!tn || typeof tn !== 'object') return tn;
    const out = { ...tn, text: clip(tn.text || '', 200), work: Array.isArray(tn.work) ? tn.work.slice(-2) : undefined };
    if (typeof out.threadRootText === 'string' && out.threadRootText.length > 160) out.threadRootText = clip(out.threadRootText, 160);
    if (out.replyRef && typeof out.replyRef === 'object' && typeof out.replyRef.preview === 'string' && out.replyRef.preview.length > 120) {
      out.replyRef = { ...out.replyRef, preview: clip(out.replyRef.preview, 120) };
    }
    return out;
  });
};

export const slimSwarmForShared = (swarm) => {
  if (!swarm || typeof swarm !== 'object') return null;
  const recentBoard = Array.isArray(swarm.recentBoard)
    ? swarm.recentBoard.slice(-12).map((p) => (p && typeof p === 'object'
        ? { ...p, preview: clip(p.preview || '', 180), text: clip(p.text || '', 380) }
        : p))
    : [];
  return { ...swarm, recentBoard };
};

export const slimDagReportsForShared = (reports) =>
  slimTextList(reports, 8, 220);
