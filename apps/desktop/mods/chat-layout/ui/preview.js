import { trackVideo } from './inline-video.js';
import { runViewer } from './preview-session.js';
import { appHome, checking, exec, notify, setShared, shared, window as appWindow } from 'herdr';
import { TARGET_KEY } from '../lib/channels.js';
import { appendAttachments, MAX_ATTACHMENTS } from '../lib/composer-actions.js';
import { updateActiveDraft } from '../lib/draft-sync.js';
import { mediaKindOf } from '../lib/media-kinds.js';
import { applyStudioReviewToComposer, launchMediaStudio } from '../lib/media-studio.js';
import { reviewDraft } from '../lib/preview.js';
import { enabled } from '../lib/preview-config.js';

let _cachedPlatform = null;
const hostPlatform = () => (_cachedPlatform ??= String(appWindow()?.platform || ''));
export const canPreview = () => enabled && hostPlatform() === 'windows';
export const canMediaStudio = () => true;

export function openMediaStudio(view, cx, artOrPath = '', opts = {}) {
  if (checking()) return;
  const raw = typeof artOrPath === 'string' ? { path: artOrPath } : (artOrPath || {});
  const path = String(raw.path || raw.src || '').trim();
  if (!path) return;
  const machine = opts.machine ?? raw.machine ?? null;
  const mode = opts.mode || raw.kind || mediaKindOf(path);
  const addr = shared(TARGET_KEY);
  cx.spawn(async (nextCx) => {
    try {
      const result = await launchMediaStudio({ path, machine, mode, appHome, exec });
      if (!result) return;
      applyStudioReviewToComposer(view, result, addr, nextCx, {
        shared, setShared, targetKey: TARGET_KEY, maxAttachments: MAX_ATTACHMENTS,
        appendAttachments, updateActiveDraft, notify,
      });
    } catch (error) {
      notify({ level: 'error', title: 'Media Studio', body: String(error?.message || error) });
    }
  });
}

export function openPreview(view, cx, path = '', slot = null) {
  if (!canPreview()) {
    if (path) openMediaStudio(view, cx, path);
    return;
  }
  const addr = shared(TARGET_KEY);
  const args = slot ? [path, 'inline'] : [path];
  cx.spawn(async cx => {
    try {
      const result = await runViewer(exec, appHome() + '/mods/chat-layout/preview-bin/HerdrPreview.exe', args,
        slot ? socket => trackVideo(view, cx, slot, socket) : null);
      if (!result) return;
      if (!view.ta || !addr || addr !== shared(TARGET_KEY) || view.lastAddr !== addr ||
          view.attachments.length + result.paths.length > MAX_ATTACHMENTS) {
        notify({ level: 'warning', title: 'Review saved outside draft', body: result.paths.join('\n') });
        return;
      }
      appendAttachments(view, result.paths, cx);
      const draft = reviewDraft(view.draft, result);
      updateActiveDraft(view, addr, draft, { setShared });
      view.syncingDraft = true;
      try { view.ta.set_value(draft); } finally { view.syncingDraft = false; }
      view.focusComposer(cx);
      cx.notify();
    } catch (error) {
      notify({ level: 'error', title: 'Preview', body: String(error.message || error) });
    } finally {
      if (slot && view.inlineVideo === slot) { view.inlineVideo = null; cx.notify(); }
    }
  });
}
