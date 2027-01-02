import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, exec, notify, setShared, shared } from 'herdr';
import { openCanvasStudio } from '../lib/canvas-studio.js';
import { TARGET_KEY } from '../lib/channels.js';
import { alpha, middleEllipsis, semanticTokens } from '../lib/format.js';
import { personaAvatar } from './persona-avatar.js';
import { badge, uiIcon } from './primitives.js';

export const isAwaitingApproval = (curRun) =>
  Boolean(curRun && curRun.status === 'paused' && curRun.pauseReason === 'awaiting_approval');

export const findApprovalNode = (curRun) => {
  const nodes = Array.isArray(curRun?.nodes) ? curRun.nodes : [];
  if (curRun?.pendingApprovalId) {
    const byId = nodes.find((n) => n?.pendingApprovalId === curRun.pendingApprovalId);
    if (byId) return byId;
  }
  return nodes.find((n) => n?.pauseReason === 'awaiting_approval')
    || nodes.find((n) => n?.status === 'paused')
    || null;
};

export const formatApprovalBannerMeta = (curRun) => {
  const node = findApprovalNode(curRun);
  const nodeId = String(node?.id || '').trim();
  const challengeId = String(curRun?.pendingApprovalId || node?.pendingApprovalId || '').trim();
  const parts = [];
  if (nodeId) parts.push(`노드 ${middleEllipsis(nodeId, 20)}`);
  if (challengeId) parts.push(`#${middleEllipsis(challengeId, 16)}`);
  return {
    node,
    nodeId,
    challengeId,
    title: '생체 승인 대기 중',
    detail: parts.length > 0 ? parts.join(' · ') : '오너 생체 서명이 필요합니다.',
  };
};

export const renderCanvasApprovalBar = ({ curRun, insp = null, t, sem = null, onOpenCanvas = null }) => {
  if (!isAwaitingApproval(curRun)) return null;
  const s = sem || semanticTokens(t);
  const meta = formatApprovalBannerMeta(curRun);
  const handleOpen = (_ev, ncx) => {
    if (typeof onOpenCanvas === 'function') {
      onOpenCanvas(curRun, ncx);
      return;
    }
    openCanvasStudio({
      cwd: insp?.cwd || '',
      canvasId: curRun?.key || '',
      addr: insp?.address,
      appHome,
      exec,
      shared,
      setShared,
      targetKey: TARGET_KEY,
      notify,
    }, ncx);
  };

  const avPersona = { address: meta.nodeId || curRun?.key || 'approval', name: meta.node?.label || meta.nodeId || 'Gate', provider: insp?.provider || 'agy' };
  return h_flex()
    .id(`dag-approval-bar-${curRun?.key || 'run'}`)
    .w_full()
    .min_w(0)
    .px(14)
    .py(11)
    .gap(10)
    .items_center()
    .rounded(16)
    .bg(s.dark ? t.surface : t.background)
    .border(1)
    .border_color(alpha(t.border, 0.95))
    .child(personaAvatar(avPersona, 'blocked', t, { size: 32, showTool: false, bgCutout: s.dark ? t.surface : t.background }))
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(2)
        .child(
          h_flex()
            .w_full()
            .min_w(0)
            .gap(6)
            .items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(meta.title))
            .child(badge('AWAITING', t, true))
        )
        .child(div().w_full().min_w(0).truncate().text_size(10.5).text_color(t.muted).child(meta.detail))
    )
    .child(
      h_flex()
        .flex_shrink(0)
        .gap(6)
        .items_center()
        .child(
          h_flex()
            .id(`dag-look-canvas-approval-${curRun?.key || 'run'}`)
            .tooltip('Canvas Studio에서 상세 보기')
            .h(30)
            .px(12)
            .rounded(10)
            .items_center()
            .justify_center()
            .cursor_pointer()
            .bg('#00000000')
            .border(1)
            .border_color(alpha(t.border, 0.95))
            .text_size(11)
            .font_semibold()
            .text_color(t.foreground)
            .hover((st) => st.bg(t.hover))
            .on_click(handleOpen)
            .child('보기')
        )
        .child(
          h_flex()
            .id(`dag-open-canvas-approval-${curRun?.key || 'run'}`)
            .tooltip('Canvas Studio에서 생체 서명 승인 열기')
            .h(30)
            .px(13)
            .gap(5)
            .rounded(10)
            .items_center()
            .justify_center()
            .cursor_pointer()
            .bg(t.foreground)
            .text_size(11)
            .font_semibold()
            .text_color(t.background)
            .hover((st) => st.opacity(0.88))
            .on_click(handleOpen)
            .child(uiIcon('lock', 11, t.background))
            .child('캔버스에서 생체 승인')
        )
    );
};
