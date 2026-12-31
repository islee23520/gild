import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildArtifactApprovalPlan, submitArtifactReview, submitArtifactReviewBatch } from '../mods/chat-layout/lib/answer-dispatch.js';
import {
  ARTIFACT_COMMENTS_KEY, addReviewComment, clearReviewComments, consumeReviewCommentsForSend,
  formatArtifactReviewMessage, getArtifactReviewStatus, getReviewComments, removeReviewComment,
  restoreReviewComments, setArtifactReviewStatus,
} from '../mods/chat-layout/lib/artifact-review.js';
import {
  clearStagedReviews, formatBatchArtifactReviewMessage, getStagedReviewMap, summarizeReviewQueue, toggleStagedDecision,
} from '../mods/chat-layout/lib/artifact-review-queue.js';
import { buildAgyPickerKeys, detectAgyArtifactTui } from '../mods/chat-layout/lib/artifact-tui.js';
import { detectPendingPrompt } from '../mods/chat-layout/lib/prompt-detect.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGY_PROBE = path.join(ROOT, 'mods', 'chat-layout', 'providers', 'agy_probe.py');
const CFG_PROBE = path.join(ROOT, 'mods', 'chat-layout', 'providers', 'config_probe.py');

const PICKER_SCREEN = [
  '                                      2 artifacts · /artifact to review',
  '───────────────────────────────────────────────────────────────────────',
  'Action required (2 left)',
  '› [ ] new implementation_plan.md   open  approve reject',
  '  [ ] new release_notes.md',
  'Keyboard: ↑/↓ Navigate  y/n Approve/reject  shift+a Approve all  p Preview  esc Done',
].join('\n');

const BANNER_SCREEN = [
  '                                      3 artifacts · /artifact to review',
  '───────────────────────────────────────────────────────────────────────',
  '> ',
].join('\n');

