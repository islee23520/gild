import test from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import { PassThrough } from 'node:stream';
import {
  detectRelayCursorIndex,
  encodeLogicalKeyToPty,
  handleChatAnswer,
  needsRelaySubmitConfirm,
  retargetRelayKeys,
  splitPacedKeyChunks,
} from '../server/answer-dispatch.mjs';

test('splitPacedKeyChunks emits 1 key per call to avoid TUI/ConPTY burst drops', () => {
  assert.deepEqual(splitPacedKeyChunks(['down', 'down', 'enter']), [['down'], ['down'], ['enter']]);
  assert.deepEqual(splitPacedKeyChunks(['down', 'space', 'down', 'space', 'enter']), [
    ['down'], ['space'], ['down'], ['space'], ['enter'],
  ]);
  assert.deepEqual(splitPacedKeyChunks(['', null, 'enter']), [['enter']]);
});

test('detectRelayCursorIndex and retargetRelayKeys align relative to live cursor position', () => {
  assert.equal(detectRelayCursorIndex('Pick:\n  1. A\n❯ 2. B\n  3. C'), 1);
  assert.equal(detectRelayCursorIndex('Pick:\n  1. Long option A\n     wrapped line\n❯ 2. Option B\n     wrapped B\n  3. C'), 1);
  assert.equal(detectRelayCursorIndex('Pick:\n  [ ] A\n  [ ] B\n▸ [x] C'), 2);
  assert.deepEqual(retargetRelayKeys(['down', 'enter'], 1), ['enter']);
  assert.deepEqual(retargetRelayKeys(['enter'], 2), ['up', 'up', 'enter']);
  assert.deepEqual(retargetRelayKeys(['down', 'down', 'enter'], 0), ['down', 'down', 'enter']);
});

test('needsRelaySubmitConfirm matches submit screens with AGY WORKING footer and ignores live Generating/Running', () => {
  assert.equal(needsRelaySubmitConfirm('Review your answers\nPress Enter to submit'), true);
  assert.equal(needsRelaySubmitConfirm('▸ Thought for 9s\nReady to submit\n⠴ WORKING │ G7d 100%'), true);
  assert.equal(needsRelaySubmitConfirm('✓ Submit'), true);
  assert.equal(needsRelaySubmitConfirm('확인 후 제출'), true);
  assert.equal(needsRelaySubmitConfirm('Thought for 2s\nesc to cancel'), false);
  assert.equal(needsRelaySubmitConfirm('⣾ Generating...\n✓ Submit'), false);
  assert.equal(needsRelaySubmitConfirm('All done.'), false);
});

test('handleChatAnswer retries and fails cleanly on Windows AGY screen containing Thought/Ran/WORKING noise', async () => {
  const winScreen = [
    '▸ Thought for 9s, 135 tokens',
    '● Ran 4 commands',
    '? 진행할까요?',
    '> 1. 승인',
    '  2. 보류',
    'esc to cancel',
    '⠴ WORKING │ G7d 100%',
  ].join('\n');
  let keyCalls = 0;
  const res = await handleChatAnswer({
    body: { address: 'windows/t1', steps: [{ type: 'keys', keys: ['down', 'enter'] }] },
    bridge: {
      sendKeys: async () => { keyCalls += 1; return { code: 0, stdout: '' }; },
      sendText: async () => ({ code: 0, stdout: '' }),
      readScreen: async () => winScreen,
    },
    sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
  });
  assert.equal(res.status, 502);
  assert.equal(keyCalls >= 3, true);
});

