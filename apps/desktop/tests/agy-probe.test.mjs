import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildInspectorBundle } from '../mods/chat-layout/lib/artifact-state.js';
import { formatCockpitTelemetryBadges, formatTrustAlertBadge, formatTrustAlertTip } from '../mods/chat-layout/lib/keyword-highlight.js';
import { nativeSnapshotSig, sameInspectorBundle } from '../mods/chat-layout/lib/perf-memo.js';

const PROBE = path.resolve(import.meta.dirname, '../mods/chat-layout/providers/agy_probe.py');

test('agy_probe reduces rewind, media[], update_steps, invoke_subagent, truncated content, and artifacts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-probe-test-'));
  try {
    const home = path.join(tmp, 'home');
    const cwd = path.join(tmp, 'work');
    const surface = path.join(tmp, 'surface');
    const convId = 'conv-1234';
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    const brain = path.join(agyDir, 'brain', convId);
    const logs = path.join(brain, '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.mkdirSync(path.join(brain, 'scratch'), { recursive: true });
    fs.mkdirSync(path.join(agyDir, 'cache'), { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(surface, { recursive: true });

    fs.writeFileSync(path.join(agyDir, 'statusline-last.json'), JSON.stringify({
      ts: Date.now() / 1000,
      conversation_id: convId,
      cwd,
      agent_state: 'working',
      cycle_mode: 'accept-edits',
      model: { display_name: 'Orchestrator (Carbon)' },
      context_window: { used_percentage: 42.3 },
      quota: { 'gemini-weekly': { remaining_fraction: 0.72, reset_time: '2099-01-01T00:00:00Z', reset_in_seconds: 3600 } },
    }));
    fs.writeFileSync(path.join(brain, 'plan.md'), '# Plan\n');
    fs.writeFileSync(path.join(brain, 'scratch', 'shot.png'), 'pngdata');

    const transcript = [
      { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-23T06:00:00Z', content: '<USER_REQUEST>\nFirst prompt\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>', media: [{ mime_type: 'image/png', uri: 'file:///tmp/u.png' }] },
      { step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon', tool_calls: [{ name: 'read_file', args: { Path: '"/work/a.js"' } }] },
      { step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon', tool_calls: [{ name: 'edit_file', args: { Path: '"/work/a.js"' } }, { name: 'update_steps', args: { steps: JSON.stringify([{ title: 'Step A', status: 'done' }, { title: 'Step B', status: 'in_progress' }]) } }, { name: 'invoke_subagent', args: { TypeName: '"explore"', Role: '"Code Explorer"', Model: '"flash"' } }] },
      { step_index: 3, type: 'GENERIC', media: [{ mime_type: 'image/webp', uri: 'file:///tmp/out.webp' }] },
      { step_index: 4, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon', content: 'short...', truncated_fields: ['content'], created_at: '2026-12-23T06:01:00Z' },
    ];
    fs.writeFileSync(path.join(logs, 'transcript.jsonl'), transcript.map((x) => JSON.stringify(x)).join('\n') + '\n');
    fs.writeFileSync(path.join(logs, 'transcript_full.jsonl'), JSON.stringify({ step_index: 4, content: 'Full resolved answer markdown' }) + '\n');

    const out = JSON.parse(execFileSync('python3', [PROBE, cwd, 't9'], {
      env: { ...process.env, HOME: home, USERPROFILE: home, OMO_SURFACE_BASE: surface },
      encoding: 'utf8',
    }));

    assert.equal(out.provider, 'agy');
    assert.equal(out.model, 'Orchestrator (Carbon)');
    assert.equal(out.ctxPct, 42.3);
    assert.equal(out.turns.length, 2);
    assert.equal(out.turns[0].text, 'First prompt');
    assert.equal(out.turns[0].media.length, 1);
    assert.equal(out.turns[1].text, 'Full resolved answer markdown');
    assert.equal(out.turns[1].work.filter((w) => w.name === 'read_file').length, 0);
    assert.equal(out.turns[1].work.filter((w) => w.name === 'edit_file').length, 1);
    assert.equal(out.turns[1].media.length, 1);
    assert.equal(out.todoDone, 1);
    assert.equal(out.todoTotal, 2);
    assert.equal(out.recentSubagents[0].name, 'Code Explorer');
    assert.ok(out.artifacts.some((a) => a.name === 'plan.md' && a.kind === 'markdown'));
    assert.ok(out.artifacts.some((a) => a.name === 'shot.png' && a.kind === 'image'));
    assert.equal(out.quotas[0].label, 'G7d');
    assert.equal(out.quotas[0].pct, 72);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agy_probe isolates sessions by foreground PID and refuses stale/foreign cwd hijack', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pid-test-'));
  try {
    const home = path.join(tmp, 'home');
    const cwd = path.join(tmp, 'shared-repo');
    const otherCwd = path.join(tmp, 'new-repo');
    const surface = path.join(tmp, 'surface');
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(otherCwd, { recursive: true });
    const mkSess = (slug, convId, pid, text) => {
      const sdir = path.join(surface, slug);
      const logs = path.join(agyDir, 'brain', convId, '.system_generated', 'logs');
      fs.mkdirSync(sdir, { recursive: true });
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(sdir, 'resume_state.json'), JSON.stringify({ lastParentPid: pid }));
      fs.writeFileSync(path.join(sdir, 'active_keyword.json'), JSON.stringify({ convId, cwd, ts: Date.now() / 1000 }));
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: text }) + '\n');
    };
    mkSess('sessA', 'conv-a', 1111, 'Message A');
    mkSess('sessB', 'conv-b', 2222, 'Message B');
    fs.writeFileSync(path.join(agyDir, 'statusline-last.json'), JSON.stringify({ conversation_id: 'conv-a', cwd, ts: Date.now() / 1000 }));

    const env = { ...process.env, HOME: home, USERPROFILE: home, OMO_SURFACE_BASE: surface };
    const outA = JSON.parse(execFileSync('python3', [PROBE, cwd, 't1', '1111', '0'], { env, encoding: 'utf8' }));
    const outB = JSON.parse(execFileSync('python3', [PROBE, cwd, 't2', '2222', '0'], { env, encoding: 'utf8' }));
    assert.equal(outA.convId, 'conv-a');
    assert.equal(outB.convId, 'conv-b');
    assert.equal(outB.turns[0].text, 'Message B');

    const foreign = execFileSync('python3', [PROBE, otherCwd, 't3', '9999', String(Date.now())], { env, encoding: 'utf8' }).trim();
    assert.equal(foreign, 'null');

    const futureMs = String(Date.now() + 600000);
    const stale = execFileSync('python3', [PROBE, cwd, 't4', '8888', futureMs], { env, encoding: 'utf8' }).trim();
    assert.equal(stale, 'null');

    // Regression: subagents sharing the same lastParentPid must NEVER hijack the live root conversation
    mkSess('000-subagent', 'conv-sub-old', 3333, 'Old Subagent Reply');
    mkSess('zzz-root-main', 'conv-main-live', 3333, 'Live Main Session Reply');
    fs.mkdirSync(path.join(agyDir, 'presence'), { recursive: true });
    fs.writeFileSync(path.join(agyDir, 'presence', 'conv-main-live.lock'), '3333');
    const outMain = JSON.parse(execFileSync('python3', [PROBE, cwd, 't5', '3333', '0'], { env, encoding: 'utf8' }));
    assert.equal(outMain.convId, 'conv-main-live');
    assert.equal(outMain.turns[0].text, 'Live Main Session Reply');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agy_probe splits separate PLANNER_RESPONSE text replies into distinct turns and caps work bursts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-split-test-'));
  try {
    const home = path.join(tmp, 'home');
    const cwd = path.join(tmp, 'repo');
    const surface = path.join(tmp, 'surface');
    const convId = 'conv-split';
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    const logs = path.join(agyDir, 'brain', convId, '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(surface, { recursive: true });
    fs.writeFileSync(path.join(agyDir, 'statusline-last.json'), JSON.stringify({ conversation_id: convId, cwd, ts: Date.now() / 1000 }));
    const recs = [
      { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Go' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'First reply', tool_calls: Array.from({ length: 40 }, (_, i) => ({ name: 'read_file', args: { Path: `"/r/${i}.js"` } })) },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Second reply' },
    ];
    fs.writeFileSync(path.join(logs, 'transcript.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const out = JSON.parse(execFileSync('python3', [PROBE, cwd, 't1'], { env: { ...process.env, HOME: home, USERPROFILE: home, OMO_SURFACE_BASE: surface }, encoding: 'utf8' }));
    assert.equal(out.turns.length, 3);
    assert.equal(out.turns[1].text, 'First reply');
    assert.equal(out.turns[1].work.length, 32);
    assert.equal(out.turns[2].text, 'Second reply');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agy_probe resolves workspace via space_hint when terminal cwd is $HOME without hijacking non-home cwds', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-home-space-'));
  try {
    const home = path.join(tmp, 'home');
    const realProj = path.join(tmp, 'projects', 'demo-app');
    const otherProj = path.join(tmp, 'projects', 'other-app');
    const surface = path.join(tmp, 'surface');
    const convId = 'conv-space-1';
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    const logs = path.join(agyDir, 'brain', convId, '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.mkdirSync(realProj, { recursive: true });
    fs.mkdirSync(otherProj, { recursive: true });
    fs.mkdirSync(surface, { recursive: true });
    fs.writeFileSync(path.join(agyDir, 'statusline-last.json'), JSON.stringify({
      ts: Date.now() / 1000,
      conversation_id: convId,
      cwd: realProj,
      model: { display_name: 'Model Z' },
    }));
    fs.writeFileSync(path.join(logs, 'transcript.jsonl'), `${JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Hello' })}\n`);
    const env = { ...process.env, HOME: home, USERPROFILE: home, OMO_SURFACE_BASE: surface };

    const hit = JSON.parse(execFileSync('python3', ['-B', PROBE, home, 't1', '', '', 'demo-app'], { env, encoding: 'utf8' }));
    assert.equal(hit.convId, convId);
    assert.equal(hit.convSource, 'statusline_space');
    assert.equal(hit.resolvedCwd, realProj);

    const miss = execFileSync('python3', ['-B', PROBE, otherProj, 't2', '', '', 'demo-app'], { env, encoding: 'utf8' }).trim();
    assert.equal(miss, 'null');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agy_probe falls back to settings.json, agy-usage cache, activeTodoPreview, and inferred git repo when statusLine is disabled', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-nostatusline-'));
  try {
    const home = path.join(tmp, 'home');
    const repo = path.join(tmp, 'workspace', 'sample-repo');
    const surface = path.join(tmp, 'surface');
    const convId = 'conv-nosl-1';
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    const logs = path.join(agyDir, 'brain', convId, '.system_generated', 'logs');
    const sdir = path.join(surface, crypto.createHash('sha256').update(convId).digest('hex').slice(0, 24));
    fs.mkdirSync(logs, { recursive: true });
    fs.mkdirSync(path.join(agyDir, 'cache'), { recursive: true });
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(sdir, { recursive: true });
    fs.writeFileSync(path.join(repo, 'README.md'), '# Sample\n');
    fs.writeFileSync(path.join(agyDir, 'settings.json'), JSON.stringify({
      model: 'Gemini Carbon (High)',
      agentMode: 'accept-edits',
      statusLine: { enabled: false },
    }));
    fs.writeFileSync(path.join(agyDir, 'cache', 'agy-usage.json'), JSON.stringify({
      ts: Date.now() / 1000,
      quota: { 'gemini-5h': { remaining_fraction: 0.91, reset_time: '2099-01-01T00:00:00Z', reset_in_seconds: 1800 } },
    }));
    fs.writeFileSync(path.join(sdir, 'resume_state.json'), JSON.stringify({ lastParentPid: 4242 }));
    fs.writeFileSync(path.join(sdir, 'active_keyword.json'), JSON.stringify({ convId, cwd: home, keywords: ['ulw'], ts: Date.now() / 1000 }));
    fs.writeFileSync(path.join(sdir, 'ultrawork_armed.json'), JSON.stringify({ armed: true }));
    const recs = [
      { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Inspect repo' },
      {
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'read_file', args: { Path: JSON.stringify(path.join(repo, 'README.md')) } },
          { name: 'update_steps', args: { steps: JSON.stringify([{ title: 'Verify bottom statusbar', status: 'in_progress' }]) } },
        ],
        content: 'Checked file.',
      },
    ];
    fs.writeFileSync(path.join(logs, 'transcript.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const env = { ...process.env, HOME: home, USERPROFILE: home, OMO_SURFACE_BASE: surface };
    const out = JSON.parse(execFileSync('python3', ['-B', PROBE, home, 't9', '4242', '0'], { env, encoding: 'utf8' }));
    assert.equal(out.model, 'Gemini Carbon (High)');
    assert.equal(out.cycleMode, 'accept-edits');
    assert.equal(out.quotas[0].label, 'G5h');
    assert.equal(out.quotas[0].pct, 91);
    assert.equal(out.ulwArmed, true);
    assert.deepEqual(out.keywords, ['ULW']);
    assert.equal(out.activeTodoPreview, 'Verify bottom statusbar');
    assert.equal(out.resolvedCwd, repo);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agy_probe resolves URI-less DB rows by normalized title/screen and prevents statusline hijack across sibling sessions', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-desync-root-'));
  try {
    const home = path.join(tmp, 'home');
    const repoA = path.join(tmp, 'workspace', 'repo-alpha');
    const repoB = path.join(tmp, 'workspace', 'repo-beta');
    const surface = path.join(tmp, 'surface');
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    fs.mkdirSync(repoA, { recursive: true });
    fs.mkdirSync(repoB, { recursive: true });
    fs.mkdirSync(agyDir, { recursive: true });
    fs.mkdirSync(surface, { recursive: true });

    const convA1 = 'aaaaaaaa-1111-4111-8111-111111111111';
    const convA2 = 'aaaaaaaa-2222-4222-8222-222222222222';
    const convNoUri = 'bbbbbbbb-3333-4333-8333-333333333333';
    const nowIso = new Date().toISOString();

    const writeConv = (cid, msg) => {
      const logs = path.join(agyDir, 'brain', cid, '.system_generated', 'logs');
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), [
        { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: nowIso, content: `Prompt for ${cid}` },
        { step_index: 2, type: 'PLANNER_RESPONSE', created_at: nowIso, content: msg },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n');
    };
    writeConv(convA1, 'Session A1 unique output marker for verification');
    writeConv(convA2, 'Session A2 sibling output marker in same workspace');
    writeConv(convNoUri, 'Repo beta resumed conversation without workspace_uris recorded');

    const sdirBeta = path.join(surface, crypto.createHash('sha256').update(convNoUri).digest('hex').slice(0, 24));
    fs.mkdirSync(sdirBeta, { recursive: true });
    fs.writeFileSync(path.join(sdirBeta, 'active_keyword.json'), JSON.stringify({ convId: convNoUri, cwd: repoB, ts: Date.now() / 1000 }));

    execFileSync('python3', ['-B', '-c', `
import json, sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.execute("""CREATE TABLE conversation_summaries (
  conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, status TEXT,
  last_modified_time TEXT, app_data_dir TEXT, killed INTEGER DEFAULT 0, non_top_level INTEGER DEFAULT 0, parent_conversation_id TEXT DEFAULT ''
)""")
for r in json.loads(sys.argv[2]):
  con.execute("INSERT INTO conversation_summaries VALUES (?,?,?,?,?,'antigravity-cli',0,0,'')", (r['id'], r['title'], r['uris'], 'CASCADE_RUN_STATUS_RUNNING', r['mod']))
con.commit(); con.close()
`, path.join(agyDir, 'conversation_summaries.db'), JSON.stringify([
      { id: convA1, title: 'Alpha Task One', uris: JSON.stringify([`file://${repoA}`]), mod: nowIso },
      { id: convA2, title: 'Alpha Task Two', uris: JSON.stringify([`file://${repoA}`]), mod: nowIso },
      { id: convNoUri, title: 'Beta Resumed Pipeline (continued)', uris: '', mod: nowIso },
    ])]);

    // Global statusline-last.json points to convA2 in repoA
    fs.writeFileSync(path.join(agyDir, 'statusline-last.json'), JSON.stringify({ conversation_id: convA2, cwd: repoA, ts: Date.now() / 1000 }));
    const env = { ...process.env, HOME: home, USERPROFILE: home, OMO_SURFACE_BASE: surface };

    // 1. Sibling session in SAME repoA with screenHint matching convA1 MUST NOT be hijacked by statusline-last.json (convA2)
    const outA1 = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repoA, 't1', '0', '0', 'repo-alpha', 'Session A1 unique output marker for verification', '', '',
    ], { env, encoding: 'utf8' }));
    assert.equal(outA1.convId, convA1);
    assert.equal(outA1.convSource, 'db_screen');

    // 2. Terminal with stale pane cwd=repoA but title="Antigravity CLI · Beta Resumed Pipeline (continued)" resolves URI-less convNoUri + real resolvedCwd=repoB
    const outBeta = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repoA, 't2', '0', '0', 'repo-beta', '', '', 'Antigravity CLI · Beta Resumed Pipeline (continued)',
    ], { env, encoding: 'utf8' }));
    assert.equal(outBeta.convId, convNoUri);
    assert.equal(outBeta.convSource, 'db_title');
    assert.equal(outBeta.resolvedCwd, repoB);

    // 3. Soft pin ("pin:<cid>") MUST be evicted when title_hint or Markdown-normalized screen_hint proves a different conversation
    const logsA1 = path.join(agyDir, 'brain', convA1, '.system_generated', 'logs', 'transcript.jsonl');
    fs.appendFileSync(logsA1, `${JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', created_at: nowIso, content: '**배포 검증 완료** [report.md](file:///tmp/report.md) `verify-local.sh` 통과' })}\n`);
    const outEvictTitle = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repoA, 't1', '0', '0', 'repo-alpha', '', `pin:${convA2}`, 'Antigravity CLI · Alpha Task One',
    ], { env, encoding: 'utf8' }));
    assert.equal(outEvictTitle.convId, convA1);
    assert.equal(outEvictTitle.convSource, 'db_title');

    // 4. Markdown-stripped Korean terminal screen line matches convA1 transcript AND overrides stale soft pin (convA2)
    const outEvictMdScreen = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repoA, 't1', '0', '0', 'repo-alpha', '배포 검증 완료 report.md verify-local.sh 통과', `pin:${convA2}`, '',
    ], { env, encoding: 'utf8' }));
    assert.equal(outEvictMdScreen.convId, convA1);
    assert.equal(outEvictMdScreen.convSource, 'db_screen');

    // 5. Stale PID match in resume_state.json MUST be overridden when title_hint conflicts (e.g. /resume or /new inside same PID)
    const sdirA2 = path.join(surface, crypto.createHash('sha256').update(convA2).digest('hex').slice(0, 24));
    fs.mkdirSync(sdirA2, { recursive: true });
    fs.writeFileSync(path.join(sdirA2, 'resume_state.json'), JSON.stringify({ lastParentPid: 7777 }));
    fs.writeFileSync(path.join(sdirA2, 'active_keyword.json'), JSON.stringify({ convId: convA2, cwd: repoA, ts: Date.now() / 1000 }));
    const outPidConflict = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repoA, 't1', '7777', '0', 'repo-alpha', '', '', 'Antigravity CLI · Alpha Task One',
    ], { env, encoding: 'utf8' }));
    assert.equal(outPidConflict.convId, convA1);
    assert.equal(outPidConflict.convSource, 'db_title');

    // 6. v4.6.0 capabilities_memory.json + structured active_keyword.json surface ingestion
    const sdirA1 = path.join(surface, crypto.createHash('sha256').update(convA1).digest('hex').slice(0, 24));
    fs.mkdirSync(sdirA1, { recursive: true });
    fs.writeFileSync(path.join(sdirA1, 'active_keyword.json'), JSON.stringify({
      convId: convA1, cwd: repoA, ts: Date.now() / 1000,
      keywords: 'ULTRAWORK,MASS-ULW,ULW-LOOP',
      items: ['ULTRAWORK', 'MASS-ULW', 'ULW-LOOP'],
      armed: true, goal_loop: 'running', compound_mode: 'mass-ulw-loop',
    }));
    fs.writeFileSync(path.join(sdirA1, 'capabilities_memory.json'), JSON.stringify({
      schemaVersion: 1, seq: 7, conv_id: convA1, cwd: repoA, updated_at: nowIso,
      modes: { keywords: ['ULTRAWORK', 'MASS-ULW', 'ULW-LOOP', 'TEAMMODE'], armed: true, goal_loop: 'running', compound_mode: 'mass-ulw-loop' },
      capabilities: {
        by_role: {
          skill_catalog: { server: 'skill-srv', connected: true, calls: 2, last_tool: 'load_skill', last_ok: true },
          knowledge_base: { server: 'kb-srv', connected: true, calls: 4, last_tool: 'kb_search', last_ok: true },
          external_memory: { server: 'mem-srv', connected: true, recall_count: 3, retain_count: 1, last_ok: true },
        },
        recent_events: [{ ts: nowIso, role: 'knowledge_base', tool: 'kb_search', ok: true }],
      },
      memfs: { enabled: true, head_sha: '7b132fa4', system_tokens_est: 1420, system_token_cap: 4000, reflection_due: false, dream_overdue: false, kibitz: { surfaced_count: 3, last_paths: ['skills/memory-discipline/SKILL.md'] } },
    }));
    const outCap = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repoA, 't1', '0', '0', 'repo-alpha', '', '', 'Antigravity CLI · Alpha Task One',
    ], { env, encoding: 'utf8' }));
    assert.equal(outCap.compoundMode, 'mass-ulw-loop');
    assert.equal(outCap.ulwArmed, true);
    assert.ok(outCap.keywords.includes('MASS-ULW'));
    assert.ok(outCap.keywords.includes('TEAMMODE'));
    assert.equal(outCap.capabilitiesMemory.capabilities.byRole.knowledge_base.calls, 4);
    assert.equal(outCap.capabilitiesMemory.capabilities.byRole.external_memory.recallCount, 3);
    assert.equal(outCap.capabilitiesMemory.memfs.kibitzCount, 3);
    assert.equal(outCap.capabilitiesMemory.memfs.systemTokensEst, 1420);
    assert.equal(outCap.capabilitiesMemory.guardrails.alertCount, 0);
    assert.deepEqual(outCap.capabilitiesMemory.loadedSkills, []);

    // 7. v4.10 guardrails, lifecycle_status, counts, loaded_skills sanitization & omo_summary fallback
    fs.writeFileSync(path.join(sdirA1, 'capabilities_memory.json'), JSON.stringify({
      schemaVersion: 1, seq: 8, conv_id: convA1, cwd: repoA, updated_at: nowIso,
      guardrails: { claim_unverified: true, claim_flagged_count: 1, edit_verify_pending: false, doom_loop_max_streak: 0, doom_loop_active: false, stale_guard_active: false, nested_pending: 2, compaction_epoch: 3, alert_count: 1 },
      capabilities: { by_role: { skill_catalog: { connected: true, calls: 2, loaded_skills: ['debugging', '/Users/bad/path', 'frontend'] } } },
      memfs: { enabled: true, head_sha: '7b132fa4', system_tokens_est: 1420, system_token_cap: 4000, lifecycle_status: 'prepared', counts: { system: 3, notes: 4, reference: 1, people: 1, skills: 2, facts: 6, agreements: 1 }, kibitz: { surfaced_count: 2, last_paths: ['skills/memory-discipline/SKILL.md', '../escape'] } },
    }));
    const outGr = JSON.parse(execFileSync('python3', [
      '-B', PROBE, repoA, 't1', '0', '0', 'repo-alpha', '', '', 'Antigravity CLI · Alpha Task One',
    ], { env, encoding: 'utf8' }));
    assert.equal(outGr.capabilitiesMemory.guardrails.alertCount, 1);
    assert.equal(outGr.capabilitiesMemory.guardrails.claimUnverified, true);
    assert.equal(outGr.capabilitiesMemory.guardrails.nestedPending, 2);
    assert.equal(outGr.capabilitiesMemory.guardrails.compactionEpoch, 3);
    assert.equal(outGr.capabilitiesMemory.memfs.lifecycleStatus, 'prepared');
    assert.equal(outGr.capabilitiesMemory.memfs.counts.facts, 6);
    assert.deepEqual(outGr.capabilitiesMemory.loadedSkills, ['debugging', 'frontend']);
    assert.deepEqual(outGr.capabilitiesMemory.memfs.kibitzPaths, ['skills/memory-discipline/SKILL.md']);
    assert.equal(formatTrustAlertBadge(outGr), '!claim');
    assert.equal(formatTrustAlertTip(outGr), 'claim:1 · nested:2 · epoch:3');
    assert.equal(formatTrustAlertBadge({ capabilitiesMemory: { guardrails: { alertCount: 0 } } }), '');
    assert.equal(formatTrustAlertBadge({ capabilitiesMemory: { guardrails: { alertCount: 1, doomLoopActive: true, doomLoopMaxStreak: 4 } } }), '!doom:4');
    assert.equal(formatTrustAlertBadge({ capabilitiesMemory: { guardrails: { alertCount: 1, staleGuardActive: true } } }), '!stale');
    assert.equal(formatTrustAlertBadge({ capabilitiesMemory: { guardrails: { alertCount: 2, claimUnverified: true, staleGuardActive: true } } }), '!2 trust');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildInspectorBundle forwards capabilitiesMemory and perf-memo invalidates on capability-only transitions', () => {
  const emptyInsp = buildInspectorBundle({ target: null });
  assert.equal(emptyInsp.capabilitiesMemory, null);

  const target = { address: 't-cap-1', name: 'Cap', folder: '/work/repo', cwd: '/work/repo' };
  const mkState = (cm) => ({
    provider: 'agy', convId: 'conv-cap', model: 'Neon', cycleMode: 'accept-edits',
    ctxPct: 20, todos: [], quotas: [], dags: [], hcLanes: [], capabilitiesMemory: cm,
  });
  const baseCm = {
    seq: 10,
    guardrails: { alertCount: 0, claimUnverified: false, editVerifyPending: false, doomLoopActive: false, doomLoopMaxStreak: 0, staleGuardActive: false, nestedPending: 0, compactionEpoch: 1 },
    capabilities: { byRole: { knowledge_base: { connected: true, calls: 1 } } },
    memfs: { headSha: 'aaaa1111', systemTokensEst: 1000, systemTokenCap: 4000, reflectionDue: false, dreamOverdue: false, kibitzCount: 1, kibitzPaths: ['notes/a.md'], lifecycleStatus: '' },
    loadedSkills: ['debugging'],
  };
  const baseSt = mkState(baseCm);
  const baseInsp = buildInspectorBundle({ target, nativeState: baseSt, provider: 'agy' });
  assert.deepEqual(baseInsp.capabilitiesMemory, baseCm);
  assert.equal(formatTrustAlertBadge(baseInsp), '');

  const alertSt = mkState({
    ...baseCm,
    seq: 11,
    guardrails: { ...baseCm.guardrails, alertCount: 1, claimUnverified: true, claimFlaggedCount: 2, nestedPending: 3, compactionEpoch: 2 },
  });
  const alertInsp = buildInspectorBundle({ target, nativeState: alertSt, provider: 'agy' });
  assert.equal(formatTrustAlertBadge(alertInsp), '!claim');
  assert.equal(formatTrustAlertTip(alertInsp), 'claim:2 · nested:3 · epoch:2');

  const reorderedCm = {
    loadedSkills: ['debugging'],
    memfs: { lifecycleStatus: '', kibitzPaths: ['notes/a.md'], kibitzCount: 1, dreamOverdue: false, reflectionDue: false, systemTokenCap: 4000, systemTokensEst: 1000, headSha: 'aaaa1111' },
    capabilities: { byRole: { knowledge_base: { calls: 1, connected: true } } },
    guardrails: { compactionEpoch: 1, nestedPending: 0, staleGuardActive: false, doomLoopMaxStreak: 0, doomLoopActive: false, editVerifyPending: false, claimUnverified: false, alertCount: 0 },
    seq: 10,
  };
  const reorderedSt = mkState(reorderedCm);
  const baseNativeSig = nativeSnapshotSig(baseSt);
  assert.equal(nativeSnapshotSig(reorderedSt), baseNativeSig);
  assert.equal(sameInspectorBundle(baseInsp, buildInspectorBundle({ target, nativeState: reorderedSt, provider: 'agy' })), true);

  const mutateCases = [
    { ...baseCm, seq: 11 },
    { ...baseCm, guardrails: { ...baseCm.guardrails, alertCount: 1 } },
    { ...baseCm, guardrails: { ...baseCm.guardrails, claimUnverified: true } },
    { ...baseCm, guardrails: { ...baseCm.guardrails, editVerifyPending: true } },
    { ...baseCm, guardrails: { ...baseCm.guardrails, doomLoopActive: true } },
    { ...baseCm, guardrails: { ...baseCm.guardrails, doomLoopMaxStreak: 3 } },
    { ...baseCm, guardrails: { ...baseCm.guardrails, staleGuardActive: true } },
    { ...baseCm, guardrails: { ...baseCm.guardrails, nestedPending: 2 } },
    { ...baseCm, guardrails: { ...baseCm.guardrails, compactionEpoch: 2 } },
    { ...baseCm, capabilities: { byRole: { knowledge_base: { connected: true, calls: 2 } } } },
    { ...baseCm, memfs: { ...baseCm.memfs, headSha: 'bbbb2222' } },
    { ...baseCm, memfs: { ...baseCm.memfs, reflectionDue: true } },
    { ...baseCm, memfs: { ...baseCm.memfs, dreamOverdue: true } },
    { ...baseCm, memfs: { ...baseCm.memfs, kibitzCount: 2 } },
    { ...baseCm, memfs: { ...baseCm.memfs, kibitzPaths: ['notes/b.md'] } },
    { ...baseCm, memfs: { ...baseCm.memfs, systemTokensEst: 1500 } },
    { ...baseCm, memfs: { ...baseCm.memfs, systemTokenCap: 3000 } },
    { ...baseCm, memfs: { ...baseCm.memfs, lifecycleStatus: 'prepared' } },
    { ...baseCm, loadedSkills: ['frontend'] },
    { ...baseCm, loadedSkills: ['debugging', 'frontend'] },
  ];
  assert.equal(sameInspectorBundle(baseInsp, buildInspectorBundle({ target, nativeState: mkState({ ...baseCm }), provider: 'agy' })), true);
  for (const nextCm of mutateCases) {
    const nextSt = mkState(nextCm);
    const nextInsp = buildInspectorBundle({ target, nativeState: nextSt, provider: 'agy' });
    assert.notEqual(nativeSnapshotSig(nextSt), baseNativeSig, `nativeSnapshotSig must change for ${JSON.stringify(nextCm)}`);
    assert.equal(sameInspectorBundle(baseInsp, nextInsp), false, `sameInspectorBundle must invalidate for ${JSON.stringify(nextCm)}`);
  }

  const doom3St = mkState({ ...baseCm, guardrails: { ...baseCm.guardrails, alertCount: 1, doomLoopActive: true, doomLoopMaxStreak: 3 } });
  const doom4St = mkState({ ...baseCm, guardrails: { ...baseCm.guardrails, alertCount: 1, doomLoopActive: true, doomLoopMaxStreak: 4 } });
  assert.notEqual(nativeSnapshotSig(doom3St), nativeSnapshotSig(doom4St));
  assert.equal(sameInspectorBundle(buildInspectorBundle({ target, nativeState: doom3St, provider: 'agy' }), buildInspectorBundle({ target, nativeState: doom4St, provider: 'agy' })), false);

  const bigA = mkState({ ...baseCm, pad: 'x'.repeat(4500) + 'A' + 'y'.repeat(4500) });
  const bigB = mkState({ ...baseCm, pad: 'x'.repeat(4500) + 'B' + 'y'.repeat(4500) });
  assert.notEqual(nativeSnapshotSig(bigA), nativeSnapshotSig(bigB));
  assert.equal(sameInspectorBundle(buildInspectorBundle({ target, nativeState: bigA, provider: 'agy' }), buildInspectorBundle({ target, nativeState: bigB, provider: 'agy' })), false);
});

