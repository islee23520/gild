import { addVideoRows } from './inline-video.js';
import { mediaPreviewLinks } from '../lib/preview.js';
import { canPreview, openPreview } from './preview.js';
import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { checking, openOverlay, setShared, shared } from 'herdr';
import { filterDoriChannelView } from '../lib/dori-threads.js';
import { resolveDoriDirectTimeline } from '../lib/dori-inline-threads.js';
import { getDoriSummonTurns } from '../lib/dori-summon.js';
import { mergeSummonTurnsChronologically } from '../lib/summon-anchor.js';
import { isMsgExpanded, resolveProgressiveTurnLimit, sliceVisibleTurns } from '../lib/feed-window.js';
import { formatHistoryMoreLabel, resolveNextHistoryRequest } from '../lib/turn-history.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { computeUserBubbleMaxWidth } from '../lib/markdown-blocks.js';
import { PERSONAS_KEY, resolveSessionPersona } from '../lib/personas.js';
import { classifyRoomMessage } from '../lib/project-room.js';
import { openPersonaEditor } from '../lib/room-actions.js';
import { SESSION_DUTIES_KEY } from '../lib/session-duty.js';
import { getDoriSummonTurnsSWR } from '../lib/render-swr.js';
import { resolveSharedRevMemo } from '../lib/sidebar-render-cache.js';
import { SUB_VIEW_KEY, getMainSubordinatesMemo, getMergedTimelineMemo, resolveSubViewState } from '../lib/subagent-feed.js';
import { prunePendingSentEntries } from '../lib/transcript.js';
import { prepareTurnRenderModel } from '../lib/turn-render-cache.js';
import { renderDoriInlineThreadCard } from './dori-inline-thread-card.js';
import { renderDoriTurnHeaderMeta } from './dori-bar.js';
import { renderDoriRoomAgentTurn } from './dori-mention-menu.js';
import { renderDoriSummonTurn } from './dori-summon-card.js';
import { buildDoriThreadsInboxChildren } from './dori-threads-inbox.js';
import { classifySystemNoticeTurn, compactModelFooterLabel } from '../lib/system-notice.js';
import { copyBtn, onRightCopy, renderArtStrip, renderFoldToggle, renderImageStrip, renderLiveStatusCard, renderSystemNoticeCard, renderWorkBlock } from './message-parts.js';
import { personaAccentColor, personaAvatar } from './persona-avatar.js';
import { badge, botAvatar, icon, uiIcon, uiSpinner, userAvatar, withChild } from './primitives.js';
import { USER_AVATAR_KEY, resolveUserAvatarRel } from '../lib/user-avatar.js';
import { buildProjectRoomChildren } from './project-room-feed.js';
import { quoteBtn } from './quote-banner.js';
import { renderMessageMagicStrip, renderRainbowInlineBody } from './rainbow-text.js';
import { renderSubordinateReportCard } from './subagent-feed-cards.js';
import { markRenderStage } from '../lib/error-logger.js';
import { renderMarkdownBlocks, renderSelectableText } from './table-view.js';
const STUDIO_CARD_TYPES = new Set(['Audio', 'Video', '3D']);
const renderPreviewCards = (previews, msgKey, view, t, targetMachine = null) => previews
  .filter((a) => (canPreview() && !targetMachine ? a.type !== 'Video' : STUDIO_CARD_TYPES.has(a.type)))
  .map(({ path, type, machine }, i) =>
    h_flex().id(`${msgKey}-preview-${i}`).max_w_full().min_w(0).gap(8).px(11).py(7)
      .bg(t.surface).rounded(7).border(1).border_color(alpha(t.border, 0.6)).cursor_pointer().hover((s) => s.border_color(t.accent))
      .on_mouse_down('left', (_ev, cx) => {
        cx.stop_propagation();
        const mach = machine ?? targetMachine ?? null;
        if (canPreview() && !mach && !STUDIO_CARD_TYPES.has(type)) { openPreview(view, cx, path); return; }
        const kind = type === 'Audio' ? 'audio' : (type === '3D' ? 'model3d' : (type === 'Video' ? 'video' : ''));
        view.openArtifactViewer({ path, name: path.split(/[\\/]/).pop() || path, kind, machine: mach });
      })
      .child(div().text_size(11).font_semibold().text_color(t.accent).child(`▣ ${type}`))
      .child(div().min_w(0).truncate().text_size(11).text_color(t.muted).child(path)));
