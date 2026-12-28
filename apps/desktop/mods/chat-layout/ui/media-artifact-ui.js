import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, checking, exec, notify } from 'herdr';
import { ensureAudioMeta, toggleInlineAudio } from '../lib/audio-player.js';
import { alpha, baseName, semanticTokens } from '../lib/format.js';
import { formatMediaShortDuration, mediaKindOf } from '../lib/media-kinds.js';
import { openMediaStudio } from './preview.js';
import { badge, uiIcon, uiSpinner } from './primitives.js';

const actionPill = (id, iconName, label, primary, t, onClick) =>
  h_flex().id(id).h(30).px(11).gap(6).rounded(7).cursor_pointer().flex_shrink(0).items_center().justify_center()
    .bg(primary ? t.accent : t.raised)
    .border(1).border_color(primary ? t.accent : alpha(t.border, 0.85))
    .text_size(11).font_semibold().text_color(primary ? t.background : t.foreground)
    .hover((st) => st.opacity(primary ? 0.9 : 1).bg(primary ? t.accent : t.hover).border_color(t.accent))
    .on_click(onClick)
    .child(uiIcon(iconName, 12, primary ? t.background : t.accent))
    .child(label);

export const renderMediaArtifactCard = ({
  idPrefix = 'ma', view, art, artMachine = null, t, cx, isSidebar = false,
}) => {
  const sem = semanticTokens(t);
  const kind = mediaKindOf(art);
  const path = String(art?.path || '');
  const name = String(art?.name || baseName(path || 'media'));
  const targetArt = { ...art, path, name, machine: artMachine ?? art?.machine ?? null, kind };

  if (kind === 'audio') {
    const meta = ensureAudioMeta(view, targetArt, cx, { appHome, exec, checking });
    const playKey = `${targetArt.machine || ''}|${path}`;
    const isPlaying = view?.playingAudioKey === playKey;
    const peaks = Array.isArray(meta?.peaks) && meta.peaks.length > 0
      ? meta.peaks
      : [18, 32, 48, 28, 64, 82, 54, 38, 70, 90, 62, 44, 30, 56, 76, 48, 34, 66, 84, 58, 42, 26, 52, 72];
    const durStr = formatMediaShortDuration(meta?.duration);
    const metaBits = [
      durStr,
      meta?.sampleRate ? `${Math.round(meta.sampleRate / 1000)}kHz` : '',
      meta?.channels ? `${meta.channels}ch` : '',
      meta?.codec ? String(meta.codec).toUpperCase() : '',
    ].filter(Boolean);

    return v_flex().id(`${idPrefix}-audio-card`).w_full().min_w(0).p(isSidebar ? 12 : 18).gap(12).rounded(10)
      .bg(t.surface).border(1).border_color(isPlaying ? t.accent : alpha(t.border, 0.8))
      .child(h_flex().w_full().min_w(0).gap(8).items_center()
        .child(h_flex().size(34).rounded(8).flex_shrink(0).items_center().justify_center()
          .bg(alpha(t.accent, 0.16)).border(1).border_color(alpha(t.accent, 0.4))
          .child(uiIcon('mic', 16, t.accent)))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(name))
          .child(h_flex().gap(5).items_center().flex_wrap()
            .when(meta?.status === 'loading', (e) => e.child(uiSpinner(10, t.accent)).child(div().text_size(10).text_color(t.muted).child('파형 분석 중…')))
            .when(meta?.status !== 'loading' && metaBits.length > 0, (e) => e.child(div().text_size(10.5).text_color(t.muted).child(metaBits.join(' · '))))
            .when(Boolean(targetArt.machine), (e) => e.child(badge(targetArt.machine, t, false)))))
        .when(isPlaying, (e) => e.child(badge('재생 중', t, true))))
      .child(h_flex().id(`${idPrefix}-audio-wave`).w_full().h(isSidebar ? 54 : 74).px(10).py(8).gap(2)
        .items_center().justify_center().rounded(8).bg(t.background).border(1).border_color(alpha(t.border, 0.6))
        .children(peaks.slice(0, isSidebar ? 32 : 48).map((val, idx) => {
          const barH = Math.max(4, Math.round((Math.min(100, Math.max(8, val)) / 100) * (isSidebar ? 36 : 54)));
          return div().id(`${idPrefix}-wb-${idx}`).flex_1().h(barH).rounded(2)
            .bg(isPlaying ? t.accent : alpha(t.accent, 0.52));
        })))
      .child(h_flex().w_full().min_w(0).gap(8).flex_wrap().items_center()
        .child(actionPill(`${idPrefix}-audio-play`, isPlaying ? 'square' : 'sparkles', isPlaying ? '정지' : '바로 듣기', true, t,
          (_ev, nextCx) => { nextCx.stop_propagation(); toggleInlineAudio(view, targetArt, nextCx, { appHome, exec, notify, checking }); }))
        .child(actionPill(`${idPrefix}-audio-studio`, 'pencil', '파형 스튜디오 · 구간 편집 제안', false, t,
          (_ev, nextCx) => { nextCx.stop_propagation(); openMediaStudio(view, nextCx, targetArt); })))
      .when(Boolean(meta?.error), (e) => e.child(div().text_size(10.5).text_color(sem.blocked).child(meta.error)));
  }

  const is3d = kind === 'model3d';
  const headline = is3d ? '3D 메쉬 · 리깅 · 본 인스펙터' : '영상 · 애니메이션 키프레임 리뷰';
  const desc = is3d
    ? '와이어프레임·X-Ray·Skeleton 오버레이, 본 계층 트리, 스킨 웨이트, 애니메이션 키프레임을 확인하고 수정 피드백을 드래프트로 전송합니다.'
    : '키프레임 필름스트립, 프레임 단위 이동(-1f/+1f), [In–Out] 구간 선택 및 화면 마크업을 그려 드래프트로 전송합니다.';

  return v_flex().id(`${idPrefix}-${kind}-card`).w_full().min_w(0).p(isSidebar ? 14 : 20).gap(12).rounded(10)
    .bg(t.surface).border(1).border_color(alpha(t.border, 0.8))
    .child(h_flex().w_full().min_w(0).gap(10).items_center()
      .child(h_flex().size(36).rounded(8).flex_shrink(0).items_center().justify_center()
        .bg(alpha(t.accent, 0.16)).border(1).border_color(alpha(t.accent, 0.4))
        .child(uiIcon(is3d ? 'sparkles' : 'eye', 16, t.accent)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(headline))
        .child(div().min_w(0).truncate().text_size(10.5).text_color(t.muted).child(name))))
    .child(div().text_size(11.5).text_color(t.muted).child(desc))
    .child(h_flex().gap(8).flex_wrap().items_center()
      .child(actionPill(`${idPrefix}-${kind}-studio`, 'pencil', is3d ? '3D 리깅 · 본 스튜디오 열기' : '키프레임 · 마크업 스튜디오 열기', true, t,
        (_ev, nextCx) => { nextCx.stop_propagation(); openMediaStudio(view, nextCx, targetArt); })));
};
