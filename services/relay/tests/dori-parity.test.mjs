import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_DORI_LABEL,
  DETECT_DORI_PY,
  createDoriHelper,
  parseDoriDetectOutput,
} from '../server/dori-bridge.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DORI_CLIENT_CANDIDATES = [
  path.resolve(THIS_DIR, '../../../apps/desktop/mods/chat-layout/lib/dori-client.js'),
  path.resolve(THIS_DIR, '../../../herdr-chat-layout/mods/chat-layout/lib/dori-client.js'),
];
const SIBLING_DORI_CLIENT = DORI_CLIENT_CANDIDATES.find((p) => fs.existsSync(p)) || DORI_CLIENT_CANDIDATES[0];

const createNoHttpGuardDir = (baseDir) => {
  const guardDir = path.join(baseDir, '__no_http__');
  fs.mkdirSync(path.join(guardDir, 'urllib'), { recursive: true });
  fs.writeFileSync(path.join(guardDir, 'urllib', '__init__.py'), 'raise RuntimeError("outbound HTTP forbidden in discovery")\n');
  fs.writeFileSync(path.join(guardDir, 'urllib', 'request.py'), 'raise RuntimeError("outbound HTTP forbidden in discovery")\n');
  fs.writeFileSync(path.join(guardDir, 'http.py'), 'raise RuntimeError("outbound HTTP forbidden in discovery")\n');
  return guardDir;
};

const makeSandboxEnv = (homeDir, extraEnv = {}, blockHttp = false) => {
  const env = { ...process.env, HOME: homeDir, USERPROFILE: homeDir, PYTHONDONTWRITEBYTECODE: '1' };
  delete env.DORI_BOT_NAME;
  delete env.BOT_NAME;
  if (blockHttp) {
    const guardDir = createNoHttpGuardDir(homeDir);
    env.PYTHONPATH = env.PYTHONPATH ? `${guardDir}${path.delimiter}${env.PYTHONPATH}` : guardDir;
  }
  return { ...env, ...extraEnv };
};

const makeRunPy = (homeDir, extraEnv = {}, blockHttp = true) => (_machine, src, args = []) =>
  new Promise((resolve) => {
    execFile(
      'python3',
      ['-B', '-X', 'utf8', '-c', src, ...args],
      { env: makeSandboxEnv(homeDir, extraEnv, blockHttp), timeout: 10000 },
      (err, stdout) => {
        resolve(err ? '' : String(stdout || '').trim());
      },
    );
  });

