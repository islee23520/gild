import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  describeMeshLine, formatBytes, formatDiskLabel, formatRelativeSync, mergeMachineStatus,
} from '../mods/chat-layout/lib/machines-status.js';
import {
  buildRdpFileContent, detectTargetPlatform, resolveNativeRemoteTarget,
} from '../mods/chat-layout/lib/native-remote.js';

test('formatBytes and formatRelativeSync format Doriterm telemetry cleanly', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.50 GB');
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024 * 1024), '2.00 TB');
  assert.equal(formatDiskLabel({ mount: '/' }), 'OS (/)');
  assert.equal(formatDiskLabel({ mount: '/Volumes/gameWorkspace' }), 'gameWorkspace');
  assert.equal(formatDiskLabel({ mount: 'C:\\' }), 'C:');

  const now = Date.parse('2026-12-26T01:00:00Z');
  assert.equal(formatRelativeSync('2026-12-26T00:59:30Z', now), '방금');
  assert.equal(formatRelativeSync('2026-12-26T00:45:00Z', now), '15분 전');
  assert.equal(formatRelativeSync('2026-12-25T22:00:00Z', now), '3시간 전');
});

test('mergeMachineStatus merges hc, doriface-host mesh, relay usage, and live spaces/agents', () => {
  const now = Date.parse('2026-12-26T01:00:00Z');
  const res = mergeMachineStatus({
    nowMs: now,
    probe: {
      hcVersion: 'hc 0.1.23',
      hostVersion: 'doriface-host 0.1.109',
      hostAvailable: true,
      meshAvailable: true,
      uplink: { state: 'up', since: '2026-12-25T23:00:00Z' },
      relayUrl: 'wss://relay.example.test/uplink',
      sessions: { peers: 2, devices: 1 },
      todayTraffic: { received: 1024 * 1024 * 10, sent: 1024 * 1024 * 2 },
      peersTraffic: { 'box-a': { received: 5000000, sent: 1200000 } },
      hcMachines: [
        { name: 'box-a', host: 'box-a.local', state: 'connected', version: '0.1.23', viaMesh: true },
        { name: 'box-b', host: 'box-b.local', state: 'disconnected', version: '0.1.22', viaMesh: false },
      ],
      meshMembers: [
        { name: 'workstation', kind: 'machine', line: 'self', presence: true },
        { name: 'box-a', kind: 'machine', line: 'connecting', presence: true, lastSync: '2026-12-26T00:55:00Z', fingerprintShort: 'ABCD 1234' },
        { name: 'box-b', kind: 'machine', line: 'unreachable', lineReason: 'timeout', presence: false },
      ],
      devices: [{ id: 'DEV1', pairedAt: '2026-12-20T00:00:00Z', name: 'Phone Browser' }],
      revoked: [{ name: 'old-device', reason: 'revoke', at: '2026-12-10T00:00:00Z' }],
      machineMetrics: {
        __local__: { source: 'mo', healthScore: 92, healthMsg: 'Good', cpuPct: 14.5, memPct: 51.2, diskPct: 44.0, uptime: '3d 4h', topProcs: [{ name: 'node', cpu: 4.1, mem: 1.0 }] },
        'box-a': { source: 'native', healthScore: 84, healthMsg: 'Good', cpuPct: 22.0, memPct: 63.0, diskPct: 58.0, uptime: '1d 2h', topProcs: [] },
      },
    },
    spaces: [
      { id: 's1', name: 'proj-local', machine: null },
      { id: 's2', name: 'proj-remote', machine: 'box-a' },
    ],
    agents: [
      { address: 't1', status: 'working', program: { name: 'antigravity', agent: true } },
      { address: 'box-a/t2', status: 'done', program: { name: 'codex', agent: true } },
    ],
  });

  assert.equal(res.rows.length, 3);
  assert.equal(res.rows[0].isSelf, true);
  assert.equal(res.rows[0].line, 'self');
  assert.deepEqual(res.rows[0].spaces, ['proj-local']);
  assert.equal(res.rows[0].agents.total, 1);
  assert.equal(res.rows[0].metrics?.source, 'mo');
  assert.equal(res.rows[0].metrics?.healthScore, 92);

  // Live hc `connected` upgrades stale mesh `connecting` per Doriterm mesh rule
  const boxA = res.rows.find((r) => r.name === 'box-a');
  assert.equal(boxA.line, 'connected');
  assert.equal(boxA.metrics?.source, 'native');
  assert.equal(boxA.transport, 'Mesh E2EE');
  assert.equal(boxA.received, 5000000);
  assert.equal(boxA.lastSync, '5분 전');
  assert.deepEqual(boxA.spaces, ['proj-remote']);

  const boxB = res.rows.find((r) => r.name === 'box-b');
  assert.equal(boxB.line, 'unreachable');
  assert.equal(boxB.lineReason, 'timeout');
  assert.equal(describeMeshLine(boxB.line).dot, 'blocked');

  assert.equal(res.summary.connected, 2);
  assert.equal(res.summary.issues, 1);
  assert.equal(res.summary.relayHost, 'relay.example.test');
  assert.equal(res.devices.length, 1);
  assert.equal(res.revoked.length, 1);
});

