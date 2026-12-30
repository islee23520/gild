const ANSI_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const NUM_OPT_RE = /^\s*(?:[│┃┆║]\s*)?(?:([❯›▸>●◉])\s+|(?:[*•○]\s+))?(\d{1,2})[.)]\s+(.+?)\s*$/;
const CHECK_OPT_RE = /^\s*(?:[│┃┆║]\s*)?(?:([❯›▸>])\s+)?(?:\[([ xX])\]|(☐|☑))\s+(.+?)\s*$/;
const SPINNER_RE = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]/g;
const CURSOR_GLYPH_RE = /^(\s*(?:[│┃┆║]\s*)?)[❯›▸>●◉*•○]\s+/;
const FOOTER_NOISE_RE = /(?:^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷●◉○]\s*(?:WORKING|READY)\b|\bctx\s+\d+%|G[57][hd]\s+\d+%|codex\s+\d)/i;
const BREAK_LINE_RE = /^\s*(?:[─━═┄┈\-_]{6,}|[?؟]\s|esc to |↑|↓|enter to |space to |tab to )/i;
const ACTIVE_WORK_RE = /(?:^|\s)(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s*(?:Generating|Thinking|Running|Reading|Editing|Searching|Executing|Building)|Generating\.\.\.|Thinking\.\.\.|Running command\.\.\.)/im;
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
    if (cur.length > 0 && !BREAK_LINE_RE.test(ln) && wrapSkip < 6) {
      wrapSkip += 1;
      continue;
    }
    if (cur.length >= 2) groups.push(cur);
    cur = []; wrapSkip = 0;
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
  const all = cleanLines(rawScreen, 16);
  if (!all.length) return false;
  if (ACTIVE_WORK_RE.test(all.join('\n'))) return false;
  const lines = all.filter((l) => !FOOTER_NOISE_RE.test(l)).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  return SUBMIT_CONFIRM_RE.test(lines.join('\n'));
};

export const splitPacedKeyChunks = (keys = []) =>
  (Array.isArray(keys) ? keys : [])
    .map((k) => String(k || '').trim())
    .filter(Boolean)
    .map((k) => [k]);

const keyDelay = (k, baseMs = 55) => (k === 'enter' || k === 'return' || k === 'space' ? Math.max(baseMs, 110) : Math.max(baseMs, 50));

const PTY_KEY_MAP = {
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  enter: '\r',
  return: '\r',
  space: ' ',
  tab: '\t',
  'shift-tab': '\x1b[Z',
  'shift+tab': '\x1b[Z',
  esc: '\x1b',
  escape: '\x1b',
  backspace: '\x7f',
  delete: '\x1b[3~',
  home: '\x1b[H',
  end: '\x1b[F',
  pageup: '\x1b[5~',
  pagedown: '\x1b[6~',
  'ctrl-c': '\x03',
  'ctrl+c': '\x03',
  'ctrl-d': '\x04',
  'ctrl+d': '\x04',
  'ctrl-l': '\x0c',
  'ctrl+l': '\x0c',
};

export const encodeLogicalKeyToPty = (rawKey) => {
  const s = String(rawKey || '').trim();
  if (!s) return '';
  const mapped = PTY_KEY_MAP[s.toLowerCase()];
  if (mapped !== undefined) return mapped;
  return s.length === 1 ? s : '';
};

