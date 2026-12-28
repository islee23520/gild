import assert from 'node:assert/strict';
import test from 'node:test';
import { handleWorkspaceGuestsGet, handleWorkspaceGuestsPost } from '../server/workspace-guests.mjs';

test('workspace-guests endpoints persist invite, toggle-auto, and kick cleanly', async () => {
  let saved = {};
  const loadPrefs = async () => saved;
  const savePrefs = async (patch) => { saved = { ...saved, ...patch }; };

  const r1 = await handleWorkspaceGuestsPost({
    body: {
      action: 'invite',
      sessionAddress: 'local/t1',
      guest: { id: 'dori://host-a', kind: 'dori', label: 'Direct Bot', lastSeenTurnCount: 3 },
    },
    loadPrefs,
    savePrefs,
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.payload.guests.length, 1);
  assert.equal(r1.payload.guests[0].id, 'dori://host-a');

  const r2 = await handleWorkspaceGuestsPost({
    body: { action: 'toggle-auto', sessionAddress: 'local/t1', guestId: 'dori://host-a', autoAssist: true },
    loadPrefs,
    savePrefs,
  });
  assert.equal(r2.payload.guests[0].autoAssist, true);

  const g = await handleWorkspaceGuestsGet({
    url: new URL('http://localhost/api/workspace/guests?address=local/t1'),
    loadPrefs,
  });
  assert.equal(g.payload.guests.length, 1);
  assert.equal(g.payload.guests[0].autoAssist, true);

  const r3 = await handleWorkspaceGuestsPost({
    body: { action: 'kick', sessionAddress: 'local/t1', guestId: 'dori://host-a' },
    loadPrefs,
    savePrefs,
  });
  assert.equal(r3.payload.guests.length, 0);
});
