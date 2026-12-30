import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachSummonRef,
  extractAnchoredReply,
  mergeSummonTurnsChronologically,
} from '../mods/chat-layout/lib/summon-anchor.js';
import { extractMagicKeywords, formatActiveModeBadge } from '../mods/chat-layout/lib/keyword-highlight.js';
import {
  buildGuestDeltaContext,
  buildGuestInviteCandidates,
  getSessionGuests,
  inviteGuestToStore,
  kickGuestFromStore,
  parseGuestSlashCommand,
  shouldTriggerGuestAutoAssist,
  updateGuestInStore,
} from '../mods/chat-layout/lib/workspace-guests.js';

test('invite, update, and kick guest speakers cleanly per workspace session', () => {
  let store = {};
  store = inviteGuestToStore(store, 'local/t1', { id: 'dori://host-a', kind: 'dori', label: 'Direct Bot' }, 5);
  store = inviteGuestToStore(store, 'local/t1', { id: 'macbook/t9', kind: 'agent', label: '#mobile (t9)', workspace: 'mobile' }, 5);
  assert.equal(getSessionGuests(store, 'local/t1').length, 2);
  assert.equal(getSessionGuests(store, 'local/t1')[0].lastSeenTurnCount, 5);

  // Self-invite ignored
  store = inviteGuestToStore(store, 'local/t1', { id: 'local/t1', kind: 'agent', label: 'self' }, 5);
  assert.equal(getSessionGuests(store, 'local/t1').length, 2);

  store = updateGuestInStore(store, 'local/t1', 'dori://host-a', { autoAssist: true, lastSeenTurnCount: 8 });
  assert.equal(getSessionGuests(store, 'local/t1')[0].autoAssist, true);
  assert.equal(getSessionGuests(store, 'local/t1')[0].lastSeenTurnCount, 8);

  store = kickGuestFromStore(store, 'local/t1', 'dori://host-a');
  assert.deepEqual(getSessionGuests(store, 'local/t1').map((g) => g.id), ['macbook/t9']);
});

test('buildGuestDeltaContext sends recent 4 turns on join and strictly new delta turns on follow-up', () => {
  const turns = [
    { role: 'user', text: 'turn-1' },
    { role: 'agent', text: 'turn-2' },
    { role: 'user', text: 'turn-3' },
    { role: 'agent', text: 'turn-4' },
    { role: 'user', text: 'turn-5' },
    { role: 'agent', text: 'turn-6' },
  ];
  const guest = { id: 'dori://host-a', label: 'Direct Bot', role: '총괄', lastSeenTurnCount: 4 };
  const target = { address: 'local/t1', spaceName: 'gild', name: 'AGY' };

  const first = buildGuestDeltaContext({ guest, target, prompt: '어떻게 생각해?', turns, isFirstCall: true });
  assert.match(first.text, /워크스페이스 방 합류/);
  assert.match(first.text, /turn-3/);
  assert.match(first.text, /turn-6/);
  assert.equal(first.nextSeenTurnCount, 6);

  const follow = buildGuestDeltaContext({ guest, target, prompt: '방금 결과 검토해줘', turns, isFirstCall: false });
  assert.match(follow.text, /직전 이후 새 대화/);
  assert.doesNotMatch(follow.text, /turn-2/);
  assert.match(follow.text, /turn-5/);
  assert.match(follow.text, /turn-6/);
  assert.equal(follow.deltaCount, 2);
});

