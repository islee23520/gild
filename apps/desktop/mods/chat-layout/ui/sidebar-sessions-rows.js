import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { archiveKeyForFleetSession, formatFleetSessionTime } from '../lib/fleet-sessions.js';
import { alpha } from '../lib/format.js';
import { dot, uiIcon, uiSpinner } from './primitives.js';
import { iconBtn } from './sidebar-projects.js';

const PROV_LABELS = { agy: 'AGY', codex: 'CDX', claude: 'CLD', omo: 'OMO', opencode: 'OPC' };
export const providerLabel = (prov) => PROV_LABELS[prov] || String(prov || '').toUpperCase().slice(0, 3);
export const providerTone = (prov, t, sem) => {
  if (prov === 'agy') return t.accent;
  if (prov === 'codex') return sem.done;
  if (prov === 'claude') return sem.working;
  if (prov === 'omo') return sem.laneColors?.[2] || t.accent;
  return sem.laneColors?.[3] || sem.info;
};

const checkGlyph = (checked, indeterminate, t) =>
  h_flex().size(14).rounded(3.5).flex_shrink(0).items_center().justify_center()
    .bg(checked || indeterminate ? t.accent : '#00000000')
    .border(1).border_color(checked || indeterminate ? t.accent : alpha(t.muted, 0.55))
    .when(checked || indeterminate, (e) => e.child(uiIcon(checked ? 'check' : 'minus', 9, t.background)));

export const renderFleetGroupHeader = ({
  id, iconName, label, liveCount, totalCount, folded, indent = 0, selectMode = false,
  allSelected = false, someSelected = false, t, sem, onToggleFold, onToggleGroupSelect,
}) => {
  const stop = (_e, ncx) => ncx.stop_propagation();
  return h_flex().id(id).h(24).pl(10 + indent).pr(10).gap(5).items_center().min_w(0).overflow_hidden().cursor_pointer()
    .rounded(5).mx(4)
    .hover((h) => h.bg(alpha(t.foreground, 0.04)))
    .on_click(onToggleFold)
    .when(selectMode, (e) => e.child(
      h_flex().id(`${id}-chk`).tooltip(allSelected ? '그룹 선택 해제' : '그룹 전체 선택').p(2).rounded(4).cursor_pointer()
        .on_mouse_down('left', stop).on_mouse_up('left', stop)
        .on_click((_ev, ncx) => { ncx.stop_propagation(); onToggleGroupSelect(ncx); })
        .child(checkGlyph(allSelected, someSelected && !allSelected, t)),
    ))
    .child(uiIcon(folded ? 'chevron-right' : 'chevron-down', 9.5, t.dim))
    .child(uiIcon(iconName, 10.5, indent > 0 ? t.dim : t.muted))
    .child(div().flex_1().min_w(0).truncate().text_size(indent > 0 ? 10 : 10.5)
      .font_semibold().text_color(indent > 0 ? t.muted : t.foreground).child(label))
    .when(liveCount > 0, (e) => e.child(
      h_flex().h(15).px(4).gap(2.5).rounded(99).flex_shrink(0).items_center()
        .bg(alpha(sem.done, 0.14))
        .child(div().size(4.5).rounded(99).bg(sem.done))
        .child(div().text_size(8.5).font_semibold().text_color(sem.done).child(`${liveCount}`)),
    ))
    .child(div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(`${totalCount}`));
};

