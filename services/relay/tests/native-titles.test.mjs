import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanNativeSessionTitle, resolveDesktopPersona } from '../server/desktop-sync.mjs';
import { foldTerminalsAndWorkspaces } from '../server/terminal-rules.mjs';

const PROBE = path.resolve(import.meta.dirname, '../probes/session_titles_probe.py');

test('cleanNativeSessionTitle filters Resume UUID noise and resolveDesktopPersona follows custom > native > fallback', () => {
  assert.equal(cleanNativeSessionTitle('Resume conversation 0b304d50-d3db-4b06'), '');
  assert.equal(cleanNativeSessionTitle('결제 모듈 안정화'), '결제 모듈 안정화');
  const folded = foldTerminalsAndWorkspaces(
    [
      { address: 'host/t1', name: 'agy', title: 'agy', cwd: '/repo/app', provider: 'agy', isAgent: true },
      { address: 'host/t2', name: 'codex', title: 'codex', cwd: '/repo/api', provider: 'codex', isAgent: true },
    ],
    {
      personas: { 'host/t2': { sessionTitle: '사용자 커스텀 제목', updatedAt: 1000 } },
      nativeTitles: { 'host/t1': 'AGY 네이티브 타이틀', 'host/t2': 'Codex 원래 타이틀' },
    },
  );
  assert.equal(folded.find((t) => t.address === 'host/t1')?.sessionTitle, 'AGY 네이티브 타이틀');
  assert.equal(folded.find((t) => t.address === 'host/t2')?.sessionTitle, '사용자 커스텀 제목');
  const fallback = resolveDesktopPersona({ address: 'host/t3', provider: 'agy', title: '일반 타이틀' }, {}, null, {});
  assert.equal(fallback.sessionTitle, '일반 타이틀');
});

test('session_titles_probe.py resolves AGY, Codex, and Claude native session titles in one batched shot', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-ntitles-'));
  try {
    const wsCodex = path.join(tmp, 'ws-codex');
    const wsClaude = path.join(tmp, 'ws-claude');
    fs.mkdirSync(wsCodex, { recursive: true });
    fs.mkdirSync(wsClaude, { recursive: true });

    const codexHome = path.join(tmp, '.codex');
    fs.mkdirSync(codexHome, { recursive: true });
    const csid = '01a2b003-8713-7fd1-a106-bc3a7f9471fd';
    // Pad > 280KB before target record to verify >256KB tail seek drops truncated first line cleanly
    const padLine = JSON.stringify({ id: '00000000-0000-0000-0000-000000000000', thread_name: 'x'.repeat(200) }) + '\n';
    fs.writeFileSync(
      path.join(codexHome, 'session_index.jsonl'),
      padLine.repeat(1200) + JSON.stringify({ id: csid, thread_name: 'Codex Native Title' }) + '\n',
    );

    const claudeDir = path.join(tmp, '.claude');
    const cproj = path.join(claudeDir, 'projects', 'ws-claude');
    fs.mkdirSync(cproj, { recursive: true });
    const clid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    fs.writeFileSync(
      path.join(cproj, `${clid}.jsonl`),
      [
        JSON.stringify({ type: 'user', sessionId: clid, cwd: wsClaude, message: { content: 'hi' } }),
        JSON.stringify({ type: 'custom-title', sessionId: clid, customTitle: 'Claude Native Title' }),
      ].join('\n') + '\n',
    );

    const payload = JSON.stringify([
      { address: 'host/t1', provider: 'codex', cwd: wsCodex, fgArgv: ['codex', 'resume', '--all', csid] },
      { address: 'host/t2', provider: 'claude', cwd: wsClaude },
      // Ambiguous second session in same CWD with unknown resumeId must NOT hijack host/t1's title
      { address: 'host/t3', provider: 'codex', cwd: wsCodex, resumeId: '99999999-9999-9999-9999-999999999999' },
    ]);
    const out = execFileSync('python3', ['-B', PROBE, payload], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: claudeDir, AGY_DATA_DIR: path.join(tmp, 'no-agy') },
      encoding: 'utf8',
    });
    const map = JSON.parse(out);
    assert.equal(map['host/t1'], 'Codex Native Title');
    assert.equal(map['host/t2'], 'Claude Native Title');
    assert.equal(map['host/t3'], undefined);

    // Strip raw fgArgv from serialized terminal output
    const stripped = foldTerminalsAndWorkspaces(
      [{ address: 'host/t9', name: 'codex', cwd: wsCodex, provider: 'codex', isAgent: true, fgArgv: ['codex', '--secret', 'token'] }],
      {},
    );
    assert.equal('fgArgv' in stripped[0], false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
