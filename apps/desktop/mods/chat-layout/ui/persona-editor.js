import * as fs from 'fs/promises';
import { div, image } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, closeOverlay, notify, props, setShared, shared } from 'herdr';
import { alpha, bareAddr, contrastFg, semanticTokens } from '../lib/format.js';
import {
  PERSONAS_KEY, PERSONA_COLOR_COUNT, makeMonogram,
  normalizePersonaStore, resetPersona, resolveSessionPersona, savePersonas, upsertPersonaOverride,
} from '../lib/personas.js';
import { SESSION_DUTIES_KEY } from '../lib/session-duty.js';
import { tStr } from '../lib/settings-store.js';
import { TEAMMATE_CAST, resolveTeammateStudioBg } from '../lib/teammate-avatars.js';
import { personaAccentColor, personaAvatar } from './persona-avatar.js';
import { badge, modalHeader, uiIcon } from './primitives.js';

const buildSessionStub = (meta) => ({
  address: meta?.address || '', name: meta?.rawName || '', tabLabel: meta?.tabLabel || '',
  spaceName: meta?.spaceName || '',
  program: meta?.program || (meta?.runtime || meta?.roleHint ? { name: meta.runtime || meta.roleHint } : null),
});

export const initPersonaEditor = (view, _cx, p, { shared: sharedFn }) => {
  const meta = p && typeof p === 'object' ? p : {};
  const store = normalizePersonaStore((sharedFn || shared)?.(PERSONAS_KEY));
  const cur = resolveSessionPersona(buildSessionStub(meta), store, null, null, (sharedFn || shared)?.(SESSION_DUTIES_KEY));
  Object.assign(view, {
    peAddr: cur.address, peMeta: meta, peColorIdx: cur.colorIdx, peColorTouched: Boolean(cur.isCustomColor),
    peAvatarIcon: cur.avatarIcon || 'monogram', peTeammateId: cur.teammateId || '',
    peSeedOffset: cur.seedOffset || 0, peName: String(meta.displayName || cur.displayName || '').trim(),
  });
};

export const releasePersonaEditor = () => {};

const fieldLabel = (text, t) =>
  div().text_size(10.5).font_semibold().text_color(t.muted).child(text);

const actionBtn = (id, label, primary, t, onClick, iconName = null) =>
  h_flex().id(id).h(28).px(11).gap(5).items_center().justify_center().rounded(6).cursor_pointer().flex_shrink(0)
    .bg(primary ? alpha(t.accent, 0.22) : t.raised)
    .border(1).border_color(primary ? t.accent : t.border)
    .text_size(11).font_semibold().text_color(primary ? t.accent : t.foreground)
    .hover((st) => st.bg(primary ? alpha(t.accent, 0.32) : t.hover).border_color(t.accent))
    .on_click(onClick)
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 11.5, primary ? t.accent : t.muted)))
    .child(label);

