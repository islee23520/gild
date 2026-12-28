import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { openHcSessionInChat } from '../lib/dori-hc-actions.js';
import { formatDoriSourceLabel } from '../lib/dori-state.js';
import { attachLinkedLanesToThreads } from '../lib/dori-thread-links.js';
import { collectDoriThreads } from '../lib/dori-threads.js';
import { alpha, semanticTokens, shortTimeHHMM } from '../lib/format.js';
import { badge, uiIcon } from './primitives.js';

const sortPill = (id, label, active, t, onClick) =>
  h_flex().id(id).h(24).px(9).rounded(6).items_center().justify_center().cursor_pointer().flex_shrink(0)
    .bg(active ? alpha(t.accent, 0.2) : t.raised)
    .border(1).border_color(active ? t.accent : alpha(t.border, 0.65))
    .text_size(10.5).font_semibold().text_color(active ? t.accent : t.muted)
    .hover((st) => st.bg(t.hover).border_color(t.accent).text_color(t.foreground))
    .on_click(onClick).child(label);

const actBtn = (id, label, accent, t, onClick, iconName = null) =>
  h_flex().id(id).h(24).px(8).gap(4).rounded(6).items_center().justify_center().cursor_pointer().flex_shrink(0)
    .bg(accent ? alpha(t.accent, 0.16) : t.raised)
    .border(1).border_color(accent ? alpha(t.accent, 0.55) : alpha(t.border, 0.7))
    .text_size(10).font_semibold().text_color(accent ? t.accent : t.muted)
    .hover((st) => st.bg(t.hover).border_color(t.accent).text_color(t.foreground))
    .on_click(onClick)
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 10.5, accent ? t.accent : t.muted)))
    .child(label);

const groupThreadsByChannel = (threads) => {
  const map = new Map();
  for (const th of threads) {
    const ch = th.channelDisplay || th.channelName || th.channel || '기타';
    const key = `${th.source}|${ch}`;
    if (!map.has(key)) map.set(key, { key, sourceLabel: th.sourceLabel || th.source, channel: ch, items: [] });
    map.get(key).items.push(th);
  }
  return [...map.values()];
};