export const buildFeedChildren = (ctx) => {
  if (ctx.target?.isRoom) return buildProjectRoomChildren(ctx);
  if (ctx.target?.isDori && ctx.view?.doriSourceFilter === 'threads' && !ctx.view?.doriThreadKey) return buildDoriThreadsInboxChildren(ctx);
  const { view, t, target, transcript, turns, targetMachine } = ctx, sem = semanticTokens(t), addr = target?.address || 'x';
  const nowMs = Date.now(), pStore = ctx.personaStore || resolveSharedRevMemo(view, 'feed-personas', () => shared(PERSONAS_KEY), null, 2000, nowMs), dMap = ctx.dutyMap || resolveSharedRevMemo(view, 'feed-duties', () => shared(SESSION_DUTIES_KEY), null, 2000, nowMs);
  const persona = (!target?.isDori && !target?.isRoom)
    ? (ctx.activePersona || (target?.address ? resolveSessionPersona(target, pStore, null, null, dMap) : null))
    : null;
  const accent = persona ? personaAccentColor(persona.colorIdx, t) : t.foreground;
  const openEdit = persona ? (_e, cx) => { cx?.stop_propagation?.(); openPersonaEditor(target, persona, { openOverlay }); } : null;
  const userAvatarRel = (view._uaMemo && (nowMs - view._uaMemo.at) < 2000) ? view._uaMemo.val : (view._uaMemo = { at: nowMs, val: resolveUserAvatarRel(shared(USER_AVATAR_KEY)) }).val;
  const openUserProfile = (_e, cx) => { cx?.stop_propagation?.(); openOverlay({ mod: 'chat-layout', props: { role: 'switcher', tab: 'alerts' }, kind: 'popup', width: 340, height: 480 }); };
  const userMaxW = computeUserBubbleMaxWidth(view.feedWidth), availW = Math.max(260, (view.feedWidth || 640) - 92), userAvailW = Math.max(220, userMaxW - 28);
  const pendingSent = prunePendingSentEntries(view.sent, target?.address, turns, transcript?.raw || '');
  const children = [];
  if (view.inlineVideo) view.inlineVideo.present = false;
  if (transcript?.loading && turns.length === 0) {
    children.push(h_flex().w_full().max_w(800).justify_start()
      .child(h_flex().px(14).py(7).gap(8).items_center().rounded(99).bg(t.surface).border(1).border_color(alpha(t.border, 0.6))
        .child(uiSpinner(11, t.accent)).child(div().text_size(11.5).text_color(t.muted).child('대화 내용을 불러오는 중…'))));
  }
  if (transcript?.error) {
    children.push(h_flex().w_full().min_w(0).overflow_hidden().rounded(7).bg(t.surface).border(1).border_color(alpha(t.border, 0.55))
      .child(div().w(2).flex_shrink(0).bg(sem.blocked))
      .child(div().flex_1().min_w(0).px(12).py(10).text_size(11.5).text_color(sem.blocked).child(`응답 읽기 오류: ${transcript.error}`)));
  }
  if (!transcript?.loading && turns.length === 0 && !transcript?.error) {
    children.push(v_flex().w_full().max_w(640).px(18).py(24).gap(6)
      .child(div().text_size(18).font_bold().text_color(t.foreground).child('무엇을 만들까요?'))
      .child(div().text_size(12.5).text_color(t.muted).child(target ? `${persona?.displayName || target.name} · 메시지를 입력하면 팩토리가 바로 실행합니다.` : '좌측에서 빌더를 열거나 메시지를 입력해 작업을 시작하세요.')));
  }
  markRenderStage('feed', 'bf-sub');
  const subordinates = (!target?.isDori && !target?.isRoom)
    ? getMainSubordinatesMemo({ ...ctx, activePersona: persona }, { personaStore: pStore, dutyMap: dMap, cx: ctx.cx })
    : null;
  const baseTurns = target?.isDori ? resolveDoriDirectTimeline(view, turns, ctx.doriHcData?.lanes || [], target?.machine || null, filterDoriChannelView) : turns;
  const subViewRaw = (view._svMemo && (nowMs - view._svMemo.at) < 500) ? view._svMemo.val : (view._svMemo = { at: nowMs, val: shared(SUB_VIEW_KEY) }).val;
  const subView = resolveSubViewState(subViewRaw, target?.address || '');
  const merged = subordinates
    ? getMergedTimelineMemo(view, { turns: baseTurns, subordinates, showReports: subView.showReports, filterSubId: subView.filterSubId, addr, cx: ctx.cx })
    : { items: baseTurns, totalSubReports: 0 };
  markRenderStage('feed', 'bf-turns');
  const localSumLen = view.doriSummonTurns instanceof Map ? (view.doriSummonTurns.get(addr)?.length || 0) : 0;
  const summonTurns = !target?.isDori ? getDoriSummonTurnsSWR(view, addr, localSumLen, ctx.cx, () => getDoriSummonTurns(view, addr, { shared, doriInfo: ctx.doriInfo }), { checking }) : [];
  const feedTurns = summonTurns.length ? mergeSummonTurnsChronologically(merged.items, summonTurns) : merged.items;
  if (subView.filterSubId) {
    const fltSub = subordinates?.byId?.get?.(subView.filterSubId);
    const fltLabel = fltSub ? `${fltSub.displayName} (${fltSub.role}) 보고만 표시 중` : `서브 · 스웜 · DAG 보고만 표시 중 (${feedTurns.length}건)`;
    children.push(
      h_flex().id('sub-flt-banner').w_full().min_w(0).overflow_hidden().rounded(7)
        .bg(t.surface).border(1).border_color(alpha(t.border, 0.55))
        .child(div().w(2).flex_shrink(0).bg(t.accent))
        .child(h_flex().flex_1().min_w(0).px(10).py(6).gap(8).items_center()
          .child(uiIcon('bot', 12, t.muted))
          .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.foreground).child(fltLabel))
          .child(h_flex().id('sub-flt-reset').h(22).px(8).gap(4).rounded(5).cursor_pointer().flex_shrink(0).items_center()
            .bg(alpha(t.foreground, 0.07)).text_size(10).font_medium().text_color(t.foreground)
            .hover((st) => st.bg(alpha(t.foreground, 0.13)))
            .on_click((_e, cx) => { cx.stop_propagation(); setShared(SUB_VIEW_KEY, { showReports: true, filterSubId: '', targetAddr: target?.address || '' }); cx.notify(); })
            .child('전체 대화 보기')))
    );
  }
  const nativeData = ctx.nativeState || view?.nativeData?.get?.(addr) || null, hasMoreOlder = Boolean(!target?.isDori && !target?.isRoom && nativeData?.hasMoreOlder);
  const { visible, startIndex, hiddenCount } = sliceVisibleTurns(feedTurns, resolveProgressiveTurnLimit(view, addr, feedTurns.length, ctx.cx));
  if (hiddenCount > 0 || hasMoreOlder) {
    const runHist = (loadAll, cx) => { const req = resolveNextHistoryRequest(view, addr, { visibleCount: visible.length, loadedCount: feedTurns.length, hasMoreOlder, loadAll }); if (req.needProbe && target && !target.isDori && !target.isRoom) view.refreshNative?.(cx, target, false, true); cx.notify(); };
    children.push(
      h_flex().w_full().min_w(0).gap(6).items_center()
        .child(h_flex().id('feed-load-more').flex_1().min_w(0).px(10).py(6).gap(5).justify_center().items_center().rounded(6).cursor_pointer().bg(alpha(t.foreground, 0.03)).border(1).border_color(alpha(t.border, 0.5)).hover((st) => st.bg(t.hover)).on_click((_e, cx) => runHist(false, cx)).child(uiIcon('arrow-up', 11, t.muted)).child(div().truncate().text_size(11).font_medium().text_color(t.muted).child(formatHistoryMoreLabel({ hiddenCount, hasMoreOlder, totalTurns: nativeData?.totalTurns, loadedCount: feedTurns.length }))))
        .child(h_flex().id('feed-load-all').flex_shrink(0).px(10).py(6).gap(4).items_center().rounded(6).cursor_pointer().bg(alpha(t.foreground, 0.03)).border(1).border_color(alpha(t.border, 0.5)).hover((st) => st.bg(t.hover)).on_click((_e, cx) => runHist(true, cx)).child(div().text_size(11).font_medium().text_color(t.muted).child('처음부터 모두 보기')))
    );
  }
  visible.forEach((turn, localIdx) => {
    const idx = startIndex + localIdx;
    if (turn?._isSummonTurn) { children.push(renderDoriSummonTurn(turn, idx, { view, t, target, targetMachine, availW, userMaxW, userAvailW })); return; }
    if (turn?.isSubReport || turn?.role === 'subagent') { children.push(renderSubordinateReportCard(turn, { view, t, mainPersona: persona, target, availW, targetMachine, idx })); return; }
    if (turn?.kind === 'dori-inline-thread') { children.push(renderDoriInlineThreadCard(turn, idx, { view, t, target, targetMachine, availW })); return; }
    const msgKey = `turn-${addr}-${idx}`;
    if (target?.isDori && turn?.roomAgent) { children.push(renderDoriRoomAgentTurn(turn, msgKey, idx, ctx, availW)); return; }
    const expanded = isMsgExpanded(view, msgKey);
    const model = prepareTurnRenderModel(turn, { isDori: Boolean(target?.isDori), expanded, targetMachine, previewCwd: target?.cwd || '', previewFn: mediaPreviewLinks });
    const { work, text, turnTime, rp, showText, disp, showFold, artLinks, previews } = model;
    const imgStrip = renderImageStrip(view, turn.images, msgKey, t);
    const cards = renderPreviewCards(previews, msgKey, view, t, targetMachine);
    const extMeta = target?.isDori ? renderDoriTurnHeaderMeta(turn, idx, view, t) : null;
    if (turn.role === 'user') {
      const sysNotice = !target?.isDori ? classifySystemNoticeTurn(showText) : null;
      if (sysNotice) {
        children.push(renderSystemNoticeCard(sysNotice, msgKey, view, t));
        return;
      }
      children.push(
        h_flex().w_full().min_w(0).max_w(800).py(4).gap(12).items_start()
          .child(userAvatar(userAvatarRel, 30, t, { onClick: openUserProfile }))
          .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(5)
            .child(h_flex().w_full().min_w(0).gap(6).items_center().flex_wrap()
              .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child('You'))
              .when(Boolean(turnTime), (e) => e.child(div().text_size(10.5).text_color(t.dim).child(turnTime)))
              .when(Boolean(rp), (e) => e.child(badge(rp.label, t, rp.mode === 'external')))
              .when(Boolean(extMeta), (e) => e.child(extMeta)))
            .child(v_flex().w_full().min_w(0).overflow_hidden().px(14).py(10).gap(5).rounded(16).bg(sem.dark ? t.raised : t.surface).border(1).border_color(alpha(t.border, sem.dark ? 0.55 : 0.35))
              .when(Boolean(showText), (e) => {
                const rainbowEl = renderRainbowInlineBody(msgKey, showText, t);
                const magicBar = rainbowEl ? null : renderMessageMagicStrip(msgKey, showText, t);
                return e.child(v_flex().w_full().min_w(0).overflow_hidden().text_size(13.5).text_color(t.foreground)
                  .on_mouse_down('right', onRightCopy(msgKey, showText, view))
                  .when(Boolean(magicBar), (x) => x.child(magicBar))
                  .child(rainbowEl || renderSelectableText(msgKey, showText, t, { view, msgKey, machine: targetMachine, availW })));
              })
              .children(cards)
              .when(Boolean(imgStrip), (e) => e.child(imgStrip)))
            .when(Boolean(text), (e) => e.child(h_flex().w_full().min_w(0).h(18).gap(8).items_center().child(copyBtn(msgKey, showText, view, t)))))
      );
      if (canPreview()) addVideoRows(children, previews, msgKey, view);
      return;
    }
    const isLastTurn = idx === feedTurns.length - 1, isLastLive = isLastTurn && target?.status === 'working', showDoneBadge = isLastTurn && turn.role === 'agent' && target?.status === 'done' && !isLastLive && !ctx.pendingPrompt;
    const workEl = renderWorkBlock(view, `${addr}-${idx}`, work, isLastLive, Boolean(text), isLastTurn, t, model.workSummary);
    const artStrip = renderArtStrip(view, text, idx, targetMachine, t, turn.artifacts, target?.address || '', artLinks);
    const agentSelCtx = { view, msgKey, machine: targetMachine, availW };
    const bodyEl = text ? v_flex().w_full().min_w(0).overflow_hidden().text_size(14).text_color(t.foreground)
      .on_mouse_down('right', onRightCopy(msgKey, text, view))
      .child(renderMarkdownBlocks(msgKey, disp.text, t, agentSelCtx))
      .when(showFold, (el) => el.child(renderFoldToggle(view, msgKey, disp, expanded, t))) : null;
    const senderLabel = persona?.displayName || target?.name || 'Agent';
    const roleLabel = persona?.runtime && persona.runtime !== senderLabel && persona.runtime !== 'Session' ? persona.runtime : '';
    const footerModel = compactModelFooterLabel(turn.model);
    children.push(
      h_flex().w_full().min_w(0).max_w(800).py(6).gap(12).items_start()
        .child(target?.avatarRel ? botAvatar(target.avatarRel, 32, null, t) : (persona ? personaAvatar(persona, target?.status, t, { size: 32, onClick: openEdit }) : icon(target?.program, t, 32)))
        .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(8)
          .child(h_flex().w_full().min_w(0).gap(6).items_center().flex_wrap()
            .child(div().text_size(13).font_semibold().text_color(t.foreground).child(senderLabel))
            .when(Boolean(roleLabel), (e) => e.child(div().px(6).py(1).rounded(99).bg(alpha(accent, 0.12)).text_size(9.5).font_semibold().text_color(accent).child(roleLabel)))
            .when(Boolean(turnTime), (e) => e.child(div().text_size(10.5).text_color(t.dim).child(turnTime)))
            .when(Boolean(extMeta), (e) => e.child(extMeta))
            .when(showDoneBadge, (e) => e.child(div().id('turn-done-badge').px(6).py(1).rounded(99).bg(alpha(sem.done, 0.12)).border(1).border_color(alpha(sem.done, 0.28)).text_size(9.5).font_semibold().text_color(sem.done).child('✓ 완료')))
            .when(turn.role === 'output', (e) => e.child(div().text_size(9.5).text_color(sem.working).child('● live'))))
          .when(Boolean(workEl), (x) => x.child(workEl))
          .when(Boolean(bodyEl), (x) => x.child(bodyEl))
          .children(cards)
          .when(Boolean(artStrip), (x) => x.child(artStrip))
          .when(Boolean(imgStrip), (x) => x.child(imgStrip))
          .when(Boolean(footerModel || text), (x) => x.child(
            h_flex().w_full().min_w(0).h(20).gap(8).items_center()
              .when(Boolean(footerModel), (e) => e.child(div().text_size(10).text_color(t.dim).child(footerModel)))
              .when(Boolean(text), (e) => withChild(e, quoteBtn(msgKey, { sender: senderLabel, role: roleLabel, text }, view, addr, t)))
              .when(Boolean(text), (e) => e.child(copyBtn(msgKey, text, view, t)))
          )))
    );
    if (canPreview()) addVideoRows(children, previews, msgKey, view);
  });
  markRenderStage('feed', 'bf-tail');
  for (const m of pendingSent) {
    const attImgs = (m.attachments || []).filter((a) => a.isImage && a.cacheKey)
      .map((a) => ({ key: a.cacheKey, src: a.path, label: a.name, kind: 'local', explicit: true }));
    const attFiles = (m.attachments || []).filter((a) => !a.isImage), sentKey = `sent-${m.id}`;
    const sentImgStrip = renderImageStrip(view, attImgs, sentKey, t);
    const statusTone = m.status === 'error' ? sem.blocked : (m.status === 'sending' ? sem.working : sem.done);
    children.push(
      h_flex().w_full().min_w(0).max_w(800).py(4).gap(12).items_start()
        .child(userAvatar(userAvatarRel, 30, t, { onClick: openUserProfile }))
        .child(v_flex().flex_1().min_w(0).overflow_hidden().gap(4)
          .child(h_flex().w_full().min_w(0).gap(6).items_center()
            .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child('You'))
            .child(div().text_size(10.5).text_color(t.dim).child(m.time))
            .child(div().text_size(10).text_color(statusTone).child(m.status === 'error' ? 'Failed' : m.status === 'sending' ? 'Sending…' : 'Sent'))
            .when(m.status === 'error', (e) => e
              .child(h_flex().id(`sent-retry-${m.id}`).px(6).py(1).rounded(99).cursor_pointer().bg(alpha(t.accent, 0.14)).text_size(9.5).font_semibold().text_color(t.accent).hover((s) => s.bg(alpha(t.accent, 0.24))).on_click((_ev, cx) => { view.sent.set(addr, (view.sent.get(addr) || []).filter((x) => x.id !== m.id)); if (m.text) { view.ta?.set_value?.(m.text); view.draft = m.text; view.focusComposer?.(cx, true); } cx.notify(); }).child('복원'))
              .child(h_flex().id(`sent-drop-${m.id}`).px(6).py(1).rounded(99).cursor_pointer().bg(alpha(sem.blocked, 0.14)).text_size(9.5).font_medium().text_color(sem.blocked).hover((s) => s.bg(alpha(sem.blocked, 0.24))).on_click((_ev, cx) => { view.sent.set(addr, (view.sent.get(addr) || []).filter((x) => x.id !== m.id)); cx.notify(); }).child('삭제'))))
          .child(v_flex().w_full().min_w(0).overflow_hidden().px(14).py(10).gap(5).rounded(16).bg(sem.dark ? t.raised : t.surface).border(1).border_color(alpha(t.border, sem.dark ? 0.55 : 0.35))
            .when(Boolean(m.text), (e) => {
              const rainbowEl = renderRainbowInlineBody(sentKey, m.text, t);
              const magicBar = rainbowEl ? null : renderMessageMagicStrip(sentKey, m.text, t);
              return e.child(v_flex().w_full().min_w(0).overflow_hidden().text_size(13.5).text_color(t.foreground).on_mouse_down('right', onRightCopy(sentKey, m.text, view)).when(Boolean(magicBar), (x) => x.child(magicBar)).child(rainbowEl || renderSelectableText(sentKey, m.text, t, { view, msgKey: sentKey, machine: targetMachine, availW })));
            })
            .when(attFiles.length > 0, (e) => e.child(h_flex().w_full().min_w(0).gap(6).flex_wrap().justify_start().children(attFiles.map((f) => h_flex().max_w_full().min_w(0).px(8).py(3).gap(4).items_center().rounded(99).border(1).border_color(alpha(t.border, 0.55)).bg(t.surface).child(uiIcon('file-plus', 11, t.muted)).child(div().min_w(0).truncate().text_size(11).text_color(t.muted).child(f.name))))))
            .when(Boolean(sentImgStrip), (e) => e.child(sentImgStrip))
            .when(Boolean(m.error), (e) => e.child(div().max_w_full().min_w(0).text_size(10.5).text_color(sem.blocked).child(m.error))))
          .when(Boolean(m.text), (e) => e.child(h_flex().w_full().min_w(0).h(20).gap(8).items_center().child(copyBtn(sentKey, m.text, view, t)))))
    );
  }
  const liveCard = renderLiveStatusCard(ctx, addr, targetMachine, availW);
  if (liveCard) children.push(liveCard);
  children.push(div().id('feed-bottom').h(6).flex_shrink(0));
  view.bottomIndex = children.length - 1;
  return children;
};
