import * as fs from 'fs/promises';
import { div, image } from 'gpui-kit';
import { Textarea, h_flex, v_flex } from 'gpui-base';
import { appHome, checking, exec, hc, notify, setShared, shared } from 'herdr';
import { handlePasteAction } from '../lib/clipboard.js';
import { appendAttachments } from '../lib/composer-actions.js';
import { composerNeedsLayoutNotify, isSlimComposerMode, syncComposerAutoGrow } from '../lib/composer-layout.js';
import { isComposerExpanded } from '../lib/settings-store.js';
import { formatComposerTelemetry } from '../lib/crafted-telemetry.js';
import { openLauncherOverlay } from './launcher.js';
import { formatDoriSourceLabel } from '../lib/dori-state.js';
import { resolveEffectiveDoriReplyTarget } from '../lib/dori-threads.js';
import { extractTerminalDraft, updateActiveAttachments, updateActiveDraft } from '../lib/draft-sync.js';
import { handleComposerMenuKey } from '../lib/file-mention-actions.js';
import { alpha, semanticTokens, statusColor } from '../lib/format.js';
import { copyTextToClipboard } from '../lib/message-copy.js';
import { startOrToggleCallMode, triggerSmartVoiceDictate } from '../lib/voice-call-actions.js';
import { voiceCallDeps } from './voice-call-bar.js';
import { renderComposerFullToolbar, renderComposerSlimRow } from './composer-controls.js';
import { renderDoriReplyBanner } from './dori-bar.js';
import { renderGuestReplyBanner } from './guest-speaker-bar.js';
import { renderDoriHcTargetBanner } from './dori-hc-header.js';
import { renderDoriAgentMentionMenu, renderDoriAgentReplyBanner, renderDoriComposerToBar } from './dori-mention-menu.js';
import { renderFileMentionMenu } from './file-mention-menu.js';
import { renderMentionMenu } from './mention-menu.js';
import { personaAccentColor, personaAvatar } from './persona-avatar.js';
import { renderPersonaMentionMenu, renderRoomComposerBar } from './persona-mention-menu.js';
import { badge, botAvatar, dot, icon, uiIcon, uiSpinner, withChild } from './primitives.js';
import { setComposerQuote } from '../lib/quote-reply.js';
import { renderQuoteReplyBanner } from './quote-banner.js';
import { renderComposerReviewChips } from './review-comments-bar.js';
import { SHORTCUTS_KEY, composerContextName, formatKeystroke } from '../lib/shortcuts.js';
import { resolveSharedRevMemo } from '../lib/sidebar-render-cache.js';
import { renderComposerMagicStrip } from './rainbow-text.js';
import { renderPlanStrip } from './plan-strip.js';
import { renderSlashMenu } from './slash-menu.js';

export { composerNeedsLayoutNotify, syncComposerAutoGrow };

const pasteDeps = (target) => ({
  appHome, checking, exec, fs, notify, shared, appendAttachments, getTargetAddress: () => target?.address || '',
});

