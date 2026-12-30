import * as fs from 'fs/promises';
import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, notify, readTextFile, setShared, shared } from 'herdr';
import { DORI_INFO_KEY, GILD_DEFAULT_AVATAR_REL } from '../lib/dori-state.js';
import { alpha, semanticTokens } from '../lib/format.js';
import {
  WORKSPACE_GUESTS_KEY,
  buildGuestInviteCandidates,
  getSessionGuests,
  hydrateGuestStore,
  inviteGuestToStore,
  kickGuestFromStore,
  persistGuestStore,
  updateGuestInStore,
} from '../lib/workspace-guests.js';
import { botAvatar, dot, uiIcon } from './primitives.js';

export const getActiveGuestSpeaker = (view, sessionAddr) => {
  if (!view || !sessionAddr) return '';
  return view.activeGuestByAddr instanceof Map ? (view.activeGuestByAddr.get(sessionAddr) || '') : '';
};

export const setActiveGuestSpeaker = (view, sessionAddr, guestId) => {
  if (!view || !sessionAddr) return;
  if (!(view.activeGuestByAddr instanceof Map)) view.activeGuestByAddr = new Map();
  if (!guestId) view.activeGuestByAddr.delete(sessionAddr);
  else view.activeGuestByAddr.set(sessionAddr, String(guestId));
};

