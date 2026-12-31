import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { attachPtyUpgrade } from '../server/pty-ws.mjs';
import { attachRemoteViewWsUpgrade } from '../server/rv-ws.mjs';
import { handleRemoteViewViewerRoute } from '../server/rv-viewer-route.mjs';

test('rv-ws.mjs uses binary createStdioFraming and supports JPEG fallback without RV1 text lines', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../server/rv-ws.mjs'), 'utf8');
  assert.ok(src.includes('createStdioFraming') && src.includes('encodeStdioFrame'));
  assert.ok(!src.includes("startsWith('RV1:')"), 'rv-ws must not expect broken RV1: text lines from binary --stdio');
  assert.ok(src.includes('createH264ToJpegTranscoder'));
});

test('handleRemoteViewViewerRoute serves mobile WebCodecs viewer HTML and ticketed JS assets', () => {
  const mkRes = () => {
    let status = 0, headers = {}, body = '';
    return {
      writeHead(s, h) { status = s; headers = h; },
      end(b) { body = String(b || ''); },
      get result() { return { status, headers, body }; },
    };
  };
  const cors = () => ({ 'access-control-allow-origin': '*' });
  const r1 = mkRes();
  const ok1 = handleRemoteViewViewerRoute({
    p: '/api/remote-view/viewer',
    method: 'GET',
    url: new URL('http://127.0.0.1/api/remote-view/viewer?machine=box1&mobile=1&ticket=tkt_abc'),
    req: { headers: { 'user-agent': 'Mobile' } },
    res: r1,
    prefix: '/gild-relay',
    buildCorsHeaders: cors,
  });
  assert.equal(ok1, true);
  assert.equal(r1.result.status, 200);
  assert.match(r1.result.body, /\/gild-relay\/api\/remote-view\/ws\?machine=box1/);
  assert.match(r1.result.body, /"isLocal":false/);
  assert.match(r1.result.body, /"touchMode":"trackpad"/);
  assert.match(r1.result.body, /viewer\/viewer-app\.js\?ticket=tkt_abc/);

  const rZoom = mkRes();
  const okZoom = handleRemoteViewViewerRoute({
    p: '/api/remote-view/viewer/viewer-zoom.js',
    method: 'GET',
    url: new URL('http://127.0.0.1/api/remote-view/viewer/viewer-zoom.js?ticket=tkt_abc'),
    req: { headers: {} },
    res: rZoom,
    prefix: '',
    buildCorsHeaders: cors,
  });
  assert.equal(okZoom, true);
  assert.equal(rZoom.result.status, 200);
  assert.match(rZoom.result.body, /createViewportZoom/);

  const r2 = mkRes();
  const ok2 = handleRemoteViewViewerRoute({
    p: '/api/remote-view/viewer/viewer-app.js',
    method: 'GET',
    url: new URL('http://127.0.0.1/api/remote-view/viewer/viewer-app.js?ticket=tkt_abc'),
    req: { headers: {} },
    res: r2,
    prefix: '',
    buildCorsHeaders: cors,
  });
  assert.equal(ok2, true);
  assert.equal(r2.result.status, 200);
  assert.match(r2.result.body, /viewer-touch\.js\?ticket=tkt_abc/);
});

test('attachRemoteViewWsUpgrade rejects unauthorized /api/remote-view/ws upgrade with 401', async () => {
  const server = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  attachPtyUpgrade(server, { authToken: 'secret-tok-123' });
  attachRemoteViewWsUpgrade(server, { authToken: 'secret-tok-123' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const resp = await new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(
          'GET /api/remote-view/ws?machine=__local__ HTTP/1.1\r\n'
          + `Host: 127.0.0.1:${port}\r\n`
          + 'Upgrade: websocket\r\n'
          + 'Connection: Upgrade\r\n'
          + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
          + 'Sec-WebSocket-Version: 13\r\n\r\n',
        );
      });
      let data = '';
      sock.on('data', (c) => { data += c.toString('utf8'); });
      sock.on('end', () => resolve(data));
      sock.on('error', reject);
    });
    assert.match(resp, /^HTTP\/1\.1 401 Unauthorized/m);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