export const buildDoriThreadsInboxChildren = (ctx) => {
  const { view, t, turns = [], doriHcData = null, target = null } = ctx;
  const sem = semanticTokens(t);
  const sortMode = view.doriThreadSort === 'channel' ? 'channel' : 'recent';
  const sourceFilter = view.doriInboxSource || 'all';
  const allThreads = attachLinkedLanesToThreads(
    collectDoriThreads(turns, formatDoriSourceLabel),
    doriHcData?.lanes || [],
    target?.machine || null,
    formatDoriSourceLabel,
  );
  const srcCounts = new Map();
  for (const th of allThreads) {
    srcCounts.set(th.source, { id: th.source, label: th.sourceLabel || th.source, count: (srcCounts.get(th.source)?.count || 0) + 1 });
  }
  const sources = [...srcCounts.values()];
  const threads = sourceFilter === 'all' ? allThreads : allThreads.filter((th) => th.source === sourceFilter);

  const openThread = (th, mode = null) => (_e, cx) => {
    cx.stop_propagation();
    view.doriSourceFilter = th.source || 'all';
    view.doriThreadKey = th.key;
    view.doriReplyTarget = null;
    if (mode) view.doriThreadReplyMode = mode;
    view.focusComposer?.(cx, true);
    cx.notify();
  };

  const renderCard = (th, idx) => {
    const hhmm = shortTimeHHMM(th.lastAt);
    const chDisp = th.channelDisplay || th.channel || '';
    const who = th.rootAuthor || th.senderName || '';
    const meta = [th.threadDisplay ? `${th.threadDisplay} 스레드` : '', who ? `@${who}` : ''].filter(Boolean).join(' · ');
    return v_flex().id(`dori-inbox-th-${idx}`).w_full().max_w(780).min_w(0).px(14).py(11).gap(6).rounded(10).cursor_pointer()
      .bg(t.surface).border(1).border_color(alpha(t.border, 0.8))
      .hover((st) => st.border_color(t.accent).bg(t.raised))
      .on_click(openThread(th))
      .child(h_flex().w_full().min_w(0).gap(6).items_center().flex_wrap()
        .child(div().text_size(10).font_semibold().text_color(t.dim).child(`${idx + 1}.`))
        .child(badge(th.sourceLabel || th.source, t, true))
        .when(Boolean(chDisp), (e) => e.child(badge(chDisp, t, false)))
        .when(Boolean(meta), (e) => e.child(div().min_w(0).truncate().text_size(10).text_color(t.muted).child(meta)))
        .when(th.count > 0, (e) => e.child(badge(`${th.count}건`, t, false)))
        .when(Boolean(th.linkedLane?.key), (e) => e.child(
          h_flex().h(17).px(5).rounded(4).items_center().bg(alpha(sem.done, 0.16)).text_size(9.5).font_semibold().text_color(sem.done).child(`HC · ${th.linkedLane.key}`)
        ))
        .child(div().flex_1())
        .when(Boolean(hhmm), (e) => e.child(div().text_size(10).text_color(t.dim).child(hhmm))))
      .child(div().w_full().min_w(0).text_size(13).font_semibold().text_color(t.foreground).child(th.topic))
      .child(h_flex().gap(5).items_center().flex_wrap()
        .child(actBtn(`dori-inb-open-${idx}`, '스레드 열기', true, t, openThread(th), 'message'))
        .child(actBtn(`dori-inb-disc-${idx}`, '논의', false, t, openThread(th, 'discuss')))
        .child(actBtn(`dori-inb-ext-${idx}`, '슬랙 회신', false, t, openThread(th, 'external'), 'corner-up-right'))
        .child(actBtn(`dori-inb-fork-${idx}`, 'HC 분기', false, t, openThread(th, 'fork'), 'terminal'))
        .when(Boolean(th.linkedLane?.address), (e) => e.child(
          actBtn(`dori-inb-lane-${idx}`, `워커 ${th.linkedLane.key}`, false, t, (_e, cx) => {
            cx.stop_propagation(); openHcSessionInChat(th.linkedLane.address); cx.notify();
          }, 'sparkles')
        )));
  };

  const out = [
    v_flex().id('dori-threads-inbox-hdr').w_full().max_w(780).min_w(0).gap(8)
      .child(h_flex().w_full().min_w(0).gap(6).items_center().flex_wrap()
        .child(uiIcon('list-checks', 14, t.accent))
        .child(div().text_size(13.5).font_semibold().text_color(t.foreground).child(`외부 스레드 세션 (${threads.length})`))
        .child(div().flex_1())
        .child(sortPill('dori-inb-sort-recent', '최신순', sortMode === 'recent', t, (_e, cx) => { view.doriThreadSort = 'recent'; cx.notify(); }))
        .child(sortPill('dori-inb-sort-channel', '채널별', sortMode === 'channel', t, (_e, cx) => { view.doriThreadSort = 'channel'; cx.notify(); })))
      .when(sources.length > 1, (e) => e.child(
        h_flex().gap(5).flex_wrap().items_center()
          .child(sortPill('dori-inb-src-all', `전체 ${allThreads.length}`, sourceFilter === 'all', t, (_e, cx) => { view.doriInboxSource = 'all'; cx.notify(); }))
          .children(sources.map((s) => sortPill(`dori-inb-src-${s.id}`, `${s.label} ${s.count}`, sourceFilter === s.id, t, (_e, cx) => { view.doriInboxSource = s.id; cx.notify(); })))
      )),
  ];

  if (threads.length === 0) {
    out.push(
      v_flex().w_full().max_w(780).p(16).gap(6).rounded(10).bg(t.surface).border(1).border_color(alpha(t.border, 0.7))
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child('정리된 외부 스레드 세션이 아직 없습니다'))
        .child(div().text_size(11.5).text_color(t.muted).child('Slack 등 외부 메신저에서 메시지가 들어오면 시간순·채널별로 자동 정리됩니다.'))
    );
    return out;
  }

  if (sortMode === 'channel') {
    let n = 0;
    for (const grp of groupThreadsByChannel(threads)) {
      out.push(
        h_flex().w_full().max_w(780).pt(6).gap(6).items_center()
          .child(div().text_size(11.5).font_semibold().text_color(t.foreground).child(grp.channel))
          .child(badge(grp.sourceLabel, t, false))
          .child(div().text_size(10.5).text_color(t.dim).child(`${grp.items.length}개 스레드`))
      );
      for (const th of grp.items) out.push(renderCard(th, n++));
    }
    return out;
  }

  threads.forEach((th, idx) => out.push(renderCard(th, idx)));
  return out;
};