test('detectAgyArtifactTui & detectPendingPrompt recognize /artifact picker, detail, and status banner', async () => {
  const picker = detectAgyArtifactTui(PICKER_SCREEN);
  assert.equal(picker?.mode, 'picker');
  assert.equal(picker?.pendingCount, 2);
  assert.equal(picker?.cursorIndex, 0);
  assert.deepEqual(picker?.items.map((x) => `${x.name}:${x.status}:${x.focused}`), [
    'implementation_plan.md:pending:true',
    'release_notes.md:pending:false',
  ]);
  assert.deepEqual(buildAgyPickerKeys(picker, { decision: 'approve', artifactName: 'release_notes.md' }), ['down', 'y', 'esc']);
  assert.deepEqual(buildAgyPickerKeys(picker, { decision: 'reject', artifactName: 'implementation_plan.md' }), ['n', 'esc']);
  assert.deepEqual(buildAgyPickerKeys(picker, { decision: 'approve-all', approveAll: true }), ['shift+a', 'esc']);

  const banner = detectAgyArtifactTui(BANNER_SCREEN);
  assert.equal(banner?.mode, 'banner');
  assert.equal(banner?.pendingCount, 3);

  const detail = detectAgyArtifactTui('implementation_plan.md\nLine 1\nc Comment  d Delete  m Mermaid  esc Back');
  assert.equal(detail?.mode, 'detail');
  const realDetail = detectAgyArtifactTui('review_v3_spec.md\nc comment · ctrl+g editor · t outline · l hide lines · / search · g/G top/bottom · ctrl+u/ctrl+d half page · esc close\naccept-edits · Orchestrator · Gemini Neon · high\n◎ REVIEW │ agy user@example.com\n[hc] only its screen: it is blocked; history is not scrolled in this state');
  assert.equal(realDetail?.mode, 'detail');
  const realPicker = detectAgyArtifactTui([
    'Action required (2 left)',
    '  □ new review_v3_spec.md',
    '  □ new review_v3_qa.md',
    '› ✓ approved design_v2.md   open  approve reject',
    'Keyboard: ↑/↓ Navigate  y/n Approve/reject  shift+a Approve all  p Preview  ctrl+g open in editor  esc Done',
    'accept-edits · Orchestrator · Gemini Neon · high',
    '◎ REVIEW │ agy user@example.com',
    '[hc] only its screen: it is blocked; history is not scrolled in this state',
  ].join('\n'));
  assert.equal(realPicker?.mode, 'picker');
  assert.equal(realPicker?.pendingCount, 2);
  assert.equal(realPicker?.cursorIndex, 2);
  assert.deepEqual(realPicker?.items.map((x) => `${x.name}:${x.status}:${x.focused}`), [
    'review_v3_spec.md:pending:false',
    'review_v3_qa.md:pending:false',
    'design_v2.md:approved:true',
  ]);
  assert.deepEqual(buildAgyPickerKeys(realPicker, { decision: 'approve', artifactName: 'review_v3_spec.md' }), ['up', 'up', 'y', 'esc']);

  // Normal chat prose mentioning /artifact to review must NOT false-trigger
  assert.equal(detectAgyArtifactTui('You can run /artifact to review plans anytime.\n> '), null);
  // Stale scrollback with only Action required header or stale footer before bare prompt must NOT trigger
  assert.equal(detectAgyArtifactTui('Action required (2 left)\nFinished task.\n> '), null);
  assert.equal(detectAgyArtifactTui('Keyboard: y/n Approve/reject  esc Done\nDone\n> '), null);
  // Unrelated earlier [ ] old.md before Action required or headerless picker must NOT be parsed into active picker
  const layered = detectAgyArtifactTui('[ ] old.md\nAction required (1 left)\n› [ ] new current.md   open  approve reject\nKeyboard: y/n Approve/reject  esc Done');
  assert.deepEqual(layered?.items.map((x) => x.name), ['current.md']);
  assert.deepEqual(buildAgyPickerKeys(layered, { decision: 'approve', artifactName: '' }), ['y', 'esc']);
  assert.equal(buildAgyPickerKeys(layered, { decision: 'approve', artifactName: 'old.md' }), null);
  const headerless = detectAgyArtifactTui('[ ] old.md\nSome log line\n› [ ] new live.md   open  approve reject\nKeyboard: y/n Approve/reject  esc Done');
  assert.deepEqual(headerless?.items.map((x) => x.name), ['live.md']);
  const clipped = detectAgyArtifactTui('Action required (2 left)\n› [ ] new only_visible.md   open  approve reject\nKeyboard: y/n Approve/reject  esc Done');
  assert.equal(buildAgyPickerKeys(clipped, { decision: 'approve', artifactName: '' }), null);
  assert.deepEqual(buildAgyPickerKeys(clipped, { decision: 'approve', artifactName: 'only_visible.md' }), ['y', 'esc']);
  // Missing/ambiguous target or contradictory reject+approveAll must return null (never approve wrong row)
  assert.equal(buildAgyPickerKeys(picker, { decision: 'approve', artifactName: 'missing.md' }), null);
  assert.equal(buildAgyPickerKeys(picker, { decision: 'reject', artifactName: 'implementation_plan.md', approveAll: true }), null);

  // Late artifact review completion must NOT delete a replacement answer draft
  const draftMap = new Map([['host-a/t2', { sig: 'art|1', frozenPrompt: { kind: 'artifact-approval' } }]]);
  const lateTasks = [];
  const lateCx = { notify: () => {}, sleep: async () => {}, spawn: (fn) => { lateTasks.push(fn(lateCx)); } };
  submitArtifactReview('host-a/t2', 'plan.md', 'approve', { answerDrafts: draftMap }, lateCx, {
    hc: async () => {
      draftMap.set('host-a/t2', { sig: 'questions|new', frozenPrompt: { kind: 'questions' } });
      return { code: 0, stdout: 'ok', stderr: '' };
    },
    notify: () => {},
  });
  await Promise.all(lateTasks);
  assert.equal(draftMap.get('host-a/t2')?.sig, 'questions|new');

  const promptFromBanner = detectPendingPrompt({ status: 'idle', rawScreen: BANNER_SCREEN });
  assert.equal(promptFromBanner?.kind, 'artifact-approval');
  assert.equal(promptFromBanner?.tuiMode, 'banner');
  assert.equal(promptFromBanner?.pendingCount, 3);

  const promptFromPicker = detectPendingPrompt({
    status: 'idle',
    nativePrompt: {
      kind: 'artifact-approval',
      artifact: { path: '/tmp/implementation_plan.md', name: 'implementation_plan.md', summary: 'Plan' },
      artifacts: [
        { path: '/tmp/implementation_plan.md', name: 'implementation_plan.md', summary: 'Plan' },
        { path: '/tmp/release_notes.md', name: 'release_notes.md', summary: 'Notes' },
      ],
    },
    rawScreen: PICKER_SCREEN,
  });
  assert.equal(promptFromPicker?.kind, 'artifact-approval');
  assert.equal(promptFromPicker?.tuiMode, 'picker');
  assert.equal(promptFromPicker?.artifacts.length, 2);
  assert.deepEqual(buildArtifactApprovalPlan(promptFromPicker, 'approve'), { mode: 'keys-seq', steps: [['y', 'esc']] });
});

