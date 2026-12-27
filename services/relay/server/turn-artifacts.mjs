import path from 'node:path';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
const DOC_EXTS = new Set(['.md', '.markdown', '.txt', '.pdf', '.html', '.htm']);
const FILE_EXTS = new Set(['.json', '.diff', '.patch', '.csv', '.yaml', '.yml', '.log']);
const EXT_RE = '(?:png|jpe?g|webp|gif|svg|md|markdown|txt|pdf|json|html?|diff|patch|csv|ya?ml|log)';
const PATH_RE = new RegExp(
  `(?:file:\\/\\/)?((?:\\/?[A-Za-z]:[\\\\/]|\\/[A-Za-z0-9._~@%+-]+\\/)(?:[A-Za-z0-9._~@%+-]+[\\\\/])*[A-Za-z0-9._~@%+-]+\\.${EXT_RE})`,
  'gi',
);
const TRAVERSAL_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

const normalizePath = (raw) => {
  let s = String(raw || '').trim().replace(/[),.;:`'"]+$/, '');
  if (!s || /^https?:\/\//i.test(s)) return '';
  if (/^file:\/\//i.test(s)) {
    s = s.slice(7);
    try { s = decodeURIComponent(s); } catch {}
  }
  if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
  if (!s || TRAVERSAL_RE.test(s)) return '';
  return s;
};

const extOfPath = (p) => path.posix.extname(String(p || '').replace(/\\/g, '/')).toLowerCase();
const baseOfPath = (p) => path.posix.basename(String(p || '').replace(/\\/g, '/'));

const kindForPath = (p, explicit = '') => {
  const ex = String(explicit || '').toLowerCase();
  if (ex === 'image' || ex === 'doc' || ex === 'file') return ex;
  const ext = extOfPath(p);
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (DOC_EXTS.has(ext)) return 'doc';
  return 'file';
};

export const extractTurnAttachments = (turn, defaultMachine = null) => {
  const media = [];
  const artifacts = [];
  const seenMedia = new Set();
  const seenArt = new Set();
  const seenIds = new Set();
  const defMach = turn?.machine || defaultMachine || null;

  const pushEntry = (rawPath, meta = {}) => {
    const p = normalizePath(rawPath);
    if (!p) return;
    const ext = extOfPath(p);
    const isImg = IMAGE_EXTS.has(ext) || meta.kind === 'image';
    if (!isImg && !DOC_EXTS.has(ext) && !FILE_EXTS.has(ext) && !meta.explicit) return;
    const mach = meta.machine || defMach;
    const id = String(meta.id || '').trim();
    const dedupKey = `${mach || ''}|${p.replace(/\\/g, '/').toLowerCase()}`;
    const name = String(meta.name || meta.title || meta.label || baseOfPath(p) || p).trim();
    const kind = kindForPath(p, isImg ? 'image' : meta.kind);

    if (isImg) {
      if (seenMedia.has(dedupKey) || (id && seenIds.has(`m:${id}`))) return;
      seenMedia.add(dedupKey);
      if (id) seenIds.add(`m:${id}`);
      media.push({ ...(id ? { id } : {}), path: p, name, label: name, machine: mach, ...(meta.mime ? { mime: meta.mime } : {}) });
    }
    if (seenArt.has(dedupKey) || (id && seenIds.has(`a:${id}`))) return;
    seenArt.add(dedupKey);
    if (id) seenIds.add(`a:${id}`);
    artifacts.push({
      ...(id ? { id } : {}),
      name,
      title: name,
      path: p,
      kind,
      machine: mach,
      ...(meta.mime ? { mime: meta.mime } : {}),
      ...(typeof meta.size === 'number' ? { size: meta.size } : {}),
      ...(meta.originSender ? { originSender: meta.originSender } : {}),
      ...(meta.originChannel ? { originChannel: meta.originChannel } : {}),
      ...(meta.originMsgId ? { originMsgId: meta.originMsgId } : {}),
      ...(meta.at ? { at: meta.at } : {}),
      ...(meta.requestFeedback === true ? { requestFeedback: true } : {}),
      ...(meta.summary ? { summary: String(meta.summary).slice(0, 240) } : {}),
    });
  };

  for (const list of [turn?.artifacts, turn?.media, turn?.attachments]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string') pushEntry(item, { explicit: true });
      else if (item && typeof item === 'object') {
        pushEntry(item.path || item.src || item.file, { ...item, explicit: true });
      }
    }
  }

  const text = String(turn?.text || '');
  if (text) {
    PATH_RE.lastIndex = 0;
    let m;
    while ((m = PATH_RE.exec(text)) !== null) {
      const before = text.slice(Math.max(0, m.index - 80), m.index);
      if (/https?:\/(?:\/[^\s"'<>()]*)?$/i.test(before)) continue;
      pushEntry(m[1]);
      if (artifacts.length >= 12) break;
    }
  }
  return { media, artifacts };
};