export const renderGuestSpeakerBar = (ctx) => {
  const { view, t, target, turns = [], liveTerminals = [], allAgents = [], allSpaces = [], allPanes = [] } = ctx;
  if (!target?.address || target.isDori || target.isRoom || target.isAgent === false) return null;
  if (!view._guestsHydrated && ctx.cx?.spawn) {
    view._guestsHydrated = true;
    ctx.cx.spawn(async (ncx) => {
      await hydrateGuestStore({ appHome, readTextFile, setShared, shared });
      ncx?.notify?.();
    });
  }
  const addr = target.address;
  const sem = semanticTokens(t);
  const now = Date.now();
  const store = (view._guestStoreMemo && (now - view._guestStoreMemo.at) < 800 && !view.guestPickerAddr)
    ? view._guestStoreMemo.val
    : (view._guestStoreMemo = { at: now, val: shared(WORKSPACE_GUESTS_KEY) || {} }).val;
  const guests = getSessionGuests(store, addr);
  const pickerOpen = Boolean(view.guestPickerAddr === addr);
  if (guests.length === 0 && !pickerOpen) return null;

  const doriInfo = shared(DORI_INFO_KEY);
  const activeSpeaker = getActiveGuestSpeaker(view, addr);
  const termStatus = new Map((liveTerminals || []).map((tm) => [tm.address, tm.status || 'idle']));
  const hostName = String(ctx.activePersona?.displayName || target.name || target.spaceName || '메인').trim();

  const togglePicker = (_e, cx) => {
    cx.stop_propagation();
    view.guestPickerAddr = pickerOpen ? '' : addr;
    cx.notify();
  };

  const doInvite = (cand) => (_e, cx) => {
    cx.stop_propagation();
    const next = inviteGuestToStore(shared(WORKSPACE_GUESTS_KEY), addr, cand, turns.length);
    persistGuestStore(next, { appHome, fs, setShared });
    view.guestPickerAddr = '';
    view.focusComposer?.(cx, true);
    notify?.({
      title: `${cand.label} 초대됨`,
      body: cand.status === 'working'
        ? '현재 다른 작업 중입니다. 화자 칩 선택 또는 @멘션 시 1회 전달됩니다 (기본 전송은 메인 터미널 유지).'
        : '상단 화자 칩 선택 또는 @멘션으로 1회 호출할 수 있습니다 (기본 전송은 메인 터미널 유지).',
      level: 'info',
    });
    cx.notify();
  };

  const doKick = (g) => (_e, cx) => {
    cx.stop_propagation();
    const next = kickGuestFromStore(shared(WORKSPACE_GUESTS_KEY), addr, g.id);
    persistGuestStore(next, { appHome, fs, setShared });
    if (getActiveGuestSpeaker(view, addr) === g.id) setActiveGuestSpeaker(view, addr, '');
    if (getActiveGuestSpeaker(view, addr) === '__all__' && getSessionGuests(next, addr).length === 0) {
      setActiveGuestSpeaker(view, addr, '');
    }
    notify?.({ title: `${g.label} 내보내기 완료`, body: '이후 이 방의 대화는 전달되지 않습니다.', level: 'info' });
    cx.notify();
  };

  const doToggleAuto = (g) => (_e, cx) => {
    cx.stop_propagation();
    const nextVal = !g.autoAssist;
    const next = updateGuestInStore(shared(WORKSPACE_GUESTS_KEY), addr, g.id, { autoAssist: nextVal });
    persistGuestStore(next, { appHome, fs, setShared });
    cx.notify();
  };

  const speakerPill = (id, label, active, color, onClick, extra = []) =>
    h_flex().id(id).h(22).px(7).gap(4).rounded(6).flex_shrink(0).items_center().cursor_pointer()
      .bg(active ? alpha(color, 0.2) : t.raised)
      .border(1).border_color(active ? color : alpha(t.border, 0.7))
      .hover((s) => s.border_color(color).bg(alpha(color, 0.14)))
      .on_click(onClick)
      .children(extra)
      .child(div().max_w(130).truncate().text_size(10).font_semibold().text_color(active ? color : t.muted).child(label));

  const candidates = pickerOpen
    ? buildGuestInviteCandidates({ doriInfo, liveTerminals, allAgents, spaceList: allSpaces, allPanes, currentAddress: addr, existingGuests: guests })
    : [];

  return v_flex().id('guest-speaker-bar').w_full().min_w(0).flex_shrink(0).px(14).py(5).gap(5)
    .bg(alpha(t.surface, 0.65)).border_b(1).border_color(alpha(t.border, 0.55))
    .child(h_flex().w_full().min_w(0).gap(5).items_center().flex_wrap()
      .child(div().text_size(9.5).font_semibold().text_color(t.dim).child('화자'))
      .child(speakerPill('gs-host', `메인 · ${hostName}`, !activeSpeaker, t.foreground, (_e, cx) => {
        cx.stop_propagation(); setActiveGuestSpeaker(view, addr, ''); view.focusComposer?.(cx, true); cx.notify();
      }, [dot(target.status || 'idle', t, 5)]))
      .children(guests.map((g, gi) => {
        const on = activeSpeaker === g.id;
        const st = g.kind === 'dori' ? (doriInfo?.waiting ? 'working' : 'idle') : (termStatus.get(g.id) || 'idle');
        const accent = g.kind === 'dori' ? sem.done : t.accent;
        return h_flex().id(`gs-chip-${gi}`).h(22).pl(6).pr(4).gap(4).rounded(6).flex_shrink(0).items_center().cursor_pointer()
          .bg(on ? alpha(accent, 0.2) : t.raised)
          .border(1).border_color(on ? accent : alpha(t.border, 0.7))
          .hover((s) => s.border_color(accent))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            setActiveGuestSpeaker(view, addr, on ? '' : g.id);
            view.focusComposer?.(cx, true);
            cx.notify();
          })
          .child(g.kind === 'dori'
            ? botAvatar(doriInfo?.customAvatarRel || GILD_DEFAULT_AVATAR_REL, 13, '', t)
            : dot(st, t, 5))
          .child(div().max_w(120).truncate().text_size(10).font_semibold().text_color(on ? accent : t.foreground).child(g.label))
          .child(h_flex().id(`gs-auto-${gi}`).tooltip(g.autoAssist ? '계속 듣기 ON (메인 응답 후 1회 조언)' : '계속 듣기 OFF (호출 시에만 응답)')
            .h(16).px(4).rounded(4).items_center().cursor_pointer()
            .bg(g.autoAssist ? alpha(sem.working, 0.22) : alpha(t.foreground, 0.06))
            .text_size(8.5).font_semibold().text_color(g.autoAssist ? sem.working : t.dim)
            .hover((s) => s.bg(alpha(sem.working, 0.2)))
            .on_click(doToggleAuto(g))
            .child(g.autoAssist ? '듣기 ON' : '듣기'))
          .child(h_flex().id(`gs-kick-${gi}`).tooltip(`${g.label} 방에서 내보내기`).size(15).rounded(4).items_center().justify_center().cursor_pointer()
            .hover((s) => s.bg(alpha(sem.blocked, 0.2)))
            .on_click(doKick(g))
            .child(uiIcon('x', 9.5, t.dim)));
      }))
      .when(guests.length > 0, (e) => e.child(
        speakerPill('gs-all', `전체 (${guests.length + 1})`, activeSpeaker === '__all__', sem.working, (_e, cx) => {
          cx.stop_propagation(); setActiveGuestSpeaker(view, addr, activeSpeaker === '__all__' ? '' : '__all__'); view.focusComposer?.(cx, true); cx.notify();
        })
      ))
      .child(div().flex_1())
      .child(h_flex().id('gs-invite-toggle').h(22).px(7).gap(3).rounded(6).flex_shrink(0).items_center().cursor_pointer()
        .bg(pickerOpen ? alpha(t.accent, 0.2) : alpha(t.foreground, 0.06))
        .border(1).border_color(pickerOpen ? t.accent : alpha(t.border, 0.65))
        .text_size(10).font_semibold().text_color(pickerOpen ? t.accent : t.muted)
        .hover((s) => s.border_color(t.accent).text_color(t.accent))
        .on_click(togglePicker)
        .child(uiIcon(pickerOpen ? 'x' : 'plus', 10, pickerOpen ? t.accent : t.muted))
        .child(pickerOpen ? '닫기' : '화자 초대')))
    .when(pickerOpen, (e) => e.child(
      v_flex().id('gs-invite-picker').w_full().min_w(0).p(8).gap(4).rounded(8)
        .bg(t.raised).border(1).border_color(alpha(t.accent, 0.45))
        .child(div().text_size(10).font_semibold().text_color(t.muted).child('이 워크스페이스 대화에 초대할 인격체 선택 (선택 시 방 맥락이 이어집니다)'))
        .when(candidates.length === 0, (x) => x.child(
          div().py(4).text_size(10.5).text_color(t.dim).child('초대 가능한 다른 활성 에이전트가 없습니다.')
        ))
        .children(candidates.slice(0, 10).map((c, ci) =>
          h_flex().id(`gs-cand-${ci}`).h(28).px(8).gap(7).rounded(6).items_center().cursor_pointer()
            .bg(c.joined ? alpha(sem.done, 0.08) : '#00000000')
            .hover((s) => s.bg(alpha(t.accent, 0.12)))
            .on_click(c.joined ? doKick(c) : doInvite(c))
            .child(c.kind === 'dori'
              ? botAvatar(doriInfo?.customAvatarRel || GILD_DEFAULT_AVATAR_REL, 16, '', t)
              : dot(c.status, t, 6))
            .child(div().text_size(11).font_semibold().text_color(t.foreground).child(c.label))
            .when(Boolean(c.machine), (x) => x.child(div().text_size(9.5).text_color(t.dim).child(c.machine)))
            .child(div().flex_1().min_w(0).truncate().text_size(9.5).text_color(t.muted).child(c.status === 'working' ? '작업 중 · 턴 완료 시 응답' : c.role))
            .child(div().px(6).py(1).rounded(4).bg(c.joined ? alpha(sem.blocked, 0.14) : alpha(t.accent, 0.16))
              .text_size(9.5).font_semibold().text_color(c.joined ? sem.blocked : t.accent)
              .child(c.joined ? '내보내기' : '초대'))
        ))
    ));
};

