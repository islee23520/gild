import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  captureRemoteFrameToDisk,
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
  const readTextFile = (rel) => fs.readFile(path.join(ROOT, rel), 'utf8');
  const bundle = await loadRemoteViewBundle(readTextFile);
  assert.ok(bundle.includes('def _capture_frame'));
  assert.ok(bundle.includes('def apply_remote_input'));
  assert.ok(!bundle.includes('from remote_view_input import'));
  assert.ok(!bundle.includes('from remote_view_displays import'));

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
  assert.equal(seen.at(-1).opts.on, 'workstation-a');
});
