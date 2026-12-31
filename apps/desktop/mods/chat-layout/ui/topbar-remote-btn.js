import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, checking, closeOverlay, exec, machines, notify, openOverlay, readTextFile, shared, window as appWindow } from 'herdr';
import { FEED_MAIN_VIEW_KEY, INSPECTOR_DATA_KEY } from '../lib/channels.js';
import { alpha } from '../lib/format.js';
import { triggerRemoteViewSetup } from '../lib/remote-view.js';
import { openMainRemoteView } from './feed-main-panel.js';
import { openMachinesOverlay } from './machines-page.js';
import { badge, dot, uiIcon } from './primitives.js';

export const buildRemoteMachineRows = (herdrMachines = [], activeMachine = null) => {
  const seen = new Set();
  const rows = [];
  for (const m of Array.isArray(herdrMachines) ? herdrMachines : []) {
    const raw = typeof m?.name === 'string' && m.name.trim() ? m.name.trim() : '';
    if (!raw || raw === '__local__' || raw === 'local' || seen.has(raw)) continue;
    seen.add(raw);
    const online = m?.layout === 'ready' || m?.layout === 'loading';
    rows.push({
      name: raw,
      label: raw,
      isLocal: false,
      online,
      isActive: Boolean(activeMachine && raw === activeMachine),
    });
  }
  const rank = (r) => (r.isActive ? 0 : (r.online ? 1 : 2));
  return rows.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
};

export const renderTopRemoteBtn = ({ t, own, compactTop, insp, inspMachine = undefined, rvOpen: rvOpenProp = undefined }) => {
  const rvOpen = typeof rvOpenProp === 'boolean' ? rvOpenProp : shared(FEED_MAIN_VIEW_KEY)?.kind === 'remote-view';
  const openPicker = (_e, cx) => {
    cx.stop_propagation();
    openOverlay({ mod: 'chat-layout', props: { role: 'switcher', tab: 'remote' }, kind: 'popup', width: 336, height: 390 });
  };
  const quickJump = (_e, cx) => {
    cx.stop_propagation();
    const rows = buildRemoteMachineRows(machines(), inspMachine ?? insp?.machine ?? null);
    const target = rows.find((r) => !r.isLocal && r.online) || rows[0];
    if (!target) return;
    openMainRemoteView({ machine: target.name, label: target.label });
    cx.notify();
  };
  return h_flex().id('top-remote-view-btn')
    .tooltip('원격 화면 빠른 연결 (좌클릭: 머신 선택 · 우클릭: 메인 패널로 즉시 열기)')
    .h(24).px(compactTop ? 6 : 8).gap(4).flex_shrink(0).items_center().justify_center().rounded(6).cursor_pointer()
    .bg(rvOpen ? alpha(t.accent, 0.16) : t.surface)
    .border(1).border_color(rvOpen ? t.accent : alpha(t.border, 0.85))
    .text_size(11).font_medium().text_color(rvOpen ? t.accent : t.foreground)
    .hover((st) => st.bg(rvOpen ? alpha(t.accent, 0.24) : t.hover).border_color(t.accent))
    .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
    .on_mouse_down('right', quickJump)
    .on_click(openPicker)
    .child(uiIcon('eye', 12, rvOpen ? t.accent : t.muted))
    .when(!compactTop, (e) => e.child('원격 화면'));
};