test('submitArtifactReview auto-branches across /artifact banner, picker, detail, and queued comments', async () => {
  // 1. Banner -> opens picker with ctrl+r -> approves target -> follows up with queued comments
  const calls = [];
  let readCount = 0;
  const tasks = [];
  const cx = { notify: () => {}, sleep: async () => {}, spawn: (fn) => { tasks.push(fn(cx)); } };
  submitArtifactReview('host-a/t1', 'release_notes.md', 'approve', { answerDrafts: new Map() }, cx, {
    hc: async (args) => {
      calls.push(args);
      if (args[0] === 'read') {
        readCount += 1;
        return { code: 0, stdout: readCount === 1 ? BANNER_SCREEN : PICKER_SCREEN };
      }
      return { code: 0, stdout: 'ok', stderr: '' };
    },
    notify: () => {},
    checkScreenMenu: true,
    comments: [
      { id: 'c1', name: 'release_notes.md', section: 'Highlights', text: 'Mention iOS build' },
    ],
  });
  await Promise.all(tasks);
  assert.deepEqual(calls.filter((c) => c[0] === 'keys'), [
    ['keys', 'host-a/t1', 'ctrl+r'],
    ['keys', 'host-a/t1', 'down', 'y'],
    ['keys', 'host-a/t1', 'esc'],
  ]);
  const sent = calls.find((c) => c[0] === 'send');
  assert.ok(sent && sent[3].includes('[Approved] release_notes.md') && sent[3].includes('Mention iOS build'));

  // 2. Detail -> esc to picker -> bulk approve-all (shift+a, esc) without extra chat text
  const bulkCalls = [];
  let bulkReads = 0;
  const bulkTasks = [];
  const bulkCx = { notify: () => {}, sleep: async () => {}, spawn: (fn) => { bulkTasks.push(fn(bulkCx)); } };
  submitArtifactReview('host-a/t1', 'implementation_plan.md', 'approve-all', { answerDrafts: new Map() }, bulkCx, {
    hc: async (args) => {
      bulkCalls.push(args);
      if (args[0] === 'read') {
        bulkReads += 1;
        return { code: 0, stdout: bulkReads === 1 ? 'c Comment  m Mermaid  esc Back' : PICKER_SCREEN };
      }
      return { code: 0, stdout: 'ok', stderr: '' };
    },
    notify: () => {},
    checkScreenMenu: true,
    approveAll: true,
  });
  await Promise.all(bulkTasks);
  assert.deepEqual(bulkCalls.filter((c) => c[0] === 'keys'), [
    ['keys', 'host-a/t1', 'esc'],
    ['keys', 'host-a/t1', 'shift+a'],
    ['keys', 'host-a/t1', 'esc'],
  ]);
  assert.equal(bulkCalls.some((c) => c[0] === 'send'), false);
});

