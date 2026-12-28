import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { shared } from 'herdr';
import { DORI_FEED_KEY } from '../lib/channels.js';
import { openHcSessionInChat } from '../lib/dori-hc-actions.js';
import { formatDoriSourceLabel } from '../lib/dori-state.js';
import { attachLinkedLanesToThreads } from '../lib/dori-thread-links.js';
import { buildDoriSlackPanelState, collectDoriThreads } from '../lib/dori-threads.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { ensureDoriSidebarFeed, miniAct, renderSlackMsgCard, renderThreadRow, sendDoriFeedAction } from './dori-slack-cards.js';
import { badge, reloadBtn, uiIcon } from './primitives.js';

export const countDoriThreads = (feed, machine = null) =>
  attachLinkedLanesToThreads(collectDoriThreads(feed?.turns || [], formatDoriSourceLabel), feed?.hc?.lanes || [], machine, formatDoriSourceLabel).length;

export const renderDoriSlackPanel = (view, insp, t, query = '', cx = null) => {
  ensureDoriSidebarFeed(view, insp, cx, false);
  const sem = semanticTokens(t);
  const feed = shared(DORI_FEED_KEY) || {};
  const sourceFilter = view.doriSbSourceFilter || 'external';
  const selectedKey = String(view.doriSbThreadKey || '');
  const state = buildDoriSlackPanelState({
    turns: feed.turns || [],
    query,
    sourceFilter,
    selectedThreadKey: selectedKey,
    labelFn: formatDoriSourceLabel,
  });
  const linkedThreads = attachLinkedLanesToThreads(
    state.threads,
    feed.hc?.lanes || [],
    insp?.machine || null,
    formatDoriSourceLabel,
  );
  const activeThread = selectedKey ? (linkedThreads.find((th) => th.key === selectedKey) || state.activeThread) : null;

  if (activeThread) {
    return v_flex().w_full().min_w(0).p(10).gap(8)
      .child(h_flex().w_full().min_w(0).gap(5).items_center().flex_wrap()
        .child(miniAct('dori-sb-back-th', '← 스레드 목록', false, t, (_ev, nextCx) => {
          view.doriSbThreadKey = ''; nextCx.notify();
        }))
        .child(miniAct('dori-sb-open-main', '메인에서 열기', true, t, (_ev, nextCx) => {
          sendDoriFeedAction({ kind: 'open-thread', source: activeThread.source, threadKey: activeThread.key });
          nextCx.notify();
        }, 'panel'))
        .child(miniAct('dori-sb-fork-th', 'HC 분기', false, t, (_ev, nextCx) => {
          sendDoriFeedAction({ kind: 'reply', replyTarget: { ...activeThread.replyRef, mode: 'fork' } });
          nextCx.notify();
        }, 'terminal'))
        .when(Boolean(activeThread.linkedLane?.address), (e) => e.child(
          miniAct('dori-sb-jump-lane', `워커 ${activeThread.linkedLane.key}`, false, t, (_ev, nextCx) => {
            openHcSessionInChat(activeThread.linkedLane.address); nextCx.notify();
          }, 'sparkles')
        )))
      .child(v_flex().w_full().min_w(0).p(8).gap(4).rounded(7).bg(t.surface).border(1).border_color(t.border)
        .child(h_flex().gap(4).items_center().flex_wrap()
          .child(badge(activeThread.sourceLabel || activeThread.source, t, true))
          .child(badge(activeThread.channelDisplay || activeThread.channel, t, false))
          .when(Boolean(activeThread.linkedLane?.key), (e) => e.child(badge(`HC · ${activeThread.linkedLane.key}`, t, true))))
        .child(div().text_size(11.5).font_semibold().text_color(t.foreground).child(activeThread.topic)))
      .when(state.messages.length === 0, (e) => e.child(
        div().px(8).py(10).text_size(11).text_color(sem.subtleText).child('최근 로그에 이 스레드 메시지가 없습니다. [메인에서 열기]나 [HC 분기]로 바로 이어갈 수 있습니다.')
      ))
      .children(state.messages.slice(-20).map((tn, idx) => renderSlackMsgCard(view, tn, idx, t, true)));
  }

  const sortMode = view.doriSbSort === 'channel' ? 'channel' : 'recent';
  const sortedThreads = sortMode === 'channel'
    ? [...linkedThreads].sort((a, b) => String(a.channelDisplay || a.channel || '').localeCompare(String(b.channelDisplay || b.channel || '')))
    : linkedThreads;

  return v_flex().w_full().min_w(0).p(10).gap(8)
    .child(h_flex().w_full().min_w(0).gap(5).items_center()
      .child(uiIcon('message', 12, t.accent))
      .child(div().text_size(11).font_semibold().text_color(t.foreground).child(`외부 스레드 (${linkedThreads.length})`))
      .child(div().flex_1())
      .child(miniAct('dori-sl-sort-recent', '최신순', sortMode === 'recent', t, (_ev, nextCx) => { view.doriSbSort = 'recent'; nextCx.notify(); }))
      .child(miniAct('dori-sl-sort-ch', '채널별', sortMode === 'channel', t, (_ev, nextCx) => { view.doriSbSort = 'channel'; nextCx.notify(); }))
      .child(reloadBtn('dori-sl-reload', Boolean(view.doriSbLoading), t, (_ev, nextCx) => ensureDoriSidebarFeed(view, insp, nextCx, true))))
    .when(state.sources.length > 1, (e) => e.child(
      h_flex().gap(4).flex_wrap().items_center()
        .child(miniAct('dori-sl-src-all', '전체', sourceFilter === 'external', t, (_ev, nextCx) => {
          view.doriSbSourceFilter = 'external'; nextCx.notify();
        }))
        .children(state.sources.map((src) => miniAct(
          `dori-sl-src-${src.id}`, `${src.label} ${src.threadCount}`, sourceFilter === src.id, t,
          (_ev, nextCx) => { view.doriSbSourceFilter = src.id; nextCx.notify(); },
        )))
    ))
    .when(sortedThreads.length === 0, (e) => e.child(
      v_flex().p(12).gap(5).rounded(8).bg(t.surface).border(1).border_color(alpha(t.border, 0.7))
        .child(div().text_size(11).font_semibold().text_color(t.foreground).child('수집된 외부 메신저 스레드가 아직 없습니다'))
        .child(div().text_size(10.5).text_color(t.muted).child('Slack 등 외부 채널에서 메시지가 들어오면 채널·스레드별 세션으로 자동 표시됩니다.'))
    ))
    .children(sortedThreads.slice(0, 24).map((th, idx) => renderThreadRow(view, th, idx, t)));
};
