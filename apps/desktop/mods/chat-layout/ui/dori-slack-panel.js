import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { exec, notify, setShared, shared } from 'herdr';
import { DORI_FEED_KEY } from '../lib/channels.js';
import { emitComposerInsert } from '../lib/composer-insert.js';
import { sendDoriMessage } from '../lib/dori-client.js';
import { openHcSessionInChat } from '../lib/dori-hc-actions.js';
import {
  DORI_INBOX_STATE_KEY, DORI_POLICY_KEY, DORI_POLICY_LABELS, DORI_REPLY_POLICIES,
  buildOneClickApprovePayload, clearDoneThreads, filterVisibleDoneThreads,
  markThreadDone, normalizeDoriReplyPolicy, partitionDoriThreads, reopenThread,
} from '../lib/dori-inbox-policy.js';
import { DORI_INFO_KEY, formatDoriSourceLabel } from '../lib/dori-state.js';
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
  const doriInfo = shared(DORI_INFO_KEY) || null;
  const policy = normalizeDoriReplyPolicy(shared(DORI_POLICY_KEY));
  const inboxState = shared(DORI_INBOX_STATE_KEY) || {};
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
      .children(state.messages.slice(-20).map((tn, idx) => renderSlackMsgCard(view, tn, idx, t, true, policy)));
  }

  const { needsYou, done } = partitionDoriThreads(linkedThreads, feed.turns || [], inboxState, {
    policy,
    botLabel: doriInfo?.label || 'Direct Bot',
  });
  const visibleDone = filterVisibleDoneThreads(done, inboxState);
  const bucketTab = view.doriSbBucket === 'done' ? 'done' : 'needs_you';
  const activeEntries = bucketTab === 'done' ? visibleDone : needsYou;
  const sortMode = view.doriSbSort === 'channel' ? 'channel' : 'recent';
  const sortedEntries = sortMode === 'channel'
    ? [...activeEntries].sort((a, b) => String(a.thread.channelDisplay || a.thread.channel || '').localeCompare(String(b.thread.channelDisplay || b.thread.channel || '')))
    : activeEntries;

  const onMarkDone = (th, nextCx) => {
    setShared(DORI_INBOX_STATE_KEY, markThreadDone(shared(DORI_INBOX_STATE_KEY) || {}, th));
    nextCx?.notify?.();
  };
  const onReopen = (th, nextCx) => {
    setShared(DORI_INBOX_STATE_KEY, reopenThread(shared(DORI_INBOX_STATE_KEY) || {}, th.key));
    nextCx?.notify?.();
  };
  const onApproveDraft = (th, draftText, nextCx) => {
    if (policy === 'read-only') return;
    const payload = buildOneClickApprovePayload(th, draftText);
    if (!payload) return;
    if (!doriInfo?.detected || !nextCx?.spawn) {
      notify?.({ title: '초안 회신 불가', body: '채널 연결을 확인할 수 없어 전송하지 못했습니다.', level: 'error' });
      return;
    }
    nextCx.spawn(async (ncx) => {
      const res = await sendDoriMessage(doriInfo, payload.text, [], { exec }, payload.replyTarget, { policy }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
      if (res?.ok) setShared(DORI_INBOX_STATE_KEY, markThreadDone(shared(DORI_INBOX_STATE_KEY) || {}, th));
      notify?.({
        title: res?.ok ? '초안 회신 요청 전송됨' : '초안 회신 실패',
        body: res?.ok ? `${th.channelDisplay || th.channel} 스레드에 공식 봇 회신을 요청했습니다.` : (res?.error || '전송 실패'),
        level: res?.ok ? 'info' : 'error',
      });
      ncx.notify();
    });
  };
  const onEditDraft = (th, draftText, nextCx) => {
    if (policy === 'read-only') return;
    sendDoriFeedAction({ kind: 'reply', replyTarget: { ...th.replyRef, mode: 'external' } });
    emitComposerInsert(setShared, insp?.address || 'dori://local', draftText, { sharedFn: shared });
    nextCx?.notify?.();
  };

  return v_flex().w_full().min_w(0).p(10).gap(8)
    .child(h_flex().w_full().min_w(0).gap(5).items_center()
      .child(uiIcon('message', 12, t.accent))
      .child(div().text_size(11).font_semibold().text_color(t.foreground).child(`인박스 (${needsYou.length})`))
      .child(div().flex_1())
      .child(miniAct('dori-sl-sort-recent', '최신순', sortMode === 'recent', t, (_ev, nextCx) => { view.doriSbSort = 'recent'; nextCx.notify(); }))
      .child(miniAct('dori-sl-sort-ch', '채널별', sortMode === 'channel', t, (_ev, nextCx) => { view.doriSbSort = 'channel'; nextCx.notify(); }))
      .child(reloadBtn('dori-sl-reload', Boolean(view.doriSbLoading), t, (_ev, nextCx) => ensureDoriSidebarFeed(view, insp, nextCx, true))))
    .child(h_flex().w_full().min_w(0).gap(4).flex_wrap().items_center()
      .children(DORI_REPLY_POLICIES.map((pid) => miniAct(
        `dori-policy-${pid}`, DORI_POLICY_LABELS[pid], policy === pid, t,
        (_ev, nextCx) => { setShared(DORI_POLICY_KEY, pid); nextCx.notify(); },
      ))))
    .child(h_flex().w_full().min_w(0).gap(5).items_center().flex_wrap()
      .child(miniAct('dori-tab-needs-you', `확인 필요 ${needsYou.length}`, bucketTab === 'needs_you', t, (_ev, nextCx) => { view.doriSbBucket = 'needs_you'; nextCx.notify(); }))
      .child(miniAct('dori-tab-done', `처리됨 ${visibleDone.length}`, bucketTab === 'done', t, (_ev, nextCx) => { view.doriSbBucket = 'done'; nextCx.notify(); }))
      .child(div().flex_1())
      .when(visibleDone.length > 0, (e) => e.child(
        miniAct('dori-clear-done-btn', '처리 완료 비우기', false, t, (_ev, nextCx) => {
          setShared(DORI_INBOX_STATE_KEY, clearDoneThreads(shared(DORI_INBOX_STATE_KEY) || {}, visibleDone));
          nextCx.notify();
        })
      )))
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
    .when(sortedEntries.length === 0, (e) => e.child(
      v_flex().p(12).gap(5).rounded(8).bg(t.surface).border(1).border_color(alpha(t.border, 0.7))
        .child(div().text_size(11).font_semibold().text_color(t.foreground).child(
          bucketTab === 'done' ? '처리 완료된 스레드가 비어 있습니다' : '확인이 필요한 스레드가 없습니다 (Inbox Zero)',
        ))
        .child(div().text_size(10.5).text_color(t.muted).child(
          bucketTab === 'done'
            ? '자동 정리되거나 완료 표시한 스레드가 여기에 모입니다.'
            : '공식 봇 응답이 끝났거나 직접 회신한 스레드는 자동으로 처리됨 탭으로 정리됩니다.',
        ))
    ))
    .children(sortedEntries.slice(0, 24).map((entry, idx) => renderThreadRow(view, entry.thread, idx, t, {
      ...entry.triage,
      policy,
      onMarkDone,
      onReopen,
      onApproveDraft,
      onEditDraft,
    })));
};
