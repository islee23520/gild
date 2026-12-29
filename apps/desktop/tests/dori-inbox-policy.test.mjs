import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_DORI_REPLY_POLICY,
  DORI_POLICY_LABELS,
  DORI_REPLY_POLICIES,
  buildOneClickApprovePayload,
  buildSuggestedReplyDraft,
  classifyDoriThread,
  clearDoneThreads,
  filterVisibleDoneThreads,
  markThreadDone,
  normalizeDoriReplyPolicy,
  partitionDoriThreads,
  reopenThread,
} from '../mods/chat-layout/lib/dori-inbox-policy.js';
import { sendDoriMessage } from '../mods/chat-layout/lib/dori-client.js';

const mkThread = (overrides = {}) => ({
  key: 'slack|C01|1700.1',
  source: 'slack',
  channel: 'C01',
  channelDisplay: '#ops',
  thread: '1700.1',
  topic: '배포 일정 확인 부탁드립니다',
  lastAt: '2026-12-29T10:00:00Z',
  count: 2,
  externalCount: 2,
  followupCount: 0,
  replyRef: { source: 'slack', channel: 'C01', channelName: '#ops', thread: '1700.1' },
  ...overrides,
});

test('normalizeDoriReplyPolicy defaults to draft-approve and requires explicit opt-in for bot-only-auto', () => {
  assert.equal(DEFAULT_DORI_REPLY_POLICY, 'draft-approve');
  assert.deepEqual(DORI_REPLY_POLICIES, ['read-only', 'draft-approve', 'bot-only-auto']);
  assert.equal(normalizeDoriReplyPolicy(''), 'draft-approve');
  assert.equal(normalizeDoriReplyPolicy('unknown'), 'draft-approve');
  assert.equal(normalizeDoriReplyPolicy('read-only'), 'read-only');
  assert.equal(normalizeDoriReplyPolicy('bot-only-auto'), 'bot-only-auto');
  assert.equal(DORI_POLICY_LABELS['draft-approve'], '초안 승인');
});

test('classifyDoriThread auto-triages resolved/user-replied threads to done and flags dual-tag/ambiguous for needs_you + draft', () => {
  const th = mkThread();

  // 1. Unanswered external question -> needs_you + suggested draft under draft-approve
  const t1 = classifyDoriThread(th, [
    { role: 'user', external: true, text: '오늘 배포 일정 확인 부탁드립니다?', at: '2026-12-29T10:00:00Z' },
  ], {}, { policy: 'draft-approve', botLabel: 'Direct Bot' });
  assert.equal(t1.bucket, 'needs_you');
  assert.equal(t1.needsDraft, true);
  assert.ok(t1.draftText.includes('확인했습니다'));

  // 2. Direct Bot already answered & closed without asking owner -> auto done
  const t2 = classifyDoriThread(th, [
    { role: 'user', external: true, text: '오늘 배포 일정 알려줘', at: '2026-12-29T10:00:00Z' },
    { role: 'agent', external: true, text: '오늘 오후 3시 배포 예정입니다.', at: '2026-12-29T10:01:00Z' },
  ], {}, { policy: 'draft-approve' });
  assert.equal(t2.bucket, 'done');
  assert.equal(t2.reason, 'bot-resolved');

  // 3. Direct Bot asked owner a follow-up question -> stays needs_you
  const t3 = classifyDoriThread(th, [
    { role: 'user', external: true, text: '릴리스 승인 부탁', at: '2026-12-29T10:00:00Z' },
    { role: 'agent', external: false, text: '릴리스 승인해 주실까요?', at: '2026-12-29T10:01:00Z' },
  ], {}, { policy: 'draft-approve' });
  assert.equal(t3.bucket, 'needs_you');

  // 4. Owner already replied directly -> auto done
  const t4 = classifyDoriThread(th, [
    { role: 'user', external: true, text: '상태 공유 부탁', at: '2026-12-29T10:00:00Z' },
    { role: 'user', external: false, text: '완료했습니다.', at: '2026-12-29T10:02:00Z' },
  ], {}, { policy: 'draft-approve' });
  assert.equal(t4.bucket, 'done');
  assert.equal(t4.reason, 'user-replied');

  // 5. Dual user + bot tag under bot-only-auto -> MUST stay needs_you + draft (never auto-reply!)
  const dualTh = mkThread({ key: 'slack|C01|1700.2', topic: '@alice @direct-bot 검토 부탁' });
  const t5 = classifyDoriThread(dualTh, [
    { role: 'user', external: true, text: '<@U111|alice> <@U222|direct-bot> 이 스펙 봐주세요', at: '2026-12-29T10:05:00Z' },
  ], {}, { policy: 'bot-only-auto', botLabel: 'Direct Bot' });
  assert.equal(t5.bucket, 'needs_you');
  assert.equal(t5.signal.dualTag, true);
  assert.equal(t5.autoEligible, false);
  assert.equal(t5.needsDraft, true);

  // 6. Bot-only non-ambiguous tag under explicit bot-only-auto -> autoEligible
  const botOnlyTh = mkThread({ key: 'slack|C01|1700.3', topic: '@direct-bot 빌드 로그 요약' });
  const t6 = classifyDoriThread(botOnlyTh, [
    { role: 'user', external: true, text: '@direct-bot 최근 빌드 상태 요약해줘', at: '2026-12-29T10:06:00Z' },
  ], {}, { policy: 'bot-only-auto', botLabel: 'Direct Bot' });
  assert.equal(t6.bucket, 'needs_you');
  assert.equal(t6.signal.botOnlyTag, true);
  assert.equal(t6.autoEligible, true);

  // 7. Read-only policy never generates external send drafts
  const t7 = classifyDoriThread(th, [
    { role: 'user', external: true, text: '확인 부탁?', at: '2026-12-29T10:00:00Z' },
  ], {}, { policy: 'read-only' });
  assert.equal(t7.bucket, 'needs_you');
  assert.equal(t7.needsDraft, false);
  assert.equal(t7.draftText, '');

  // 8. Punctuated/parenthesized user mention still triggers dualTag (no auto-reply bypass)
  const parenTh = mkThread({ key: 'slack|C01|1700.4', topic: '(@alice) @direct-bot 로그 공유합니다' });
  const t8 = classifyDoriThread(parenTh, [
    { role: 'user', external: true, text: '(@alice) @direct-bot 로그 공유합니다', at: '2026-12-29T10:07:00Z' },
  ], {}, { policy: 'bot-only-auto', botLabel: 'Direct Bot' });
  assert.equal(t8.signal.dualTag, true);
  assert.equal(t8.autoEligible, false);
  assert.equal(t8.needsDraft, true);

  // 9. Partial substring of botLabel (e.g. @direct) must NOT match Direct Bot
  const partialTh = mkThread({ key: 'slack|C01|1700.5', topic: '@direct 오늘 작업 공유합니다' });
  const t9 = classifyDoriThread(partialTh, [
    { role: 'user', external: true, text: '@direct 오늘 작업 공유합니다', at: '2026-12-29T10:08:00Z' },
  ], {}, { policy: 'bot-only-auto', botLabel: 'Direct Bot' });
  assert.equal(t9.signal.botOnlyTag, false);
  assert.equal(t9.autoEligible, false);

  // 10. Bot asking owner without '?' still stays needs_you
  const t10 = classifyDoriThread(th, [
    { role: 'user', external: true, text: '초안 검토', at: '2026-12-29T10:00:00Z' },
    { role: 'agent', external: false, text: '이대로 보내도 될까요.', at: '2026-12-29T10:01:00Z' },
  ], {}, { policy: 'draft-approve' });
  assert.equal(t10.bucket, 'needs_you');
});

