import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { openHcSessionInChat } from '../lib/dori-hc-actions.js';
import { cleanInlineReplyText } from '../lib/dori-inline-threads.js';
import { formatDoriSourceLabel } from '../lib/dori-state.js';
import { alpha, semanticTokens, shortTimeHHMM } from '../lib/format.js';
import { copyBtn, onRightCopy } from './message-parts.js';
import { badge, uiIcon } from './primitives.js';
import { renderMarkdownBlocks, renderSelectableText } from './table-view.js';

const isThreadExpanded = (view, threadKey) =>
  Boolean(threadKey && view?.expandedDoriThreads instanceof Set && view.expandedDoriThreads.has(threadKey));

const toggleThreadExpanded = (view, threadKey) => {
  if (!view || !threadKey) return false;
  if (!(view.expandedDoriThreads instanceof Set)) view.expandedDoriThreads = new Set();
  if (view.expandedDoriThreads.has(threadKey)) {
    view.expandedDoriThreads.delete(threadKey);
    return false;
  }
  view.expandedDoriThreads.add(threadKey);
  return true;
};

const ensureThreadExpanded = (view, threadKey) => {
  if (!view || !threadKey) return;
  if (!(view.expandedDoriThreads instanceof Set)) view.expandedDoriThreads = new Set();
  view.expandedDoriThreads.add(threadKey);
};

const smallBtn = (id, label, color, t, onClick, iconName = null, active = false) =>
  h_flex().id(id).h(22).px(7).gap(3).rounded(5).items_center().justify_center().cursor_pointer().flex_shrink(0)
    .bg(active ? alpha(color, 0.2) : t.raised)
    .border(1).border_color(active ? color : alpha(t.border, 0.72))
    .text_size(9.5).font_semibold().text_color(active ? color : t.muted)
    .hover((st) => st.bg(alpha(color, 0.14)).border_color(color).text_color(color))
    .on_click(onClick)
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 10, active ? color : t.muted)))
    .child(label);

const replyPreviewLine = (turn, botLabel) => {
  const { text } = cleanInlineReplyText(turn);
  const one = String(text || '').replace(/\s+/g, ' ').trim();
  const who = turn?.role === 'agent'
    ? (botLabel || turn?.model || 'Direct Bot')
    : (turn?.external ? `@${turn?.senderName || turn?.sender || 'Slack'}` : 'You');
  const cut = one.length > 58 ? `${one.slice(0, 57).trimEnd()}…` : one;
  return cut ? `${who}: ${cut}` : who;
};

const renderChildReply = (reply, rIdx, msgKey, ctx) => {
  const { view, t, sem, botLabel, targetMachine, availW } = ctx;
  const { text, replyMode } = cleanInlineReplyText(reply);
  const isAgent = reply?.role === 'agent';
  const isUserDirect = !isAgent && !reply?.external;
  const who = isAgent
    ? (botLabel || reply?.model || 'Direct Bot')
    : (isUserDirect ? 'You' : `@${reply?.senderName || reply?.sender || 'Slack'}`);
  const modeTag = replyMode === 'external' ? '슬랙 회신' : (replyMode === 'fork' ? 'HC 분기' : (replyMode === 'discuss' ? '논의' : ''));
  const hhmm = shortTimeHHMM(reply?.at);
  const rk = `${msgKey}-r-${rIdx}`;
  const selCtx = { view, msgKey: rk, machine: targetMachine, availW: Math.max(200, availW - 36) };

  return v_flex().id(rk).w_full().min_w(0).px(10).py(7).gap(4).rounded(8)
    .bg(isUserDirect ? alpha(t.accent, 0.08) : alpha(t.foreground, 0.025))
    .border(1).border_color(alpha(isUserDirect ? t.accent : t.border, isUserDirect ? 0.35 : 0.45))
    .child(h_flex().w_full().min_w(0).gap(6).items_center().flex_wrap()
      .child(div().text_size(11).font_semibold().text_color(isAgent ? t.accent : (isUserDirect ? t.foreground : t.muted)).child(who))
      .when(Boolean(modeTag), (e) => e.child(badge(modeTag, t, replyMode === 'external')))
      .when(Boolean(hhmm), (e) => e.child(div().text_size(9.5).text_color(t.dim).child(hhmm)))
      .child(div().flex_1())
      .when(Boolean(text), (e) => e.child(copyBtn(rk, text, view, t))))
    .when(Boolean(text), (e) => e.child(
      v_flex().w_full().min_w(0).overflow_hidden().text_size(12.5).text_color(t.foreground)
        .on_mouse_down('right', onRightCopy(rk, text, view))
        .child(isAgent ? renderMarkdownBlocks(rk, text, t, selCtx) : renderSelectableText(rk, text, t, selCtx))
    ));
};

