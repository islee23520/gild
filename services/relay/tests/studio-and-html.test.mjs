import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createFileIoHelper } from '../server/file-io.mjs';
import { createRouter } from '../server/routes.mjs';

test('relay serves /api/media with 206 Range, /api/studio pages, and /api/html-asset relative CSS/JS via cookie', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-relay-studio-'));
  const dataDir = path.join(dir, 'data');
  const siteDir = path.join(dir, 'demo-html');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(siteDir, { recursive: true });

  const wavPath = path.join(siteDir, 'beat.wav');
  fs.writeFileSync(wavPath, Buffer.alloc(128, 0x42));
  fs.writeFileSync(path.join(siteDir, 'index.html'), '<!doctype html><link rel="stylesheet" href="style.css"><script src="app.js"></script><h1>Hi</h1>');
  fs.writeFileSync(path.join(siteDir, 'style.css'), 'body { color: #fff; }');
  fs.writeFileSync(path.join(siteDir, 'app.js'), 'window.__OK = 42;');

  const fileIo = createFileIoHelper({ execFn: async () => ({ code: 1, stdout: '', stderr: '' }), runPy: async () => '', splitAddress: () => ({ machine: null, bare: 't1' }) });
  const bridge = {
    listMachines: async () => [],
    listTerminals: async () => [],
    getDori: async () => null,
    ...fileIo,
  };
  const router = createRouter({ bridge, dataDir, authToken: 'secret-tok' });
  const srv = http.createServer((req, res) => router(req, res));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;
  const auth = { Authorization: 'Bearer secret-tok' };

  try {
    const tktRes = await fetch(`${base}/api/auth/ticket`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(tktRes.status, 200);
    const { ticket } = await tktRes.json();
    assert.ok(ticket);

    const media206 = await fetch(`${base}/api/media?path=${encodeURIComponent(wavPath)}&ticket=${encodeURIComponent(ticket)}`, {
      headers: { Range: 'bytes=0-31' },
    });
    assert.equal(media206.status, 206);
    assert.equal((await media206.arrayBuffer()).byteLength, 32);

    const studioRes = await fetch(`${base}/api/studio?path=${encodeURIComponent(wavPath)}&mode=audio&ticket=${encodeURIComponent(ticket)}`);
    assert.equal(studioRes.status, 200);
    const studioHtml = await studioRes.text();
    assert.match(studioHtml, /Audio Waveform Studio/);
    assert.match(studioHtml, /\/api\/studio\/static\/audio\.js/);

    const cssStatic = await fetch(`${base}/api/studio/static/studio.css`);
    assert.equal(cssStatic.status, 200);

    const b64Dir = Buffer.from(siteDir, 'utf8').toString('base64url');
    const htmlRes = await fetch(`${base}/api/html-asset/${b64Dir}/index.html?ticket=${encodeURIComponent(ticket)}`);
    assert.equal(htmlRes.status, 200);
    const setCookie = htmlRes.headers.getSetCookie?.() || [htmlRes.headers.get('set-cookie')].filter(Boolean);
    const cookieHdr = setCookie.map((c) => c.split(';')[0]).join('; ');
    assert.match(cookieHdr, /gild_asset_tkt=/);

    const cssRes = await fetch(`${base}/api/html-asset/${b64Dir}/style.css`, { headers: { Cookie: cookieHdr } });
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type') || '', /text\/css/);
    assert.match(await cssRes.text(), /color: #fff/);

    const jsRes = await fetch(`${base}/api/html-asset/${b64Dir}/app.js`, { headers: { Cookie: cookieHdr } });
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') || '', /javascript/);
    assert.match(await jsRes.text(), /__OK = 42/);

    const travRes = await fetch(`${base}/api/html-asset/${b64Dir}/..%2Fsecret.txt`, { headers: { Cookie: cookieHdr } });
    assert.equal(travRes.status, 403);
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
