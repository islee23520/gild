import { sendCanvasDeltaToChat } from './canvas-chat-bridge.js';
import { autoLayoutCanvas, getPortCoords, portsCompatible, snapToGrid } from './canvas-layout.js';
import { createCanvasRenderer } from './canvas-render.js';
import { createCanvasStore } from './canvas-state.js';

function readStudioConfig() {
  const raw = (document.getElementById('studio-config')?.textContent || '').trim();
  if (!raw || raw === '__STUDIO_CONFIG__') return {};
  try { return JSON.parse(raw) || {}; } catch { return {}; }
}

function svgPoint(svg, clientX, clientY, vp) {
  const pt = svg.createSVGPoint();
  pt.x = clientX; pt.y = clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const w = pt.matrixTransform(ctm.inverse());
  return { x: (w.x - vp.x) / vp.zoom, y: (w.y - vp.y) / vp.zoom };
}

function defaultNodeFor(kind, pos) {
  const id = `${kind}-${Date.now().toString(36).slice(-4)}`;
  const isGate = kind === 'approval_gate', isTrig = kind === 'trigger', isNote = kind === 'note';
  return {
    id, kind, label: isTrig ? 'New Trigger' : (isGate ? 'Owner Gate' : (isNote ? 'Note' : `New ${kind}`)),
    subtitle: isNote ? '주석 메모' : '편집 가능 노드', role: kind.toUpperCase(),
    category: kind === 'hc_lane' ? 'ops' : (kind === 'swarm_group' ? 'review' : 'build'),
    teammateId: (isTrig || isGate) ? 'owner' : (kind === 'hc_lane' ? 'leo' : 'mina'),
    mode: ['branch', 'join', 'approval_gate'].includes(kind) ? kind : (kind === 'swarm_group' ? 'loop' : 'default'),
    ...(kind === 'swarm_group' ? { cluster: 'default' } : {}),
    position: { x: snapToGrid(pos.x), y: snapToGrid(pos.y) },
    inputs: (isTrig || isNote) ? [] : [{ id: 'in', label: 'in', dataType: 'any' }],
    outputs: isNote ? [] : [{ id: 'out', label: 'out', dataType: 'any' }],
    prompt: isNote || isTrig || isGate ? '' : 'Describe step task.',
  };
}

const THEME_VAR_KEYS = {
  ground: '--ground', chrome: '--chrome', panel: '--panel', border: '--border', borderStrong: '--border-strong',
  ink: '--ink', ink2: '--ink-2', inkMuted: '--ink-muted', emerald: '--emerald', emeraldFill: '--emerald-fill',
  emeraldHover: '--emerald-hover', emeraldSoft: '--emerald-soft', emeraldInk: '--emerald-ink',
  amber: '--amber', amberSoft: '--amber-soft', danger: '--danger', white: '--white',
};
const SAFE_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/;

export function applyCanvasTheme(theme) {
  if (!theme || typeof theme !== 'object') return;
  const root = document.documentElement?.style;
  if (!root) return;
  if (theme.scheme === 'light' || theme.scheme === 'dark') root.colorScheme = theme.scheme;
  for (const [k, cssVar] of Object.entries(THEME_VAR_KEYS)) {
    const val = typeof theme[k] === 'string' ? theme[k].trim() : '';
    if (val && SAFE_COLOR_RE.test(val)) root.setProperty(cssVar, val);
  }
}

