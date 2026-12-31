import * as fs from 'fs/promises';
import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { exec } from 'herdr';
import { ensureFactoryAuditLoaded } from '../lib/factory-audit-client.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { badge, reloadBtn, uiIcon, withChild } from './primitives.js';

const STATION_META = [
  ['find', 'Find'],
  ['build', 'Build'],
  ['check', 'Check'],
  ['ship', 'Ship'],
];

const statusTone = (status, t, sem) => {
  if (status === 'pass') return { color: sem.done, icon: 'check' };
  if (status === 'problem') return { color: sem.blocked, icon: 'alert' };
  if (status === 'warn') return { color: sem.working, icon: 'circle-half' };
  if (status === 'ask') return { color: t.accent, icon: 'help' };
  return { color: t.dim, icon: 'circle' };
};

const renderMiniPaceChart = (pace, t, sem) => {
  const days = Array.isArray(pace?.days) ? pace.days : [];
  if (!pace?.available || days.length === 0) return null;
  const maxTotal = Math.max(1, ...days.map((d) => (Number(d.shipped) || 0) + (Number(d.repairs) || 0)));
  const maxBarH = 22;
  return v_flex().id('ov-factory-pace').pt(4).gap(3)
    .child(h_flex().items_center().gap(6).text_size(9).text_color(t.dim)
      .child(div().font_semibold().text_color(t.muted).child('14일 배포/수리'))
      .child(div().flex_1())
      .child(div().text_color(sem.done).child(`배포 ${pace.thisWeek?.shipped || 0}`))
      .child(div().text_color(sem.blocked).child(`수리 ${pace.thisWeek?.repairs || 0}`)))
    .child(h_flex().h(maxBarH + 2).w_full().gap(2).items_end()
      .children(days.map((d, i) => {
        const shipped = Number(d.shipped) || 0;
        const repairs = Number(d.repairs) || 0;
        const sum = shipped + repairs;
        const barH = sum > 0 ? Math.max(3, Math.round((sum / maxTotal) * maxBarH)) : 2;
        const repH = sum > 0 && repairs > 0 ? Math.max(1, Math.round((repairs / sum) * barH)) : 0;
        const shipH = Math.max(0, barH - repH);
        return v_flex().id(`ov-fac-bar-${i}`).flex_1().h(maxBarH + 2).justify_end().items_center()
          .tooltip(`${d.date}: 배포 ${shipped} / 수리 ${repairs}`)
          .when(sum === 0, (e) => e.child(div().w_full().h(2).rounded(1).bg(alpha(t.foreground, 0.08))))
          .when(sum > 0, (e) => e.child(
            v_flex().w_full().rounded(1).overflow_hidden()
              .when(repH > 0, (x) => x.child(div().w_full().h(repH).bg(sem.blocked)))
              .when(shipH > 0, (x) => x.child(div().w_full().h(shipH).bg(sem.done)))
          ));
      })));
};

export const renderOverviewFactoryCard = (view, insp, t, cx, searching = false) => {
  const sem = semanticTokens(t);
  if (cx && (insp?.cwd || insp?.folder)) {
    ensureFactoryAuditLoaded(view, insp, cx, false, { fs, exec });
  }
  const st = view.factoryAuditState;
  const data = st?.data || null;
  const open = Boolean(searching || view.factoryAuditOpen);
  const sum = data?.summary || null;
  const wfCount = data?.factory?.workflows?.length || 0;
  const scoreTone = !sum ? t.dim : (sum.problem > 0 ? sem.blocked : (sum.pass === sum.total ? sem.done : sem.working));

  return v_flex().id('ov-factory-card').w_full().min_w(0).overflow_hidden().px(12).py(9).gap(5)
    .border_b(1).border_color(alpha(t.border, 0.5))
    .child(
      h_flex().id('ov-factory-hdr').w_full().min_w(0).gap(5).items_center().cursor_pointer()
        .on_click((_ev, nextCx) => {
          nextCx?.stop_propagation?.();
          view.factoryAuditOpen = !view.factoryAuditOpen;
          nextCx?.notify?.();
        })
        .child(uiIcon(open ? 'chevron-down' : 'chevron-right', 11, t.dim))
        .child(uiIcon('shield', 11.5, scoreTone))
        .child(div().text_size(10.5).font_semibold().text_color(t.muted).child('Repo Health'))
        .when(Boolean(sum), (e) => e.child(
          h_flex().h(17).px(5).rounded(4).items_center().bg(alpha(scoreTone, 0.14)).border(1).border_color(alpha(scoreTone, 0.4))
            .text_size(9.5).font_semibold().text_color(scoreTone).child(`${sum.pass}/${sum.total}`)
        ))
        .when(wfCount > 0, (e) => e.child(badge(`wf ${wfCount}`, t, true)))
        .child(div().flex_1())
        .when(Boolean(st?.error) && !data, (e) => e.child(div().text_size(9.5).text_color(t.dim).truncate().child(st.error)))
        .child(reloadBtn('ov-factory-reload', Boolean(st?.loading), t, (_ev, nextCx) => {
          nextCx?.stop_propagation?.();
          ensureFactoryAuditLoaded(view, insp, nextCx, true, { fs, exec });
        }, 'Gild 저장소 헬스 다시 검사'))
    )
    .when(Boolean(data?.stations), (e) => e.child(
      h_flex().w_full().gap(4).items_center()
        .children(STATION_META.map(([key, label]) => {
          const s = data.stations[key] || { pass: 0, total: 0 };
          const ok = s.total > 0 && s.pass === s.total;
          const tone = ok ? sem.done : (s.pass > 0 ? sem.working : t.dim);
          return h_flex().id(`ov-fac-st-${key}`).flex_1().h(20).px(4).gap(3).rounded(5).items_center().justify_center()
            .bg(alpha(tone, 0.1)).border(1).border_color(alpha(tone, 0.3))
            .child(div().text_size(9).font_semibold().text_color(tone).child(label))
            .child(div().text_size(8.5).text_color(t.muted).child(`${s.pass}/${s.total}`));
        }))
    ))
    .when(open && Boolean(data), (e) => e.child(
      v_flex().w_full().gap(2)
        .children((data.rows || []).map((row) => {
          const meta = statusTone(row.status, t, sem);
          const evText = row.evidence?.file || row.evidence?.reason || '';
          return h_flex().id(`ov-fac-row-${row.id}`).px(6).py(3).gap(5).items_center().rounded(4)
            .bg(row.status === 'problem' ? alpha(sem.blocked, 0.1) : '#00000000')
            .child(uiIcon(meta.icon, 10, meta.color))
            .child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(row.status === 'pass' ? t.foreground : t.muted).child(row.title))
            .when(Boolean(evText), (x) => x.child(div().max_w(105).truncate().text_size(8.5).text_color(t.dim).child(evText)));
        }))
        .when(Boolean(data.deliveryPace?.available), (x) => withChild(x, renderMiniPaceChart(data.deliveryPace, t, sem)))
    ));
};
