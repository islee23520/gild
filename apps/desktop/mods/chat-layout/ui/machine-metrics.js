import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { alpha, semanticTokens } from '../lib/format.js';
import { formatBytes } from '../lib/machines-status.js';
import { badge, reloadBtn, uiIcon, uiSpinner } from './primitives.js';

const clampPct = (v) => Math.max(0, Math.min(100, Number(v) || 0));

const gaugeTone = (pct, t, sem) => (pct >= 85 ? sem.blocked : (pct >= 70 ? sem.working : t.accent));

const healthTone = (score, sem) => (score >= 80 ? sem.done : (score >= 60 ? sem.working : sem.blocked));

const metricBar = (label, pct, detail, t, sem, barW = 54) => {
  const p = clampPct(pct);
  const tone = gaugeTone(p, t, sem);
  const fillW = Math.max(2, Math.round((p / 100) * barW));
  return v_flex().flex_1().min_w(0).gap(3)
    .child(h_flex().w_full().min_w(0).gap(4).items_center()
      .child(div().text_size(9.5).font_semibold().text_color(t.muted).child(label))
      .child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(t.dim).child(detail))
      .child(div().flex_shrink(0).text_size(9.5).font_semibold().text_color(tone).child(`${Math.round(p)}%`)))
    .child(div().w(barW).h(4).rounded(99).overflow_hidden().bg(alpha(t.foreground, 0.08))
      .child(div().w(fillW).h(4).rounded(99).bg(tone)));
};

export const renderMachineMetricsBlock = (metrics, t, idPrefix = 'mm', { compact = false } = {}) => {
  if (!metrics || typeof metrics !== 'object') return null;
  const sem = semanticTokens(t);
  const score = Number(metrics.healthScore) || 0;
  const hTone = healthTone(score, sem);
  const srcLabel = metrics.source === 'mo' ? 'mo status' : 'system';
  const loadArr = Array.isArray(metrics.load) ? metrics.load : [];
  const loadStr = loadArr.length >= 3 ? `load ${loadArr.slice(0, 3).map((x) => Number(x || 0).toFixed(1)).join(' ')}` : '';
  const memDetail = metrics.memTotal > 0 ? `${formatBytes(metrics.memUsed)}/${formatBytes(metrics.memTotal)}` : '';
  const diskDetail = metrics.diskTotal > 0 ? `${formatBytes(metrics.diskUsed)}/${formatBytes(metrics.diskTotal)}` : '';
  const cpuDetail = metrics.cores > 0 ? `${metrics.cores}c` : '';
  const netRx = Number(metrics.netRxMbs) || 0;
  const netTx = Number(metrics.netTxMbs) || 0;
  const metaParts = [
    metrics.uptime ? `가동 ${metrics.uptime}` : '',
    loadStr,
    metrics.swapUsed > 0 ? `swap ${formatBytes(metrics.swapUsed)}` : '',
    (netRx > 0 || netTx > 0) ? `↓${netRx.toFixed(2)} ↑${netTx.toFixed(2)} MB/s` : '',
    metrics.batteryPct != null ? `배터리 ${Math.round(metrics.batteryPct)}%${metrics.batteryCharging ? '⚡' : ''}` : '',
  ].filter(Boolean);
  const procs = Array.isArray(metrics.topProcs) ? metrics.topProcs.slice(0, compact ? 2 : 3) : [];

  return v_flex().id(idPrefix).w_full().min_w(0).p(8).gap(6).rounded(7)
    .bg(t.raised).border(1).border_color(alpha(t.border, 0.75))
    .child(h_flex().w_full().min_w(0).gap(6).items_center().flex_wrap()
      .child(badge(srcLabel, t, metrics.source === 'mo'))
      .when(score > 0, (e) => e.child(
        h_flex().h(18).px(6).rounded(99).items_center().bg(alpha(hTone, 0.14)).border(1).border_color(alpha(hTone, 0.4))
          .text_size(9.5).font_semibold().text_color(hTone)
          .child(`${score}${metrics.healthMsg ? ` · ${String(metrics.healthMsg).split(':')[0]}` : ''}`)
      ))
      .when(Boolean(metrics.os), (e) => e.child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(t.dim).child(metrics.os))))
    .child(h_flex().w_full().min_w(0).gap(8)
      .child(metricBar('CPU', metrics.cpuPct, cpuDetail, t, sem, compact ? 48 : 68))
      .child(metricBar('RAM', metrics.memPct, memDetail, t, sem, compact ? 48 : 68))
      .child(metricBar('DISK', metrics.diskPct, diskDetail, t, sem, compact ? 48 : 68)))
    .when(metaParts.length > 0, (e) => e.child(
      div().w_full().min_w(0).truncate().text_size(9.5).text_color(t.dim).child(metaParts.join(' · '))
    ))
    .when(procs.length > 0, (e) => e.child(
      h_flex().w_full().min_w(0).gap(4).flex_wrap()
        .children(procs.map((p, i) =>
          h_flex().id(`${idPrefix}-p-${i}`).px(5).py(1).rounded(4).bg(t.surface).border(1).border_color(alpha(t.border, 0.6))
            .gap(4).items_center()
            .child(div().text_size(9).font_medium().text_color(t.foreground).child(String(p.name || '')))
            .child(div().text_size(9).text_color(t.dim).child(`${Number(p.cpu || 0).toFixed(0)}%`))
        ))
    ));
};