export const renderPersonaEditorOverlay = ({ view, t }) => {
  const sem = semanticTokens(t);
  const overlayId = props()?.overlay;
  const meta = view.peMeta || {};
  const shortAddr = bareAddr(view.peAddr) || view.peAddr || 'local';
  const locLabel = meta.spaceName || meta.machine || 'local';
  const runtimeLabel = String(meta.runtime || meta.rawName || '').trim();
  const previewPersona = {
    address: view.peAddr,
    shortAddr,
    displayName: String(view.peName || runtimeLabel || 'Agent').trim(),
    runtime: runtimeLabel,
    provider: meta.provider || '',
    program: meta.program || null,
    colorIdx: Number.isInteger(view.peColorIdx) ? view.peColorIdx : 0,
    isCustomColor: Boolean(view.peColorTouched),
    teammateId: view.peTeammateId || '',
    avatarIcon: view.peAvatarIcon || 'monogram',
    monogram: makeMonogram(view.peName || runtimeLabel || 'Agent'),
    seedOffset: view.peSeedOffset || 0,
  };
  const accentCol = personaAccentColor(previewPersona.colorIdx, t);
  const closeModal = () => { if (overlayId) closeOverlay(overlayId); };

  const handleSave = (_e, cx) => {
    if (!view.peAddr) { closeModal(); return; }
    const curStore = normalizePersonaStore(shared(PERSONAS_KEY));
    const prevOv = curStore.byAddress?.[view.peAddr] || null;
    const nextStore = upsertPersonaOverride(curStore, view.peAddr, {
      displayName: prevOv?.displayName || '',
      handle: prevOv?.handle || '',
      role: prevOv?.role || '',
      bio: prevOv?.bio || '',
      includeContext: false,
      colorIdx: view.peColorTouched ? previewPersona.colorIdx : null,
      avatarIcon: previewPersona.avatarIcon,
      teammateId: previewPersona.teammateId,
      seedOffset: view.peSeedOffset || 0,
    });
    const pickedIdx = TEAMMATE_CAST.findIndex((item) => item.id === previewPersona.teammateId);
    const portraitLabel = pickedIdx >= 0 ? `프로필 #${pickedIdx + 1}` : '자동';
    cx.spawn(async () => {
      try {
        await savePersonas(nextStore, { appHome, fs, setShared });
        notify({ title: '아바타 저장됨', body: `${portraitLabel} · ${shortAddr}`, level: 'info' });
        closeModal();
      } catch (err) {
        notify({ title: '저장 실패', body: String(err?.message || err), level: 'error' });
      }
    });
  };

  const handleReset = (_e, cx) => {
    if (!view.peAddr) { closeModal(); return; }
    const curStore = normalizePersonaStore(shared(PERSONAS_KEY));
    const nextStore = resetPersona(curStore, view.peAddr);
    cx.spawn(async () => {
      try {
        await savePersonas(nextStore, { appHome, fs, setShared });
        notify({ title: '아바타 초기화', body: '기본 아바타로 복원했습니다.', level: 'info' });
        closeModal();
      } catch (err) {
        notify({ title: '초기화 실패', body: String(err?.message || err), level: 'error' });
      }
    });
  };

  return v_flex().id('pe-root').size_full().bg(t.popover).text_color(t.foreground)
    .border(1).border_color(t.border).overflow_hidden()
    .on_key_down((e, cx) => {
      if (String(e.key || '').toLowerCase() === 'escape') { closeModal(); cx.stop_propagation(); }
    })
    .child(modalHeader(t, {
      id: 'pe-hdr', iconName: 'sparkles', title: tStr('av.title'),
      subtitle: `${shortAddr} · ${locLabel}`, closeId: 'pe-close', onClose: closeModal,
    }))
    .child(v_flex().id('pe-scroll').flex_1().min_h(0).overflow_y_scrollbar().px(12).py(10).gap(10)
      .child(h_flex().id('pe-preview').p(8).gap(10).items_center().rounded(8)
        .bg(alpha(accentCol, 0.08)).border(1).border_color(alpha(accentCol, 0.45))
        .child(personaAvatar(previewPersona, meta.status || 'done', t, { size: 38, showPresence: true, bgCutout: t.popover }))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(6).items_center().flex_wrap()
            .child(div().text_size(13).font_semibold().text_color(accentCol).child(previewPersona.displayName))
            .when(Boolean(runtimeLabel), (e) => e.child(badge(runtimeLabel, t, false))))
          .when(Boolean(meta.sessionTitle), (e) => e.child(div().text_size(11).text_color(t.muted).truncate().child(String(meta.sessionTitle))))
          .child(div().text_size(10).text_color(sem.subtleText).truncate().child(`${locLabel} · ${shortAddr}`))))
      .child(v_flex().gap(5).child(fieldLabel(tStr('av.portrait'), t))
        .child(h_flex().flex_wrap().gap(5)
          .child(h_flex().id('pe-tm-auto').h(28).px(8).gap(4).items_center().rounded(7).cursor_pointer()
            .bg(!previewPersona.teammateId ? alpha(t.accent, 0.2) : t.surface)
            .border(1).border_color(!previewPersona.teammateId ? t.accent : t.border)
            .on_click((_e, cx) => { view.peTeammateId = ''; view.peAvatarIcon = 'monogram'; cx.notify(); })
            .child(div().text_size(10.5).font_semibold().text_color(!previewPersona.teammateId ? t.foreground : t.muted).child(tStr('av.auto'))))
          .children(TEAMMATE_CAST.map((item, idx) => {
            const on = previewPersona.teammateId === item.id;
            const thumbBg = resolveTeammateStudioBg(item, previewPersona.colorIdx, Boolean(view.peColorTouched));
            return h_flex().id(`pe-tm-${item.id}`).h(28).pl(4).pr(8).gap(5).items_center().rounded(7).cursor_pointer()
              .bg(on ? alpha(t.accent, 0.2) : t.surface).border(1).border_color(on ? t.accent : t.border)
              .hover((st) => st.bg(on ? alpha(t.accent, 0.26) : t.hover))
              .on_click((_e, cx) => { view.peTeammateId = item.id; view.peAvatarIcon = 'monogram'; cx.notify(); })
              .child(div().size(20).rounded(99).overflow_hidden().bg(thumbBg).child(image(item.avatarPath).size(20).rounded(99)))
              .child(div().text_size(10.5).font_medium().text_color(on ? t.foreground : t.muted).child(`#${idx + 1}`));
          }))))
      .child(v_flex().gap(5).child(fieldLabel(tStr('av.colors'), t))
        .child(h_flex().gap(7).items_center()
          .children(Array.from({ length: PERSONA_COLOR_COUNT }, (_, i) => {
            const c = personaAccentColor(i, t);
            const on = previewPersona.colorIdx === i && Boolean(view.peColorTouched);
            return h_flex().id(`pe-col-${i}`).size(24).rounded(6).cursor_pointer().items_center().justify_center()
              .bg(c).border(on ? 2 : 1).border_color(on ? t.foreground : alpha(t.border, 0.5))
              .on_click((_e, cx) => { view.peColorIdx = i; view.peColorTouched = true; cx.notify(); })
              .when(on, (e) => e.child(uiIcon('check', 12, contrastFg(c))));
          }))
          .when(Boolean(view.peColorTouched), (e) => e.child(
            h_flex().id('pe-col-auto').h(24).px(7).items_center().rounded(6).cursor_pointer()
              .bg(t.surface).border(1).border_color(t.border)
              .on_click((_e, cx) => { view.peColorTouched = false; cx.notify(); })
              .child(div().text_size(10).text_color(t.muted).child(tStr('av.defaultBg')))
          )))))
    .child(h_flex().h(44).flex_shrink(0).px(14).gap(8).items_center().bg(t.chrome).border_t(1).border_color(t.border)
      .child(actionBtn('pe-reset', tStr('av.reset'), false, t, handleReset))
      .child(div().flex_1())
      .child(actionBtn('pe-cancel', tStr('av.cancel'), false, t, closeModal))
      .child(actionBtn('pe-save', tStr('av.save'), true, t, handleSave, 'check')));
};
