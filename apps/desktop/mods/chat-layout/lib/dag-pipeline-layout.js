import { layoutDagWaves } from './dag-layout.js';

export const CARD_W = 196;
export const CARD_H = 82;
export const CARD_H_LOOP = 108;
export const COL_GAP = 56;
export const ROW_GAP = 16;
export const STAGE_PAD_X = 20;
export const STAGE_PAD_TOP = 38;
export const STAGE_PAD_BOT = 18;
const FEEDBACK_EXTRA_H = 28;

const PREP_RE = /\b(?:coord|orchestr|plan|design|arch|prep|concept|spec|trigger|owner|research|explore)/i;
const VERIFY_RE = /\b(?:verif|review|gate|audit|monitor|qa|test|check|ship|approv|rollback)/i;
const MENTION_RE = /@([a-z0-9][a-z0-9_-]{1,31})/gi;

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

const buildNodeNameLookup = (posById) => {
  const lookup = new Map();
  for (const n of posById.values()) {
    const keys = [n.id, n.label, String(n.id || '').split(':').pop(), String(n.label || '').split(/\s+/)[0]];
    for (const raw of keys) {
      const k = String(raw || '').trim().toLowerCase().replace(/^@+/, '');
      if (k && !lookup.has(k)) lookup.set(k, n);
    }
  }
  return lookup;
};

const extractMentionEdges = (board, posById) => {
  if (!Array.isArray(board) || !board.length || posById.size < 2) return [];
  const lookup = buildNodeNameLookup(posById);
  const seen = new Set();
  const out = [];
  for (const msg of board) {
    const senderKey = String(msg?.agent || msg?.sender || '').trim().toLowerCase().replace(/^@+/, '');
    const fn = lookup.get(senderKey);
    if (!fn) continue;
    const text = String(msg?.text || msg?.preview || '');
    if (!text.includes('@')) continue;
    MENTION_RE.lastIndex = 0;
    let m;
    while ((m = MENTION_RE.exec(text)) !== null) {
      const tok = m[1].toLowerCase();
      const tn = lookup.get(tok);
      if (!tn || tn.id === fn.id) continue;
      const pairKey = `${fn.id}->${tn.id}`;
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      const sameCol = fn.colIdx === tn.colIdx;
      const fromRight = sameCol || fn.colIdx <= tn.colIdx;
      out.push({
        fromId: fn.id,
        toId: tn.id,
        fromX: fromRight ? fn.x + fn.w : fn.x,
        fromY: fn.y + Math.round(fn.h / 2),
        toX: sameCol ? tn.x + tn.w : (fromRight ? tn.x : tn.x + tn.w),
        toY: tn.y + Math.round(tn.h / 2),
        label: `@${tok}`,
        sameCol,
        isMention: true,
        status: 'mention',
      });
      if (out.length >= 12) return out;
    }
  }
  return out;
};

export const layoutHorizontalPipeline = (nodes = [], curRun = null, opts = {}) => {
  const list = Array.isArray(nodes) ? nodes.filter((n) => n && n.id) : [];
  if (!list.length) return { columns: [], edges: [], mentionEdges: [], feedbackRail: null, stageW: 320, stageH: 140 };

  const mode = String(opts?.mode || 'hybrid').toLowerCase();
  const board = Array.isArray(opts?.board) ? opts.board : (Array.isArray(curRun?.boardTail) ? curRun.boardTail : []);
  const waveData = layoutDagWaves(list);
  const rawWaves = waveData.waves || [];
  let rawCols = [];
  let syntheticEdges = [];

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
    items.forEach((n, idx) => { h += (isLoopCardNode(n) ? CARD_H_LOOP : CARD_H) + (idx > 0 ? ROW_GAP : 0); });
    return h;
  });
  const maxBodyH = Math.max(CARD_H, ...colHeights);
  const isSwarmRun = curRun?.kind === 'swarm' || curRun?.kind === 'hybrid' || list.some((n) => n.mode === 'swarm_group');
  const wsBadge = curRun?.branch ? `branch: ${curRun.branch}` : ((curRun?.worktree || isSwarmRun) ? 'workspace: share' : '');
  const posById = new Map();
  const columns = rawCols.map((items, ci) => {
    const colX = STAGE_PAD_X + ci * (CARD_W + COL_GAP);
    const bodyH = colHeights[ci];
    let curY = STAGE_PAD_TOP + Math.round((maxBodyH - bodyH) / 2);
    const isCluster = isSwarmRun && items.some((n) => n.mode === 'swarm_group') && (rawCols.length === 1 || ci === Math.min(1, rawCols.length - 1) || items.every((n) => !PREP_RE.test(n.id) && !VERIFY_RE.test(n.id)));
    const placed = items.map((n) => {
      const showPills = isLoopCardNode(n);
      const h = showPills ? CARD_H_LOOP : CARD_H;
      const item = { ...n, x: colX, y: curY, w: CARD_W, h, showPills, colIdx: ci };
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
      workspaceBadge: isCluster ? wsBadge : '',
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
  const mentionEdges = mode === 'dag' ? [] : extractMentionEdges(board, posById);
  const lastCol = columns[columns.length - 1];
  const firstCol = columns[0];
  const hasVerifierLast = columns.length >= 3 && Boolean(lastCol?.nodes?.some((n) => n.showPills));
  const baseStageH = STAGE_PAD_TOP + maxBodyH + STAGE_PAD_BOT;
  const feedbackRail = hasVerifierLast ? {
    fromX: lastCol.x + Math.round(lastCol.w / 2),
    fromY: lastCol.y + lastCol.h + 4,
    toX: firstCol.x + Math.round(firstCol.w / 2),
    toY: firstCol.y + firstCol.h + 4,
    railY: baseStageH + 6,
  } : null;
  const stageH = feedbackRail ? baseStageH + FEEDBACK_EXTRA_H : baseStageH;
  const mentionPad = mentionEdges.some((e) => e.sameCol) ? 44 : 0;
  const stageW = Math.max(320, STAGE_PAD_X * 2 + columns.length * CARD_W + Math.max(0, columns.length - 1) * COL_GAP + mentionPad);
  return { columns, edges, mentionEdges, feedbackRail, stageW, stageH };
};
