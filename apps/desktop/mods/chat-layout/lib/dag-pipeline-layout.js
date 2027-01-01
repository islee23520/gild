import { layoutDagWaves } from './dag-layout.js';

export const CARD_W = 196;
export const CARD_H = 82;
export const CARD_H_LOOP = 108;
export const COL_GAP = 56;
export const ROW_GAP = 16;
export const STAGE_PAD_X = 20;
export const STAGE_PAD_TOP = 38;
export const STAGE_PAD_BOT = 18;

const PREP_RE = /\b(?:coord|orchestr|plan|design|arch|prep|concept|spec|trigger|owner|research|explore)/i;
const VERIFY_RE = /\b(?:verif|review|gate|audit|monitor|qa|test|check|ship|approv|rollback)/i;

export const isLoopCardNode = (n) =>
  Boolean(n && (n.mode === 'loop' || VERIFY_RE.test(`${n.id || ''} ${n.label || ''} ${n.route || ''}`)));

const classifySwarmStage = (n) => {
  const hay = `${n?.id || ''} ${n?.label || ''} ${n?.route || ''} ${n?.role || ''}`;
  if (VERIFY_RE.test(hay)) return 2;
  if (PREP_RE.test(hay)) return 0;
  return 1;
};

const stageHeaderLabel = (colIdx, totalCols, items, isSwarm) => {
  if (isSwarm) {
    const ch = String(items.find((n) => n.channel)?.channel || 'default').replace(/^#+/, '');
    return `AGY /SWARM · #${ch.toUpperCase()}`;
  }
  if (items.every((n) => VERIFY_RE.test(`${n.id || ''} ${n.label || ''} ${n.route || ''}`))) return 'VERIFY · MONITOR';
  if (colIdx === 0 && items.some((n) => PREP_RE.test(`${n.id || ''} ${n.label || ''} ${n.route || ''}`))) return 'ORCH · PREP';
  if (colIdx === totalCols - 1 && totalCols > 1 && items.some((n) => VERIFY_RE.test(`${n.id || ''} ${n.label || ''} ${n.route || ''}`))) return 'VERIFY · GATE';
  return `STAGE ${colIdx + 1} · ${items.length}`;
};

export const layoutHorizontalPipeline = (nodes = [], curRun = null) => {
  const list = Array.isArray(nodes) ? nodes.filter((n) => n && n.id) : [];
  if (!list.length) return { columns: [], edges: [], stageW: 320, stageH: 140 };

  const waveData = layoutDagWaves(list);
  const rawWaves = waveData.waves || [];
  let rawCols = [];
  let syntheticEdges = [];

  // If a real Swarm/flat run has >2 nodes all in a single wave with zero explicit deps,
  // group semantically into left->right columns (PREP/ORCH -> SWARM WORKERS -> VERIFY/MONITOR)
  // without inventing any fake nodes.
  const isFlat = rawWaves.length === 1 && list.length >= 3 && (waveData.edges || []).length === 0;
  if (isFlat) {
    const buckets = [[], [], []];
    for (const n of list) buckets[classifySwarmStage(n)].push(n);
    const nonEmpty = buckets.filter((b) => b.length > 0);
    if (nonEmpty.length >= 2) {
      rawCols = nonEmpty;
      for (let ci = 0; ci < rawCols.length - 1; ci += 1) {
        const fromCol = rawCols[ci], toCol = rawCols[ci + 1];
        for (const fn of fromCol) {
          for (const tn of toCol) {
            syntheticEdges.push({
              fromId: String(fn.id),
              toId: String(tn.id),
              status: tn.status === 'running' ? 'running' : (fn.status === 'failed' || tn.status === 'failed' ? 'failed' : fn.status),
              isMention: false,
            });
          }
        }
      }
    } else {
      rawCols = rawWaves.map((w) => w.nodes);
    }
  } else {
    rawCols = rawWaves.map((w) => w.nodes);
  }

  const colHeights = rawCols.map((items) => {
    let h = 0;
    items.forEach((n, idx) => {
      h += (isLoopCardNode(n) ? CARD_H_LOOP : CARD_H) + (idx > 0 ? ROW_GAP : 0);
    });
    return h;
  });
  const maxBodyH = Math.max(CARD_H, ...colHeights);
  const stageH = STAGE_PAD_TOP + maxBodyH + STAGE_PAD_BOT;

  const isSwarmRun = curRun?.kind === 'swarm' || curRun?.kind === 'hybrid' || list.some((n) => n.mode === 'swarm_group');
  const posById = new Map();
  const columns = rawCols.map((items, ci) => {
    const colX = STAGE_PAD_X + ci * (CARD_W + COL_GAP);
    const bodyH = colHeights[ci];
    let curY = STAGE_PAD_TOP + Math.round((maxBodyH - bodyH) / 2);
    const isCluster = isSwarmRun && items.some((n) => n.mode === 'swarm_group') && (rawCols.length === 1 || ci === Math.min(1, rawCols.length - 1) || items.every((n) => !PREP_RE.test(n.id) && !VERIFY_RE.test(n.id)));
    const placed = items.map((n) => {
      const showPills = isLoopCardNode(n);
      const h = showPills ? CARD_H_LOOP : CARD_H;
      const item = {
        ...n,
        x: colX,
        y: curY,
        w: CARD_W,
        h,
        showPills,
        colIdx: ci,
      };
      posById.set(String(n.id), item);
      curY += h + ROW_GAP;
      return item;
    });
    const topY = placed[0]?.y ?? STAGE_PAD_TOP;
    const botY = placed.length ? (placed[placed.length - 1].y + placed[placed.length - 1].h) : (topY + CARD_H);
    return {
      colIdx: ci,
      x: colX,
      y: topY,
      w: CARD_W,
      h: Math.max(CARD_H, botY - topY),
      isSwarmCluster: isCluster,
      label: stageHeaderLabel(ci, rawCols.length, items, isCluster),
      nodes: placed,
    };
  });

  const rawEdges = (waveData.edges || []).length > 0 ? waveData.edges : syntheticEdges;
  const edges = [];
  const hasOut = new Set(), hasIn = new Set();
  for (const ed of rawEdges) {
    const fn = posById.get(String(ed.fromId));
    const tn = posById.get(String(ed.toId));
    if (!fn || !tn || fn.id === tn.id) continue;
    hasOut.add(fn.id);
    hasIn.add(tn.id);
    edges.push({
      fromId: fn.id,
      toId: tn.id,
      fromX: fn.x + fn.w,
      fromY: fn.y + Math.round(fn.h / 2),
      toX: tn.x,
      toY: tn.y + Math.round(tn.h / 2),
      status: ed.status || fn.status || 'pending',
      isMention: Boolean(ed.isMention),
    });
  }
  for (const col of columns) {
    for (const n of col.nodes) {
      n.hasIn = hasIn.has(n.id);
      n.hasOut = hasOut.has(n.id);
    }
  }
  const stageW = Math.max(320, STAGE_PAD_X * 2 + columns.length * CARD_W + Math.max(0, columns.length - 1) * COL_GAP);
  return { columns, edges, stageW, stageH };
};
