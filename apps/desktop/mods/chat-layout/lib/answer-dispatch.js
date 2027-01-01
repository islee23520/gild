import {
  ACTIVE_WORK_RE, createKeySender, detectCursorIndex, keySettleDelayMs, needsSubmitConfirm, promptContentFingerprint,
  retargetKeysFromCursor, screenFingerprint, splitPacedKeyChunks, verifyAndConfirmSubmission, waitForScreenTransition,
} from './answer-screen.js';
import { submitArtifactReviewBatch } from './artifact-review-queue.js';
import { buildArtifactApprovalPlan, submitArtifactReview as runArtifactReview } from './artifact-tui.js';
import { detectPendingPrompt } from './prompt-detect.js';
import { createDelayedRefreshGuard } from './target-gen.js';

export { buildArtifactApprovalPlan, detectCursorIndex, needsSubmitConfirm, retargetKeysFromCursor, screenFingerprint, splitPacedKeyChunks, submitArtifactReviewBatch };

export const WRITE_IN_RE = /^(?:write[- ]?in|other|custom|type\b|직접\s*입력|기타)/i;

export const isWriteInOption = (opt) =>
  Boolean(opt && (opt.isWriteIn || WRITE_IN_RE.test(String(opt.label || '').trim())));

export const withWriteInOption = (options = [], allowAppend = true) => {
  const list = (Array.isArray(options) ? options : []).map((o, idx) => {
    const label = typeof o === 'string' ? o : String(o?.label || '');
    const index = typeof o === 'object' && Number.isInteger(o?.index) ? o.index : idx + 1;
    const obj = typeof o === 'object' && o ? { ...o, index, label } : { index, label, recommended: false };
    obj.isWriteIn = isWriteInOption(obj);
    return obj;
  });
  if (allowAppend && list.length > 0 && !list.some((o) => o.isWriteIn)) {
    list.push({ index: list.length + 1, label: '직접 입력 (Write-in)…', recommended: false, isWriteIn: true });
  }
  return list;
};

export const LIVE_KEYS = [
  ['↑', ['up']], ['↓', ['down']], ['←', ['left']], ['→', ['right']],
  ['Space', ['space']], ['Tab', ['tab']], ['Shift+Tab', ['shift-tab']],
  ['Enter', ['enter']], ['Esc', ['esc']], ['y', ['y', 'enter']], ['n', ['n', 'enter']], ['Ctrl+C', ['ctrl+c']],
];

export const mapKeyEventToHcKey = (e) => {
  const k = String(e?.key || '').toLowerCase();
  const ch = String(e?.key_char || '');
  const m = e?.modifiers || {};
  if (m.control && k === 'c') return 'ctrl+c';
  if (k === 'tab') return m.shift ? 'shift+tab' : 'tab';
  if (k === 'escape' || k === 'esc') return 'esc';
  if (k === 'enter' || k === 'return') return 'enter';
  if (k === 'space' || ch === ' ') return 'space';
  if (k === 'up' || k === 'down' || k === 'left' || k === 'right') return k;
  if (k === 'backspace' || k === 'delete' || k === 'home' || k === 'end') return k;
  if (/^[0-9a-z]$/i.test(ch)) return ch.toLowerCase();
  if (/^[0-9a-z]$/i.test(k)) return k;
  return null;
};

export const BLOCKED_SEND_ERR_RE = /blocked|dialog|prompt|draft|waiting|unfinished|busy/i;

export const sendWithForceRetry = async (hcFn, address, payload, { force = false, status = '', sleepFn = null, timeoutMs = 1500 } = {}) => {
  const useForceFirst = Boolean(force || status === 'blocked');
  const firstArgs = useForceFirst ? ['send', '--force', address, payload] : ['send', address, payload];
  const first = !useForceFirst && typeof sleepFn === 'function' && timeoutMs > 0
    ? await Promise.race([hcFn(firstArgs), sleepFn(timeoutMs).then(() => ({ __timeout: true }))])
    : await hcFn(firstArgs);
  if (first?.__timeout) return hcFn(['send', '--force', address, payload]);
  if (first.code === 0 || useForceFirst) return first;
  const errText = (first.stderr || first.stdout || '').trim();
  if (!errText || BLOCKED_SEND_ERR_RE.test(errText)) {
    return hcFn(['send', '--force', address, payload]);
  }
  return first;
};

