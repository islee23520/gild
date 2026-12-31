import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHcBridge } from '../server/hc-bridge.mjs';
import { startServer } from '../server/index.mjs';
import { normalizeMachineTarget, sanitizeRemoteInput } from '../server/remote-view.mjs';

test('normalizeMachineTarget & sanitizeRemoteInput validate and clamp payloads', () => {
  assert.equal(normalizeMachineTarget(''), null);
  assert.equal(normalizeMachineTarget('__local__'), null);
  assert.equal(normalizeMachineTarget('local'), null);
  assert.equal(normalizeMachineTarget('workstation-a'), 'workstation-a');

  const badKind = sanitizeRemoteInput({ kind: 'exec', machine: 'workstation-a' });
  assert.equal(badKind.ok, false);

  const badText = sanitizeRemoteInput({ kind: 'text', text: '' });
  assert.equal(badText.ok, false);

  const click = sanitizeRemoteInput({
    machine: 'workstation-a',
    displayId: 'DP-1',
    kind: 'click',
    x: 1.8,
    y: -0.4,
    button: 'right',
    count: 9,
  });
  assert.equal(click.ok, true);
  assert.equal(click.machine, 'workstation-a');
  assert.deepEqual(click.payload, {
    kind: 'click',
    displayId: 'DP-1',
    x: 1,
    y: 0,
    button: 'right',
    count: 3,
  });

  const key = sanitizeRemoteInput({
    machine: '__local__',
    kind: 'key',
    key: 'c',
    modifiers: ['ctrl', 'invalid', 'ctrl', 'shift'],
  });
  assert.equal(key.ok, true);
  assert.equal(key.machine, null);
  assert.deepEqual(key.payload.modifiers, ['ctrl', 'shift']);
});

