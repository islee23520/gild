import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePaneLabel, summarizeMultiPaneMeta } from '../mods/chat-layout/lib/sidebar-panes.js';

test('summarizeMultiPaneMeta summarizes 2 and 3+ agent panes with status priority', () => {
  const s1 = { address: 't1', name: 'AGY', program: { key: 'agy', name: 'AGY' }, status: 'idle' };
  const s2 = { address: 't2', name: 'Codex', program: { key: 'codex', name: 'Codex' }, status: 'working' };
  const s3 = { address: 't3', name: 'Claude', program: { key: 'claude', name: 'Claude' }, status: 'blocked' };

  const store = {
    byAddress: {
      t1: { teammateId: 'sora', displayName: 'Alpha', role: 'Lead', isCustom: true },
      t2: { teammateId: 'mina', displayName: 'Beta', role: 'Builder', isCustom: true },
      t3: { teammateId: 'leo', displayName: 'Gamma', role: 'Reviewer', isCustom: true },
    },
  };

  const l1 = resolvePaneLabel(s1, store);
  const l2 = resolvePaneLabel(s2, store);
  assert.equal(l1.name, 'Sora');
  assert.equal(l2.name, 'Mina');
  assert.equal(l1.role, 'AGY');
  assert.equal(summarizeMultiPaneMeta([s1, s2], store), 'Sora, Mina · 작업 1');
  assert.equal(summarizeMultiPaneMeta([s1, s2, s3], store), 'Sora, Mina 외 1명 · 대기 1');
  assert.equal(
    summarizeMultiPaneMeta([{ ...s1, status: 'done' }, { ...s2, status: 'idle' }], store),
    'Sora, Mina · 2 페인',
  );
});
