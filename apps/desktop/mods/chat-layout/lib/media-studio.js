import { stageMediaFileLocally } from './audio-player.js';
import { emitComposerInsert } from './composer-insert.js';
import { formatStudioReviewDraft, mediaKindOf } from './media-kinds.js';
import { stageGltfSiblings } from './model3d-meta.js';
import { execPythonProbe } from './py-transport.js';

const resolveBase = (appHome) => String(typeof appHome === 'function' ? appHome() : (appHome || '')).replace(/[\\/]+$/, '');

export const studioServerScriptPath = (appHome) => `${resolveBase(appHome)}/mods/chat-layout/studio/server.py`;

export const parseStudioResult = (stdout) => {
  const raw = String(stdout || '').trim();
  if (!raw) return null;
  const lines = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith('{')) continue;
    try {
      const obj = JSON.parse(lines[i]);
      if (obj && typeof obj === 'object') return obj;
    } catch {}
  }
  return null;
};

export const launchMediaStudio = async ({
  path,
  machine = null,
  mode = 'auto',
  appHome,
  exec,
  timeout = 1800000,
}) => {
  const base = resolveBase(appHome);
  const staged = await stageMediaFileLocally({ path, machine, appHome: base, exec });
  if (!staged.ok) throw new Error(staged.error || '미디어 파일을 준비하지 못했습니다.');
  if (machine && String(staged.localPath || '').toLowerCase().endsWith('.gltf')) {
    await stageGltfSiblings({ remotePath: path, localPath: staged.localPath, machine, appHome: base, exec });
  }
  const effMode = mode === 'auto' ? mediaKindOf(path) : mode;
  const scriptPath = studioServerScriptPath(base);
  const args = [
    '--file', staged.localPath,
    '--source', String(path || staged.localPath),
    '--mode', effMode,
    '--app-home', base,
  ];
  const res = await execPythonProbe({ exec, scriptPath, args, machine: null, timeout, appHomePath: base });
  if (!res) throw new Error('Media Review Studio 실행에 실패했습니다.');
  if (res.code !== 0) {
    throw new Error(String(res.stderr || `Studio exited with code ${res.code}`).trim().slice(0, 260));
  }
  return parseStudioResult(res.stdout);
};

export const applyStudioReviewToComposer = (view, result, addr, cx, {
  shared, setShared, targetKey, maxAttachments, appendAttachments, updateActiveDraft, notify,
}) => {
  if (!result) return false;
  const paths = Array.isArray(result.paths) ? result.paths.filter(Boolean) : [];
  const activeAddr = shared(targetKey);
  if (!addr || addr !== activeAddr) {
    notify?.({
      level: 'warning',
      title: '리뷰가 드래프트 밖에 저장됨',
      body: paths.length ? paths.join('\n') : formatStudioReviewDraft('', result),
    });
    return false;
  }
  // When launched from an overlay/sidebar view (e.g. image-viewer or artifact-sidebar),
  // hand off both draft text and annotated PNG attachments to the active feed composer.
  if (!view?.ta || view.lastAddr !== addr) {
    const snippet = formatStudioReviewDraft('', result);
    if (paths.length <= maxAttachments && emitComposerInsert(setShared, addr, snippet, { sharedFn: shared, attachments: paths })) {
      cx?.notify?.();
      return true;
    }
    notify?.({
      level: 'warning',
      title: '리뷰가 드래프트 밖에 저장됨',
      body: paths.length ? paths.join('\n') : snippet,
    });
    return false;
  }
  if ((view.attachments?.length || 0) + paths.length > maxAttachments) {
    notify?.({
      level: 'warning',
      title: '리뷰가 드래프트 밖에 저장됨',
      body: paths.length ? paths.join('\n') : formatStudioReviewDraft('', result),
    });
    return false;
  }
  if (paths.length > 0) appendAttachments(view, paths, cx);
  const draft = formatStudioReviewDraft(view.draft, result);
  updateActiveDraft(view, addr, draft, { setShared });
  view.syncingDraft = true;
  try { view.ta.set_value(draft); } finally { view.syncingDraft = false; }
  view.focusComposer?.(cx);
  cx?.notify?.();
  return true;
};
