import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectCursorIndex,
  needsSubmitConfirm,
  promptContentFingerprint,
  verifyAndConfirmSubmission,
  waitForScreenTransition,
} from '../mods/chat-layout/lib/answer-screen.js';
import { dispatchPlan } from '../mods/chat-layout/lib/answer-dispatch.js';

const WRAPPED_Q_CURSOR_1 = [
  '? 윤서린 대통령 의상을 어떤 방식으로 교체할까요?',
  '❯ 1. (Recommended) 방법 A — 정본 코트 메쉬를',
  '     여성 8H 체형에 테일러드 리타겟 + 컬러 리텍스처',
  '     (0 크레딧, 화풍 100% 통일)',
  '  2. 방법 B — 신규 생성 메쉬로 교체',
  '     추가 설명 줄',
  '  3. Other (직접 입력)',
].join('\n');

const WRAPPED_Q_CURSOR_2 = WRAPPED_Q_CURSOR_1
  .replace('❯ 1. ', '  1. ')
  .replace('  2. ', '❯ 2. ');

test('detectCursorIndex accurately locates cursor across multi-line wrapped Korean options', () => {
  assert.equal(detectCursorIndex(WRAPPED_Q_CURSOR_1), 0);
  assert.equal(detectCursorIndex(WRAPPED_Q_CURSOR_2), 1);
});

test('promptContentFingerprint ignores cursor movement so waitForScreenTransition waits for real next question', async () => {
  assert.equal(promptContentFingerprint(WRAPPED_Q_CURSOR_1), promptContentFingerprint(WRAPPED_Q_CURSOR_2));
  const frames = [
    WRAPPED_Q_CURSOR_2,
    '? 두 번째 질문: 컬러 톤은?\n❯ 1. 버건디\n  2. 네이비',
  ];
  let idx = 0;
  const out = await waitForScreenTransition(
    async () => frames[Math.min(idx++, frames.length - 1)],
    promptContentFingerprint(WRAPPED_Q_CURSOR_1),
    async () => {},
    { maxWaitMs: 600, pollMs: 100 },
  );
  assert.equal(idx, 2);
  assert.match(out, /두 번째 질문/);
});

test('needsSubmitConfirm matches terse focused Submit and Korean 제출 rows', () => {
  assert.equal(needsSubmitConfirm('Review answers\n❯ Submit\n  Cancel'), true);
  assert.equal(needsSubmitConfirm('답변 확인\n❯ 제출\n  취소'), true);
  assert.equal(needsSubmitConfirm('⠋ WORKING\n❯ Submit'), false);
});

test('verifyAndConfirmSubmission retries once when prompt stays unchanged and fails cleanly if still stuck', async () => {
  const sent = [];
  let calls = 0;
  const okRes = await verifyAndConfirmSubmission({
    readScr: async () => (calls++ === 0 ? WRAPPED_Q_CURSOR_1 : '⠋ WORKING\nRunning command...'),
    initialFp: promptContentFingerprint(WRAPPED_Q_CURSOR_1),
    retryKeys: ['down', 'enter'],
    sendPacedFn: async (keys) => { sent.push(keys); },
    sendRawKeyFn: async (k) => { sent.push([k]); },
    sleepFn: async () => {},
    vDelay: 10,
  });
  assert.equal(okRes.delivered, true);
  assert.deepEqual(sent, [['down', 'enter']]);

  const stuckRes = await verifyAndConfirmSubmission({
    readScr: async () => WRAPPED_Q_CURSOR_1,
    initialFp: promptContentFingerprint(WRAPPED_Q_CURSOR_1),
    retryKeys: ['down', 'enter'],
    sendPacedFn: async () => {},
    sendRawKeyFn: async () => {},
    sleepFn: async () => {},
    vDelay: 10,
  });
  assert.equal(stuckRes.delivered, false);
});

test('dispatchPlan rolls back dismissedSig and notifies when terminal prompt never advances', async () => {
  const notices = [];
  const draft = { sig: 'q-sig-1', dismissedSig: null, locked: false, submitting: false };
  const view = { forceRefreshUntil: 0, refreshTranscript() {}, refreshNative() {} };
  let spawned = null;
  const cx = {
    notify() {},
    sleep: async () => {},
    timer: { after() {} },
    spawn(fn) { spawned = fn(cx); },
  };
  const hc = async (args) => {
    if (args[0] === 'read') return { code: 0, stdout: WRAPPED_Q_CURSOR_1, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  dispatchPlan(
    { address: 'windows/t1' },
    { mode: 'keys-seq', steps: [['down', 'enter']] },
    draft,
    view,
    cx,
    { hc, notify: (n) => notices.push(n), stepDelay: 1, writeInDelay: 1, verifyDelay: 1 },
  );
  await spawned;
  assert.equal(draft.dismissedSig, null, 'failed delivery must restore card instead of keeping dismissedSig');
  assert.equal(draft.locked, true);
  assert.equal(draft.submitting, false);
  assert.equal(notices.some((n) => n.level === 'error'), true);
});
