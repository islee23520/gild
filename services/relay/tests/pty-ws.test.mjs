import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { attachPtyUpgrade, createWsFrameParser } from '../server/pty-ws.mjs';

const maskClientFrame = (payload, opcode = 0x1) => {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const mask = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < data.length; i += 1) masked[i] = data[i] ^ mask[i & 3];
  const hdr = data.length < 126
    ? Buffer.from([0x80 | opcode, 0x80 | data.length])
    : Buffer.from([0x80 | opcode, 0x80 | 126, (data.length >> 8) & 0xff, data.length & 0xff]);
  return Buffer.concat([hdr, mask, masked]);
};

test('attachPtyUpgrade enforces auth, streams ANSI PTY bytes, forwards input/resize, and cleans up on close', async () => {
  const spawned = [];
  const server = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  attachPtyUpgrade(server, {
    authToken: 'secret-tok',
    basePath: '/relay',
    execFn: async () => ({ code: 0, stdout: JSON.stringify({ cols: 120, rows: 36 }), stderr: '' }),
    spawnPty: (opts) => {
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.killed = false;
      proc.kill = () => { proc.killed = true; };
      const lines = [];
      proc.stdin.on('data', (c) => lines.push(c.toString('utf8')));
      proc.lines = lines;
      spawned.push({ opts, proc });
      setTimeout(() => proc.stdout.write(Buffer.from('\x1b[32mREADY\x1b[0m\r\n')), 15);
      return proc;
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    // 1. Unauthorized upgrade is rejected with 401
    const unauth = await new Promise((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(`GET /relay/api/pty/ws?address=t5s HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let head = '';
      sock.on('data', (d) => { head += d.toString('utf8'); if (head.includes('\r\n\r\n')) { sock.destroy(); resolve(head); } });
    });
    assert.match(unauth, /^HTTP\/1\.1 401/);

    // 2. Authorized upgrade streams meta + ANSI PTY bytes and forwards input/resize
    const frames = [];
    await new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(`GET /relay/api/pty/ws?address=t5s HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer secret-tok\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let upgraded = false;
      let raw = Buffer.alloc(0);
      const parse = createWsFrameParser((op, pl) => {
        frames.push({ op, data: pl.toString('utf8') });
        if (frames.length === 2) {
          sock.write(maskClientFrame(JSON.stringify({ type: 'input', data: 'ls\r' })));
          sock.write(maskClientFrame(JSON.stringify({ type: 'resize', cols: 88, rows: 28 })));
          const wait = () => {
            if (spawned[0]?.proc?.lines.join('').includes('resize')) { sock.end(); resolve(); }
            else setTimeout(wait, 10);
          };
          setTimeout(wait, 10);
        }
      });
      sock.on('data', (chunk) => {
        if (!upgraded) {
          raw = Buffer.concat([raw, chunk]);
          const idx = raw.indexOf('\r\n\r\n');
          if (idx < 0) return;
          const head = raw.subarray(0, idx).toString('utf8');
          if (!head.startsWith('HTTP/1.1 101')) return reject(new Error(head));
          upgraded = true;
          const rest = raw.subarray(idx + 4);
          if (rest.length) parse(rest);
        } else {
          parse(chunk);
        }
      });
      sock.on('error', reject);
    });

    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].opts.cols, 120);
    assert.equal(spawned[0].opts.rows, 36);
    assert.equal(JSON.parse(frames[0].data).desktopCols, 120);
    assert.equal(frames[1].op, 0x2);
    assert.ok(frames[1].data.includes('\x1b[32mREADY\x1b[0m'));
    const written = spawned[0].proc.lines.join('');
    assert.ok(written.includes('"type":"input","data":"ls\\r"'));
    assert.ok(written.includes('"type":"resize","cols":88,"rows":28'));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(spawned[0].proc.killed, true);
  } finally {
    server.close();
  }
});

test('attachPtyUpgrade flushes leading-edge interactive echo immediately and coalesces rapid burst chunks', async () => {
  let activeProc = null;
  const server = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  attachPtyUpgrade(server, {
    authToken: 'secret-tok',
    execFn: async () => ({ code: 0, stdout: JSON.stringify({ cols: 80, rows: 24 }), stderr: '' }),
    spawnPty: () => {
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.killed = false;
      proc.kill = () => { proc.killed = true; };
      activeProc = proc;
      return proc;
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const binFrames = [];
    await new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(`GET /api/pty/ws?address=t1 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer secret-tok\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let upgraded = false;
      let raw = Buffer.alloc(0);
      const parse = createWsFrameParser((op, pl) => {
        if (op === 0x1 && JSON.parse(pl.toString('utf8')).type === 'meta') {
          // Leading-edge interactive single-char echo + immediate burst chunks
          activeProc.stdout.write(Buffer.from('a'));
          activeProc.stdout.write(Buffer.from('b'));
          activeProc.stdout.write(Buffer.from('c'));
        } else if (op === 0x2) {
          binFrames.push(pl.toString('utf8'));
          if (binFrames.join('') === 'abc') {
            sock.end();
            resolve();
          }
        }
      });
      sock.on('data', (chunk) => {
        if (!upgraded) {
          raw = Buffer.concat([raw, chunk]);
          const idx = raw.indexOf('\r\n\r\n');
          if (idx < 0) return;
          upgraded = true;
          const rest = raw.subarray(idx + 4);
          if (rest.length) parse(rest);
        } else parse(chunk);
      });
      sock.on('error', reject);
    });
    assert.deepEqual(binFrames, ['a', 'bc']);
  } finally {
    server.close();
  }
});
