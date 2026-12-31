import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  captureRemoteFrameToDisk,
  cleanupRemoteFiles,
  computeContainRect,
  loadRemoteViewBundle,
  mapCanvasPointToNorm,
  remoteFrameRelPath,
  sendRemoteInput,
} from '../mods/chat-layout/lib/remote-view.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('computeContainRect preserves aspect ratio inside canvas', () => {
  const wide = computeContainRect(1000, 600, 1600, 800);
  assert.deepEqual(wide, { x: 0, y: 50, w: 1000, h: 500 });

  const tall = computeContainRect(1000, 600, 800, 1200);
  assert.deepEqual(tall, { x: 300, y: 0, w: 400, h: 600 });
});

test('mapCanvasPointToNorm maps inside image rect and rejects margins', () => {
  const rect = { x: 100, y: 50, w: 800, h: 400 };
  assert.equal(mapCanvasPointToNorm(50, 100, rect), null);
  assert.equal(mapCanvasPointToNorm(950, 100, rect), null);
  const mid = mapCanvasPointToNorm(500, 250, rect);
  assert.deepEqual(mid, { x: 0.5, y: 0.5 });
  const tl = mapCanvasPointToNorm(100, 50, rect);
  assert.deepEqual(tl, { x: 0, y: 0 });
});

test('remoteFrameRelPath produces unique paths per machine and seq', () => {
  const a1 = remoteFrameRelPath(null, 1);
  const a2 = remoteFrameRelPath(null, 2);
  const b1 = remoteFrameRelPath('workstation-a', 1);
  assert.notEqual(a1, a2);
  assert.notEqual(a1, b1);
  assert.ok(a1.endsWith('_1.jpg'));
});

test('loadRemoteViewBundle strips local imports and capture/input invoke exec cleanly', async () => {
  const absRead = (p) => {
    assert.ok(path.isAbsolute(p), `expected absolute path, got ${p}`);
    return fs.readFile(p, 'utf8');
  };
  const bundle = await loadRemoteViewBundle(absRead, ROOT);
  assert.ok(bundle.includes('def _capture_frame'));
  assert.ok(bundle.includes('def apply_remote_input'));
  assert.ok(bundle.includes('def host_ipc'));
  assert.ok(!bundle.includes('from remote_view_input import'));
  assert.ok(!bundle.includes('from remote_view_displays import'));
  const readTextFile = absRead;

  const seen = [];
  const fakeExec = async (cmd, args, opts) => {
    seen.push({ cmd, args, opts });
    if (args.includes('frame')) {
      return { code: 0, stdout: JSON.stringify({ ok: true, changed: true, hash: 'h1', width: 1280, height: 800, latencyMs: 42 }) };
    }
    if (args.includes('input')) {
      return { code: 0, stdout: JSON.stringify({ ok: true, backend: 'wtype' }) };
    }
    return { code: 0, stdout: JSON.stringify({ ok: true, changed: false, hash: 'h1', width: 1280, height: 800 }) };
  };
  const fakeFs = { mkdir: async () => {}, writeFile: async () => {} };

  const localRes = await captureRemoteFrameToDisk({
    exec: fakeExec,
    fs: fakeFs,
    readTextFile,
    appHomePath: '/tmp/gild-test-home',
    machine: null,
    seq: 3,
  });
  assert.equal(localRes.ok, true);
  assert.equal(localRes.changed, true);
  assert.ok(localRes.rel.endsWith('_3.jpg'));
  assert.ok(seen[0].args.some((a) => String(a).endsWith('bundle.py')));

  const remoteUnchanged = await captureRemoteFrameToDisk({
    exec: fakeExec,
    fs: fakeFs,
    readTextFile,
    appHomePath: '/tmp/gild-test-home',
    machine: 'workstation-a',
    sinceHash: 'h1',
    seq: 4,
  });
  assert.equal(remoteUnchanged.ok, true);
  assert.equal(remoteUnchanged.changed, false);
  assert.equal(remoteUnchanged.rel, '');

  const inp = await sendRemoteInput({
    exec: fakeExec,
    readTextFile,
    appHomePath: '/tmp/gild-test-home',
    machine: 'workstation-a',
    payload: { kind: 'key', key: 'escape' },
  });
  assert.equal(inp.ok, true);
  assert.ok(seen.at(-1).args.includes('workstation-a'), 'sendRemoteInput must forward target machine to hc runner');

  const unlinked = [];
  await cleanupRemoteFiles({ unlink: async (f) => unlinked.push(f) }, ['/tmp/a.jpg', '/tmp/b.jpg']);
  assert.deepEqual(unlinked, ['/tmp/a.jpg', '/tmp/b.jpg']);
});

