import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHcBridge } from '../server/hc-bridge.mjs';
import { createRouter } from '../server/routes.mjs';
import { extractScreenHint } from '../server/session-history.mjs';
import { extractTurnAttachments } from '../server/turn-artifacts.mjs';

const AGY_PROBE = path.resolve(import.meta.dirname, '../probes/agy_probe.py');
const TITLES_PROBE = path.resolve(import.meta.dirname, '../probes/session_titles_probe.py');

const initAgyDb = (dbPath, rows) => {
  execFileSync('python3', ['-B', '-c', `
import json, sqlite3, sys
db_path, rows = sys.argv[1], json.loads(sys.argv[2])
con = sqlite3.connect(db_path)
con.execute("""CREATE TABLE conversation_summaries (
  conversation_id TEXT PRIMARY KEY,
  title TEXT,
  workspace_uris TEXT,
  status TEXT,
  last_modified_time TEXT,
  app_data_dir TEXT,
  killed INTEGER DEFAULT 0,
  non_top_level INTEGER DEFAULT 0,
  parent_conversation_id TEXT DEFAULT ''
)""")
for r in rows:
  con.execute(
    "INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,0,0,'')",
    (r['id'], r['title'], json.dumps(r['uris']), r['status'], r['mod'], r.get('app_data_dir', 'antigravity-cli')),
  )
con.commit()
con.close()
`, dbPath, JSON.stringify(rows)], { encoding: 'utf8' });
};

test('extractScreenHint filters AGY TUI chrome, statusline errors, and hc footer lines', () => {
  const noisyScreen = [
    '⚠ Statusline Error',
    '  ⎿  ⚠ Statusline error:',
    '     command failed: exit status 1 (stderr: )',
    '○ Thought for 13.5s (Build targets verified clean)',
    '● Used 2 tools (ReadBoard, PostMessage)',
    '● Spawned 1 subagent',
    '● Used SwarmWait (Waiting for @mentions after #...) (ctrl+o to expand)',
    '● Swarm(…) coordinator: @c… · 1161 posts · alt+s board',
    '● Agent(codex-reviewer: Blind Critic Slot B)',
    '? for shortcuts accept-edits · Gemini Neon · high',
    '● READY │ agy dev@example.com │ 3P7d 0% 5d0h',
    '⚡ ultraworking.. │ goal G001 0/1 │ todo 0/4',
    '▸ Build and verify release artifacts',
    '[hc] only its screen: it is working; read again once it stops for its history',
  ].join('\n');
  assert.equal(extractScreenHint(noisyScreen), '__BLANK__');
});

