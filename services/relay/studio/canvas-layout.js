export const GRID_SIZE = 8;

const DEFAULT_DIMS = {
  trigger: { w: 176, h: 86 },
  agent: { w: 192, h: 80 },
  hc_lane: { w: 192, h: 80 },
  swarm_group: { w: 188, h: 120 },
  branch: { w: 172, h: 80 },
  join: { w: 168, h: 74 },
  approval_gate: { w: 168, h: 96 },
  note: { w: 184, h: 72 },
};

export function snapToGrid(value, grid = GRID_SIZE) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n / grid) * grid;
}

export function nodeDimensions(node) {
  if (node?.size && Number(node.size.w) >= 80 && Number(node.size.h) >= 48) {
    return { w: Number(node.size.w), h: Number(node.size.h) };
  }
  return DEFAULT_DIMS[node?.kind] || DEFAULT_DIMS.agent;
}

export function portsCompatible(fromPort, toPort) {
  const a = String(fromPort?.dataType || 'any').toLowerCase();
  const b = String(toPort?.dataType || 'any').toLowerCase();
  return a === b || a === 'any' || b === 'any';
}

export function getPortCoords(node, side, portIdx = 0, portCount = 1) {
  const x0 = Number(node?.position?.x) || 0;
  const y0 = Number(node?.position?.y) || 0;
  const { w, h } = nodeDimensions(node);
  const count = Math.max(1, portCount);
  const idx = Math.max(0, Math.min(count - 1, portIdx));
  const y = y0 + (h * (idx + 1)) / (count + 1);
  return { x: side === 'in' ? x0 : x0 + w, y };
}

export function orthogonalPath(x1, y1, x2, y2, radius = 10) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (Math.abs(dy) < 2 && dx >= 0) {
    return `M ${r1(x1)} ${r1(y1)} L ${r1(x2)} ${r1(y2)}`;
  }
  if (dx < 24) {
    const pad = 28;
    const dropY = Math.max(y1, y2) + 84;
    const sx = x1 + pad;
    const ex = x2 - pad;
    const rad = Math.min(radius, 12);
    return [
      `M ${r1(x1)} ${r1(y1)}`,
      `L ${r1(sx - rad)} ${r1(y1)} Q ${r1(sx)} ${r1(y1)} ${r1(sx)} ${r1(y1 + rad)}`,
      `L ${r1(sx)} ${r1(dropY - rad)} Q ${r1(sx)} ${r1(dropY)} ${r1(sx - rad)} ${r1(dropY)}`,
      `L ${r1(ex + rad)} ${r1(dropY)} Q ${r1(ex)} ${r1(dropY)} ${r1(ex)} ${r1(dropY - rad)}`,
      `L ${r1(ex)} ${r1(y2 + rad)} Q ${r1(ex)} ${r1(y2)} ${r1(ex + rad)} ${r1(y2)}`,
      `L ${r1(x2)} ${r1(y2)}`,
    ].join(' ');
  }
  const midX = x1 + Math.max(24, dx * 0.5);
  const rad = Math.min(radius, Math.abs(dy) / 2, Math.abs(midX - x1), Math.abs(x2 - midX));
  const dir = dy > 0 ? 1 : -1;
  return [
    `M ${r1(x1)} ${r1(y1)}`,
    `L ${r1(midX - rad)} ${r1(y1)}`,
    `Q ${r1(midX)} ${r1(y1)} ${r1(midX)} ${r1(y1 + dir * rad)}`,
    `L ${r1(midX)} ${r1(y2 - dir * rad)}`,
    `Q ${r1(midX)} ${r1(y2)} ${r1(midX + rad)} ${r1(y2)}`,
    `L ${r1(x2)} ${r1(y2)}`,
  ].join(' ');
}

export function mentionArcPath(x1, y1, x2, y2) {
  const sameCol = Math.abs(x2 - x1) < 90;
  if (sameCol) {
    const bulge = Math.max(46, Math.abs(y2 - y1) * 0.45);
    const dir = y2 >= y1 ? 1 : -1;
    return `M ${r1(x1)} ${r1(y1)} C ${r1(x1 + dir * bulge)} ${r1(y1 + dir * 20)}, ${r1(x2 + dir * bulge)} ${r1(y2 - dir * 20)}, ${r1(x2)} ${r1(y2)}`;
  }
  const cx = (x1 + x2) / 2;
  const arc = Math.min(64, Math.max(26, Math.hypot(x2 - x1, y2 - y1) * 0.24));
  return `M ${r1(x1)} ${r1(y1)} C ${r1(cx - 18)} ${r1(y1 + arc)}, ${r1(cx + 18)} ${r1(y2 + arc)}, ${r1(x2)} ${r1(y2)}`;
}

