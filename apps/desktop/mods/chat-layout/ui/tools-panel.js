import { div } from 'gpui-kit';
import { Input, h_flex, v_flex } from 'gpui-base';
import { hc, notify, run, setShared, shared } from 'herdr';
import { TARGET_KEY, markExplicitTarget } from '../lib/channels.js';
import { emitFeedPulse } from '../lib/feed-sync.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { setGlobalViewMode } from '../lib/settings-store.js';
import { TOOL_QUICK_KEYS, TOOL_TARGET_KEY, refreshToolScreen, sendToolCommand, sendToolKey } from '../lib/workspace-tools.js';
import { uiIcon, uiSpinner } from './primitives.js';

export const openToolInFullTerminal = (tool, view, cx) => {
  if (!tool?.address) return;
  setGlobalViewMode('terminal');
  setShared(TARGET_KEY, tool.address);
  markExplicitTarget(tool.address, setShared);
  if (tool.spaceId) run('space.select', { id: tool.spaceId });
  if (tool.paneId) run('pane.focus', { terminal: tool.address });
  else run('terminal.peek', { terminal: tool.address });
  run('layout.hide', { id: 'feed' });
  run('layout.show', { id: 'thread' });
  emitFeedPulse(tool.address, { focus: true });
  cx?.notify?.();
};