test('review comment queue accumulates, formats, attaches to composer send, and restores on failure', () => {
  const store = new Map();
  const shared = (k) => store.get(k);
  const setShared = (k, v) => store.set(k, v);

  const c1 = addReviewComment('host-a/t1', { path: '/tmp/plan.md', name: 'plan.md', section: 'Step 1', text: 'Keep API compatible' }, { shared, setShared });
  const c2 = addReviewComment('host-a/t1', { path: '/tmp/plan.md', name: 'plan.md', text: 'Add error handling' }, { shared, setShared });
  assert.ok(c1 && c2);
  assert.equal(getReviewComments('host-a/t1', shared).length, 2);
  assert.ok(store.get(ARTIFACT_COMMENTS_KEY)['host-a/t1'].length === 2);

  const formatted = formatArtifactReviewMessage('plan.md', 'approve', { comments: getReviewComments('host-a/t1', shared) });
  assert.ok(formatted.includes('[Approved] plan.md'));
  assert.ok(formatted.includes('1. [plan.md · "Step 1"] Keep API compatible'));
  assert.ok(formatted.includes('2. [plan.md] Add error handling'));

  removeReviewComment('host-a/t1', c1.id, { shared, setShared });
  assert.equal(getReviewComments('host-a/t1', shared).length, 1);

  const consumed = consumeReviewCommentsForSend('host-a/t1', 'Please proceed with this update', { shared, setShared });
  assert.equal(consumed.comments.length, 1);
  assert.ok(consumed.text.includes('[Artifact Review Comments (1)]'));
  assert.ok(consumed.text.includes('Please proceed with this update'));
  assert.equal(getReviewComments('host-a/t1', shared).length, 0);

  restoreReviewComments('host-a/t1', consumed.comments, { shared, setShared });
  assert.equal(getReviewComments('host-a/t1', shared).length, 1);
  clearReviewComments('host-a/t1', { shared, setShared });
  assert.equal(getReviewComments('host-a/t1', shared).length, 0);
});

test('artifact review status defaults to null, updates only on explicit decision, and resets when mtime advances', () => {
  const store = new Map();
  const shared = (k) => store.get(k);
  const setShared = (k, v) => store.set(k, v);

  assert.equal(getArtifactReviewStatus('host-a/t1', '/tmp/plan.md', shared, 100), null);
  setArtifactReviewStatus('host-a/t1', '/tmp/plan.md', 'approved', { shared, setShared, mtime: 100 });
  assert.equal(getArtifactReviewStatus('host-a/t1', '/tmp/plan.md', shared, 100), 'approved');
  assert.equal(getArtifactReviewStatus('host-a/t1', '/tmp/plan.md', shared, 200), null);
  setArtifactReviewStatus('host-a/t1', '/tmp/plan.md', 'rejected', { shared, setShared, mtime: 200 });
  assert.equal(getArtifactReviewStatus('host-a/t1', '/tmp/plan.md', shared, 200), 'rejected');
  setArtifactReviewStatus('host-a/t1', '/tmp/plan.md', null, { shared, setShared });
  assert.equal(getArtifactReviewStatus('host-a/t1', '/tmp/plan.md', shared, 200), null);
});

test('submitArtifactReview uses hc keys for unassigned sessions and falls back from terminal.send_key when ctrl+r does not open picker', async () => {
  // 1. Without real target.paneId/tabId, run() must NOT be called with a bogus paneId
  const runCalls = [];
  const hcCalls = [];
  let reads = 0;
  const tasks1 = [];
  const cx1 = { notify: () => {}, sleep: async () => {}, spawn: (fn) => { tasks1.push(fn(cx1)); } };
  submitArtifactReview('host-a/t9', 'implementation_plan.md', 'approve', { answerDrafts: new Map() }, cx1, {
    run: async (cmd, payload) => { runCalls.push([cmd, payload]); return { ok: true }; },
    hc: async (args) => {
      hcCalls.push(args);
      if (args[0] === 'read') {
        reads += 1;
        return { code: 0, stdout: reads === 1 ? BANNER_SCREEN : PICKER_SCREEN };
      }
      return { code: 0, stdout: 'ok', stderr: '' };
    },
    notify: () => {},
    checkScreenMenu: true,
  });
  await Promise.all(tasks1);
  assert.equal(runCalls.length, 0);
  assert.deepEqual(hcCalls.filter((c) => c[0] === 'keys'), [
    ['keys', 'host-a/t9', 'ctrl+r'],
    ['keys', 'host-a/t9', 'y'],
    ['keys', 'host-a/t9', 'esc'],
  ]);

  // 2. With real target.paneId where terminal.send_key fails to open picker, falls back to hc keys ctrl+r
  const runCalls2 = [];
  const hcCalls2 = [];
  let reads2 = 0;
  const tasks2 = [];
  const cx2 = { notify: () => {}, sleep: async () => {}, spawn: (fn) => { tasks2.push(fn(cx2)); } };
  submitArtifactReview('host-a/t10', 'implementation_plan.md', 'approve', { answerDrafts: new Map() }, cx2, {
    target: { address: 'host-a/t10', paneId: 'pane-1' },
    run: async (cmd, payload) => { runCalls2.push([cmd, payload]); return { ok: true }; },
    hc: async (args) => {
      hcCalls2.push(args);
      if (args[0] === 'read') {
        reads2 += 1;
        // read 1: banner, reads 2..5 (adaptive wait after run ctrl+r): still banner, read 6 (after hc ctrl+r): picker
        return { code: 0, stdout: reads2 <= 5 ? BANNER_SCREEN : PICKER_SCREEN };
      }
      return { code: 0, stdout: 'ok', stderr: '' };
    },
    notify: () => {},
    checkScreenMenu: true,
  });
  await Promise.all(tasks2);
  assert.equal(runCalls2.length, 1);
  assert.deepEqual(hcCalls2.filter((c) => c[0] === 'keys'), [
    ['keys', 'host-a/t10', 'ctrl+r'],
    ['keys', 'host-a/t10', 'y'],
    ['keys', 'host-a/t10', 'esc'],
  ]);
});

