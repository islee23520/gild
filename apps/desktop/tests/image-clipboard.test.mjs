import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildCopyImageCommand,
  copyImageFileToClipboard,
  resolveLocalImagePath,
} from '../mods/chat-layout/lib/image-clipboard.js';

test('resolveLocalImagePath prefers cached appHome rel over raw src and ignores remote http urls', () => {
  assert.equal(
    resolveLocalImagePath({ rel: 'data/chat-layout/media/a.png', src: 'https://example.com/a.png', appHome: '/home/u/.config/herdr-app/' }),
    '/home/u/.config/herdr-app/data/chat-layout/media/a.png',
  );
  assert.equal(
    resolveLocalImagePath({ rel: '', src: '/tmp/shot.png', appHome: '/home/u/.config/herdr-app' }),
    '/tmp/shot.png',
  );
  assert.equal(
    resolveLocalImagePath({ rel: '', src: 'https://example.com/a.png', appHome: '/home/u/.config/herdr-app' }),
    '',
  );
});

test('buildCopyImageCommand produces platform-specific clipboard commands for linux, darwin, and win32', () => {
  const linux = buildCopyImageCommand('linux', '/tmp/a.png');
  assert.equal(linux.bin, 'sh');
  assert.match(linux.args[1], /wl-copy/);
  assert.match(linux.args[1], /xclip/);
  assert.equal(linux.args[3], '/tmp/a.png');

  const mac = buildCopyImageCommand('darwin', '/Users/u/a.jpg');
  assert.equal(mac.bin, 'sh');
  assert.match(mac.args[1], /osascript/);
  assert.match(mac.args[1], /sips/);

  const win = buildCopyImageCommand('win32', 'C:/Users/u/a.png');
  assert.equal(win.bin, 'powershell.exe');
  assert.ok(win.args.includes('-Sta'));
  assert.ok(win.args.includes('C:\\Users\\u\\a.png'));
});

test('copyImageFileToClipboard reports missing tool, missing file, and success cleanly', async () => {
  const tmp = path.join(os.tmpdir(), `gild-img-clip-${Date.now()}.png`);
  await fs.writeFile(tmp, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  try {
    const ok = await copyImageFileToClipboard(tmp, { platform: 'linux', exec: async () => ({ code: 0, stdout: '', stderr: '' }) });
    assert.equal(ok.ok, true);

    const noTool = await copyImageFileToClipboard(tmp, { platform: 'linux', exec: async () => ({ code: 2, stdout: '', stderr: '' }) });
    assert.equal(noTool.ok, false);
    assert.match(noTool.reason, /wl-copy/);

    const missing = await copyImageFileToClipboard(tmp, { platform: 'linux', exec: async () => ({ code: 3, stdout: '', stderr: '' }) });
    assert.equal(missing.ok, false);
    assert.match(missing.reason, /찾을 수 없습니다/);
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
});