test('handleChatAnswer aligns cursor, waits for screen transition, and confirms submit', async () => {
  const events = [];
  let reads = 0;
  const screens = [
    'Q1?\n  1. Alpha\n❯ 2. Beta\n  3. Gamma', // before step 1: cursor already on 2!
    'Q2?\n❯ 1. One\n  2. Two\n  3. Other', // transition poll after step 1
    'Q2?\n❯ 1. One\n  2. Two\n  3. Other', // before step 2: cursor on 1
    'Review your answers\nPress Enter to submit', // post-submit check 1
    'Thought for 1s\nesc to cancel', // post-submit check 2 -> active work
  ];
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
      const idx = Math.min(reads, screens.length - 1);
      reads += 1;
      events.push(['read', address, lines]);
      return screens[idx];
    },
  };
  const sleepFn = async (ms) => { events.push(['sleep', ms]); };

  const res = await handleChatAnswer({
    body: {
      address: 't1',
      steps: [
        { type: 'keys', keys: ['down', 'enter'] }, // wanted option 2; cursor already at 2 -> only ['enter']!
        { type: 'write-in', navKeys: ['down', 'down', 'enter'], text: 'custom reply' },
      ],
    },
    bridge,
    sleepFn,
  });

  assert.equal(res.status, 200);
  assert.deepEqual(res.payload, { ok: true, steps: 2, confirmed: 1 });
  assert.deepEqual(events, [
    ['read', 't1', 40],
    ['keys', 't1', ['enter']],
    ['sleep', 120],
    ['read', 't1', 32],
    ['read', 't1', 40],
    ['keys', 't1', ['down']],
    ['sleep', 55],
    ['keys', 't1', ['down']],
    ['sleep', 55],
    ['keys', 't1', ['enter']],
    ['sleep', 160],
    ['text', 't1', 'custom reply', true],
    ['sleep', 220],
    ['read', 't1', 40],
    ['keys', 't1', ['enter']],
    ['sleep', 260],
    ['read', 't1', 40],
  ]);
});

test('handleChatAnswer validates inputs and surfaces bridge failures', async () => {
  const bad = await handleChatAnswer({ body: { address: '', steps: [] }, bridge: {} });
  assert.equal(bad.status, 400);

  const failed = await handleChatAnswer({
    body: { address: 'host-a/t2', steps: [{ type: 'keys', keys: ['enter'] }] },
    bridge: { sendKeys: async () => ({ code: 1, stderr: 'terminal gone' }) },
    sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.payload.error, 'terminal gone');
  assert.equal(failed.payload.personOnly, false);

  const po = await handleChatAnswer({
    body: { address: 'host-win/t2mw', steps: [{ type: 'keys', keys: ['down', 'enter'] }] },
    bridge: {
      readScreen: async () => 'Q?\n  1. A\n❯ 2. B\n  3. C',
      sendKeys: async () => ({ code: 1, stderr: '{"error":{"kind":"person_only","message":"nothing was sent"}}' }),
    },
    sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
  });
  assert.equal(po.status, 502);
  assert.equal(po.payload.personOnly, true);
  assert.equal(po.payload.cursorIndex, 1);
  assert.equal(po.payload.stepIndex, 0);
});

test('handleChatAnswer transparently falls back to interactive PTY on person_only, replies to DA1, and confirms submit', async () => {
  assert.equal(encodeLogicalKeyToPty('down'), '\x1b[B');
  assert.equal(encodeLogicalKeyToPty('enter'), '\r');
  assert.equal(encodeLogicalKeyToPty('esc'), '\x1b');

  const ptyInputs = [];
  let ptyKilled = false;
  let screenIdx = 0;
  const screens = [
    'Q1?\n❯ 1. A\n  2. B',
    'Review your answers\nPress Enter to submit',
    'Thought for 1s\n⣾ Generating...',
  ];

  const res = await handleChatAnswer({
    body: { address: 'win/t2mw', steps: [{ type: 'keys', keys: ['down', 'enter'] }] },
    bridge: {
      readScreen: async () => screens[Math.min(screenIdx++, screens.length - 1)],
      sendKeys: async () => ({ code: 1, stderr: '{"error":{"kind":"person_only","message":"nothing was sent"}}' }),
      sendText: async () => ({ code: 1, stderr: 'person_only' }),
    },
    spawnPty: () => {
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.killed = false;
      proc.kill = () => { proc.killed = true; ptyKilled = true; };
      proc.stdin.on('data', (chunk) => {
        for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
          const parsed = JSON.parse(line);
          ptyInputs.push(parsed.data);
          if (parsed.data === '\x1b[?62;22c') {
            proc.stdout.write('\x1b[!p\x1b[2J');
          }
        }
      });
      setTimeout(() => proc.stdout.write('\x1b]10;?\x1b\\\x1b[16t\x1b[c'), 5);
      return proc;
    },
    sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
  });

  assert.equal(res.status, 200);
  assert.equal(res.payload.ok, true);
  assert.equal(res.payload.viaPty, true);
  assert.equal(res.payload.confirmed, 1);
  // First input is DA1 capability reply, followed by 'down' (\x1b[B), 'enter' (\r), and final submit-confirm '\r'.
  assert.deepEqual(ptyInputs, ['\x1b[?62;22c', '\x1b[B', '\r', '\r']);
  assert.equal(ptyKilled, true);
});

