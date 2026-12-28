const ANSI_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const NUM_OPT_RE = /^\s*(?:[│┃┆║]\s*)?(?:([❯›▸>●◉])\s+|(?:[*•○]\s+))?(\d{1,2})[.)]\s+(.+?)\s*$/;
const CHECK_OPT_RE = /^\s*(?:[│┃┆║]\s*)?(?:([❯›▸>])\s+)?(?:\[([ xX])\]|(☐|☑))\s+(.+?)\s*$/;
const SPINNER_RE = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]/g;
const FOOTER_NOISE_RE = /(?:^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]|\bWORKING\b|\bREADY\b|\bctx\s+\d+%|G[57][hd]\s+\d+%|codex\s+\d)/i;
const ACTIVE_WORK_RE = /esc to (?:cancel|interrupt)|Thought for \d|Ran \d+ |\bWORKING\b|Running command\.\.\./i;
const SUBMIT_CONFIRM_RE = /(?:submit\s+(?:answers?|all|responses?)|confirm\s+(?:and\s+)?(?:submit|answers?)|press\s+enter\s+to\s+(?:submit|confirm|continue)|enter\s+to\s+(?:submit|confirm)|review\s+your\s+answers|ready\s+to\s+submit|✓\s*submit\b|답변\s*제출|제출하시겠습니까|확인\s*후\s*제출)/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cleanLines = (rawScreen, maxLines = 28) =>
  String(rawScreen || '').replace(ANSI_RE, '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim().length > 0).slice(-maxLines);

export const detectRelayCursorIndex = (rawScreen) => {
  const lines = cleanLines(rawScreen, 32);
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

export const relayScreenFingerprint = (rawScreen) =>
  cleanLines(rawScreen, 24)
    .filter((l) => !FOOTER_NOISE_RE.test(l))
    .map((l) => l.replace(SPINNER_RE, '').trim())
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

const keyDelay = (k, baseMs = 28) => (k === 'enter' || k === 'return' || k === 'space' ? Math.max(baseMs, 55) : baseMs);

const sendPaced = async (bridge, address, keys, settleMs = 28, sleepFn = sleep) => {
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
  const pollMs = remote ? 200 : 110;
  const maxWaitMs = remote ? 1300 : 750;
  const writeInDelay = remote ? 260 : 140;
  const verifyDelay = remote ? 320 : 180;

  for (let i = 0; i < steps.length; i += 1) {
    const st = steps[i] || {};
    const beforeScr = bridge.readScreen ? await bridge.readScreen(address, 32).catch(() => '') : '';
    const prevFp = relayScreenFingerprint(beforeScr);
    const curCursor = detectRelayCursorIndex(beforeScr);

    if (st.type === 'write-in') {
      const navKeys = retargetRelayKeys(Array.isArray(st.navKeys) ? st.navKeys.map(String) : [], curCursor);
      const text = String(st.text || '').trim();
      if (!text) continue;
      if (navKeys.length) {
        const kRes = await sendPaced(bridge, address, navKeys, 28, sleepFn);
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
      const keys = retargetRelayKeys(Array.isArray(st.keys) ? st.keys.map(String) : [], curCursor);
      if (!keys.length) continue;
      const kRes = await sendPaced(bridge, address, keys, 28, sleepFn);
      if (kRes?.code !== 0) return { status: 502, payload: { ok: false, error: String(kRes?.stderr || 'key send failed').trim() } };
    }
    if (i < steps.length - 1) await waitTransition(bridge, address, prevFp, sleepFn, { maxWaitMs, pollMs });
  }

  let confirmed = 0;
  if (bridge.readScreen) {
    for (let pass = 0; pass < 3; pass += 1) {
      await sleepFn(pass === 0 ? verifyDelay : 240);
      const scr = await bridge.readScreen(address, 28).catch(() => '');
      if (ACTIVE_WORK_RE.test(scr)) break;
      if (needsRelaySubmitConfirm(scr)) {
        await bridge.sendKeys(address, ['enter']).catch(() => null);
        confirmed += 1;
      } else {
        break;
      }
    }
  }
  return { status: 200, payload: { ok: true, steps: steps.length, confirmed } };
};
