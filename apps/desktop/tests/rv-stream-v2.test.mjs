import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MSG,
  createAeadChannel,
  createStdioFraming,
  decodeJsonPayload,
  decodePacket,
  encodeJsonPacket,
  encodePacket,
  encodeStdioFrame,
} from '../mods/chat-layout/stream/rv-protocol.mjs';
import { CODE_TO_HID, codeToHid, isImeTriggerKey } from '../mods/chat-layout/stream/rv-keycodes.mjs';
import { createAnnexBSplitter } from '../mods/chat-layout/stream/rv-capture-pipe.mjs';
import { buildWinDdagrabArgs, buildWinGdigrabArgs } from '../mods/chat-layout/stream/rv-win-display.mjs';
import { mapGpuiKeyEventToRemoteInput } from '../mods/chat-layout/lib/remote-stream.js';

test('gild-rv-v1 protocol encodes/decodes binary packets, stdio framing, and AEAD replay protection', () => {
  const pkt = encodeJsonPacket(MSG.IME_STATE, { lang: 'ko', label: '한', backend: 'tis' }, { seq: 7 });
  const dec = decodePacket(pkt);
  assert.equal(dec.ver, 1);
  assert.equal(dec.type, MSG.IME_STATE);
  assert.equal(dec.seq, 7);
  assert.deepEqual(decodeJsonPayload(dec), { lang: 'ko', label: '한', backend: 'tis' });

  const got = [];
  const feed = createStdioFraming((b) => got.push(b));
  const wire = encodeStdioFrame(pkt);
  feed.push(wire.slice(0, 11));
  feed.push(wire.slice(11));
  assert.equal(got.length, 1);
  assert.equal(got[0].type, MSG.IME_STATE);
  assert.equal(got[0].seq, 7);
  assert.deepEqual(decodeJsonPayload(got[0]), { lang: 'ko', label: '한', backend: 'tis' });

  const secret = crypto.randomBytes(32);
  const c2h = createAeadChannel(secret, 1);
  const h2c = createAeadChannel(secret, 0);
  const enc = c2h.encrypt(pkt);
  const decAead = h2c.decrypt(enc);
  assert.deepEqual(decAead, pkt);
  assert.throws(() => h2c.decrypt(enc), /replay/i, 'duplicate seq must be rejected by replay window');
});

test('rv-keycodes maps physical HID codes and detects Han/Eng IME triggers', () => {
  assert.equal(CODE_TO_HID.KeyA, 0x04);
  assert.equal(codeToHid('HangulMode'), 0x90);
  assert.equal(codeToHid('AltRight'), 0xE6);
  assert.equal(isImeTriggerKey('HangulMode', 0), true);
  assert.equal(isImeTriggerKey('AltRight', 0), true);
  assert.equal(isImeTriggerKey('AltRight', 2), false);
  assert.deepEqual(mapGpuiKeyEventToRemoteInput({ key: 'HangulMode' }), { kind: 'ime-toggle' });
  assert.deepEqual(mapGpuiKeyEventToRemoteInput({ key: 'c', modifiers: { control: true } }), { kind: 'key', key: 'c', modifiers: ['ctrl'] });
});

test('createAnnexBSplitter caches SPS+PPS and prepends them to IDR keyframes', () => {
  const units = [];
  const splitter = createAnnexBSplitter((u) => units.push(u));
  const sps = Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x28]);
  const pps = Buffer.from([0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80]);
  const idr = Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x84, 0x21]);
  const delta = Buffer.from([0, 0, 0, 1, 0x41, 0x9a, 0x22, 0x11]);
  splitter.push(Buffer.concat([sps, pps, idr, delta]));
  splitter.flush();
  assert.ok(units.some((u) => u.isKey && u.data.includes(0x67) && u.data.includes(0x68) && u.data.includes(0x65)));
  assert.ok(units.some((u) => !u.isKey && u.data.includes(0x41)));
});

