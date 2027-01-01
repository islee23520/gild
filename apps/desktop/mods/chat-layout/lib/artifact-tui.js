import { createKeySender, keySettleDelayMs, splitPacedKeyChunks } from './answer-screen.js';
import { sendHcKeysSafe } from './remote-file-upload.js';
import { formatArtifactReviewMessage, isRealReviewSession } from './artifact-review.js';
import {
  BARE_PROMPT_RE, PICKER_ACTIONS_RE, PICKER_HDR_RE, PICKER_KEYS_RE,
  buildAgyPickerKeys, buildArtifactApprovalPlan, cleanTailLines, detectAgyArtifactTui,
} from './artifact-tui-parse.js';
import { createDelayedRefreshGuard } from './target-gen.js';

export { buildAgyPickerKeys, buildArtifactApprovalPlan, detectAgyArtifactTui };

const BLOCKED_SEND_ERR_RE = /blocked|dialog|prompt|draft|waiting|unfinished|busy/i;
export const inflightArtifactSessions = new Set();

export const sendTextRetry = async (hcFn, address, payload) => {
  const res = await hcFn(['send', '--force', address, payload]);
  if (res?.code === 0) return res;
  const err = (res?.stderr || res?.stdout || '').trim();
  return !err || BLOCKED_SEND_ERR_RE.test(err) ? hcFn(['send', '--force', address, payload]) : res;
};

export const sendKeysFast = async (hcFn, address, keys, sleepFn, sendOneFn, { useHcBatch = false, settleMs = 35 } = {}) => {
  if (!keys?.length) return { code: 0, stdout: '', stderr: '' };
  if (useHcBatch || !sendOneFn) return sendHcKeysSafe(hcFn, address, keys);
  const chunks = splitPacedKeyChunks(keys);
  let last = { code: 0, stdout: '', stderr: '' };
  for (let i = 0; i < chunks.length; i += 1) {
    last = await sendOneFn(chunks[i][0]);
    if (last.code !== 0) return last;
    if (i < chunks.length - 1 && typeof sleepFn === 'function') await sleepFn(keySettleDelayMs(chunks[i][0], settleMs));
  }
  return last;
};

const waitForTuiMode = async (readScr, sleep, wantMode, maxTries = 4, stepMs = 55) => {
  let latest = null;
  for (let i = 0; i < maxTries; i += 1) {
    await sleep(stepMs);
    latest = detectAgyArtifactTui(await readScr());
    if (latest?.mode === wantMode) return latest;
  }
  return latest;
};

export const ensureArtifactPickerOpen = async ({ raw, readScr, sendOneKey, sendViaHc, hasRealPane, sleep, openFromBanner = true }) => {
  let tui = detectAgyArtifactTui(raw);
  let activeSender = sendOneKey;
  let usingHc = !hasRealPane;
  if (tui?.mode === 'detail') {
    await activeSender('esc').catch(() => null);
    const next = await waitForTuiMode(readScr, sleep, 'picker', 4, 55);
    if (next) tui = next;
  }
  if (tui?.mode === 'banner' && openFromBanner) {
    await activeSender('ctrl+r').catch(() => null);
    let opened = await waitForTuiMode(readScr, sleep, 'picker', 4, 60);
    if (opened?.mode !== 'picker' && hasRealPane) {
      await sendViaHc('ctrl+r').catch(() => null);
      opened = await waitForTuiMode(readScr, sleep, 'picker', 4, 60);
      if (opened?.mode === 'picker') { activeSender = sendViaHc; usingHc = true; }
    }
    if (opened?.mode === 'picker') tui = opened;
  }
  return { tui, sendOneKey: activeSender, usingHc };
};