test('Wave-2 cockpitTelemetry badges stay silent when healthy and invalidate inspector bundle on change', () => {
  assert.deepEqual(formatCockpitTelemetryBadges({}), []);
  assert.deepEqual(formatCockpitTelemetryBadges({
    cockpitTelemetry: {
      failedTurnEvidence: { count: 0, latestReason: '' },
      laneGovernorSummary: { total: 1, working: 1, failed: 0, pendingApprovals: 0 },
      monitorContractState: { monitorCount: 1, confirmedCount: 2, pendingCount: 0, seq: 2 },
      memoryOversizedCount: 0,
    },
  }), []);

  const activeCt = {
    failedTurnEvidence: { count: 1, latestReason: 'provider_rate_limited', httpStatus: 429 },
    laneGovernorSummary: { total: 2, working: 1, failed: 0, pendingApprovals: 2 },
    monitorContractState: { monitorCount: 1, confirmedCount: 1, pendingCount: 1, seq: 4 },
    memoryOversizedCount: 3,
  };
  const badges = formatCockpitTelemetryBadges({ cockpitTelemetry: activeCt });
  assert.equal(badges.length, 3);
  assert.equal(badges[0].label, '!fail:rate_limited');
  assert.equal(badges[1].label, 'HotL 2');
  assert.equal(badges[2].label, 'debloat:3');

  const target = { address: 't1', name: 'agy', folder: '/repo', cwd: '/repo', provider: 'agy' };
  const b1 = buildInspectorBundle({ target, nativeState: { provider: 'agy', cockpitTelemetry: { memoryOversizedCount: 0 } }, provider: 'agy' });
  const b2 = buildInspectorBundle({ target, nativeState: { provider: 'agy', cockpitTelemetry: activeCt }, provider: 'agy' });
  assert.equal(sameInspectorBundle(b1, b2), false);
});
