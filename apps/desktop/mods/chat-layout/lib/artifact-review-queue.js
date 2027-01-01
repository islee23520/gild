import { createKeySender } from './answer-screen.js';
import { formatQueuedCommentsBlock, isRealReviewSession, setArtifactReviewStatus } from './artifact-review.js';
import {
  detectAgyArtifactTui, ensureArtifactPickerOpen, inflightArtifactSessions, sendKeysFast, sendTextRetry,
} from './artifact-tui.js';
import { formatBatchArtifactReviewMessage, normArtBase } from './artifact-tui-parse.js';
import { baseName } from './format.js';
import { createDelayedRefreshGuard } from './target-gen.js';

export { formatBatchArtifactReviewMessage };

export const ARTIFACT_STAGED_REVIEW_KEY = 'chat-layout.artifact-staged-review';

export const artReviewKey = (art) => {
  if (!art) return '';
  const fp = String(art.path || '').trim();
  if (fp) return fp;
  return String(art.name || '').trim().split(/[\\/]/).pop().toLowerCase();
};

const readAllStaged = (sharedFn) => {
  const raw = typeof sharedFn === 'function' ? sharedFn(ARTIFACT_STAGED_REVIEW_KEY) : null;
  return raw && typeof raw === 'object' ? raw : {};
};

export const getStagedReviewMap = (sessionAddr, sharedFn) => {
  const addr = String(sessionAddr || '').trim();
  if (!addr) return {};
  const map = readAllStaged(sharedFn)[addr];
  return map && typeof map === 'object' ? map : {};
};

export const getStagedDecision = (sessionAddr, art, sharedFn) => {
  const key = artReviewKey(art);
  if (!key) return null;
  const entry = getStagedReviewMap(sessionAddr, sharedFn)[key];
  if (!entry || !entry.decision) return null;
  const curMt = Number(art?.mtime) || 0, savedMt = Number(entry.mtime) || 0;
  if (curMt > 0 && savedMt > 0 && curMt > savedMt) return null;
  return entry.decision;
};

export const toggleStagedDecision = (sessionAddr, art, decision, { shared, setShared } = {}) => {
  const addr = String(sessionAddr || '').trim();
  const key = artReviewKey(art);
  if (!addr || !key || typeof setShared !== 'function') return null;
  const all = { ...readAllStaged(shared) };
  const cur = { ...(all[addr] && typeof all[addr] === 'object' ? all[addr] : {}) };
  const prev = cur[key]?.decision || null;
  const next = !decision || prev === decision ? null : decision;
  if (!next) delete cur[key];
  else {
    cur[key] = {
      path: String(art?.path || '').trim(),
      name: String(art?.name || baseName(art?.path || '') || 'artifact').trim() || 'artifact',
      decision: next,
      mtime: Number(art?.mtime) || 0,
      at: Date.now(),
    };
  }
  if (Object.keys(cur).length) all[addr] = cur;
  else delete all[addr];
  setShared(ARTIFACT_STAGED_REVIEW_KEY, all);
  return next;
};

export const clearStagedReviews = (sessionAddr, { shared, setShared } = {}) => {
  const addr = String(sessionAddr || '').trim();
  if (!addr || typeof setShared !== 'function') return;
  const all = { ...readAllStaged(shared) };
  if (!(addr in all)) return;
  delete all[addr];
  setShared(ARTIFACT_STAGED_REVIEW_KEY, all);
};

export const summarizeReviewQueue = (artifacts = [], stagedMap = {}) => {
  const list = (Array.isArray(artifacts) ? artifacts : []).filter((a) => a && (a.path || a.name));
  const items = list.map((a) => {
    const key = artReviewKey(a);
    const entry = stagedMap?.[key];
    const curMt = Number(a.mtime) || 0, savedMt = Number(entry?.mtime) || 0;
    const valid = Boolean(entry?.decision) && !(curMt > 0 && savedMt > 0 && curMt > savedMt);
    return {
      ...a,
      key,
      name: String(a.name || baseName(a.path || '') || 'artifact'),
      staged: valid ? entry.decision : null,
    };
  });
  let approved = 0, rejected = 0;
  for (const it of items) {
    if (it.staged === 'approved') approved += 1;
    else if (it.staged === 'rejected') rejected += 1;
  }
  const decided = approved + rejected;
  const total = items.length;
  const undecided = Math.max(0, total - decided);
  const nextUndecided = (currentArt = null) => {
    if (!items.length || undecided === 0) return null;
    const curKey = typeof currentArt === 'string' ? currentArt : artReviewKey(currentArt);
    const idx = curKey ? items.findIndex((it) => it.key === curKey || it.path === curKey) : -1;
    for (let step = 1; step <= items.length; step += 1) {
      const cand = items[(idx + step + items.length) % items.length];
      if (!cand.staged && cand.key !== curKey) return cand;
    }
    return items.find((it) => !it.staged) || null;
  };
  return { items, total, decided, approved, rejected, undecided, allDecided: total > 0 && undecided === 0, nextUndecided };
};