test('main-panel remote-view defers InputState.new and supports fullscreen sidebar toggle/restore', async () => {
  const fmp = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/feed-main-panel.js'), 'utf8');
  const rvUi = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/remote-view.js'), 'utf8');
  const rvBar = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/remote-view-bar.js'), 'utf8');
  const shell = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/side-panel-drop.js'), 'utf8');
  assert.ok(fmp.includes('fromRender: true'), 'renderFeedMainPanel must pass fromRender: true to initRemoteView');
  assert.ok(fmp.includes('setMainPanelFullscreen'), 'feed-main-panel must expose fullscreen toggle');
  assert.ok(fmp.includes("run('layout.hide', { id: 'sidebar' })"));
  assert.ok(fmp.includes("run('layout.hide', { id: 'artifact-pane' })"));
  assert.ok(rvUi.includes('if (fromRender)'), 'initRemoteView must defer side effects when called from render()');
  assert.ok(rvUi.includes('cx.timer.after(0, startLive)'), 'initRemoteView must schedule InputState.new on timer tick');
  assert.ok(rvBar.includes("'rv-full'"), 'remote-view-bar must render fullscreen toggle button in main panel');
  assert.ok(!rvBar.includes("'rv-ultra'"), 'remote-view-bar must not launch separate Chromium window');
  assert.ok(rvBar.includes("'rv-ime'"), 'remote-view-bar must render target IME toggle pill');
  assert.ok(shell.includes('_mainPanelFull'), 'renderFeedRootShell must hide feed chrome when fullscreen');
});

test('top bar quick remote-view picker excludes local self-preview and opens directly in main panel', async () => {
  const topbar = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/topbar.js'), 'utf8');
  const btn = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/topbar-remote-btn.js'), 'utf8');
  const machinesPage = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/machines-page.js'), 'utf8');
  const sidebarMachines = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/sidebar-machines.js'), 'utf8');
  const fmp = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/feed-main-panel.js'), 'utf8');
  assert.ok(topbar.includes('renderTopRemoteBtn'), 'topbar must render quick remote-view button');
  assert.ok(topbar.includes("view.switcherTab === 'remote'"), 'renderSwitcher must dispatch remote picker tab');
  assert.ok(btn.includes('top-remote-view-btn'), 'topbar-remote-btn must expose stable button id');
  assert.ok(btn.includes('openMainRemoteView'), 'picker rows must open remote view in main panel');
  assert.ok(!btn.includes('launchUltraRemoteView'), 'picker must not launch separate Chromium pop-out window');
  assert.ok(!btn.includes('로컬 화면 (이 머신)'), 'picker must exclude local machine self-preview');
  assert.ok(machinesPage.includes('healthy && !row.isSelf'), 'machines-page must hide remote-view on local self row');
  assert.ok(sidebarMachines.includes('Boolean(mg.name)'), 'sidebar-machines must hide remote-view icon on local machine');
  assert.ok(fmp.includes("m === '__local__'"), 'openMainRemoteView must guard against local self-preview');
});

test('main-panel direct stream maps GPUI keys to HID/text/IME and ships Windows keep-alive service', async () => {
  const rvUi = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/remote-view.js'), 'utf8');
  const rvGate = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/remote-view-gate.js'), 'utf8');
  const daemon = await fs.readFile(path.join(ROOT, 'mods/chat-layout/stream/rv-main-daemon.mjs'), 'utf8');
  const winSvc = await fs.readFile(path.resolve(ROOT, '../../services/relay/installers/remote-host/windows/install-remote-service.ps1'), 'utf8');
  assert.ok(rvUi.includes('startMainStreamSession'), 'remote-view.js must launch direct main-panel stream');
  assert.ok(rvUi.includes('on_mouse_move') && rvUi.includes('on_mouse_up'), 'remote-view.js must support live mouse move and drag release');
  assert.ok(rvUi.includes('on_key_up'), 'remote-view.js must forward key-up events');
  assert.ok(rvGate.includes('install-win-service'), 'Windows gate card must offer 1-click service installation');
  assert.ok(daemon.includes('createFrameDecoder') && daemon.includes('connectDirectHost'), 'rv-main-daemon must decode direct E2EE stream');
  assert.ok(winSvc.includes('GildRemoteHostService') && winSvc.includes('tscon.exe'), 'Windows service installer must configure SYSTEM console attach');
});

