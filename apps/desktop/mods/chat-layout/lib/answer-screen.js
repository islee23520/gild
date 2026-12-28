import { stripAnsi } from './format.js';

const NUM_OPT_RE = /^\s*(?:[│┃┆║]\s*)?(?:([❯›▸>●◉])\s+|(?:[*•○]\s+))?(\d{1,2})[.)]\s+(.+?)\s*$/;
const CHECK_OPT_RE = /^\s*(?:[│┃┆║]\s*)?(?:([❯›▸>])\s+)?(?:\[([ xX])\]|(☐|☑))\s+(.+?)\s*$/;
const SPINNER_RE = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]/g;
const FOOTER_NOISE_RE = /(?:^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]|\bWORKING\b|\bREADY\b|\bctx\s+\d+%|G[57][hd]\s+\d+%|codex\s+\d)/i;

export const ACTIVE_WORK_RE = /esc to (?:cancel|interrupt)|Thought for \d|Ran \d+ |\bWORKING\b|Running command\.\.\./i;
export const SUBMIT_CONFIRM_RE = /(?:submit\s+(?:answers?|all|responses?)|confirm\s+(?:and\s+)?(?:submit|answers?)|press\s+enter\s+to\s+(?:submit|confirm|continue)|enter\s+to\s+(?:submit|confirm)|review\s+your\s+answers|ready\s+to\s+submit|✓\s*submit\b|답변\s*제출|제출하시겠습니까|확인\s*후\s*제출)/i;

export const cleanScreenLines = (rawScreen, maxLines = 28) =>
  stripAnsi(String(rawScreen || ''))
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim().length > 0)
    .slice(-maxLines);

export const detectCursorIndex = (rawScreen) => {
  const lines = cleanScreenLines(rawScreen, 32);
  let cur = [];
  const groups = [];
  for (const ln of lines) {
    const nm = NUM_OPT_RE.exec(ln);
    if (nm) {
      const idx = Number(nm[2]);
      const cursor = Boolean(nm[1]);
      if (cur.length === 0 && idx === 1) cur.push({ cursor });
      else if (cur.length > 0 && idx === cur.length + 1) cur.push({ cursor });
      else {
        if (cur.length >= 2) groups.push(cur);
        cur = idx === 1 ? [{ cursor }] : [];
      }
      continue;
    }
    const cm = CHECK_OPT_RE.exec(ln);
    if (cm) {
      cur.push({ cursor: Boolean(cm[1]) });
      continue;
    }
    if (cur.length >= 2) groups.push(cur);
    cur = [];
  }
  if (cur.length >= 2) groups.push(cur);
  const best = groups[groups.length - 1];
  if (!best) return 0;
  const hit = best.findIndex((o) => o.cursor);
  return hit >= 0 ? hit : 0;
};

export const screenFingerprint = (rawScreen) =>
  cleanScreenLines(rawScreen, 24)
    .filter((l) => !FOOTER_NOISE_RE.test(l))
    .map((l) => l.replace(SPINNER_RE, '').trim())
    .filter(Boolean)
    .join('\n');

export const retargetKeysFromCursor = (keys = [], curCursor = 0) => {
  const list = Array.isArray(keys) ? keys.filter(Boolean) : [];
  const cur = Number.isInteger(curCursor) && curCursor >= 0 ? curCursor : 0;
  if (!list.length || cur === 0) return list;
  let leadDown = 0;
  while (leadDown < list.length && list[leadDown] === 'down') leadDown += 1;
  const rest = list.slice(leadDown);
  if (!rest.length || !['enter', 'return', 'space'].includes(rest[0])) return list;
  const delta = leadDown - cur;
  const nav = delta > 0
    ? Array.from({ length: delta }, () => 'down')
    : (delta < 0 ? Array.from({ length: -delta }, () => 'up') : []);
  return [...nav, ...rest];
};

export const splitPacedKeyChunks = (keys = []) =>
  (Array.isArray(keys) ? keys : [])
    .map((k) => String(k || '').trim())
    .filter(Boolean)
    .map((k) => [k]);

export const keySettleDelayMs = (key, baseMs = 28) =>
  (key === 'enter' || key === 'return' || key === 'space' ? Math.max(baseMs, 55) : baseMs);

export const needsSubmitConfirm = (rawScreen) => {
  const lines = cleanScreenLines(rawScreen, 12).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  const tail = lines.join('\n');
  if (ACTIVE_WORK_RE.test(tail)) return false;
  return SUBMIT_CONFIRM_RE.test(tail);
};

export const waitForScreenTransition = async (readScreenFn, prevFp, sleepFn, { maxWaitMs = 1400, pollMs = 180 } = {}) => {
  if (typeof readScreenFn !== 'function' || typeof sleepFn !== 'function') return '';
  const rounds = Math.max(1, Math.ceil(maxWaitMs / Math.max(50, pollMs)));
  let latest = '';
  for (let i = 0; i < rounds; i += 1) {
    await sleepFn(pollMs);
    latest = String(await readScreenFn().catch(() => '') || '');
    if (ACTIVE_WORK_RE.test(latest)) return latest;
    const fp = screenFingerprint(latest);
    if (fp && fp !== prevFp) return latest;
  }
  return latest;
};