export const renderDoriInlineThreadCard = (item, idx, ctx) => {
  const { view, t, target, targetMachine, availW } = ctx;
  const sem = semanticTokens(t);
  const meta = item.meta || {};
  const tKey = item.threadKey;
  const msgKey = `dori-th-${idx}`;
  const replies = Array.isArray(item.replies) ? item.replies : [];
  const expanded = isThreadExpanded(view, tKey);
  const botLabel = target?.name || 'Direct Bot';
  const srcLabel = meta.sourceLabel || formatDoriSourceLabel(meta.source, meta.sourceKind);
  const chDisp = meta.channelDisplay || meta.channelName || meta.channel || '';
  const parentTime = shortTimeHHMM(item.parentAt) || (meta.threadTime || '');
  const lastTime = shortTimeHHMM(item.lastAt);
  const activeReply = view.doriReplyTarget?.source && view.doriReplyTarget?.channel === meta.channel
    && String(view.doriReplyTarget?.thread || 'root') === String(meta.thread || 'root');

  const startInlineReply = (mode) => (_e, cx) => {
    cx.stop_propagation();
    ensureThreadExpanded(view, tKey);
    const ref = meta.replyRef || {
      source: meta.source || 'slack',
      sourceKind: meta.sourceKind || '',
      channel: meta.channel || '',
      channelName: chDisp,
      thread: meta.thread === 'root' ? '' : (meta.thread || ''),
      threadTime: meta.threadTime || '',
      sender: meta.sender || '',
      senderName: meta.senderName || '',
      preview: String(item.parentText || meta.topic || chDisp).replace(/\s+/g, ' ').trim().slice(0, 72),
    };
    view.doriHcTarget = null;
    view.doriReplyTarget = { ...ref, mode };
    view.focusComposer?.(cx, true);
    cx.notify();
  };

  const openIsolatedThread = (_e, cx) => {
    cx.stop_propagation();
    view.doriSourceFilter = meta.source || 'all';
    view.doriThreadKey = tKey;
    view.doriReplyTarget = null;
    view.focusComposer?.(cx, true);
    cx.notify();
  };

  const lastReply = replies.length > 0 ? replies[replies.length - 1] : null;
  const selCtx = { view, msgKey, machine: targetMachine, availW: Math.max(220, availW - 24) };

  return v_flex().id(msgKey).w_full().max_w(800).min_w(0).px(14).py(11).gap(8).rounded(12)
    .bg(t.surface).border(1).border_color(activeReply ? t.accent : alpha(t.border, 0.85))
    .child(h_flex().w_full().min_w(0).gap(6).items_center().flex_wrap()
      .child(badge(srcLabel, t, true))
      .when(Boolean(chDisp), (e) => e.child(badge(chDisp, t, false)))
      .when(Boolean(item.parentAuthor), (e) => e.child(div().text_size(11.5).font_semibold().text_color(t.foreground).child(item.parentAuthor)))
      .when(Boolean(parentTime), (e) => e.child(div().text_size(10).text_color(t.dim).child(parentTime)))
      .when(Boolean(meta.linkedLane?.key), (e) => e.child(
        h_flex().h(18).px(6).rounded(4).items_center().bg(alpha(sem.done, 0.16)).text_size(9.5).font_semibold().text_color(sem.done).child(`HC · ${meta.linkedLane.key}`)
      ))
      .child(div().flex_1())
      .when(Boolean(item.parentText), (e) => e.child(copyBtn(msgKey, item.parentText, view, t))))
    .when(Boolean(item.parentText), (e) => e.child(
      v_flex().w_full().min_w(0).overflow_hidden().text_size(13).text_color(t.foreground)
        .on_mouse_down('right', onRightCopy(msgKey, item.parentText, view))
        .child(renderSelectableText(msgKey, item.parentText, t, selCtx))
    ))
    .when(replies.length > 0, (e) => e.child(
      h_flex().id(`${msgKey}-toggle`).w_full().min_w(0).px(9).py(6).gap(7).items_center().rounded(8).cursor_pointer()
        .bg(expanded ? alpha(t.accent, 0.11) : alpha(t.foreground, 0.035))
        .border(1).border_color(expanded ? alpha(t.accent, 0.45) : alpha(t.border, 0.55))
        .hover((st) => st.border_color(t.accent).bg(alpha(t.accent, 0.12)))
        .on_click((_ev, cx) => { cx.stop_propagation(); toggleThreadExpanded(view, tKey); cx.notify(); })
        .child(uiIcon('message', 12, t.accent))
        .child(div().flex_shrink(0).text_size(11).font_semibold().text_color(t.accent).child(`댓글 ${replies.length}개`))
        .when(Boolean(!expanded && lastReply), (x) => x.child(
          div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(replyPreviewLine(lastReply, botLabel))
        ))
        .when(expanded, (x) => x.child(div().flex_1()))
        .when(Boolean(lastTime), (x) => x.child(div().flex_shrink(0).text_size(10).text_color(t.dim).child(lastTime)))
        .child(div().flex_shrink(0).text_size(10).font_semibold().text_color(t.muted).child(expanded ? '접기 ▴' : '펼치기 ▾'))
    ))
    .when(expanded && replies.length > 0, (e) => e.child(
      v_flex().w_full().min_w(0).pl(11).ml(5).gap(6)
        .border_l(2).border_color(alpha(t.accent, 0.45))
        .children(replies.map((r, ri) => renderChildReply(r, ri, msgKey, { view, t, sem, botLabel, targetMachine, availW })))
    ))
    .child(h_flex().w_full().min_w(0).gap(5).items_center().flex_wrap()
      .child(smallBtn(`${msgKey}-act-disc`, '댓글 달기', t.accent, t, startInlineReply('discuss'), 'message', activeReply && view.doriReplyTarget?.mode === 'discuss'))
      .child(smallBtn(`${msgKey}-act-ext`, '슬랙 회신', sem.working, t, startInlineReply('external'), 'corner-up-right', activeReply && view.doriReplyTarget?.mode === 'external'))
      .child(smallBtn(`${msgKey}-act-fork`, 'HC 분기', sem.done, t, startInlineReply('fork'), 'terminal', activeReply && view.doriReplyTarget?.mode === 'fork'))
      .child(smallBtn(`${msgKey}-act-full`, '스레드만 보기', t.muted, t, openIsolatedThread, 'list-checks'))
      .when(Boolean(meta.linkedLane?.address), (e) => e.child(
        smallBtn(`${msgKey}-act-lane`, `워커 ${meta.linkedLane.key}`, sem.done, t, (_ev, cx) => {
          cx.stop_propagation(); openHcSessionInChat(meta.linkedLane.address); cx.notify();
        }, 'sparkles')
      )));
};