test('handleChatAnswer hardens large-chunk DA1, literal retarget:false, cancel Esc, no duplicate replay, and stdin EPIPE', async () => {
  // 1. Rejects leading-dash address
  const badAddr = await handleChatAnswer({ body: { address: '--flag', steps: [{ type: 'keys', keys: ['enter'] }] }, bridge: {} });
  assert.equal(badAddr.status, 400);

  // 2. Literal retarget:false on ['enter'] with curCursor > 0 does NOT send 'up'
  const literalSent = [];
  let litRead = 0;
  const litRes = await handleChatAnswer({
    body: { address: 't1', steps: [{ type: 'keys', keys: ['enter'], retarget: false }] },
    bridge: {
      readScreen: async () => (litRead++ === 0 ? 'Approve?\n  1. A\n  2. B\n❯ 3. C' : 'Approved.\n⣾ Generating...'),
      sendKeys: async (_a, keys) => { literalSent.push(...keys); return { code: 0 }; },
    },
    sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
  });
  assert.equal(litRes.status, 200);
  assert.deepEqual(literalSent, ['enter']);

  // 3. Esc cancel NEVER auto-confirms Submit screen
  const escSent = [];
  const escRes = await handleChatAnswer({
    body: { address: 't1', steps: [{ type: 'keys', keys: ['esc'], retarget: false }] },
    bridge: {
      readScreen: async () => 'Review your answers\nPress Enter to submit',
      sendKeys: async (_a, keys) => { escSent.push(...keys); return { code: 0 }; },
    },
    sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
  });
  assert.equal(escRes.status, 502);
  assert.deepEqual(escSent, ['esc']);

  // 4. Large >300 byte chunk containing DA1 + attach reset still detected, AND partial CLI->PTY fallback does NOT replay duplicate keys
  const ptyInputs = [];
  const cliSent = [];
  let cliCount = 0;
  const noReplay = await handleChatAnswer({
    body: { address: 'win/t2', steps: [{ type: 'keys', keys: ['down', 'enter'] }] },
    bridge: {
      readScreen: async () => 'Q?\n❯ 1. A\n  2. B',
      sendKeys: async (_a, keys) => {
        cliCount += 1;
        if (cliCount === 1) { cliSent.push(...keys); return { code: 0 }; }
        return { code: 1, stderr: 'person_only' };
      },
    },
    spawnPty: () => {
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.kill = () => { proc.emit('exit', 0); };
      proc.stdin.on('data', (chunk) => {
        for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
          ptyInputs.push(JSON.parse(line).data);
        }
      });
      // Emit DA1 + attach reset followed by 350 bytes of redraw in ONE chunk
      setTimeout(() => proc.stdout.write(`\x1b[c\x1b[!p\x1b[2J${'X'.repeat(350)}`), 5);
      return proc;
    },
    sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
  });
  assert.equal(noReplay.status, 502);
  assert.equal(noReplay.payload.personOnly, false);
  assert.deepEqual(cliSent, ['down']);
  assert.deepEqual(ptyInputs, ['\x1b[?62;22c', '\r']);

  // 5. Async stdin EPIPE fails cleanly without uncaught exception
  const epipeRes = await handleChatAnswer({
    body: { address: 'win/t3', steps: [{ type: 'keys', keys: ['enter'] }] },
    bridge: {
      readScreen: async () => 'Q?\n❯ 1. A',
      sendKeys: async () => ({ code: 1, stderr: 'person_only' }),
    },
    spawnPty: () => {
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.kill = () => { proc.emit('exit', 0); };
      proc.stdin.write = (_data, cb) => {
        setTimeout(() => {
          proc.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
          cb?.(new Error('write EPIPE'));
        }, 2);
        return false;
      };
      setTimeout(() => proc.stdout.write('\x1b[!p\x1b[2J'), 5);
      return proc;
    },
    sleepFn: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
  });
  assert.equal(epipeRes.status, 502);
  assert.equal(epipeRes.payload.ok, false);
});