test('agy_probe never hijacks foreign Windows workspace via screen_match and resolves resumed conversation via cwd/title', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ws-iso-'));
  try {
    const home = path.join(tmp, 'home');
    const surface = path.join(tmp, 'surface');
    const agyDir = path.join(home, '.gemini', 'antigravity-cli');
    fs.mkdirSync(agyDir, { recursive: true });
    fs.mkdirSync(surface, { recursive: true });

    const targetId = '11111111-1111-4111-8111-111111111111';
    const foreignId = '22222222-2222-4222-8222-222222222222';
    const homeId = '33333333-3333-4333-8333-333333333333';

    const nowIso = new Date().toISOString();
    const olderBornIso = new Date(Date.now() - 5 * 86400 * 1000).toISOString();
    const termCreatedMs = String(Date.now() - 2 * 86400 * 1000);

    const writeConv = (cid, bornIso, lines) => {
      const logs = path.join(agyDir, 'brain', cid, '.system_generated', 'logs');
      fs.mkdirSync(logs, { recursive: true });
      const recs = [
        { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: bornIso, content: lines[0] },
        { step_index: 2, type: 'PLANNER_RESPONSE', created_at: nowIso, content: lines[1] },
      ];
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    };

    writeConv(targetId, olderBornIso, ['Continue main project orchestrator', 'Working on project-alpha release pipeline']);
    writeConv(foreignId, olderBornIso, ['Review unrelated legal draft', 'command failed: exit status 1 (stderr: ) and repeated boilerplate phrase matching screen hint']);
    writeConv(homeId, olderBornIso, ['Home directory cleanup question', 'Here are general home folder tips']);

    initAgyDb(path.join(agyDir, 'conversation_summaries.db'), [
      { id: foreignId, title: 'Unrelated Foreign Project', uris: ['file:///C:/Users/dev/Desktop/other-project'], status: 'CASCADE_RUN_STATUS_IDLE', mod: nowIso },
      { id: homeId, title: 'Unrelated Home Question', uris: [`file://${home}`], status: 'CASCADE_RUN_STATUS_IDLE', mod: nowIso },
      { id: targetId, title: 'Main Orchestrator Tasks Resume', uris: ['file:///E:/git/project-alpha'], status: 'CASCADE_RUN_STATUS_IDLE', mod: nowIso },
    ]);

    const env = { ...process.env, HOME: home, USERPROFILE: home, OMO_SURFACE_BASE: surface };

    // 1. Even with a screenHint string that verbatim-matches foreignId's transcript tail,
    //    E:\git\project-alpha MUST resolve targetId (NEVER foreignId!) even though targetId was born before termCreatedMs.
    const outExact = JSON.parse(execFileSync('python3', [
      '-B', AGY_PROBE,
      'E:\\git\\project-alpha', 't20r', '32576', termCreatedMs, 'project-alpha',
      'repeated boilerplate phrase matching screen hint', '', 'Main Orchestrator Tasks Resume',
    ], { env, encoding: 'utf8' }));
    assert.equal(outExact.convId, targetId);
    assert.equal(outExact.convSource, 'db_title');
    assert.equal(outExact.convTitle, 'Main Orchestrator Tasks Resume');
    assert.match(outExact.turns[1].text, /project-alpha release pipeline/);

    // 2. Even if cwd fell back to $HOME, space_hint='project-alpha' MUST still isolate to targetId (never homeId or foreignId).
    const outSpace = JSON.parse(execFileSync('python3', [
      '-B', AGY_PROBE,
      home, 't20r', '32576', termCreatedMs, 'project-alpha',
      'repeated boilerplate phrase matching screen hint', '', 'Main Orchestrator Tasks Resume',
    ], { env, encoding: 'utf8' }));
    assert.equal(outSpace.convId, targetId);

    // 3. A workspace with NO conversations must return null (NEVER hijack foreignId via screenHint!).
    const outEmptyWs = execFileSync('python3', [
      '-B', AGY_PROBE,
      'E:\\git\\empty-brand-new-repo', 't99x', '12345', termCreatedMs, 'empty-brand-new-repo',
      'repeated boilerplate phrase matching screen hint', '', '',
    ], { env, encoding: 'utf8' }).trim();
    assert.equal(outEmptyWs, 'null');

    // 4. session_titles_probe.py must NEVER leak $HOME conversation titles onto a $HOME session without statusTitle,
    //    and MUST use statusTitle / non-home workspace cwd cleanly.
    const titlesPayload = JSON.stringify([
      { address: 'win/t-home', provider: 'agy', cwd: home, fgPid: 0 },
      { address: 'win/t-alpha', provider: 'agy', cwd: 'E:\\git\\project-alpha', fgPid: 32576, statusTitle: 'Main Orchestrator Tasks Resume' },
    ]);
    const titlesOut = JSON.parse(execFileSync('python3', ['-B', TITLES_PROBE, titlesPayload], {
      env: { ...env, AGY_DATA_DIR: agyDir },
      encoding: 'utf8',
    }));
    assert.equal(titlesOut['win/t-home'], undefined);
    assert.equal(titlesOut['win/t-alpha'], 'Main Orchestrator Tasks Resume');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createHcBridge.listTerminals enriches foreground.cwd and status.title from hc get for live agents', async () => {
  const execMock = async (cmd, args) => {
    if (cmd === 'hc' && args[0] === 'ls') {
      return {
        code: 0,
        stdout: JSON.stringify([{
          address: 'winbox/t20r',
          cwd: 'C:\\Users\\dev',
          where: 'project-alpha / Antigravity',
          title: 'C:\\WINDOWS\\system32\\cmd.exe',
          status: 'working',
          program: { key: 'agy', agent: true },
        }]),
        stderr: '',
      };
    }
    if (cmd === 'hc' && args[0] === 'get' && args[2] === 'winbox/t20r') {
      return {
        code: 0,
        stdout: JSON.stringify({
          address: 'winbox/t20r',
          created_ms: 1796994489926,
          cwd: 'C:\\Users\\dev',
          foreground: { pid: 32576, cwd: 'E:\\git\\project-alpha', name: 'pwsh.exe' },
          status: { app: 'antigravity', state: 'working', title: 'Main Orchestrator Tasks Resume' },
        }),
        stderr: '',
      };
    }
    return { code: 0, stdout: '[]', stderr: '' };
  };
  const bridge = createHcBridge(execMock);
  const list = await bridge.listTerminals(true);
  assert.equal(list.length, 1);
  assert.equal(list[0].cwd, 'E:\\git\\project-alpha');
  assert.equal(list[0].fgPid, 32576);
  assert.equal(list[0].statusTitle, 'Main Orchestrator Tasks Resume');
  assert.equal(list[0].sessionTitle, 'Main Orchestrator Tasks Resume');
});