test('resolveMacOsPermProfile auto-detects macOS 12/14/15/26/27 menus, nextScope, and recovery tips', async () => {
  const { resolveMacOsPermProfile } = await import('../mods/chat-layout/lib/macos-perm-profile.js');
  const m12 = resolveMacOsPermProfile({ macosVersion: '12.7.6', macosMajor: 12, screenRecording: false, accessibility: true, inputMonitoring: true });
  assert.equal(m12.codename, 'Monterey');
  assert.match(m12.settingsRoot, /시스템 환경설정/);
  assert.equal(m12.items.length, 3);
  assert.equal(m12.items[0].label, '화면 기록');
  assert.equal(m12.nextScope, 'screen');
  assert.equal(m12.recoveryNote, '');

  const m14 = resolveMacOsPermProfile({ macosVersion: '14.6.1', macosMajor: 14, screenRecording: true, accessibility: false, inputMonitoring: true });
  assert.equal(m14.codename, 'Sonoma');
  assert.match(m14.settingsRoot, /시스템 설정/);
  assert.equal(m14.items.length, 3);
  assert.equal(m14.nextScope, 'accessibility');

  const m15 = resolveMacOsPermProfile({ macosVersion: '15.8.3', macosMajor: 15, screenRecording: true, accessibility: true, postEvent: true, inputMonitoring: false });
  assert.equal(m15.codename, 'Sequoia');
  assert.equal(m15.items.length, 5);
  assert.equal(m15.items[0].label, '화면 및 시스템 오디오 기록');
  assert.deepEqual(m15.items.map((i) => i.id), ['screen', 'accessibility', 'input-monitoring', 'remote-desktop', 'local-network']);
  assert.equal(m15.nextScope, 'input-monitoring');
  assert.match(m15.recoveryNote, /Sequoia/);

  const m26 = resolveMacOsPermProfile({ macosVersion: '26.6.0', macosMajor: 26, screenRecording: true, accessibility: true, postEvent: true, inputMonitoring: true });
  assert.equal(m26.codename, 'Tahoe');
  assert.equal(m26.allCoreGranted, true);
  assert.equal(m26.nextScope, 'remote-desktop');
  assert.match(m26.recoveryNote, /GildHost\.app/);

  const m27 = resolveMacOsPermProfile({ macosVersion: '27.0.1', macosMajor: 27, screenRecording: true, accessibility: false, postEvent: false, inputMonitoring: false });
  assert.equal(m27.headerLabel, 'macOS 27.0.1');
  assert.equal(m27.items.length, 5);
  assert.equal(m27.nextScope, 'accessibility');
  assert.match(m27.guideText, /손쉬운 사용/);
});