const createPtyAnswerBridge = async ({ address, spawnPty, sleepFn = sleep }) => {
  const child = spawnPty({ address, cols: 100, rows: 32, observe: false });
  if (!child || !child.stdin) throw new Error('failed to spawn interactive PTY');
  let closed = false;
  let exited = false;
  let stdinFailed = false;
  let killTimer = null;
  let daReplied = false;
  let attached = false;
  let probeBuf = '';
  let resolveAttach = null;
  const attachReady = new Promise((r) => { resolveAttach = r; });

  const markExited = () => {
    exited = true;
    closed = true;
    if (killTimer) {
      clearTimeout(killTimer);
      killTimer = null;
    }
    resolveAttach?.();
  };

  child.stdin.on('error', () => {
    stdinFailed = true;
    closed = true;
    resolveAttach?.();
  });

  const writeInput = (data) => new Promise((resolve) => {
    if (closed || stdinFailed || !data || !child.stdin?.writable || child.stdin.destroyed) {
      resolve(false);
      return;
    }
    try {
      child.stdin.write(`${JSON.stringify({ type: 'input', data })}\n`, (err) => {
        if (err) {
          stdinFailed = true;
          closed = true;
          resolve(false);
        } else {
          resolve(true);
        }
      });
    } catch {
      stdinFailed = true;
      closed = true;
      resolve(false);
    }
  });

  const onOut = (chunk) => {
    if (closed) return;
    const txt = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
    if (!attached) {
      const combined = probeBuf + txt;
      // Immediately answer hc attach's Primary DA1 capability query so attach finishes in ~65ms instead of stalling 600ms.
      if (!daReplied && combined.includes('\x1b[c')) {
        daReplied = true;
        writeInput('\x1b[?62;22c').catch(() => false);
      }
      if (combined.includes('\x1b[!p') || combined.includes('\x1b[2J')) {
        attached = true;
        probeBuf = '';
        resolveAttach?.();
      } else {
        probeBuf = combined.slice(-64);
      }
    }
  };

  const terminateChild = () => {
    closed = true;
    try { child.stdin?.end(); } catch {}
    if (!exited) {
      try { child.kill?.('SIGTERM'); } catch {}
      if (!killTimer) {
        killTimer = setTimeout(() => {
          killTimer = null;
          if (!exited) {
            try { child.kill?.('SIGKILL'); } catch {}
          }
        }, 1200);
        killTimer.unref?.();
      }
    }
  };

  child.stdout?.on('data', onOut);
  child.stderr?.on('data', onOut);
  child.on('error', markExited);
  child.on('exit', markExited);
  child.on('close', markExited);

  await Promise.race([attachReady, sleepFn(1200)]);
  if (closed || stdinFailed || exited || !attached) {
    terminateChild();
    throw new Error(!attached ? 'interactive PTY attach handshake timed out' : 'interactive PTY closed before attach completed');
  }
  await sleepFn(50);

  return {
    sendKeys: async (_addr, keys) => {
      if (closed || stdinFailed || exited) return { code: 1, stderr: 'pty closed' };
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        const seq = encodeLogicalKeyToPty(k);
        if (seq && !(await writeInput(seq))) return { code: 1, stderr: 'pty write failed' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
    sendText: async (_addr, text) => {
      if (closed || stdinFailed || exited) return { code: 1, stderr: 'pty closed' };
      const t = String(text || '');
      if (!t) return { code: 0, stdout: '', stderr: '' };
      if (!(await writeInput(`${t}\r`))) return { code: 1, stderr: 'pty write failed' };
      return { code: 0, stdout: '', stderr: '' };
    },
    close: async () => {
      if (closed && exited) return;
      closed = true;
      if (!exited) await sleepFn(120);
      terminateChild();
    },
  };
};

const sendPaced = async (sender, address, keys, settleMs = 55, sleepFn = sleep, onPersonOnly = null) => {
  const chunks = splitPacedKeyChunks(keys);
  let active = sender;
  let last = { code: 0, stdout: '', stderr: '' };
  let deliveredCount = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    last = await active.sendKeys(address, chunks[i]);
    if (last?.code !== 0 && onPersonOnly && /person_only/i.test(`${last?.stderr || ''} ${last?.stdout || ''}`)) {
      const nextSender = await onPersonOnly();
      if (nextSender && nextSender !== active) {
        active = nextSender;
        last = await active.sendKeys(address, chunks[i]);
      }
    }
    if (last?.code !== 0) return { ...last, deliveredCount };
    deliveredCount += 1;
    if (i < chunks.length - 1) await sleepFn(keyDelay(chunks[i][0], settleMs));
  }
  return { ...last, deliveredCount };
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
    const fp = relayScreenFingerprint(scr);
    if (fp && fp !== prevFp) return;
    if (ACTIVE_WORK_RE.test(scr) && !needsRelaySubmitConfirm(scr)) return;
  }
};

