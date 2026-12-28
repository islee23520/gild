import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDoriReplyPayload, parseDoriReplyPrefix } from '../mods/chat-layout/lib/dori-state.js';
import { buildDirectTimelineWithInlineThreads, resolveDoriDirectTimeline } from '../mods/chat-layout/lib/dori-inline-threads.js';
import { attachLinkedLanesToThreads, formatThreadChipLabel, parseLaneThreadKey } from '../mods/chat-layout/lib/dori-thread-links.js';
import { filterDoriChannelView, parseBoundThreadFromPrefix } from '../mods/chat-layout/lib/dori-threads.js';
import { slimDoriTurnsForShared } from '../mods/chat-layout/lib/shared-slim.js';

const PROBE_PATH = fileURLToPath(new URL('../mods/chat-layout/providers/dori_probe.py', import.meta.url));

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

test('dori_probe.py parses OmO lead JSONL Slack DM events and helper replies chronologically', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dori-omo-lead-'));
  try {
    const jsonl = path.join(tmpDir, '2026-12-24_lead.jsonl');
    const lines = [
      JSON.stringify({
        type: 'message',
        timestamp: '2026-12-28T15:30:00Z',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Events:\nslack-work: INBOUND dm D01 1700.1 1700.2 U01 "쿠키 유지 확인해줘"' }],
        },
      }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-12-28T15:31:00Z',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', name: 'eval', arguments: { code: "await cvDm('8시간 유지로 적용 완료했습니다.')" } }],
        },
      }),
    ];
    fs.writeFileSync(jsonl, `${lines.join('\n')}\n`, 'utf8');
    const out = execFileSync('python3', ['-B', '-c', `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("dori_probe", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
print(json.dumps(mod.parse_omo_external_turns(sys.argv[2], "Direct Bot"), ensure_ascii=False))
`, PROBE_PATH, jsonl], { encoding: 'utf8' });
    const turns = JSON.parse(out.trim());
    assert.equal(turns.length, 2);
    assert.equal(turns[0].role, 'user');
    assert.equal(turns[0].source, 'slack-work');
    assert.equal(turns[0].channel, 'D01');
    assert.equal(turns[0].thread, '1700.1');
    assert.equal(turns[0].text, '쿠키 유지 확인해줘');
    assert.equal(turns[1].role, 'agent');
    assert.equal(turns[1].text, '8시간 유지로 적용 완료했습니다.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('attachLinkedLanesToThreads keeps threads strictly sorted newest-first including linked lane timestamps', () => {
  const threads = [
    { key: 'slack-work|C1|1.1', source: 'slack-work', channel: 'C1', lastAt: '2026-12-28T05:00:00Z', lastOrd: 1 },
    { key: 'slack-work|D1|2.2', source: 'slack-work', channel: 'D1', lastAt: '2026-12-28T10:00:00Z', lastOrd: 2 },
  ];
  const lanes = [
    { key: 'fresh-lane', title: 'Fresh DM', rawId: 't7', status: 'working', thread: 'slack-work:C1/1.1', updatedAt: '2026-12-28T15:38:00Z' },
  ];
  const out = attachLinkedLanesToThreads(threads, lanes, 'host-a');
  assert.equal(out[0].key, 'slack-work|C1|1.1');
  assert.equal(out[1].key, 'slack-work|D1|2.2');
});

test('slimDoriTurnsForShared keeps external thread turns even when >12 direct turns follow', () => {
  const ext = { role: 'user', source: 'slack-work', channel: 'C1', thread: '1.1', external: true, text: 'Slack thread root' };
  const directs = Array.from({ length: 16 }, (_, i) => ({ role: 'user', source: 'direct', text: `direct-${i}` }));
  const slim = slimDoriTurnsForShared([ext, ...directs]);
  assert.equal(slim.some((t) => t.external && t.channel === 'C1'), true);
  assert.equal(slim.filter((t) => t.source === 'direct').length, 12);
});

