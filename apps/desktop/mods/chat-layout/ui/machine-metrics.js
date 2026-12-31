import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, window as appWindow } from 'herdr';
import { alpha, semanticTokens } from '../lib/format.js';
import { formatBytes, formatDiskLabel } from '../lib/machines-status.js';
import { encodeRemotePyBootstrap } from '../lib/py-transport.js';
import { badge, reloadBtn, uiIcon, uiSpinner } from './primitives.js';

const clampPct = (v) => Math.max(0, Math.min(100, Number(v) || 0));
const gaugeTone = (pct, t, sem) => (pct >= 85 ? sem.blocked : (pct >= 70 ? sem.working : t.accent));
const healthTone = (score, sem) => (score >= 80 ? sem.done : (score >= 60 ? sem.working : sem.blocked));

const metricBar = (label, pct, detail, t, sem, barW = 54, sub = '') => {
  const p = clampPct(pct);
  const tone = gaugeTone(p, t, sem);
  const fillW = Math.max(2, Math.round((p / 100) * barW));
  return v_flex().flex_1().min_w(0).gap(2)
    .child(h_flex().w_full().min_w(0).gap(4).items_center()
      .child(div().text_size(9.5).font_semibold().text_color(t.muted).child(label))
      .child(div().flex_1().min_w(0).truncate().text_size(9).text_color(t.dim).child(detail))
      .child(div().flex_shrink(0).text_size(9.5).font_semibold().text_color(tone).child(`${Math.round(p)}%`)))
    .child(div().w(barW).h(4).rounded(99).overflow_hidden().bg(alpha(t.foreground, 0.08))
      .child(div().w(fillW).h(4).rounded(99).bg(tone)))
    .when(Boolean(sub), (e) => e.child(div().w_full().min_w(0).truncate().text_size(8.5).text_color(t.dim).child(sub)));
};

