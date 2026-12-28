import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { closeOverlay, layout, openOverlay, run, setShared, shared } from 'herdr';
import { openHcSessionInChat } from '../lib/dori-hc-actions.js';
import { formatDoriSourceLabel } from '../lib/dori-state.js';
import { attachLinkedLanesToThreads, formatThreadChipLabel } from '../lib/dori-thread-links.js';
import { collectDoriThreads, doriTurnThreadKey, resolveEffectiveDoriReplyTarget } from '../lib/dori-threads.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { openRightPanel } from '../lib/right-drawer.js';
import { badge, dot, uiIcon } from './primitives.js';

const pill = (id, label, countText, active, t, onClick, iconName = null, statusTone = '') =>
  h_flex().id(id).h(24).px(8).gap(4).items_center().rounded(99).cursor_pointer().flex_shrink(0)
    .bg(active ? alpha(t.accent, 0.22) : t.raised)
    .border(1).border_color(active ? t.accent : alpha(t.border, 0.7))
    .hover((st) => st.bg(active ? alpha(t.accent, 0.28) : t.hover).border_color(t.accent))
    .on_click(onClick)
    .when(Boolean(statusTone), (e) => e.child(dot(statusTone, t, 5)))
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 11, active ? t.accent : t.muted)))
    .child(div().max_w(170).truncate().text_size(10.5).font_medium().text_color(active ? t.foreground : t.muted).child(label))
    .when(Boolean(countText), (e) => e.child(div().text_size(9.5).text_color(active ? t.accent : t.dim).child(countText)));

export const renderDoriSourceBar = (ctx) => {
  const { view, t, turns = [], doriHcData = null, target = null } = ctx;
  const activeFilter = view.doriSourceFilter || 'direct';
  const activeThreadKey = String(view.doriThreadKey || '');
  const threads = attachLinkedLanesToThreads(
    collectDoriThreads(turns, formatDoriSourceLabel),
    doriHcData?.lanes || [],
    target?.machine || null,
    formatDoriSourceLabel,
  );
  if (activeFilter === 'direct' && !activeThreadKey && threads.length === 0) return null;

  const activeTh = activeThreadKey ? threads.find((th) => th.key === activeThreadKey) : null;
  const selectDirect = (_e, cx) => {
    cx.stop_propagation();
    view.doriSourceFilter = 'direct';
    view.doriThreadKey = '';
    view.doriReplyTarget = null;
    cx.notify();
  };
  const selectAll = (_e, cx) => {
    cx.stop_propagation();
    view.doriSourceFilter = 'all';
    view.doriThreadKey = '';
    view.doriReplyTarget = null;
    cx.notify();
  };
  const openThreadsPanel = (_ev, cx) => {
    cx.stop_propagation();
    openRightPanel('slack', { shared, setShared, run, openOverlay, closeOverlay, layout });
    cx.notify();
  };

  if (activeTh) {
    const contextLabel = [activeTh.sourceLabel || activeTh.source, activeTh.channelDisplay || activeTh.channel, activeTh.topic].filter(Boolean).join(' · ');
    return h_flex().w_full().min_w(0).h(34).flex_shrink(0).px(12).gap(6).items_center()
      .border_b(1).border_color(alpha(t.border, 0.55)).bg(alpha(t.surface, 0.55))
      .child(pill('dori-src-back-direct', '← 다이렉트', '', true, t, selectDirect))
      .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.foreground).child(contextLabel))
      .when(Boolean(activeTh.linkedLane?.address), (e) => e.child(
        pill('dori-src-open-lane', `워커 ${activeTh.linkedLane.key}`, '', false, t, (_ev, cx) => {
          cx.stop_propagation();
          openHcSessionInChat(activeTh.linkedLane.address);
          cx.notify();
        }, 'terminal', activeTh.linkedLane.status === 'working' ? 'working' : 'done')
      ))
      .child(pill('dori-open-sb', `스레드 ${threads.length}`, '', false, t, openThreadsPanel, 'panel-right'));
  }

  return h_flex().w_full().min_w(0).h(34).flex_shrink(0).px(12).gap(5).items_center()
    .border_b(1).border_color(alpha(t.border, 0.55)).bg(alpha(t.surface, 0.45))
    .child(h_flex().id('dori-src-scroll').flex_1().min_w(0).h(28).gap(5).items_center().overflow_x_scroll()
      .child(pill('dori-src-direct', '다이렉트', '', activeFilter === 'direct', t, selectDirect, 'message'))
      .children(threads.slice(0, 8).map((th, idx) => pill(
        `dori-src-th-${idx}`,
        formatThreadChipLabel(th, 18),
        th.count > 0 ? String(th.count) : (th.linkedLane ? 'HC' : ''),
        activeThreadKey === th.key,
        t,
        (_e, cx) => {
          cx.stop_propagation();
          view.doriSourceFilter = th.source || 'all';
          view.doriThreadKey = th.key;
          view.doriReplyTarget = null;
          view.focusComposer?.(cx, true);
          cx.notify();
        },
        null,
        th.linkedLane ? (th.linkedLane.status === 'working' ? 'working' : 'done') : '',
      )))
      .child(pill('dori-src-all', '전체', String(turns.length), activeFilter === 'all', t, selectAll)))
    .child(pill('dori-open-sb', `스레드 ${threads.length}`, '', false, t, openThreadsPanel, 'panel-right'));
};

