import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  formatMediaShortDuration, formatMediaTime, formatStudioReviewDraft,
  isAudioArt, isModel3DArt, isVideoArt, mediaBadgeLabel, mediaKindOf,
} from '../mods/chat-layout/lib/media-kinds.js';
import { filterArtifactItems } from '../mods/chat-layout/lib/artifact-state.js';
import { handleSidebarArtifactKey, selectSidebarArtifactItem } from '../mods/chat-layout/lib/artifact-sidebar-nav.js';
import { ARTIFACT_KEY, FEED_ARTIFACT_KEY } from '../mods/chat-layout/lib/channels.js';
import { mediaPreviewLinks, previewLinks } from '../mods/chat-layout/lib/preview.js';
import { applyStudioReviewToComposer, parseStudioResult } from '../mods/chat-layout/lib/media-studio.js';
import { COMPOSER_INSERT_KEY } from '../mods/chat-layout/lib/channels.js';
import { consumeComposerInsert } from '../mods/chat-layout/lib/composer-insert.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('media-kinds classifies audio, video, 3d, image, html, and doc artifacts', () => {
  assert.equal(isAudioArt('/tmp/theme.mp3'), true);
  assert.equal(isAudioArt('/tmp/voice.wav'), true);
  assert.equal(isAudioArt('/tmp/track.flac'), true);
  assert.equal(isVideoArt('/tmp/anim.mp4'), true);
  assert.equal(isModel3DArt('/tmp/hero.glb'), true);
  assert.equal(isModel3DArt('/tmp/rig.fbx'), true);
  assert.equal(isModel3DArt('/tmp/avatar.vrm'), true);
  assert.equal(mediaKindOf('/tmp/song.ogg'), 'audio');
  assert.equal(mediaKindOf('/tmp/scene.obj'), 'model3d');
  assert.equal(mediaBadgeLabel('/tmp/song.m4a'), 'audio');
  assert.equal(mediaBadgeLabel('/tmp/hero.glb'), '3d');
  assert.equal(formatMediaTime(72.456), '01:12.456');
  assert.equal(formatMediaShortDuration(125), '2:05');

  const links = previewLinks('/tmp/a.mp3 /tmp/b.mp4 /tmp/c.glb /tmp/d.vrm');
  assert.deepEqual(links.map((x) => x.type), ['Audio', 'Video', '3D', '3D']);

  const filtered = filterArtifactItems([
    { name: 'bgm.mp3', path: '/tmp/bgm.mp3', kind: 'audio' },
    { name: 'rig.glb', path: '/tmp/rig.glb', kind: 'model3d' },
    { name: 'plan.md', path: '/tmp/plan.md', kind: 'markdown' },
  ], '리깅', 'all');
  assert.deepEqual(filtered.map((x) => x.name), ['rig.glb']);
});

