import assert from 'node:assert/strict';
import test from 'node:test';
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
