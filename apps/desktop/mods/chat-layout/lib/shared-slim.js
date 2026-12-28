const clip = (v, max = 240) => {
  const s = String(v ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

const slimTextList = (arr, limit, maxChars) => (Array.isArray(arr) ? arr.slice(-limit) : []).map((it) => {
  if (typeof it === 'string') return clip(it, maxChars);
  if (!it || typeof it !== 'object') return it;
  const out = { ...it };
  for (const k of ['text', 'summary', 'body', 'message', 'note', 'output', 'detail']) {
    if (typeof out[k] === 'string') out[k] = clip(out[k], maxChars);
  }
  return out;
});

export const slimDoriHcForShared = (hc) => {
  if (!hc || typeof hc !== 'object') return null;
  const lanes = Array.isArray(hc.lanes)
    ? hc.lanes.slice(0, 24).map((ln) => {
        if (!ln || typeof ln !== 'object') return ln;
        const out = { ...ln };
        if (typeof out.lastCheckpoint === 'string') out.lastCheckpoint = clip(out.lastCheckpoint, 180);
        else if (out.lastCheckpoint && typeof out.lastCheckpoint === 'object') out.lastCheckpoint = slimTextList([out.lastCheckpoint], 1, 160)[0];
        if (typeof out.lastReport === 'string') out.lastReport = clip(out.lastReport, 180);
        else if (out.lastReport && typeof out.lastReport === 'object') out.lastReport = slimTextList([out.lastReport], 1, 160)[0];
        if (Array.isArray(out.checkpoints)) out.checkpoints = slimTextList(out.checkpoints, 2, 120);
        if (Array.isArray(out.reports)) out.reports = slimTextList(out.reports, 2, 120);
        return out;
      })
    : [];
  return { ...hc, lanes };
};

export const slimDoriTurnsForShared = (turns) => (Array.isArray(turns) ? turns.slice(-30) : []).map((tn) => {
  if (!tn || typeof tn !== 'object') return tn;
  return { ...tn, text: clip(tn.text || '', 420), work: Array.isArray(tn.work) ? tn.work.slice(-4) : undefined };
});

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