test('markThreadDone, reopenThread, clearDoneThreads, and buildOneClickApprovePayload enforce Inbox Zero lifecycle', () => {
  const th1 = mkThread({ key: 'slack|C01|1', lastAt: '2026-12-29T10:00:00Z', count: 1, externalCount: 1 });
  const th2 = mkThread({ key: 'slack|C01|2', lastAt: '2026-12-29T10:05:00Z', count: 2, externalCount: 2 });
  const turns = [
    { role: 'user', external: true, source: 'slack', channel: 'C01', thread: '1', text: '문의 1?' },
    { role: 'user', external: true, source: 'slack', channel: 'C01', thread: '2', text: '문의 2' },
    { role: 'agent', external: true, source: 'slack', channel: 'C01', thread: '2', text: '처리 완료했습니다.' },
  ];

  let state = {};
  const p1 = partitionDoriThreads([th1, th2], turns, state);
  assert.equal(p1.needsYou.length, 1);
  assert.equal(p1.done.length, 1);

  // Mark th1 done -> moves to done
  state = markThreadDone(state, th1, '2026-12-29T10:10:00Z');
  const p2 = partitionDoriThreads([th1, th2], turns, state);
  assert.equal(p2.needsYou.length, 0);
  assert.equal(p2.done.length, 2);

  // Clear done -> hides all current done items
  state = clearDoneThreads(state, p2.done);
  assert.equal(filterVisibleDoneThreads(p2.done, state).length, 0);

  // New message updates thread signature -> re-surfaces even under clock skew or same-second timestamp!
  const th1Skewed = mkThread({ key: 'slack|C01|1', lastAt: '2026-12-29T10:05:00Z', count: 2, externalCount: 2 });
  const p3Skew = partitionDoriThreads([th1Skewed], turns, state);
  assert.equal(p3Skew.needsYou.length, 1);

  const th1Updated = mkThread({ key: 'slack|C01|1', lastAt: '2026-12-29T11:00:00Z', count: 2, externalCount: 2 });
  const p3 = partitionDoriThreads([th1Updated], turns, state);
  assert.equal(p3.needsYou.length, 1);

  // Reopen moves back to needs_you
  state = reopenThread(state, th1.key);
  const p4 = partitionDoriThreads([th1], turns, state);
  assert.equal(p4.needsYou.length, 1);

  const draft = buildSuggestedReplyDraft(th1, turns.slice(0, 1));
  const payload = buildOneClickApprovePayload(th1, draft);
  assert.equal(payload.replyTarget.mode, 'external');
  assert.equal(payload.threadKey, th1.key);
});

test('sendDoriMessage enforces read-only policy against external reply targets', async () => {
  let execCalled = false;
  const res = await sendDoriMessage(
    { detected: true, inbox: '/tmp/inbox.jsonl' },
    '외부 회신 시도',
    [],
    { exec: async () => { execCalled = true; return { stdout: 'OK' }; } },
    { source: 'slack', channel: 'C01', thread: '1', mode: 'external' },
    { policy: 'read-only' },
  );
  assert.equal(res.ok, false);
  assert.equal(res.restore, true);
  assert.equal(execCalled, false);
});

test('Phase 2 desktop policy modules stay ToS-compliant (zero xoxc/cookie/impersonation)', async () => {
  for (const rel of [
    'mods/chat-layout/lib/dori-inbox-policy.js',
    'mods/chat-layout/ui/dori-slack-panel.js',
    'mods/chat-layout/ui/dori-slack-cards.js',
  ]) {
    const src = await fs.readFile(path.resolve(rel), 'utf8');
    assert.doesNotMatch(src, /xoxc|xoxd|cookie|impersonat/i);
  }
});