test('staged multi-artifact review queue advances sequentially and submits mixed decisions in one atomic picker pass', async () => {
  const store = new Map();
  const shared = (k) => store.get(k);
  const setShared = (k, v) => store.set(k, v);
  const arts = [
    { path: '/tmp/implementation_plan.md', name: 'implementation_plan.md', mtime: 10 },
    { path: '/tmp/release_notes.md', name: 'release_notes.md', mtime: 10 },
  ];

  // Nothing staged by default
  let sum = summarizeReviewQueue(arts, getStagedReviewMap('host-a/t11', shared));
  assert.equal(sum.decided, 0);
  assert.equal(sum.allDecided, false);
  assert.equal(sum.nextUndecided(arts[0])?.name, 'release_notes.md');

  // Stage approve on #1 -> nextUndecided jumps to #2
  assert.equal(toggleStagedDecision('host-a/t11', arts[0], 'approved', { shared, setShared }), 'approved');
  sum = summarizeReviewQueue(arts, getStagedReviewMap('host-a/t11', shared));
  assert.equal(sum.decided, 1);
  assert.equal(sum.approved, 1);
  assert.equal(sum.nextUndecided(arts[0])?.name, 'release_notes.md');

  // Stage reject on #2 -> allDecided becomes true
  assert.equal(toggleStagedDecision('host-a/t11', arts[1], 'rejected', { shared, setShared }), 'rejected');
  sum = summarizeReviewQueue(arts, getStagedReviewMap('host-a/t11', shared));
  assert.equal(sum.allDecided, true);
  assert.equal(sum.approved, 1);
  assert.equal(sum.rejected, 1);
  assert.equal(sum.nextUndecided(arts[1]), null);

  // Batch summary formatting
  const msg = formatBatchArtifactReviewMessage(sum.items.map((it) => ({ ...it, decision: it.staged })));
  assert.ok(msg.includes('[Artifact Review Summary (2)]'));
  assert.ok(msg.includes('- [Approved] implementation_plan.md'));
  assert.ok(msg.includes('- [Rejected] release_notes.md'));

  // Atomic mixed batch submission via /artifact picker (detail -> esc -> banner -> ctrl+r -> y -> re-read -> down+n -> single esc)
  const PICKER_AFTER_FIRST = [
    'Action required (1 left)',
    '› [✓] new implementation_plan.md   approved',
    '  [ ] new release_notes.md',
    'Keyboard: ↑/↓ Navigate  y/n Approve/reject  shift+a Approve all  p Preview  esc Done',
  ].join('\n');
  const hcCalls = [];
  let reads = 0;
  const tasks = [];
  const cx = { notify: () => {}, sleep: async () => {}, spawn: (fn) => { tasks.push(fn(cx)); } };
  let doneOk = false;
  submitArtifactReviewBatch('host-a/t11', sum.items.map((it) => ({ ...it, decision: it.staged })), { answerDrafts: new Map() }, cx, {
    hc: async (args) => {
      hcCalls.push(args);
      if (args[0] === 'read') {
        reads += 1;
        if (reads === 1) return { code: 0, stdout: BANNER_SCREEN };
        if (reads === 2) return { code: 0, stdout: PICKER_SCREEN };
        return { code: 0, stdout: PICKER_AFTER_FIRST };
      }
      return { code: 0, stdout: 'ok', stderr: '' };
    },
    notify: () => {},
    shared,
    setShared,
    totalPending: 2,
    onDone: (ok) => { doneOk = ok; },
  });
  await Promise.all(tasks);
  assert.equal(doneOk, true);
  assert.deepEqual(hcCalls.filter((c) => c[0] === 'keys'), [
    ['keys', 'host-a/t11', 'ctrl+r'],
    ['keys', 'host-a/t11', 'y'],
    ['keys', 'host-a/t11', 'down', 'n'],
    ['keys', 'host-a/t11', 'esc'],
  ]);
  assert.equal(getArtifactReviewStatus('host-a/t11', '/tmp/implementation_plan.md', shared, 10), 'approved');
  assert.equal(getArtifactReviewStatus('host-a/t11', '/tmp/release_notes.md', shared, 10), 'rejected');
  assert.deepEqual(getStagedReviewMap('host-a/t11', shared), {});
  clearStagedReviews('host-a/t11', { shared, setShared });
});