export const renderTopRemotePicker = ({ view, t, overlayId }) => {
  const insp = shared(INSPECTOR_DATA_KEY);
  const mv = shared(FEED_MAIN_VIEW_KEY);
  const activeRv = mv?.kind === 'remote-view' ? (mv.machine || '') : '';
  const rows = buildRemoteMachineRows(machines(), insp?.machine || null);

  return v_flex().id('top-rv-picker').size_full().bg(t.popover).text_color(t.foreground).border(1).border_color(t.border).overflow_hidden()
    .on_key_down((e, cx) => {
      if (String(e.key || '').toLowerCase() === 'escape') {
        if (overlayId) closeOverlay(overlayId);
        cx.stop_propagation();
      }
    })
    .child(
      h_flex().px(12).py(9).gap(8).items_center().border_b(1).border_color(t.border)
        .child(uiIcon('eye', 13, t.accent))
        .child(div().flex_1().text_size(12.5).font_semibold().child('원격 화면 빠른 연결'))
        .child(
          h_flex().id('top-rv-close').size(24).rounded(6).items_center().justify_center().cursor_pointer()
            .hover((st) => st.bg(t.hover))
            .on_click(() => { if (overlayId) closeOverlay(overlayId); })
            .child(uiIcon('x', 12, t.muted))
        )
    )
    .child(
      v_flex().id('top-rv-list').flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(5)
        .when(rows.length === 0, (e) => e.child(
          div().p(14).text_size(11.5).text_color(t.dim).child('연결된 원격 머신이 없습니다.')
        ))
        .children(rows.map((row) => {
          const key = row.name;
          const isCurrent = activeRv === key;
          return h_flex().id(`top-rv-row-${key}`).h(38).px(9).gap(7).items_center().rounded(7).cursor_pointer()
            .bg(isCurrent ? t.selected : t.surface)
            .border(1).border_color(isCurrent ? t.accent : alpha(t.border, 0.8))
            .hover((st) => st.bg(isCurrent ? t.selected : t.hover).border_color(t.accent))
            .on_click((_ev, cx) => {
              if (overlayId) closeOverlay(overlayId);
              openMainRemoteView({ machine: row.name, label: row.label });
              cx.notify();
            })
            .child(dot(row.online ? 'done' : 'idle', t))
            .child(
              v_flex().flex_1().min_w(0).gap(1)
                .child(div().truncate().text_size(12).font_semibold().text_color(row.online ? t.foreground : t.muted).child(row.label))
                .child(div().text_size(9.5).text_color(t.dim).child(
                  row.isActive ? '현재 세션 머신 · 메인 패널 60fps 직결' : (row.online ? '온라인 · 클릭해 메인 패널에서 열기' : '오프라인')
                ))
            )
            .when(isCurrent, (e) => e.child(badge('열림', t, true)))
            .when(!isCurrent && row.online, (e) => e.child(
              h_flex().h(22).px(7).gap(3).rounded(5).flex_shrink(0).items_center()
                .bg(alpha(t.accent, 0.14)).border(1).border_color(alpha(t.accent, 0.5))
                .text_size(10).font_semibold().text_color(t.accent)
                .child(uiIcon('eye', 10, t.accent))
                .child('열기')
            ));
        }))
    )
    .child(
      h_flex().px(10).py(8).gap(6).items_center().border_t(1).border_color(t.border)
        .when((appWindow()?.platform || '') === 'macos', (x) => x.child(
          h_flex().id('top-rv-perms').tooltip('이 Mac의 macOS 버전을 자동 감지해 다음 필수 권한 창을 바로 엽니다')
            .h(28).px(9).gap(4).rounded(6).flex_shrink(0).items_center().justify_center().cursor_pointer()
            .bg(alpha(t.accent, 0.14)).border(1).border_color(alpha(t.accent, 0.5)).text_size(11).font_semibold().text_color(t.accent)
            .hover((st) => st.bg(alpha(t.accent, 0.24)).border_color(t.accent))
            .on_click((_ev, cx) => {
              if (checking()) return;
              if (overlayId) closeOverlay(overlayId);
              cx.spawn(async () => {
                const r = await triggerRemoteViewSetup({ exec, readTextFile, appHomePath: appHome(), machine: null, action: 'trigger-os-permissions', scope: 'all', triggerOs: true });
                notify?.({ title: '원격 권한 설정', body: String(r?.message || r?.error || 'macOS 버전에 맞는 시스템 권한 창을 열었습니다.'), level: r?.ok ? 'info' : 'error' });
              });
            })
            .child(uiIcon('wrench', 11.5, t.accent))
            .child('권한 열기')
        ))
        .child(
          h_flex().id('top-rv-machines').flex_1().h(28).px(8).gap(5).rounded(6).items_center().justify_center().cursor_pointer()
            .bg(t.surface).border(1).border_color(t.border).text_size(11).font_medium().text_color(t.muted)
            .hover((st) => st.bg(t.hover).text_color(t.foreground).border_color(t.accent))
            .on_click((_ev, cx) => {
              if (overlayId) closeOverlay(overlayId);
              openMachinesOverlay();
              cx.notify();
            })
            .child(uiIcon('globe', 11.5, t.muted))
            .child('머신 관리')
        )
    );
};