test('parseGuestSlashCommand handles /invite and /kick and shouldTriggerGuestAutoAssist enforces 1-hop guard', () => {
  const cands = buildGuestInviteCandidates({
    doriInfo: { detected: true, machine: 'host-a', label: 'Direct Bot' },
    liveTerminals: [{ address: 'macbook/t9', state: 'live', status: 'idle', agent: 'agy', where: 'mobile' }],
    allAgents: [{ address: 'macbook/t9', status: 'idle', program: { name: 'agy', agent: true } }],
    currentAddress: 'local/t1',
  });
  const inv = parseGuestSlashCommand('/invite 도리', cands, []);
  assert.equal(inv?.action, 'invite');
  assert.equal(inv?.match?.id, 'dori://host-a');

  const openOnly = parseGuestSlashCommand('/invite', cands, []);
  assert.equal(openOnly?.openPicker, true);

  const kick = parseGuestSlashCommand('/kick t9', cands, [cands[1]]);
  assert.equal(kick?.action, 'kick');
  assert.equal(kick?.match?.id, 'macbook/t9');

  const seen = new Map();
  const g = { id: 'dori://host-a', autoAssist: true };
  assert.equal(shouldTriggerGuestAutoAssist({ guest: g, hostAddr: 'local/t1', hostTurnSig: 'h:10', seenAutoMap: seen }), true);
  // Same host turn signature MUST NOT re-trigger (1-hop loop guard)
  assert.equal(shouldTriggerGuestAutoAssist({ guest: g, hostAddr: 'local/t1', hostTurnSig: 'h:10', seenAutoMap: seen }), false);
  // Next distinct host turn triggers once
  assert.equal(shouldTriggerGuestAutoAssist({ guest: g, hostAddr: 'local/t1', hostTurnSig: 'h:12', seenAutoMap: seen }), true);
});

test('summon anchor rejects host convId collision, ignores unrelated guest turns, and merges chronologically', () => {
  const bridged = attachSummonRef('[워크스페이스 방 합류 · gild]\n요청: 확인해줘', 'abc12345');
  assert.match(bridged, /\| ref:abc12345\]/);

  // 1. Host convId collision MUST be rejected
  const col = extractAnchoredReply({
    turns: [{ role: 'user', text: 'host prompt' }, { role: 'agent', text: 'host own reply' }],
    refId: 'abc12345',
    fromConvId: 'conv-same',
    probeConvId: 'conv-same',
  });
  assert.equal(col.collision, true);
  assert.equal(col.isNew, false);
  assert.equal(col.text, '');

  // 2. Guest finishing its own unrelated task BEFORE our ref prompt landed MUST NOT trigger as our reply
  const unrelated = extractAnchoredReply({
    turns: [
      { role: 'user', text: 'Build LabCoat v36l' },
      { role: 'agent', text: 'LabCoat PR merged!' },
    ],
    refId: 'abc12345',
    baseCount: 1,
    baseText: 'old',
    fromConvId: 'conv-host',
    probeConvId: 'conv-guest',
  });
  assert.equal(unrelated.isNew, false);
  assert.equal(unrelated.text, '');

  // 3. Once ref prompt lands and guest replies AFTER it, capture exact anchored reply
  const anchored = extractAnchoredReply({
    turns: [
      { role: 'user', text: 'Build LabCoat v36l' },
      { role: 'agent', text: 'LabCoat PR merged!' },
      { role: 'user', text: '[워크스페이스 방 합류 · gild | ref:abc12345]\n요청: 확인해줘' },
      { role: 'agent', text: '확인 완료했습니다.' },
    ],
    refId: 'abc12345',
    baseCount: 1,
    baseText: 'old',
    fromConvId: 'conv-host',
    probeConvId: 'conv-guest',
  });
  assert.equal(anchored.isNew, true);
  assert.equal(anchored.anchored, true);
  assert.equal(anchored.text, '확인 완료했습니다.');

  // 4. Chronological merge places old summon turn BEFORE newer host turns (never stuck at bottom)
  const merged = mergeSummonTurnsChronologically(
    [
      { role: 'user', text: 'h1', at: '2026-12-30T10:00:00Z' },
      { role: 'agent', text: 'h2', at: '2026-12-30T10:05:00Z' },
    ],
    [
      { id: 's1', kind: 'user-call', text: 'guest call', at: '2026-12-30T10:02:00Z' },
    ],
  );
  assert.deepEqual(merged.map((t) => t.text), ['h1', 'guest call', 'h2']);
  assert.equal(merged[1]._isSummonTurn, true);

  // 5. v4.6.0 magic keywords: mass ulw loop & teamproject render as cohesive badges
  const kwHits = extractMagicKeywords('mass ulw loop as teamproject으로 진행해줘');
  assert.ok(kwHits.some((h) => h.label === 'MASS ULW LOOP'));
  assert.ok(kwHits.some((h) => h.label === 'TEAM MODE'));
  assert.equal(formatActiveModeBadge({ compoundMode: 'mass-ulw-loop', keywords: ['MASS-ULW', 'ULW-LOOP'] }), 'MASS ULW LOOP');
  assert.equal(formatActiveModeBadge({ keywords: ['TEAMMODE'] }), 'TEAMMODE');
});