test('formatStudioReviewDraft formats audio range, video keyframe, and 3D bone feedback cleanly', () => {
  const audioDraft = formatStudioReviewDraft('', {
    mode: 'audio', source: '/tmp/bgm.wav', rangeStart: 12.4, rangeEnd: 18.9,
    actionTag: '페이드 인/아웃', note: '드럼 들어오기 전 부드럽게 페이드', paths: ['/tmp/wave.png'],
  });
  assert.match(audioDraft, /\[Audio Edit Proposal\] \/tmp\/bgm\.wav \[00:12\.400 – 00:18\.900\] \(6\.50s\)/);
  assert.match(audioDraft, /Edit type: 페이드 인\/아웃/);
  assert.match(audioDraft, /Attached: waveform region snapshot\./);

  const rigDraft = formatStudioReviewDraft('', {
    mode: 'model3d', source: '/tmp/hero.glb', clip: 'Walk', rangeStart: 0.2, rangeEnd: 0.65,
    bone: { name: 'LeftShoulder', path: 'Hips > Spine > LeftShoulder', pos: '0.12, 1.40, 0.00', rot: '12.0°, -4.5°, 0.0°', verts: 248 },
    surfaceMode: 'X-Ray (Rig)', skeleton: true, actionTag: '리깅/웨이트', note: '어깨 꺾임 웨이트 완화',
    paths: ['/tmp/shot.png', '/tmp/shot.mask.png'],
  });
  assert.match(rigDraft, /\[3D Rig\/Mesh Review\] \/tmp\/hero\.glb · Clip: Walk \[00:00\.200 – 00:00\.650\]/);
  assert.match(rigDraft, /Bone: Hips > Spine > LeftShoulder \[pos\(0\.12, 1\.40, 0\.00\), rot\(12\.0°, -4\.5°, 0\.0°\), 248 verts\]/);
  assert.match(rigDraft, /Inspect: X-Ray \(Rig\) · skeleton:on · 리깅\/웨이트/);
  assert.match(rigDraft, /annotated 3D viewport \+ mask/);

  const vidDraft = formatStudioReviewDraft('prev', {
    mode: 'video', source: '/tmp/cut.mp4', rangeStart: 1.5, rangeEnd: 3.25, keyframe: '#4 (f45)',
    actionTag: '키프레임 모션', note: '속도 곡선 완화', paths: ['/tmp/f.png', '/tmp/f.mask.png'],
  });
  assert.match(vidDraft, /\[Video\/Animation Review\] \/tmp\/cut\.mp4 \[00:01\.500 – 00:03\.250\] \(1\.75s\) \(KF #4 \(f45\)\)/);
});

test('agy_swarm collect_artifacts discovers audio, video, and 3D model files with proper kinds', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-art-media-'));
  try {
    fs.writeFileSync(path.join(dir, 'theme.mp3'), Buffer.from('ID3demo'));
    fs.writeFileSync(path.join(dir, 'clip.mp4'), Buffer.from('mp4demo'));
    fs.writeFileSync(path.join(dir, 'char.glb'), Buffer.from('glTFdemo'));
    const out = execFileSync('python3', ['-B', '-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'mods/chat-layout/providers'))})
from agy_swarm import collect_artifacts
print(json.dumps(collect_artifacts(${JSON.stringify(dir)}, [], [])))
`], { encoding: 'utf8' });
    const items = JSON.parse(out);
    const byName = Object.fromEntries(items.map((x) => [x.name, x.kind]));
    assert.equal(byName['theme.mp3'], 'audio');
    assert.equal(byName['clip.mp4'], 'video');
    assert.equal(byName['char.glb'], 'model3d');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('agy_probe collect_quotas ignores future-poisoned cache ts and merges live statusline buckets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-quota-fix-'));
  try {
    fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
    const now = Math.floor(Date.now() / 1000);
    const cacheFile = path.join(dir, 'cache', 'agy-usage.json');
    fs.writeFileSync(cacheFile, JSON.stringify({
      ts: now + 2000000,
      quota: { 'gemini-weekly': { remaining_fraction: 0.84, reset_in_seconds: 500000 } },
    }));
    const oldTime = new Date((now - 7200) * 1000);
    fs.utimesSync(cacheFile, oldTime, oldTime);
    const slFile = path.join(dir, 'statusline-last.json');
    const sl = {
      ts: now - 10,
      quota: {
        'gemini-5h': { remaining_fraction: 0.90, reset_in_seconds: 1200 },
        'gemini-weekly': { remaining_fraction: 0.70, reset_in_seconds: 400000 },
      },
    };
    fs.writeFileSync(slFile, JSON.stringify(sl));
    const out = execFileSync('python3', ['-B', '-c', `
import json, sys, time
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'mods/chat-layout/providers'))})
from agy_probe import collect_quotas
print(json.dumps(collect_quotas(${JSON.stringify(dir)}, ${JSON.stringify(sl)}, time.time())))
`], { encoding: 'utf8' });
    const quotas = JSON.parse(out);
    const byLbl = Object.fromEntries(quotas.map((q) => [q.label, q.pct]));
    assert.equal(byLbl['G5h'], 90);
    assert.equal(byLbl['G7d'], 70);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('studio/server.py serves audio studio, byte-range 206 asset, auth guard, and saves submit result', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-studio-srv-'));
  const wavPath = path.join(dir, 'sample.wav');
  const appHome = path.join(dir, 'app');
  fs.mkdirSync(appHome, { recursive: true });
  execFileSync('python3', ['-B', '-c', `
import math, struct, wave
with wave.open(${JSON.stringify(wavPath)}, 'wb') as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000)
    frames = b''.join(struct.pack('<h', int(12000 * math.sin(2 * math.pi * 440 * i / 8000))) for i in range(4000))
    w.writeframes(frames)
`]);

  const srvScript = path.join(ROOT, 'mods/chat-layout/studio/server.py');
  const child = spawn('python3', ['-B', srvScript, '--file', wavPath, '--app-home', appHome, '--no-browser'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let info = null;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('studio startup timeout')), 6000);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        if (!info && stdout.includes('\n')) {
          info = JSON.parse(stdout.split('\n')[0]);
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('error', reject);
    });
    assert.equal(info.mode, 'audio');
    const badRes = await fetch(`http://127.0.0.1:${info.port}/?token=wrong`);
    assert.equal(badRes.status, 403);
    const pageRes = await fetch(info.url);
    assert.equal(pageRes.status, 200);
    const html = await pageRes.text();
    assert.match(html, /Audio Waveform Studio/);
    const rangeRes = await fetch(`http://127.0.0.1:${info.port}/asset`, { headers: { Range: 'bytes=0-43' } });
    assert.equal(rangeRes.status, 206);
    assert.equal((await rangeRes.arrayBuffer()).byteLength, 44);

    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const subRes = await fetch(`http://127.0.0.1:${info.port}/api/submit?token=${encodeURIComponent(info.token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ png: png1x1, rangeStart: 0.1, rangeEnd: 0.4, actionTag: '구간 컷/트림', note: '앞부분 정리' }),
    });
    assert.equal(subRes.status, 200);
    await new Promise((res) => child.on('exit', res));
    const parsed = parseStudioResult(stdout);
    assert.equal(parsed.mode, 'audio');
    assert.equal(parsed.rangeStart, 0.1);
    assert.equal(parsed.rangeEnd, 0.4);
    assert.equal(parsed.actionTag, '구간 컷/트림');
    assert.equal(parsed.paths.length, 1);
    assert.equal(fs.existsSync(parsed.paths[0]), true);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mediaPreviewLinks detects remote video/audio/3D links while sidebar single-click stays in sidebar and arrows navigate', () => {
  const remoteLinks = mediaPreviewLinks('Check /tmp/demo.mp4 and /tmp/song.wav and F:/rig.glb', 'remote-box');
  assert.deepEqual(remoteLinks.map((x) => [x.type, x.machine]), [
    ['Video', 'remote-box'],
    ['Audio', 'remote-box'],
    ['3D', 'remote-box'],
  ]);

  const sharedStore = new Map();
  const shared = (k) => sharedStore.get(k);
  const setShared = (k, v) => sharedStore.set(k, v);
  let focused = 0, openedMain = null;
  const view = {
    viewerZoom: 1,
    selectedBySession: new Map(),
    artifactSidebarFocus: { focus: () => { focused += 1; } },
    openArtifactViewer: (a) => { openedMain = a; },
    loadArtifact: () => {},
  };
  const items = [
    { name: 'a.mp4', path: '/tmp/a.mp4', kind: 'video' },
    { name: 'b.mp3', path: '/tmp/b.mp3', kind: 'audio' },
    { name: 'c.md', path: '/tmp/c.md', kind: 'markdown' },
  ];
  const cx = { notify: () => {}, stop_propagation: () => {} };

  selectSidebarArtifactItem({ view, item: items[0], listBundle: { address: 't1' }, listMachine: null, currentPath: '', nextCx: cx, openInMain: false, shared, setShared, run: () => {} });
  assert.equal(shared(ARTIFACT_KEY).path, '/tmp/a.mp4');
  assert.equal(shared(FEED_ARTIFACT_KEY), undefined);
  assert.equal(focused, 1);

  handleSidebarArtifactKey({
    ev: { key: 'down' }, view, filteredItems: items, currentPath: '/tmp/a.mp4', currentArt: items[0],
    rel: '', reviewSession: 't1', artMachine: null, listBundle: { address: 't1' }, listMachine: null,
    nextCx: cx, shared, setShared, run: () => {},
  });
  assert.equal(shared(ARTIFACT_KEY).path, '/tmp/b.mp3');
  assert.equal(shared(FEED_ARTIFACT_KEY), undefined);

  handleSidebarArtifactKey({
    ev: { key: 'enter' }, view, filteredItems: items, currentPath: '/tmp/b.mp3', currentArt: items[1],
    rel: '', reviewSession: 't1', artMachine: null, listBundle: { address: 't1' }, listMachine: null,
    nextCx: cx, shared, setShared, run: () => {},
  });
  assert.equal(openedMain.path, '/tmp/b.mp3');

  selectSidebarArtifactItem({ view, item: items[2], listBundle: { address: 't1' }, listMachine: null, currentPath: '/tmp/b.mp3', nextCx: cx, openInMain: true, shared, setShared, run: () => {} });
  assert.equal(shared(FEED_ARTIFACT_KEY).path, '/tmp/c.md');
});

test('applyStudioReviewToComposer queues multiple overlay reviews and enforces maxAttachments before consuming', () => {
  const store = new Map([['chat-layout.target', 't1']]);
  const shared = (k) => store.get(k);
  const setShared = (k, v) => store.set(k, v);
  const overlayView = {};
  const samplePhoto = path.join(os.tmpdir(), 'sample-photo.png');
  const revPng = path.join(os.tmpdir(), 'r.png');
  const revMask = path.join(os.tmpdir(), 'r.mask.png');
  const rev2Png = path.join(os.tmpdir(), 'r2.png');

  // Capacity exceeded at producer rejects cleanly and notifies instead of queueing invalid batch
  let warned = 0;
  const blocked = applyStudioReviewToComposer(
    overlayView,
    { mode: 'image', source: samplePhoto, note: 'too many', paths: [revPng, revMask] },
    't1',
    { notify: () => {} },
    { shared, setShared, targetKey: 'chat-layout.target', maxAttachments: 1, appendAttachments: () => {}, updateActiveDraft: () => {}, notify: () => { warned += 1; } },
  );
  assert.equal(blocked, false);
  assert.equal(warned, 1);

  // Two consecutive overlay submissions queue without overwriting each other!
  const ok1 = applyStudioReviewToComposer(
    overlayView,
    { mode: 'image', source: samplePhoto, actionTag: '영역 수정', note: '첫번째 수정', paths: [revPng, revMask] },
    't1',
    { notify: () => {} },
    { shared, setShared, targetKey: 'chat-layout.target', maxAttachments: 8, appendAttachments: () => {}, updateActiveDraft: () => {}, notify: () => {} },
  );
  const ok2 = applyStudioReviewToComposer(
    overlayView,
    { mode: 'image', source: samplePhoto, actionTag: '색감/조명', note: '두번째 수정', paths: [rev2Png] },
    't1',
    { notify: () => {} },
    { shared, setShared, targetKey: 'chat-layout.target', maxAttachments: 8, appendAttachments: () => {}, updateActiveDraft: () => {}, notify: () => {} },
  );
  assert.equal(ok1, true);
  assert.equal(ok2, true);
  assert.equal(Array.isArray(store.get(COMPOSER_INSERT_KEY)), true);
  assert.equal(store.get(COMPOSER_INSERT_KEY).length, 2);

  const attached = [];
  const taValues = [];
  const feedView = { lastAddr: 't1', draft: '', attachments: [], ta: { set_value: (v) => taValues.push(v) } };
  const consumed = consumeComposerInsert(feedView, { notify: () => {} }, { address: 't1' }, store.get(COMPOSER_INSERT_KEY), {
    sharedFn: shared,
    setSharedFn: setShared,
    updateDraftFn: (v, _a, next) => { v.draft = next; },
    appendAttachmentsFn: (v, paths) => { v.attachments.push(...paths); attached.push(...paths); },
    maxAttachments: 8,
  });
  assert.equal(consumed, true);
  assert.deepEqual(attached, [revPng, revMask, rev2Png]);
  assert.match(feedView.draft, /첫번째 수정/);
  assert.match(feedView.draft, /두번째 수정/);
  assert.equal(taValues.length, 2);
  assert.equal(store.get(COMPOSER_INSERT_KEY), null);
});

test('consumeComposerInsert preserves reentrantly queued requests, guards null view, and enforces strict lastAddr equality', async () => {
  const { emitComposerInsert } = await import('../mods/chat-layout/lib/composer-insert.js');
  const store = new Map();
  const shared = (k) => store.get(k);
  const setShared = (k, v) => store.set(k, v);

  // 1. Missing/null view must never throw
  emitComposerInsert(setShared, 't1', 'safe-check', { sharedFn: shared, now: 1000 });
  assert.equal(consumeComposerInsert(null, null, { address: 't1' }, shared(COMPOSER_INSERT_KEY), { sharedFn: shared, setSharedFn: setShared, now: 1001 }), false);

  // 2. Reentrant emitComposerInsert inside updateDraftFn MUST NOT be overwritten/lost
  let reentered = false;
  const deferCbs = [];
  const taWrites = [];
  const v = { lastAddr: 't1', draft: '', attachments: [], ta: { set_value: (x) => taWrites.push(x) } };
  const ok = consumeComposerInsert(v, { defer: (fn) => deferCbs.push(fn) }, { address: 't1' }, shared(COMPOSER_INSERT_KEY), {
    sharedFn: shared,
    setSharedFn: setShared,
    updateDraftFn: (vw, _a, next) => {
      vw.draft = next;
      if (!reentered) {
        reentered = true;
        emitComposerInsert(setShared, 't1', 'reentrant-item', { sharedFn: shared, now: 1002 });
      }
    },
    now: 1001,
  });
  assert.equal(ok, true);
  assert.equal(shared(COMPOSER_INSERT_KEY)?.text, 'reentrant-item', 'reentrantly queued request must survive consumeComposerInsert');

  // 3. Clearing v.lastAddr to empty string before cx.defer fires MUST abort ta.set_value
  v.lastAddr = '';
  for (const fn of deferCbs) fn({ notify: () => {} });
  assert.equal(taWrites.length, 0, 'cleared view.lastAddr must prevent deferred TextArea mutation');

  // 4. Nested synchronous consumeComposerInsert during batch [A, B, C] MUST NOT duplicate B or C!
  const nStore = new Map();
  const nShared = (k) => nStore.get(k);
  const nSetShared = (k, val) => nStore.set(k, val);
  emitComposerInsert(nSetShared, 't1', 'A', { sharedFn: nShared, now: 2000, attachments: ['a.png'] });
  emitComposerInsert(nSetShared, 't1', 'B', { sharedFn: nShared, now: 2000, attachments: ['b.png'] });
  emitComposerInsert(nSetShared, 't1', 'C', { sharedFn: nShared, now: 2000, attachments: ['c.png'] });
  const staleSnap = nShared(COMPOSER_INSERT_KEY);
  const nv = { lastAddr: 't1', draft: '', attachments: [], ta: { set_value: () => {} } };
  let nestedTriggered = false;
  consumeComposerInsert(nv, null, { address: 't1' }, staleSnap, {
    sharedFn: nShared,
    setSharedFn: nSetShared,
    appendAttachmentsFn: (vw, paths) => vw.attachments.push(...paths),
    updateDraftFn: (vw, _a, next) => {
      vw.draft = next;
      if (!nestedTriggered) {
        nestedTriggered = true;
        // Try both live queue AND stale snapshot reentrantly
        consumeComposerInsert(vw, null, { address: 't1' }, nShared(COMPOSER_INSERT_KEY), {
          sharedFn: nShared, setSharedFn: nSetShared,
          appendAttachmentsFn: (w, ps) => w.attachments.push(...ps),
          updateDraftFn: (w, _ad, nx) => { w.draft = nx; },
          now: 2001,
        });
        consumeComposerInsert(vw, null, { address: 't1' }, staleSnap, {
          sharedFn: nShared, setSharedFn: nSetShared,
          appendAttachmentsFn: (w, ps) => w.attachments.push(...ps),
          updateDraftFn: (w, _ad, nx) => { w.draft = nx; },
          now: 2001,
        });
      }
    },
    now: 2001,
  });
  assert.deepEqual(nv.attachments, ['a.png', 'b.png', 'c.png']);
  assert.equal(nv.draft.trim(), 'A B C');
  assert.equal(nShared(COMPOSER_INSERT_KEY), null);

  // 5. If entry #1 throws in updateDraftFn, entries #2 and #3 in the claimed batch MUST still apply!
  const tStore = new Map();
  const tShared = (k) => tStore.get(k);
  const tSetShared = (k, val) => tStore.set(k, val);
  emitComposerInsert(tSetShared, 't1', 'FIRST', { sharedFn: tShared, now: 3000 });
  emitComposerInsert(tSetShared, 't1', 'SECOND', { sharedFn: tShared, now: 3000 });
  emitComposerInsert(tSetShared, 't1', 'THIRD', { sharedFn: tShared, now: 3000 });
  const tv = { lastAddr: 't1', draft: '', attachments: [], ta: { set_value: () => {} } };
  let calls = 0;
  const okThrow = consumeComposerInsert(tv, null, { address: 't1' }, tShared(COMPOSER_INSERT_KEY), {
    sharedFn: tShared,
    setSharedFn: tSetShared,
    updateDraftFn: (vw, _a, next) => {
      calls += 1;
      if (calls === 1) throw new Error('boom on first');
      vw.draft = next;
    },
    now: 3001,
  });
  assert.equal(okThrow, true);
  assert.equal(tv.draft.trim(), 'SECOND THIRD');
  assert.equal(tShared(COMPOSER_INSERT_KEY), null);
});

test('studio server.py signals ctx.done even on BrokenPipeError during /api/close and /api/submit and shares 15s unopened deadline', () => {
  const studioDir = path.join(ROOT, 'mods/chat-layout/studio');
  const script = `
import io, json, sys, threading
sys.path.insert(0, ${JSON.stringify(studioDir)})
import server as studio_server

assert studio_server.UNOPENED_STARTUP_TIMEOUT_S == 15.0

class BrokenWriter(io.BytesIO):
    def write(self, b):
        raise BrokenPipeError("client disconnected")

for endpoint, body in [("/api/close", b""), ("/api/submit", json.dumps({"note": "hi"}).encode("utf-8"))]:
    ctx = {
        "file": "sample.png", "source": "sample.png", "mode": "image",
        "app_home": ${JSON.stringify(os.tmpdir())},
        "token": "tok123", "done": threading.Event(), "result": None,
        "opened": True, "status": None, "lock": threading.Lock(),
    }
    Handler = studio_server.build_handler(ctx)
    h = object.__new__(Handler)
    h.path = f"{endpoint}?token=tok123"
    h.headers = {"Content-Length": str(len(body))}
    h.rfile = io.BytesIO(body)
    h.wfile = BrokenWriter()
    h.request_version = "HTTP/1.1"
    h.requestline = f"POST {h.path} HTTP/1.1"
    h.client_address = ("127.0.0.1", 12345)
    h.send_response = lambda code: None
    h.send_header = lambda k, v: None
    h.end_headers = lambda: None
    try:
        h.do_POST()
    except BrokenPipeError:
        pass
    assert ctx["status"] is not None, f"{endpoint} should transition status"
    assert ctx["done"].is_set(), f"{endpoint} MUST set ctx['done'] even when response write raises BrokenPipeError"
print("OK")
`;
  const res = spawnSync('python3', ['-B', '-c', script], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /OK/);
});