export function autoLayoutCanvas(doc, opts = {}) {
  const colGap = Number(opts.colGap) || 232;
  const rowGap = Number(opts.rowGap) || 120;
  const originX = Number(opts.originX) || 40;
  const originY = Number(opts.originY) || 64;
  const nodes = doc?.nodes && typeof doc.nodes === 'object' ? doc.nodes : {};
  const edges = Object.values(doc?.edges && typeof doc.edges === 'object' ? doc.edges : {});
  const ids = Object.keys(nodes).filter((id) => nodes[id]?.kind !== 'note').sort();
  const noteIds = Object.keys(nodes).filter((id) => nodes[id]?.kind === 'note').sort();

  const adj = new Map(ids.map((id) => [id, []]));
  const revAdj = new Map(ids.map((id) => [id, []]));
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const e of edges) {
    if (e?.kind === 'mention' || e?.kind === 'error') continue;
    const f = e?.from?.nodeId;
    const t = e?.to?.nodeId;
    if (!adj.has(f) || !adj.has(t) || f === t) continue;
    adj.get(f).push(t);
    revAdj.get(t).push(f);
    indeg.set(t, (indeg.get(t) || 0) + 1);
  }

  const layer = new Map(ids.map((id) => [id, 0]));
  const remaining = new Set(ids);
  const queue = ids.filter((id) => (indeg.get(id) || 0) === 0);
  const ordered = [];
  while (remaining.size > 0) {
    if (queue.length === 0) {
      const pick = [...remaining].sort()[0];
      queue.push(pick);
    }
    const cur = queue.shift();
    if (!remaining.has(cur)) continue;
    remaining.delete(cur);
    ordered.push(cur);
    for (const nxt of adj.get(cur) || []) {
      if (!remaining.has(nxt)) continue;
      layer.set(nxt, Math.max(layer.get(nxt) || 0, (layer.get(cur) || 0) + 1));
      indeg.set(nxt, Math.max(0, (indeg.get(nxt) || 0) - 1));
      if (indeg.get(nxt) === 0) queue.push(nxt);
    }
  }

  const cols = new Map();
  for (const id of ordered) {
    const l = layer.get(id) || 0;
    if (!cols.has(l)) cols.set(l, []);
    cols.get(l).push(id);
  }

  const colKeys = [...cols.keys()].sort((a, b) => a - b);
  const rowIndex = new Map();
  for (const ck of colKeys) {
    const group = cols.get(ck);
    group.sort((a, b) => {
      const avg = (nid) => {
        const preds = revAdj.get(nid) || [];
        if (!preds.length) return Number(nodes[nid]?.position?.y) || 0;
        return preds.reduce((acc, p) => acc + (rowIndex.get(p) ?? 0), 0) / preds.length;
      };
      return avg(a) - avg(b) || a.localeCompare(b);
    });
    group.forEach((id, idx) => rowIndex.set(id, idx));
  }

  const maxRows = Math.max(1, ...colKeys.map((ck) => cols.get(ck).length));
  const totalH = (maxRows - 1) * rowGap;
  const ops = [];
  for (const ck of colKeys) {
    const group = cols.get(ck);
    const colH = (group.length - 1) * rowGap;
    const startY = originY + (totalH - colH) / 2;
    group.forEach((id, idx) => {
      const x = snapToGrid(originX + ck * colGap);
      const y = snapToGrid(startY + idx * rowGap);
      ops.push({ op: 'replace', path: `/nodes/${escapePtr(id)}/position`, value: { x, y } });
    });
  }
  const noteY = snapToGrid(originY + totalH + rowGap + 16);
  noteIds.forEach((id, idx) => {
    ops.push({ op: 'replace', path: `/nodes/${escapePtr(id)}/position`, value: { x: snapToGrid(originX + idx * 216), y: noteY } });
  });
  return ops;
}

export function computeColumnHeaders(doc, mode = 'hybrid') {
  const nodes = Object.values(doc?.nodes || {}).filter((n) => n?.kind !== 'note');
  if (!nodes.length) return [];
  const buckets = [];
  for (const n of nodes) {
    const cx = (Number(n?.position?.x) || 0) + nodeDimensions(n).w / 2;
    let b = buckets.find((it) => Math.abs(it.x - cx) < 104);
    if (!b) {
      b = { x: cx, count: 0, kinds: new Set() };
      buckets.push(b);
    }
    b.x = (b.x * b.count + cx) / (b.count + 1);
    b.count += 1;
    b.kinds.add(n.kind);
  }
  buckets.sort((a, b) => a.x - b.x);
  return buckets.map((b, i) => {
    if (b.kinds.has('trigger')) return { x: b.x, label: 'TRIGGER' };
    if (b.kinds.has('approval_gate')) return { x: b.x, label: 'OWNER GATE' };
    if (mode === 'swarm' && b.count >= 2) return { x: b.x, label: 'SWARM CLUSTER' };
    if (b.kinds.has('join') || b.kinds.has('branch')) return { x: b.x, label: 'DISPATCH' };
    if (i === buckets.length - 2 && buckets.length >= 4) return { x: b.x, label: 'VERIFIER LOOP' };
    return { x: b.x, label: mode === 'dag' ? `WAVE ${i + 1}` : (i === 1 ? 'PLAN · MEMORY' : 'WORKERS') };
  });
}

function escapePtr(seg) {
  return String(seg).replace(/~/g, '~0').replace(/\//g, '~1');
}

function r1(n) {
  return Math.round(n * 10) / 10;
}
