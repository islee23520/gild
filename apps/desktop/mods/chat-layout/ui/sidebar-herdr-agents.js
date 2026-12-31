import * as fs from 'fs/promises';
import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, run, setShared, shared } from 'herdr';
import { TARGET_KEY } from '../lib/channels.js';
import { closeTabItem } from '../lib/composer-actions.js';
import { emitFeedPulse } from '../lib/feed-sync.js';
import { alpha, bareAddr, semanticTokens } from '../lib/format.js';
import { PERSONAS_KEY, PERSONAS_REV_KEY, resolveSessionPersona } from '../lib/personas.js';
import { PINNED_KEY, makeItemPin, savePins } from '../lib/pins.js';
import { SESSION_DUTIES_KEY, SESSION_DUTIES_REV_KEY } from '../lib/session-duty.js';
import { formatSessionDisplayLabel } from '../lib/session-title.js';
import { isCollapsed, toggleCollapsed } from '../lib/sidebar-groups.js';
import { formatElapsedShort } from '../lib/sidebar-herdr-model.js';
import { buildPriorityAgentGroups } from '../lib/sidebar-herdr-model.js';
import { resolveAgentPersonaMemo, resolveSharedRevMemo } from '../lib/sidebar-render-cache.js';
import { personaAvatar } from './persona-avatar.js';
import { dot, statusDot, uiIcon } from './primitives.js';

const toggleAgentPin = (view, item, pinEntry, cx) => {
  const nextPinned = !item.pinned;
  const overrides = view.pinOverrides || (view.pinOverrides = {});
  overrides[item.address] = { pinned: nextPinned, at: Date.now() };
  run('terminal.pin', { terminal: item.address, pinned: nextPinned });
  const cur = Array.isArray(shared(PINNED_KEY)) ? shared(PINNED_KEY) : [];
  const addrKey = `item:${item.address}`;
  const cleaned = cur.filter((p) => p?.id !== item.address && p?.address !== item.address && p?.key !== addrKey && p?.key !== pinEntry?.key);
  const nextPins = nextPinned && pinEntry ? [pinEntry, ...cleaned] : cleaned;
  setShared(PINNED_KEY, nextPins);
  cx.notify();
  cx.spawn(async (nextCx) => {
    try { await savePins(nextPins, { appHome, fs, setShared }); }
    finally { nextCx.notify(); }
  });
};

const renderHerdrStatusGlyph = (status, t, sem, compactBlocked = false) => {
  if (status === 'working') return statusDot(sem.working, 6);
  if (status === 'blocked') {
    return compactBlocked
      ? dot('blocked', t, 6)
      : h_flex().gap(4).flex_shrink(0).items_center()
          .child(dot('blocked', t, 6))
          .child(div().text_size(9.5).font_semibold().text_color(sem.blocked).child('대기'));
  }
  if (status === 'done') return statusDot(sem.done, 6);
  return div().size(6).flex_shrink(0).rounded(99).border(1).border_color(alpha(t.dim, 0.7));
};

const renderSubRow = (sub, activeAddr, t, sem) => {
  const on = activeAddr === sub.address;
  return h_flex().id(`hag-sub-${sub.address}`).h(25).mx(6).pl(24 + sub.depth * 10).pr(7).gap(6).items_center().min_w(0).overflow_hidden().rounded(6).cursor_pointer()
    .bg(on ? alpha(t.foreground, 0.09) : '#00000000')
    .hover((s) => s.bg(on ? alpha(t.foreground, 0.09) : alpha(t.foreground, 0.05)))
    .on_click(() => {
      setShared(TARGET_KEY, sub.address);
      if (sub.hasPane) run('pane.focus', { terminal: sub.address });
      else run('terminal.peek', { terminal: sub.address });
      emitFeedPulse(sub.address, { focus: true });
    })
    .child(div().w(9).h(15).mt(-5).flex_shrink(0).border_l(1).border_b(1).rounded_bl(5).border_color(alpha(t.border, 0.75)))
    .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(on ? t.foreground : t.muted).child(sub.name))
    .child(renderHerdrStatusGlyph(sub.status, t, sem, false));
};

const GENERIC_AGENT_LBL_RE = /^(?:agy|antigravity|claude(?:-code)?|codex|omo|agent|session|terminal|shell)$/i;

