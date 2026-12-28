import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  buildFleetSessionArchiveEntry, groupFleetSessionsByMachine,
  groupFleetSessionsByWorkspace, toggleGroupSelection,
} from '../mods/chat-layout/lib/fleet-sessions-groups.js';
import { archiveEntries, normalizeSidebarState, unarchiveKeys } from '../mods/chat-layout/lib/sidebar-archive.js';
import { deriveSessionTitle, getSessionTitle } from '../mods/chat-layout/lib/session-title.js';

const MOD_ROOT = path.resolve(import.meta.dirname, '..', 'mods', 'chat-layout');

const sampleSessions = [
  { key: 'local:agy:a1', id: 'a1', provider: 'agy', machine: null, machineLabel: 'local', cwd: '/work/alpha', folder: 'alpha', title: 'Alpha live', time: 5000, isLive: true },
  { key: 'local:codex:a2', id: 'a2', provider: 'codex', machine: null, machineLabel: 'local', cwd: '/work/beta', folder: 'beta', title: 'Beta local', time: 4000, isLive: false },
  { key: 'macbook:claude:b1', id: 'b1', provider: 'claude', machine: 'macbook', machineLabel: 'macbook', cwd: '/Users/dev/alpha', folder: 'alpha', title: 'Alpha remote', time: 4500, isLive: false },
  { key: 'windows:agy:w1', id: 'w1', provider: 'agy', machine: 'windows', machineLabel: 'windows', cwd: 'C:\\work\\gamma', folder: 'gamma', title: 'Gamma win', time: 6000, isLive: true },
];

test('groupFleetSessionsByMachine groups by machine with nested workspaces and puts local first', () => {
  const groups = groupFleetSessionsByMachine(sampleSessions);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].machineLabel, 'local');
  assert.equal(groups[0].workspaces.length, 2);
  assert.equal(groups[0].workspaces[0].workspaceLabel, 'alpha');
  assert.equal(groups[0].workspaces[0].liveCount, 1);
  assert.equal(groups[1].machineLabel, 'windows');
  assert.equal(groups[1].liveCount, 1);
  assert.equal(groups[2].machineLabel, 'macbook');
});

test('groupFleetSessionsByWorkspace merges same workspace across machines', () => {
  const ws = groupFleetSessionsByWorkspace(sampleSessions);
  const alpha = ws.find((w) => w.workspaceLabel === 'alpha');
  assert.ok(alpha);
  assert.equal(alpha.totalCount, 2);
  assert.equal(alpha.machineCount, 2);
  assert.equal(alpha.liveCount, 1);
});

test('toggleGroupSelection selects all then clears all, and archiveEntries/unarchiveKeys batch cleanly', () => {
  const keys = sampleSessions.map((s) => buildFleetSessionArchiveEntry(s).key);
  let sel = toggleGroupSelection(new Set(), keys.slice(0, 2));
  assert.equal(sel.size, 2);
  sel = toggleGroupSelection(sel, keys.slice(0, 2));
  assert.equal(sel.size, 0);

  const entries = sampleSessions.slice(0, 3).map(buildFleetSessionArchiveEntry);
  const st1 = archiveEntries(normalizeSidebarState(null), entries);
  assert.equal(st1.archived.length, 3);
  const st2 = unarchiveKeys(st1, [entries[0].key, entries[2].key]);
  assert.deepEqual(st2.archived.map((e) => e.key), [entries[1].key]);
});

test('session-title ignores pasted GPUI error dumps', () => {
  const title = deriveSessionTitle({
    target: { address: 't5s', name: 'herdr-chat-layout', title: 'This view could not be re-rendered' },
    transcript: { turns: [{ role: 'user', text: 'This view could not be re-rendered\nchild(value) expects an element' }, { role: 'user', text: '세션 리스트 워크스페이스 분류' }] },
  });
  assert.equal(title, '세션 리스트 워크스페이스 분류');
  assert.equal(getSessionTitle('t5s', { shared: () => ({ t5s: 'This view could not be re-rendered' }) }), '');
});

test('all desktop UI iconName/uiIcon literals exist in icons/ and Sessions tab bounds render rows', async () => {
  const iconFiles = new Set((await fs.readdir(path.join(MOD_ROOT, 'icons'))).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4)));
  const sessionsTab = await fs.readFile(path.join(MOD_ROOT, 'ui', 'sidebar-sessions-tab.js'), 'utf8');
  assert.doesNotMatch(sessionsTab, /'laptop'/);
  assert.match(sessionsTab, /MAX_TOTAL_RENDERED_ROWS/);
  assert.match(sessionsTab, /MAX_ROWS_PER_GROUP/);
  assert.equal(iconFiles.has('cpu'), true);
  assert.equal(iconFiles.has('globe'), true);
  assert.equal(iconFiles.has('folder'), true);
  assert.equal(iconFiles.has('check'), true);
  assert.equal(iconFiles.has('minus'), true);
});

test('shared-slim shrinks oversized dori hc/turns and swarm board payloads', async () => {
  const { slimDoriHcForShared, slimDoriHcLiteForShared, slimDoriTurnsForShared, slimSwarmForShared } = await import('../mods/chat-layout/lib/shared-slim.js');
  const big = 'x'.repeat(2500);
  const hc = slimDoriHcForShared({ lanes: Array.from({ length: 30 }, (_, i) => ({ key: `l${i}`, checkpoints: [big, big, big, big], reports: [big, big, big], lastReport: big })) });
  assert.equal(hc.lanes.length, 16);
  assert.equal(hc.lanes[0].checkpoints.length, 1);
  assert.ok(hc.lanes[0].lastReport.length <= 141);
  const lite = slimDoriHcLiteForShared({ roles: [{ role: 'lead', rawId: 't1' }], lanes: [{ key: 'l0', title: big, rawId: 't2', checkpoints: [big], reports: [big] }] });
  assert.equal(lite.lanes.length, 1);
  assert.equal(lite.lanes[0].checkpoints, undefined);
  assert.ok(lite.lanes[0].title.length <= 81);
  const turns = slimDoriTurnsForShared(Array.from({ length: 50 }, (_, i) => ({ role: 'agent', text: `${i}:${big}` })));
  assert.equal(turns.length, 30);
  assert.ok(turns[0].text.length <= 421);
  const sw = slimSwarmForShared({ recentBoard: Array.from({ length: 20 }, (_, i) => ({ seq: i, text: big, preview: big })) });
  assert.equal(sw.recentBoard.length, 12);
  assert.ok(sw.recentBoard[0].text.length <= 381);
});
