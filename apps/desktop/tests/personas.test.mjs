import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  PERSONAS_KEY,
  PERSONA_COLOR_COUNT,
  PERSONA_ICONS,
  PERSONA_NAMES,
  buildPersonaEditorSavePatch,
  formatPersonaOutboundText,
  hashString,
  hydratePersonas,
  inferSessionRole,
  makeMonogram,
  normalizePersonaOverride,
  normalizePersonaStore,
  rerollPersona,
  resetPersona,
  resolveProjectPersonas,
  resolveSessionPersona,
  savePersonas,
  slugifyHandle,
  upsertPersonaOverride,
} from '../mods/chat-layout/lib/personas.js';

test('hashString, slugifyHandle, and makeMonogram handle English, Korean, and edge inputs', () => {
  assert.equal(hashString('node-a/pane-1'), hashString('node-a/pane-1'));
  assert.notEqual(hashString('node-a/pane-1'), hashString('node-a/pane-2'));
  assert.ok(Number.isInteger(hashString('anything')) && hashString('anything') >= 0);

  assert.equal(slugifyHandle('@Nova Prime!'), 'nova-prime');
  assert.equal(slugifyHandle('김철수 팀장'), '김철수-팀장');
  assert.equal(slugifyHandle('@@@   '), 'agent');
  assert.equal(slugifyHandle('___', 'fallback_name'), '___');
  assert.equal(slugifyHandle('a'.repeat(40)), 'a'.repeat(24));

  assert.equal(makeMonogram('Nova'), 'NO');
  assert.equal(makeMonogram('Nova Prime'), 'NP');
  assert.equal(makeMonogram('김철수'), '김철');
  assert.equal(makeMonogram('하늘 구름'), '하구');
  assert.equal(makeMonogram(''), '?');
});

test('inferSessionRole detects neutral runtime roles and fallbacks', () => {
  assert.equal(inferSessionRole({ program: { key: 'agy', name: 'antigravity' } }), 'AGY');
  assert.equal(inferSessionRole({ tmTemplate: 'codex-sol' }), 'Codex');
  assert.equal(inferSessionRole({ app: 'omo' }), 'OmO');
  assert.equal(inferSessionRole({ program: { name: 'claude-code' } }), 'Claude');
  assert.equal(inferSessionRole({ doriHcKind: 'worker' }), 'Worker');
  assert.equal(inferSessionRole({ isShell: true, program: { name: 'zsh' } }), 'Shell');
  assert.equal(inferSessionRole({ program: { name: 'Python' } }), 'Python');
  assert.equal(inferSessionRole(null), 'Session');
});