export const renderFleetSessionRow = ({
  s, idx, st, t, sem, activeAddr, now, selectMode, selectedSet,
  showMachine = true, showFolder = true, indent = 0, onToggleSelect, onOpen, onArchive,
}) => {
  const archKey = archiveKeyForFleetSession(s);
  const checked = Boolean(selectMode && archKey && selectedSet.has(archKey));
  const isSel = Boolean(s.isLive && s.liveAddress && s.liveAddress === activeAddr);
  const isResuming = st.resumingKey === s.key;
  const provTone = providerTone(s.provider, t, sem);
  const metaParts = [];
  if (showMachine && s.machineLabel) metaParts.push(s.machineLabel);
  if (showFolder && s.folder) metaParts.push(`#${s.folder}`);
  if (s.isLive && s.liveAddress) metaParts.push(s.liveAddress);
  const metaText = metaParts.join(' · ');
  const timeText = formatFleetSessionTime(s.time, now);
  const tip = `${s.title}\n${s.machineLabel} · ${s.cwd || s.id}\n${selectMode ? '클릭해 다중 선택/해제' : (s.isLive ? '실행 중 (클릭해 바로 이동)' : '종료됨 (클릭해 워크스페이스 이어가기)')}`;

  return h_flex().id(`sb-sess-row-${idx}`).tooltip(tip).ml(6 + indent).mr(6).px(8).py(6).gap(6).items_center().min_w(0).overflow_hidden().rounded(9).cursor_pointer()
    .bg(checked ? alpha(t.accent, 0.12) : (isSel ? alpha(t.foreground, sem.dark ? 0.1 : 0.07) : '#00000000'))
    .hover((h) => h.bg(checked ? alpha(t.accent, 0.16) : (isSel ? alpha(t.foreground, sem.dark ? 0.1 : 0.07) : alpha(t.foreground, 0.05))))
    .on_click((_e, ncx) => { if (selectMode) onToggleSelect(archKey, ncx); else onOpen(s, ncx); })
    .when(selectMode, (e) => e.child(checkGlyph(checked, false, t)))
    .child(h_flex().h(17).px(4).rounded(4).flex_shrink(0).items_center().justify_center()
      .bg(alpha(provTone, 0.14)).border(1).border_color(alpha(provTone, 0.35))
      .text_size(8.5).font_semibold().text_color(provTone)
      .child(providerLabel(s.provider)))
    .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(0.5)
      .child(div().w_full().min_w(0).truncate().text_size(11.5).font_medium().text_color(isSel || s.isLive ? t.foreground : t.muted).child(s.title))
      .when(Boolean(metaText), (e) => e.child(div().w_full().min_w(0).truncate().text_size(9.5).text_color(t.dim).child(metaText))))
    .child(isResuming
      ? uiSpinner(11, t.accent)
      : (s.isLive
        ? h_flex().h(16).px(4).gap(2.5).rounded(4).flex_shrink(0).items_center()
            .bg(alpha(sem.done, 0.14)).border(1).border_color(alpha(sem.done, 0.4))
            .child(dot(s.liveStatus || 'done', t, 5))
            .child(div().text_size(8.5).font_semibold().text_color(sem.done).child('LIVE'))
        : div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(timeText || '—')))
    .when(!selectMode, (e) => e.child(iconBtn(`sb-sess-arch-${idx}`, 'eye-off', t, (ncx) => onArchive(s, ncx), t.dim, '보관함으로 이동')));
};

export const renderFleetArchivedRow = ({ s, idx, t, sem, selectMode, selectedSet, onToggleSelect, onRestore }) => {
  const archKey = archiveKeyForFleetSession(s);
  const checked = Boolean(selectMode && archKey && selectedSet.has(archKey));
  const provTone = providerTone(s.provider, t, sem);
  const metaText = [s.machineLabel, s.folder ? `#${s.folder}` : ''].filter(Boolean).join(' · ');
  const stop = (_e, ncx) => ncx.stop_propagation();
  return h_flex().id(`sb-sess-arch-row-${idx}`).mx(6).px(8).py(5).gap(6).items_center().min_w(0).overflow_hidden().rounded(6)
    .bg(checked ? alpha(t.accent, 0.12) : '#00000000')
    .hover((h) => h.bg(checked ? alpha(t.accent, 0.16) : alpha(t.foreground, 0.04)))
    .when(selectMode, (e) => e.cursor_pointer().on_click((_ev, ncx) => onToggleSelect(archKey, ncx)).child(checkGlyph(checked, false, t)))
    .child(h_flex().h(16).px(3.5).rounded(4).flex_shrink(0).items_center().justify_center()
      .bg(alpha(provTone, 0.09)).border(1).border_color(alpha(provTone, 0.25))
      .text_size(8).font_semibold().text_color(t.dim)
      .child(providerLabel(s.provider)))
    .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(0.5)
      .child(div().w_full().min_w(0).truncate().text_size(11).text_color(t.dim).child(s.title))
      .when(Boolean(metaText), (e) => e.child(div().w_full().min_w(0).truncate().text_size(9).text_color(t.dim).child(metaText))))
    .when(!selectMode, (e) => e.child(
      h_flex().id(`sb-sess-restore-${idx}`).tooltip('세션 목록으로 복원').h(20).px(6).gap(3).rounded(4).flex_shrink(0).items_center().cursor_pointer()
        .bg(alpha(t.foreground, 0.06)).border(1).border_color(alpha(t.border, 0.6))
        .text_size(9.5).font_medium().text_color(t.muted)
        .hover((h) => h.bg(alpha(t.accent, 0.16)).border_color(alpha(t.accent, 0.45)).text_color(t.foreground))
        .on_mouse_down('left', stop).on_mouse_up('left', stop)
        .on_click((_ev, ncx) => { ncx.stop_propagation(); onRestore(s, ncx); })
        .child(uiIcon('rotate', 9.5, t.muted))
        .child('복원'),
    ));
};

