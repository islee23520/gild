import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createFileIoHelper } from '../server/file-io.mjs';
import { detectPendingPrompt } from '../server/prompt-detect.mjs';
import { createRouter } from '../server/routes.mjs';

test('relay hardens /api/studio XSS, /api/html-asset CSP, malformed cookies, and serves /api/agent/summon + poll', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-relay-sec-'));
  const dataDir = path.join(dir, 'data');
  const htmlDir = path.join(dir, 'site');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(htmlDir, { recursive: true });
  fs.writeFileSync(path.join(htmlDir, 'index.html'), '<h1>Demo</h1>', 'utf8');

  const sentCalls = [];
  let targetTurns = [{ role: 'assistant', text: 'old reply' }];
  let targetStatus = 'working';
  const fileIo = createFileIoHelper({ execFn: async () => ({ code: 1, stdout: '', stderr: '' }), runPy: async () => '', splitAddress: () => ({ machine: null, bare: 't1' }) });
  const bridge = {
    listMachines: async () => [],
    listTerminals: async () => [
      { address: 't1', workspace: 'gild', isAgent: true, status: 'idle', provider: 'agy' },
      { address: 'macbook/t2', machine: 'macbook', workspace: 'cura-platform', isAgent: true, status: targetStatus, provider: 'agy' },
    ],
    getDori: async () => null,
    readScreen: async () => '',
    probeNative: async () => ({ turns: targetTurns }),
    sendText: async (addr, text) => {
      sentCalls.push({ addr, text });
      return { code: 0, stdout: 'ok', stderr: '' };
    },
    ...fileIo,
  };

  const router = createRouter({ bridge, dataDir, authToken: 'tok-1' });
  const srv = http.createServer((req, res) => router(req, res));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const auth = { Authorization: 'Bearer tok-1' };

  try {
    // 1. Malformed percent-encoded cookie must not throw 500
    const badCookieRes = await fetch(`${base}/api/health`, { headers: { Cookie: 'gild_session=%E0%A4%A' } });
    assert.equal(badCookieRes.status, 200);

    // 2. /api/studio escapes </script> in path config
    const xssPath = '/tmp/</script><script>alert(1)</script>/a.mp3';
    const studioRes = await fetch(`${base}/api/studio?path=${encodeURIComponent(xssPath)}&mode=audio`, { headers: auth });
    assert.equal(studioRes.status, 200);
    const studioHtml = await studioRes.text();
    assert.doesNotMatch(studioHtml, /<\/script><script>alert\(1\)<\/script>/);
    assert.match(studioHtml, /\\u003c\/script\\u003e/);

    // 3. /api/html-asset sends CSP + nosniff
    const b64 = Buffer.from(htmlDir, 'utf8').toString('base64url');
    const assetRes = await fetch(`${base}/api/html-asset/${b64}/index.html`, { headers: auth });
    assert.equal(assetRes.status, 200);
    assert.equal(assetRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(assetRes.headers.get('content-security-policy') || '', /connect-src 'self' data: blob:/);

    // 4. POST /api/agent/summon + GET /api/agent/summon/poll
    const sumRes = await fetch(`${base}/api/agent/summon`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromAddress: 't1', fromWorkspace: 'gild', targetWorkspace: 'macbook/cura-platform', prompt: '배포 확인해줘' }),
    });
    assert.equal(sumRes.status, 200);
    const sumJson = await sumRes.json();
    assert.equal(sumJson.ok, true);
    assert.equal(sumJson.targetAddress, 'macbook/t2');
    assert.equal(sentCalls.length, 1);
    assert.match(sentCalls[0].text, /배포 확인해줘/);

    targetTurns = [{ role: 'assistant', text: 'old reply' }, { role: 'assistant', text: '배포 정상 완료되었습니다.' }];
    targetStatus = 'idle';
    const pollUrl = `${base}/api/agent/summon/poll?address=${encodeURIComponent(sumJson.targetAddress)}&baselineTurnCount=${sumJson.baselineTurnCount}&baselineLastText=${encodeURIComponent(sumJson.baselineLastText)}`;
    const pollRes = await fetch(pollUrl, { headers: auth });
    assert.equal(pollRes.status, 200);
    const pollJson = await pollRes.json();
    assert.equal(pollJson.ready, true);
    assert.equal(pollJson.reply, '배포 정상 완료되었습니다.');

    // 5. Anchored poll ignores guest's own unrelated task turn until ref:<refId> prompt is answered
    assert.ok(sumJson.refId);
    assert.match(sentCalls[0].text, new RegExp(`ref:${sumJson.refId}`));
    targetTurns = [
      { role: 'user', text: 'Unrelated own task' },
      { role: 'assistant', text: 'Finished unrelated task' },
    ];
    const pollUnrel = await (await fetch(`${pollUrl}&refId=${encodeURIComponent(sumJson.refId)}`, { headers: auth })).json();
    assert.equal(pollUnrel.ready, false);
    assert.equal(pollUnrel.reply, '');

    targetTurns = [
      { role: 'user', text: 'Unrelated own task' },
      { role: 'assistant', text: 'Finished unrelated task' },
      { role: 'user', text: sentCalls[0].text },
      { role: 'assistant', text: '앵커 확인된 실제 응답입니다.' },
    ];
    const pollAnch = await (await fetch(`${pollUrl}&refId=${encodeURIComponent(sumJson.refId)}`, { headers: auth })).json();
    assert.equal(pollAnch.ready, true);
    assert.equal(pollAnch.anchored, true);
    assert.equal(pollAnch.reply, '앵커 확인된 실제 응답입니다.');
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('detectPendingPrompt preserves wrapped multi-line numbered options from rawScreen', () => {
  const screen = [
    '어떤 방식으로 진행할까요?',
    '❯ 1. (Recommended) 1단계 보안+오마키 statusline 수정',
    '     완료 후 2단계 진행',
    '  2. 전부 한 번에 진행',
    'Enter to select · ↑/↓ to navigate',
  ].join('\n');
  const p = detectPendingPrompt({ status: 'blocked', rawScreen: screen });
  assert.ok(p);
  assert.equal(p.options.length, 2);
  assert.match(p.options[0].label, /완료 후 2단계 진행/);
});