const makeDesktopExec = (homeDir, extraEnv = {}, blockHttp = true) => (bin, args = []) =>
  new Promise((resolve) => {
    execFile(
      bin,
      args,
      { env: makeSandboxEnv(homeDir, extraEnv, blockHttp), timeout: 10000 },
      (err, stdout, stderr) => {
        resolve({ code: err ? 1 : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
      },
    );
  });

const seedBaseDori = (homeDir, { withInbound = true, withBinScript = false } = {}) => {
  const dori = path.join(homeDir, '.dori');
  const state = path.join(dori, 'state');
  fs.mkdirSync(state, { recursive: true });
  if (withInbound) fs.writeFileSync(path.join(state, 'gemini-mcp-inbound.jsonl'), '');
  if (withBinScript) {
    fs.mkdirSync(path.join(dori, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(dori, 'bin', 'bridge-mcp-inbound.sh'), '#!/bin/sh\necho ~/.dori/state/gemini-mcp-inbound.jsonl\n');
  }
  return dori;
};

test('dori-bridge discovery follows deterministic env -> config -> manifest -> Direct Bot precedence with 0 HTTP', async () => {
  assert.equal(/urllib|slack\.com\/api/i.test(DETECT_DORI_PY), false);
  const desktopMod = fs.existsSync(SIBLING_DORI_CLIENT)
    ? await import(pathToFileURL(SIBLING_DORI_CLIENT).href)
    : null;

  const cases = [
    {
      name: 'process env DORI_BOT_NAME overrides env file, config.json, and manifest',
      extraEnv: { DORI_BOT_NAME: 'ProcEnvBot', BOT_NAME: 'IgnoredProcBot' },
      setup: (dori) => {
        fs.writeFileSync(path.join(dori, 'env'), 'export DORI_BOT_NAME="FileEnvBot"\n');
        fs.writeFileSync(path.join(dori, 'config.json'), JSON.stringify({ botName: 'ConfigBot' }));
        fs.writeFileSync(path.join(dori, 'app-manifest.json'), JSON.stringify({ features: { bot_user: { display_name: 'ManifestBot' } } }));
      },
      expected: 'ProcEnvBot',
    },
    {
      name: '~/.dori/env overrides config.json and manifest (export + quotes supported)',
      extraEnv: {},
      setup: (dori) => {
        const fakeTok = ['xo', 'xb-fake-unused'].join('');
        fs.writeFileSync(path.join(dori, 'env'), `BOT_NAME='FallbackEnv'\nexport DORI_BOT_NAME="FileEnvBot"\nDORI_SLACK_TOKEN="${fakeTok}"\n`);
        fs.writeFileSync(path.join(dori, 'config.json'), JSON.stringify({ botName: 'ConfigBot' }));
        fs.writeFileSync(path.join(dori, 'app-manifest.json'), JSON.stringify({ features: { bot_user: { display_name: 'ManifestBot' } } }));
      },
      expected: 'FileEnvBot',
    },
    {
      name: 'config.json resolves without env',
      extraEnv: {},
      setup: (dori) => {
        fs.writeFileSync(path.join(dori, 'config.json'), JSON.stringify({ displayName: 'ConfigDisplayBot' }));
        fs.writeFileSync(path.join(dori, 'app-manifest.json'), JSON.stringify({ display_information: { name: 'ManifestFallback' } }));
      },
      expected: 'ConfigDisplayBot',
    },
    {
      name: 'manifest resolves without config.json (config.json is optional)',
      extraEnv: {},
      setup: (dori) => {
        fs.writeFileSync(path.join(dori, 'slack-manifest.json'), JSON.stringify({ features: { bot_user: { display_name: 'ManifestOnlyBot' } } }));
      },
      expected: 'ManifestOnlyBot',
    },
    {
      name: 'corrupt config.json and corrupt first manifest fall through cleanly to next valid manifest',
      extraEnv: {},
      setup: (dori) => {
        fs.writeFileSync(path.join(dori, 'config.json'), '{broken json');
        fs.writeFileSync(path.join(dori, '01-manifest.json'), '{not-json');
        fs.writeFileSync(path.join(dori, '02-manifest.json'), JSON.stringify({ display_information: { name: 'RecoveredManifestBot' } }));
      },
      expected: 'RecoveredManifestBot',
    },
    {
      name: 'all empty falls back to neutral Direct Bot (never Dori)',
      extraEnv: {},
      setup: () => {},
      expected: DEFAULT_DORI_LABEL,
    },
  ];

  for (const tc of cases) {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-dori-parity-'));
    try {
      const doriDir = seedBaseDori(tmpHome);
      tc.setup(doriDir);

      const gwHelper = createDoriHelper(makeRunPy(tmpHome, tc.extraEnv, true));
      const gwInfo = await gwHelper.detectDori([]);
      assert.ok(gwInfo?.detected, `${tc.name}: gateway should detect Direct Bot`);
      assert.equal(gwInfo.label, tc.expected, `${tc.name}: gateway label mismatch`);
      assert.notEqual(gwInfo.label, 'Dori', `${tc.name}: must never fall back to Dori`);

      if (desktopMod) {
        const dtInfo = await desktopMod.discoverDoriHost({
          machinesList: [],
          depsAddrList: [],
          appHome: () => path.join(tmpHome, 'no-app-home'),
          readTextFile: async () => null,
          exec: makeDesktopExec(tmpHome, tc.extraEnv, true),
          hc: async () => ({ code: 1, stdout: '' }),
          checking: () => false,
        });
        assert.equal(dtInfo.detected, true, `${tc.name}: desktop should detect Direct Bot`);
        assert.equal(dtInfo.label, gwInfo.label, `${tc.name}: desktop & gateway labels must match identically`);
      }
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  }
});

test('missing ~/.dori returns null cleanly and parseDoriDetectOutput handles null/NO', async () => {
  assert.equal(parseDoriDetectOutput('null'), null);
  assert.equal(parseDoriDetectOutput('NO'), null);
  assert.equal(parseDoriDetectOutput(''), null);

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-dori-absent-'));
  try {
    const gwHelper = createDoriHelper(makeRunPy(tmpHome, {}, true));
    const missing = await gwHelper.detectDori([]);
    assert.equal(missing, null);

    // State dir alone without inbound file or bin/*-mcp-inbound.* must also return null
    seedBaseDori(tmpHome, { withInbound: false, withBinScript: false });
    const noInbound = await gwHelper.detectDori([]);
    assert.equal(noInbound, null);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('gateway exposes dori_hc and dori_rooms parity via fetchDoriFeed, fetchDoriHc, and fetchDoriRooms', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hcm-dori-probes-'));
  try {
    const dori = seedBaseDori(tmpHome, { withInbound: true, withBinScript: true });
    fs.writeFileSync(path.join(dori, 'config.json'), JSON.stringify({ botName: 'ParityBot' }));
    fs.writeFileSync(path.join(dori, 'roles.json'), JSON.stringify({ lead: 'hc:t10', duty: { ref: 'hc:t11', createdMs: 1234 } }));
    const lanesDir = path.join(dori, 'state', 'lanes');
    fs.mkdirSync(lanesDir, { recursive: true });
    fs.writeFileSync(path.join(lanesDir, 'lane-alpha.json'), JSON.stringify({
      key: 'lane-alpha',
      title: 'Alpha Task',
      status: 'open',
      sessionRef: { runtime: 'hc', id: 'hc:t42' },
    }));
    fs.writeFileSync(path.join(dori, 'agents.json'), JSON.stringify({
      maxHops: 3,
      agents: [{ id: 'coder', name: 'Coder', transport: 'mcp' }],
      rooms: [{ id: 'ops', name: 'Ops Room', transport: 'bus' }],
    }));
    fs.writeFileSync(path.join(dori, 'state', 'agent-bus.jsonl'), `${JSON.stringify({ id: 'b1', roomId: 'ops', fromAgent: 'coder', text: 'Room ready' })}\n`);
    fs.writeFileSync(path.join(dori, 'state', 'gemini-mcp-inbound.jsonl'), `${JSON.stringify({ id: 'm1', at: '2026-01-01T00:00:00Z', text: 'Ping' })}\n`);
    fs.writeFileSync(path.join(dori, 'state', 'gemini-mcp-outbox.jsonl'), `${JSON.stringify({ replyTo: 'm1', at: '2026-01-01T00:00:02Z', text: 'Pong' })}\n`);

    const helper = createDoriHelper(makeRunPy(tmpHome, {}, false));
    const info = await helper.detectDori([]);
    assert.equal(info?.detected, true);
    assert.equal(info?.label, 'ParityBot');
    assert.equal(info?.roles?.lead, 't10');
    assert.equal(info?.roles?.duty, 't11');

    const hcState = await helper.fetchDoriHc(info);
    assert.equal(hcState.counts.openLanes, 1);
    assert.equal(hcState.lanes[0].key, 'lane-alpha');
    assert.equal(hcState.lanes[0].rawId, 't42');

    const roomsState = await helper.fetchDoriRooms(info);
    assert.equal(roomsState.hasConfig, true);
    assert.equal(roomsState.rooms[0].id, 'ops');
    assert.equal(roomsState.messages[0].text, 'Room ready');

    const feed = await helper.fetchDoriFeed(info);
    assert.equal(feed.turns.length, 2);
    assert.equal(feed.turns[1].sender, 'ParityBot');
    assert.equal(feed.agentRoom?.hasConfig, true);
    assert.equal(feed.agentRoom?.rooms?.[0]?.id, 'ops');
    assert.equal(feed.hc?.counts?.openLanes, 1);
    assert.equal(feed.hc?.lanes?.[0]?.key, 'lane-alpha');
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
