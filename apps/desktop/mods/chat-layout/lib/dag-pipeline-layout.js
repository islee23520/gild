import { layoutDagWaves } from './dag-layout.js';

export const CARD_W = 182;
export const CARD_H = 72;
export const CARD_H_LOOP = 96;
export const COL_GAP = 56;
export const ROW_GAP = 12;
export const STAGE_PAD_X = 16;
export const STAGE_PAD_TOP = 32;
export const STAGE_PAD_BOT = 14;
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

const extractMentionEdges = (board, posById) => {
  if (!Array.isArray(board) || !board.length || posById.size < 2) return [];
  const lookup = new Map();
  for (const n of posById.values()) {
    for (const raw of [n.id, n.label, String(n.id || '').split(':').pop(), String(n.label || '').split(/\s+/)[0]]) {
      const k = String(raw || '').trim().toLowerCase().replace(/^@+/, '');
      if (k && !lookup.has(k)) lookup.set(k, n);
    }
  }
  const seen = new Set(), out = [];
  for (const msg of board) {
    const fn = lookup.get(String(msg?.agent || msg?.sender || '').trim().toLowerCase().replace(/^@+/, ''));
    const text = String(msg?.text || msg?.preview || '');
    if (!fn || !text.includes('@')) continue;
    MENTION_RE.lastIndex = 0;
    let m;
    while ((m = MENTION_RE.exec(text)) !== null) {
      const tok = m[1].toLowerCase(), tn = lookup.get(tok);
      if (!tn || tn.id === fn.id || seen.has(`${fn.id}->${tn.id}`)) continue;
      seen.add(`${fn.id}->${tn.id}`);
      const sameCol = fn.colIdx === tn.colIdx, fromRight = sameCol || fn.colIdx <= tn.colIdx;
      out.push({
        fromId: fn.id, toId: tn.id,
        fromX: fromRight ? fn.x + fn.w : fn.x, fromY: fn.y + Math.round(fn.h / 2),
        toX: sameCol ? tn.x + tn.w : (fromRight ? tn.x : tn.x + tn.w), toY: tn.y + Math.round(tn.h / 2),
        label: `@${tok}`, sameCol, isMention: true, status: 'mention',
      });
      if (out.length >= 12) return out;
    }
  }
  return out;
};

const stageStatusOf = (items) => {
  if (items.some((n) => n.status === 'failed')) return 'failed';
  if (items.some((n) => n.status === 'running' || n.status === 'completed')) return 'running';
  return 'pending';
};