export const stepDelayMs = (target) => (target?.address?.includes('/') ? 240 : 120);
export const writeInDelayMs = (target) => (target?.address?.includes('/') ? 260 : 140);

export const sendPacedKeys = async (hcFn, address, keys, sleepFn, settleMs = 55, sendOneFn = null) => {
  const chunks = splitPacedKeyChunks(keys);
  let last = { code: 0, stdout: '', stderr: '' };
  for (let i = 0; i < chunks.length; i += 1) {
    last = sendOneFn ? await sendOneFn(chunks[i][0]) : await hcFn(['keys', address, ...chunks[i]]);
    if (last.code !== 0) return last;
    if (i < chunks.length - 1 && typeof sleepFn === 'function') {
      await sleepFn(keySettleDelayMs(chunks[i][0], settleMs));
    }
  }
  return last;
};

export const submitArtifactReview = (sessionAddr, artName, decision, view, cx, opts = {}) =>
  runArtifactReview(sessionAddr, artName, decision, view, cx, { detectMenuFn: detectPendingPrompt, ...opts });

export const dispatchPlan = (target, plan, draft, view, cx, { hc, run, notify, stepDelay, writeInDelay, verifyDelay }) => {
  if (!target?.address || !plan || draft?.submitting) return;
  const prevDismissed = draft?.dismissedSig ?? null;
  if (draft) Object.assign(draft, { submitting: true, dismissedSig: draft.sig, locked: false });
  const sDelay = stepDelay ?? stepDelayMs(target);
  const wDelay = writeInDelay ?? writeInDelayMs(target);
  const vDelay = verifyDelay ?? (target.address.includes('/') ? 340 : 200);
  const sendOneKey = createKeySender({ runFn: run, hcFn: hc, target });
  const guardedRefresh = createDelayedRefreshGuard(view, target);
  view.forceRefreshUntil = Date.now() + 8000;
  cx.notify();
  const fail = (title, res) => {
    const rawErr = (res?.stderr || res?.stdout || '').trim();
    const body = /person_only/i.test(rawErr) ? '이 질문은 터미널 뷰가 연결된 탭이나 터미널 보기에서 직접 응답해야 합니다.' : rawErr;
    notify({ title, body, level: 'error' });
    if (draft) Object.assign(draft, { submitting: false, dismissedSig: prevDismissed, locked: true });
    cx.notify();
  };
  cx.spawn(async (cx) => {
    try {
      const wait = (ms) => cx.sleep(ms);
      const paceMs = target.address.includes('/') ? 65 : 55;
      const readScr = async () => {
        const r = await hc(['read', '--lines', '40', target.address]).catch(() => null);
        return r?.code === 0 ? String(r.stdout || '') : '';
      };
      const maxTransMs = target.address.includes('/') ? 1600 : 1000;
      let initialFp = '';
      let retryKeys = null;
      const runKeyStep = async (rawKeys, hasNext) => {
        const before = await readScr();
        const prevFp = promptContentFingerprint(before);
        if (!initialFp) initialFp = prevFp;
        const aligned = retargetKeysFromCursor(rawKeys, detectCursorIndex(before));
        const res = await sendPacedKeys(hc, target.address, aligned, wait, paceMs, sendOneKey);
        if (res.code !== 0) return res;
        if (hasNext) await waitForScreenTransition(readScr, prevFp, wait, { maxWaitMs: maxTransMs, pollMs: sDelay });
        return res;
      };
      if (plan.mode === 'keys-seq') {
        if (plan.steps.length === 1) retryKeys = plan.steps[0];
        for (let i = 0; i < plan.steps.length; i += 1) {
          const res = await runKeyStep(plan.steps[i], i < plan.steps.length - 1);
          if (res.code !== 0) return fail('키 전송 실패', res);
        }
      } else if (plan.mode === 'steps') {
        for (let i = 0; i < plan.steps.length; i += 1) {
          const st = plan.steps[i];
          if (st.type === 'keys') {
            if (plan.steps.length === 1) retryKeys = st.keys;
            const res = await runKeyStep(st.keys, i < plan.steps.length - 1);
            if (res.code !== 0) return fail('키 전송 실패', res);
          } else if (st.type === 'write-in') {
            const before = await readScr();
            const prevFp = promptContentFingerprint(before);
            if (!initialFp) initialFp = prevFp;
            const kRes = await sendPacedKeys(hc, target.address, retargetKeysFromCursor(st.navKeys, detectCursorIndex(before)), wait, paceMs, sendOneKey);
            if (kRes.code !== 0) return fail('키 전송 실패', kRes);
            await cx.sleep(wDelay);
            const tRes = await hc(['send', '--force', target.address, st.text]);
            if (tRes.code !== 0) return fail('응답 전송 실패', tRes);
            if (i < plan.steps.length - 1) await waitForScreenTransition(readScr, prevFp, wait, { maxWaitMs: maxTransMs, pollMs: sDelay });
          }
        }
      } else if (plan.mode === 'text') {
        const res = await hc(['send', '--force', target.address, plan.text]);
        if (res.code !== 0) return fail('응답 전송 실패', res);
      }
      if (plan.mode === 'keys-seq' || plan.mode === 'steps') {
        const ver = await verifyAndConfirmSubmission({
          readScr, initialFp, retryKeys, sleepFn: wait, vDelay,
          sendPacedFn: (keys) => sendPacedKeys(hc, target.address, keys, wait, paceMs + 15, sendOneKey),
          sendRawKeyFn: (k) => sendOneKey(k).catch(() => null),
        });
        if (!ver.delivered) {
          return fail('선택지 전달이 확인되지 않았습니다', { stderr: '터미널 프롬프트가 변경되지 않았습니다. 다시 선택하거나 실시간 키/터미널 보기를 사용해 주세요.' });
        }
      }
      if (draft) Object.assign(draft, { dismissedSig: draft.sig, locked: false, submitting: false });
      else view.answerDrafts?.delete?.(target.address);
      cx.notify();
      const refresh = (rcx) => guardedRefresh(rcx, { transcript: true, native: true, transcriptScroll: true, nativeScroll: true });
      cx.timer.after(140, refresh);
      cx.timer.after(750, refresh);
    } catch (err) {
      if (draft) Object.assign(draft, { submitting: false, dismissedSig: prevDismissed, locked: true });
      notify({ title: '응답 전송 실패', body: String(err?.message || err), level: 'error' });
      cx.notify();
    }
  });
};

export const sendLiveKey = (target, keys, view, cx, { hc, run, notify }) => {
  if (!target?.address || !keys?.length) return;
  const sendOneKey = createKeySender({ runFn: run, hcFn: hc, target });
  const guardedRefresh = createDelayedRefreshGuard(view, target);
  view.forceRefreshUntil = Date.now() + 6000;
  cx.spawn(async (cx) => {
    const res = await sendPacedKeys(hc, target.address, keys, (ms) => cx.sleep(ms), 40, sendOneKey).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
    if (res.code !== 0) {
      notify({ title: '키 전송 실패', body: (res.stderr || res.stdout || '').trim(), level: 'error' });
      return;
    }
    cx.timer.after(120, (rcx) => guardedRefresh(rcx, { transcript: true, native: true, transcriptScroll: true, nativeScroll: false }));
  });
};
