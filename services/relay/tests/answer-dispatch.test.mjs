import test from 'node:test';
import assert from 'node:assert/strict';
import { handleChatAnswer, needsRelaySubmitConfirm, splitPacedKeyChunks } from '../server/answer-dispatch.mjs';

test('splitPacedKeyChunks separates nav keys from space/enter bursts', () => {
  assert.deepEqual(splitPacedKeyChunks(['down', 'down', 'enter']), [['down', 'down'], ['enter']]);
  assert.deepEqual(splitPacedKeyChunks(['down', 'space', 'down', 'space', 'enter']), [
    ['down'], ['space'], ['down'], ['space'], ['enter'],
  ]);
  assert.deepEqual(splitPacedKeyChunks(['', null, 'enter']), [['enter']]);
});

test('needsRelaySubmitConfirm matches submit screens and ignores active work', () => {
  assert.equal(needsRelaySubmitConfirm('Review your answers\nPress Enter to submit'), true);
  assert.equal(needsRelaySubmitConfirm('Ready to submit'), true);
  assert.equal(needsRelaySubmitConfirm('확인 후 제출'), true);
  assert.equal(needsRelaySubmitConfirm('Thought for 2s\nesc to cancel'), false);
  assert.equal(needsRelaySubmitConfirm('All done.'), false);
});

test('handleChatAnswer runs paced keys, write-in force send, and submit confirmation', async () => {
  const events = [];
  let reads = 0;
  const bridge = {
    async sendKeys(address, keys) {
      events.push(['keys', address, keys]);
      return { code: 0, stdout: '' };
    },
    async sendText(address, text, force) {
      events.push(['text', address, text, force]);
      return { code: 0, stdout: '' };
    },
    async readScreen(address, lines) {
      reads += 1;
      events.push(['read', address, lines]);
      return reads === 1 ? 'Review your answers\nPress Enter to submit' : 'Working...';
    },
  };
  const sleepFn = async (ms) => { events.push(['sleep', ms]); };

  const res = await handleChatAnswer({
    body: {
      address: 't1',
      steps: [
        { type: 'keys', keys: ['down', 'space', 'enter'] },
        { type: 'write-in', navKeys: ['down', 'down', 'enter'], text: 'custom reply' },
      ],
    },
    bridge,
    sleepFn,
  });

  assert.equal(res.status, 200);
  assert.deepEqual(res.payload, { ok: true, steps: 2, confirmed: 1 });
  assert.deepEqual(events, [
    ['keys', 't1', ['down']],
    ['sleep', 75],
    ['keys', 't1', ['space']],
    ['sleep', 75],
    ['keys', 't1', ['enter']],
    ['sleep', 180],
    ['keys', 't1', ['down', 'down']],
    ['sleep', 75],
    ['keys', 't1', ['enter']],
    ['sleep', 220],
    ['text', 't1', 'custom reply', true],
    ['sleep', 400],
    ['read', 't1', 28],
    ['keys', 't1', ['enter']],
    ['sleep', 320],
    ['read', 't1', 28],
  ]);
});

test('handleChatAnswer validates inputs and surfaces bridge failures', async () => {
  const bad = await handleChatAnswer({ body: { address: '', steps: [] }, bridge: {} });
  assert.equal(bad.status, 400);

  const failed = await handleChatAnswer({
    body: { address: 'host-a/t2', steps: [{ type: 'keys', keys: ['enter'] }] },
    bridge: { sendKeys: async () => ({ code: 1, stderr: 'terminal gone' }) },
    sleepFn: async () => {},
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.payload.error, 'terminal gone');
});
