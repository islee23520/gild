import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ANSWER_MODES,
  computeAnswerCardCaps,
  formatAnswerPeekSummary,
  resolveAnswerCardMode,
  setAnswerCardMode,
  shouldRenderComposer,
  syncAnswerCardOnScroll,
} from '../mods/chat-layout/lib/answer-card-layout.js';
import { createAnswerDraft } from '../mods/chat-layout/lib/answer-state.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('computeAnswerCardCaps scales dynamically with feedHeight and stays bounded', () => {
  const unmeasured = computeAnswerCardCaps(0);
  assert.equal(unmeasured.cardMaxH, 280);
  assert.equal(unmeasured.optionsMaxH, 180);

  const shortPane = computeAnswerCardCaps(480);
  assert.ok(shortPane.cardMaxH <= Math.round(480 * 0.4), `expected <=40% of 480, got ${shortPane.cardMaxH}`);
  assert.ok(shortPane.optionsMaxH >= 84 && shortPane.optionsMaxH < shortPane.cardMaxH);

  const tallPane = computeAnswerCardCaps(1200);
  assert.equal(tallPane.cardMaxH, 320);
  assert.equal(tallPane.optionsMaxH, 204);
  assert.equal(tallPane.artListMaxH, 180);
});

test('shouldRenderComposer enforces slot swap in expanded and peek modes and unlocks in composer mode', () => {
  const prompt = { kind: 'questions', title: 'Choose strategy', questions: [{ question: 'Choose strategy', options: [] }] };
  const draft = createAnswerDraft(prompt);

  assert.equal(shouldRenderComposer(null, draft), true);
  assert.equal(resolveAnswerCardMode(draft), ANSWER_MODES.EXPANDED);
  assert.equal(shouldRenderComposer(prompt, draft), false);

  setAnswerCardMode(draft, ANSWER_MODES.PEEK, { auto: false });
  assert.equal(resolveAnswerCardMode(draft), ANSWER_MODES.PEEK);
  assert.equal(shouldRenderComposer(prompt, draft), false);

  setAnswerCardMode(draft, ANSWER_MODES.COMPOSER, { auto: false });
  assert.equal(resolveAnswerCardMode(draft), ANSWER_MODES.COMPOSER);
  assert.equal(shouldRenderComposer(prompt, draft), true);
});

test('syncAnswerCardOnScroll auto-collapses on scroll up and auto-expands only when auto-collapsed', () => {
  const prompt = { kind: 'questions', title: 'Pick mode', questions: [{ question: 'Pick mode', options: [] }] };
  const draft = createAnswerDraft(prompt);

  // Scrolling up while focused in write-in input must NOT collapse
  assert.equal(syncAnswerCardOnScroll(draft, { stickToBottom: false, inputFocused: true }), false);
  assert.equal(resolveAnswerCardMode(draft), ANSWER_MODES.EXPANDED);

  // Scrolling up normally auto-collapses to peek
  assert.equal(syncAnswerCardOnScroll(draft, { stickToBottom: false, inputFocused: false }), true);
  assert.equal(resolveAnswerCardMode(draft), ANSWER_MODES.PEEK);
  assert.equal(draft.autoPeek, true);

  // Returning to bottom auto-expands back to expanded
  assert.equal(syncAnswerCardOnScroll(draft, { stickToBottom: true, inputFocused: false }), true);
  assert.equal(resolveAnswerCardMode(draft), ANSWER_MODES.EXPANDED);
  assert.equal(draft.autoPeek, false);

  // Manual collapse is respected even when returning to bottom
  setAnswerCardMode(draft, ANSWER_MODES.PEEK, { auto: false });
  assert.equal(syncAnswerCardOnScroll(draft, { stickToBottom: true, inputFocused: false }), false);
  assert.equal(resolveAnswerCardMode(draft), ANSWER_MODES.PEEK);

  // Manual composer mode is untouched by scroll transitions
  setAnswerCardMode(draft, ANSWER_MODES.COMPOSER, { auto: false });
  assert.equal(syncAnswerCardOnScroll(draft, { stickToBottom: false, inputFocused: false }), false);
  assert.equal(syncAnswerCardOnScroll(draft, { stickToBottom: true, inputFocused: false }), false);
  assert.equal(resolveAnswerCardMode(draft), ANSWER_MODES.COMPOSER);
});

test('formatAnswerPeekSummary formats multi-question progress and artifact approvals concisely', () => {
  const multiQ = formatAnswerPeekSummary({
    pendingPrompt: {
      kind: 'questions',
      title: 'Step 1',
      questions: [{ question: 'First question?' }, { question: 'Second question?' }],
    },
    step: 1,
    qCount: 2,
    answered: 1,
    total: 2,
  });
  assert.equal(multiQ, 'Q2/2 (1/2 선택) · Second question?');

  const art = formatAnswerPeekSummary({
    pendingPrompt: {
      kind: 'artifact-approval',
      artifact: { name: 'plan.md' },
      pendingCount: 3,
    },
  });
  assert.equal(art, 'plan.md 외 2건 승인 대기');
});

test('Desktop main.js, answer-card.js, and review-comments-bar.js wire slot swap, peek bar, and dynamic caps', () => {
  const readMod = (rel) => fs.readFileSync(path.join(ROOT, 'mods', 'chat-layout', rel), 'utf8');
  const mainJs = readMod('main.js');
  const answerCardJs = readMod('ui/answer-card.js');
  const reviewBarJs = readMod('ui/review-comments-bar.js');

  assert.equal(mainJs.includes('shouldRenderComposer('), true);
  assert.equal(mainJs.includes('syncAnswerCardOnScroll('), true);
  assert.equal(mainJs.includes("'feedHeight'"), true);
  assert.equal(answerCardJs.includes('renderAnswerPeekBar'), true);
  assert.equal(answerCardJs.includes('computeAnswerCardCaps'), true);
  assert.equal(answerCardJs.includes('ans-collapse'), true);
  assert.equal(answerCardJs.includes('ans-to-composer'), true);
  assert.equal(reviewBarJs.includes('art-q-scroll'), true);
});
