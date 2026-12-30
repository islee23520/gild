import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePaneLabel, summarizeMultiPaneMeta } from '../mods/chat-layout/lib/sidebar-panes.js';

test('summarizeMultiPaneMeta summarizes 2 and 3+ agent panes with real session names while keeping portrait avatar metadata', () => {
  const s1 = { address: 't1', name: 'AGY', tabLabel: '캐릭터 만들기', program: { key: 'agy', name: 'AGY' }, status: 'idle' };
  const s2 = { address: 't2', name: 'Codex', tabLabel: '게임 만들기', program: { key: 'codex', name: 'Codex' }, status: 'working' };
  const s3 = { address: 't3', name: 'Claude', tabLabel: '큐라', program: { key: 'claude', name: 'Claude' }, status: 'blocked' };

  const store = {
    byAddress: {
      t1: { teammateId: 'sora', displayName: 'Alpha', role: 'Lead', isCustom: true },
      t2: { teammateId: 'mina', displayName: 'Beta', role: 'Builder', isCustom: true },
      t3: { teammateId: 'leo', displayName: 'Gamma', role: 'Reviewer', isCustom: true },
    },
  };

  const l1 = resolvePaneLabel(s1, store);
  const l2 = resolvePaneLabel(s2, store);
  assert.equal(l1.name, '캐릭터 만들기');
  assert.equal(l2.name, '게임 만들기');
  assert.equal(l1.tm?.id, 'sora');
  assert.equal(l2.tm?.id, 'mina');
  assert.equal(l1.role, 'AGY');
  assert.equal(summarizeMultiPaneMeta([s1, s2], store), '캐릭터 만들기, 게임 만들기 · 작업 1');
  assert.equal(summarizeMultiPaneMeta([s1, s2, s3], store), '캐릭터 만들기, 게임 만들기 외 1명 · 대기 1');
  assert.equal(
    summarizeMultiPaneMeta([{ ...s1, status: 'done' }, { ...s2, status: 'idle' }], store),
    '캐릭터 만들기, 게임 만들기 · 2 페인',
  );
});
