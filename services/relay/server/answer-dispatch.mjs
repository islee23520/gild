const ANSI_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const ACTIVE_WORK_RE = /esc to (?:cancel|interrupt)|Thought for \d|Ran \d+ /i;
const SUBMIT_CONFIRM_RE = /(?:submit\s+(?:answers?|all|responses?)|confirm\s+(?:and\s+)?submit|press\s+enter\s+to\s+(?:submit|confirm)|enter\s+to\s+(?:submit|confirm)|review\s+your\s+answers|ready\s+to\s+submit|답변\s*제출|제출하시겠습니까|확인\s*후\s*제출)/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const needsRelaySubmitConfirm = (rawScreen) => {
  const lines = String(rawScreen || '').replace(ANSI_RE, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-12);
  if (!lines.length) return false;
  const tail = lines.join('\n');
  if (ACTIVE_WORK_RE.test(tail)) return false;
  return SUBMIT_CONFIRM_RE.test(tail);
};

export const splitPacedKeyChunks = (keys = []) => {
  const chunks = [];
  let buf = [];
  const flush = () => { if (buf.length) { chunks.push(buf); buf = []; } };
  for (const k of (Array.isArray(keys) ? keys : [])) {
    const s = String(k || '').trim();
    if (!s) continue;
    if (s === 'enter' || s === 'return' || s === 'space') {
      flush();
      chunks.push([s]);
    } else {
      buf.push(s);
    }
  }
  flush();
  return chunks;
};

const sendPaced = async (bridge, address, keys, settleMs = 75, sleepFn = sleep) => {
  const chunks = splitPacedKeyChunks(keys);
  let last = { code: 0, stdout: '', stderr: '' };
  for (let i = 0; i < chunks.length; i += 1) {
    last = await bridge.sendKeys(address, chunks[i]);
    if (last?.code !== 0) return last;
    if (i < chunks.length - 1) await sleepFn(settleMs);
  }
  return last;
};

export const handleChatAnswer = async ({ body, bridge, sleepFn = sleep }) => {
  const address = String(body?.address || '').trim();
  const steps = Array.isArray(body?.steps) ? body.steps : [];
  if (!address || address.startsWith('dori://') || steps.length === 0) {
    return { status: 400, payload: { ok: false, error: 'address and steps required' } };
  }
  const remote = address.includes('/');
  const stepDelay = remote ? 320 : 180;
  const writeInDelay = remote ? 360 : 220;
  const verifyDelay = remote ? 620 : 400;

  for (let i = 0; i < steps.length; i += 1) {
    const st = steps[i] || {};
    if (st.type === 'write-in') {
      const navKeys = Array.isArray(st.navKeys) ? st.navKeys.map(String) : [];
      const text = String(st.text || '').trim();
      if (!text) continue;
      if (navKeys.length) {
        const kRes = await sendPaced(bridge, address, navKeys, 75, sleepFn);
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
      const keys = Array.isArray(st.keys) ? st.keys.map(String) : [];
      if (!keys.length) continue;
      const kRes = await sendPaced(bridge, address, keys, 75, sleepFn);
      if (kRes?.code !== 0) return { status: 502, payload: { ok: false, error: String(kRes?.stderr || 'key send failed').trim() } };
    }
    if (i < steps.length - 1) await sleepFn(stepDelay);
  }

  let confirmed = 0;
  if (bridge.readScreen) {
    for (let pass = 0; pass < 2; pass += 1) {
      await sleepFn(pass === 0 ? verifyDelay : 320);
      const scr = await bridge.readScreen(address, 28).catch(() => '');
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