export const renderWorkspaceToolsPanel = (view, tools = [], t, query = '', cx = null, { nativeTerminalMounted = false } = {}) => {
  const sem = semanticTokens(t);
  const q = String(query || '').trim().toLowerCase();
  const filtered = q
    ? tools.filter((it) => `${it.workspaceName} ${it.programName} ${it.title} ${it.address} ${it.machineLabel}`.toLowerCase().includes(q))
    : tools;

  if (filtered.length === 0) {
    return v_flex().w_full().p(14).gap(6)
      .child(h_flex().gap(6).items_center()
        .child(uiIcon('terminal', 13, t.dim))
        .child(div().text_size(12).font_semibold().text_color(t.muted).child(q ? '일치하는 도구가 없습니다.' : '현재 워크스페이스에 열린 도구가 없습니다.')))
      .child(div().text_size(11).text_color(t.dim).child('이 워크스페이스 소속 비에이전트 터미널(mo, zsh 등)만 표시되며 네이티브 터미널로 바로 렌더됩니다.'));
  }

  const wantedAddr = String(shared(TOOL_TARGET_KEY) || view.toolSelectedAddr || '').trim();
  const selected = filtered.find((it) => it.address === wantedAddr) || filtered[0];
  view.toolSelectedAddr = selected.address;

  if (nativeTerminalMounted) {
    return v_flex().w_full().min_w(0).px(8).py(6).gap(6)
      .child(h_flex().w_full().min_w(0).gap(5).items_center()
        .child(h_flex().id('rs-tools-pills').flex_1().min_w(0).overflow_x_scroll().gap(4).items_center()
          .children(filtered.slice(0, 12).map((it, idx) => {
            const on = it.address === selected.address;
            return h_flex().id(`rs-tool-row-${idx}`).h(24).px(8).gap(5).flex_shrink(0).items_center().rounded(6).cursor_pointer()
              .bg(on ? alpha(t.foreground, 0.12) : t.surface).border(1).border_color(on ? t.accent : alpha(t.border, 0.7))
              .hover((s) => s.bg(alpha(t.foreground, 0.14)))
              .on_click((_e, ncx) => {
                ncx.stop_propagation();
                view.toolSelectedAddr = it.address;
                setShared(TOOL_TARGET_KEY, it.address);
                ncx.notify();
              })
              .child(uiIcon('terminal', 11, on ? t.accent : t.muted))
              .child(div().text_size(11).font_semibold().text_color(on ? t.foreground : t.muted).child(it.programName))
              .child(div().text_size(9.5).text_color(t.dim).child(it.shortAddr));
          })))
        .child(h_flex().id('rs-tool-expand').tooltip('메인 전체 네이티브 터미널로 열기').h(24).px(7).gap(4).flex_shrink(0).rounded(5).items_center().cursor_pointer()
          .bg(alpha(t.foreground, 0.08)).text_size(10).font_semibold().text_color(t.foreground)
          .hover((s) => s.bg(alpha(t.foreground, 0.14)))
          .on_click((_e, ncx) => { ncx.stop_propagation(); openToolInFullTerminal(selected, view, ncx); })
          .child(uiIcon('maximize', 10, t.muted))
          .child('크게 보기')));
  }

  const screenState = view.toolScreens?.get?.(selected.address) || null;
  if (cx && (!screenState || (!screenState.loading && (Date.now() - (screenState.at || 0)) >= 2500))) {
    refreshToolScreen(view, selected.address, cx, { hc });
  }
  const lines = Array.isArray(screenState?.lines) ? screenState.lines : [];

  const toolRow = (it, idx) => {
    const on = it.address === selected.address;
    return h_flex().id(`rs-tool-row-${idx}`).w_full().min_w(0).px(8).py(6).gap(6).items_center().rounded(6).cursor_pointer()
      .bg(on ? alpha(t.foreground, 0.08) : '#00000000')
      .border_l(2).border_color(on ? t.accent : '#00000000')
      .hover((s) => s.bg(on ? alpha(t.foreground, 0.08) : t.hover))
      .on_click((_e, ncx) => {
        ncx.stop_propagation();
        view.toolSelectedAddr = it.address;
        setShared(TOOL_TARGET_KEY, it.address);
        refreshToolScreen(view, it.address, ncx, { hc, force: true });
        ncx.notify();
      })
      .child(uiIcon('terminal', 12, on ? t.accent : t.muted))
      .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(1)
        .child(h_flex().w_full().min_w(0).gap(6).items_center()
          .child(div().min_w(0).truncate().text_size(11.5).font_semibold().text_color(t.foreground).child(it.programName))
          .child(div().flex_shrink(0).text_size(10).text_color(it.isCurrentWorkspace ? t.accent : t.dim).child(`#${it.workspaceName}`)))
        .child(div().w_full().min_w(0).truncate().text_size(10).text_color(t.dim)
          .child([it.machineLabel, it.shortAddr, it.title && it.title !== it.programName ? it.title : it.folder].filter(Boolean).join(' · '))));
  };

  return v_flex().w_full().min_w(0).p(10).gap(8)
    .child(h_flex().w_full().min_w(0).gap(6).items_center()
      .child(div().text_size(10.5).font_semibold().text_color(t.muted).child(`워크스페이스 도구 · 터미널 (${filtered.length})`))
      .child(div().flex_1())
      .child(div().text_size(9.5).text_color(t.dim).child('에이전트 목록과 분리됨')))
    .child(v_flex().w_full().min_w(0).gap(4).children(filtered.slice(0, 12).map(toolRow)))
    .child(
      v_flex().w_full().min_w(0).rounded(8).overflow_hidden().bg(t.surface).border(1).border_color(alpha(t.border, 0.75))
        .child(h_flex().w_full().min_w(0).px(10).py(7).gap(6).items_center().bg(t.chrome).border_b(1).border_color(alpha(t.border, 0.6))
          .child(uiIcon('terminal', 12, t.accent))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_semibold().text_color(t.foreground)
            .child(`${selected.programName} · #${selected.workspaceName}`))
          .child(h_flex().id('rs-tool-refresh').tooltip('화면 새로고침').size(22).rounded(5).items_center().justify_center().cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, ncx) => { ncx.stop_propagation(); refreshToolScreen(view, selected.address, ncx, { hc, force: true }); })
            .child(screenState?.loading ? uiSpinner(10.5, t.accent) : uiIcon('rotate', 11, t.muted)))
          .child(h_flex().id('rs-tool-expand').tooltip('전체 네이티브 터미널로 열기').h(22).px(7).gap(4).rounded(5).items_center().cursor_pointer()
            .bg(alpha(t.foreground, 0.08)).text_size(10).font_semibold().text_color(t.foreground)
            .hover((s) => s.bg(alpha(t.foreground, 0.14)))
            .on_click((_e, ncx) => { ncx.stop_propagation(); openToolInFullTerminal(selected, view, ncx); })
            .child(uiIcon('maximize', 10, t.muted))
            .child('크게 보기')))
        .child(
          v_flex().id('rs-tool-screen').w_full().min_w(0).min_h(180).max_h(340).p(8).gap(1).overflow_y_scrollbar().bg(t.background)
            .when(Boolean(screenState?.error), (e) => e.child(div().text_size(10.5).text_color(sem.blocked).child(screenState.error)))
            .when(!screenState?.error && lines.length === 0, (e) => e.child(div().text_size(10.5).text_color(t.dim).child(screenState?.loading ? '화면 불러오는 중…' : '(출력 없음)')))
            .children(lines.map((ln, li) => div().id(`rs-tool-ln-${li}`).w_full().min_w(0).text_size(10.5).text_color(t.foreground).child(ln || ' ')))
        )
        .child(
          h_flex().w_full().min_w(0).px(8).py(6).gap(4).flex_wrap().items_center().border_t(1).border_color(alpha(t.border, 0.55))
            .children(TOOL_QUICK_KEYS.map(([label, keys], ki) =>
              h_flex().id(`rs-tool-key-${ki}`).h(22).px(6).rounded(5).items_center().justify_center().cursor_pointer()
                .bg(t.raised).border(1).border_color(alpha(t.border, 0.7))
                .text_size(9.5).font_medium().text_color(label === 'Ctrl+C' ? sem.blocked : t.foreground)
                .hover((s) => s.bg(t.hover).border_color(t.accent))
                .on_click((_e, ncx) => { ncx.stop_propagation(); sendToolKey(selected.address, keys, view, ncx, { hc, notify }); })
                .child(label),
            ))
        )
        .when(Boolean(view.toolCmdInput), (e) => e.child(
          h_flex().w_full().min_w(0).px(8).pb(8).gap(5).items_center()
            .child(h_flex().flex_1().min_w(0).h(26).px(8).items_center().rounded(6).bg(t.background).border(1).border_color(alpha(t.border, 0.7))
              .child(Input.new(view.toolCmdInput).flex_1().min_w(0).text_size(11).text_color(t.foreground).bg('#00000000')))
            .child(h_flex().id('rs-tool-send').h(26).px(8).rounded(6).items_center().justify_center().cursor_pointer()
              .bg(t.foreground).text_size(10.5).font_semibold().text_color(t.background)
              .hover((s) => s.opacity(0.88))
              .on_click((_ev, ncx) => {
                ncx.stop_propagation();
                const val = String(view.toolCmdInput?.value?.() || '').trim();
                if (!val) return;
                sendToolCommand(selected.address, val, view, ncx, { hc, notify, onDone: (ok) => { if (ok) view.toolCmdInput?.set_value?.(''); } });
              })
              .child('전송'))
        ))
    );
};
