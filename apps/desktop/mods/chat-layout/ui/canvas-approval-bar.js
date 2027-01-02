import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, exec, notify, setShared, shared } from 'herdr';
import { openCanvasStudio } from '../lib/canvas-studio.js';
import { TARGET_KEY } from '../lib/channels.js';
import { alpha, middleEllipsis, semanticTokens } from '../lib/format.js';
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

  return h_flex()
    .id(`dag-approval-bar-${curRun?.key || 'run'}`)
    .w_full()
    .min_w(0)
    .px(12)
    .py(9)
    .gap(10)
    .items_center()
    .rounded(12)
    .bg(t.surface)
    .border(1)
    .border_color(alpha(t.border, 0.9))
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
            .child(div().size(6).rounded(99).flex_shrink(0).bg(s.working))
            .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.foreground).child(meta.title))
            .child(badge('AWAITING', t, true))
        )
        .child(div().w_full().min_w(0).truncate().text_size(9.5).text_color(t.muted).child(meta.detail))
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
            .h(26)
            .px(10)
            .rounded(99)
            .items_center()
            .justify_center()
            .cursor_pointer()
            .bg('#00000000')
            .border(1)
            .border_color(alpha(t.border, 0.9))
            .text_size(10)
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
            .h(26)
            .px(11)
            .gap(4)
            .rounded(99)
            .items_center()
            .justify_center()
            .cursor_pointer()
            .bg(t.foreground)
            .text_size(10)
            .font_semibold()
            .text_color(t.background)
            .hover((st) => st.opacity(0.88))
            .on_click(handleOpen)
            .child(uiIcon('lock', 10, t.background))
            .child('캔버스에서 생체 승인')
        )
    );
};