export const ensureMachineMetricsLoaded = (view, cx, { exec, checking, readTextFile }, force = false) => {
  if (checking?.() || !exec || !cx) return;
  const age = Date.now() - (Number(view._machinesProbeAt) || 0);
  if (!force && (view.machinesLoading || (view._machinesProbeAt && age < 25000))) return;
  view.machinesLoading = true;
  view._machinesProbeAt = Date.now();
  cx.spawn(async (nextCx) => {
    try {
      let script = view._machinesProbeSrc || '';
      if (!script && readTextFile) {
        script = await readTextFile('mods/chat-layout/providers/machines_probe.py').catch(() => '');
        if (script) view._machinesProbeSrc = script;
      }
      let res = await (script
        ? exec('python3', ['-B', '-c', script]).catch(() => null)
        : exec('python3', ['-B', 'mods/chat-layout/providers/machines_probe.py']).catch(() => null));
      if (!res || res.code !== 0) {
        res = await (script
          ? exec('python', ['-B', '-c', script]).catch(() => null)
          : exec('python', ['-B', 'mods/chat-layout/providers/machines_probe.py']).catch(() => null));
      }
      const parsed = String(res?.stdout || '').trim() ? JSON.parse(res.stdout) : null;
      if (parsed?.ok) view.machinesProbe = parsed;
    } catch {}
    finally {
      view.machinesLoading = false;
      view._machinesProbeAt = Date.now();
      nextCx.notify();
    }
  });
};

export const renderCurrentMachineStatusCard = (view, insp, t, cx, deps = {}) => {
  const sem = semanticTokens(t);
  const machKey = insp?.machine || '__local__';
  const machLabel = insp?.machine || '현재 머신 (로컬)';
  if (cx) ensureMachineMetricsLoaded(view, cx, deps, false);
  const metricsMap = view.machinesProbe?.machineMetrics || {};
  const metrics = metricsMap[machKey] || (machKey === '__local__' ? null : metricsMap.__local__) || null;
  const block = renderMachineMetricsBlock(metrics, t, `cfg-mm-${machKey}`, { compact: true });

  return v_flex().gap(6).p(8).rounded(7).bg(t.surface).border(1).border_color(t.border)
    .child(h_flex().gap(5).items_center()
      .child(uiIcon('globe', 12, t.accent))
      .child(div().flex_1().min_w(0).truncate().text_size(10).font_semibold().text_color(t.foreground).child(`머신 상태 · ${machLabel}`))
      .when(typeof deps.onOpenMachines === 'function', (e) => e.child(
        h_flex().id('cfg-mm-all').h(22).px(6).rounded(5).cursor_pointer().items_center()
          .bg(t.raised).border(1).border_color(alpha(t.border, 0.8)).text_size(9.5).font_medium().text_color(t.muted)
          .hover((s) => s.bg(t.hover).border_color(t.accent).text_color(t.foreground))
          .on_click(() => deps.onOpenMachines())
          .child('전체 머신')
      ))
      .child(reloadBtn('cfg-mm-reload', Boolean(view.machinesLoading), t, (_e, nextCx) => ensureMachineMetricsLoaded(view, nextCx, deps, true), 'mo 상태 새로고침')))
    .when(Boolean(block), (e) => e.child(block))
    .when(!block && Boolean(view.machinesLoading), (e) => e.child(
      h_flex().py(4).gap(6).items_center().child(uiSpinner(11, t.accent)).child(div().text_size(10).text_color(t.muted).child('mo status 조회 중…'))
    ))
    .when(!block && !view.machinesLoading, (e) => e.child(
      div().text_size(10).text_color(sem.subtleText).child('새로고침을 눌러 현재 머신의 mo 상태를 불러오세요.')
    ));
};