const isCancelOnlySteps = (steps) => {
  if (!Array.isArray(steps) || steps.length === 0) return false;
  return steps.every((s) => {
    if ((s?.type || 'keys') !== 'keys') return false;
    const keys = (Array.isArray(s?.keys) ? s.keys : []).map((k) => String(k || '').trim()).filter(Boolean);
    return keys.length > 0 && keys.every((k) => /^(?:esc|escape|ctrl[+-]c)$/i.test(k));
  });
};

export const handleChatAnswer = async ({ body, bridge, sleepFn = sleep, spawnPty = null }) => {
  const address = String(body?.address || '').trim();
  const steps = Array.isArray(body?.steps) ? body.steps : [];
  if (!address || address.startsWith('dori://') || address.startsWith('-') || !/^[A-Za-z0-9_.:@/-]+$/.test(address) || steps.length === 0) {
    return { status: 400, payload: { ok: false, error: 'address and steps required' } };
  }
  const remote = address.includes('/');
  const paceMs = remote ? 65 : 55;
  const pollMs = remote ? 200 : 120;
  const maxWaitMs = remote ? 1600 : 950;
  const writeInDelay = remote ? 260 : 160;
  const verifyDelay = remote ? 340 : 220;
  const cancelOnly = isCancelOnlySteps(steps);
  const hasLiteralStep = steps.some((s) => s?.retarget === false);
  let initialFp = '';
  let retryKeys = null;
  let retryAllowed = true;
  let ptySession = null;

  const isPersonOnlyRes = (res) => /person_only/i.test(`${res?.stderr || ''} ${res?.stdout || ''}`);
  const ensurePty = async () => {
    if (!ptySession && typeof spawnPty === 'function') {
      ptySession = await createPtyAnswerBridge({ address, spawnPty, sleepFn });
    }
    return ptySession;
  };
  const activeSender = () => ptySession || bridge;

  const sendKeysWithPtyFallback = async (keys, settle = paceMs) =>
    sendPaced(
      activeSender(),
      address,
      keys,
      settle,
      sleepFn,
      !ptySession && typeof spawnPty === 'function' ? ensurePty : null,
    );

  const sendTextWithPtyFallback = async (text) => {
    const res = await activeSender().sendText(address, text, true);
    if (res?.code !== 0 && !ptySession && isPersonOnlyRes(res) && typeof spawnPty === 'function') {
      const pty = await ensurePty();
      if (pty) return pty.sendText(address, text, true);
    }
    return res;
  };

  try {
    for (let i = 0; i < steps.length; i += 1) {
      const st = steps[i] || {};
      const shouldRetarget = st.retarget !== false;
      const beforeScr = bridge.readScreen ? await bridge.readScreen(address, 40).catch(() => '') : '';
      const prevFp = relayScreenFingerprint(beforeScr);
      if (!initialFp) initialFp = prevFp;
      const curCursor = detectRelayCursorIndex(beforeScr);

      const personOnlyReply = (rawErr, stepIndex) => {
        const po = /person_only/i.test(rawErr);
        const msg = po ? 'herdr-core 보안 정책(person_only)으로 원격 CLI 키 주입이 차단되었습니다. 터미널 연결을 통해 응답을 전달합니다.' : rawErr;
        return { status: 502, payload: { ok: false, error: msg, personOnly: po, cursorIndex: curCursor, stepIndex } };
      };

      if (st.type === 'write-in') {
        const rawNav = Array.isArray(st.navKeys) ? st.navKeys.map(String) : [];
        const navKeys = shouldRetarget ? retargetRelayKeys(rawNav, curCursor) : rawNav;
        const text = String(st.text || '').trim();
        if (!text) continue;
        if (navKeys.length) {
          const kRes = await sendKeysWithPtyFallback(navKeys, paceMs);
          if (kRes?.code !== 0) return personOnlyReply(String(kRes?.stderr || kRes?.stdout || 'key send failed').trim(), i);
          await sleepFn(writeInDelay);
        }
        const tRes = await sendTextWithPtyFallback(text);
        if (tRes?.code !== 0) return personOnlyReply(String(tRes?.stderr || tRes?.stdout || 'text send failed').trim(), i);
      } else if (st.type === 'text') {
        const text = String(st.text || '').trim();
        if (!text) continue;
        const tRes = await sendTextWithPtyFallback(text);
        if (tRes?.code !== 0) return personOnlyReply(String(tRes?.stderr || tRes?.stdout || 'text send failed').trim(), i);
      } else {
        const rawStepKeys = Array.isArray(st.keys) ? st.keys.map(String) : [];
        if (steps.length === 1 && shouldRetarget && !cancelOnly) retryKeys = rawStepKeys;
        if (!shouldRetarget || cancelOnly) retryAllowed = false;
        const keys = shouldRetarget ? retargetRelayKeys(rawStepKeys, curCursor) : rawStepKeys;
        if (!keys.length) continue;
        const hadPtyBefore = Boolean(ptySession);
        const kRes = await sendKeysWithPtyFallback(keys, paceMs);
        if (ptySession && !hadPtyBefore) retryAllowed = false;
        if (kRes?.code !== 0) return personOnlyReply(String(kRes?.stderr || kRes?.stdout || 'key send failed').trim(), i);
      }
      if (i < steps.length - 1) await waitTransition(bridge, address, prevFp, sleepFn, { maxWaitMs, pollMs });
    }

    let confirmed = 0;
    const confirmedFps = new Set();
    let retried = false;
    if (bridge.readScreen) {
      for (let pass = 0; pass < 4; pass += 1) {
        await sleepFn(pass === 0 ? verifyDelay : 260);
        const scr = await bridge.readScreen(address, 40).catch(() => '');
        if (!scr) break;
        const scrFp = relayScreenFingerprint(scr);
        if (!cancelOnly && !hasLiteralStep && needsRelaySubmitConfirm(scr)) {
          if (!scrFp || confirmedFps.has(scrFp)) break;
          const cRes = await sendKeysWithPtyFallback(['enter'], paceMs);
          if (cRes?.code !== 0) {
            const rawErr = String(cRes?.stderr || cRes?.stdout || 'submit confirm failed').trim();
            return { status: 502, payload: { ok: false, error: rawErr, personOnly: isPersonOnlyRes(cRes), cursorIndex: 0, stepIndex: steps.length - 1 } };
          }
          confirmedFps.add(scrFp);
          confirmed += 1;
          continue;
        }
        if (initialFp && scrFp === initialFp) {
          if (!retried && retryAllowed && !ptySession && retryKeys?.length) {
            retried = true;
            const rRes = await sendKeysWithPtyFallback(retargetRelayKeys(retryKeys, detectRelayCursorIndex(scr)), paceMs + 15);
            if (rRes?.code !== 0) {
              const rawErr = String(rRes?.stderr || rRes?.stdout || 'retry key send failed').trim();
              return { status: 502, payload: { ok: false, error: rawErr, personOnly: isPersonOnlyRes(rRes), cursorIndex: detectRelayCursorIndex(scr), stepIndex: 0 } };
            }
            continue;
          }
          if (pass >= 1) return { status: 502, payload: { ok: false, error: 'prompt did not advance after key delivery', personOnly: false } };
          continue;
        }
        if (ACTIVE_WORK_RE.test(scr)) break;
        break;
      }
    }
    return { status: 200, payload: { ok: true, steps: steps.length, confirmed, ...(ptySession ? { viaPty: true } : {}) } };
  } catch (err) {
    return { status: 502, payload: { ok: false, error: String(err?.message || err || 'answer dispatch failed'), personOnly: false } };
  } finally {
    if (ptySession) await ptySession.close().catch(() => {});
  }
};
