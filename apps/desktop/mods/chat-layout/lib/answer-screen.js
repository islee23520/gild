import { stripAnsi } from './format.js';

const NUM_OPT_RE = /^\s*(?:[│┃┆║]\s*)?(?:([❯›▸>●◉])\s+|(?:[*•○]\s+))?(\d{1,2})[.)]\s+(.+?)\s*$/;
const CHECK_OPT_RE = /^\s*(?:[│┃┆║]\s*)?(?:([❯›▸>])\s+)?(?:\[([ xX])\]|(☐|☑))\s+(.+?)\s*$/;
const SPINNER_RE = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]/g;
const CURSOR_GLYPH_RE = /^(\s*(?:[│┃┆║]\s*)?)[❯›▸>●◉*•○]\s+/;
const FOOTER_NOISE_RE = /(?:^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷●◉○]\s*(?:WORKING|READY)\b|\bctx\s+\d+%|G[57][hd]\s+\d+%|codex\s+\d)/i;
const BREAK_LINE_RE = /^\s*(?:[─━═┄┈\-_]{6,}|[?؟]\s|esc to |↑|↓|enter to |space to |tab to )/i;

export const ACTIVE_WORK_RE = /(?:^|\s)(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s*(?:Generating|Thinking|Running|Reading|Editing|Searching|Executing|Building)|Generating\.\.\.|Thinking\.\.\.|Running command\.\.\.)/im;
export const SUBMIT_CONFIRM_RE = /(?:submit\s+(?:answers?|all|responses?)|confirm\s+(?:and\s+)?(?:submit|answers?)|press\s+enter\s+to\s+(?:submit|confirm|continue)|enter\s+to\s+(?:submit|confirm)|review\s+your\s+answers|ready\s+to\s+submit|✓\s*submit\b|^[❯›▸>]\s*(?:✓\s*)?(?:(?:submit|confirm)\b|제출(?:\s|$))|답변\s*제출|제출하시겠습니까|확인\s*후\s*제출)/im;

export const cleanScreenLines = (rawScreen, maxLines = 28) =>
  stripAnsi(String(rawScreen || ''))
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim().length > 0)
    .slice(-maxLines);

export const detectCursorIndex = (rawScreen) => {
  const lines = cleanScreenLines(rawScreen, 40);
  let cur = [];
  let wrapSkip = 0;
  const groups = [];
  for (const ln of lines) {
    const nm = NUM_OPT_RE.exec(ln);
    if (nm) {
      const idx = Number(nm[2]);
      const cursor = Boolean(nm[1]);
      wrapSkip = 0;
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
      wrapSkip = 0;
      cur.push({ cursor: Boolean(cm[1]) });
      continue;
    }
    if (cur.length > 0 && !BREAK_LINE_RE.test(ln) && wrapSkip < 6) {
      wrapSkip += 1;
      continue;
    }
    if (cur.length >= 2) groups.push(cur);
    cur = [];
    wrapSkip = 0;
  }
  if (cur.length >= 2) groups.push(cur);
  const best = groups[groups.length - 1];
  if (best) {
    const hit = best.findIndex((o) => o.cursor);
    return hit >= 0 ? hit : 0;
  }
  const plain = [];
  for (const ln of lines.slice(-18)) {
    if (FOOTER_NOISE_RE.test(ln) || BREAK_LINE_RE.test(ln)) {
      if (plain.length >= 2 && plain.some((o) => o.cursor)) break;
      plain.length = 0;
      continue;
    }
    const pm = /^\s*([❯›▸>])\s+\S/.exec(ln);
    if (pm) plain.push({ cursor: true });
    else if (/^\s{2,}\S/.test(ln)) plain.push({ cursor: false });
    else if (plain.length >= 2 && plain.some((o) => o.cursor)) break;
    else plain.length = 0;
  }
  if (plain.length >= 2 && plain.some((o) => o.cursor)) {
    const hit = plain.findIndex((o) => o.cursor);
    return hit >= 0 ? hit : 0;
  }
  return 0;
};

export const screenFingerprint = (rawScreen) =>
  cleanScreenLines(rawScreen, 24)
    .filter((l) => !FOOTER_NOISE_RE.test(l))
    .map((l) => l.replace(SPINNER_RE, '').trim())
    .filter(Boolean)
    .join('\n');

