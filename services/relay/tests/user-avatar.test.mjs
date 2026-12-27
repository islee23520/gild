import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRouter } from '../server/routes.mjs';

const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf00000201010018dd8d020000000049454e44ae426082',
  'hex',
);
const VALID_JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const VALID_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBP'), Buffer.from('VP8 01234567')]);

test('/api/user-avatar enforces auth, uploads/replaces PNG/JPEG/WEBP, rejects invalid/oversize, supports tickets, and deletes cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-user-avatar-'));
  const bridge = {
    listMachines: async () => [],
    listTerminals: async () => [],
    getDori: async () => ({ detected: false }),
  };
  const router = createRouter({ bridge, dataDir: tmp, authToken: 'tok-avatar' });
  const server = http.createServer((req, res) => router(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hdrs = { Authorization: 'Bearer tok-avatar', 'Content-Type': 'application/json' };

  try {
    // 1. Unauthenticated requests -> 401
    assert.equal((await fetch(`${base}/api/user-avatar/meta`)).status, 401);
    assert.equal((await fetch(`${base}/api/user-avatar`)).status, 401);
    assert.equal((await fetch(`${base}/api/user-avatar`, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await fetch(`${base}/api/user-avatar`, { method: 'DELETE' })).status, 401);

    // 2. Initial state -> hasCustom: false, GET image -> 404
    const meta0Res = await fetch(`${base}/api/user-avatar/meta`, { headers: hdrs });
    assert.equal(meta0Res.status, 200);
    const meta0 = await meta0Res.json();
    assert.equal(meta0.ok, true);
    assert.equal(meta0.hasCustom, false);
    assert.equal(meta0.version, 0);

    const img0Res = await fetch(`${base}/api/user-avatar`, { headers: hdrs });
    assert.equal(img0Res.status, 404);

    // 3. Valid PNG upload (with data URL prefix) -> 200, GET returns exact binary + meta hasCustom: true
    const upPngRes = await fetch(`${base}/api/user-avatar`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ dataBase64: `data:image/png;base64,${VALID_PNG.toString('base64')}` }),
    });
    assert.equal(upPngRes.status, 200);
    const upPng = await upPngRes.json();
    assert.equal(upPng.ok, true);
    assert.equal(upPng.mime, 'image/png');
    assert.ok(upPng.version > 0);
    assert.match(String(upPng.sha256), /^[a-f0-9]{64}$/);

    const meta1 = await (await fetch(`${base}/api/user-avatar/meta`, { headers: hdrs })).json();
    assert.equal(meta1.hasCustom, true);
    assert.equal(meta1.version, upPng.version);

    const img1Res = await fetch(`${base}/api/user-avatar`, { headers: hdrs });
    assert.equal(img1Res.status, 200);
    assert.equal(img1Res.headers.get('content-type'), 'image/png');
    assert.equal(img1Res.headers.get('cache-control'), 'private, max-age=300');
    const img1Buf = Buffer.from(await img1Res.arrayBuffer());
    assert.deepEqual(img1Buf, VALID_PNG);

    // 4. Ticket query auth works for /api/user-avatar
    const ticketRes = await (await fetch(`${base}/api/auth/ticket`, { method: 'POST', headers: hdrs, body: '{}' })).json();
    assert.ok(ticketRes.ticket);
    const imgTktRes = await fetch(`${base}/api/user-avatar?ticket=${encodeURIComponent(ticketRes.ticket)}`);
    assert.equal(imgTktRes.status, 200);
    assert.deepEqual(Buffer.from(await imgTktRes.arrayBuffer()), VALID_PNG);

    // 5. Replace PNG with JPEG via imageBase64 key; previous .png is cleaned up
    const upJpgRes = await fetch(`${base}/api/user-avatar`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ imageBase64: VALID_JPEG.toString('base64') }),
    });
    assert.equal(upJpgRes.status, 200);
    const upJpg = await upJpgRes.json();
    assert.equal(upJpg.mime, 'image/jpeg');
    assert.ok(upJpg.version > upPng.version);
    const avatarDir = path.join(tmp, 'user-avatars', '__local__');
    const filesAfterJpg = fs.readdirSync(avatarDir).sort();
    assert.deepEqual(filesAfterJpg, ['custom-avatar.jpg', 'custom-avatar.json']);

    // Also accept WEBP
    const upWebpRes = await fetch(`${base}/api/user-avatar`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ dataBase64: VALID_WEBP.toString('base64') }),
    });
    assert.equal(upWebpRes.status, 200);
    assert.equal((await upWebpRes.json()).mime, 'image/webp');

    // 6. Reject invalid format, too small, and oversize > 2MB with 400
    const badFmt = await fetch(`${base}/api/user-avatar`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ dataBase64: Buffer.from('<svg>not allowed here</svg>').toString('base64') }),
    });
    assert.equal(badFmt.status, 400);

    const tooSmall = await fetch(`${base}/api/user-avatar`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ dataBase64: Buffer.from('89504e47', 'hex').toString('base64') }),
    });
    assert.equal(tooSmall.status, 400);

    const oversizeBuf = Buffer.concat([VALID_PNG.subarray(0, 8), Buffer.alloc(2 * 1024 * 1024 + 64, 0x41)]);
    const tooBig = await fetch(`${base}/api/user-avatar`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ dataBase64: oversizeBuf.toString('base64') }),
    });
    assert.equal(tooBig.status, 400);

    // 7. DELETE resets back to hasCustom: false and GET -> 404
    const delRes = await fetch(`${base}/api/user-avatar`, { method: 'DELETE', headers: hdrs });
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.ok, true);
    assert.equal(delJson.version, 0);

    const meta2 = await (await fetch(`${base}/api/user-avatar/meta`, { headers: hdrs })).json();
    assert.equal(meta2.hasCustom, false);
    assert.equal(meta2.version, 0);

    const img2Res = await fetch(`${base}/api/user-avatar`, { headers: hdrs });
    assert.equal(img2Res.status, 404);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
