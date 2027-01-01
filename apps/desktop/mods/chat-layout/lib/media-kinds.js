export const AUDIO_EXT_RE = /\.(mp3|wav|m4a|aac|ogg|opus|flac|weba)(?:[?#][^\s"'<>()]*)?$/i;
export const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv)(?:[?#][^\s"'<>()]*)?$/i;
export const MODEL3D_EXT_RE = /\.(glb|gltf|fbx|obj|vrm)(?:[?#][^\s"'<>()]*)?$/i;
const IMG_RE = /\.(png|jpe?g|gif|webp|bmp|svg)(?:[?#][^\s"'<>()]*)?$/i;
const HTML_RE = /\.html?(?:[?#][^\s"'<>()]*)?$/i;

const artTargetStr = (artOrPath) => (
  typeof artOrPath === 'string'
    ? artOrPath.trim()
    : String(artOrPath?.path || artOrPath?.name || '').trim()
);

export const isAudioArt = (art) => {
  if (!art) return false;
  if (typeof art === 'object' && art.kind === 'audio') return true;
  return AUDIO_EXT_RE.test(artTargetStr(art));
};

export const isVideoArt = (art) => {
  if (!art) return false;
  if (typeof art === 'object' && art.kind === 'video') return true;
  return VIDEO_EXT_RE.test(artTargetStr(art));
};

export const isModel3DArt = (art) => {
  if (!art) return false;
  if (typeof art === 'object' && (art.kind === 'model3d' || art.kind === '3d')) return true;
  return MODEL3D_EXT_RE.test(artTargetStr(art));
};

export const mediaKindOf = (art) => {
  if (!art) return 'doc';
  if (isAudioArt(art)) return 'audio';
  if (isVideoArt(art)) return 'video';
  if (isModel3DArt(art)) return 'model3d';
  if ((typeof art === 'object' && art.kind === 'image') || IMG_RE.test(artTargetStr(art))) return 'image';
  if ((typeof art === 'object' && art.kind === 'html') || HTML_RE.test(artTargetStr(art))) return 'html';
  return 'doc';
};

export const isStudioArt = (art) => {
  const k = mediaKindOf(art);
  return k === 'image' || k === 'audio' || k === 'video' || k === 'model3d';
};

export const mediaBadgeLabel = (art) => {
  const k = mediaKindOf(art);
  if (k === 'audio') return 'audio';
  if (k === 'video') return 'video';
  if (k === 'model3d') return '3d';
  if (k === 'image') return 'img';
  if (k === 'html') return 'html';
  return 'doc';
};

export const mediaIconName = (art) => {
  const k = mediaKindOf(art);
  if (k === 'audio') return 'mic';
  if (k === 'video') return 'eye';
  if (k === 'model3d') return 'sparkles';
  if (k === 'image') return 'image';
  if (k === 'html') return 'globe';
  return 'file-text';
};

export const formatMediaTime = (sec) => {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0) return '00:00.000';
  const totalMs = Math.round(n * 1000);
  const ms = totalMs % 1000;
  const totalS = Math.floor(totalMs / 1000);
  const s = totalS % 60;
  const totalM = Math.floor(totalS / 60);
  const m = totalM % 60;
  const h = Math.floor(totalM / 60);
  const pad2 = (v) => String(v).padStart(2, '0');
  const pad3 = (v) => String(v).padStart(3, '0');
  return h > 0 ? `${pad2(h)}:${pad2(m)}:${pad2(s)}.${pad3(ms)}` : `${pad2(m)}:${pad2(s)}.${pad3(ms)}`;
};

export const formatMediaShortDuration = (sec) => {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '';
  const totalS = Math.round(n);
  const m = Math.floor(totalS / 60);
  const s = totalS % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
};

export const formatStudioReviewDraft = (draft, result) => {
  if (!result || typeof result !== 'object') return String(draft || '');
  const mode = String(result.mode || '').toLowerCase();
  const src = String(result.source || '').trim();
  const hasRange = Number.isFinite(Number(result.rangeStart)) && Number.isFinite(Number(result.rangeEnd))
    && Number(result.rangeEnd) > Number(result.rangeStart);
  const rangeStr = hasRange
    ? `[${formatMediaTime(result.rangeStart)} – ${formatMediaTime(result.rangeEnd)}] (${(Number(result.rangeEnd) - Number(result.rangeStart)).toFixed(2)}s)`
    : '';
  const lines = [];
  if (draft) lines.push(String(draft));

  if (mode === 'audio') {
    const hdr = [src, rangeStr || (result.time ? `@ ${result.time}` : '')].filter(Boolean).join(' ');
    lines.push(`[Audio Edit Proposal] ${hdr}`.trim());
    if (result.actionTag) lines.push(`Edit type: ${result.actionTag}`);
    if (result.note) lines.push(String(result.note));
    if (Array.isArray(result.paths) && result.paths.length > 0) lines.push('Attached: waveform region snapshot.');
    return lines.filter(Boolean).join('\n');
  }

  if (mode === 'model3d') {
    const clipInfo = result.clip
      ? `Clip: ${result.clip}${rangeStr ? ` ${rangeStr}` : (result.time ? ` @ ${result.time}` : '')}`
      : '';
    lines.push(`[3D Rig/Mesh Review] ${[src, clipInfo].filter(Boolean).join(' · ')}`.trim());
    if (result.bone && typeof result.bone === 'object' && result.bone.name) {
      const b = result.bone;
      const bPath = b.path || b.name;
      const bMeta = [
        b.pos ? `pos(${b.pos})` : '',
        b.rot ? `rot(${b.rot})` : '',
        b.verts ? `${b.verts} verts` : '',
      ].filter(Boolean).join(', ');
      lines.push(`Bone: ${bPath}${bMeta ? ` [${bMeta}]` : ''}`);
    }
    const viewBits = [result.surfaceMode, result.skeleton ? 'skeleton:on' : '', result.actionTag].filter(Boolean);
    if (viewBits.length > 0) lines.push(`Inspect: ${viewBits.join(' · ')}`);
    if (result.note) lines.push(String(result.note));
    if (Array.isArray(result.paths) && result.paths.length >= 2) lines.push('Attached: annotated 3D viewport + mask (white = edit area).');
    else if (Array.isArray(result.paths) && result.paths.length === 1) lines.push('Attached: 3D viewport snapshot.');
    return lines.filter(Boolean).join('\n');
  }

  if (mode === 'video') {
    const kfStr = result.keyframe ? ` (KF ${result.keyframe})` : '';
    const ctx = [src, rangeStr || (result.time ? `@ ${result.time}` : '')].filter(Boolean).join(' ') + kfStr;
    lines.push(result.actionTag || hasRange ? `[Video/Animation Review] ${ctx}` : ctx);
    if (result.actionTag) lines.push(`Edit type: ${result.actionTag}`);
    if (result.note) lines.push(String(result.note));
    if (Array.isArray(result.paths) && result.paths.length >= 2) lines.push('Attached: marked reference + mask (white = edit area).');
    else if (Array.isArray(result.paths) && result.paths.length === 1) lines.push('Attached: frame reference.');
    return lines.filter(Boolean).join('\n');
  }

  const context = src + (result.time ? ` @ ${result.time}` : '');
  lines.push(context);
  if (result.actionTag) lines.push(`Edit type: ${result.actionTag}`);
  if (Array.isArray(result.pins) && result.pins.length > 0) {
    for (const p of result.pins) {
      if (!p || typeof p !== 'object') continue;
      const bb = Array.isArray(p.bbox) ? p.bbox.map((v) => Number(v).toFixed(3)).join(',') : '';
      const head = `- #${p.id ?? '?'} [${p.tool || 'box'}${bb ? ` bbox=${bb}` : ''}]`;
      lines.push(p.note ? `${head} ${p.note}` : head);
    }
  }
  if (result.note) lines.push(String(result.note));
  if (Array.isArray(result.paths) && result.paths.length >= 2) lines.push('Attached: marked reference + mask (white = edit area).');
  return lines.filter(Boolean).join('\n');
};