export const renderComposer = (ctx) => {
  const {
    view, t, target, channel, canSend, provider, slashOpen,
    mentionOpen, mentionItems = [], doriMentionOpen, doriMentionItems = [],
    personaMentionOpen, personaMentionItems = [], activePersona,
    fileOpen, fileItems = [],
  } = ctx;
  const sem = semanticTokens(t);
  const anyMenu = Boolean(slashOpen || mentionOpen || doriMentionOpen || personaMentionOpen || fileOpen);
  const hasMenuItems = Boolean((doriMentionOpen && doriMentionItems.length > 0) || (personaMentionOpen && personaMentionItems.length > 0) || (fileOpen && fileItems.length > 0) || (mentionOpen && mentionItems.length > 0) || (slashOpen && Array.isArray(ctx.slashItems) && ctx.slashItems.length > 0));
  const sendChords = resolveSharedRevMemo(view, 'composer-shortcuts', () => shared(SHORTCUTS_KEY), null, 2000)?.map?.['chat-layout.send'] ?? ['enter'];
  const sendTooltip = sendChords.length ? `메시지 전송 (${sendChords.map(formatKeystroke).join(' / ')})` : '메시지 전송 (버튼 클릭)';
  const showDoriToBar = Boolean(target?.isDori && !view.doriHcTarget?.address);
  const showTargetBar = !showDoriToBar && (!target || Boolean(!target.isRoom && target.isSubAgent) || Boolean(target.isDori && view.doriHcTarget?.address));
  const targetLabel = target ? String(target.isDori && view.doriHcTarget?.address ? (view.doriHcTarget.title || view.doriHcTarget.key || view.doriHcTarget.address) : ((!target.isDori && activePersona?.displayName) || target.name || '')) : '';
  const canStopAgent = Boolean(target && !target.isDori && !target.isRoom && target.status === 'working' && !view.draft.trim() && view.attachments.length === 0 && !view.sending);
  const stopAgent = (_e, cx) => {
    cx.stop_propagation();
    if (checking() || !target?.address) return;
    const addr = target.address, label = target.name || addr;
    cx.spawn(async (ncx) => {
      const r = await hc(['keys', addr, 'escape']).catch((e) => ({ code: 1, stderr: String(e?.message || e) }));
      notify({ title: r?.code === 0 ? '에이전트 중단 요청 (Esc)' : '중단 전송 실패', body: r?.code === 0 ? label : String(r?.stderr || ''), level: r?.code === 0 ? 'info' : 'error' });
      ncx.notify();
    });
  };
  let lastUserText = '';
  const turnList = ctx.turns || [];
  for (let i = turnList.length - 1; i >= 0; i -= 1) if (turnList[i]?.role === 'user') { lastUserText = turnList[i].text || ''; break; }
  const rawScr = ctx.transcript?.raw || '';
  let termDraft = '';
  if (!target?.isDori && !view.draft.trim() && rawScr) {
    const m = view._termDraftMemo;
    termDraft = (m && m.raw === rawScr && m.lastUserText === lastUserText) ? m.val : (view._termDraftMemo = { raw: rawScr, lastUserText, val: extractTerminalDraft(rawScr, lastUserText) }).val;
  }
  const magicStrip = renderComposerMagicStrip(view.draft, t);
  const attachmentChips = view.attachments.length > 0
    ? h_flex().px(12).pt(8).pb(6).gap(8).flex_wrap().items_end().border_b(1).border_color(alpha(t.border, 0.45))
        .children(view.attachments.map((att) => {
          const cached = att.cacheKey ? view.imgCache.get(att.cacheKey) : null;
          const thumbReady = att.isImage && !att.pending && cached?.status === 'ready' && cached.rel;
          const removeBtn = h_flex().id('att-rm-' + att.id).tooltip('첨부 제거').size(18).rounded(4).cursor_pointer().items_center().justify_center().flex_shrink(0)
            .hover((st) => st.bg(alpha(sem.blocked, 0.2)))
            .on_click((_e, cx) => { view.attachments = view.attachments.filter((x) => x.id !== att.id); updateActiveAttachments(view, target?.address); cx.notify(); })
            .child(uiIcon('x', 10, t.muted));
          if (att.isImage) {
            return v_flex().id('att-chip-' + att.id).w(88).rounded(10).overflow_hidden().bg(t.raised).border(1).border_color(att.pending ? alpha(t.accent, 0.6) : t.border)
              .child(thumbReady
                ? div().id('att-thumb-' + att.id).w(88).h(60).overflow_hidden().cursor_pointer().on_click(() => view.openImageViewer(cached, { label: att.name, src: att.path })).child(image(cached.rel).w(88).h(60))
                : h_flex().w(88).h(60).items_center().justify_center().bg(t.raised).child(att.pending ? uiSpinner(14, t.accent) : uiIcon('image', 15, t.muted)))
              .child(h_flex().px(5).py(3).gap(3).items_center().border_t(1).border_color(alpha(t.border, 0.6))
                .child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(t.foreground).child(att.pending ? '저장 중…' : att.name))
                .child(removeBtn));
          }
          return h_flex().id('att-chip-' + att.id).px(8).py(4).gap(5).items_center().rounded(10).bg(t.raised).border(1).border_color(t.border)
            .child(uiIcon('file-plus', 11, t.muted)).child(div().max_w(160).truncate().text_size(11).text_color(t.foreground).child(att.name)).child(removeBtn);
        }))
    : null;

  const expanded = typeof view.composerExpanded === 'boolean' ? view.composerExpanded : isComposerExpanded();
  syncComposerAutoGrow(view, { composerExpanded: expanded });
  const slimMode = isSlimComposerMode({
    draft: view.draft,
    attachmentsCount: view.attachments.length,
    composerExpanded: expanded,
    anyMenu,
  });
  const telemetryText = slimMode ? '' : String(formatComposerTelemetry(ctx.nativeState) || '');
  const inputBox = div().id('composer-box').w_full().min_w(0).overflow_hidden()
    .key_context(composerContextName(view, hasMenuItems))
    .on_action('chat_layout_send', (_e, cx) => view.send(cx))
    .on_action('chat_layout_blur', () => view.ta?.blur())
    .on_action('chat_layout_paste', (_e, cx) => handlePasteAction(view, cx, pasteDeps(target)))
    .on_action('chat_layout_voice_toggle', (_e, cx) => triggerSmartVoiceDictate(view, target, provider, cx, voiceCallDeps()))
    .on_action('chat_layout_voice_call', (_e, cx) => startOrToggleCallMode(view, target, provider, cx, voiceCallDeps()))
    .on_action('chat_layout_move_to', (_e, cx) => view.openMoveTo(cx))
    .on_action('chat_layout_slash_up', (_e, cx) => handleComposerMenuKey('up', ctx, cx))
    .on_action('chat_layout_slash_down', (_e, cx) => handleComposerMenuKey('down', ctx, cx))
    .on_action('chat_layout_slash_tab', (_e, cx) => handleComposerMenuKey('tab', ctx, cx))
    .on_action('chat_layout_slash_enter', (_e, cx) => handleComposerMenuKey('enter', ctx, cx))
    .on_action('chat_layout_slash_esc', (_e, cx) => handleComposerMenuKey('esc', ctx, cx))
    .on_action('chat_layout_agent_prev', (_e, cx) => view.stepAgent(cx, -1)).on_action('chat_layout_agent_next', (_e, cx) => view.stepAgent(cx, 1))
    .on_action('chat_layout_tab_prev', (_e, cx) => view.stepTab(cx, -1)).on_action('chat_layout_tab_next', (_e, cx) => view.stepTab(cx, 1))
    .on_action('chat_layout_space_prev', (_e, cx) => view.stepSpace(cx, -1)).on_action('chat_layout_space_next', (_e, cx) => view.stepSpace(cx, 1))
    .on_action('chat_layout_tab_1', (_e, cx) => view.selectTabNum(cx, 1)).on_action('chat_layout_tab_2', (_e, cx) => view.selectTabNum(cx, 2)).on_action('chat_layout_tab_3', (_e, cx) => view.selectTabNum(cx, 3))
    .on_action('chat_layout_tab_4', (_e, cx) => view.selectTabNum(cx, 4)).on_action('chat_layout_tab_5', (_e, cx) => view.selectTabNum(cx, 5)).on_action('chat_layout_tab_6', (_e, cx) => view.selectTabNum(cx, 6))
    .on_action('chat_layout_tab_7', (_e, cx) => view.selectTabNum(cx, 7)).on_action('chat_layout_tab_8', (_e, cx) => view.selectTabNum(cx, 8)).on_action('chat_layout_tab_9', (_e, cx) => view.selectTabNum(cx, 9))
    .on_action('chat_layout_space_1', (_e, cx) => view.selectSpaceNum(cx, 1)).on_action('chat_layout_space_2', (_e, cx) => view.selectSpaceNum(cx, 2)).on_action('chat_layout_space_3', (_e, cx) => view.selectSpaceNum(cx, 3))
    .on_action('chat_layout_space_4', (_e, cx) => view.selectSpaceNum(cx, 4)).on_action('chat_layout_space_5', (_e, cx) => view.selectSpaceNum(cx, 5)).on_action('chat_layout_space_6', (_e, cx) => view.selectSpaceNum(cx, 6))
    .on_action('chat_layout_space_7', (_e, cx) => view.selectSpaceNum(cx, 7)).on_action('chat_layout_space_8', (_e, cx) => view.selectSpaceNum(cx, 8)).on_action('chat_layout_space_9', (_e, cx) => view.selectSpaceNum(cx, 9))
    .on_action('chat_layout_toggle_thread', (_e, cx) => view.toggleChatTerminal(cx))
    .on_action('chat_layout_cycle_mode', (_e, cx) => { if (target?.address && !target.isDori && !target.isRoom) { hc(['keys', target.address, 'shift-tab']).catch(() => {}); cx.notify(); } })
    .on_action('chat_layout_resume', () => openLauncherOverlay(target && !target.isRoom ? target : channel, { mode: 'resume', activeAddress: target && !target.isRoom ? (target.address || '') : '', activeProvider: provider || '' }))
    .on_action('chat_layout_latest', (_e, cx) => { view.scrollToBottom(cx, true); cx.notify(); })
    .on_action('chat_layout_new_chat', () => openLauncherOverlay(channel))
    .child(Textarea.new(view.ta).w_full().min_w(0).px(slimMode ? 6 : 14).pt(slimMode ? 5 : 10).pb(slimMode ? 5 : 6).text_size(13.5).text_color(t.foreground).bg('#00000000'));

  return v_flex().w_full().min_w(0)
    .when(Boolean(view.activeSel?.text), (e) => e.child(
      h_flex().id('selection-copy-bar').mx(18).mt(4).mb(2).px(10).py(5).gap(8).items_center().rounded(8)
        .bg(t.surface).border(1).border_color(alpha(t.border, 0.75))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.foreground).child(`선택됨 (${view.activeSel.text.length}자)`))
        .child(h_flex().id('sel-copy-btn').h(24).px(9).gap(4).rounded(99).cursor_pointer().flex_shrink(0).items_center().justify_center()
          .bg(t.foreground).text_size(10.5).font_semibold().text_color(t.background)
          .hover((st) => st.opacity(0.88))
          .on_click((_e, cx) => {
            const txt = view.activeSel?.text || '';
            copyTextToClipboard(view, view.activeSel?.msgKey || 'sel', txt, cx, { notify, toastTitle: '선택 텍스트 복사됨' });
            view.activeSel = null;
          })
          .child(uiIcon('copy', 10.5, t.background))
          .child('선택 복사'))
        .when(Boolean(target?.address), (q) => q.child(
          h_flex().id('sel-quote-btn').h(24).px(9).gap(4).rounded(99).cursor_pointer().flex_shrink(0).items_center().justify_center()
            .bg(alpha(t.foreground, 0.08)).text_size(10.5).font_medium().text_color(t.foreground)
            .hover((st) => st.bg(alpha(t.foreground, 0.14)))
            .on_click((_e, cx) => {
              const txt = view.activeSel?.text || '';
              if (txt && target?.address) setComposerQuote(view, target.address, { sender: activePersona?.displayName || target.name || '선택 인용', text: txt, address: target.address, msgKey: view.activeSel?.msgKey || 'sel' }, cx);
              view.activeSel = null;
            })
            .child(uiIcon('corner-up-right', 10.5, t.muted))
            .child('선택 인용')
        ))
        .child(h_flex().id('sel-clear-btn').h(24).px(8).gap(4).rounded(99).cursor_pointer().flex_shrink(0).items_center().justify_center()
          .text_size(10.5).text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { view.activeSel = null; cx.notify(); })
          .child(uiIcon('x', 10, t.muted))
          .child('해제'))
    ))
    .when(slashOpen, (e) => withChild(e, renderSlashMenu(ctx)))
    .when(Boolean(mentionOpen), (e) => withChild(e, renderMentionMenu(ctx)))
    .when(Boolean(doriMentionOpen), (e) => withChild(e, renderDoriAgentMentionMenu(ctx)))
    .when(Boolean(personaMentionOpen), (e) => withChild(e, renderPersonaMentionMenu(ctx)))
    .when(Boolean(fileOpen), (e) => withChild(e, renderFileMentionMenu(ctx)))
    .when(Boolean(termDraft), (e) => e.child(
      h_flex().id('term-draft-bar').mx(18).mt(4).mb(2).px(10).py(5).gap(8).items_center().rounded(8)
        .bg(t.surface).border(1).border_color(alpha(t.border, 0.7))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(`터미널 입력 감지: ${termDraft.slice(0, 60)}`))
        .child(h_flex().id('term-draft-pull').h(24).px(9).rounded(99).cursor_pointer().flex_shrink(0).items_center().justify_center()
          .bg(alpha(t.foreground, 0.08)).text_size(10.5).font_medium().text_color(t.foreground)
          .hover((st) => st.bg(alpha(t.foreground, 0.14)))
          .on_click((_e, cx) => {
            cx.stop_propagation(); view.syncingDraft = true;
            try { view.ta?.set_value?.(termDraft); } finally { view.syncingDraft = false; }
            updateActiveDraft(view, target?.address, termDraft, { setShared }); view.ta?.focus?.(); cx.notify();
          }).child('가져오기'))
    ))
    .when(Boolean(target?.isDori && view.doriHcTarget?.address), (e) => withChild(e, renderDoriHcTargetBanner(ctx)))
    .when(Boolean(target?.isDori && !view.doriHcTarget?.address), (e) => withChild(e, renderDoriAgentReplyBanner(ctx)))
    .when(Boolean(target?.isDori && !view.doriHcTarget?.address && !view.doriAgentReplyTarget && resolveEffectiveDoriReplyTarget(view, ctx.turns, formatDoriSourceLabel)), (e) => withChild(e, renderDoriReplyBanner(ctx)))
    .when(Boolean(target?.isRoom), (e) => withChild(e, renderRoomComposerBar(ctx)))
    .when(Boolean(target?.address && !target.isDori && !target.isRoom), (e) => withChild(e, renderGuestReplyBanner(ctx)))
    .child((() => {
      const planStripEl = (!anyMenu && !target?.isDori && !target?.isRoom) ? renderPlanStrip(ctx) : null;
      const reviewChipsEl = renderComposerReviewChips({ view, target, t });
      const quoteBannerEl = renderQuoteReplyBanner({ view, target, t });
      const pureSlim = slimMode && !planStripEl && !showDoriToBar && !showTargetBar && !magicStrip && !reviewChipsEl && !quoteBannerEl && !attachmentChips;
      return v_flex().w_full().min_w(0).items_center().px(22).pb(slimMode ? 14 : 16).pt(anyMenu ? 0 : 6).child(
      v_flex().id('composer-drop').w_full().max_w(800).min_w(0).overflow_hidden().rounded(pureSlim ? 26 : 18)
        .border(1).border_color(view.inputFocused ? alpha(t.accent, 0.65) : alpha(t.border, sem.dark ? 0.85 : 0.95)).bg(sem.dark ? t.surface : t.background)
        .on_drop((e, cx) => { if (e?.paths?.length) { cx.stop_propagation(); appendAttachments(view, e.paths, cx); } })
        .when(Boolean(planStripEl), (el) => withChild(el, planStripEl))
        .when(showDoriToBar, (el) => withChild(el, renderDoriComposerToBar(ctx)))
        .when(showTargetBar, (el) => el.child(
          h_flex().w_full().min_w(0).px(14).py(5).overflow_hidden().gap(6).items_center().border_b(1).border_color(alpha(t.border, 0.4))
            .child(div().flex_shrink(0).text_size(10.5).font_semibold().text_color(t.muted).child('To'))
            .when(Boolean(target), (e) => e
              .child(target.avatarRel ? botAvatar(target.avatarRel, 16, null, t) : (activePersona ? personaAvatar(activePersona, target.status, t, { size: 16, showPresence: false }) : icon(target.program, t, 16)))
              .child(div().min_w(0).max_w(140).text_size(11).font_semibold().text_color(activePersona && !target.isDori ? personaAccentColor(activePersona.colorIdx, t) : t.foreground).truncate().child(targetLabel))
              .when(Boolean(!target.isDori && activePersona?.handle), (s) => s.child(div().flex_shrink(0).text_size(10).text_color(t.dim).child(`@${activePersona.handle}`)))
              .when(Boolean(target.isDori && view.doriHcTarget?.address), (s) => s.child(badge(view.doriHcTarget.address, t, true)).child(badge('HC 직접', t, true)))
              .when(!target.isDori && target.isSubAgent, (s) => s.child(badge(target.address, t, true)).child(badge(target.isDoriHc ? 'HC' : 'SUB', t, Boolean(target.isDoriHc))))
              .child(div().flex_1().min_w(0).text_size(10.5).text_color(t.muted).truncate().child(target.isDori ? (view.doriHcTarget?.address ? '직접 전송 (HC 세션)' : '다이렉트 채널') : (target.isDoriHc ? (target.folder || 'Dori HC 세션') : (activePersona?.runtime ? `${activePersona.runtime} · ${activePersona.shortAddr || target.address}` : (target.address || '')))))
              .child(dot(target.status, t))
              .child(div().flex_shrink(0).text_size(10).text_color(statusColor(target.status, t)).child(target.status || 'shell')))
            .when(!target, (e) => e.child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child('현재 채널에 활성 터미널 없음')))
        ))
        .when(Boolean(magicStrip), (e) => e.child(magicStrip))
        .when(Boolean(reviewChipsEl), (e) => withChild(e, reviewChipsEl))
        .when(Boolean(quoteBannerEl), (e) => withChild(e, quoteBannerEl))
        .when(Boolean(attachmentChips), (e) => e.child(attachmentChips))
        .when(slimMode, (e) => e.child(renderComposerSlimRow({
          ctx, view, t, sem, inputEl: inputBox, canStopAgent, canSend, sendTooltip, stopAgent,
        })))
        .when(!slimMode, (e) => e
          .child(inputBox)
          .child(renderComposerFullToolbar({
            ctx, view, t, target, sem, pasteDeps, telemetryText, canStopAgent, canSend, sendTooltip, stopAgent,
          })))
      );
    })());
};