test('buildDirectTimelineWithInlineThreads interleaves direct messages and Slack-style nested inline reply threads chronologically', () => {
  const turns = [
    { role: 'user', source: 'direct', at: '2026-12-28T10:00:00Z', text: '아침 확인해줘' },
    { role: 'agent', source: 'direct', at: '2026-12-28T10:01:00Z', text: '네 확인했습니다.' },
    {
      role: 'user', source: 'slack-work', sourceKind: 'dm', channel: 'D01', channelName: 'DM @kim',
      thread: '1700.1', external: true, at: '2026-12-28T10:05:00Z',
      sender: 'U01', senderName: 'kim', text: '쿠키 만료 8시간 맞나요?',
    },
    {
      role: 'agent', source: 'slack-work', sourceKind: 'dm', channel: 'D01', channelName: 'DM @kim',
      thread: '1700.1', external: true, at: '2026-12-28T10:06:00Z',
      model: 'Direct Bot', text: '네 8시간 유지로 확인했습니다.',
    },
    {
      role: 'user', source: 'direct', boundThreadKey: 'slack-work|D01|1700.1', at: '2026-12-28T10:07:00Z',
      text: '[외부메신저 참고 | slack-work · D01 · 1700.1]\n내부적으로 Redis TTL도 같이 봐줘',
    },
    {
      role: 'user', source: 'slack-work', channel: 'C09', channelName: '#ops',
      thread: '1800.9', external: true, at: '2026-12-28T10:08:00Z',
      threadRootText: '배포 일정 문의드립니다', threadRootAuthor: 'lee',
      sender: 'U02', senderName: 'park', text: '오후 3시로 잡았습니다',
    },
    { role: 'user', source: 'direct', at: '2026-12-28T10:10:00Z', text: '고마워!' },
  ];
  const lanes = [
    { key: 'cookie-worker', title: 'Cookie TTL', rawId: 't4', status: 'working', thread: 'slack-work:D01/1700.1' },
  ];
  const timeline = buildDirectTimelineWithInlineThreads(turns, lanes, 'host-a');
  // 3 direct messages + 2 grouped Slack inline thread cards = 5 chronological items
  assert.equal(timeline.length, 5);
  assert.equal(timeline[0].text, '아침 확인해줘');
  assert.equal(timeline[1].text, '네 확인했습니다.');
  assert.equal(timeline[2].kind, 'dori-inline-thread');
  assert.equal(timeline[2].threadKey, 'slack-work|D01|1700.1');
  assert.equal(timeline[2].parentText, '쿠키 만료 8시간 맞나요?');
  assert.equal(timeline[2].replies.length, 2);
  assert.equal(timeline[2].meta.linkedLane.address, 'host-a/t4');
  // Distinct threadRootText becomes parent card, and the reply turn becomes a nested child comment
  assert.equal(timeline[3].kind, 'dori-inline-thread');
  assert.equal(timeline[3].parentText, '배포 일정 문의드립니다');
  assert.equal(timeline[3].parentAuthor, 'lee');
  assert.equal(timeline[3].replies.length, 1);
  assert.equal(timeline[3].replies[0].text, '오후 3시로 잡았습니다');
  assert.equal(timeline[4].text, '고마워!');

  // resolveDoriDirectTimeline uses inline threads in default 'direct' view, and isolated turns when doriThreadKey is set
  const view = { doriSourceFilter: 'direct', doriThreadKey: '' };
  assert.equal(resolveDoriDirectTimeline(view, turns, lanes, 'host-a', filterDoriChannelView).length, 5);
  view.doriThreadKey = 'slack-work|D01|1700.1';
  const isolated = resolveDoriDirectTimeline(view, turns, lanes, 'host-a', filterDoriChannelView);
  assert.equal(isolated.length, 3);
  assert.equal(isolated.every((t) => !t.kind), true);
});