export const submitArtifactReviewBatch = (
  sessionAddr, decisions, view, cx,
  { hc, run, notify, setShared, shared, comments = [], checkScreenMenu = true, expectedDraftSig = undefined, target = null, totalPending = 0, onDone = null } = {},
) => {
  if (!isRealReviewSession(sessionAddr)) {
    notify?.({ title: '아티팩트 세션 확인 불가', body: '대상 에이전트 세션을 찾을 수 없습니다.', level: 'warning' });
    onDone?.(false); return false;
  }
  const list = (Array.isArray(decisions) ? decisions : [])
    .filter((d) => d && (d.name || d.path) && (d.decision === 'approved' || d.decision === 'approve' || d.decision === 'rejected' || d.decision === 'reject'))
    .map((d) => ({
      path: String(d.path || '').trim(),
      name: String(d.name || baseName(d.path || '') || 'artifact').trim() || 'artifact',
      decision: (d.decision === 'rejected' || d.decision === 'reject') ? 'rejected' : 'approved',
      mtime: Number(d.mtime) || 0,
    }));
  if (!list.length) { onDone?.(false); return false; }
  if (inflightArtifactSessions.has(sessionAddr)) {
    notify?.({ title: '리뷰 전송 중', body: '이전 아티팩트 리뷰 처리가 완료될 때까지 기다려 주세요.', level: 'warning' });
    onDone?.(false); return false;
  }
  const hasRealPane = Boolean(target && (target.paneId || target.tabId));
  let sendOneKey = createKeySender({ runFn: hasRealPane ? run : null, hcFn: hc, target: hasRealPane ? target : { address: sessionAddr } });
  const sendViaHc = createKeySender({ runFn: null, hcFn: hc, target: { address: sessionAddr } });
  const startDraft = view?.answerDrafts?.get?.(sessionAddr) || null;
  const startDraftSig = expectedDraftSig !== undefined ? expectedDraftSig : (startDraft?.sig ?? null);
  const prevDismissed = startDraft?.dismissedSig ?? null;
  const coversPending = list.length >= (totalPending || list.length);
  if (startDraft) {
    startDraft.submitting = true;
    if (coversPending) { startDraft.locked = false; startDraft.dismissedSig = startDraft.sig; }
  }
  const text = formatBatchArtifactReviewMessage(list, { comments });
  const commentBlock = formatQueuedCommentsBlock(comments);
  const guardedRefresh = createDelayedRefreshGuard(view, target || sessionAddr);
  if (view) view.forceRefreshUntil = Date.now() + 8000;
  inflightArtifactSessions.add(sessionAddr);
  cx?.notify?.();
  cx.spawn(async (ncx) => {
    const rollbackDraft = () => {
      if (startDraft && ((startDraftSig === null && startDraft.sig === undefined) || startDraft.sig === startDraftSig)) {
        startDraft.submitting = false;
        startDraft.dismissedSig = prevDismissed;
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
        const opened = await ensureArtifactPickerOpen({ raw, readScr, sendOneKey, sendViaHc, hasRealPane, sleep, openFromBanner: true });
        let tui = opened.tui;
        sendOneKey = opened.sendOneKey;
        const useHcBatch = opened.usingHc;
        if (tui?.mode === 'picker') {
          const allApp = list.every((d) => d.decision === 'approved');
          const allRej = list.every((d) => d.decision === 'rejected');
          const coversAll = tui.pendingCount > 0 && list.length >= tui.pendingCount
            && (tui.items || []).filter((it) => it.status === 'pending').every((it) => list.some((d) => normArtBase(d.name) === normArtBase(it.name)));
          if ((allApp || allRej) && coversAll) {
            res = await sendKeysFast(hc, sessionAddr, [allRej ? 'shift+r' : 'shift+a'], sleep, sendOneKey, { useHcBatch }).catch((e) => ({ code: 1, stderr: String(e?.message || e) }));
            if (res?.code === 0) {
              await sleep(45);
              res = await sendKeysFast(hc, sessionAddr, ['esc'], sleep, sendOneKey, { useHcBatch }).catch((e) => ({ code: 1, stderr: String(e?.message || e) }));
            }
          } else {
            let marked = 0;
            for (const item of list) {
              if (marked > 0) { await sleep(45); tui = detectAgyArtifactTui(await readScr()); }
              if (tui?.mode !== 'picker') break;
              const items = Array.isArray(tui.items) ? tui.items : [];
              const matches = items.map((it, idx) => ({ it, idx })).filter(({ it }) => normArtBase(it.name) === normArtBase(item.name));
              if (matches.length !== 1) {
                await sendOneKey('esc').catch(() => null);
                rollbackDraft();
                notify?.({ title: '아티팩트 대상 불일치', body: `/artifact 목록에서 ${item.name} 항목을 찾을 수 없습니다.`, level: 'warning' });
                onDone?.(false, ncx); ncx?.notify?.(); return;
              }
              if (matches[0].it.status === item.decision || matches[0].it.status !== 'pending') continue;
              const cur = Number.isInteger(tui.cursorIndex) ? tui.cursorIndex : 0;
              const delta = matches[0].idx - cur;
              const nav = delta > 0 ? Array.from({ length: delta }, () => 'down') : (delta < 0 ? Array.from({ length: -delta }, () => 'up') : []);
              res = await sendKeysFast(hc, sessionAddr, [...nav, item.decision === 'rejected' ? 'n' : 'y'], sleep, sendOneKey, { useHcBatch }).catch((e) => ({ code: 1, stderr: String(e?.message || e) }));
              if (res?.code !== 0) break;
              marked += 1;
            }
            if (!res || res.code === 0) {
              await sleep(45);
              res = await sendKeysFast(hc, sessionAddr, ['esc'], sleep, sendOneKey, { useHcBatch }).catch((e) => ({ code: 1, stderr: String(e?.message || e) }));
            }
          }
          if (res?.code === 0 && commentBlock) {
            await sleep(100);
            res = await sendTextRetry(hc, sessionAddr, `[Artifact Review Comments (${comments.length})]\n${commentBlock}`).catch((e) => ({ code: 1, stderr: String(e?.message || e) }));
          }
        } else if (tui?.mode === 'detail') {
          rollbackDraft();
          notify?.({ title: '아티팩트 피커 열기 실패', body: '터미널이 아티팩트 상세 화면에 머물러 있습니다. 다시 시도하거나 터미널 보기를 확인해 주세요.', level: 'warning' });
          onDone?.(false, ncx); ncx?.notify?.(); return;
        }
      }
      if (!res) res = await sendTextRetry(hc, sessionAddr, text).catch((e) => ({ code: 1, stderr: String(e?.message || e) }));
      if (res?.code !== 0) {
        rollbackDraft();
        notify?.({ title: '아티팩트 리뷰 제출 실패', body: (res?.stderr || res?.stdout || '').trim(), level: 'error' });
        onDone?.(false, ncx); ncx?.notify?.(); return;
      }
      for (const item of list) {
        if (item.path) setArtifactReviewStatus(sessionAddr, item.path, item.decision, { shared, setShared, mtime: item.mtime });
      }
      clearStagedReviews(sessionAddr, { shared, setShared });
      const curDraft = view?.answerDrafts?.get?.(sessionAddr) || null;
      if (curDraft && coversPending && ((startDraftSig === null && curDraft.sig === undefined) || curDraft.sig === startDraftSig)) {
        view.answerDrafts.delete(sessionAddr);
      } else if (curDraft) {
        curDraft.submitting = false;
      }
      const appCnt = list.filter((d) => d.decision === 'approved').length;
      const rejCnt = list.length - appCnt;
      const summary = [appCnt ? `${appCnt} 승인` : '', rejCnt ? `${rejCnt} 거절` : ''].filter(Boolean).join(' · ');
      notify?.({ title: `아티팩트 리뷰 제출 완료 (${summary})`, body: list.map((d) => d.name).join(', ').slice(0, 120), level: 'info' });
      onDone?.(true, ncx);
      const refreshNow = (rcx) => guardedRefresh(rcx, { transcript: true, native: Boolean(target), room: true, transcriptScroll: true, nativeScroll: true });
      ncx?.timer?.after?.(60, refreshNow);
      ncx?.timer?.after?.(450, refreshNow);
      ncx?.notify?.();
    } finally { inflightArtifactSessions.delete(sessionAddr); }
  });
  return true;
};