test('remote-view eliminates GPUI/WebCodecs flicker, auto-hides HUD, and wires viewport-fit/clipboard/audio', async () => {
  const rvUi = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/remote-view.js'), 'utf8');
  const rvBar = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/remote-view-bar.js'), 'utf8');
  const mainStream = await fs.readFile(path.join(ROOT, 'mods/chat-layout/lib/remote-main-stream.js'), 'utf8');
  const frameDec = await fs.readFile(path.join(ROOT, 'mods/chat-layout/stream/rv-frame-decoder.mjs'), 'utf8');
  const capPipe = await fs.readFile(path.join(ROOT, 'mods/chat-layout/stream/rv-capture-pipe.mjs'), 'utf8');
  const webDec = await fs.readFile(path.join(ROOT, 'mods/chat-layout/stream/viewer/viewer-decoder.js'), 'utf8');
  const webIn = await fs.readFile(path.join(ROOT, 'mods/chat-layout/stream/viewer/viewer-input.js'), 'utf8');
  const webHtml = await fs.readFile(path.join(ROOT, 'mods/chat-layout/stream/viewer/viewer.html'), 'utf8');
  const webApp = await fs.readFile(path.join(ROOT, 'mods/chat-layout/stream/viewer/viewer-app.js'), 'utf8');

  assert.ok(rvUi.includes('rvAnchorFrame') && rvUi.includes('rvRecentFrames'), 'GPUI remote-view must render keyed aged anchor + recent frames');
  assert.ok(rvUi.includes('rvOutFps: 60'), 'Main panel remote-view must default to 60fps');
  assert.ok(rvUi.includes('rvFsHudShow'), 'Fullscreen HUD must hide unless cursor hits top edge');
  assert.ok(mainStream.includes('pushRemoteFrameState'), 'remote-main-stream must maintain aged anchor frame state');
  assert.ok(frameDec.includes("'-threads', '1'") && frameDec.includes("'-flush_packets', '1'") && frameDec.includes('1500') && frameDec.includes('Math.min(60,'), 'rv-frame-decoder must use single-thread immediate flush, 60fps ceiling, and 1500ms retention');
  assert.ok(capPipe.includes('deltasSinceKey === 0'), 'rv-capture-pipe must not re-emit stale mid-GOP keyframes');
  assert.ok(!webDec.includes('desynchronized: true') && webDec.includes('MAX_DECODE_QUEUE = 6'), 'viewer-decoder must stay compositor-synced with relaxed queue');
  assert.ok(webIn.includes('ctrlSpace: true, shiftSpace: true'), 'viewer-input must intercept Ctrl+Space/Shift+Space IME triggers');
  assert.ok(webApp.includes('e.clientY <= 8') && webApp.includes("st.hostOs === 'darwin'"), 'viewer-app must auto-hide HUD and restrict Mac perm bar to darwin');
  assert.ok(rvBar.includes("'rv-fit'") && rvBar.includes("'rv-audio'") && rvBar.includes("'rv-keylock'"), 'remote-view-bar must expose viewport-fit, audio, and key-lock pills');
  assert.ok(rvUi.includes('rvKeyLock') && rvUi.includes('isSpaceSwitchKey'), 'remote-view must support key lock while keeping space switching unlocked');
  assert.ok(webHtml.includes('id="fit-btn"') && webApp.includes('Boolean(!cfg.mobile && !cfg.isLocal)'), 'viewer must default viewport-fit ON for desktop remote hosts and OFF on mobile');

  const { isSpaceSwitchKey, pushRemoteFrameState } = await import('../mods/chat-layout/lib/remote-main-stream.js');
  const v = {};
  pushRemoteFrameState(v, 'f1.jpg', 1000);
  pushRemoteFrameState(v, 'f2.jpg', 1020);
  pushRemoteFrameState(v, 'f3.jpg', 1040);
  assert.equal(v.rvAnchorFrame.rel, 'f1.jpg', 'anchor must stay pinned to decoded frame while fresh frames arrive <300ms');
  pushRemoteFrameState(v, 'f4.jpg', 1350);
  assert.equal(v.rvAnchorFrame.rel, 'f3.jpg', 'anchor promotes only once a frame is >=300ms old');
  assert.equal(isSpaceSwitchKey({ key: '1', modifiers: { control: true } }), true);
  assert.equal(isSpaceSwitchKey({ key: '9', modifiers: { control: true } }), true);
  assert.equal(isSpaceSwitchKey({ key: 'up', modifiers: { control: true, shift: true } }), true);
  assert.equal(isSpaceSwitchKey({ key: 'pagedown', modifiers: { control: true, shift: true } }), true);
  assert.equal(isSpaceSwitchKey({ key: '1', modifiers: { alt: true } }), false);
  assert.equal(isSpaceSwitchKey({ key: 'tab', modifiers: { control: true } }), false);
  assert.equal(isSpaceSwitchKey({ key: 'c', modifiers: { control: true } }), false);
  assert.equal(isSpaceSwitchKey({ key: 'escape', modifiers: {} }), false);
});

test('remote key-lock swaps Cmd/Ctrl, diffs modifiers, and preserves space switching', async () => {
  const { mapGpuiKeyToStreamEvent, mapGpuiWheelDelta } = await import('../mods/chat-layout/lib/remote-main-stream.js');
  const { RV_INTERCEPT_CHORDS, diffModifierEvents, swapViewerMods } = await import('../mods/chat-layout/lib/remote-keylock.js');

  assert.deepEqual(mapGpuiWheelDelta({ delta: { x: 0, y: -20 } }), { dx: 0, dy: 3 });
  assert.deepEqual(mapGpuiWheelDelta({ delta: { x: 0, y: 20 } }), { dx: 0, dy: -3 });
  assert.deepEqual(mapGpuiWheelDelta({ delta: { x: -10, y: 0 } }), { dx: 2, dy: 0 });

  assert.equal(swapViewerMods(2, true), 8);
  assert.equal(swapViewerMods(8, true), 2);
  assert.equal(swapViewerMods(3, true), 9);
  assert.equal(swapViewerMods(2, false), 2);

  assert.deepEqual(mapGpuiKeyToStreamEvent({ key: 'c', modifiers: { control: true } }, true, { swapCmdCtrl: false }), { t: 'key', action: 'down', hid: 0x06, mods: 2 });
  assert.deepEqual(mapGpuiKeyToStreamEvent({ key: 'c', modifiers: { control: true } }, true, { swapCmdCtrl: true }), { t: 'key', action: 'down', hid: 0x06, mods: 8 });
  assert.deepEqual(mapGpuiKeyToStreamEvent({ key: 'v', modifiers: { platform: true } }, true, { swapCmdCtrl: true }), { t: 'key', action: 'down', hid: 0x19, mods: 2 });

  const d1 = diffModifierEvents({}, { control: true });
  assert.deepEqual(d1.events, [{ t: 'key', action: 'down', hid: 0xE0, mods: 2 }]);
  const d2 = diffModifierEvents(d1.next, { control: false });
  assert.deepEqual(d2.events, [{ t: 'key', action: 'up', hid: 0xE0, mods: 0 }]);
  const d3 = diffModifierEvents({}, { control: true }, { swapCmdCtrl: true });
  assert.deepEqual(d3.events, [{ t: 'key', action: 'down', hid: 0xE3, mods: 8 }]);

  const chords = new Set(RV_INTERCEPT_CHORDS.map(([k]) => k));
  for (const keep of ['ctrl-1', 'ctrl-2', 'ctrl-9', 'ctrl-shift-up', 'ctrl-shift-down', 'ctrl-shift-pageup', 'ctrl-shift-pagedown']) {
    assert.equal(chords.has(keep), false, `space switch chord ${keep} must remain unlocked`);
  }
  for (const intercept of ['ctrl-shift-t', 'ctrl-tab', 'alt-1', 'cmd-c']) {
    assert.equal(chords.has(intercept), true, `conflicting chord ${intercept} must be intercepted under key lock`);
  }
});

