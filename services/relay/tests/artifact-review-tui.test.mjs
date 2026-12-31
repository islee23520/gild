import assert from 'node:assert/strict';
import test from 'node:test';

import { buildArtifactReviewText, handleArtifactReview } from '../server/artifact-review.mjs';
import { buildAgyPickerKeys, detectAgyArtifactTui } from '../server/artifact-tui.mjs';
import { detectPendingPrompt } from '../server/prompt-detect.mjs';

const PICKER_SCREEN = [
  'Action required (2 left)',
  '› [ ] new plan.md   open  approve reject',
  '  [ ] new walkthrough.md',
  'Keyboard: ↑/↓ Navigate  y/n Approve/reject  shift+a Approve all  p Preview  esc Done',
].join('\n');

const BANNER_SCREEN = '   2 artifacts · /artifact to review\n> ';

test('relay prompt-detect and artifact-tui detect agy /artifact picker & banner', () => {
  const picker = detectAgyArtifactTui(PICKER_SCREEN);
  assert.equal(picker?.mode, 'picker');
  assert.equal(picker?.pendingCount, 2);
  assert.deepEqual(buildAgyPickerKeys(picker, { action: 'approve', artifactName: 'walkthrough.md' }), ['down', 'y', 'esc']);
  assert.deepEqual(buildAgyPickerKeys(picker, { action: 'approve-all', approveAll: true }), ['shift+a', 'esc']);

  const prompt = detectPendingPrompt({ status: 'idle', rawScreen: BANNER_SCREEN });
  assert.equal(prompt?.kind, 'artifact-approval');
  assert.equal(prompt?.tuiMode, 'banner');
  assert.equal(prompt?.pendingCount, 2);

  assert.equal(detectAgyArtifactTui('You can run /artifact to review plans anytime.\n> '), null);
  assert.equal(detectAgyArtifactTui('Action required (2 left)\nDone\n> '), null);
  assert.equal(detectAgyArtifactTui('Keyboard: y/n Approve/reject  esc Done\nDone\n> '), null);
  assert.equal(buildAgyPickerKeys(picker, { action: 'approve', artifactName: 'missing.md' }), null);
  assert.equal(buildAgyPickerKeys(picker, { action: 'reject', artifactName: 'plan.md', approveAll: true }), null);
  // Single-artifact banner emits empty artifact.name so unnamed approve resolves the unique pending picker row
  const singleBanner = detectPendingPrompt({ status: 'idle', rawScreen: '   1 artifact · /artifact to review\n> ' });
  assert.equal(singleBanner?.artifact?.name, '');
  const singlePicker = detectAgyArtifactTui('[ ] old.md\nAction required (1 left)\n› [ ] new current.md   open  approve reject\nKeyboard: y/n Approve/reject  esc Done');
  assert.deepEqual(singlePicker?.items.map((x) => x.name), ['current.md']);
  assert.deepEqual(buildAgyPickerKeys(singlePicker, { action: 'approve', artifactName: '' }), ['y', 'esc']);
  const clippedPicker = detectAgyArtifactTui('Action required (2 left)\n› [ ] new only_visible.md   open  approve reject\nKeyboard: y/n Approve/reject  esc Done');
  assert.equal(buildAgyPickerKeys(clippedPicker, { action: 'approve', artifactName: '' }), null);
  const headerlessPicker = detectAgyArtifactTui('[ ] old.md\nLog line\n› [ ] new live.md   open  approve reject\nKeyboard: y/n Approve/reject  esc Done');
  assert.deepEqual(headerlessPicker?.items.map((x) => x.name), ['live.md']);
  const realAgyPicker = detectAgyArtifactTui([
    'Action required (2 left)',
    '  □ new review_v3_spec.md',
    '› □ new review_v3_qa.md   open  approve reject',
    '  ✓ approved design_v2.md',
    'Keyboard: ↑/↓ Navigate  y/n Approve/reject  shift+a Approve all  p Preview  ctrl+g open in editor  esc Done',
    'accept-edits · Orchestrator · Gemini Neon · high',
    '◎ REVIEW │ agy user@example.com',
    '[hc] only its screen: it is blocked; history is not scrolled in this state',
  ].join('\n'));
  assert.equal(realAgyPicker?.mode, 'picker');
  assert.equal(realAgyPicker?.cursorIndex, 1);
  assert.deepEqual(realAgyPicker?.items.map((x) => `${x.name}:${x.status}`), [
    'review_v3_spec.md:pending',
    'review_v3_qa.md:pending',
    'design_v2.md:approved',
  ]);
});

