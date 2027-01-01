import { div, image } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, checking, exec, notify } from 'herdr';
import { ensureAudioMeta, toggleInlineAudio } from '../lib/audio-player.js';
import { alpha, baseName, semanticTokens } from '../lib/format.js';
import { formatMediaShortDuration, formatMediaTime, mediaKindOf } from '../lib/media-kinds.js';
import { ensureModel3dMeta } from '../lib/model3d-meta.js';
import { ensureVideoPreview, openExternalVideoPlayer, toggleInlineVideoLoop, videoCacheKey } from '../lib/video-preview.js';
import { openMediaStudio } from './preview.js';
import { badge, uiIcon, uiSpinner } from './primitives.js';

const actionPill = (id, iconName, label, primary, t, onClick) =>
  h_flex().id(id).h(28).px(10).gap(5).rounded(7).cursor_pointer().flex_shrink(0).items_center().justify_center()
    .bg(primary ? t.accent : t.raised)
    .border(1).border_color(primary ? t.accent : alpha(t.border, 0.85))
    .text_size(10.5).font_semibold().text_color(primary ? t.background : t.foreground)
    .hover((st) => st.opacity(primary ? 0.9 : 1).bg(primary ? t.accent : t.hover).border_color(t.accent))
    .on_click(onClick)
    .child(uiIcon(iconName, 11.5, primary ? t.background : t.accent))
    .when(Boolean(label), (e) => e.child(label));

