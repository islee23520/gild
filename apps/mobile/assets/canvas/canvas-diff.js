import { applyPatchLocal } from './canvas-state.js';

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const unesc = (s) => s.replace(/~1/g, '/').replace(/~0/g, '~');
const safeHas = (o, k) => o != null && typeof o === 'object' && !FORBIDDEN.has(k) && Object.prototype.hasOwnProperty.call(o, k);
const cloneVal = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const trunc = (s, n) => { const t = String(s || ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const safeKeys = (o) => (o && typeof o === 'object' ? Object.keys(o).filter((k) => !FORBIDDEN.has(k)) : []);

function parseSafePtr(ptr) {
  if (typeof ptr !== 'string' || !ptr.startsWith('/')) return null;
  const parts = ptr.slice(1).split('/').map(unesc);
  return parts.some((p) => !p || FORBIDDEN.has(p)) ? null : parts;
}

function diffFields(before, after, opHint) {
  const keys = new Set();
  if (before && typeof before === 'object' && after && typeof after === 'object') {
    for (const k of new Set([...safeKeys(before), ...safeKeys(after)])) {
      if (!sameJson(before[k], after[k])) keys.add(k);
    }
  }
  if (!keys.size && opHint) for (const f of opHint) if (f !== '*') keys.add(f);
  return [...keys].sort();
}

function fallbackOrigin(canonNodes) {
  const list = safeKeys(canonNodes).map((k) => canonNodes[k]);
  if (!list.length) return { x: 48, y: 80 };
  const xs = list.map((n) => Number(n?.position?.x)).filter(Number.isFinite);
  const ys = list.map((n) => Number(n?.position?.y)).filter(Number.isFinite);
  return { x: xs.length ? Math.min(...xs) : 48, y: (ys.length ? Math.max(...ys) : 0) + 144 };
}

function normNode(id, raw, idx, origin) {
  const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? cloneVal(raw) : {};
  const rx = Number(base?.position?.x), ry = Number(base?.position?.y);
  const position = Number.isFinite(rx) && Number.isFinite(ry)
    ? { x: rx, y: ry }
    : { x: origin.x + (idx % 3) * 216, y: origin.y + Math.floor(idx / 3) * 112 };
  return { ...base, id, kind: base.kind || 'agent', label: base.label || id, position };
}

function applyColOp(op, col, id, field, len, fromParts, canon, added, removed, modFn) {
  const isTransfer = op.op === 'move' || op.op === 'copy';
  if (len >= 3) { modFn?.(id, field); return; }
  if (op.op === 'remove') { added.delete(id); if (safeHas(canon, id)) removed.add(id); return; }
  if (op.op === 'add' || op.op === 'replace') {
    if (safeHas(canon, id)) modFn?.(id, '*');
    else added.set(id, cloneVal(op.value));
    removed.delete(id); return;
  }
  if (!isTransfer) return;
  const srcId = fromParts[0] === col && fromParts.length === 2 ? fromParts[1] : null;
  const srcVal = srcId ? (added.has(srcId) ? cloneVal(added.get(srcId)) : (safeHas(canon, srcId) ? cloneVal(canon[srcId]) : undefined)) : undefined;
  if (op.op === 'move' && srcId && srcId !== id) { added.delete(srcId); if (safeHas(canon, srcId)) removed.add(srcId); }
  if (safeHas(canon, id)) modFn?.(id, '*');
  else added.set(id, srcVal);
  removed.delete(id);
}

function collectOpHints(ops, canonNodes, canonEdges) {
  const opAddNodes = new Map(), opRemNodes = new Set(), opModFields = new Map();
  const opAddEdges = new Map(), opRemEdges = new Set(), opModEdges = new Set(), safeOps = [];
  const addMod = (id, f) => { if (!opModFields.has(id)) opModFields.set(id, new Set()); opModFields.get(id).add(f); };
  const addModEdge = (id) => { opModEdges.add(id); };
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    const parts = parseSafePtr(op.path);
    const needsFrom = op.op === 'move' || op.op === 'copy';
    const fromParts = needsFrom ? parseSafePtr(op.from) : null;
    if (!parts || (needsFrom && !fromParts)) continue;
    safeOps.push(op);
    if (op.op === 'test') continue;
    const [col, id, field] = parts;
    if (col === 'nodes' && id) applyColOp(op, col, id, field, parts.length, fromParts, canonNodes, opAddNodes, opRemNodes, addMod);
    else if (col === 'edges' && id) applyColOp(op, col, id, field, parts.length, fromParts, canonEdges, opAddEdges, opRemEdges, addModEdge);
  }
  return { opAddNodes, opRemNodes, opModFields, opAddEdges, opRemEdges, opModEdges, safeOps };
}

export function computeStagedGhostDiff(doc, stagedPatch) {
  const ops = Array.isArray(stagedPatch?.ops) ? stagedPatch.ops : [];
  const hasPreview = stagedPatch?.preview && typeof stagedPatch.preview === 'object';
  const nodeStatus = new Map(), addedNodes = [], removedNodes = [], modifiedNodes = [], addedEdges = [], removedEdges = [], modifiedEdges = [];
  if (!ops.length && !hasPreview) {
    return { nodeStatus, addedNodes, removedNodes, modifiedNodes, addedEdges, removedEdges, modifiedEdges, counts: { add: 0, mod: 0, del: 0, addEdges: 0, modEdges: 0, delEdges: 0 } };
  }
  const canonNodes = doc?.nodes && typeof doc.nodes === 'object' ? doc.nodes : {};
  const canonEdges = doc?.edges && typeof doc.edges === 'object' ? doc.edges : {};
  const h = collectOpHints(ops, canonNodes, canonEdges);
  let preview = hasPreview ? stagedPatch.preview : null;
  if (!preview && h.safeOps.length) {
    const res = applyPatchLocal({ nodes: {}, edges: {}, ...(doc || {}) }, h.safeOps);
    if (res.ok) preview = res.doc;
  }
  const origin = fallbackOrigin(canonNodes);
  if (preview) {
    const prevNodes = preview.nodes && typeof preview.nodes === 'object' ? preview.nodes : {};
    const prevEdges = preview.edges && typeof preview.edges === 'object' ? preview.edges : {};
    for (const id of safeKeys(prevNodes)) if (!safeHas(canonNodes, id)) { addedNodes.push(normNode(id, prevNodes[id], addedNodes.length, origin)); nodeStatus.set(id, 'diff-add'); }
    for (const id of safeKeys(canonNodes)) {
      if (!safeHas(prevNodes, id)) { removedNodes.push(id); nodeStatus.set(id, 'diff-del'); }
      else if (!sameJson(canonNodes[id], prevNodes[id])) { modifiedNodes.push({ id, fields: diffFields(canonNodes[id], prevNodes[id], h.opModFields.get(id)) }); nodeStatus.set(id, 'diff-mod'); }
    }
    for (const id of safeKeys(prevEdges)) {
      if (!safeHas(canonEdges, id)) addedEdges.push({ ...(prevEdges[id] && typeof prevEdges[id] === 'object' ? cloneVal(prevEdges[id]) : {}), id });
      else if (!sameJson(canonEdges[id], prevEdges[id])) modifiedEdges.push({ id, before: { ...cloneVal(canonEdges[id]), id }, after: { ...cloneVal(prevEdges[id]), id } });
    }
    for (const id of safeKeys(canonEdges)) if (!safeHas(prevEdges, id)) removedEdges.push(id);
  } else {
    for (const [id, val] of h.opAddNodes.entries()) if (!safeHas(canonNodes, id)) { addedNodes.push(normNode(id, val, addedNodes.length, origin)); nodeStatus.set(id, 'diff-add'); }
    for (const id of h.opRemNodes) if (safeHas(canonNodes, id)) { removedNodes.push(id); nodeStatus.set(id, 'diff-del'); }
    for (const [id, fields] of h.opModFields.entries()) if (safeHas(canonNodes, id) && !h.opRemNodes.has(id)) { modifiedNodes.push({ id, fields: [...fields].filter((f) => f !== '*').sort() }); nodeStatus.set(id, 'diff-mod'); }
    for (const [id, val] of h.opAddEdges.entries()) if (!safeHas(canonEdges, id)) addedEdges.push({ ...(val && typeof val === 'object' ? cloneVal(val) : {}), id });
    for (const id of h.opRemEdges) if (safeHas(canonEdges, id)) removedEdges.push(id);
    for (const id of h.opModEdges) if (safeHas(canonEdges, id) && !h.opRemEdges.has(id)) modifiedEdges.push({ id, before: { ...cloneVal(canonEdges[id]), id }, after: { ...cloneVal(canonEdges[id]), id } });
  }
  return {
    nodeStatus, addedNodes, removedNodes, modifiedNodes, addedEdges, removedEdges, modifiedEdges,
    counts: { add: addedNodes.length, mod: modifiedNodes.length, del: removedNodes.length, addEdges: addedEdges.length, modEdges: modifiedEdges.length, delEdges: removedEdges.length },
  };
}

function appendPill(parent, svgEl, id, x, y, text, cls) {
  const g = svgEl('g', { class: `ghost-pill ${cls}`, transform: `translate(${x} ${y})`, 'data-diff-pill': id });
  g.append(svgEl('rect', { class: 'ghost-pill-bg', x: 0, y: 0, width: 46, height: 18 }), svgEl('text', { class: 'ghost-pill-txt', x: 23, y: 13, 'text-anchor': 'middle' }, text));
  parent.appendChild(g);
}

const findNodeCard = (lNodes, id) => {
  for (const child of lNodes?.children || []) if (child.getAttribute?.('data-node-id') === id) return child;
  return null;
};

function expandViewBoxForGhosts(ownerSvg, addedNodes, nodeDimensions) {
  const raw = ownerSvg?.getAttribute?.('viewBox');
  if (!raw || !addedNodes.length) return;
  const nums = raw.split(/\s+/).map(Number);
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return;
  let [vx, vy, vw, vh] = nums, x2 = vx + vw, y2 = vy + vh;
  for (const n of addedNodes) {
    const d = nodeDimensions(n);
    vx = Math.min(vx, n.position.x - 36); vy = Math.min(vy, n.position.y - 36);
    x2 = Math.max(x2, n.position.x + d.w + 36); y2 = Math.max(y2, n.position.y + d.h + 44);
  }
  ownerSvg.setAttribute('viewBox', `${vx} ${vy} ${x2 - vx} ${y2 - vy}`);
}

function portIdx(list, portId) {
  if (!Array.isArray(list) || !list.length) return 0;
  const idx = portId ? list.findIndex((p) => p?.id === portId) : -1;
  return idx >= 0 ? idx : 0;
}

function drawGhostEdge(lDag, svgEl, edge, nodes, cls, marker, getPortCoords, orthogonalPath) {
  const fn = nodes[edge?.from?.nodeId], tn = nodes[edge?.to?.nodeId];
  if (!fn || !tn || !lDag) return;
  const fOuts = fn.outputs || [], tIns = tn.inputs || [];
  const fp = getPortCoords(fn, 'out', portIdx(fOuts, edge?.from?.portId), Math.max(1, fOuts.length));
  const tp = getPortCoords(tn, 'in', portIdx(tIns, edge?.to?.portId), Math.max(1, tIns.length));
  lDag.appendChild(svgEl('path', { d: orthogonalPath(fp.x, fp.y, tp.x, tp.y), class: cls, 'marker-end': marker, 'data-ghost-edge-id': edge.id }));
}

export function renderStagedDiffOverlay(opts = {}) {
  const { svgEl, lNodes, lDag, doc, stagedPatch, nodeDimensions, getPortCoords, orthogonalPath, resolveCharacterForNode, avatarUrlFor, avatarBase = '' } = opts;
  const diff = opts.diff || computeStagedGhostDiff(doc, stagedPatch), c = diff.counts;
  if (!c.add && !c.mod && !c.del && !c.addEdges && !c.modEdges && !c.delEdges) return diff;
  const ownerSvg = lNodes?.ownerSVGElement || lDag?.ownerSVGElement || null;
  const defs = ownerSvg?.querySelector?.('defs') || null;
  defs?.querySelectorAll?.('clipPath[id^="cp-g-"]')?.forEach?.((el) => el.remove());

  const canonNodes = doc?.nodes && typeof doc.nodes === 'object' ? doc.nodes : {};
  const canonEdges = doc?.edges && typeof doc.edges === 'object' ? doc.edges : {};
  const allNodes = { ...canonNodes };
  for (const n of diff.addedNodes) allNodes[n.id] = n;
  for (const e of diff.addedEdges) drawGhostEdge(lDag, svgEl, e, allNodes, 'ghost-edge-add', 'url(#arr-live)', getPortCoords, orthogonalPath);
  for (const eid of diff.removedEdges) if (safeHas(canonEdges, eid)) drawGhostEdge(lDag, svgEl, { ...canonEdges[eid], id: eid }, canonNodes, 'ghost-edge-del', 'url(#arr-danger)', getPortCoords, orthogonalPath);
  for (const me of diff.modifiedEdges || []) {
    drawGhostEdge(lDag, svgEl, me.before, canonNodes, 'ghost-edge-del', 'url(#arr-danger)', getPortCoords, orthogonalPath);
    drawGhostEdge(lDag, svgEl, me.after, allNodes, 'ghost-edge-add', 'url(#arr-live)', getPortCoords, orthogonalPath);
  }

  for (const n of diff.addedNodes) {
    if (!lNodes) break;
    const { w, h } = nodeDimensions(n), ch = resolveCharacterForNode(n);
    const g = svgEl('g', { class: 'node-card ghost-node-add diff-add', transform: `translate(${n.position.x} ${n.position.y})`, 'data-ghost-node-id': n.id, 'aria-label': `${n.label || n.id} (+ADD)` });
    g.appendChild(svgEl('rect', { class: 'node-bg', x: 0, y: 0, width: w, height: h }));
    if (n.kind !== 'note') {
      const cy = Math.min(40, h / 2), r = 20;
      g.append(svgEl('circle', { cx: 30, cy, r, fill: 'var(--panel)', stroke: 'var(--emerald)', 'stroke-width': 2, 'stroke-dasharray': '4 3' }), svgEl('text', { x: 30, y: cy + 4, 'text-anchor': 'middle', class: 'av-initial' }, ch.initial));
      if (defs && avatarUrlFor) {
        const cid = `cp-g-${String(n.id).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
        const cp = svgEl('clipPath', { id: cid }); cp.appendChild(svgEl('circle', { cx: 30, cy, r: r - 2 })); defs.appendChild(cp);
        const img = svgEl('image', { x: 12, y: cy - r + 2, width: (r - 2) * 2, height: (r - 2) * 2, 'clip-path': `url(#${cid})`, preserveAspectRatio: 'xMidYMid slice' });
        img.setAttribute('href', avatarUrlFor(ch.id, avatarBase)); img.addEventListener?.('error', () => { img.style.display = 'none'; }); g.appendChild(img);
      }
    }
    const tx = n.kind === 'note' ? 14 : 58;
    g.append(svgEl('text', { x: tx, y: 24, class: 'n-role' }, trunc(n.role || String(n.kind || 'agent').toUpperCase(), 16)), svgEl('text', { x: tx, y: 43, class: 'n-title' }, trunc(n.label || n.id, 14)), svgEl('text', { x: tx, y: 60, class: 'n-sub' }, trunc(n.subtitle || n.prompt || n.category || '', 21)));
    appendPill(g, svgEl, n.id, w - 48, -10, '+ADD', 'ghost-pill-add');
    lNodes.appendChild(g);
  }
  for (const mod of diff.modifiedNodes) { const card = findNodeCard(lNodes, mod.id), n = safeHas(canonNodes, mod.id) ? canonNodes[mod.id] : null; if (card && n) appendPill(card, svgEl, mod.id, nodeDimensions(n).w - 48, -10, '~MOD', 'ghost-pill-mod'); }
  for (const id of diff.removedNodes) { const card = findNodeCard(lNodes, id), n = safeHas(canonNodes, id) ? canonNodes[id] : null; if (card && n) appendPill(card, svgEl, id, nodeDimensions(n).w - 48, -10, '-DEL', 'ghost-pill-del'); }
  expandViewBoxForGhosts(ownerSvg, diff.addedNodes, nodeDimensions);
  return diff;
}