export const renderDoriTurnHeaderMeta = (turn, idx, view, t) => {
  if (!turn?.source || turn.source === 'direct') return null;
  const label = formatDoriSourceLabel(turn.source, turn.sourceKind);
  const tKey = doriTurnThreadKey(turn);
  const inThread = Boolean(view.doriThreadKey && view.doriThreadKey === tKey);
  const chDisp = turn.channelName || turn.channel || '';
  const thDisp = turn.threadTime ? `${turn.threadTime} 스레드` : (turn.thread ? `#${String(turn.thread).slice(-6)}` : '');
  return h_flex().gap(4).items_center().flex_shrink(0)
    .child(badge(label, t, true))
    .when(Boolean(chDisp), (e) => e.child(badge(chDisp, t, false)))
    .when(Boolean(thDisp), (e) => e.child(badge(thDisp, t, false)))
    .child(h_flex().id(`dori-reply-${idx}`).h(20).px(6).gap(3).rounded(4).cursor_pointer().flex_shrink(0).items_center()
      .bg(t.raised).border(1).border_color(alpha(t.border, 0.75))
      .text_size(9.5).font_medium().text_color(t.accent)
      .hover((st) => st.bg(alpha(t.accent, 0.16)).border_color(t.accent))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (tKey) {
          view.doriSourceFilter = turn.source;
          view.doriThreadKey = tKey;
          view.doriReplyTarget = null;
        } else {
          const ref = turn.replyRef || {
            source: turn.source, sourceKind: turn.sourceKind || '', channel: turn.channel || '',
            thread: turn.thread || '', sender: turn.sender || '',
            preview: String(turn.text || '').replace(/\s+/g, ' ').trim().slice(0, 72),
          };
          view.doriReplyTarget = { ...ref, mode: 'discuss' };
        }
        view.focusComposer(cx, true);
        cx.notify();
      })
      .child(uiIcon(inThread ? 'corner-up-right' : 'message', 10, t.accent))
      .child(inThread ? '답장' : '스레드 열기'));
};

export const renderDoriReplyBanner = (ctx) => {
  const { view, t, turns = [] } = ctx;
  const rt = resolveEffectiveDoriReplyTarget(view, turns, formatDoriSourceLabel);
  if (!rt?.source) return null;
  const sem = semanticTokens(t);
  const mode = rt.mode === 'external' ? 'external' : (rt.mode === 'fork' ? 'fork' : 'discuss');
  const locked = Boolean(rt.lockedToThread);
  const srcLabel = formatDoriSourceLabel(rt.source, rt.sourceKind);
  const chDisp = rt.channelName || rt.channel || '';
  const thDisp = rt.threadTime ? ` · ${rt.threadTime} 스레드` : '';
  const setMode = (nextMode) => (_e, cx) => {
    cx.stop_propagation();
    if (locked) view.doriThreadReplyMode = nextMode;
    if (view.doriReplyTarget) view.doriReplyTarget = { ...view.doriReplyTarget, mode: nextMode };
    cx.notify();
  };
  const modePill = (id, label, val, accentColor) => {
    const on = mode === val;
    return h_flex().id(`dori-reply-mode-${id}`).h(22).px(7).rounded(5).cursor_pointer().flex_shrink(0).items_center().justify_center()
      .bg(on ? alpha(accentColor, 0.2) : t.raised)
      .border(1).border_color(on ? accentColor : alpha(t.border, 0.7))
      .text_size(9.5).font_semibold().text_color(on ? accentColor : t.muted)
      .hover((st) => st.bg(t.hover).border_color(accentColor))
      .on_click(setMode(val))
      .child(label);
  };
  return v_flex().id('dori-reply-banner').mx(18).mt(4).mb(2).px(10).py(6).gap(4).rounded(8)
    .bg(alpha(t.accent, 0.12)).border(1).border_color(alpha(t.accent, 0.5))
    .child(h_flex().w_full().min_w(0).gap(5).items_center().flex_wrap()
      .child(h_flex().flex_shrink(0).gap(4).items_center()
        .child(uiIcon('message', 11, t.accent))
        .child(div().text_size(10.5).font_semibold().text_color(t.accent).child(`${srcLabel}${chDisp ? ` (${chDisp}${thDisp})` : ''}`)))
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.muted).child(rt.preview || ''))
      .child(modePill('discuss', '논의', 'discuss', t.accent))
      .child(modePill('external', '슬랙 회신', 'external', sem.working))
      .child(modePill('fork', 'HC 분기', 'fork', sem.done))
      .child(h_flex().id('dori-reply-clear').h(22).px(6).gap(3).rounded(5).cursor_pointer().flex_shrink(0).items_center().justify_center()
        .bg(t.raised).border(1).border_color(t.border).text_size(9.5).text_color(t.muted)
        .hover((st) => st.bg(alpha(sem.blocked, 0.18)).border_color(sem.blocked).text_color(sem.blocked))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (locked) { view.doriSourceFilter = 'direct'; view.doriThreadKey = ''; }
          view.doriReplyTarget = null;
          cx.notify();
        })
        .child(uiIcon(locked ? 'message' : 'x', 10, t.muted))
        .when(locked, (e) => e.child('다이렉트로'))));
};
