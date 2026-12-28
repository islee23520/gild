import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDoriReplyPayload, mergeDoriFeed, parseLaneThreadKey } from '../server/dori-bridge.mjs';

test('Relay mergeDoriFeed links open HC worker lanes to matching Slack threads and supports fork payload', () => {
  assert.equal(parseLaneThreadKey('slack-team:C99/1700.1')?.key, 'slack-team|C99|1700.1');
  const feed = mergeDoriFeed({
    doriMachine: 'host-a',
    inbound: [],
    outbox: [],
    external: [
      {
        role: 'user',
        source: 'slack-team',
        channel: 'C99',
        channelName: '#eng',
        thread: '1700.1',
        senderName: 'alice',
        text: 'Investigate timeout',
        at: '2026-12-28T10:00:00Z',
      },
    ],
    hc: {
      lanes: [
        { key: 'timeout-fix', title: 'Timeout fix', rawId: 't22', status: 'working', thread: 'slack-team:C99/1700.1' },
        { key: 'bg-lane', title: 'Background lane', rawId: 't25', status: 'open', thread: 'slack-team:D11/1800.2' },
      ],
    },
  }, 'Direct Bot');

  assert.equal(feed.threads.length, 2);
  const eng = feed.threads.find((t) => t.key === 'slack-team|C99|1700.1');
  assert.equal(eng?.linkedLane?.key, 'timeout-fix');
  assert.equal(eng?.linkedLane?.address, 'host-a/t22');
  const bg = feed.threads.find((t) => t.key === 'slack-team|D11|1800.2');
  assert.equal(bg?.linkedLane?.address, 'host-a/t25');

  const forkText = buildDoriReplyPayload('독립 세션에서 테스트 돌려줘', {
    source: 'slack-team',
    channel: 'C99',
    channelName: '#eng',
    thread: '1700.1',
    mode: 'fork',
  });
  assert.match(forkText, /^\[외부메신저 전용세션 분기 \| slack-team · #eng · 1700\.1\]/);
});