const GROUP_TABS = [
  { id: 'machine', label: '머신별' },
  { id: 'workspace', label: '워크스페이스' },
  { id: 'recent', label: '최근' },
];

export const renderFleetGroupModeBar = ({ groupBy, t, onChange }) =>
  h_flex().id('sb-sess-group-bar').mx(8).p(2).gap(2).rounded(7).bg(alpha(t.foreground, 0.04))
    .children(GROUP_TABS.map((tab) => {
      const on = groupBy === tab.id;
      return h_flex().id(`sb-sess-grp-${tab.id}`).flex_1().h(20).rounded(5).items_center().justify_center().cursor_pointer()
        .bg(on ? t.surface : '#00000000')
        .text_size(9.5).font_semibold().text_color(on ? t.foreground : t.dim)
        .hover((h) => h.text_color(t.foreground))
        .on_click((_ev, ncx) => onChange(tab.id, ncx))
        .child(tab.label);
    }));

export const renderFleetBatchBar = ({
  selActiveCount, selArchivedCount, activeCount, t, sem, onToggleAll, onArchiveBatch, onRestoreBatch,
}) =>
  h_flex().id('sb-sess-batch-bar').mx(8).mt(2).px(8).py(5).gap(5).items_center().rounded(7)
    .bg(alpha(t.accent, 0.1)).border(1).border_color(alpha(t.accent, 0.35))
    .child(div().flex_1().min_w(0).truncate().text_size(10).font_semibold().text_color(t.foreground)
      .child(`${selActiveCount + selArchivedCount}개 선택`))
    .child(h_flex().id('sb-sess-sel-all').h(20).px(6).rounded(4).items_center().cursor_pointer()
      .bg(alpha(t.foreground, 0.07)).text_size(9.5).text_color(t.muted)
      .hover((h) => h.bg(alpha(t.foreground, 0.12)).text_color(t.foreground))
      .on_click((_ev, ncx) => onToggleAll(ncx))
      .child(selActiveCount === activeCount && activeCount > 0 ? '해제' : '전체'))
    .when(selActiveCount > 0, (x) => x.child(
      h_flex().id('sb-sess-batch-archive').h(20).px(7).gap(3).rounded(4).items_center().cursor_pointer()
        .bg(t.accent).text_size(9.5).font_semibold().text_color(t.background)
        .on_click((_ev, ncx) => onArchiveBatch(ncx))
        .child(`보관 (${selActiveCount})`),
    ))
    .when(selArchivedCount > 0, (x) => x.child(
      h_flex().id('sb-sess-batch-restore').h(20).px(7).gap(3).rounded(4).items_center().cursor_pointer()
        .bg(sem.done).text_size(9.5).font_semibold().text_color(t.background)
        .on_click((_ev, ncx) => onRestoreBatch(ncx))
        .child(`복원 (${selArchivedCount})`),
    ));
