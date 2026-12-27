import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CUTOVER_SH = path.resolve(__dirname, '../installers/cutover-gonowd.sh');
const CUTOVER_PS1 = path.resolve(__dirname, '../installers/cutover-gonowd.ps1');

function runCutover(args, envExtra = {}) {
  return spawnSync('bash', [CUTOVER_SH, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GONOW_SKIP_SERVICE_MGR: '1',
      ...envExtra,
    },
  });
}

function writeSqliteMarker(dbPath, marker) {
  execFileSync('python3', [
    '-B',
    '-c',
    'import sqlite3, sys; c=sqlite3.connect(sys.argv[1]); c.execute("CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT)"); c.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", ("marker", sys.argv[2])); c.commit(); c.close()',
    dbPath,
    marker,
  ]);
}

function readSqliteMarker(dbPath) {
  return execFileSync('python3', [
    '-B',
    '-c',
    'import sqlite3, sys; c=sqlite3.connect(sys.argv[1]); print(c.execute("SELECT v FROM meta WHERE k=?", ("marker",)).fetchone()[0]); c.close()',
    dbPath,
  ], { encoding: 'utf8' }).trim();
}

function makeFakeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gonowd-cutover-test-'));
  const stateDir = path.join(root, 'state');
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  fs.writeFileSync(
    path.join(stateDir, 'config.json'),
    JSON.stringify({ hubUrl: 'https://relay.example.test', hostId: 'host-test-1' }, null, 2),
  );
  const dbPath = path.join(stateDir, 'gonow-saas.sqlite');
  writeSqliteMarker(dbPath, 'SQLITE-V1');

  const legacyBin = path.join(binDir, 'gild-host');
  fs.writeFileSync(legacyBin, '#!/usr/bin/env bash\necho legacy-gild-host "$@"\n', { mode: 0o755 });

  const fakeGonowd = path.join(binDir, 'gonowd');
  fs.writeFileSync(fakeGonowd, '#!/usr/bin/env bash\necho "gonowd-forwarded:$*"\n', { mode: 0o755 });

  return { root, stateDir, binDir, dbPath, legacyBin, fakeGonowd };
}

