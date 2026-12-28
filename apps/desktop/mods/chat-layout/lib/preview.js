import { normalizeFilePath } from './media.js';
import { AUDIO_EXT_RE, MODEL3D_EXT_RE, VIDEO_EXT_RE, formatStudioReviewDraft } from './media-kinds.js';

const winLocal = /^[a-z]:[\\/][^:"<>|?*\r\n]+$/i;
const posixLocal = /^\/(?!\/)[^:"<>|?*\r\n]+$/;
const isLocal = (p) => winLocal.test(p) || posixLocal.test(p);
const page = /\.html?(?:#[^\s]*)?$/i;
const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:[/?#][^\s<>"']*)?$/i;
const PREVIEW_HINT_RE = /\.(?:mp4|webm|mov|m4v|mp3|wav|m4a|aac|ogg|opus|flac|glb|gltf|fbx|obj|vrm|md|markdown|html?)\b|(?:localhost|127\.0\.0\.1|\[::1\])/i;

export function mediaPreviewLinks(text, machine = null, cwd = '') {
  if (!text) return [];
  const src = text.length > 12000 ? text.slice(0, 12000) : text;
  if (!PREVIEW_HINT_RE.test(src)) return [];
  const found = new Map();
  const add = (s, explicit) => {
    if (found.size >= 6 || s.length > 4096) return;
    let path = normalizeFilePath(s);
    if (!machine && loopback.test(path)) {
      found.set(path, { path, type: 'Web' });
      return;
    }
    if (explicit && cwd && !isLocal(path) && !/^[\\/]|:/.test(path)) path = cwd.replace(/[\\/]+$/, '') + '/' + path;
    if (!isLocal(path)) return;
    if (VIDEO_EXT_RE.test(path)) found.set(path, { path, type: 'Video', machine: machine || null });
    else if (AUDIO_EXT_RE.test(path)) found.set(path, { path, type: 'Audio', machine: machine || null });
    else if (MODEL3D_EXT_RE.test(path)) found.set(path, { path, type: '3D', machine: machine || null });
    else if (!machine && /\.(md|markdown)$/i.test(path)) found.set(path, { path, type: 'Document', machine: null });
    else if (!machine && page.test(path)) found.set(path, { path, type: 'HTML', machine: null });
  };
  const tokens = /\]\(<?([^)\r\n]+?)>?\)|[\x60"]([^\x60"\r\n]+)[\x60"]|(?:^|[\s(])((?:https?:\/\/|file:\/\/\/|[a-z]:[\\/]|\/(?!\/))[^\s<>"'\x60)]+)/gim;
  for (const m of src.matchAll(tokens)) add(m[1] || m[2] || m[3].replace(/[.,;]+$/, ''), !!m[1]);
  return [...found.values()];
}

export function previewLinks(text, machine, cwd = '') {
  if (machine || !text) return [];
  return mediaPreviewLinks(text, null, cwd).map(({ path, type }) => ({ path, type }));
}

export function reviewDraft(draft, result) {
  if (result?.mode || result?.rangeStart != null || result?.bone || result?.actionTag) {
    return formatStudioReviewDraft(draft, result);
  }
  const context = result.source + (result.time ? ' @ ' + result.time : '');
  return [draft, context, result.note, 'Attached: marked reference + mask (white = edit area).'].filter(Boolean).join('\n');
}