export const promptContentFingerprint = (rawScreen) =>
  cleanScreenLines(rawScreen, 28)
    .filter((l) => !FOOTER_NOISE_RE.test(l))
    .map((l) => l.replace(SPINNER_RE, '').replace(CURSOR_GLYPH_RE, '$1').trim())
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

export const toHerdrSendKey = (raw) => {
  const k = String(raw || '').trim().toLowerCase();
  if (!k) return '';
  if (k === 'esc') return 'escape';
  if (k === 'return') return 'enter';
  return k.includes('+') ? k.replace(/\+/g, '-') : k;
};

export const createKeySender = ({ runFn = null, hcFn = null, target = null } = {}) => {
  const addr = typeof target === 'string' ? target : String(target?.address || '');
  const hasView = Boolean(typeof runFn === 'function' && addr && (target?.paneId || target?.tabId));
  return async (key) => {
    const k = String(key || '').trim();
    if (!k) return { code: 0, stdout: '', stderr: '' };
    if (hasView) {
      try {
        runFn('terminal.send_key', { terminal: addr, keys: toHerdrSendKey(k) });
        return { code: 0, stdout: '', stderr: '' };
      } catch {}
    }
    if (typeof hcFn === 'function') return hcFn(['keys', addr, k]);
    return { code: 1, stdout: '', stderr: 'no key transport' };
  };
};

export const keySettleDelayMs = (key, baseMs = 55) =>
  (key === 'enter' || key === 'return' || key === 'space' ? Math.max(baseMs, baseMs >= 55 ? 110 : 55) : baseMs);

export const needsSubmitConfirm = (rawScreen) => {
  const all = cleanScreenLines(rawScreen, 16);
  if (!all.length) return false;
  if (ACTIVE_WORK_RE.test(all.join('\n'))) return false;
  const lines = all.filter((l) => !FOOTER_NOISE_RE.test(l)).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  return SUBMIT_CONFIRM_RE.test(lines.join('\n'));
};

export const waitForScreenTransition = async (readScreenFn, prevFp, sleepFn, { maxWaitMs = 1600, pollMs = 180 } = {}) => {
  if (typeof readScreenFn !== 'function' || typeof sleepFn !== 'function') return '';
  const rounds = Math.max(1, Math.ceil(maxWaitMs / Math.max(50, pollMs)));
  let latest = '';
  for (let i = 0; i < rounds; i += 1) {
    await sleepFn(pollMs);
    latest = String(await readScreenFn().catch(() => '') || '');
    const fp = promptContentFingerprint(latest);
    if (fp && fp !== prevFp) return latest;
    if (ACTIVE_WORK_RE.test(latest) && !needsSubmitConfirm(latest)) return latest;
  }
  return latest;
};

export const verifyAndConfirmSubmission = async ({
  readScr, initialFp, sendPacedFn, sendRawKeyFn, retryKeys = null, sleepFn, vDelay = 240,
} = {}) => {
  if (typeof readScr !== 'function' || typeof sleepFn !== 'function') return { delivered: true };
  let retried = false;
  for (let pass = 0; pass < 4; pass += 1) {
    await sleepFn(pass === 0 ? vDelay : 280);
    const scr = String(await readScr().catch(() => '') || '');
    if (!scr) return { delivered: true };
    if (needsSubmitConfirm(scr)) {
      await sendRawKeyFn?.('enter');
      continue;
    }
    const curFp = promptContentFingerprint(scr);
    if (initialFp && curFp === initialFp) {
      if (!retried && Array.isArray(retryKeys) && retryKeys.length && typeof sendPacedFn === 'function') {
        retried = true;
        const aligned = retargetKeysFromCursor(retryKeys, detectCursorIndex(scr));
        await sendPacedFn(aligned);
        continue;
      }
      if (pass >= 1) return { delivered: false, reason: 'prompt-unchanged' };
      continue;
    }
    if (ACTIVE_WORK_RE.test(scr)) return { delivered: true };
    return { delivered: true };
  }
  const finalScr = String(await readScr().catch(() => '') || '');
  if (!finalScr) return { delivered: true };
  if (needsSubmitConfirm(finalScr)) return { delivered: false, reason: 'submit-pending' };
  return { delivered: !initialFp || promptContentFingerprint(finalScr) !== initialFp };
};