export function bootCanvasStudio() {
  const config = readStudioConfig();
  if (config.theme) applyCanvasTheme(config.theme);
  const store = createCanvasStore(config.initialDoc || null, config);
  const svg = document.getElementById('pipeline-svg');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const q = (id) => document.getElementById(id);
  let playing = true, pillIdx = 0, pillAcc = 0, drag = null;

  const renderer = createCanvasRenderer(config, {
    onAddNode(kind) {
      const r = svg.getBoundingClientRect();
      const base = svgPoint(svg, r.left + svg.clientWidth * 0.45, r.top + svg.clientHeight * 0.45, store.getState().viewport);
      const existing = Object.values(store.getState().doc.nodes || {});
      let pos = { x: snapToGrid(base.x), y: snapToGrid(base.y) };
      for (let i = 0; i < 12 && existing.some((n) => Math.abs(n.position.x - pos.x) < 110 && Math.abs(n.position.y - pos.y) < 72); i += 1) {
        pos = { x: snapToGrid(base.x + (i % 4) * 48 - 72), y: snapToGrid(base.y + Math.floor(i / 4 + 1) * 96) };
      }
      const node = defaultNodeFor(kind, pos);
      store.applyPatch([{ op: 'add', path: `/nodes/${node.id}`, value: node }], { summary: `add ${kind}` });
      store.setSelection({ nodeIds: [node.id], edgeIds: [] });
      q('side-panel').classList.remove('open');
      store.setToast(`${node.label} 노드 추가됨`);
    },
    onSelectEdge: (edgeId) => store.setSelection({ nodeIds: [], edgeIds: [edgeId] }),
    onInspectNode: (nodeId) => nodeId && store.setSelection({ nodeIds: [nodeId], edgeIds: [] }),
    async onApprove(challengeId) {
      const st = store.getState();
      if (st.transport !== 'offline') {
        try { await store.rpc('POST', `/canvas/approvals/${encodeURIComponent(challengeId)}/resolve`, { decision: 'approve' }); store.setToast('승인 요청 전달 완료'); }
        catch (err) { store.setToast(err.message || '생체 서명이 필요합니다', 'danger'); }
        return;
      }
      const next = (st.runOverlay.pendingApprovals || []).filter((a) => a.challengeId !== challengeId);
      store.setRunOverlay({ pendingApprovals: next, keptCount: (st.runOverlay.keptCount || 0) + 1, waffleDone: Math.min(24, (st.runOverlay.waffleDone || 0) + 3), statuses: next.length ? st.runOverlay.statuses : { ...st.runOverlay.statuses, gate: 'done' } });
      store.setToast('오프라인 프리뷰 승인 완료 (실제 실행은 하드웨어 서명 필요)');
    },
  });

  const renderNow = () => renderer.render(store.getState());
  store.subscribe(renderNow);
  renderNow();

  if (store.getState().transport !== 'offline') {
    store.loadCanonical(config.canvasId);
    if (store.getState().transport === 'http') store.connectEvents();
  }
  window.__gildCanvasApplyTheme = applyCanvasTheme;
  window.__gildCanvasApplyConfig = (nextCfg) => {
    if (!nextCfg || typeof nextCfg !== 'object') return;
    Object.assign(config, nextCfg);
    if (nextCfg.theme) applyCanvasTheme(nextCfg.theme);
    store.updateConfig(nextCfg);
    if (store.getState().transport !== 'offline') store.loadCanonical(nextCfg.canvasId);
  };

  document.querySelectorAll('.mode-tab').forEach((b) => b.addEventListener('click', () => store.setViewMode(b.dataset.mode)));
  const doLayout = () => { const ops = autoLayoutCanvas(store.getState().doc); if (ops.length) { store.applyPatch(ops, { summary: 'auto-layout' }); store.setToast('좌→우 8px 그리드 정렬 완료'); } };
  const doResetZoom = () => store.setViewport({ x: 0, y: 0, zoom: 1 });
  const doUndo = () => !store.undo().ok && store.setToast('되돌릴 변경 없음');
  const doRedo = () => !store.redo().ok && store.setToast('다시 실행할 변경 없음');
  const doDelete = () => {
    const sel = store.getState().selection, ops = [];
    if (sel.edgeIds?.length) sel.edgeIds.forEach((eid) => ops.push({ op: 'remove', path: `/edges/${eid}` }));
    else if (sel.nodeIds?.length) {
      const nid = sel.nodeIds[0];
      Object.values(store.getState().doc.edges || {}).forEach((e) => { if (e.from?.nodeId === nid || e.to?.nodeId === nid) ops.push({ op: 'remove', path: `/edges/${e.id}` }); });
      ops.push({ op: 'remove', path: `/nodes/${nid}` });
    }
    if (ops.length) { store.applyPatch(ops, { summary: 'delete selection' }); store.setSelection({ nodeIds: [], edgeIds: [] }); }
  };
  const doRun = async () => {
    const st = store.getState();
    if (st.transport !== 'offline') {
      try { await store.run({ cwd: config.cwd || '' }); store.setToast('워크플로우 실행 요청됨'); }
      catch (e) { store.setToast(e.message, 'danger'); }
      return;
    }
    playing = true;
    const next = { ...st.runOverlay.statuses };
    Object.keys(st.doc.nodes || {}).forEach((k) => { if (next[k] === 'waiting') next[k] = 'running'; });
    store.setRunOverlay({ statuses: next, tryCount: (st.runOverlay.tryCount || 1) + 1, waffleDone: Math.min(24, (st.runOverlay.waffleDone || 0) + 1) });
    store.setToast('데모 워크플로우 실행 시뮬레이션 진행 중');
  };
  const doDelta = async () => {
    const res = await sendCanvasDeltaToChat(store, { closeAfterSend: config.mode === 'canvas' });
    store.setToast(res.delivered === 'rpc' ? '채팅으로 델타 전송 완료' : res.formatted);
  };
  const bind = (ids, fn) => ids.forEach((id) => q(id).addEventListener('click', fn));
  bind(['btn-undo', 'm-undo'], doUndo); bind(['btn-redo', 'm-redo'], doRedo);
  bind(['btn-layout', 'm-layout'], doLayout); bind(['btn-zoom-reset', 'm-zoom'], doResetZoom);
  bind(['btn-run', 'm-run'], doRun); bind(['btn-delta'], doDelta); bind(['btn-delete'], doDelete);
  bind(['m-add'], () => q('side-panel').classList.toggle('open'));
  bind(['btn-close-palette'], () => q('side-panel').classList.remove('open'));
  bind(['btn-diff-cancel'], () => store.resolveStaged('cancel'));
  bind(['btn-diff-confirm'], () => store.resolveStaged('confirm'));
  bind(['btn-play'], () => { playing = !playing; q('btn-play').setAttribute('aria-pressed', String(playing)); q('lbl-play').textContent = playing ? 'Pause' : 'Play'; });

  [['fld-label', 'label'], ['fld-category', 'category'], ['fld-teammate', 'teammateId'], ['fld-mode', 'mode'], ['fld-prompt', 'prompt']].forEach(([id, field]) => {
    q(id).addEventListener('change', (ev) => {
      const nid = store.getState().selection.nodeIds?.[0];
      if (nid && store.getState().doc.nodes?.[nid]) store.applyPatch([{ op: 'add', path: `/nodes/${nid}/${field}`, value: ev.target.value }], { summary: `edit ${field}` });
    });
  });

  svg.addEventListener('pointerdown', (ev) => {
    const portEl = ev.target.closest('.port-handle'), st = store.getState(), wp = svgPoint(svg, ev.clientX, ev.clientY, st.viewport);
    if (portEl?.dataset.portSide === 'out') {
      const fn = st.doc.nodes[portEl.dataset.portNode];
      drag = { kind: 'wire', fromNode: fn.id, fromPort: portEl.dataset.portId, fromType: portEl.dataset.portType, start: getPortCoords(fn, 'out', 0, Math.max(1, fn.outputs?.length || 1)) };
      return svg.setPointerCapture(ev.pointerId);
    }
    const card = ev.target.closest('.node-card');
    if (card) {
      const nid = card.dataset.nodeId, node = st.doc.nodes[nid];
      store.setSelection({ nodeIds: [nid], edgeIds: [] });
      drag = { kind: 'node', nodeId: nid, startWorld: wp, origPos: { ...node.position }, curPos: { ...node.position } };
      return svg.setPointerCapture(ev.pointerId);
    }
    drag = { kind: 'pan', startX: ev.clientX, startY: ev.clientY, origVp: { ...st.viewport } };
    svg.classList.add('panning'); svg.setPointerCapture(ev.pointerId);
  });
  svg.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const st = store.getState();
    if (drag.kind === 'pan') {
      const k = 1200 / Math.max(320, svg.clientWidth);
      renderer.updateViewport({ ...st.viewport, x: drag.origVp.x + (ev.clientX - drag.startX) * k, y: drag.origVp.y + (ev.clientY - drag.startY) * k });
    } else if (drag.kind === 'node') {
      const wp = svgPoint(svg, ev.clientX, ev.clientY, st.viewport);
      drag.curPos = { x: snapToGrid(drag.origPos.x + wp.x - drag.startWorld.x), y: snapToGrid(drag.origPos.y + wp.y - drag.startWorld.y) };
      renderer.updateNodePreview(drag.nodeId, drag.curPos.x, drag.curPos.y);
    } else if (drag.kind === 'wire') {
      const wp = svgPoint(svg, ev.clientX, ev.clientY, st.viewport);
      const tgt = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.port-handle');
      const ok = !tgt || tgt.dataset.portSide !== 'in' || portsCompatible({ dataType: drag.fromType }, { dataType: tgt.dataset.portType });
      renderer.renderWirePreview(drag.start.x, drag.start.y, wp.x, wp.y, ok);
    }
  });
  svg.addEventListener('pointerup', (ev) => {
    if (!drag) return;
    if (drag.kind === 'pan') {
      const k = 1200 / Math.max(320, svg.clientWidth);
      store.setViewport({ x: drag.origVp.x + (ev.clientX - drag.startX) * k, y: drag.origVp.y + (ev.clientY - drag.startY) * k });
      svg.classList.remove('panning');
    } else if (drag.kind === 'node' && (drag.curPos.x !== drag.origPos.x || drag.curPos.y !== drag.origPos.y)) {
      store.applyPatch([{ op: 'replace', path: `/nodes/${drag.nodeId}/position`, value: drag.curPos }], { summary: `move ${drag.nodeId}` });
    } else if (drag.kind === 'wire') {
      renderer.renderWirePreview(null);
      const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.port-handle');
      if (hit?.dataset.portSide === 'in') store.connectEdge(drag.fromNode, drag.fromPort, hit.dataset.portNode, hit.dataset.portId);
    }
    drag = null;
  });
  svg.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const z = Math.min(2.2, Math.max(0.45, store.getState().viewport.zoom * (ev.deltaY > 0 ? 0.92 : 1.08)));
    store.setViewport({ zoom: Math.round(z * 100) / 100 });
  }, { passive: false });
  svg.addEventListener('keydown', (ev) => {
    const card = ev.target.closest?.('.node-card');
    if (card && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); store.setSelection({ nodeIds: [card.dataset.nodeId], edgeIds: [] }); }
  });
  document.addEventListener('keydown', (ev) => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (store.getState().stagedPatch && !typing) {
      if (ev.key === 'Escape') { ev.preventDefault(); return store.resolveStaged('cancel'); }
      if (ev.key === 'Enter') { ev.preventDefault(); return store.resolveStaged('confirm'); }
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); return (ev.shiftKey ? doRedo : doUndo)(); }
    if (!typing && (ev.key === 'Delete' || ev.key === 'Backspace')) { ev.preventDefault(); doDelete(); }
  });

  let prev = performance.now();
  const tick = (now) => {
    const dt = Math.min(0.05, (now - prev) / 1000); prev = now;
    renderer.updatePackets(dt, playing, reduced);
    if (playing && !reduced) { pillAcc += dt; if (pillAcc >= 1.25) { pillAcc = 0; pillIdx = (pillIdx + 1) % 4; renderer.updateLoopPills(pillIdx); } }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return { store, renderer };
}

if (typeof document !== 'undefined' && document.getElementById('canvas-app')) bootCanvasStudio();
