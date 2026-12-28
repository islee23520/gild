import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDoriReplyPayload, parseDoriReplyPrefix } from '../mods/chat-layout/lib/dori-state.js';
import { attachLinkedLanesToThreads, formatThreadChipLabel, parseLaneThreadKey } from '../mods/chat-layout/lib/dori-thread-links.js';
import { parseBoundThreadFromPrefix } from '../mods/chat-layout/lib/dori-threads.js';
import { slimDoriTurnsForShared } from '../mods/chat-layout/lib/shared-slim.js';

test('parseLaneThreadKey and attachLinkedLanesToThreads link open HC lanes and synthesize uncached thread sessions', () => {
  assert.deepEqual(parseLaneThreadKey('slack-work:C01ABC/1700000001.123'), {
    source: 'slack-work',
    channel: 'C01ABC',
    thread: '1700000001.123',
    key: 'slack-work|C01ABC|1700000001.123',
  });
  assert.equal(parseLaneThreadKey('invalid'), null);

  const threads = [
    { key: 'slack-work|C01ABC|1700000001.123', source: 'slack-work', channel: 'C01ABC', channelDisplay: '#ops', topic: 'Login fix', count: 3 },
  ];
  const hcLanes = [
    { key: 'login-worker', title: 'Login fix worker', rawId: 't12', status: 'working', thread: 'slack-work:C01ABC/1700000001.123' },
    { key: 'orphan-worker', title: 'Release check', rawId: 't15', status: 'open', thread: 'slack-work:D09XYZ/1700000099.456' },
    { key: 'done-worker', title: 'Old done', rawId: 't9', status: 'closed', thread: 'slack-work:C01ABC/1700000000.000' },
  ];
  const out = attachLinkedLanesToThreads(threads, hcLanes, 'host-a');
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].linkedLane, { key: 'login-worker', title: 'Login fix worker', address: 'host-a/t12', status: 'working' });
  assert.equal(out[1].key, 'slack-work|D09XYZ|1700000099.456');
  assert.equal(out[1].linkedLane.address, 'host-a/t15');
  assert.equal(formatThreadChipLabel(out[0]), '#ops · Login fix');
});

test('buildDoriReplyPayload, parseDoriReplyPrefix, and parseBoundThreadFromPrefix round-trip fork mode', () => {
  const payload = buildDoriReplyPayload('별도 워커로 분석해줘', {
    source: 'slack-work',
    channel: 'C01ABC',
    channelName: '#ops',
    thread: '1700000001.123',
    mode: 'fork',
  });
  assert.match(payload, /^\[외부메신저 전용세션 분기 \| slack-work · C01ABC · 1700000001\.123\]/);
  const parsed = parseDoriReplyPrefix(payload);
  assert.equal(parsed?.mode, 'fork');
  assert.equal(parsed?.body, '별도 워커로 분석해줘');
  const bound = parseBoundThreadFromPrefix(payload);
  assert.equal(bound?.threadKey, 'slack-work|C01ABC|1700000001.123');
});

test('slimDoriTurnsForShared keeps external thread turns even when >12 direct turns follow', () => {
  const ext = { role: 'user', source: 'slack-work', channel: 'C1', thread: '1.1', external: true, text: 'Slack thread root' };
  const directs = Array.from({ length: 16 }, (_, i) => ({ role: 'user', source: 'direct', text: `direct-${i}` }));
  const slim = slimDoriTurnsForShared([ext, ...directs]);
  assert.equal(slim.some((t) => t.external && t.channel === 'C1'), true);
  assert.equal(slim.filter((t) => t.source === 'direct').length, 12);
});
