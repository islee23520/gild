const FILE_MENTION_RE = /@([^\s@]*)$/;
const EMAIL_BEFORE_RE = /[A-Za-z0-9._%+-]/;
const TTL_MS = 20000;
const MAX_RESULTS = 40;

export const detectFileMention = (draft, manualOpen = false, dismissedAt = null, cursor = null) => {
  const s = String(draft || '');
  if (!manualOpen && dismissedAt !== null && dismissedAt === s) {
    return { open: false, query: '', startIndex: -1, endIndex: -1 };
  }
  const end = Number.isInteger(cursor) && cursor >= 0 && cursor <= s.length ? cursor : s.length;
  const prefix = s.slice(0, end);
  const m = FILE_MENTION_RE.exec(prefix);
  if (m) {
    const query = m[1] || '';
    const startIndex = end - query.length - 1;
    const before = startIndex > 0 ? prefix[startIndex - 1] : '';
    if (!before || !EMAIL_BEFORE_RE.test(before)) {
      return { open: true, query, startIndex, endIndex: end };
    }
  }
  if (manualOpen) return { open: true, query: '', startIndex: end, endIndex: end };
  return { open: false, query: '', startIndex: -1, endIndex: -1 };
};

const isAbsPath = (p) => p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:[/\\]/.test(p);

export const resolveFileProbeCwd = (target, fallbackCwd = '', nativeCwd = '') => {
  if (target?.isDori) return '';
  const nCwd = String(nativeCwd || '').trim();
  if (nCwd && isAbsPath(nCwd)) return nCwd;
  const tCwd = String(target?.cwd || '').trim();
  const fb = String(fallbackCwd || '').trim();
  const tFolder = String(target?.folder || '').trim();
  if (tCwd && isAbsPath(tCwd)) return tCwd;
  if (fb && isAbsPath(fb)) return fb;
  return tCwd || fb || tFolder || '';
};

export const fileCacheKey = (target, fallbackCwd = '', nativeCwd = '') => {
  const machine = target?.isDori ? 'local' : (target?.machine || (target?.address?.includes('/') ? target.address.split('/')[0] : 'local'));
  return `${machine || 'local'}|${resolveFileProbeCwd(target, fallbackCwd, nativeCwd)}`;
};

export class FileCatalog {
  constructor() {
    this.cache = new Map();
    this.inFlight = new Map();
    this.lastFilter = null;
  }

  hasEntry(key) {
    return this.cache.has(key);
  }

  getFresh(key) {
    const entry = this.cache.get(key);
    if (!entry || (Date.now() - entry.at) > TTL_MS) return null;
    return entry.files;
  }

  getAny(key) {
    return this.cache.get(key)?.files || [];
  }

  getFiltered(key, query = '') {
    const entry = this.cache.get(key);
    const files = entry?.files || [];
    const q = String(query || '');
    const prev = this.lastFilter;
    if (prev && prev.key === key && prev.query === q && prev.files === files) return prev.result;
    const result = entry?.index ? filterIndexedFiles(entry.index, q) : filterFileCandidates(files, q);
    this.lastFilter = { key, query: q, files, result };
    return result;
  }

  isLoading(key) {
    return this.inFlight.has(key);
  }

  async load(key, loader, force = false) {
    if (!force) {
      const fresh = this.getFresh(key);
      if (fresh) return fresh;
    }
    if (this.inFlight.has(key)) return this.inFlight.get(key);
    const p = Promise.resolve()
      .then(loader)
      .then((list) => {
        const files = Array.isArray(list) ? list : [];
        this.cache.set(key, { at: Date.now(), files, index: buildFileIndex(files) });
        return files;
      })
      .catch(() => this.getAny(key))
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, p);
    return p;
  }
}

const isSubseq = (needle, hay) => {
  let ni = 0;
  for (let hi = 0; hi < hay.length && ni < needle.length; hi += 1) {
    if (hay[hi] === needle[ni]) ni += 1;
  }
  return ni === needle.length;
};

const baseNameOf = (p) => {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
};

const pathDepth = (s) => {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) if (s.charCodeAt(i) === 47) n += 1;
  return n;
};

const cmpAscii = (a, b) => (a < b ? -1 : (a > b ? 1 : 0));

const buildFileIndex = (files = []) => {
  const list = Array.isArray(files) ? files : [];
  const entries = new Array(list.length);
  for (let i = 0; i < list.length; i += 1) {
    const p = String(list[i] || '').replace(/\\/g, '/');
    const pl = p.toLowerCase();
    entries[i] = { p, pl, bl: baseNameOf(pl), d: pathDepth(p) };
  }
  const defaultTop = entries.slice()
    .sort((a, b) => (a.d - b.d) || cmpAscii(a.p, b.p))
    .slice(0, MAX_RESULTS)
    .map((x) => x.p);
  return { entries, defaultTop };
};

const filterIndexedFiles = (index, query = '') => {
  const q = String(query || '').trim().toLowerCase().replace(/\\/g, '/');
  if (!q) return index.defaultTop;
  const entries = index.entries;
  const direct = [];
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    let score = 0;
    if (e.bl === q) score = 100;
    else if (e.bl.startsWith(q)) score = 85;
    else if (e.pl.startsWith(q)) score = 75;
    else if (e.bl.includes(q)) score = 60;
    else if (e.pl.includes(q)) score = 45;
    if (score > 0) direct.push({ p: e.p, score });
  }
  if (direct.length < MAX_RESULTS) {
    const needFuzzy = MAX_RESULTS * 2 - direct.length;
    let fuzzyCount = 0;
    for (let i = 0; i < entries.length && fuzzyCount < needFuzzy; i += 1) {
      const e = entries[i];
      if (!e.pl.includes(q) && isSubseq(q, e.pl)) {
        direct.push({ p: e.p, score: 25 });
        fuzzyCount += 1;
      }
    }
  }
  return direct
    .sort((a, b) => (b.score - a.score) || (a.p.length - b.p.length) || cmpAscii(a.p, b.p))
    .slice(0, MAX_RESULTS)
    .map((x) => x.p);
};

export const filterFileCandidates = (files = [], query = '') =>
  filterIndexedFiles(buildFileIndex(files), query);

export const spliceFileMention = (draft, det, filePath) => {
  const s = String(draft || '');
  const fp = String(filePath || '').trim();
  if (!fp) return { text: s, cursor: s.length };
  const token = /\s/.test(fp) ? `@"${fp}"` : `@${fp}`;
  if (det && det.startIndex >= 0 && det.endIndex >= det.startIndex && s[det.startIndex] === '@') {
    const before = s.slice(0, det.startIndex);
    const after = s.slice(det.endIndex);
    const trail = after.startsWith(' ') ? '' : ' ';
    return { text: `${before}${token}${trail}${after}`, cursor: before.length + token.length + 1 };
  }
  const at = det && det.startIndex >= 0 && det.startIndex <= s.length ? det.startIndex : s.length;
  const before = s.slice(0, at);
  const after = s.slice(at);
  const sep = before && !/[\s(\[{,:]$/.test(before) ? ' ' : '';
  const trail = after.startsWith(' ') ? '' : ' ';
  return { text: `${before}${sep}${token}${trail}${after}`, cursor: before.length + sep.length + token.length + 1 };
};

export const applyFileMentionInsert = (draft, det, filePath) => spliceFileMention(draft, det, filePath).text;