const renderDiskRow = (disk, idx, idPrefix, t, sem, compact) => {
  const p = clampPct(disk.usedPct ?? disk.used_percent);
  const tone = gaugeTone(p, t, sem);
  const barW = compact ? 52 : 76;
  const fillW = Math.max(2, Math.round((p / 100) * barW));
  const used = Number(disk.used) || 0;
  const total = Number(disk.total) || 0;
  const tag = [disk.external ? '외장' : '', disk.fstype ? String(disk.fstype).toUpperCase() : ''].filter(Boolean).join('·');
  return h_flex().id(`${idPrefix}-dk-${idx}`).w_full().min_w(0).gap(6).items_center()
    .child(div().w(compact ? 68 : 96).flex_shrink(0).truncate().text_size(9.5).font_semibold().text_color(t.foreground).child(formatDiskLabel(disk)))
    .when(Boolean(tag && !compact), (e) => e.child(
      div().flex_shrink(0).px(4).py(1).rounded(3).bg(t.surface).border(1).border_color(alpha(t.border, 0.6))
        .text_size(8.5).text_color(disk.external ? t.accent : t.dim).child(tag)
    ))
    .child(div().w(barW).h(4).flex_shrink(0).rounded(99).overflow_hidden().bg(alpha(t.foreground, 0.08))
      .child(div().w(fillW).h(4).rounded(99).bg(tone)))
    .child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(t.dim).child(total > 0 ? `${formatBytes(used)} / ${formatBytes(total)}` : ''))
    .child(div().flex_shrink(0).text_size(9.5).font_semibold().text_color(tone).child(`${Math.round(p)}%`));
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
  const swapTotal = Number(metrics.swapTotal) || 0;
  const swapUsed = Number(metrics.swapUsed) || 0;
  const swapPct = swapTotal > 0 ? (swapUsed / swapTotal) * 100 : 0;
  const th = metrics.thermal && typeof metrics.thermal === 'object' ? metrics.thermal : {};
  const gpus = Array.isArray(metrics.gpu) ? metrics.gpu : [];
  const gpuLabel = gpus.length
    ? gpus.map((g) => `${String(g.name || '').replace(/^kHW_|Item$/g, '')}${g.cores > 0 ? ` ${g.cores}c` : ''}${g.usage >= 0 ? ` ${Math.round(g.usage)}%` : ''}`).filter(Boolean).join(' · ')
    : '';
  const cpuDetail = [metrics.cores > 0 ? `${metrics.cores}c` : '', th.cpuTemp > 0 ? `${Math.round(th.cpuTemp)}°C` : ''].filter(Boolean).join(' ');
  const disks = Array.isArray(metrics.disks) && metrics.disks.length
    ? metrics.disks
    : (metrics.diskTotal > 0 ? [{ mount: '/', used: metrics.diskUsed, total: metrics.diskTotal, usedPct: metrics.diskPct }] : []);
  const netRx = Number(metrics.netRxMbs) || 0;
  const netTx = Number(metrics.netTxMbs) || 0;
  const dRead = Number(metrics.diskReadMbs) || 0;
  const dWrite = Number(metrics.diskWriteMbs) || 0;
  const hwLine = [metrics.cpuModel || metrics.model || '', gpuLabel].filter(Boolean).join(' · ');
  const metaParts = [
    metrics.uptime ? `가동 ${metrics.uptime}` : '',
    loadStr,
    metrics.memPressure && metrics.memPressure !== 'normal' ? `압박 ${metrics.memPressure}` : '',
    metrics.memCached > 0 && !compact ? `캐시 ${formatBytes(metrics.memCached)}` : '',
    th.fanRpm > 0 ? `팬 ${th.fanRpm}RPM` : '',
    th.sysPowerW > 0 ? `${th.sysPowerW.toFixed(1)}W` : '',
    metrics.batteryPct != null ? `배터리 ${Math.round(metrics.batteryPct)}%${metrics.batteryCharging ? '⚡' : ''}${th.batTemp > 0 ? ` ${th.batTemp.toFixed(0)}°C` : ''}` : '',
    (netRx > 0 || netTx > 0) ? `네트워크 ↓${netRx.toFixed(2)} ↑${netTx.toFixed(2)} MB/s` : '',
    (dRead > 0 || dWrite > 0) ? `디스크IO R${dRead.toFixed(1)}/W${dWrite.toFixed(1)} MB/s` : '',
    metrics.procs > 0 ? `프로세스 ${metrics.procs}${metrics.zombies > 0 ? ` (좀비 ${metrics.zombies})` : ''}` : '',
    metrics.tailscaleIp ? `TS ${metrics.tailscaleIp}` : (metrics.ip ? `IP ${metrics.ip}` : ''),
  ].filter(Boolean);
  const procs = Array.isArray(metrics.topProcs) ? metrics.topProcs.slice(0, compact ? 3 : 5) : [];
  const barW = compact ? 48 : 74;

  return v_flex().id(idPrefix).w_full().min_w(0).p(8).gap(6).rounded(7)
    .bg(t.raised).border(1).border_color(alpha(t.border, 0.75))
    .child(h_flex().w_full().min_w(0).gap(6).items_center().flex_wrap()
      .child(badge(srcLabel, t, metrics.source === 'mo'))
      .when(score > 0, (e) => e.child(
        h_flex().h(18).px(6).rounded(99).items_center().bg(alpha(hTone, 0.14)).border(1).border_color(alpha(hTone, 0.4))
          .text_size(9.5).font_semibold().text_color(hTone)
          .child(`${score}${metrics.healthMsg ? ` · ${String(metrics.healthMsg).split(':')[0]}` : ''}`)
      ))
      .when(Boolean(hwLine), (e) => e.child(div().flex_1().min_w(0).truncate().text_size(9.5).font_medium().text_color(t.muted).child(hwLine)))
      .when(Boolean(metrics.os), (e) => e.child(div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(metrics.os))))
    .child(h_flex().w_full().min_w(0).gap(8)
      .child(metricBar('CPU', metrics.cpuPct, cpuDetail, t, sem, barW))
      .child(metricBar('RAM', metrics.memPct, memDetail, t, sem, barW))
      .when(swapTotal > 0, (e) => e.child(metricBar('SWAP', swapPct, `${formatBytes(swapUsed)}/${formatBytes(swapTotal)}`, t, sem, barW)))
      .when(swapTotal <= 0 && disks.length === 1, (e) => e.child(metricBar('DISK', disks[0].usedPct, `${formatBytes(disks[0].used)}/${formatBytes(disks[0].total)}`, t, sem, barW))))
    .when(disks.length > 1 || (swapTotal > 0 && disks.length > 0), (e) => e.child(
      v_flex().w_full().min_w(0).p(6).gap(4).rounded(6).bg(t.surface).border(1).border_color(alpha(t.border, 0.55))
        .child(div().text_size(9).font_semibold().text_color(t.muted).child(`저장 공간 (${disks.length})`))
        .children(disks.map((dk, i) => renderDiskRow(dk, i, idPrefix, t, sem, compact)))
    ))
    .when(metaParts.length > 0, (e) => e.child(
      div().w_full().min_w(0).text_size(9.5).text_color(t.dim).child(metaParts.join(' · '))
    ))
    .when(procs.length > 0, (e) => e.child(
      h_flex().w_full().min_w(0).gap(4).flex_wrap()
        .children(procs.map((p, i) =>
          h_flex().id(`${idPrefix}-p-${i}`).px(5).py(1).rounded(4).bg(t.surface).border(1).border_color(alpha(t.border, 0.6))
            .gap(4).items_center()
            .child(div().text_size(9).font_medium().text_color(t.foreground).child(String(p.name || '')))
            .child(div().text_size(9).text_color(t.dim).child(`${Number(p.cpu || 0).toFixed(0)}%${Number(p.mem || 0) >= 1 ? ` · ${Number(p.mem).toFixed(0)}%M` : ''}`))
        ))
    ));
};

