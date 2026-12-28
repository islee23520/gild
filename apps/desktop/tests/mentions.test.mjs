import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyMentionInsert, buildSessionMentionCandidates, buildSpaceMentionCandidates,
  detectSpaceMention, filterMentionCandidates, spliceMention,
} from '../mods/chat-layout/lib/mentions.js';

test('detectSpaceMention triggers on # token and keeps @ free for files', () => {
  assert.deepEqual(detectSpaceMention('#'), { open: true, query: '', startIndex: 0, endIndex: 1 });
  assert.deepEqual(detectSpaceMention('check #app'), { open: true, query: 'app', startIndex: 6, endIndex: 10 });
  assert.equal(detectSpaceMention('# Heading').open, false);
  assert.equal(detectSpaceMention('foo#bar').open, false);
  assert.equal(detectSpaceMention('attach @src/main.js').open, false);
  assert.deepEqual(detectSpaceMention('hello', true), { open: true, query: '', startIndex: 5, endIndex: 5 });
});

test('buildSpaceMentionCandidates and filterMentionCandidates rank local and remote spaces', () => {
  const candidates = buildSpaceMentionCandidates({
    spaceList: [
      { id: 's1', name: 'web-app', machine: 'node-b', tabs: [{ id: 'tb1', active: true }] },
      { id: 's2', name: 'api', machine: null, tabs: [{ id: 'tb2', active: true }] },
    ],
    allPanes: [
      { pane: 'p1', tab: 'tb1', terminal: 'node-b/t9', cwd: '~/web-app', program: { name: 'codex', agent: true } },
      { pane: 'p2', tab: 'tb2', terminal: 't1', cwd: '~/api', program: { name: 'agy', agent: true } },
    ],
    allAgents: [],
    liveTerminals: [],
  });
  assert.equal(candidates[0].tag, '#api');
  assert.equal(candidates[1].tag, '#node-b/web-app');
  assert.equal(filterMentionCandidates(candidates, 'web')[0].id, 's1');
  assert.equal(filterMentionCandidates(candidates, 't9')[0].id, 's1');
  assert.equal(filterMentionCandidates(candidates, 'missing').length, 0);
});

test('applyMentionInsert replaces partial # token or appends cleanly', () => {
  const det = detectSpaceMention('review #we');
  const out = applyMentionInsert('review #we', det, { tag: '#node-b/web-app' });
  assert.equal(out, 'review #node-b/web-app ');
  const man = detectSpaceMention('status', true);
  assert.equal(applyMentionInsert('status', man, { tag: '#api' }), 'status #api ');
});

test('buildSessionMentionCandidates lists live local/remote HC sessions for # tagging anywhere', () => {
  const cands = buildSessionMentionCandidates({
    currentAddress: 't1',
    liveTerminals: [
      { address: 't1', agent: 'antigravity', cwd: '/repo/a', state: 'live', status: 'working', where: 'a / 1' },
      { address: 't2', agent: 'codex', cwd: '/repo/b', state: 'live', status: 'blocked', where: 'b / 1' },
      { address: 'box-b/t9', agent: 'antigravity', cwd: '/repo/c', state: 'live', status: 'working', where: 'c / 1' },
      { address: 't3', agent: 'bash', cwd: '/repo/old', state: 'finished', status: 'idle' },
    ],
  });
  assert.deepEqual(cands.map((c) => c.tag), ['#t2', '#box-b/t9', '#t1']);
  assert.equal(cands[2].isCurrent, true);
  assert.equal(filterMentionCandidates(cands, 'box-b')[0].tag, '#box-b/t9');
  assert.equal(filterMentionCandidates(cands, 'codex')[0].tag, '#t2');
  assert.equal(detectSpaceMention('ask #t2', false, null, 'ask #t2').open, false);
  const res = spliceMention('ask #box for logs', detectSpaceMention('ask #box for logs', false, 8), { tag: '#box-b/t9' });
  assert.equal(res.text, 'ask #box-b/t9 for logs');
});