test('extractTurnAttachments preserves Windows drive letters and /api/image + /api/dori-avatar serve 200 without CORS_HEADERS error', async () => {
  const { media, artifacts } = extractTurnAttachments({
    text: 'Check [board](file:///F:/work-wt/boards/board_01.png) and C:\\Users\\dev\\notes\\report.md and ignore https://example.com/a/b.png',
  }, 'winbox');
  assert.equal(media.length, 1);
  assert.equal(media[0].path, 'F:/work-wt/boards/board_01.png');
  assert.equal(media[0].name, 'board_01.png');
  assert.equal(media[0].machine, 'winbox');
  assert.ok(artifacts.some((a) => a.path === 'C:\\Users\\dev\\notes\\report.md' && a.name === 'report.md'));
  assert.ok(!artifacts.some((a) => a.path.includes('example.com') || a.path === '/a/b.png'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-img-route-'));
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  const stubBridge = {
    listMachines: async () => [],
    listTerminals: async () => [{ address: 'winbox/t20r', machine: 'winbox', provider: 'agy', cwd: 'E:\\git\\alpha', status: 'idle', isAgent: true }],
    readScreen: async () => '',
    probeNative: async () => ({
      provider: 'agy',
      convId: 'c1',
      turns: [],
      artifacts: [{ name: 'shot.png', path: 'C:\\Users\\dev\\shot.png', kind: 'image' }],
    }),
    getDori: async () => ({ machine: null, label: 'Bot' }),
    fetchDoriAvatar: async () => ({ ok: true, mime: 'image/jpeg', data: jpgBytes }),
    readImage: async () => ({ ok: true, mime: 'image/png', data: pngBytes }),
  };
  const srv = http.createServer(createRouter({ bridge: stubBridge, dataDir: tmp }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    const fetchRaw = (p) => new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path: p }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, ct: res.headers['content-type'], body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    const chatRes = await fetchRaw('/api/chat?address=winbox%2Ft20r');
    assert.equal(chatRes.status, 200);
    const chatJson = JSON.parse(chatRes.body.toString('utf8'));
    assert.equal(chatJson.native.artifacts[0].machine, 'winbox');

    const imgRes = await fetchRaw('/api/image?path=F%3A%2Fwork%2Fshot.png&machine=winbox');
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.ct, 'image/png');
    assert.deepEqual(imgRes.body, pngBytes);

    const avRes = await fetchRaw('/api/dori-avatar');
    assert.equal(avRes.status, 200);
    assert.equal(avRes.ct, 'image/jpeg');
    assert.deepEqual(avRes.body, jpgBytes);
  } finally {
    srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('relay agy_subagents.collect_capabilities_memory handles guardrails, sanitization, omo_summary fallback, and legacy payloads', () => {
  const probeDir = path.resolve(import.meta.dirname, '../probes');
  const script = `
import json, os, sys, tempfile
sys.path.insert(0, ${JSON.stringify(probeDir)})
from agy_subagents import collect_capabilities_memory

with tempfile.TemporaryDirectory() as td:
    # 1. Legacy payload (no guardrails/counts/loaded_skills)
    with open(os.path.join(td, "capabilities_memory.json"), "w") as f:
        json.dump({"seq": 2, "memfs": {"enabled": True, "head_sha": "abc1234", "system_tokens_est": 500}}, f)
    leg = collect_capabilities_memory(td, {}, None)
    assert leg["guardrails"]["alertCount"] == 0
    assert leg["loadedSkills"] == []
    assert leg["memfs"]["lifecycleStatus"] == ""
    assert "counts" not in leg["memfs"]

    # 2. Full v1 payload with unsafe paths/traversal/over-cap lists
    with open(os.path.join(td, "capabilities_memory.json"), "w") as f:
        json.dump({
            "seq": 9,
            "guardrails": {"claim_unverified": True, "claim_flagged_count": 2, "edit_verify_pending": True, "doom_loop_max_streak": 4, "doom_loop_active": True, "stale_guard_active": False, "nested_pending": 3, "compaction_epoch": 5, "alert_count": 2, "observed_at": "2026-12-31T00:00:00Z"},
            "capabilities": {"by_role": {"skill_catalog": {"connected": True, "calls": 3, "loaded_skills": ["debugging", "/Users/secret/x", "bad skill", "s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"]}}},
            "memfs": {"enabled": True, "head_sha": "deadbeef", "system_tokens_est": 1200, "system_token_cap": 4000, "lifecycle_status": "advised", "counts": {"system": 4, "notes": 10, "reference": 2, "people": 1, "skills": 3, "facts": 5, "agreements": 1}, "kibitz": {"surfaced_count": 5, "last_paths": ["/etc/passwd", "../secret", "skills/a/SKILL.md", "notes/1.md", "notes/2.md", "notes/3.md", "notes/4.md"]}},
        }, f)
    full = collect_capabilities_memory(td, {}, None)
    assert full["guardrails"]["alertCount"] == 2
    assert full["guardrails"]["claimUnverified"] is True
    assert full["guardrails"]["claimFlaggedCount"] == 2
    assert full["guardrails"]["doomLoopActive"] is True
    assert full["guardrails"]["doomLoopMaxStreak"] == 4
    assert full["guardrails"]["nestedPending"] == 3
    assert full["guardrails"]["compactionEpoch"] == 5
    assert full["memfs"]["lifecycleStatus"] == "advised"
    assert full["memfs"]["counts"]["notes"] == 10
    assert len(full["loadedSkills"]) == 8 and "/Users/secret/x" not in full["loadedSkills"]
    assert full["memfs"]["kibitzPaths"] == ["skills/a/SKILL.md", "notes/1.md", "notes/2.md", "notes/3.md"]

    # 3. Alert-count edge cases: explicit 0 with edit_verify_pending vs omitted vs claim_unverified
    with open(os.path.join(td, "capabilities_memory.json"), "w") as f:
        json.dump({"guardrails": {"edit_verify_pending": True, "alert_count": 0}}, f)
    assert collect_capabilities_memory(td, {}, None)["guardrails"]["alertCount"] == 0
    with open(os.path.join(td, "capabilities_memory.json"), "w") as f:
        json.dump({"guardrails": {"edit_verify_pending": True}}, f)
    assert collect_capabilities_memory(td, {}, None)["guardrails"]["alertCount"] == 1
    with open(os.path.join(td, "capabilities_memory.json"), "w") as f:
        json.dump({"guardrails": {"claim_unverified": True, "alert_count": 0}}, f)
    assert collect_capabilities_memory(td, {}, None)["guardrails"]["alertCount"] == 1

# 4. Fallback to REAL nested statusline-last.json omo_summary + legacy flat fallback when capabilities_memory.json absent
with tempfile.TemporaryDirectory() as empty_td:
    fb_nested = collect_capabilities_memory(empty_td, {}, {"omo_summary": {
        "seq": 14,
        "memfs_head": "1234567", "memfs_tokens_est": 900, "system_token_cap": 3200,
        "reflection_due": True, "dream_overdue": True,
        "kibitz_count": 2, "kibitz_paths": ["notes/facts/2026-12.md", "/tmp/bad"],
        "loaded_skills": ["frontend", "debugging", "C:\\\\bad\\\\path"],
        "guardrails": {
            "alert_count": 3, "claim_unverified": True, "doom_loop_active": True,
            "doom_loop_max_streak": 4, "stale_guard_active": True, "edit_verify_pending": True,
            "nested_pending": 2, "compaction_epoch": 5,
        },
    }})
    fb_legacy = collect_capabilities_memory(empty_td, {}, {"omo_summary": {
        "memfs_head": "1234567", "memfs_tokens_est": 900, "memfs_token_cap": 3000,
        "guardrail_alerts": 1, "stale_guard_active": True, "reflection_due": True, "dream_overdue": True,
        "kibitz_count": 2, "kibitz_paths": ["notes/facts/2026-12.md", "/tmp/bad"],
        "loaded_skills": ["frontend", "debugging", "C:\\\\bad\\\\path"],
        "nested_pending": 1, "compaction_epoch": 2,
    }})
    fb_nested_zero_cap = collect_capabilities_memory(empty_td, {}, {"omo_summary": {
        "seq": 15, "system_token_cap": 0, "memfs_token_cap": 2800,
        "guardrails": {"alert_count": 0, "claim_unverified": False, "doom_loop_active": False, "doom_loop_max_streak": 0, "stale_guard_active": False, "edit_verify_pending": False, "nested_pending": 0, "compaction_epoch": 0},
    }})
    print(json.dumps({"nested": fb_nested, "legacy": fb_legacy, "zeroCap": fb_nested_zero_cap}))
`;
  const raw = execFileSync('python3', ['-B', '-c', script], { encoding: 'utf8' });
  const { nested, legacy, zeroCap } = JSON.parse(raw);
  assert.equal(nested.seq, 14);
  assert.equal(nested.guardrails.alertCount, 3);
  assert.equal(nested.guardrails.claimUnverified, true);
  assert.equal(nested.guardrails.doomLoopActive, true);
  assert.equal(nested.guardrails.doomLoopMaxStreak, 4);
  assert.equal(nested.guardrails.staleGuardActive, true);
  assert.equal(nested.guardrails.editVerifyPending, true);
  assert.equal(nested.guardrails.nestedPending, 2);
  assert.equal(nested.guardrails.compactionEpoch, 5);
  assert.equal(nested.memfs.systemTokenCap, 3200);
  assert.equal(nested.memfs.reflectionDue, true);
  assert.equal(nested.memfs.dreamOverdue, true);
  assert.deepEqual(nested.memfs.kibitzPaths, ['notes/facts/2026-12.md']);
  assert.deepEqual(nested.loadedSkills, ['frontend', 'debugging']);

  assert.equal(legacy.seq, 0);
  assert.equal(legacy.guardrails.alertCount, 1);
  assert.equal(legacy.guardrails.staleGuardActive, true);
  assert.equal(legacy.guardrails.nestedPending, 1);
  assert.equal(legacy.guardrails.compactionEpoch, 2);
  assert.equal(legacy.memfs.systemTokenCap, 3000);
  assert.equal(legacy.memfs.reflectionDue, true);
  assert.equal(legacy.memfs.dreamOverdue, true);
  assert.deepEqual(legacy.memfs.kibitzPaths, ['notes/facts/2026-12.md']);
  assert.deepEqual(legacy.loadedSkills, ['frontend', 'debugging']);

  assert.equal(zeroCap.seq, 15);
  assert.equal(zeroCap.memfs.systemTokenCap, 2800);
});

test('relay agy_subagents never resurrects stale summary fields over clean mirror and aligns producer regex/summary fields', () => {
  const probeDir = path.resolve(import.meta.dirname, '../probes');
  const script = `
import json, os, sys, tempfile
sys.path.insert(0, ${JSON.stringify(probeDir)})
from agy_subagents import collect_capabilities_memory

stale_sum = {"omo_summary": {
    "seq": 5, "keywords": ["ULW"], "armed": True, "goal_loop": "running", "compound_mode": "mass-ulw-loop",
    "active_cap_roles": ["knowledge_base", "skill_catalog"],
    "loaded_skills": ["old-skill"], "kibitz_paths": ["notes/old.md"],
    "memfs_head": "deadbeef", "memfs_tokens_est": 999, "system_token_cap": 3000,
    "reflection_due": True, "dream_overdue": True, "kibitz_count": 5,
    "guardrails": {"alert_count": 3, "claim_unverified": True, "edit_verify_pending": True, "doom_loop_active": True, "doom_loop_max_streak": 4, "stale_guard_active": True, "nested_pending": 2, "compaction_epoch": 9},
}}
kw_old = {"items": ["ULW"], "armed": True, "goal_loop": "running", "compound_mode": "mass-ulw-loop"}

with tempfile.TemporaryDirectory() as td:
    clean_mirror = {
        "seq": 6,
        "modes": {"keywords": [], "armed": False, "goal_loop": "none", "compound_mode": ""},
        "capabilities": {"by_role": {"skill_catalog": {"connected": False, "loaded_skills": []}}},
        "memfs": {"enabled": False, "head_sha": "", "system_tokens_est": 0, "reflection_due": False, "dream_overdue": False, "kibitz": {"surfaced_count": 0, "last_paths": []}},
        "guardrails": {"alert_count": 0, "claim_unverified": False, "edit_verify_pending": False, "doom_loop_active": False, "doom_loop_max_streak": 0, "stale_guard_active": False, "nested_pending": 0, "compaction_epoch": 0},
    }
    with open(os.path.join(td, "capabilities_memory.json"), "w") as f:
        json.dump(clean_mirror, f)
    clean_out = collect_capabilities_memory(td, kw_old, stale_sum)

    newer_sum = {"omo_summary": {
        "seq": 7, "keywords": ["TEAMMODE"], "armed": True, "goal_loop": "running", "compound_mode": "mass-ulw-loop",
        "active_cap_roles": ["한글역할", "knowledge_base", "/bad", "C:drive", "a?b"],
        "loaded_skills": ["한글스킬", "ns/skill:v1", "a" * 80, "b" * 81, "/abs", "~/home", "C:foo", "bad skill", "a..b/../c", "a//b", "a?b", "a#b", "a&b", "a=b", "a\\nb"],
        "kibitz_paths": ["notes/문서_1.md", "p" * 120, "q" * 121, "/etc/passwd", "../secret", "a//b", "a/./b", "C:\\\\bad", "notes/bad path.md"],
        "memfs_head": "feedface", "memfs_tokens_est": 120,
    }}
    newer_out = collect_capabilities_memory(td, {}, newer_sum)

print(json.dumps({"clean": clean_out, "newer": newer_out}))
`;
  const { clean, newer } = JSON.parse(execFileSync('python3', ['-B', '-c', script], { encoding: 'utf8' }));

  assert.equal(clean.seq, 6);
  assert.deepEqual(clean.modes, { keywords: [], armed: false, goalLoop: 'none', compoundMode: '' });
  assert.deepEqual(clean.capabilities.activeRoles, []);
  assert.deepEqual(clean.loadedSkills, []);
  assert.equal(clean.memfs.enabled, false);
  assert.equal(clean.memfs.headSha, '');
  assert.equal(clean.memfs.systemTokensEst, 0);
  assert.equal(clean.memfs.reflectionDue, false);
  assert.equal(clean.memfs.dreamOverdue, false);
  assert.equal(clean.memfs.kibitzCount, 0);
  assert.deepEqual(clean.memfs.kibitzPaths, []);
  assert.deepEqual(clean.guardrails, {
    alertCount: 0, claimUnverified: false, claimFlaggedCount: 0, editVerifyPending: false,
    doomLoopActive: false, doomLoopMaxStreak: 0, staleGuardActive: false, nestedPending: 0, compactionEpoch: 0,
  });

  assert.equal(newer.seq, 7);
  assert.equal(newer.modes.compoundMode, 'mass-ulw-loop');
  assert.deepEqual(newer.capabilities.activeRoles, ['한글역할', 'knowledge_base']);
  assert.deepEqual(newer.loadedSkills, ['한글스킬', 'ns/skill:v1', 'a'.repeat(80)]);
  assert.deepEqual(newer.memfs.kibitzPaths, ['notes/문서_1.md', 'p'.repeat(120)]);
  assert.equal(newer.memfs.headSha, 'feedface');
  assert.equal(newer.memfs.enabled, true);
});