export const resolveAgentPrimaryLabel = (item, persona = null) => {
  const ag = item?.agent, progLow = String(ag?.program?.name || '').toLowerCase();
  const rawTab = String(item?.tabLabel || ag?.tabLabel || ag?.tab_name || '').trim();
  const customTab = rawTab && !/^(?:\d+|tab\s*#\d+)$/i.test(rawTab) && !GENERIC_AGENT_LBL_RE.test(rawTab) && (!progLow || rawTab.toLowerCase() !== progLow) ? rawTab : '';
  if (customTab) return customTab;
  const name = ag?.pane_name || (ag?.tabLabel ? ag?.name : '') || ag?.program?.name || item?.detail || '';
  const disp = persona ? formatSessionDisplayLabel({ ...(ag || {}), address: item?.address, name, tabLabel: customTab }, persona) : (item?.detail || '');
  if (disp && !GENERIC_AGENT_LBL_RE.test(disp)) return disp;
  return item?.spaceName || disp || item?.detail || bareAddr(item?.address) || 'Agent';
};

export const formatAgentRowMeta = (item, elapsed = '', persona = null) => {
  const primary = resolveAgentPrimaryLabel(item, persona);
  const space = String(item?.spaceName || '').trim();
  const spaceDiffers = Boolean(space && space.toLowerCase() !== primary.toLowerCase());
  const shortId = bareAddr(item?.address);
  const parts = [];
  if (spaceDiffers) parts.push(`#${space}`);
  if (item?.machine) parts.push(item.machine);
  if (shortId) parts.push(shortId);
  if (elapsed) parts.push(elapsed);
  return parts.join(' · ');
};

export const renderHerdrAgentsSection = ({
  view, t, col, model, activeTarget, doriSelected, paneMap, priorityOnly = false,
}) => {
  const sem = semanticTokens(t);
  const sbW = view.sidebarWidth || 240;
  const compact = sbW < 255;
  const now = Date.now();
  const personaStore = resolveSharedRevMemo(view, 'personas', () => shared(PERSONAS_KEY), shared(PERSONAS_REV_KEY), 1500, now);
  const dutyMap = resolveSharedRevMemo(view, 'duties', () => shared(SESSION_DUTIES_KEY), shared(SESSION_DUTIES_REV_KEY), 1500, now);
  const activeAddr = !doriSelected && !activeTarget?.isRoom ? (activeTarget?.address || '') : '';
  const rows = [];

  if (model.totalAgents === 0) {
    rows.push(
      div().px(14).py(6).text_size(11).text_color(t.dim).child('실행 중인 에이전트가 없습니다.')
    );
    return v_flex().w_full().min_w(0).children(rows);
  }

  let renderGroups = model.groups;
  let idleIds = new Set();
  if (priorityOnly) {
    renderGroups = buildPriorityAgentGroups(model, col);
    if (renderGroups.every((g) => g.id === 'pri-idle')) {
      rows.push(div().px(14).py(6).text_size(11).text_color(t.dim).child('지금 확인이 필요한 우선순위 에이전트가 없습니다.'));
    }
    if (renderGroups.some((g) => g.id === 'pri-idle')) idleIds.add('pri-idle');
  }

  for (const grp of renderGroups) {
    const isIdleGrp = idleIds.has(grp.id);
    const gKey = `herdr-ag:${grp.id}`;
    const folded = isCollapsed(col, gKey, isIdleGrp);
    const hdrColor = grp.status === 'blocked' ? sem.blocked
      : (grp.status === 'working' ? sem.working
        : (grp.status === 'done' ? sem.done : t.dim));
    rows.push(
      h_flex().id(`hag-grp-${grp.id}`).h(25).mx(6).mt(4).px(6).gap(6).items_center().min_w(0).overflow_hidden().rounded(5).cursor_pointer()
        .hover((s) => s.bg(alpha(t.foreground, 0.05)))
        .on_click((_e, cx) => { toggleCollapsed(col, gKey, isIdleGrp); cx.notify(); })
        .child(div().truncate().text_size(10.5).font_semibold().text_color(hdrColor).child(grp.label))
        .child(div().text_size(10).text_color(t.dim).child(String(grp.items.length)))
        .child(div().flex_1())
        .when(folded, (e) => e.child(uiIcon('chevron-right', 10, t.dim)))
    );
    if (folded) continue;

    for (const item of grp.items) {
      const on = activeAddr === item.address;
      const idleDim = item.status === 'idle' && !on;
      const subKey = `herdr-sub:${item.address}`;
      const subsFolded = item.subs.length > 0 && isCollapsed(col, subKey, true);
      const elapsed = formatElapsedShort(item.sinceMs, now);
      const persona = resolveAgentPersonaMemo(view, item, personaStore, dutyMap, resolveSessionPersona);
      const primary = resolveAgentPrimaryLabel(item, persona);
      const metaLine = formatAgentRowMeta(item, elapsed, persona);
      const showPinBtn = item.pinned || !compact;
      const isUnassigned = Boolean(item.agent?.isUnassigned || (!item.paneId && !item.agent?.tab));
      const closeKey = `sb-close-${item.address}`, closing = Boolean(view.isConfirming?.(closeKey));
      const showCloseBtn = isUnassigned || !compact;
      const rowTip = [primary, item.spaceName && item.spaceName !== primary ? `#${item.spaceName}` : '', item.machine || 'local', elapsed, item.subs.length ? `서브 ${item.subs.length}` : ''].filter(Boolean).join(' · ');
      const pane = item.paneId ? paneMap.get(item.paneId) : null;
      const pin = makeItemPin({
        address: item.address, name: item.detail, spaceName: item.spaceName,
        machine: item.machine, paneId: item.paneId, spaceId: item.spaceId,
      });

      const selectThisRow = (cx) => {
        view.selectItem({
          address: item.address,
          machine: item.machine,
          cwd: pane?.cwd || '',
          spaceId: item.spaceId,
          tabId: item.agent.tab,
          paneId: item.paneId,
          name: item.detail,
          spaceName: item.spaceName,
          program: item.agent.program,
          status: item.status,
          isAgent: true,
        }, false, cx);
        emitFeedPulse(item.address, { focus: true });
      };

      rows.push(
        h_flex().id(`hag-row-${item.address}`).tooltip(rowTip).mx(6).px(8).py(metaLine ? 5 : 6).gap(8).items_center().min_w(0).overflow_hidden().rounded(7).cursor_pointer()
          .bg(on ? alpha(t.foreground, 0.09) : '#00000000')
          .hover((s) => s.bg(on ? alpha(t.foreground, 0.09) : alpha(t.foreground, 0.05)))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            selectThisRow(cx);
          })
          .on_mouse_down('right', (_e, cx) => {
            cx.stop_propagation();
            toggleAgentPin(view, item, pin, cx);
          })
          .child(personaAvatar(persona, null, t, { size: 22, showTool: false, bgCutout: t.chrome }))
          .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(1)
            .child(div().w_full().min_w(0).truncate().text_size(12).when(on, (e) => e.font_semibold()).when(!on, (e) => e.font_medium()).text_color(on ? t.foreground : (idleDim ? t.muted : t.foreground)).child(primary))
            .when(Boolean(metaLine), (e) => e.child(div().w_full().min_w(0).truncate().text_size(10).text_color(t.dim).child(metaLine))))
          .child(h_flex().flex_shrink(0).gap(4).items_center()
            .when(item.subs.length > 0, (e) => e.child(
              h_flex().id(`hag-fold-${item.address}`).h(18).px(3).gap(1).rounded(4).items_center().flex_shrink(0).cursor_pointer()
                .text_size(9.5).text_color(t.dim).hover((s) => s.bg(alpha(t.foreground, 0.07)).text_color(t.foreground))
                .on_click((_ev, cx) => { cx.stop_propagation(); toggleCollapsed(col, subKey, true); cx.notify(); })
                .child(uiIcon(subsFolded ? 'chevron-right' : 'chevron-down', 9.5, t.dim))
                .when(subsFolded, (x) => x.child(String(item.subs.length)))
            ))
            .when(showPinBtn, (e) => e.child(
              h_flex().id(`hag-pin-${item.address}`).tooltip(item.pinned ? '고정 해제' : '상단에 고정').size(18).rounded(4).flex_shrink(0).items_center().justify_center().cursor_pointer()
                .opacity(item.pinned ? 1 : 0.35)
                .hover((st) => st.opacity(1).bg(alpha(t.foreground, 0.08)))
                .on_mouse_down('left', (_ev, cx) => cx.stop_propagation())
                .on_mouse_up('left', (_ev, cx) => cx.stop_propagation())
                .on_click((_ev, cx) => { cx.stop_propagation(); toggleAgentPin(view, item, pin, cx); })
                .child(uiIcon('pin', 10.5, item.pinned ? t.accent : t.dim))
            ))
            .when(showCloseBtn, (e) => e.child(
              h_flex().id(`hag-close-${item.address}`).tooltip(closing ? '한 번 더 클릭해 종료' : (isUnassigned ? '미배정 세션 종료' : '탭 닫기'))
                .px(3).py(1).rounded(4).flex_shrink(0).items_center().justify_center().cursor_pointer()
                .bg(closing ? alpha(sem.blocked, 0.18) : '#00000000').text_color(closing ? sem.blocked : t.dim)
                .hover((st) => st.bg(alpha(sem.blocked, 0.16)).text_color(sem.blocked))
                .on_mouse_down('left', (_ev, cx) => cx.stop_propagation()).on_mouse_up('left', (_ev, cx) => cx.stop_propagation())
                .on_click((_ev, cx) => { cx.stop_propagation(); view.requestClose(closeKey, () => closeTabItem({ address: item.address, tabId: item.agent?.tab, paneId: item.paneId, isUnassigned }, 1), cx); })
                .child(closing ? div().text_size(9.5).child('?') : uiIcon('x', 10, t.dim))
            ))
            .child(renderHerdrStatusGlyph(item.status, t, sem, compact)))
      );

      if (!subsFolded && item.subs.length > 0) {
        for (const sub of item.subs) rows.push(renderSubRow(sub, activeAddr, t, sem));
      }
    }
  }

  return v_flex().w_full().min_w(0).gap(1).children(rows);
};
