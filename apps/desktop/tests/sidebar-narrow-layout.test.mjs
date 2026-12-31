import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatSpaceRoleMeta } from '../mods/chat-layout/lib/space-role.js';
import { buildHerdrAgentsModel, resolveCustomTabLabel } from '../mods/chat-layout/lib/sidebar-herdr-model.js';

const AGENTS_UI = fileURLToPath(new URL('../mods/chat-layout/ui/sidebar-herdr-agents.js', import.meta.url));
const SPACES_UI = fileURLToPath(new URL('../mods/chat-layout/ui/sidebar-herdr-spaces.js', import.meta.url));

test('formatSpaceRoleMeta keeps veryCompact labels ultra-short for narrow sidebars', () => {
  const working = formatSpaceRoleMeta(
    { roleKind: 'agent', agentCount: 1, workingCount: 1, blockedCount: 0, doneCount: 0, shellCount: 0 },
    { compact: true, veryCompact: true },
  );
  assert.equal(working.label, '1');
  const blocked = formatSpaceRoleMeta(
    { roleKind: 'agent', agentCount: 2, workingCount: 0, blockedCount: 1, doneCount: 0, shellCount: 0 },
    { compact: true, veryCompact: true },
  );
  assert.equal(blocked.label, '2');
  const subshell = formatSpaceRoleMeta(
    { roleKind: 'child-shell', agentCount: 0, shellCount: 3, childShellCount: 3 },
    { compact: true, veryCompact: true },
  );
  assert.equal(subshell.label, '셸3');
});

test('sidebar agent and space rows guard against narrow-width overflow and name crush', async () => {
  const agentsSrc = await fs.readFile(AGENTS_UI, 'utf8');
  const spacesSrc = await fs.readFile(SPACES_UI, 'utf8');
  assert.match(agentsSrc, /hag-row-\$\{item\.address\}[\s\S]*?\.overflow_hidden\(\)/);
  assert.match(agentsSrc, /v_flex\(\)\.flex_1\(\)\.min_w\(0\)\.overflow_hidden\(\)\.gap\(1\)/);
  assert.match(agentsSrc, /const showPinBtn = item\.pinned \|\| !compact/);
  assert.match(agentsSrc, /formatAgentRowMeta\(item,\s*elapsed,\s*persona\)/);
  assert.match(agentsSrc, /formatSessionDisplayLabel/);
  assert.match(agentsSrc, /resolveAgentPrimaryLabel/);
  assert.match(agentsSrc, /hag-close-\$\{item\.address\}/);
  assert.match(spacesSrc, /hsp-row-\$\{sp\.id\}[\s\S]*?\.overflow_hidden\(\)/);
  assert.match(spacesSrc, /hsp-unassigned-close-\$\{sp\.unassignedAddress\}/);
  assert.match(spacesSrc, /veryCompact:\s*veryCompactSb/);
});

test('Priority tab model resolves user-defined tab names from spaceList, tab_name, and where', () => {
  const spaceList = [
    { id: 'sp-1', name: 'cura-platform', tabs: [{ id: 'tb-1', name: '큐라' }, { id: 'tb-2', name: '어드민' }, { id: 'tb-3', name: '4' }] },
  ];
  const liveTerminals = [
    { address: 'macbook/t1mr', state: 'live', status: 'working', agent: 'antigravity', where: 'cura-platform / 큐라' },
    { address: 'macbook/t1ss', state: 'live', status: 'done', agent: 'antigravity', where: 'cura-platform / 어드민' },
    { address: 'macbook/t1t0', state: 'live', status: 'working', agent: 'antigravity', title: 'Add artifact review', where: 'cura-platform / 4' },
  ];
  const chatAgents = [
    { address: 'macbook/t1mr', space: 'sp-1', space_name: 'cura-platform', tab: 'tb-1', pane: 'p1', status: 'working', title: 'Antigravity', program: { name: 'Antigravity', agent: true } },
    { address: 'macbook/t1ss', space: 'sp-1', space_name: 'cura-platform', tab: 'tb-2', pane: 'p2', status: 'done', title: 'Antigravity', program: { name: 'Antigravity', agent: true } },
    { address: 'macbook/t1t0', space: 'sp-1', space_name: 'cura-platform', tab: 'tb-3', pane: 'p3', status: 'working', title: 'Add artifact review', program: { name: 'Antigravity', agent: true } },
  ];
  const model = buildHerdrAgentsModel({ chatAgents, allAgents: chatAgents, liveTerminals, spaceList });
  const items = model.groups.flatMap((g) => g.items);
  assert.equal(items.find((x) => x.address === 'macbook/t1mr')?.tabLabel, '큐라');
  assert.equal(items.find((x) => x.address === 'macbook/t1ss')?.tabLabel, '어드민');
  assert.equal(items.find((x) => x.address === 'macbook/t1t0')?.tabLabel, '');
  assert.equal(items.find((x) => x.address === 'macbook/t1t0')?.detail, 'Add artifact review');
  assert.equal(resolveCustomTabLabel({ address: 'win/t2mw', where: 'seoul-dengoku / 캐릭터 만들기' }), '캐릭터 만들기');
});