test('rv_ime.py enforces fail-closed consent on remote set/toggle', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-ime-test-'));
  const consentPath = path.join(dir, 'consent.json');
  try {
    fs.writeFileSync(consentPath, JSON.stringify({ screenShareEnabled: true, remoteControlEnabled: false }));
    const r = spawnSync('python3', ['-B', path.resolve(import.meta.dirname, '../../../services/relay/probes/rv_ime.py'), 'toggle'], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', GILD_REMOTE_CONSENT_FILE: consentPath },
    });
    const out = JSON.parse(String(r.stdout || '{}').trim());
    assert.equal(out.ok, false);
    assert.equal(out.code, 'control_disabled');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rv_win_display.py pick_best_display_mode matches viewport aspect ratio cleanly', () => {
  const py = [
    'import json, sys',
    'sys.path.insert(0, "apps/desktop/mods/chat-layout/providers")',
    'from rv_win_display import pick_best_display_mode',
    'modes = [',
    '  {"width": 800, "height": 600, "freq": 60, "bpp": 32},',
    '  {"width": 1600, "height": 1200, "freq": 60, "bpp": 32},',
    '  {"width": 1920, "height": 1080, "freq": 60, "bpp": 32},',
    '  {"width": 1920, "height": 1200, "freq": 60, "bpp": 32},',
    '  {"width": 1920, "height": 1440, "freq": 60, "bpp": 32},',
    '  {"width": 2560, "height": 1440, "freq": 99, "bpp": 32},',
    '  {"width": 3440, "height": 1440, "freq": 99, "bpp": 32},',
    ']',
    'print(json.dumps({',
    '  "m16_10": pick_best_display_mode(modes, 1440, 900),',
    '  "m16_9": pick_best_display_mode(modes, 1920, 1080),',
    '  "m4_3": pick_best_display_mode(modes, 1024, 768),',
    '  "m21_9": pick_best_display_mode(modes, 3440, 1440, 3440),',
    '  "tiny": pick_best_display_mode([{"width": 800, "height": 600, "freq": 60, "bpp": 32}], 800, 600),',
    '}))',
  ].join('\n');
  const r = spawnSync('python3', ['-B', '-c', py], {
    cwd: path.resolve(import.meta.dirname, '../../..'),
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  const res = JSON.parse(String(r.stdout || '{}').trim());
  assert.equal(res.m16_10.width, 1920);
  assert.equal(res.m16_10.height, 1200);
  assert.equal(res.m16_9.width, 1920);
  assert.equal(res.m16_9.height, 1080);
  assert.equal(res.m4_3.width, 1600);
  assert.equal(res.m4_3.height, 1200);
  assert.equal(res.m21_9.width, 3440);
  assert.equal(res.m21_9.height, 1440);
  assert.equal(res.tiny, null);
});

test('Windows capture builders produce ddagrab DXGI and gdigrab fallback args', () => {
  const encArgs = (enc, kbps) => ['-c:v', enc, '-b:v', `${kbps}k`];
  const dda = buildWinDdagrabArgs({ display: { index: 1, width: 3440, height: 1440 }, width: 1920, fps: 60, kbps: 14000, encoder: 'h264_nvenc', encArgs });
  assert.ok(dda.includes('lavfi'));
  assert.ok(dda.some((a) => a.includes('ddagrab=output_idx=1:framerate=60:draw_mouse=1')));
  assert.ok(dda.some((a) => a.includes('hwdownload,format=bgra,scale=min(1920\\,iw):-2:flags=lanczos,format=yuv420p')));
  assert.ok(dda.includes('h264_nvenc'));

  const gdi = buildWinGdigrabArgs({ display: { x: 0, y: 0, width: 1920, height: 1080 }, width: 1920, fps: 30, kbps: 8000, encoder: 'libx264', encArgs });
  assert.ok(gdi.includes('gdigrab'));
  assert.ok(gdi.includes('1920x1080'));
  assert.ok(gdi.includes('libx264'));
});

test('protocol exposes AUDIO_PCM and CLIPBOARD_SYNC and rv_display_fit lists local display modes', () => {
  assert.equal(MSG.AUDIO_PCM, 0x13);
  assert.equal(MSG.CLIPBOARD_SYNC, 0x50);
  if (process.platform === 'darwin') {
    const r = spawnSync('python3', ['-B', path.resolve(import.meta.dirname, '../mods/chat-layout/providers/rv_display_fit.py'), 'list', '0'], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(String(r.stdout || '{}').trim());
    assert.equal(out.ok, true);
    assert.equal(out.platform, 'darwin');
    assert.ok(out.current?.width > 0 && Array.isArray(out.modes) && out.modes.length > 0);
  }
});

test('rv_input.py synthesizes missing modifiers on win32 and linux without double-pressing held mods', () => {
  const py = [
    'import json, sys',
    'sys.path.insert(0, "apps/desktop/mods/chat-layout/providers")',
    'import rv_input as ri',
    'out = {}',
    'ri.PLAT = "win32"',
    'w = ri._InputWorker()',
    'win_log = []',
    'w._win_key = lambda hid, dn: (win_log.append((hid, dn)), True)[1]',
    'w.handle({"t": "key", "action": "down", "hid": 0x06, "mods": 0x01})',
    'w.handle({"t": "key", "action": "up", "hid": 0x06, "mods": 0x01})',
    'out["win_synth"] = win_log[:]',
    'win_log.clear()',
    'w.handle({"t": "key", "action": "down", "hid": 0xE0, "mods": 0x01})',
    'w.handle({"t": "key", "action": "down", "hid": 0x06, "mods": 0x01})',
    'w.handle({"t": "key", "action": "up", "hid": 0x06, "mods": 0x01})',
    'w.handle({"t": "key", "action": "up", "hid": 0xE0, "mods": 0x00})',
    'out["win_held"] = win_log[:]',
    'win_log.clear()',
    'w.handle({"t": "key", "action": "down", "hid": 0x06, "mods": 0x03})',
    'w.release_all()',
    'out["win_release_empty"] = (len(w.hids) == 0 and len(w._synth_mods) == 0)',
    'ri.PLAT = "linux"',
    'wl = ri._InputWorker()',
    'wl.env = {"YDOTOOL_SOCKET": "/tmp/fake.sock"}',
    'ri.shutil.which = lambda n: "/usr/bin/ydotool" if n == "ydotool" else None',
    'lin_log = []',
    'class R: returncode = 0',
    'wl._run = lambda cmd, timeout=2.0: (lin_log.append(cmd), R())[1]',
    'wl.handle({"t": "key", "action": "down", "hid": 0x06, "mods": 0x01})',
    'wl.handle({"t": "key", "action": "up", "hid": 0x06, "mods": 0x01})',
    'out["linux_synth"] = lin_log[:]',
    'print(json.dumps(out))',
  ].join('\n');
  const r = spawnSync('python3', ['-B', '-c', py], {
    cwd: path.resolve(import.meta.dirname, '../../..'),
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  const res = JSON.parse(String(r.stdout || '{}').trim());
  assert.deepEqual(res.win_synth, [[0xE0, true], [0x06, true], [0x06, false], [0xE0, false]]);
  assert.deepEqual(res.win_held, [[0xE0, true], [0x06, true], [0x06, false], [0xE0, false]]);
  assert.equal(res.win_release_empty, true);
  assert.deepEqual(res.linux_synth, [['ydotool', 'key', '29:1', '46:1'], ['ydotool', 'key', '46:0', '29:0']]);
});

test('rv_win_audio.py converts float32/mono PCM to 48kHz stereo s16le and rv-audio-pipe uses -ch_layout stereo', () => {
  const py = [
    'import array, json, sys',
    'sys.path.insert(0, "apps/desktop/mods/chat-layout/providers")',
    'from rv_win_audio import convert_pcm_to_s16le_48k_stereo',
    'f = array.array("f", [0.5, -0.5, 1.5, -1.5])',
    'b = convert_pcm_to_s16le_48k_stereo(f.tobytes(), 2, 48000, 2, 32, True)',
    's = array.array("h"); s.frombytes(b)',
    'm = array.array("f", [0.25] * 441)',
    'bm = convert_pcm_to_s16le_48k_stereo(m.tobytes(), 441, 44100, 1, 32, True)',
    'print(json.dumps({"stereo": list(s), "mono_resampled_frames": len(bm) // 4}))',
  ].join('\n');
  const r = spawnSync('python3', ['-B', '-c', py], {
    cwd: path.resolve(import.meta.dirname, '../../..'),
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  const res = JSON.parse(String(r.stdout || '{}').trim());
  assert.deepEqual(res.stereo, [16383, -16383, 32767, -32767]);
  assert.equal(res.mono_resampled_frames, 480);

  const pipeSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../mods/chat-layout/stream/rv-audio-pipe.mjs'), 'utf8');
  assert.ok(pipeSrc.includes("'-ch_layout', 'stereo'"), 'ffplay must use -ch_layout stereo for FFmpeg 7/8');
  assert.ok(pipeSrc.includes('rv_win_audio.py') && pipeSrc.includes('audio_stream'), 'rv-audio-pipe must wire Windows WASAPI and macOS host.sock ScreenCaptureKit capture');

  const dispSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../mods/chat-layout/stream/rv-win-display.mjs'), 'utf8');
  const hostSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../mods/chat-layout/stream/rv-host-server.mjs'), 'utf8');
  assert.ok(dispSrc.includes('export function wakeHostDisplay') && dispSrc.includes('/usr/bin/caffeinate'), 'rv-win-display must wake macOS display via caffeinate');
  assert.ok(hostSrc.includes('winDisp.wake()') && hostSrc.includes('winDisp.cleanup('), 'rv-host-server must wake display on start and cleanup on shutdown');
});