test('resolveSessionPersona uses role-based short name (never workspace name) and avoids collisions across >25 sessions', () => {
  const s = { address: 'host-a/pane-1', name: 'agent-1', spaceName: 'marines-vs-bugs', program: { key: 'codex', name: 'codex' } };
  const p1 = resolveSessionPersona(s);
  const p2 = resolveSessionPersona(s);
  assert.deepEqual(p1, p2);
  assert.equal(p1.shortAddr, 'pane-1');
  assert.equal(p1.runtime, 'Codex');
  assert.equal(p1.avatarIcon, 'monogram');
  assert.equal(p1.isCustom, false);
  assert.equal(p1.displayName, 'Codex');
  assert.equal(p1.monogram, 'CX');
  assert.ok(p1.colorIdx >= 0 && p1.colorIdx < PERSONA_COLOR_COUNT);

  const uiAgent = resolveSessionPersona({ address: 'host-a/pane-ui', name: 'antigravity', spaceName: 'herdr-chat-layout', title: 'Redesign sidebar layout UI', program: { key: 'agy', name: 'antigravity' } });
  assert.equal(uiAgent.displayName, 'Redesign sidebar layout');
  assert.equal(uiAgent.role, '');

  // Generic labels including Resume conversation <uuid> and claude-code must not leak as session display names.
  const uuidSess = resolveSessionPersona({
    address: 'host-a/pane-uuid',
    name: 'antigravity',
    tabLabel: 'Resume conversation 12345678-1234-1234-1234-1234567890ab',
    title: 'Resume conversation 12345678-1234-1234-1234-1234567890ab',
    program: { key: 'agy', name: 'antigravity' },
  });
  assert.equal(uuidSess.displayName, 'AGY');
  const claudeCodeSess = resolveSessionPersona({
    address: 'host-a/pane-cc',
    name: 'claude-code',
    tabLabel: 'claude-code',
    program: { key: 'claude', name: 'claude-code' },
  });
  assert.equal(claudeCodeSess.displayName, 'Claude');

  const sameProj = resolveProjectPersonas([
    { address: 'host-a/pane-a', name: 'antigravity', spaceName: 'herdr-chat-layout', tabLabel: 'Chat theme', program: { key: 'agy', name: 'antigravity' } },
    { address: 'host-a/pane-b', name: 'codex', spaceName: 'herdr-chat-layout', tabLabel: 'Mobile APK', program: { key: 'codex', name: 'codex' } },
  ]);
  assert.equal(sameProj.get('host-a/pane-a').displayName, 'Chat theme');
  assert.equal(sameProj.get('host-a/pane-b').displayName, 'Mobile APK');

  const sessions = Array.from({ length: 30 }, (_, i) => ({
    address: `host-a/pane-${String(i).padStart(2, '0')}`,
    name: `worker-${i}`,
    program: { key: 'codex', name: 'codex' },
  }));
  const mapA = resolveProjectPersonas(sessions);
  const mapB = resolveProjectPersonas([...sessions].reverse());
  assert.equal(mapA.size, 30);
  const namesA = [...mapA.values()].map((p) => p.displayName);
  const handlesA = [...mapA.values()].map((p) => p.handle);
  assert.equal(new Set(namesA).size, 30);
  assert.equal(new Set(handlesA).size, 30);
  assert.deepEqual([...mapA.keys()], [...mapB.keys()]);
  assert.deepEqual(namesA, [...mapB.values()].map((p) => p.displayName));
});

test('upsertPersonaOverride, rerollPersona, and resetPersona manage persona lifecycle', () => {
  const session = { address: 'host-a/pane-9', name: 'runner', program: { key: 'agy', name: 'antigravity' } };
  const base = resolveSessionPersona(session);

  let store = upsertPersonaOverride(null, session.address, {
    displayName: '하늘별',
    handle: 'sky_star',
    role: 'Architect',
    bio: 'Leads UI system design',
    colorIdx: 3,
    teammateId: 'sora',
    avatarIcon: PERSONA_ICONS[1],
    includeContext: true,
  });
  const custom = resolveSessionPersona(session, store);
  assert.equal(custom.isCustom, true);
  assert.equal(custom.displayName, 'runner');
  assert.equal(custom.role, '');
  assert.equal(custom.bio, '');
  assert.equal(custom.teammateId, 'sora');
  assert.equal(custom.colorIdx, 3);
  assert.equal(custom.avatarIcon, 'sparkles');
  assert.equal(custom.includeContext, false);

  store = rerollPersona(store, session, new Set([base.displayName.toLowerCase()]));
  const rerolled = resolveSessionPersona(session, store);
  assert.equal(rerolled.role, '');
  assert.equal(rerolled.bio, '');
  assert.equal(rerolled.includeContext, false);
  assert.equal(rerolled.colorIdx, 4);

  store = resetPersona(store, session.address);
  const reset = resolveSessionPersona(session, store);
  assert.equal(reset.isCustom, false);
  assert.deepEqual(reset, base);
});