test('agy_probe queues multiple RequestFeedback artifacts, settles on Proceeded with, and config_probe exposes official policy enum', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-art-queue-'));
  try {
    const home = path.join(tmp, 'home');
    const repo = path.join(tmp, 'repo');
    const convId = 'conv-art-q-1';
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    const logs = path.join(agyDir, 'brain', convId, '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(agyDir, 'statusline-last.json'), JSON.stringify({ conversation_id: convId, cwd: repo, ts: Date.now() / 1000 }));
    fs.writeFileSync(path.join(agyDir, 'settings.json'), JSON.stringify({ artifactReviewPolicy: 'asks-for-review' }));

    const tp = path.join(logs, 'transcript.jsonl');
    const lines = [
      JSON.stringify({ step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>/plan build feature</USER_REQUEST>' }),
      JSON.stringify({
        step_index: 2, type: 'PLANNER_RESPONSE', content: 'Drafted two plans.',
        tool_calls: [
          { name: 'write_file', args: { Path: '/tmp/plan-a.md', ArtifactMetadata: { RequestFeedback: true, Summary: 'Plan A', UserFacing: true } } },
          { name: 'write_file', args: { Path: '/tmp/plan-b.md', ArtifactMetadata: { RequestFeedback: true, Summary: 'Plan B', UserFacing: true } } },
        ],
      }),
    ];
    fs.writeFileSync(tp, `${lines.join('\n')}\n`);
    const env = { ...process.env, HOME: home, USERPROFILE: home, OMO_SURFACE_BASE: path.join(tmp, 'surf') };
    const out1 = JSON.parse(execFileSync('python3', ['-B', '-X', 'utf8', AGY_PROBE, repo, 't1'], { env, encoding: 'utf8' }));
    assert.equal(out1.pendingPrompt?.kind, 'artifact-approval');
    assert.equal(out1.pendingPrompt?.artifacts?.length, 2);
    assert.equal(out1.pendingPrompt?.artifact?.name, 'plan-b.md');

    fs.appendFileSync(tp, `${JSON.stringify({ step_index: 3, type: 'GENERIC', content: 'Proceeded with Implementation Plan' })}\n`);
    const out2 = JSON.parse(execFileSync('python3', ['-B', '-X', 'utf8', AGY_PROBE, repo, 't1'], { env, encoding: 'utf8' }));
    assert.equal(out2.pendingPrompt, null);

    const cfg = JSON.parse(execFileSync('python3', ['-B', '-X', 'utf8', CFG_PROBE, 'read', 'agy'], { env, encoding: 'utf8' }));
    const pol = cfg.fields.find((f) => f.key === 'artifactReviewPolicy');
    assert.deepEqual(pol?.options, ['asks-for-review', 'agent-decides', 'always-proceed']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