export const layoutHorizontalPipeline = (nodes = [], curRun = null, opts = {}) => {
  const list = Array.isArray(nodes) ? nodes.filter((n) => n && n.id) : [];
  const availW = Number(opts?.canvasW) > 0 ? Math.round(Number(opts.canvasW)) : 760;
  if (!list.length) return { orientation: 'horizontal', columns: [], edges: [], busTransitions: [], verticalLinks: [], mentionEdges: [], feedbackRail: null, stageW: Math.min(availW, 320), stageH: 132 };

  const mode = String(opts?.mode || 'hybrid').toLowerCase();
  const board = Array.isArray(opts?.board) ? opts.board : (Array.isArray(curRun?.boardTail) ? curRun.boardTail : []);
  const waveData = layoutDagWaves(list), rawWaves = waveData.waves || [];
  let rawCols = [], syntheticEdges = [];
  const isFlat = rawWaves.length === 1 && list.length >= 3 && (waveData.edges || []).length === 0;
  if (isFlat) {
    const buckets = [[], [], []];
    for (const n of list) buckets[classifySwarmStage(n)].push(n);
    const nonEmpty = buckets.filter((b) => b.length > 0);
    if (nonEmpty.length >= 2) {
      rawCols = nonEmpty;
      for (let ci = 0; ci < rawCols.length - 1; ci += 1) {
        for (const fn of rawCols[ci]) {
          for (const tn of rawCols[ci + 1]) {
            syntheticEdges.push({ fromId: String(fn.id), toId: String(tn.id), status: tn.status === 'running' ? 'running' : (fn.status === 'failed' || tn.status === 'failed' ? 'failed' : fn.status), isMention: false });
          }
        }
      }
    } else rawCols = rawWaves.map((w) => w.nodes);
  } else rawCols = rawWaves.map((w) => w.nodes);

  const isSwarmRun = curRun?.kind === 'swarm' || curRun?.kind === 'hybrid' || list.some((n) => n.mode === 'swarm_group');
  const wsBadge = curRun?.branch ? `branch: ${curRun.branch}` : ((curRun?.worktree || isSwarmRun) ? 'workspace: share' : '');
  const isClusterCol = (items, ci) => isSwarmRun && items.some((n) => n.mode === 'swarm_group') && (rawCols.length === 1 || ci === Math.min(1, rawCols.length - 1) || items.every((n) => !PREP_RE.test(n.id) && !VERIFY_RE.test(n.id)));

  if (availW < 450) {
    const padX = 12, cellGap = 8, stageGap = 28, hdrH = 18;
    const innerW = Math.max(200, availW - padX * 2);
    const posById = new Map();
    let curY = 10;
    const columns = rawCols.map((items, ci) => {
      const isCluster = isClusterCol(items, ci);
      const perRow = items.length >= 2 && innerW >= 276 ? 2 : 1;
      const cw = Math.floor((innerW - cellGap * (perRow - 1)) / perRow);
      const stageTop = curY + hdrH;
      let rowY = stageTop;
      const placed = [];
      for (let i = 0; i < items.length; i += perRow) {
        const slice = items.slice(i, i + perRow);
        const rowH = Math.max(...slice.map((n) => (isLoopCardNode(n) ? 84 : 60)));
        slice.forEach((n, j) => {
          const item = { ...n, x: padX + j * (cw + cellGap), y: rowY, w: cw, h: rowH, showPills: isLoopCardNode(n), compact: true, colIdx: ci, hasIn: ci > 0, hasOut: ci < rawCols.length - 1 };
          posById.set(String(n.id), item);
          placed.push(item);
        });
        rowY += rowH + cellGap;
      }
      const bodyH = Math.max(60, rowY - stageTop - cellGap);
      curY = stageTop + bodyH + stageGap;
      return { colIdx: ci, x: padX, y: stageTop, w: innerW, h: bodyH, isSwarmCluster: isCluster, workspaceBadge: isCluster ? wsBadge : '', label: stageHeaderLabel(ci, rawCols.length, items, isCluster), nodes: placed };
    });
    const verticalLinks = [];
    for (let ci = 0; ci < columns.length - 1; ci += 1) {
      const a = columns[ci], b = columns[ci + 1];
      verticalLinks.push({ x: Math.round(availW / 2), fromY: a.y + a.h + (a.isSwarmCluster ? 8 : 2), toY: b.y - hdrH - 2, status: stageStatusOf(a.nodes) });
    }
    const mentionEdges = mode === 'dag' ? [] : extractMentionEdges(board, posById);
    return { orientation: 'vertical', columns, edges: [], busTransitions: [], verticalLinks, mentionEdges, feedbackRail: null, stageW: availW, stageH: Math.max(132, curY - stageGap + 14) };
  }

  const isMedium = availW < 760;
  const colGap = isMedium ? Math.max(28, Math.min(44, Math.round(availW * 0.065))) : COL_GAP;
  const nCols = Math.max(1, rawCols.length);
  const fitW = Math.floor((availW - STAGE_PAD_X * 2 - colGap * Math.max(0, nCols - 1)) / nCols);
  const cardW = isMedium ? Math.max(126, Math.min(172, fitW)) : Math.min(204, Math.max(CARD_W, fitW));
  const cardH = isMedium ? 66 : CARD_H, cardHLoop = isMedium ? 90 : CARD_H_LOOP;
  const colHeights = rawCols.map((items) => items.reduce((acc, n, idx) => acc + (isLoopCardNode(n) ? cardHLoop : cardH) + (idx > 0 ? ROW_GAP : 0), 0));
  const maxBodyH = Math.max(cardH, ...colHeights);
  const posById = new Map();
  const columns = rawCols.map((items, ci) => {
    const colX = STAGE_PAD_X + ci * (cardW + colGap);
    let curY = STAGE_PAD_TOP + Math.round((maxBodyH - colHeights[ci]) / 2);
    const isCluster = isClusterCol(items, ci);
    const placed = items.map((n) => {
      const showPills = isLoopCardNode(n), h = showPills ? cardHLoop : cardH;
      const item = { ...n, x: colX, y: curY, w: cardW, h, showPills, compact: isMedium, colIdx: ci };
      posById.set(String(n.id), item);
      curY += h + ROW_GAP;
      return item;
    });
    const topY = placed[0]?.y ?? STAGE_PAD_TOP;
    const botY = placed.length ? (placed[placed.length - 1].y + placed[placed.length - 1].h) : (topY + cardH);
    return { colIdx: ci, x: colX, y: topY, w: cardW, h: Math.max(cardH, botY - topY), isSwarmCluster: isCluster, workspaceBadge: isCluster ? wsBadge : '', label: stageHeaderLabel(ci, rawCols.length, items, isCluster), nodes: placed };
  });

  const rawEdges = (waveData.edges || []).length > 0 ? waveData.edges : syntheticEdges;
  const edges = [], hasOut = new Set(), hasIn = new Set();
  for (const ed of rawEdges) {
    const fn = posById.get(String(ed.fromId)), tn = posById.get(String(ed.toId));
    if (!fn || !tn || fn.id === tn.id) continue;
    hasOut.add(fn.id); hasIn.add(tn.id);
    edges.push({ fromId: fn.id, toId: tn.id, fromCol: fn.colIdx, toCol: tn.colIdx, fromX: fn.x + fn.w, fromY: fn.y + Math.round(fn.h / 2), toX: tn.x, toY: tn.y + Math.round(tn.h / 2), status: ed.status || fn.status || 'pending', isMention: Boolean(ed.isMention), viaBus: false });
  }
  const busTransitions = [];
  for (let ci = 0; ci < columns.length - 1; ci += 1) {
    const pairEdges = edges.filter((e) => e.fromCol === ci && e.toCol === ci + 1);
    const srcIds = new Set(pairEdges.map((e) => e.fromId)), dstIds = new Set(pairEdges.map((e) => e.toId));
    if (pairEdges.length >= 2 && (srcIds.size > 1 || dstIds.size > 1)) {
      const busX = columns[ci].x + cardW + Math.round(colGap / 2);
      const sources = [], targets = [], seenS = new Set(), seenT = new Set();
      let minY = Infinity, maxY = -Infinity, hasRun = false, hasFail = false;
      for (const e of pairEdges) {
        e.viaBus = true;
        if (e.status === 'running' || e.status === 'completed') hasRun = true;
        if (e.status === 'failed') hasFail = true;
        if (!seenS.has(e.fromId)) { seenS.add(e.fromId); sources.push({ x: e.fromX, y: e.fromY, status: e.status }); minY = Math.min(minY, e.fromY); maxY = Math.max(maxY, e.fromY); }
        if (!seenT.has(e.toId)) { seenT.add(e.toId); targets.push({ x: e.toX, y: e.toY, status: e.status }); minY = Math.min(minY, e.toY); maxY = Math.max(maxY, e.toY); }
      }
      busTransitions.push({ busX, sources, targets, minY, maxY, status: hasFail ? 'failed' : (hasRun ? 'running' : 'pending') });
    }
  }
  for (const col of columns) for (const n of col.nodes) { n.hasIn = hasIn.has(n.id); n.hasOut = hasOut.has(n.id); }
  const mentionEdges = mode === 'dag' ? [] : extractMentionEdges(board, posById);
  const lastCol = columns[columns.length - 1], firstCol = columns[0];
  const hasVerifierLast = columns.length >= 3 && Boolean(lastCol?.nodes?.some((n) => n.showPills));
  const baseStageH = STAGE_PAD_TOP + maxBodyH + STAGE_PAD_BOT;
  const feedbackRail = hasVerifierLast ? { fromX: lastCol.x + Math.round(lastCol.w / 2), fromY: lastCol.y + lastCol.h + 4, toX: firstCol.x + Math.round(firstCol.w / 2), toY: firstCol.y + firstCol.h + 4, railY: baseStageH + 6 } : null;
  const stageH = feedbackRail ? baseStageH + FEEDBACK_EXTRA_H : baseStageH;
  const stageW = Math.max(320, STAGE_PAD_X * 2 + columns.length * cardW + Math.max(0, columns.length - 1) * colGap);
  return { orientation: 'horizontal', columns, edges, busTransitions, verticalLinks: [], mentionEdges, feedbackRail, stageW, stageH };
};
