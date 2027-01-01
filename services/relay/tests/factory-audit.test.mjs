import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import {
  FACTORY_SPEC_ROWS,
  auditRepositoryFactory,
  createFactoryAuditHandler,
  readFactoryFolder,
  readNoodleFolder,
} from '../server/factory-audit.mjs';

const reqJson = (port, reqPath) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method: 'GET' },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch {}
          resolve({ status: res.statusCode, json, raw });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });

test('synthetic complete repo passes all 9 OpenFactory rows, parses workflow markdown, and computes 14-day delivery pace', async () => {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-factory-full-'));
  try {
    await fs.mkdir(path.join(repoDir, '.git'), { recursive: true });
    await fs.mkdir(path.join(repoDir, '.github'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'factory', 'roles'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'factory', 'workflows'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'scripts'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'tests'), { recursive: true });

    await fs.writeFile(
      path.join(repoDir, 'AGENTS.md'),
      [
        '# Agent Rules',
        '## Design & Security Principles',
        'Keep modules small and never commit secrets or force-push.',
        'Run scripts/verify-local.sh before pushing or merging.',
      ].join('\n'),
    );
    await fs.writeFile(
      path.join(repoDir, '.mcp.json'),
      JSON.stringify({ mcpServers: { docs: { env: { API_KEY: '${DOCS_API_KEY}' } } } }, null, 2),
    );
    await fs.writeFile(path.join(repoDir, '.github', 'dependabot.yml'), 'version: 2\nupdates: []\n');
    await fs.writeFile(path.join(repoDir, 'package-lock.json'), '{"name":"sample","lockfileVersion":3}\n');
    await fs.writeFile(path.join(repoDir, 'scripts', 'verify-local.sh'), '#!/usr/bin/env bash\necho ok\n');
    await fs.writeFile(path.join(repoDir, 'tests', 'smoke.test.mjs'), 'import assert from "node:assert/strict";\nassert.equal(1, 1);\n');
    await fs.writeFile(
      path.join(repoDir, 'factory', 'factory.json'),
      JSON.stringify({ name: 'sample-factory', upkeep: 'weekly' }, null, 2),
    );
    await fs.writeFile(
      path.join(repoDir, 'factory', 'roles', 'reviewer.md'),
      '# Independent Reviewer\nCheck fidelity and regressions.\n',
    );
    await fs.writeFile(
      path.join(repoDir, 'factory', 'workflows', 'ship.md'),
      [
        '# Ship Workflow',
        '',
        '## Implement',
        '- By: builder',
        '- Next: Review',
        '',
        '## Review',
        '- By: reviewer',
        '- Next: Ship, Implement',
        '- Asks: Confirm breaking API changes before merge',
        '',
        '## Ship',
        '- By: maintainer',
        '- Next: none',
        '- Asks: Owner approval for production release',
      ].join('\n'),
    );
    await fs.writeFile(
      path.join(repoDir, '.openfactory.json'),
      JSON.stringify({ answers: { upkeep: 'weekly dependabot' } }, null, 2),
    );

    const nowMs = Date.UTC(2026, 11, 31, 12, 0, 0);
    const todaySec = Math.floor(nowMs / 1000);
    const twoDaysAgoSec = todaySec - 2 * 86400;
    const nineDaysAgoSec = todaySec - 9 * 86400;

    const mockExec = async (bin, args) => {
      assert.equal(bin, 'git');
      assert.equal(args.includes('log'), true);
      return {
        code: 0,
        stdout: [
          `${todaySec}|feat: add factory audit card`,
          `${twoDaysAgoSec}|fix: handle empty workflow heading`,
          `${nineDaysAgoSec}|chore: release v1.2.0`,
        ].join('\n'),
        stderr: '',
      };
    };

    const parsedFactory = readFactoryFolder(repoDir);
    assert.equal(parsedFactory.present, true);
    assert.equal(parsedFactory.roles.length, 1);
    assert.equal(parsedFactory.roles[0].name, 'reviewer');
    assert.equal(parsedFactory.workflows.length, 1);
    assert.equal(parsedFactory.workflows[0].name, 'ship');
    assert.deepEqual(parsedFactory.workflows[0].steps, [
      { name: 'Implement', by: 'builder', next: ['Review'], asks: null },
      { name: 'Review', by: 'reviewer', next: ['Ship', 'Implement'], asks: 'Confirm breaking API changes before merge' },
      { name: 'Ship', by: 'maintainer', next: [], asks: 'Owner approval for production release' },
    ]);
    assert.deepEqual(parsedFactory.answers, { upkeep: 'weekly dependabot' });

    const report = await auditRepositoryFactory(repoDir, { execFn: mockExec, nowMs });
    assert.equal(report.ok, true);
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.repoName, path.basename(repoDir));
    assert.equal(report.rows.length, 9);
    assert.deepEqual(
      report.rows.map((r) => r.id),
      FACTORY_SPEC_ROWS.map((r) => r.id),
    );
    assert.equal(report.summary.total, 9);
    assert.equal(report.summary.pass, 9);
    assert.equal(report.summary.problem, 0);
    assert.equal(report.deliveryPace.available, true);
    assert.equal(report.deliveryPace.days.length, 14);
    assert.deepEqual(report.deliveryPace.thisWeek, { shipped: 1, repairs: 1 });
    assert.deepEqual(report.deliveryPace.lastWeek, { shipped: 1, repairs: 0 });
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});