test('machines_probe.py runs cleanly and emits valid JSON without secrets', () => {
  const out = execFileSync('python3', ['-B', 'mods/chat-layout/providers/machines_probe.py'], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
    timeout: 15000,
  });
  const data = JSON.parse(out);
  assert.equal(data.ok, true);
  assert.equal(Array.isArray(data.hcMachines), true);
  assert.equal(Array.isArray(data.meshMembers), true);
  assert.equal(typeof data.machineMetrics?.__local__?.healthScore, 'number');
  assert.equal(Array.isArray(data.machineMetrics?.__local__?.disks), true);
  assert.equal(out.includes('"bluetooth"'), false);
  assert.equal(out.includes('pair#'), false);
});

test('native-remote resolves macOS Screen Sharing (vnc://) and Windows RDP targets cleanly', () => {
  const macRow = { name: 'box-mac', host: 'box-mac', isSelf: false, metrics: { platform: 'darwin', tailscaleIp: '100.64.0.10', ip: '192.168.0.10' } };
  assert.equal(detectTargetPlatform(macRow), 'darwin');
  assert.deepEqual(resolveNativeRemoteTarget(macRow), {
    kind: 'vnc', label: '화면 공유', tip: 'macOS 화면 공유 (vnc://100.64.0.10)', host: '100.64.0.10', uri: 'vnc://100.64.0.10', platform: 'darwin',
  });

  const winRow = { name: 'box-win', host: 'box-win', isSelf: false, metrics: { platform: 'windows', ip: '192.168.0.20' } };
  assert.equal(detectTargetPlatform(winRow), 'windows');
  const winTgt = resolveNativeRemoteTarget(winRow);
  assert.equal(winTgt.kind, 'rdp');
  assert.equal(winTgt.label, 'RDP');
  assert.equal(winTgt.host, '192.168.0.20');
  assert.match(buildRdpFileContent(winTgt.host), /full address:s:192\.168\.0\.20/);

  assert.equal(resolveNativeRemoteTarget({ ...macRow, isSelf: true }), null);
});

test('machines-page and machine-metrics resolve absolute appHome probe path and pass extended timeout', () => {
  const mp = fs.readFileSync(new URL('../mods/chat-layout/ui/machines-page.js', import.meta.url), 'utf8');
  const mm = fs.readFileSync(new URL('../mods/chat-layout/ui/machine-metrics.js', import.meta.url), 'utf8');
  assert.match(mp, /resolveMachinesProbePath/);
  assert.match(mp, /runMachinesProbe/);
  assert.match(mp, /timeout:\s*25000/);
  assert.match(mm, /resolveMachinesProbePath/);
  assert.match(mm, /runMachinesProbe/);
  assert.match(mm, /timeout:\s*25000/);
  assert.match(mm, /isWin\s*\?\s*\[\['python',\s*\[\]\],\s*\['py',\s*\['-3'\]\],\s*\['python3',\s*\[\]\]\]/);
  assert.match(mm, /out\.startsWith\('\{'\)/);
});

test('mergeMachineStatus recognizes herdr layout=ready and state=connected even when probe is null', () => {
  const res = mergeMachineStatus({
    probe: null,
    herdrMachines: [
      { name: 'peer-a', layout: 'ready' },
      { name: 'peer-b', state: 'connected' },
      { name: 'peer-c', layout: 'loading' },
      { name: 'peer-d', state: 'unavailable' },
    ],
  });
  const by = Object.fromEntries(res.rows.map((r) => [r.key, r]));
  assert.equal(by['peer-a'].line, 'connected');
  assert.equal(by['peer-a'].lineInfo.healthy, true);
  assert.equal(by['peer-b'].line, 'connected');
  assert.equal(by['peer-b'].lineInfo.healthy, true);
  assert.equal(by['peer-c'].line, 'connecting');
  assert.equal(by['peer-d'].line, 'unreachable');
});

test('sidebar uses flat # workspace rows with no Machines tab or Chat-mode split clutter', () => {
  const sb = fs.readFileSync(new URL('../mods/chat-layout/ui/sidebar.js', import.meta.url), 'utf8');
  const sp = fs.readFileSync(new URL('../mods/chat-layout/ui/sidebar-projects.js', import.meta.url), 'utf8');
  const tb = fs.readFileSync(new URL('../mods/chat-layout/ui/workspace-tabbar.js', import.meta.url), 'utf8');
  const fb = fs.readFileSync(new URL('../mods/chat-layout/ui/feedbar.js', import.meta.url), 'utf8');
  assert.equal(sb.includes('renderViewModeSwitch'), false);
  assert.equal(sb.includes('sidebar-machines-btn'), false);
  assert.equal(sb.includes('sidebar-machines-footer'), true);
  assert.equal(sp.includes("child('#')"), true);
  assert.equal(sp.includes('pj-split-'), false);
  assert.equal(tb.includes('ws-tab-sp-'), false);
  assert.equal(fb.includes('split-r-'), false);
  assert.equal(fb.includes('split-d-'), false);
  assert.equal(sb.includes('shouldAutoHideSidebar'), false);
  const hsp = fs.readFileSync(new URL('../mods/chat-layout/ui/sidebar-herdr-spaces.js', import.meta.url), 'utf8');
  assert.equal(hsp.includes('hsp-split-'), false);
  const pins = fs.readFileSync(new URL('../mods/chat-layout/ui/sidebar-pins.js', import.meta.url), 'utf8');
  assert.equal(pins.includes('sp-split-'), false);
  assert.equal(sp.includes('renderPersonaSidebarRow'), false);
  assert.equal(sp.includes('renderSubRow'), false);
});
