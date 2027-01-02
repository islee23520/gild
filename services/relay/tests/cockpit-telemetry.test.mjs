import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const REPO = path.resolve(import.meta.dirname, '../../..');
const RELAY_PROBES = path.join(REPO, 'services/relay/probes');
const DESKTOP_PROBES = path.join(REPO, 'apps/desktop/mods/chat-layout/providers');

test('Relay and Desktop cockpit_telemetry, agy_subagents, and agy_probe stay byte-identical', () => {
  for (const name of ['cockpit_telemetry.py', 'agy_subagents.py', 'agy_probe.py']) {
    const a = fs.readFileSync(path.join(RELAY_PROBES, name));
    const b = fs.readFileSync(path.join(DESKTOP_PROBES, name));
    assert.deepEqual(a, b, `${name} must stay byte-identical across Relay and Desktop`);
  }
});

test('concatenated remote agy_probe bundle compiles cleanly and retains collect_cockpit_telemetry', () => {
  const parts = ['agy_discover.py', 'cockpit_telemetry.py', 'agy_subagents.py', 'agy_transcript.py', 'agy_swarm.py', 'agy_probe.py']
    .map((f) => fs.readFileSync(path.join(RELAY_PROBES, f), 'utf8'));
  const bundled = parts.join('\n')
    .replace(/^sys\.path\.insert\(.*$/gm, '')
    .replace(/^from (?:cockpit_telemetry|agy_(?:discover|subagents|transcript|swarm)) import .*$/gm, '');
  const out = execFileSync('python3', ['-B', '-c', 'import sys; src = sys.stdin.read(); ns = {}; exec(compile(src, "<bundle>", "exec"), ns); print(callable(ns.get("collect_cockpit_telemetry")), ns["collect_cockpit_telemetry"]("", "c", "/nonexistent", "", [], [], None)["memoryOversizedCount"])'], {
    input: bundled,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    encoding: 'utf8',
  }).trim();
  assert.equal(out, 'True 0');
});

test('collect_cockpit_telemetry returns clean zeroed summary for empty workspace', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-tel-empty-'));
  try {
    const py = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(RELAY_PROBES)})`,
      'from cockpit_telemetry import collect_cockpit_telemetry',
      `print(json.dumps(collect_cockpit_telemetry(${JSON.stringify(tmp)}, "c1", ${JSON.stringify(tmp)}, "", [], [], None)))`,
    ].join('\n');
    const out = JSON.parse(execFileSync('python3', ['-B', '-c', py], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', OMO_MEMORY_HOME: path.join(tmp, 'mem') },
      encoding: 'utf8',
    }));
    assert.equal(out.failedTurnEvidence.count, 0);
    assert.equal(out.failedTurnEvidence.latestReason, '');
    assert.deepEqual(out.laneGovernorSummary, { total: 0, working: 0, failed: 0, pendingApprovals: 0 });
    assert.deepEqual(out.monitorContractState, { monitorCount: 0, confirmedCount: 0, pendingCount: 0, seq: 0 });
    assert.equal(out.memoryOversizedCount, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('collect_cockpit_telemetry projects failedTurnEvidence, HotL approvals, monitor contract, and oversized memfs without leaking prose', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-tel-full-'));
  try {
    const ws = path.join(tmp, 'my-repo');
    const memHome = path.join(tmp, 'mem-home');
    const runsDir = path.join(ws, '.omo', 'dags', 'runs');
    const monDir = path.join(ws, '.omo', 'monitors');
    fs.mkdirSync(runsDir, { recursive: true });
    fs.mkdirSync(monDir, { recursive: true });

    fs.writeFileSync(path.join(runsDir, 'run-1.json'), JSON.stringify({
      key: 'run-1',
      status: 'paused',
      pauseReason: 'awaiting_approval',
      nodes: {
        n1: {
          status: 'failed',
          error: 'secret-token-should-not-appear HTTP 429 rate limited retry-after: 5s',
          failureEvidence: { reason: 'provider_rate_limited', http_status: 429, retry_after_ms: 5000 },
        },
        n2: { status: 'paused', pauseReason: 'awaiting_approval' },
      },
    }));

    fs.writeFileSync(path.join(monDir, 'change-state.json'), JSON.stringify({
      version: 1,
      seq: 7,
      monitors: {
        pr_watch: {
          confirmed: { k1: { revision: 'r1' }, k2: { revision: 'r2' } },
          pending: { d1: { revision: 'r3' } },
        },
      },
    }));

    const sha8 = crypto.createHash('sha256').update(fs.realpathSync(ws)).digest('hex').slice(0, 8);
    const repoDir = path.join(memHome, 'agents', `my-repo-${sha8}`, 'repo');
    fs.mkdirSync(path.join(repoDir, 'notes'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'system'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'notes', 'huge.md'), 'x'.repeat(105000));
    fs.writeFileSync(path.join(repoDir, 'notes', 'gen.md'), '---\ngenerated: true\n---\n' + 'y'.repeat(105000));
    fs.writeFileSync(path.join(repoDir, 'system', 'big-sys.md'), 'z'.repeat(25000));

    const py = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(RELAY_PROBES)})`,
      'from cockpit_telemetry import collect_cockpit_telemetry',
      'cap = {"memfs": {"enabled": True}}',
      'lanes = [{"address": "t1", "status": "working"}, {"address": "t2", "status": "failed"}]',
      `res = collect_cockpit_telemetry(${JSON.stringify(fs.realpathSync(ws))}, "c1", ${JSON.stringify(tmp)}, "", [], lanes, cap)`,
      'print(json.dumps({"res": res, "cap": cap}))',
    ].join('\n');
    const rawOut = execFileSync('python3', ['-B', '-c', py], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', OMO_MEMORY_HOME: memHome },
      encoding: 'utf8',
    });
    assert.ok(!rawOut.includes('secret-token-should-not-appear'), 'Raw error prose must never leak into telemetry');
    const { res, cap } = JSON.parse(rawOut);
    assert.deepEqual(res.failedTurnEvidence, {
      count: 1,
      latestReason: 'provider_rate_limited',
      httpStatus: 429,
      retryAfterMs: 5000,
    });
    assert.deepEqual(res.laneGovernorSummary, { total: 2, working: 1, failed: 1, pendingApprovals: 1 });
    assert.deepEqual(res.monitorContractState, { monitorCount: 1, confirmedCount: 2, pendingCount: 1, seq: 7 });
    assert.equal(res.memoryOversizedCount, 2);
    assert.equal(cap.memfs.oversizedCount, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('collect_cockpit_telemetry picks newest failure by timestamp and counts multi-gate HotL approvals without double-counting', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-tel-p1-'));
  try {
    const runsDir = path.join(tmp, '.omo', 'dags', 'runs');
    fs.mkdirSync(runsDir, { recursive: true });
    fs.writeFileSync(path.join(runsDir, 'multi-gate.json'), JSON.stringify({
      key: 'multi-gate',
      status: 'paused',
      pauseReason: 'awaiting_approval',
      pendingApprovalId: 'apr-1',
      updated_at: '2027-01-01T10:00:00Z',
      nodes: {
        g1: { status: 'paused', pauseReason: 'awaiting_approval', pendingApprovalId: 'apr-1' },
        g2: { status: 'paused', pauseReason: 'awaiting_approval', pendingApprovalId: 'apr-2' },
        old_fail: { status: 'failed', completed_at: '2027-01-01T09:00:00Z', error: 'HTTP 429 rate limited' },
        new_fail: { status: 'failed', completed_at: '2027-01-01T11:00:00Z', error: 'HTTP 415 unsupported media type' },
      },
    }));
    const py = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(RELAY_PROBES)})`,
      'from cockpit_telemetry import collect_cockpit_telemetry',
      'reps = [{"runKey": "r2", "id": "n9", "status": "failed", "at": "2027-01-01T12:00:00Z", "error": "context_length_exceeded"}]',
      `print(json.dumps(collect_cockpit_telemetry(${JSON.stringify(tmp)}, "c1", ${JSON.stringify(tmp)}, "", reps, [], None)))`,
    ].join('\n');
    const out = JSON.parse(execFileSync('python3', ['-B', '-c', py], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', OMO_MEMORY_HOME: path.join(tmp, 'mem') },
      encoding: 'utf8',
    }));
    assert.equal(out.laneGovernorSummary.pendingApprovals, 2);
    assert.equal(out.failedTurnEvidence.count, 3);
    assert.equal(out.failedTurnEvidence.latestReason, 'context_exhausted');

    // Edge cases: (a) newer dagReport for same runKey:id updates latestReason without double-counting;
    // (b) paused run with doc pendingApprovalId + node without pendingApprovalId counts as 1 (not 2).
    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-tel-p1b-'));
    try {
      const runs2 = path.join(tmp2, '.omo', 'dags', 'runs');
      fs.mkdirSync(runs2, { recursive: true });
      fs.writeFileSync(path.join(runs2, 'edge-run.json'), JSON.stringify({
        key: 'edge-run',
        status: 'paused',
        pauseReason: 'awaiting_approval',
        pendingApprovalId: 'apr-doc-only',
        updated_at: '2027-01-01T11:00:00Z',
        nodes: {
          g1: { status: 'paused', pauseReason: 'awaiting_approval' },
          n1: { status: 'failed', completed_at: '2027-01-01T11:00:00Z', error: 'HTTP 415 unsupported media type' },
        },
      }));
      const py2 = [
        'import json, sys',
        `sys.path.insert(0, ${JSON.stringify(RELAY_PROBES)})`,
        'from cockpit_telemetry import collect_cockpit_telemetry',
        'reps = [{"runKey": "edge-run", "id": "n1", "status": "failed", "at": "2027-01-01T12:00:00Z", "error": "context_length_exceeded"}]',
        `print(json.dumps(collect_cockpit_telemetry(${JSON.stringify(tmp2)}, "c1", ${JSON.stringify(tmp2)}, "", reps, [], None)))`,
      ].join('\n');
      const out2 = JSON.parse(execFileSync('python3', ['-B', '-c', py2], {
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', OMO_MEMORY_HOME: path.join(tmp2, 'mem') },
        encoding: 'utf8',
      }));
      assert.equal(out2.laneGovernorSummary.pendingApprovals, 1);
      assert.equal(out2.failedTurnEvidence.count, 1);
      assert.equal(out2.failedTurnEvidence.latestReason, 'context_exhausted');
    } finally {
      fs.rmSync(tmp2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