test('relay handleArtifactReview rejects missing target (409), contradictory reject+approveAll (400), and concurrent in-flight reviews (409)', async () => {
  const mkBridge = (delayMs = 0) => ({
    readScreen: async () => {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      return PICKER_SCREEN;
    },
    sendKeys: async () => {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      return { code: 0, stdout: '', stderr: '' };
    },
    sendText: async () => ({ code: 0, stdout: '', stderr: '' }),
  });

  const contra = await handleArtifactReview({ body: { address: 't-contra', action: 'reject', approveAll: true, artifactName: 'plan.md' }, bridge: mkBridge(), sleepFn: async () => {} });
  assert.equal(contra.status, 400);
  assert.equal(contra.payload.code, 'contradictory_action');

  const miss = await handleArtifactReview({ body: { address: 't-miss', action: 'approve', artifactName: 'missing.md' }, bridge: mkBridge(), sleepFn: async () => {} });
  assert.equal(miss.status, 409);
  assert.equal(miss.payload.code, 'artifact_target_mismatch');

  const slowBridge = mkBridge(25);
  const p1 = handleArtifactReview({ body: { address: 't-race', action: 'approve', artifactName: 'plan.md' }, bridge: slowBridge, sleepFn: async () => {} });
  const p2 = handleArtifactReview({ body: { address: 't-race', action: 'approve', artifactName: 'walkthrough.md' }, bridge: slowBridge, sleepFn: async () => {} });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 409);
  assert.equal(r2.payload.code, 'review_in_flight');
});

test('relay handleArtifactReview auto-branches for agy /artifact TUI and multi-comment reviews', async () => {
  const keyLog = [];
  const sentTexts = [];
  let reads = 0;
  const bridge = {
    readScreen: async () => {
      reads += 1;
      return reads === 1 ? BANNER_SCREEN : PICKER_SCREEN;
    },
    sendKeys: async (_addr, keys) => {
      keyLog.push(keys);
      return { code: 0, stdout: '', stderr: '' };
    },
    sendText: async (_addr, text) => {
      sentTexts.push(text);
      return { code: 0, stdout: '', stderr: '' };
    },
  };

  const res = await handleArtifactReview({
    body: {
      address: 't1',
      action: 'approve',
      artifactName: 'walkthrough.md',
      comments: [{ name: 'walkthrough.md', section: 'Tests', text: 'Include latency numbers' }],
    },
    bridge,
    sleepFn: async () => {},
  });
  assert.equal(res.status, 200);
  assert.equal(res.payload.via, 'agy-tui+chat');
  assert.deepEqual(keyLog, [['ctrl+r'], ['down', 'y'], ['esc']]);
  assert.equal(sentTexts.length, 1);
  assert.ok(sentTexts[0].includes('1. [walkthrough.md · "Tests"] Include latency numbers'));

  const textOnly = buildArtifactReviewText({
    action: 'approve-all',
    artifactName: 'plan.md',
    comments: [{ name: 'plan.md', text: 'Looks great' }],
  });
  assert.ok(textOnly.includes('[Approved All] plan.md'));
  assert.ok(textOnly.includes('1. [plan.md] Looks great'));

  // Batch mixed decisions (approve + reject) run in one picker session with single esc
  const batchKeys = [];
  let bReads = 0;
  const PICKER_AFTER = [
    'Action required (1 left)',
    '› [✓] new plan.md   approved',
    '  [ ] new walkthrough.md',
    'Keyboard: ↑/↓ Navigate  y/n Approve/reject  shift+a Approve all  p Preview  esc Done',
  ].join('\n');
  const bRes = await handleArtifactReview({
    body: {
      address: 't-batch',
      action: 'batch',
      decisions: [
        { name: 'plan.md', path: '/tmp/plan.md', decision: 'approved' },
        { name: 'walkthrough.md', path: '/tmp/walkthrough.md', decision: 'rejected' },
      ],
    },
    bridge: {
      readScreen: async () => { bReads += 1; return bReads === 1 ? BANNER_SCREEN : (bReads === 2 ? PICKER_SCREEN : PICKER_AFTER); },
      sendKeys: async (_addr, ks) => { batchKeys.push(ks); return { code: 0, stdout: '', stderr: '' }; },
      sendText: async () => ({ code: 0, stdout: '', stderr: '' }),
    },
    sleepFn: async () => {},
  });
  assert.equal(bRes.status, 200);
  assert.equal(bRes.payload.via, 'agy-tui');
  assert.deepEqual(batchKeys, [['ctrl+r'], ['y'], ['down', 'n'], ['esc']]);
});
