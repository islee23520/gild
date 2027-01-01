import { allCharacters, avatarUrlFor, resolveCharacterForNode } from './canvas-avatars.js';
import { computeStagedGhostDiff, renderStagedDiffOverlay } from './canvas-diff.js';
import { computeColumnHeaders, getPortCoords, mentionArcPath, nodeDimensions, orthogonalPath } from './canvas-layout.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MODE_META = {
  hybrid: ['HYBRID', 'SOLID = DAG · ARC = @MENTION', 'Hybrid: 결정적 DAG 웨이브와 AGY /swarm @mention 아크를 함께 편집합니다.'],
  dag: ['OMO DAG', 'SOLID = WAVE · DASH = ERROR', 'OmO DAG: 토폴로지 웨이브 의존성과 오류 분기 레일만 표시합니다.'],
  swarm: ['AGY SWARM', 'BOX = CLUSTER · ARC = @MENTION', 'AGY Swarm: /swarm 클러스터와 워커 @mention 아크를 표시합니다.'],
};
const PALETTE = [
  ['trigger', 'Trigger', '시작·크론', 'M8 2l5 6-5 6-5-6z'],
  ['agent', 'Agent', 'LLM 워커', 'M8 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM3 14c0-2.5 2.2-4 5-4s5 1.5 5 4'],
  ['hc_lane', 'hc Lane', 'Codex/원격', 'M2 4h12v8H2zM5 8h6'],
  ['swarm_group', 'Swarm', '클러스터', 'M5 5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z'],
  ['branch', 'Branch', '조건 분기', 'M3 8h4l3-4h3M7 8l3 4h3'],
  ['join', 'Join', '병렬 병합', 'M3 4h3l3 4h4M3 12h3l3-4'],
  ['approval_gate', 'Gate', '생체 승인', 'M8 2l5 2v4c0 3.2-2.2 5.2-5 6-2.8-.8-5-2.8-5-6V4l5-2z'],
  ['note', 'Note', '주석 메모', 'M3 2h10v12H3zM5.5 6h5M5.5 9h5'],
];
const svgEl = (tag, attrs = {}, text) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
};
const domEl = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};
const trunc = (s, n) => { const t = String(s || ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const stClass = (st) => (['running', 'working', 'paused', 'waiting', 'idle', 'failed', 'done'].includes(st) ? st : 'waiting');

export function createCanvasRenderer(config = {}, cb = {}) {
  const avatarBase = config.avatarBaseUrl || '';
  const q = (id) => document.getElementById(id);
  const appEl = q('canvas-app');
  if (appEl?.style) appEl.style.cssText += ';word-break: keep-all;';
  const svg = q('pipeline-svg'), vpGroup = q('canvas-viewport');
  const [lHeaders, lClusters, lDag, lSwarm, lPackets, lWire, lNodes] = ['headers', 'clusters', 'edges-dag', 'edges-swarm', 'packets', 'wire-preview', 'nodes'].map((s) => q(`layer-${s}`));
  let packetRefs = [], pillRefs = [], toastTimer = null, lastPillIdx = 0;

  for (const [kind, title, sub, iconPath] of PALETTE) {
    const btn = domEl('button', 'pal-btn');
    btn.type = 'button'; btn.dataset.addKind = kind;
    const ic = svgEl('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'aria-hidden': 'true' });
    ic.appendChild(svgEl('path', { d: iconPath }));
    btn.append(ic, domEl('strong', '', title), domEl('span', '', sub));
    btn.addEventListener('click', () => cb.onAddNode?.(kind));
    q('palette-grid').appendChild(btn);
  }
  for (const ch of allCharacters()) {
    const opt = domEl('option', '', `${ch.koName} (${ch.name})`);
    opt.value = ch.id; q('fld-teammate').appendChild(opt);
  }
  const waffleCells = Array.from({ length: 24 }, () => { const c = domEl('div', 'waffle-cell'); q('waffle-grid').appendChild(c); return c; });

  const updateViewport = (vp) => {
    vpGroup.setAttribute('transform', `translate(${vp.x} ${vp.y}) scale(${vp.zoom})`);
    const pct = `${Math.round(vp.zoom * 100)}%`;
    q('zoom-label').textContent = pct; q('btn-zoom-reset').textContent = pct;
  };
  const fitStageBox = (doc) => {
    const nodes = Object.values(doc?.nodes || {});
    if (!nodes.length) return svg.setAttribute('viewBox', '0 0 1200 480');
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const n of nodes) {
      const d = nodeDimensions(n);
      x1 = Math.min(x1, n.position.x); y1 = Math.min(y1, n.position.y);
      x2 = Math.max(x2, n.position.x + d.w); y2 = Math.max(y2, n.position.y + d.h);
    }
    svg.setAttribute('viewBox', `${x1 - 36} ${y1 - 44} ${Math.max(1120, x2 - x1 + 72)} ${Math.max(400, y2 - y1 + 96)}`);
  };
  const renderPortrait = (parent, ch, cx, cy, r, ringColor, clipId) => {
    const cp = svgEl('clipPath', { id: clipId });
    cp.appendChild(svgEl('circle', { cx, cy, r: r - 2 }));
    svg.querySelector('defs').appendChild(cp);
    parent.append(
      svgEl('circle', { cx, cy, r, fill: 'var(--panel)', stroke: ringColor, 'stroke-width': 2 }),
      svgEl('text', { x: cx, y: cy + 4, 'text-anchor': 'middle', class: 'av-initial' }, ch.initial),
    );
    const img = svgEl('image', { x: cx - r + 2, y: cy - r + 2, width: (r - 2) * 2, height: (r - 2) * 2, 'clip-path': `url(#${clipId})`, preserveAspectRatio: 'xMidYMid slice' });
    img.setAttribute('href', avatarUrlFor(ch.id, avatarBase));
    img.addEventListener('error', () => { img.style.display = 'none'; });
    parent.appendChild(img);
  };
  const updateLoopPills = (idx) => {
    lastPillIdx = idx % 4;
    for (const p of pillRefs) {
      const lit = p.i === lastPillIdx;
      p.rect.setAttribute('class', `pill-bg${lit ? ' lit' : ''}`);
      p.txt.setAttribute('class', `pill-txt${lit ? ' lit' : ''}`);
    }
  };

  function renderStage(state) {
    const { doc, viewMode, selection, runOverlay, stagedPatch } = state;
    const diff = computeStagedGhostDiff(doc, stagedPatch);
    const nodes = doc.nodes || {};
    svg.querySelectorAll('clipPath[id^="cp-n-"]').forEach((n) => n.remove());
    [lHeaders, lClusters, lDag, lSwarm, lPackets, lNodes].forEach((g) => { g.textContent = ''; });
    packetRefs = []; pillRefs = [];
    fitStageBox(doc);
    for (const h of computeColumnHeaders(doc, viewMode)) lHeaders.appendChild(svgEl('text', { x: h.x, y: 26, 'text-anchor': 'middle', class: 'col-hdr' }, h.label));
    if (viewMode !== 'dag') {
      const mem = Object.values(nodes).filter((n) => n.cluster);
      if (mem.length) {
        const xs = mem.map((n) => [n.position.x, n.position.x + nodeDimensions(n).w]);
        const ys = mem.map((n) => [n.position.y, n.position.y + nodeDimensions(n).h]);
        const x1 = Math.min(...xs.map((a) => a[0])), x2 = Math.max(...xs.map((a) => a[1]));
        const y1 = Math.min(...ys.map((a) => a[0])), y2 = Math.max(...ys.map((a) => a[1]));
        lClusters.append(
          svgEl('rect', { class: 'cluster-box', x: x1 - 18, y: y1 - 30, width: x2 - x1 + 36, height: y2 - y1 + 48 }),
          svgEl('text', { x: (x1 + x2) / 2, y: y1 - 12, 'text-anchor': 'middle', class: 'cluster-lbl' }, 'AGY /SWARM · #DEFAULT'),
        );
      }
    }
    Object.values(doc.edges || {}).forEach((e, idx) => {
      const fn = nodes[e?.from?.nodeId], tn = nodes[e?.to?.nodeId];
      if (!fn || !tn || (e.kind === 'mention' && viewMode === 'dag')) return;
      const isM = e.kind === 'mention', sameColM = isM && Math.abs(fn.position.x - tn.position.x) < 120;
      const fp = getPortCoords(fn, 'out', 0, Math.max(1, fn.outputs?.length || 1));
      const tp = getPortCoords(tn, sameColM ? 'out' : 'in', 0, Math.max(1, (sameColM ? tn.outputs : tn.inputs)?.length || 1));
      const fSt = runOverlay.statuses[fn.id] || 'waiting', live = ['running', 'working', 'done'].includes(fSt);
      const cls = isM ? 'rail-mention' : (e.kind === 'error' ? 'rail-error' : (live ? 'rail-live' : 'rail-base'));
      const mk = isM ? 'url(#arr-amber)' : (e.kind === 'error' ? 'url(#arr-danger)' : (live ? 'url(#arr-live)' : 'url(#arr-base)'));
      const path = svgEl('path', { d: isM ? mentionArcPath(fp.x, fp.y, tp.x, tp.y) : orthogonalPath(fp.x, fp.y, tp.x, tp.y), class: `${cls}${selection.edgeIds.includes(e.id) ? ' rail-selected' : ''}`, 'marker-end': mk, 'data-edge-id': e.id });
      path.addEventListener('click', (ev) => { ev.stopPropagation(); cb.onSelectEdge?.(e.id); });
      (isM ? lSwarm : lDag).appendChild(path);
      if (isM && e.label) {
        const mx = sameColM ? fp.x + 38 : (fp.x + tp.x) / 2 - 22, my = (fp.y + tp.y) / 2 + (sameColM ? 0 : 42);
        lSwarm.append(svgEl('rect', { class: 'mention-tag-bg', x: mx - 24, y: my - 9, width: 48, height: 18 }), svgEl('text', { x: mx, y: my + 4, 'text-anchor': 'middle', class: 'mention-tag-txt' }, e.label));
      }
      if ((isM && viewMode !== 'dag') || (!isM && e.kind !== 'error' && live)) {
        const dot = svgEl('circle', { r: isM ? '4' : '3.5', fill: isM ? 'var(--amber)' : 'var(--emerald)', stroke: 'var(--ground)', 'stroke-width': '1.2' });
        lPackets.appendChild(dot); packetRefs.push({ path, dot, t: (idx * 0.23) % 1, speed: isM ? 0.34 : 0.26, len: path.getTotalLength() });
      }
    });
    for (const n of Object.values(nodes)) {
      const { w, h } = nodeDimensions(n), st = stClass(runOverlay.statuses[n.id]), dc = diff.nodeStatus.get(n.id) || '', ch = resolveCharacterForNode(n);
      const g = svgEl('g', {
        class: `node-card ${st}${selection.nodeIds.includes(n.id) ? ' selected' : ''}${dc ? ` ${dc}` : ''}${n.kind === 'note' ? ' note-card' : ''}`,
        transform: `translate(${n.position.x} ${n.position.y})`, 'data-node-id': n.id, tabindex: '0', role: 'button', 'aria-label': `${n.label || n.id} (${st})`,
      });
      g.appendChild(svgEl('rect', { class: 'node-bg', x: 0, y: 0, width: w, height: h }));
      if (n.kind !== 'note') {
        const ring = st === 'paused' ? 'var(--amber)' : (st === 'failed' ? 'var(--white)' : (['running', 'working', 'done'].includes(st) ? 'var(--emerald)' : 'var(--border-strong)'));
        renderPortrait(g, ch, 30, Math.min(40, h / 2), 20, ring, `cp-n-${n.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`);
        if (st === 'waiting' || st === 'idle') g.appendChild(svgEl('text', { x: 44, y: -4, class: 'zzz' }, 'z z z'));
        else if (st === 'running' || st === 'working') g.appendChild(svgEl('path', { d: 'M6 0L1 7h4l-.6 6L10 6H6z', transform: 'translate(42, 10)', class: 'bolt-pulse', fill: 'var(--amber)', stroke: 'var(--chrome)', 'stroke-width': '0.9' }));
      }
      const tx = n.kind === 'note' ? 14 : 58;
      g.append(
        svgEl('text', { x: tx, y: 24, class: 'n-role' }, trunc(n.role || n.kind.toUpperCase(), 16)),
        svgEl('text', { x: tx, y: 43, class: 'n-title' }, trunc(n.label || n.id, 14)),
        svgEl('text', { x: tx, y: 60, class: 'n-sub' }, trunc(n.subtitle || n.prompt || n.category || '', 21)),
      );
      if (n.mode === 'loop' || n.kind === 'swarm_group') {
        ['plan', 'code', 'test', 'gate'].forEach((lbl, i) => {
          const px = 14 + (i % 2) * 80, py = 72 + Math.floor(i / 2) * 21, lit = i === lastPillIdx;
          const rect = svgEl('rect', { class: `pill-bg${lit ? ' lit' : ''}`, x: px, y: py, width: 72, height: 17 });
          const txt = svgEl('text', { x: px + 36, y: py + 12, 'text-anchor': 'middle', class: `pill-txt${lit ? ' lit' : ''}` }, lbl);
          g.append(rect, txt); pillRefs.push({ i, rect, txt });
        });
      }
      const addPorts = (arr, side) => (arr || []).forEach((p, idx) => {
        const pt = getPortCoords({ ...n, position: { x: 0, y: 0 } }, side, idx, arr.length);
        const c = svgEl('circle', { cx: pt.x, cy: pt.y, r: 6, class: `port-handle port-${side}`, 'data-port-node': n.id, 'data-port-id': p.id, 'data-port-side': side, 'data-port-type': p.dataType || 'any' });
        c.appendChild(svgEl('title', {}, `${p.label || p.id}: ${p.dataType || 'any'}`)); g.appendChild(c);
      });
      addPorts(n.inputs, 'in'); addPorts(n.outputs, 'out');
      lNodes.appendChild(g);
    }
    if (stagedPatch?.ops?.length) {
      renderStagedDiffOverlay({ svgEl, lNodes, lDag, doc, stagedPatch, diff, nodeDimensions, getPortCoords, orthogonalPath, resolveCharacterForNode, avatarUrlFor, avatarBase });
    }
    updateViewport(state.viewport);
  }

  function renderChrome(state) {
    const { doc, viewMode, selection, runOverlay, stagedPatch, transport, connected } = state;
    const [kind, grammar, summary] = MODE_META[viewMode] || MODE_META.hybrid;
    const set = (id, t) => { q(id).textContent = t; };
    set('canvas-title', doc.title || doc.id); set('rev-pill', `rev ${doc.rev || 0}`);
    set('conn-pill', connected ? 'LIVE SSE' : transport.toUpperCase()); set('kpi-kind', kind);
    set('mode-summary', summary); set('badge-grammar', grammar);
    document.querySelectorAll('.mode-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === viewMode)));
    const vals = Object.values(runOverlay.statuses || {}), done = Math.min(24, runOverlay.waffleDone || 0), aps = runOverlay.pendingApprovals || [];
    const decStrip = document.querySelector('.decision-strip');
    if (decStrip) decStrip.classList.toggle('is-quiet', aps.length === 0 && Object.keys(doc.nodes || {}).length === 0);
    set('kpi-workers', `${vals.filter((v) => v === 'running' || v === 'working').length} live · ${vals.filter((v) => v === 'waiting' || v === 'idle').length} zzz`);
    set('kpi-kept', `${runOverlay.keptCount || 0} · #${runOverlay.tryCount || 1}`); set('waffle-pct', `${done} / 24`);
    waffleCells.forEach((c, i) => { c.className = `waffle-cell${i < done ? ' done' : (i === done ? ' wait' : '')}`; });
    set('approval-badge', aps.length ? `${aps.length} PENDING` : 'ALL CLEAR');
    q('approval-badge').className = `chip${aps.length ? '' : ' em'}`;
    const apGrid = q('approval-grid'); apGrid.textContent = '';
    if (!aps.length) apGrid.appendChild(domEl('div', 'approval-empty', '대기 중인 승인 게이트가 없습니다.'));
    aps.forEach((ap) => {
      const ch = resolveCharacterForNode({ teammateId: ap.teammateId || 'owner' }), card = domEl('article', 'approval-item'), ps = domEl('div', 'portrait-sm');
      const im = Object.assign(domEl('img'), { width: 34, height: 34, alt: `${ch.koName} 아바타`, src: avatarUrlFor(ch.id, avatarBase) }); im.onerror = () => { im.style.display = 'none'; };
      ps.append(domEl('span', '', ch.initial), im);
      const cp = domEl('div', 'approval-copy'); cp.append(domEl('strong', '', ap.title || ap.challengeId), domEl('span', '', ap.subtitle || 'awaiting_approval'));
      const btn = (lbl, cls, fn) => { const b = domEl('button', cls, lbl); b.type = 'button'; b.onclick = fn; return b; };
      const btns = domEl('div', 'approval-btns'); btns.append(btn('보기', 'btn', () => cb.onInspectNode?.(ap.nodeId)), btn('승인', 'btn btn-primary', () => cb.onApprove?.(ap.challengeId)));
      card.append(ps, cp, btns); apGrid.appendChild(card);
    });
    const bList = q('board-list'), posts = runOverlay.boardTail || []; bList.textContent = ''; set('board-count', `${posts.length} posts`);
    posts.slice(-5).forEach((m) => { const d = domEl('div', 'board-msg'); d.append(domEl('b', '', `${m.who} `), document.createTextNode(m.text)); bList.appendChild(d); });
    const sBar = q('staged-bar'); sBar.hidden = !stagedPatch?.ops?.length;
    if (!sBar.hidden) {
      const { counts: dm } = computeStagedGhostDiff(doc, stagedPatch);
      set('staged-summary', stagedPatch.summary || '스테이징 패치 미리보기 (정규 파일 0바이트 변경)');
      set('diff-add-cnt', `+${dm.add + (dm.addEdges || 0)}`); set('diff-mod-cnt', `~${dm.mod + (dm.modEdges || 0)}`); set('diff-del-cnt', `-${dm.del + (dm.delEdges || 0)}`);
    }
    const sel = doc.nodes?.[selection.nodeIds?.[0]];
    if (sel) {
      const ch = resolveCharacterForNode(sel), im = q('insp-img');
      set('insp-initial', ch.initial); im.style.display = 'block'; im.src = avatarUrlFor(ch.id, avatarBase); im.onerror = () => { im.style.display = 'none'; };
      set('insp-heading', sel.label || sel.id); set('insp-meta', `${sel.kind} · ${ch.koName}`);
      [['fld-label', sel.label], ['fld-category', sel.category], ['fld-teammate', sel.teammateId || ch.id], ['fld-mode', sel.mode || 'default'], ['fld-prompt', sel.prompt]].forEach(([id, v]) => { const el = q(id); if (document.activeElement !== el) el.value = v || ''; });
    }
    if (state.toast) {
      const t = q('toast'); t.textContent = state.toast.text; t.className = `toast${state.toast.kind === 'danger' ? ' danger' : ''}`; t.hidden = false;
      clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
    }
  }

  return {
    render(state) { renderStage(state); renderChrome(state); },
    updateViewport, updateLoopPills,
    updateNodePreview(nodeId, x, y) { const g = lNodes.querySelector(`[data-node-id="${CSS.escape(nodeId)}"]`); if (g) g.setAttribute('transform', `translate(${x} ${y})`); },
    renderWirePreview(x1, y1, x2, y2, valid = true) { lWire.textContent = ''; if (x1 != null) lWire.appendChild(svgEl('path', { d: orthogonalPath(x1, y1, x2, y2), class: `wire-preview${valid ? '' : ' wire-invalid'}` })); },
    updatePackets(dt, playing, reduced) {
      for (const p of packetRefs) {
        if (playing && !reduced) p.t = (p.t + p.speed * dt) % 1;
        const pt = p.path.getPointAtLength(p.t * p.len);
        p.dot.setAttribute('cx', pt.x.toFixed(1)); p.dot.setAttribute('cy', pt.y.toFixed(1));
      }
    },
  };
}