export const renderMediaArtifactCard = ({
  idPrefix = 'ma', view, art, artMachine = null, t, cx, isSidebar = false, boxW = 640, onOpenFull = null,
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
        .child(actionPill(`${idPrefix}-audio-studio`, 'pencil', '파형 스튜디오 · 구간 편집', false, t,
          (_ev, nextCx) => { nextCx.stop_propagation(); openMediaStudio(view, nextCx, targetArt); })))
      .when(Boolean(meta?.error), (e) => e.child(div().text_size(10.5).text_color(sem.blocked).child(meta.error)));
  }

  if (kind === 'video') {
    const vp = ensureVideoPreview(view, targetArt, cx, { appHome, exec, checking });
    const vKey = videoCacheKey(path, targetArt.machine);
    const frames = Array.isArray(vp?.frames) ? vp.frames : [];
    const curIdx = frames.length ? Math.max(0, Math.min(Number(view?.videoFrameIdx?.get?.(vKey) || 0), frames.length - 1)) : 0;
    const curFrame = frames[curIdx] || null;
    const isLooping = view?._vidLoopKey === vKey && Boolean(view?._vidLoopTask);
    const ratio = (vp?.width > 0 && vp?.height > 0) ? (vp.height / vp.width) : (9 / 16);
    const stageW = Math.max(200, Math.min(isSidebar ? Math.max(220, boxW - 24) : Math.max(360, boxW - 32), 840));
    const stageH = Math.max(130, Math.min(isSidebar ? 220 : 440, Math.round(stageW * ratio)));
    const metaBits = [
      vp?.width && vp?.height ? `${vp.width}×${vp.height}` : '',
      vp?.fps ? `${vp.fps}fps` : '',
      vp?.duration > 0 ? formatMediaShortDuration(vp.duration) : '',
      vp?.codec ? String(vp.codec).toUpperCase() : '',
    ].filter(Boolean);
    const setFrameIdx = (nextIdx, nextCx) => {
      if (!frames.length) return;
      const wrapped = (nextIdx + frames.length) % frames.length;
      (view.videoFrameIdx || (view.videoFrameIdx = new Map())).set(vKey, wrapped);
      nextCx?.notify?.();
    };

    return v_flex().id(`${idPrefix}-video-card`).w_full().min_w(0).p(isSidebar ? 10 : 14).gap(10).rounded(10)
      .bg(t.surface).border(1).border_color(alpha(t.border, 0.8))
      .child(h_flex().w_full().min_w(0).gap(8).items_center()
        .child(uiIcon('eye', 14, t.accent))
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(name))
        .when(metaBits.length > 0, (e) => e.child(div().flex_shrink(0).text_size(10).text_color(t.muted).child(metaBits.join(' · '))))
        .when(Boolean(targetArt.machine), (e) => e.child(badge(targetArt.machine, t, false))))
      .child(v_flex().id(`${idPrefix}-vid-stage`).w_full().min_h(stageH).rounded(8).overflow_hidden()
        .items_center().justify_center().bg(t.background).border(1).border_color(alpha(t.border, 0.6))
        .when(Boolean(isSidebar && onOpenFull), (e) => e.cursor_pointer().on_click((_ev, nextCx) => { nextCx.stop_propagation(); onOpenFull(); }))
        .when(Boolean(curFrame?.rel), (e) => e.child(image(curFrame.rel).w(stageW).h(stageH)))
        .when(!curFrame?.rel && vp?.status === 'loading', (e) => e.child(h_flex().gap(7).items_center()
          .child(uiSpinner(13, t.accent))
          .child(div().text_size(11.5).text_color(t.muted).child('영상 프레임 추출 중…'))))
        .when(!curFrame?.rel && vp?.status !== 'loading', (e) => e.child(div().p(12).text_size(11).text_color(sem.blocked).child(vp?.error || '프레임을 표시할 수 없습니다.'))))
      .when(frames.length > 1, (e) => e.child(
        h_flex().id(`${idPrefix}-vid-strip`).w_full().gap(4).overflow_x_scroll().py(2)
          .children(frames.map((fr, idx) => {
            const on = idx === curIdx;
            const tw = isSidebar ? 54 : 84, th = Math.round(tw * 0.56);
            return v_flex().id(`${idPrefix}-vkf-${idx}`).flex_shrink(0).p(2).gap(2).rounded(5).cursor_pointer()
              .bg(on ? alpha(t.accent, 0.18) : t.background).border(1).border_color(on ? t.accent : alpha(t.border, 0.6))
              .hover((st) => st.border_color(t.accent))
              .on_click((_ev, nextCx) => { nextCx.stop_propagation(); setFrameIdx(idx, nextCx); })
              .child(image(fr.rel).w(tw).h(th).rounded(3))
              .child(div().text_size(8.5).text_center().text_color(on ? t.accent : t.dim).child(formatMediaTime(fr.time).slice(0, 8)));
          }))
      ))
      .child(h_flex().w_full().min_w(0).gap(6).flex_wrap().items_center()
        .when(frames.length > 1, (e) => e
          .child(actionPill(`${idPrefix}-vid-loop`, isLooping ? 'square' : 'sparkles', isLooping ? '정지' : '프레임 재생', true, t,
            (_ev, nextCx) => { nextCx.stop_propagation(); toggleInlineVideoLoop(view, vKey, frames.length, nextCx); }))
          .child(actionPill(`${idPrefix}-vid-prev`, 'chevron-left', '', false, t, (_ev, nextCx) => { nextCx.stop_propagation(); setFrameIdx(curIdx - 1, nextCx); }))
          .child(div().text_size(10).text_color(t.muted).child(`${curIdx + 1}/${frames.length}${curFrame ? ` · ${formatMediaTime(curFrame.time)}` : ''}`))
          .child(actionPill(`${idPrefix}-vid-next`, 'chevron-right', '', false, t, (_ev, nextCx) => { nextCx.stop_propagation(); setFrameIdx(curIdx + 1, nextCx); })))
        .child(actionPill(`${idPrefix}-vid-studio`, 'pencil', isSidebar ? '스튜디오' : '키프레임 · 마크업 스튜디오', frames.length <= 1, t,
          (_ev, nextCx) => { nextCx.stop_propagation(); openMediaStudio(view, nextCx, targetArt); }))
        .child(actionPill(`${idPrefix}-vid-ext`, 'maximize', isSidebar ? '플레이어' : '외부 플레이어', false, t,
          (_ev, nextCx) => { nextCx.stop_propagation(); openExternalVideoPlayer(targetArt, nextCx, { appHome, exec, notify, checking }); }))
        .when(Boolean(isSidebar && onOpenFull), (e) => e.child(actionPill(`${idPrefix}-vid-expand`, 'maximize', '메인 패널', false, t,
          (_ev, nextCx) => { nextCx.stop_propagation(); onOpenFull(); }))));
  }

  const m3 = ensureModel3dMeta(view, targetArt, cx, { appHome, exec, checking });
  const m3Bits = [
    m3?.bones > 0 ? `${m3.bones} bones` : '',
    m3?.tris > 0 ? `${Math.round(m3.tris).toLocaleString()} tris` : '',
    m3?.meshes > 0 ? `${m3.meshes} meshes` : '',
    m3?.clips > 0 ? `${m3.clips} clips` : '',
    m3?.draco ? 'Draco' : '',
    m3?.ext ? String(m3.ext).toUpperCase() : '',
  ].filter(Boolean);

  return h_flex().id(`${idPrefix}-model3d-card`).w_full().min_w(0).p(isSidebar ? 10 : 14).gap(12).items_center().rounded(10)
    .bg(t.surface).border(1).border_color(alpha(t.border, 0.78))
    .child(h_flex().w(isSidebar ? 72 : 104).h(isSidebar ? 52 : 68).rounded(7).flex_shrink(0).overflow_hidden()
      .items_center().justify_center().bg(t.background).border(1).border_color(alpha(t.border, 0.6))
      .when(Boolean(m3?.thumbRel), (e) => e.child(image(m3.thumbRel).size_full()))
      .when(!m3?.thumbRel, (e) => e.child(m3?.status === 'loading' ? uiSpinner(13, t.accent) : uiIcon('sparkles', 16, t.accent))))
    .child(v_flex().flex_1().min_w(0).gap(3)
      .child(div().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(name))
      .child(div().min_w(0).truncate().text_size(10.5).text_color(t.muted).child(
        m3Bits.length > 0 ? m3Bits.join(' · ') : (m3?.status === 'loading' ? '3D 메쉬·리깅 분석 중…' : 'GLB/glTF/FBX 3D 메쉬 · 스켈레톤')
      )))
    .child(actionPill(`${idPrefix}-model3d-studio`, 'pencil', isSidebar ? '3D' : '3D 스튜디오', true, t,
      (_ev, nextCx) => { nextCx.stop_propagation(); openMediaStudio(view, nextCx, targetArt); }));
};