test('minimal empty repo reports missing/ask cleanly with zero false problems and unavailable deliveryPace', async () => {
  const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-factory-empty-'));
  try {
    const report = await auditRepositoryFactory(emptyDir);
    assert.equal(report.ok, true);
    assert.equal(report.rows.length, 9);
    assert.equal(report.summary.problem, 0);
    assert.equal(report.summary.pass, 0);
    assert.equal(report.summary.missing + report.summary.ask, 9);
    assert.equal(report.factory.present, false);
    assert.equal(report.factory.workflows.length, 0);
    assert.equal(report.deliveryPace.available, false);
    assert.equal(report.deliveryPace.days.length, 14);
    assert.deepEqual(report.deliveryPace.thisWeek, { shipped: 0, repairs: 0 });
    assert.deepEqual(report.deliveryPace.lastWeek, { shipped: 0, repairs: 0 });
  } finally {
    await fs.rm(emptyDir, { recursive: true, force: true });
  }
});

test('inline secret in .mcp.json flags tools row as problem without leaking secret value', async () => {
  const secretDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-factory-secret-'));
  try {
    const fakeLeak = 'sk-proj-9a8b7c6d5e4f3g2h1i0j9k8l7m6n';
    await fs.writeFile(
      path.join(secretDir, '.mcp.json'),
      JSON.stringify({ mcpServers: { api: { env: { OPENAI_API_KEY: fakeLeak } } } }, null, 2),
    );
    const report = await auditRepositoryFactory(secretDir);
    const toolsRow = report.rows.find((r) => r.id === 'tools');
    assert.ok(toolsRow);
    assert.equal(toolsRow.status, 'problem');
    assert.equal(toolsRow.evidence.file, '.mcp.json');
    assert.equal(toolsRow.evidence.reason.includes(fakeLeak), false);
    assert.equal(report.summary.problem, 1);
  } finally {
    await fs.rm(secretDir, { recursive: true, force: true });
  }
});

