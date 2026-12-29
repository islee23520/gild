import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { stripRelayBasePath } from '../server/auth-routes.mjs';
import { buildGatewayMachineStatus } from '../server/machines-status.mjs';
import { attachVoiceLiveUpgrade } from '../server/voice-live-ws.mjs';
import { createWsFrameParser } from '../server/ws-codec.mjs';

test('stripRelayBasePath strips custom basePath and both /gild-relay and /gonow-relay aliases', () => {
  assert.equal(stripRelayBasePath('/gild-relay/api/voice/ws', '/gonow-relay'), '/api/voice/ws');
  assert.equal(stripRelayBasePath('/gonow-relay/api/voice/ws', '/gonow-relay'), '/api/voice/ws');
  assert.equal(stripRelayBasePath('/api/voice/ws', '/gonow-relay'), '/api/voice/ws');
  assert.equal(stripRelayBasePath('/custom/api/pty/ws', '/custom'), '/api/pty/ws');
  assert.equal(stripRelayBasePath('/gild-relay', '/gonow-relay'), '/');
});

test('attachVoiceLiveUpgrade accepts /gild-relay/api/voice/ws even when basePath is /gonow-relay', async () => {
  const server = http.createServer();
  const fakeSpawn = () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = { writable: true, write() {}, end() {} };
    proc.kill = () => { proc.killed = true; };
    setTimeout(() => {
      proc.stderr.emit('data', Buffer.from(`${JSON.stringify({ type: 'audio_ready', backend: 'pipewire-pulse' })}\n`));
    }, 10);
    return proc;
  };
  const fakeExec = async () => ({ code: 0, stdout: 'ready', stderr: '' });
  attachVoiceLiveUpgrade(server, {
    authToken: 'tok-test',
    basePath: '/gonow-relay',
    execFn: fakeExec,
    spawnHostAudio: fakeSpawn,
    bridge: { sendText: async () => ({ code: 0 }), readScreen: async () => '● Live 00:01 · listening', sendKeys: async () => ({ code: 0 }) },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const events = [];
    await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/gild-relay/api/voice/ws?mode=host_agy&address=box-a/t1',
        headers: {
          Authorization: 'Bearer tok-test',
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version': '13',
        },
      });
      req.on('upgrade', (_res, socket, head) => {
        const parser = createWsFrameParser((opcode, payload) => {
          if (opcode === 0x1) {
            const ev = JSON.parse(payload.toString('utf8'));
            events.push(ev);
            if (ev.type === 'ready') {
              socket.destroy();
              resolve();
            }
          }
        });
        if (head?.length) parser(head);
        socket.on('data', parser);
      });
      req.on('response', (res) => reject(new Error(`unexpected HTTP ${res.statusCode}`)));
      req.on('error', reject);
      req.end();
    });

    assert.ok(events.some((e) => e.type === 'host_audio_ready'));
    assert.ok(events.some((e) => e.type === 'ready' && e.mode === 'host_agy'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('buildGatewayMachineStatus attaches mo/native machineMetrics to local and peer rows', () => {
  const res = buildGatewayMachineStatus({
    probe: {
      hcMachines: [{ name: 'peer-mac', host: 'peer-mac.local', state: 'connected', version: '0.1.24', viaMesh: true }],
      meshMembers: [
        { name: 'host-a', kind: 'machine', line: 'self', presence: true },
        { name: 'peer-mac', kind: 'machine', line: 'connected', presence: true },
      ],
      machineMetrics: {
        __local__: { source: 'mo', healthScore: 95, healthMsg: 'Excellent', cpuPct: 12.4, memPct: 48.0, diskPct: 33.1, uptime: '4d 2h', topProcs: [{ name: 'node', cpu: 5.2, mem: 1.1 }] },
        'peer-mac': { source: 'mo', healthScore: 88, healthMsg: 'Good', cpuPct: 24.5, memPct: 62.1, diskPct: 50.0, uptime: '10d 1h', topProcs: [] },
      },
    },
  });
  const selfRow = res.machines.find((m) => m.isSelf);
  const peerRow = res.machines.find((m) => m.name === 'peer-mac');
  assert.equal(selfRow.metrics.source, 'mo');
  assert.equal(selfRow.metrics.healthScore, 95);
  assert.equal(peerRow.metrics.source, 'mo');
  assert.equal(peerRow.metrics.cpuPct, 24.5);
});