export const submitArtifactReview = (
  sessionAddr, artName, decision, view, cx,
  { hc, run, notify, setShared, insertKey, comment = '', comments = [], artPath = '', checkScreenMenu = false, approveAll = false, detectMenuFn = null, expectedDraftSig = undefined, target = null, onDone = null } = {},
) => {
  const rawName = String(artName || '').trim(), displayName = rawName || 'artifact';
  if (!isRealReviewSession(sessionAddr)) {
    notify?.({ title: '아티팩트 세션 확인 불가', body: '대상 에이전트 세션을 찾을 수 없습니다.', level: 'warning' });
    return false;
  }
  if (approveAll && decision !== 'approve' && decision !== 'approve-all') {
    notify?.({ title: '잘못된 리뷰 요청', body: '거절/코멘트 동작에는 전체 승인을 함께 지정할 수 없습니다.', level: 'warning' });
    onDone?.(false); return false;
  }
  if (inflightArtifactSessions.has(sessionAddr)) {
    notify?.({ title: '리뷰 전송 중', body: '이전 아티팩트 리뷰 처리가 완료될 때까지 기다려 주세요.', level: 'warning' });
    onDone?.(false); return false;
  }
  const hasQueued = Array.isArray(comments) && comments.length > 0;
  if (decision === 'feedback' && !String(comment || '').trim() && !hasQueued) {
    setShared?.(insertKey, { seq: Date.now() + Math.random(), addr: sessionAddr, text: `[Feedback] ${displayName}\n`, createdAt: Date.now() });
    cx?.notify?.(); return true;
  }
  const startDraft = view?.answerDrafts?.get?.(sessionAddr) || null;
  const startDraftSig = expectedDraftSig !== undefined ? expectedDraftSig : (startDraft?.frozenPrompt?.kind === 'artifact-approval' || !startDraft?.frozenPrompt ? (startDraft?.sig ?? null) : '__NO_DELETE__');
  const effDecision = approveAll && decision === 'approve' ? 'approve-all' : decision;
  const text = formatArtifactReviewMessage(displayName, effDecision, { comment, comments, artPath });
  const hasNoteText = Boolean(String(comment || '').trim() || hasQueued);
  const hasRealPane = Boolean(target && (target.paneId || target.tabId));
  let sendOneKey = createKeySender({ runFn: hasRealPane ? run : null, hcFn: hc, target: hasRealPane ? target : { address: sessionAddr } });
  const sendViaHc = createKeySender({ runFn: null, hcFn: hc, target: { address: sessionAddr } });
  const prevDismissed = startDraft?.dismissedSig ?? null;
  const guardedRefresh = createDelayedRefreshGuard(view, target || sessionAddr);
  if (startDraft && startDraftSig !== '__NO_DELETE__') { startDraft.submitting = true; startDraft.dismissedSig = startDraft.sig; }
  if (view) view.forceRefreshUntil = Date.now() + 8000;
  inflightArtifactSessions.add(sessionAddr);
  cx?.notify?.();
  cx.spawn(async (ncx) => {
    const rollbackDraft = () => {
      if (startDraft && startDraftSig !== '__NO_DELETE__' && ((startDraftSig === null && startDraft.sig === undefined) || startDraft.sig === startDraftSig)) {
        startDraft.submitting = false; startDraft.dismissedSig = prevDismissed;
      }
    };
    try {
      const sleep = (ms) => (ncx?.sleep ? ncx.sleep(ms) : Promise.resolve());
      const readScr = async () => {
        const r = await hc(['read', '--lines', '36', sessionAddr]).catch(() => null);
        return r?.code === 0 ? String(r.stdout || '') : '';
      };
      let res = null;
      if (checkScreenMenu) {
        const raw = await readScr();
        const openFromBanner = effDecision === 'approve' || effDecision === 'approve-all' || effDecision === 'reject' || effDecision === 'reject-all';
        const opened = await ensureArtifactPickerOpen({ raw, readScr, sendOneKey, sendViaHc, hasRealPane, sleep, openFromBanner });
        const tui = opened.tui, useHcBatch = opened.usingHc;
        sendOneKey = opened.sendOneKey;
        if (tui?.mode === 'picker') {
          const keys = buildAgyPickerKeys(tui, { decision: effDecision, artifactName: rawName, approveAll });
          if (!keys) {
            rollbackDraft();
            notify?.({ title: '아티팩트 대상 불일치', body: `/artifact 목록에서 대기 중인 ${displayName} 항목을 정확히 찾을 수 없습니다.`, level: 'warning' });
            onDone?.(false, ncx); ncx?.notify?.(); return;
          }
          const hasTrailingEsc = keys.length > 1 && keys[keys.length - 1] === 'esc';
          const preEsc = hasTrailingEsc ? keys.slice(0, -1) : keys;
          res = await sendKeysFast(hc, sessionAddr, preEsc, sleep, sendOneKey, { useHcBatch }).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
          if (res?.code === 0 && hasTrailingEsc) {
            await sleep(45);
            res = await sendKeysFast(hc, sessionAddr, ['esc'], sleep, sendOneKey, { useHcBatch }).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
          }
          if (res?.code === 0 && (hasNoteText || effDecision === 'review' || effDecision === 'feedback')) {
            await sleep(100);
            res = await sendTextRetry(hc, sessionAddr, text).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
          }
        } else if (typeof detectMenuFn === 'function') {
          const rawLines = cleanTailLines(raw, 16);
          const isBareOrArt = BARE_PROMPT_RE.test(rawLines[rawLines.length - 1] || '')
            || rawLines.some((l) => PICKER_HDR_RE.test(l) || PICKER_KEYS_RE.test(l) || PICKER_ACTIONS_RE.test(l));
          const menu = isBareOrArt ? null : detectMenuFn({ status: 'blocked', rawScreen: raw });
          const isMenu = menu && (menu.kind === 'choice' || menu.kind === 'confirm' || menu.kind === 'questions');
          const menuKeys = isMenu && (effDecision === 'approve' || effDecision === 'approve-all')
            ? (menu.kind === 'confirm' ? ['y', 'enter'] : ['enter'])
            : (isMenu && (effDecision === 'reject' || effDecision === 'reject-all') ? (menu.kind === 'confirm' ? ['n', 'enter'] : ['esc']) : null);
          if (menuKeys) {
            res = await sendKeysFast(hc, sessionAddr, menuKeys, sleep, sendOneKey, { useHcBatch }).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
            if (res?.code === 0 && hasNoteText) { await sleep(100); res = await sendTextRetry(hc, sessionAddr, text).catch((err) => ({ code: 1, stderr: String(err?.message || err) })); }
          } else if (isMenu && (effDecision === 'review' || effDecision === 'feedback')) {
            await sendOneKey('esc').catch(() => null); await sleep(100);
          }
        }
      }
      if (!res) res = await sendTextRetry(hc, sessionAddr, text).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
      if (res?.code !== 0) {
        rollbackDraft();
        notify?.({ title: '아티팩트 리뷰 전송 실패', body: (res?.stderr || res?.stdout || '').trim(), level: 'error' });
        onDone?.(false, ncx); ncx?.notify?.(); return;
      }
      const curDraft = view?.answerDrafts?.get?.(sessionAddr) || null;
      if (curDraft && startDraftSig !== '__NO_DELETE__' && ((startDraftSig === null && curDraft.sig === undefined) || curDraft.sig === startDraftSig)) {
        view.answerDrafts.delete(sessionAddr);
      }
      const title = effDecision === 'reject' || effDecision === 'reject-all'
        ? '아티팩트 거절 전송됨'
        : (effDecision === 'review' || effDecision === 'feedback' ? '아티팩트 리뷰 전송됨' : (effDecision === 'approve-all' ? '아티팩트 전체 승인됨' : '아티팩트 승인 전송됨'));
      notify?.({ title, body: text.slice(0, 120), level: 'info' });
      onDone?.(true, ncx);
      const refreshNow = (rcx) => guardedRefresh(rcx, { transcript: true, native: Boolean(target), room: true, transcriptScroll: true, nativeScroll: true });
      ncx?.timer?.after?.(60, refreshNow);
      ncx?.timer?.after?.(450, refreshNow);
      ncx?.notify?.();
    } finally { inflightArtifactSessions.delete(sessionAddr); }
  });
  return true;
};