test('Relay HTTP endpoints /api/remote-view/{info,frame,input} route to bridge', async () => {
  const calls = [];
  const bridge = {
    listMachines: async () => [{ name: null, label: 'local', status: 'ready' }],
    listTerminals: async () => [],
    getDori: async () => null,
    probeRemoteViewInfo: async (opts) => {
      calls.push(['info', opts]);
      return { ok: true, machine: opts.machine, platform: 'linux', displays: [{ id: '0', name: 'DP-1', width: 1920, height: 1080, x: 0, y: 0, primary: true }], captureBackend: 'grim', inputAvailable: true, inputBackend: 'wtype' };
    },
    captureRemoteViewFrame: async (opts) => {
      calls.push(['frame', opts]);
      const changed = opts.sinceHash !== 'abc123';
      return { ok: true, machine: opts.machine, changed, hash: 'abc123', mime: 'image/jpeg', width: 1280, height: 720, bytes: 12, displayId: opts.displayId || '0', ...(changed ? { dataBase64: 'AAAA' } : {}) };
    },
    sendRemoteViewInput: async (body) => {
      calls.push(['input', body]);
      if (body.kind === 'bad') return { ok: false, status: 400, error: 'invalid' };
      return { ok: true, status: 200, backend: 'wtype' };
    },
    setupRemoteView: async (body) => {
      calls.push(['setup', body]);
      return { ok: true, status: 200, action: body.action, consent: { screenShareEnabled: true, remoteControlEnabled: body.action === 'enable-control' } };
    },
  };

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-rv-relay-'));
  const server = await startServer({ host: '127.0.0.1', port: 0, bridge, dataDir, authToken: 'tok-rv', saasStore: false });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: 'Bearer tok-rv', 'content-type': 'application/json' };
  try {
    const rInfo = await fetch(`${base}/api/remote-view/info?machine=workstation-a`, { headers });
    assert.equal(rInfo.status, 200);
    const jInfo = await rInfo.json();
    assert.equal(jInfo.ok, true);
    assert.equal(jInfo.machine, 'workstation-a');

    const rFrame1 = await fetch(`${base}/api/remote-view/frame?machine=workstation-a&displayId=DP-1&maxWidth=960&quality=65`, { headers });
    assert.equal(rFrame1.status, 200);
    const jFrame1 = await rFrame1.json();
    assert.equal(jFrame1.changed, true);
    assert.equal(jFrame1.dataBase64, 'AAAA');

    const rFrame2 = await fetch(`${base}/api/remote-view/frame?machine=workstation-a&sinceHash=abc123`, { headers });
    const jFrame2 = await rFrame2.json();
    assert.equal(jFrame2.changed, false);
    assert.equal(jFrame2.dataBase64, undefined);

    const rInp = await fetch(`${base}/api/remote-view/input`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ machine: 'workstation-a', kind: 'click', x: 0.25, y: 0.75, button: 'left', count: 1 }),
    });
    assert.equal(rInp.status, 200);
    assert.equal((await rInp.json()).ok, true);

    const rBad = await fetch(`${base}/api/remote-view/input`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'bad' }),
    });
    assert.equal(rBad.status, 400);

    const rSetup = await fetch(`${base}/api/remote-view/setup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ machine: 'workstation-a', action: 'enable-share' }),
    });
    assert.equal(rSetup.status, 200);
    assert.equal((await rSetup.json()).consent.screenShareEnabled, true);

    const rSig = await fetch(`${base}/api/remote-view/signal`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sdp: 'v=0' }),
    });
    assert.equal(rSig.status, 501);
    const jSig = await rSig.json();
    assert.equal(jSig.code, 'webrtc_not_enabled');
    assert.deepEqual(jSig.supportedTransports, ['e2ee-frame-v1']);
    assert.equal(calls.length, 6);
  } finally {
    await new Promise((r) => server.close(r));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('createHcBridge enforces fail-closed consent, control_disabled, and Human Takeover pause', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-rv-consent-'));
  const consentPath = path.join(tmpDir, 'consent.json');
  const prev = process.env.GILD_REMOTE_CONSENT_FILE;
  process.env.GILD_REMOTE_CONSENT_FILE = consentPath;
  try {
    const bridge = createHcBridge();
    const info = await bridge.probeRemoteViewInfo({ machine: null, force: true });
    assert.equal(info.ok, true);
    assert.equal(info.state, 'consent_required');
    assert.equal(info.transport, 'e2ee-frame-v1');

    const deniedFrame = await bridge.captureRemoteViewFrame({ machine: null });
    assert.equal(deniedFrame.ok, false);
    assert.equal(deniedFrame.code, 'consent_required');
    assert.equal(deniedFrame.status, 403);

    await fs.writeFile(consentPath, JSON.stringify({ screenShareEnabled: true, remoteControlEnabled: false, notifyOnConnect: false }));
    const deniedInput = await bridge.sendRemoteViewInput({ machine: null, kind: 'key', key: 'escape' });
    assert.equal(deniedInput.ok, false);
    assert.equal(deniedInput.code, 'control_disabled');
    assert.equal(deniedInput.status, 403);

    await fs.writeFile(consentPath, JSON.stringify({ screenShareEnabled: true, remoteControlEnabled: true, notifyOnConnect: false }));
    const paused = await bridge.pauseRemoteView({ machine: null, seconds: 30, reason: 'human_takeover' });
    assert.equal(paused.ok, true);
    assert.equal(paused.takeoverPaused, true);

    const blockedInput = await bridge.sendRemoteViewInput({ machine: null, kind: 'key', key: 'escape' });
    assert.equal(blockedInput.ok, false);
    assert.equal(blockedInput.code, 'user_intervened');
    assert.equal(blockedInput.status, 423);

    const resumed = await bridge.pauseRemoteView({ machine: null, resume: true });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.takeoverPaused, false);

    const enabled = await bridge.setupRemoteView({ machine: null, action: 'enable-control' });
    assert.equal(enabled.ok, true);
    assert.equal(enabled.consent.screenShareEnabled, true);
    assert.equal(enabled.consent.remoteControlEnabled, true);
    assert.equal(typeof enabled.permissions, 'object');

    const disabled = await bridge.setupRemoteView({ machine: null, action: 'disable' });
    assert.equal(disabled.ok, true);
    assert.equal(disabled.consent.screenShareEnabled, false);
  } finally {
    if (prev === undefined) delete process.env.GILD_REMOTE_CONSENT_FILE;
    else process.env.GILD_REMOTE_CONSENT_FILE = prev;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Remote host installers ship Gild icons and copy all 4 probe modules', async () => {
  const base = path.resolve(import.meta.dirname, '../installers/remote-host');
  const pngStat = await fs.stat(path.join(base, 'assets/gild-remote-host-1024.png'));
  const icoStat = await fs.stat(path.join(base, 'assets/gild-remote-host.ico'));
  assert.ok(pngStat.size > 10_000);
  assert.ok(icoStat.size > 4_000);

  const macBuild = await fs.readFile(path.join(base, 'macos/build-gild-host-app.sh'), 'utf8');
  assert.ok(macBuild.includes('CFBundleIconFile'));
  assert.ok(macBuild.includes('GildHost.icns'));
  assert.ok(macBuild.includes('remote_view_consent.py'));

  const macSwift = await fs.readFile(path.join(base, 'macos/GildRemoteHost.swift'), 'utf8');
  assert.ok(macSwift.includes('host.sock'));
  assert.ok(macSwift.includes('makeStatusBarIcon'));

  const winInstall = await fs.readFile(path.join(base, 'windows/install-remote-host.ps1'), 'utf8');
  assert.ok(winInstall.includes('gild-remote-host.ico'));
  assert.ok(winInstall.includes('remote_view_consent.py'));

  const winTray = await fs.readFile(path.join(base, 'windows/gild-remote-tray.ps1'), 'utf8');
  assert.ok(winTray.includes('New-StatusTrayIcon'));
  assert.ok(winTray.includes('DestroyIcon'));
  assert.ok(winTray.includes('UTF8Encoding $false'));

  const consentPy = await fs.readFile(path.resolve(import.meta.dirname, '../probes/remote_view_consent.py'), 'utf8');
  assert.ok(consentPy.includes('utf-8-sig'));

  const linuxInstall = await fs.readFile(path.join(base, 'omarchy/install-remote-host.sh'), 'utf8');
  assert.ok(linuxInstall.includes('remote_view_consent.py'));
});
