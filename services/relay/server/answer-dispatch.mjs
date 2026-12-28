const ANSI_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const NUM_OPT_RE = /^\s*(?:[│┃┆║]\s*)?(?:([❯›▸>●◉])\s+|(?:[*•○]\s+))?(\d{1,2})[.)]\s+(.+?)\s*$/;
const CHECK_OPT_RE = /^\s*(?:[│┃┆║]\s*)?(?:([❯›▸>])\s+)?(?:\[([ xX])\]|(☐|☑))\s+(.+?)\s*$/;
const SPINNER_RE = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]/g;
const CURSOR_GLYPH_RE = /^(\s*(?:[│┃┆║]\s*)?)[❯›▸>●◉*•○]\s+/;
const FOOTER_NOISE_RE = /(?:^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]|\bWORKING\b|\bREADY\b|\bctx\s+\d+%|G[57][hd]\s+\d+%|codex\s+\d)/i;
const BREAK_LINE_RE = /^\s*(?:[─━═┄┈\-_]{6,}|[?؟]\s|esc to |↑|↓|enter to |space to |tab to )/i;
const ACTIVE_WORK_RE = /esc to (?:cancel|interrupt)|Thought for \d|Ran \d+ |\bWORKING\b|Running command\.\.\./i;
const SUBMIT_CONFIRM_RE = /(?:submit\s+(?:answers?|all|responses?)|confirm\s+(?:and\s+)?(?:submit|answers?)|press\s+enter\s+to\s+(?:submit|confirm|continue)|enter\s+to\s+(?:submit|confirm)|review\s+your\s+answers|ready\s+to\s+submit|✓\s*submit\b|^[❯›▸>]\s*(?:✓\s*)?(?:(?:submit|confirm)\b|제출(?:\s|$))|답변\s*제출|제출하시겠습니까|확인\s*후\s*제출)/im;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cleanLines = (rawScreen, maxLines = 28) =>
  String(rawScreen || '').replace(ANSI_RE, '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim().length > 0).slice(-maxLines);

export const detectRelayCursorIndex = (rawScreen) => {
  const lines = cleanLines(rawScreen, 40);
  let cur = [], wrapSkip = 0;
  const groups = [];
  for (const ln of lines) {
    const nm = NUM_OPT_RE.exec(ln);
    if (nm) {
      wrapSkip = 0;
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
      wrapSkip = 0;
      cur.push({ cursor: Boolean(cm[1]) });
      continue;
    }
    if (cur.length > 0 && !BREAK_LINE_RE.test(ln) && wrapSkip < 4) {
      wrapSkip += 1;
      continue;
    }
    if (cur.length >= 2) groups.push(cur);
    cur = []; wrapSkip = 0;
  }
  if (cur.length >= 2) groups.push(cur);
  const best = groups[groups.length - 1];
  if (!best) return 0;
  const hit = best.findIndex((o) => o.cursor);
  return hit >= 0 ? hit : 0;
};

export const relayScreenFingerprint = (rawScreen) =>
  cleanLines(rawScreen, 28)
    .filter((l) => !FOOTER_NOISE_RE.test(l))
    .map((l) => l.replace(SPINNER_RE, '').replace(CURSOR_GLYPH_RE, '$1').trim())
    .filter(Boolean)
    .join('\n');

export const retargetRelayKeys = (keys = [], curCursor = 0) => {
  const list = (Array.isArray(keys) ? keys : []).map((k) => String(k || '').trim()).filter(Boolean);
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

export const needsRelaySubmitConfirm = (rawScreen) => {
  const lines = cleanLines(rawScreen, 12).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  const tail = lines.join('\n');
  if (ACTIVE_WORK_RE.test(tail)) return false;
  return SUBMIT_CONFIRM_RE.test(tail);
};

export const splitPacedKeyChunks = (keys = []) =>
  (Array.isArray(keys) ? keys : [])
    .map((k) => String(k || '').trim())
    .filter(Boolean)
    .map((k) => [k]);

const keyDelay = (k, baseMs = 55) => (k === 'enter' || k === 'return' || k === 'space' ? Math.max(baseMs, 110) : Math.max(baseMs, 50));

const sendPaced = async (bridge, address, keys, settleMs = 55, sleepFn = sleep) => {
  const chunks = splitPacedKeyChunks(keys);
  let last = { code: 0, stdout: '', stderr: '' };
  for (let i = 0; i < chunks.length; i += 1) {
    last = await bridge.sendKeys(address, chunks[i]);
    if (last?.code !== 0) return last;
    if (i < chunks.length - 1) await sleepFn(keyDelay(chunks[i][0], settleMs));
  }
  return last;
};

const waitTransition = async (bridge, address, prevFp, sleepFn, { maxWaitMs, pollMs }) => {
  if (!bridge.readScreen) {
    await sleepFn(pollMs);
    return;
  }
  const rounds = Math.max(1, Math.ceil(maxWaitMs / Math.max(50, pollMs)));
  for (let r = 0; r < rounds; r += 1) {
    await sleepFn(pollMs);
    const scr = await bridge.readScreen(address, 32).catch(() => '');
    if (ACTIVE_WORK_RE.test(scr)) return;
    const fp = relayScreenFingerprint(scr);
    if (fp && fp !== prevFp) return;
  }
};

export const handleChatAnswer = async ({ body, bridge, sleepFn = sleep }) => {
  const address = String(body?.address || '').trim();
  const steps = Array.isArray(body?.steps) ? body.steps : [];
  if (!address || address.startsWith('dori://') || steps.length === 0) {
    return { status: 400, payload: { ok: false, error: 'address and steps required' } };
  }
  const remote = address.includes('/');
  const paceMs = remote ? 65 : 55;
  const pollMs = remote ? 200 : 120;
  const maxWaitMs = remote ? 1600 : 950;
  const writeInDelay = remote ? 260 : 160;
  const verifyDelay = remote ? 340 : 220;
  let initialFp = '';
  let retryKeys = null;

  for (let i = 0; i < steps.length; i += 1) {
    const st = steps[i] || {};
    const beforeScr = bridge.readScreen ? await bridge.readScreen(address, 40).catch(() => '') : '';
    const prevFp = relayScreenFingerprint(beforeScr);
    if (!initialFp) initialFp = prevFp;
    const curCursor = detectRelayCursorIndex(beforeScr);

    if (st.type === 'write-in') {
      const navKeys = retargetRelayKeys(Array.isArray(st.navKeys) ? st.navKeys.map(String) : [], curCursor);
      const text = String(st.text || '').trim();
      if (!text) continue;
      if (navKeys.length) {
        const kRes = await sendPaced(bridge, address, navKeys, paceMs, sleepFn);
        if (kRes?.code !== 0) return { status: 502, payload: { ok: false, error: String(kRes?.stderr || 'key send failed').trim() } };
        await sleepFn(writeInDelay);
      }
      const tRes = await bridge.sendText(address, text, true);
      if (tRes?.code !== 0) return { status: 502, payload: { ok: false, error: String(tRes?.stderr || 'text send failed').trim() } };
    } else if (st.type === 'text') {
      const text = String(st.text || '').trim();
      if (!text) continue;
      const tRes = await bridge.sendText(address, text, true);
      if (tRes?.code !== 0) return { status: 502, payload: { ok: false, error: String(tRes?.stderr || 'text send failed').trim() } };
    } else {
      const rawStepKeys = Array.isArray(st.keys) ? st.keys.map(String) : [];
      if (steps.length === 1) retryKeys = rawStepKeys;
      const keys = retargetRelayKeys(rawStepKeys, curCursor);
      if (!keys.length) continue;
      const kRes = await sendPaced(bridge, address, keys, paceMs, sleepFn);
      if (kRes?.code !== 0) return { status: 502, payload: { ok: false, error: String(kRes?.stderr || 'key send failed').trim() } };
    }
    if (i < steps.length - 1) await waitTransition(bridge, address, prevFp, sleepFn, { maxWaitMs, pollMs });
  }

  let confirmed = 0;
  let retried = false;
  if (bridge.readScreen) {
    for (let pass = 0; pass < 4; pass += 1) {
      await sleepFn(pass === 0 ? verifyDelay : 260);
      const scr = await bridge.readScreen(address, 40).catch(() => '');
      if (!scr || ACTIVE_WORK_RE.test(scr)) break;
      if (needsRelaySubmitConfirm(scr)) {
        await bridge.sendKeys(address, ['enter']).catch(() => null);
        confirmed += 1;
        continue;
      }
      if (initialFp && relayScreenFingerprint(scr) === initialFp) {
        if (!retried && retryKeys?.length) {
          retried = true;
          await sendPaced(bridge, address, retargetRelayKeys(retryKeys, detectRelayCursorIndex(scr)), paceMs + 15, sleepFn);
          continue;
        }
        if (pass >= 1) return { status: 502, payload: { ok: false, error: 'prompt did not advance after key delivery' } };
        continue;
      }
      break;
    }
  }
  return { status: 200, payload: { ok: true, steps: steps.length, confirmed } };
};