test('cutover-gonowd.sh refuses start when gild-host.lock is held without --stop-legacy', () => {
  const sb = makeFakeSandbox();
  try {
    fs.writeFileSync(path.join(sb.stateDir, 'gild-host.lock'), `${process.pid}\n`);
    const res = runCutover(['--no-start'], {
      GONOW_STATE_DIR: sb.stateDir,
      GONOW_BIN_DIR: sb.binDir,
      GONOW_BIN: sb.fakeGonowd,
    });
    assert.notEqual(res.status, 0, 'expected non-zero exit when legacy lock is held');
    assert.match(res.stderr, /--stop-legacy/i);
    assert.match(res.stderr, /hostId|thrashing|gild-host/i);
    assert.equal(fs.existsSync(path.join(sb.stateDir, '.cutover-backups')), false);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test('cutover-gonowd.sh --dry-run --stop-legacy and --rollback --dry-run exit 0 without mutating files', () => {
  const sb = makeFakeSandbox();
  try {
    fs.writeFileSync(path.join(sb.stateDir, 'gild-host.lock'), `${process.pid}\n`);
    const beforeConfig = fs.readFileSync(path.join(sb.stateDir, 'config.json'), 'utf8');
    const beforeBin = fs.readFileSync(sb.legacyBin, 'utf8');

    const dryCutover = runCutover(['--dry-run', '--stop-legacy'], {
      GONOW_STATE_DIR: sb.stateDir,
      GONOW_BIN_DIR: sb.binDir,
      GONOW_BIN: sb.fakeGonowd,
    });
    assert.equal(dryCutover.status, 0, dryCutover.stderr);
    assert.match(dryCutover.stdout, /\[dry-run\]/);
    assert.equal(fs.existsSync(path.join(sb.stateDir, '.cutover-backups')), false);
    assert.equal(fs.readFileSync(path.join(sb.stateDir, 'config.json'), 'utf8'), beforeConfig);
    assert.equal(fs.readFileSync(sb.legacyBin, 'utf8'), beforeBin);

    const dryRollback = runCutover(['--rollback', '--dry-run'], {
      GONOW_STATE_DIR: sb.stateDir,
      GONOW_BIN_DIR: sb.binDir,
      GONOW_BIN: sb.fakeGonowd,
    });
    assert.equal(dryRollback.status, 0, dryRollback.stderr);
    assert.match(dryRollback.stdout, /\[dry-run\].*rollback/i);
    assert.equal(fs.readFileSync(path.join(sb.stateDir, 'config.json'), 'utf8'), beforeConfig);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test('cutover-gonowd.sh snapshots state + sqlite .backup, installs deprecated shim, and --rollback restores cleanly', () => {
  const sb = makeFakeSandbox();
  try {
    fs.writeFileSync(path.join(sb.stateDir, 'gild-host.lock'), `${process.pid}\n`);
    const cut = runCutover(['--stop-legacy', '--no-start'], {
      GONOW_STATE_DIR: sb.stateDir,
      GONOW_BIN_DIR: sb.binDir,
      GONOW_BIN: sb.fakeGonowd,
      GONOW_DB_PATH: sb.dbPath,
    });
    assert.equal(cut.status, 0, cut.stderr);

    const latestPtr = path.join(sb.stateDir, '.cutover-backups', 'latest');
    assert.equal(fs.existsSync(latestPtr), true);
    const snapDir = fs.readFileSync(latestPtr, 'utf8').trim();
    assert.equal(fs.existsSync(path.join(snapDir, 'state', 'config.json')), true);
    assert.equal(readSqliteMarker(path.join(snapDir, 'db', 'gonow-saas.sqlite')), 'SQLITE-V1');
    assert.equal(fs.existsSync(path.join(sb.stateDir, 'gild-host.lock')), false);

    const shimRun = spawnSync(sb.legacyBin, ['doctor', '--json'], {
      encoding: 'utf8',
      env: { ...process.env, GONOW_BIN: sb.fakeGonowd },
    });
    assert.equal(shimRun.status, 0, shimRun.stderr);
    assert.match(shimRun.stderr, /DEPRECATED/i);
    assert.match(shimRun.stdout, /gonowd-forwarded:doctor --json/);

    fs.writeFileSync(path.join(sb.stateDir, 'config.json'), '{"mutated":true}\n');
    writeSqliteMarker(sb.dbPath, 'SQLITE-MUTATED');
    assert.equal(readSqliteMarker(sb.dbPath), 'SQLITE-MUTATED');

    const rbDry = runCutover(['--rollback', '--dry-run'], {
      GONOW_STATE_DIR: sb.stateDir,
      GONOW_BIN_DIR: sb.binDir,
      GONOW_BIN: sb.fakeGonowd,
    });
    assert.equal(rbDry.status, 0, rbDry.stderr);
    assert.match(rbDry.stdout, /restore state snapshot/i);

    const rb = runCutover(['--rollback'], {
      GONOW_STATE_DIR: sb.stateDir,
      GONOW_BIN_DIR: sb.binDir,
      GONOW_BIN: sb.fakeGonowd,
    });
    assert.equal(rb.status, 0, rb.stderr);

    const restoredCfg = JSON.parse(fs.readFileSync(path.join(sb.stateDir, 'config.json'), 'utf8'));
    assert.equal(restoredCfg.hostId, 'host-test-1');
    assert.equal(readSqliteMarker(sb.dbPath), 'SQLITE-V1');
    assert.match(fs.readFileSync(sb.legacyBin, 'utf8'), /legacy-gild-host/);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test('cutover scripts pass syntax/neutrality checks and never touch doriface-host', () => {
  execFileSync('bash', ['-n', CUTOVER_SH]);
  const shSrc = fs.readFileSync(CUTOVER_SH, 'utf8');
  const psSrc = fs.readFileSync(CUTOVER_PS1, 'utf8');
  assert.doesNotMatch(shSrc, /systemctl.*doriface-host|launchctl.*doriface-host/i);
  assert.doesNotMatch(psSrc, /Stop-ScheduledTask.*doriface|Disable-ScheduledTask.*doriface/i);
  assert.match(psSrc, /\[switch\]\$DryRun/);
  assert.match(psSrc, /\[switch\]\$StopLegacy/);
  assert.match(psSrc, /\[switch\]\$Rollback/);
});