test('normalizePersonaStore enforces 200-entry cap and handles malformed input', () => {
  assert.deepEqual(normalizePersonaStore(null), { version: 1, byAddress: {} });
  assert.deepEqual(normalizePersonaStore({ byAddress: { '': {}, ok: null, bad: 'str' } }), { version: 1, byAddress: {} });
  const ov = normalizePersonaOverride({ colorIdx: 99, avatarIcon: 'invalid', seedOffset: -3, updatedAt: 'bad' });
  assert.equal(ov.colorIdx, null);
  assert.equal(ov.avatarIcon, '');
  assert.equal(ov.seedOffset, 0);
  assert.equal(ov.updatedAt, 0);

  const many = {};
  for (let i = 0; i < 215; i += 1) {
    many[`host-a/p-${i}`] = { displayName: `Bot-${i}`, updatedAt: 1000 + i };
  }
  const normalized = normalizePersonaStore({ version: 1, byAddress: many });
  const keys = Object.keys(normalized.byAddress);
  assert.equal(keys.length, 200);
  assert.equal('host-a/p-0' in normalized.byAddress, false);
  assert.equal('host-a/p-14' in normalized.byAddress, false);
  assert.equal('host-a/p-15' in normalized.byAddress, true);
  assert.equal('host-a/p-214' in normalized.byAddress, true);
});

test('formatPersonaOutboundText sends user message cleanly without fake persona context framing', () => {
  const persona = { displayName: 'Nova', role: 'Reviewer', bio: 'Checks edge cases', includeContext: true };
  assert.equal(formatPersonaOutboundText('Please inspect diff', persona), 'Please inspect diff');
  assert.equal(formatPersonaOutboundText('', persona), '');
  assert.equal(formatPersonaOutboundText('Hello', { ...persona, includeContext: false }), 'Hello');
});

test('hydratePersonas and savePersonas round-trip persisted persona store', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hcl-personas-'));
  try {
    const shared = new Map();
    const setShared = (k, v) => shared.set(k, v);
    const appHome = () => tmp;
    const readTextFile = async (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
    const store = upsertPersonaOverride(null, 'host-a/pane-1', { displayName: 'Sora', role: 'Planner' });

    const saved = await savePersonas(store, { appHome, fs: fs.promises, setShared });
    assert.equal(saved.byAddress['host-a/pane-1'].displayName, 'Sora');
    assert.equal(shared.get(PERSONAS_KEY).byAddress['host-a/pane-1'].displayName, 'Sora');

    shared.clear();
    const hydrated = await hydratePersonas({ appHome, readTextFile, setShared, checking: () => false });
    assert.equal(hydrated.byAddress['host-a/pane-1'].displayName, 'Sora');
    assert.equal(hydrated.byAddress['host-a/pane-1'].role, 'Planner');
    assert.equal(shared.get(PERSONAS_KEY).byAddress['host-a/pane-1'].displayName, 'Sora');

    const duringCheck = await hydratePersonas({ appHome, readTextFile, setShared, checking: () => true });
    assert.deepEqual(duringCheck, { version: 1, byAddress: {} });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveSessionPersona keeps portrait/color customization while leaving fake roles empty', () => {
  const session = { address: 'host-a/t1', name: 'Antigravity', program: { key: 'agy', name: 'antigravity' } };
  const dutyMapV1 = { 'host-a/t1': { role: '', sessionTitle: '초기 미션 담당 업무 설명', duty: '초기 미션 담당 업무 설명' } };
  const dutyMapV2 = { 'host-a/t1': { role: '', sessionTitle: '새 작업 담당 업무 설명', duty: '새 작업 담당 업무 설명' } };

  const patch = buildPersonaEditorSavePatch({
    existingOverride: null,
    colorIdx: 5,
    teammateId: 'mina',
    avatarIcon: 'monogram',
    colorTouched: true,
  });
  let store = upsertPersonaOverride(null, session.address, patch);
  const p1 = resolveSessionPersona(session, store, null, null, dutyMapV1);
  assert.equal(p1.role, '');
  assert.equal(p1.sessionTitle, '초기 미션 담당 업무 설명');
  assert.equal(p1.teammateId, 'mina');
  assert.equal(p1.colorIdx, 5);

  const p2 = resolveSessionPersona(session, store, null, null, dutyMapV2);
  assert.equal(p2.role, '');
  assert.equal(p2.sessionTitle, '새 작업 담당 업무 설명');
  assert.equal(p2.provider, 'agy');
  assert.equal(p2.program?.key, 'agy');
});
