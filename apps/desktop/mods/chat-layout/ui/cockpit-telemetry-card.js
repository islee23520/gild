import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { alpha, semanticTokens } from '../lib/format.js';
import { uiIcon } from './primitives.js';

const pill = (text, color, t) =>
  div().px(6).py(2).rounded(5).bg(alpha(color, 0.15)).border(1).border_color(alpha(color, 0.42))
    .text_size(9.5).font_semibold().text_color(color).child(text);

export const renderCockpitTelemetryCard = (insp, t) => {
  const ct = insp?.cockpitTelemetry;
  if (!ct || typeof ct !== 'object') return null;
  const sem = semanticTokens(t);
  const fe = ct.failedTurnEvidence || {};
  const lg = ct.laneGovernorSummary || {};
  const mc = ct.monitorContractState || {};
  const failCnt = Math.max(0, Number(fe.count || 0) || 0);
  const hotlCnt = Math.max(0, Number(lg.pendingApprovals || 0) || 0);
  const laneTotal = Math.max(0, Number(lg.total || 0) || 0);
  const laneWork = Math.max(0, Number(lg.working || 0) || 0);
  const laneFail = Math.max(0, Number(lg.failed || 0) || 0);
  const monCnt = Math.max(0, Number(mc.monitorCount || 0) || 0);
  const monConf = Math.max(0, Number(mc.confirmedCount || 0) || 0);
  const monPend = Math.max(0, Number(mc.pendingCount || 0) || 0);
  const bigCnt = Math.max(0, Number(ct.memoryOversizedCount || insp?.capabilitiesMemory?.memfs?.oversizedCount || 0) || 0);
  if (failCnt === 0 && hotlCnt === 0 && laneTotal === 0 && monCnt === 0 && bigCnt === 0) return null;

  const chips = [];
  if (failCnt > 0) {
    const reason = String(fe.latestReason || '').trim().replace(/^provider_/, '');
    const suffix = fe.httpStatus ? ` HTTP ${fe.httpStatus}` : '';
    chips.push(pill(`!fail ${failCnt}${reason ? ` · ${reason}` : ''}${suffix}`, sem.blocked, t));
  }
  if (hotlCnt > 0) chips.push(pill(`HotL 승인 대기 ${hotlCnt}`, sem.working, t));
  if (laneTotal > 0) chips.push(pill(`레인 ${laneWork}/${laneTotal}${laneFail > 0 ? ` · 실패 ${laneFail}` : ''}`, laneFail > 0 ? sem.blocked : t.accent, t));
  if (monCnt > 0) chips.push(pill(`모니터 ${monCnt} (확정 ${monConf}${monPend > 0 ? ` · 대기 ${monPend}` : ''})`, monPend > 0 ? sem.working : t.muted, t));
  if (bigCnt > 0) chips.push(pill(`memfs 비대화 ${bigCnt} · gild memory debloat`, sem.working, t));

  return v_flex().id('cfg-cockpit-telemetry-card').w_full().min_w(0).p(8).gap(6).rounded(7)
    .bg(t.surface).border(1).border_color(failCnt > 0 ? alpha(sem.blocked, 0.5) : t.border)
    .child(h_flex().gap(5).items_center()
      .child(uiIcon(failCnt > 0 ? 'alert' : 'sparkles', 11, failCnt > 0 ? sem.blocked : t.accent))
      .child(div().text_size(9.5).font_semibold().text_color(sem.subtleText).child('콕핏 텔레메트리 (읽기 전용)')))
    .child(h_flex().w_full().min_w(0).gap(5).flex_wrap().children(chips));
};