test('machines-page omits external screen-sharing button and viewer-decoder builds AVCC for Safari/WKWebView', async () => {
  const machinesPage = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/machines-page.js'), 'utf8');
  assert.ok(!machinesPage.includes('mc-nat-') && !machinesPage.includes('launchNativeRemote'), 'machines-page must not render external screen-sharing/RDP button');

  const { annexBToAvcc, buildAvcC, splitAnnexB } = await import('../mods/chat-layout/stream/viewer/viewer-decoder.js');
  const sample = new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x28, 0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80, 0, 0, 0, 1, 0x65, 0x88, 0x84]);
  const nalus = splitAnnexB(sample);
  assert.equal(nalus.length, 3);
  const avcC = buildAvcC(nalus[0], nalus[1]);
  assert.equal(avcC[0], 1);
  assert.equal(avcC[1], 0x42);
  assert.equal(avcC[3], 0x28);
  const avccChunk = annexBToAvcc(nalus);
  assert.deepEqual([...avccChunk], [0, 0, 0, 3, 0x65, 0x88, 0x84]);
});

test('mobile remote viewer defaults to trackpad, supports pinch zoom, and renders visible input bar', async () => {
  const { createViewportZoom } = await import('../mods/chat-layout/stream/viewer/viewer-zoom.js');
  const z = createViewportZoom({ minScale: 1, maxScale: 4 });
  assert.equal(z.toCssTransform(), '');
  const s2 = z.zoomAt(2, 200, 100, 400, 800);
  assert.equal(s2.scale, 2);
  assert.equal(s2.panX, -200);
  assert.equal(s2.panY, -100);
  assert.match(z.toCssTransform(), /scale\(2\.000\)/);
  const clamped = z.panBy(500, 500, 400, 800);
  assert.equal(clamped.panX, 0);
  assert.equal(clamped.panY, 0);
  assert.equal(z.ensurePointVisible(390, 790, 400, 800, 48), true);
  const snapped = z.zoomAt(1.02, 200, 100, 400, 800);
  assert.equal(snapped.scale, 1);
  assert.equal(z.toCssTransform(), '');

  const inpSrc = await fs.readFile(path.join(ROOT, 'mods/chat-layout/stream/viewer/viewer-input.js'), 'utf8');
  const touchSrc = await fs.readFile(path.join(ROOT, 'mods/chat-layout/stream/viewer/viewer-touch.js'), 'utf8');
  const htmlSrc = await fs.readFile(path.join(ROOT, 'mods/chat-layout/stream/viewer/viewer.html'), 'utf8');
  assert.ok(inpSrc.includes("e.pointerType === 'touch'"), 'viewer-input must ignore touch pointers so viewer-touch owns trackpad/pinch');
  assert.ok(touchSrc.includes('createViewportZoom') && touchSrc.includes("'trackpad'"), 'viewer-touch must wire pinch zoom and default to trackpad');
  assert.ok(htmlSrc.includes('id="mobile-input-bar"') && htmlSrc.includes('id="mobile-send"') && htmlSrc.includes('font-size: 16px'), 'viewer.html must render visible mobile input drawer with 16px input');
});