export const renderGuestReplyBanner = (ctx) => {
  const { view, t, target } = ctx;
  if (!target?.address || target.isDori || target.isRoom) return null;
  const activeId = getActiveGuestSpeaker(view, target.address);
  if (!activeId) return null;
  const guests = getSessionGuests(shared(WORKSPACE_GUESTS_KEY) || {}, target.address);
  if (!guests.length) return null;
  const sem = semanticTokens(t);
  const isAll = activeId === '__all__';
  const g = isAll ? null : guests.find((x) => x.id === activeId);
  if (!isAll && !g) return null;
  const color = isAll ? sem.working : (g.kind === 'dori' ? sem.done : t.accent);
  const title = isAll
    ? `전체 1회 동시 발언 (메인 + 초대 화자 ${guests.length}명) · 전송 후 메인 복귀`
    : `${g.label}에게 1회 전달 · 전송 후 자동으로 메인 터미널로 복귀`;
  return h_flex().id('guest-reply-banner').mx(20).mt(4).mb(2).px(10).py(5).gap(6).rounded(8).items_center()
    .bg(alpha(color, 0.13)).border(1).border_color(alpha(color, 0.45))
    .child(uiIcon('message', 11, color))
    .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(color).child(title))
    .child(h_flex().id('guest-reply-reset').h(20).px(6).gap(3).rounded(5).cursor_pointer().items_center()
      .bg(t.raised).border(1).border_color(alpha(t.border, 0.7)).text_size(9.5).font_medium().text_color(t.muted)
      .hover((s) => s.border_color(t.foreground).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); setActiveGuestSpeaker(view, target.address, ''); cx.notify(); })
      .child('메인으로'));
};