export const resolveMachinesProbePath = (homeFn = appHome) => {
  const base = String(typeof homeFn === 'function' ? homeFn() : (homeFn || '')).replace(/[\\/]+$/, '');
  return base ? `${base}/mods/chat-layout/providers/machines_probe.py` : 'mods/chat-layout/providers/machines_probe.py';
};

export const runMachinesProbe = async ({ view, absPath, exec, readTextFile, platform = '', timeout = 25000 }) => {
  const plat = String(platform || appWindow?.()?.platform || '').toLowerCase();
  const isWin = plat === 'windows' || /^[A-Za-z]:[\\/]/.test(String(absPath || ''));
  const bins = isWin ? [['python', []], ['py', ['-3']], ['python3', []]] : [['python3', []], ['python', []]];
  const opts = { timeout };
  let lastRes = null;
  const tryRun = async (tailArgs) => {
    for (const [bin, pre] of bins) {
      const res = await exec(bin, [...pre, '-B', '-X', 'utf8', ...tailArgs], opts).catch(() => null);
      if (res) lastRes = res;
      const out = String(res?.stdout || '').trim();
      if (res && res.code === 0 && out.startsWith('{')) return { res, out };
    }
    return null;
  };
  if (absPath) {
    const hit = await tryRun([absPath]);
    if (hit) return hit;
  }
  let script = view?._machinesProbeSrc || '';
  if (!script && readTextFile && absPath) {
    script = await readTextFile(absPath).catch(() => '');
    if (script && view) view._machinesProbeSrc = script;
  }
  if (script) {
    const hit = await tryRun(['-c', encodeRemotePyBootstrap(script)]);
    if (hit) return hit;
  }
  return { res: lastRes, out: String(lastRes?.stdout || '').trim() };
};

export const ensureMachineMetricsLoaded = (view, cx, { exec, checking, readTextFile, appHome: homeFn = appHome }, force = false) => {
  if (checking?.() || !exec || !cx) return;
  const age = Date.now() - (Number(view._machinesProbeAt) || 0);
  if (!force && (view.machinesLoading || (view._machinesProbeAt && age < 25000))) return;
  view.machinesLoading = true;
  view._machinesProbeAt = Date.now();
  const absPath = resolveMachinesProbePath(homeFn);
  cx.spawn(async (nextCx) => {
    try {
      const { out } = await runMachinesProbe({ view, absPath, exec, readTextFile, timeout: 25000 });
      const parsed = out ? JSON.parse(out) : null;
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