test('HTTP /api/factory/audit serves allowed directories and blocks path traversal with 400', async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-factory-http-'));
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-factory-outside-'));
  const subDir = path.join(rootDir, 'sub-project');
  await fs.mkdir(subDir, { recursive: true });
  await fs.writeFile(path.join(subDir, 'AGENTS.md'), '# Subproject Instructions\nNever commit secrets.\n');
  await fs.symlink(outsideDir, path.join(rootDir, 'escape-link'));

  const handler = createFactoryAuditHandler({
    defaultRepoRoot: rootDir,
    execFn: async () => ({ code: 1, stdout: '', stderr: 'not a git repo' }),
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const handled = await handler({
      req,
      res,
      url,
      sendJson: (r, status, body) => {
        r.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        r.end(JSON.stringify(body));
      },
    });
    if (!handled) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // 1. Default root succeeds
    const resDefault = await reqJson(port, '/api/factory/audit');
    assert.equal(resDefault.status, 200);
    assert.equal(resDefault.json.ok, true);
    assert.equal(resDefault.json.rows.length, 9);

    // 2. Valid subdirectory inside allowed root succeeds
    const resSub = await reqJson(port, '/api/factory/audit?path=sub-project');
    assert.equal(resSub.status, 200);
    assert.equal(resSub.json.ok, true);
    assert.equal(resSub.json.repoName, 'sub-project');
    const instRow = resSub.json.rows.find((r) => r.id === 'instructions');
    assert.equal(instRow?.status, 'pass');

    // 3. Relative path traversal rejected with 400
    const resTrav = await reqJson(port, '/api/factory/audit?path=../../etc');
    assert.equal(resTrav.status, 400);
    assert.equal(resTrav.json.ok, false);

    // 4. Absolute outside path rejected with 400
    const resOutside = await reqJson(port, `/api/factory/audit?path=${encodeURIComponent(outsideDir)}`);
    assert.equal(resOutside.status, 400);
    assert.equal(resOutside.json.ok, false);

    // 5. Symlink escape outside root rejected with 400
    const resSymlink = await reqJson(port, '/api/factory/audit?path=escape-link');
    assert.equal(resSymlink.status, 400);
    assert.equal(resSymlink.json.ok, false);

    // 6. Unrelated path falls through cleanly
    const resOther = await reqJson(port, '/api/other');
    assert.equal(resOther.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(rootDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  }
});

test('inline secrets in factory/factory.json & .openfactory.json are redacted from serialized audit report', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-factory-redact-'));
  try {
    const fakeSecret = 'sk-ant-1234567890abcdef1234567890';
    await fs.mkdir(path.join(dir, 'factory'), { recursive: true });
    let deep = fakeSecret;
    for (let i = 0; i < 40; i += 1) deep = { nested: deep };
    await fs.writeFile(
      path.join(dir, 'factory', 'factory.json'),
      JSON.stringify({ name: 'demo', token: fakeSecret, deep }),
    );
    await fs.writeFile(
      path.join(dir, '.openfactory.json'),
      JSON.stringify({ answers: { merge: `uses ${fakeSecret}` } }),
    );
    const report = await auditRepositoryFactory(dir);
    const serialized = JSON.stringify(report);
    const toolsRow = report.rows.find((r) => r.id === 'tools');
    assert.equal(toolsRow?.status, 'problem');
    assert.equal(serialized.includes(fakeSecret), false);
    assert.equal(serialized.includes('[REDACTED]'), true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('negated review and merge statements in docs do not false-pass second-review or merge rows', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-factory-negated-'));
  try {
    await fs.writeFile(
      path.join(dir, 'AGENTS.md'),
      [
        '# Workspace Rules',
        '- No code review required for routine commits.',
        '- Code review is never required. Merge approval is never required.',
        '- Second review is not required here.',
        '- Do not require merge approval or release checks.',
        '- Shipping rules are not enforced.',
      ].join('\n'),
    );
    const report = await auditRepositoryFactory(dir);
    const secondReview = report.rows.find((r) => r.id === 'second-review');
    const mergeRow = report.rows.find((r) => r.id === 'merge');
    assert.notEqual(secondReview?.status, 'pass');
    assert.notEqual(mergeRow?.status, 'pass');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('readNoodleFolder parses .noodle/orders.json & .noodle/mise.json into report.noodle and redacts secrets', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-noodle-audit-'));
  try {
    const emptyNoodle = readNoodleFolder(dir);
    assert.deepEqual(emptyNoodle, { present: false, orders: [], reviews: [], events: [] });

    const fakeSecret = 'sk-proj-noodle1234567890abcdef987654';
    await fs.mkdir(path.join(dir, '.noodle'), { recursive: true });
    await fs.writeFile(
      path.join(dir, '.noodle', 'orders.json'),
      JSON.stringify({
        orders: [
          {
            id: 'ord-42',
            title: `Ship pipeline UI using ${fakeSecret}`,
            status: 'running',
            branch: 'feat/noodle-rail',
            stages: [
              { name: 'plan', status: 'completed', role: 'architect', model: 'gemini-pro' },
              { name: 'execute', status: 'running', role: 'builder', model: 'codex-high' },
              { name: 'review', status: 'pending', role: 'reviewer', model: 'claude-opus' },
            ],
          },
        ],
      }, null, 2),
    );
    await fs.writeFile(
      path.join(dir, '.noodle', 'mise.json'),
      JSON.stringify({
        reviews: [
          {
            id: 'rev-1',
            title: 'StageRail PR review',
            branch: 'feat/noodle-rail',
            status: 'ready',
          },
        ],
        events: [
          {
            ts: '2026-12-31T09:00:00Z',
            actor: 'builder',
            text: `Completed stage plan with token ${fakeSecret}`,
          },
        ],
      }, null, 2),
    );

    const report = await auditRepositoryFactory(dir);
    assert.equal(report.ok, true);
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.noodle.present, true);
    assert.equal(report.noodle.orders.length, 1);
    assert.equal(report.noodle.orders[0].id, 'ord-42');
    assert.equal(report.noodle.orders[0].branch, 'feat/noodle-rail');
    assert.equal(report.noodle.orders[0].stages.length, 3);
    assert.deepEqual(report.noodle.orders[0].stages[1], {
      name: 'execute',
      status: 'running',
      role: 'builder',
      model: 'codex-high',
    });
    assert.deepEqual(report.noodle.reviews, [
      { id: 'rev-1', title: 'StageRail PR review', branch: 'feat/noodle-rail', status: 'ready' },
    ]);
    assert.equal(report.noodle.events.length, 1);
    assert.equal(report.noodle.events[0].actor, 'builder');

    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes(fakeSecret), false);
    assert.equal(report.noodle.orders[0].title.includes('[REDACTED]'), true);
    assert.equal(report.noodle.events[0].text.includes('[REDACTED]'), true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Gild-native embedded agent + .omo signals pass health rows and bridge session cwd is safely allowlisted', async () => {
  const defaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-health-default-'));
  const sessionRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-health-session-'));
  const forbiddenRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-health-forbidden-'));
  try {
    await fs.mkdir(path.join(sessionRepo, '.omo', 'plans'), { recursive: true });
    await fs.mkdir(path.join(sessionRepo, 'agent', 'plugins', 'omo-native', 'agents'), { recursive: true });
    await fs.mkdir(path.join(sessionRepo, 'agent', 'plugins', 'omo-native', 'scripts'), { recursive: true });
    await fs.writeFile(path.join(sessionRepo, '.omo', 'plans', 'unified.md'), '# Plan\n');
    await fs.writeFile(path.join(sessionRepo, 'agent', 'plugins', 'omo-native', 'plugin.json'), '{"version":"5.0.0"}\n');
    await fs.writeFile(path.join(sessionRepo, 'agent', 'plugins', 'omo-native', 'mcp_config.json'), '{"mcpServers":{}}\n');
    await fs.writeFile(path.join(sessionRepo, 'agent', 'plugins', 'omo-native', 'agents', 'gate-reviewer.md'), '# Gate Reviewer\n');
    await fs.writeFile(path.join(sessionRepo, 'agent', 'plugins', 'omo-native', 'scripts', 'plugin_self_update.py'), '# updater\n');

    const bridge = { listTerminals: async () => [{ address: 't-sess', cwd: sessionRepo }] };
    const handler = createFactoryAuditHandler({
      defaultRepoRoot: defaultRoot,
      bridge,
      execFn: async () => ({ code: 1, stdout: '', stderr: 'no git' }),
    });
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      await handler({
        req,
        res,
        url,
        sendJson: (r, status, body) => {
          r.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
          r.end(JSON.stringify(body));
        },
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
      const byPath = await reqJson(port, `/api/factory/audit?path=${encodeURIComponent(sessionRepo)}`);
      assert.equal(byPath.status, 200);
      assert.equal(byPath.json.repoName, path.basename(sessionRepo));
      assert.equal(byPath.json.gild.hasEmbeddedAgent, true);
      assert.equal(byPath.json.gild.hasGateReviewer, true);
      for (const id of ['upkeep', 'tools', 'instructions', 'second-review']) {
        assert.equal(byPath.json.rows.find((r) => r.id === id)?.status, 'pass', `expected ${id} to pass`);
      }

      const byAddr = await reqJson(port, '/api/factory/audit?address=t-sess');
      assert.equal(byAddr.status, 200);
      assert.equal(byAddr.json.repoName, path.basename(sessionRepo));

      const blocked = await reqJson(port, `/api/factory/audit?path=${encodeURIComponent(forbiddenRepo)}`);
      assert.equal(blocked.status, 400);

      const remoteSession = await reqJson(port, `/api/factory/audit?path=${encodeURIComponent('C:\\Users\\dev\\remote-repo')}&address=${encodeURIComponent('windows/t99')}`);
      assert.equal(remoteSession.status, 200);
      assert.equal(remoteSession.json.ok, true);
      assert.equal(remoteSession.json.remoteUnavailable, true);
      assert.equal(remoteSession.json.machine, 'windows');
      assert.equal(remoteSession.json.repoName, 'remote-repo');

      // R5-M01: remote terminal with empty cwd OR cwd matching local directory MUST NOT audit local defaultRepoRoot
      const remoteEmpty = await reqJson(port, `/api/factory/audit?address=${encodeURIComponent('omarchy/t7')}`);
      assert.equal(remoteEmpty.status, 200);
      assert.equal(remoteEmpty.json.remoteUnavailable, true);
      assert.equal(remoteEmpty.json.machine, 'omarchy');
      assert.deepEqual(remoteEmpty.json.rows, []);

      const remoteCollision = await reqJson(port, `/api/factory/audit?path=${encodeURIComponent(defaultRoot)}&address=${encodeURIComponent('omarchy/t7')}`);
      assert.equal(remoteCollision.status, 200);
      assert.equal(remoteCollision.json.remoteUnavailable, true);
      assert.equal(remoteCollision.json.machine, 'omarchy');
      assert.deepEqual(remoteCollision.json.rows, []);

      // R6 & R7-M01: match hc-bridge canonical address parsing + local hostname alias semantics
      const localScheme = await reqJson(port, `/api/factory/audit?address=${encodeURIComponent('dori://local')}`);
      assert.equal(localScheme.status, 200);
      assert.equal(localScheme.json.remoteUnavailable, undefined);
      assert.equal(localScheme.json.rows.length, 9);

      const remoteDori = await reqJson(port, `/api/factory/audit?address=${encodeURIComponent('dori://remote-node')}`);
      assert.equal(remoteDori.status, 200);
      assert.equal(remoteDori.json.remoteUnavailable, true);
      assert.equal(remoteDori.json.machine, 'remote-node');
      assert.deepEqual(remoteDori.json.rows, []);

      const prevHostLabel = process.env.HERDR_HOST_LABEL;
      process.env.HERDR_HOST_LABEL = 'relay-test';
      try {
        const localAlias = await reqJson(port, `/api/factory/audit?address=${encodeURIComponent('relay-test/t1')}`);
        assert.equal(localAlias.status, 200);
        assert.equal(localAlias.json.remoteUnavailable, undefined);
        assert.equal(localAlias.json.rows.length, 9);
      } finally {
        if (prevHostLabel === undefined) delete process.env.HERDR_HOST_LABEL;
        else process.env.HERDR_HOST_LABEL = prevHostLabel;
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await fs.rm(defaultRoot, { recursive: true, force: true });
    await fs.rm(sessionRepo, { recursive: true, force: true });
    await fs.rm(forbiddenRepo, { recursive: true, force: true });
  }
});
