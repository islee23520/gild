import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDoriSummonBridgeText, handleDoriSummon } from '../server/artifact-review.mjs';

test('buildDoriSummonBridgeText includes workspace, title, context, and prompt cleanly', () => {
  const txt = buildDoriSummonBridgeText({
    sessionAddress: 'local/t1a',
    workspace: 'herdr-chat-mobile',
    sessionTitle: 'Messenger redesign',
    machine: 'local',
    prompt: '릴리즈 상태 확인해줘',
    contextSummary: 'User: 체크해줘 | Agent: 59/59 통과',
  });
  assert.match(txt, /\[세션 합류 · herdr-chat-mobile · local\]/);
  assert.match(txt, /제목: Messenger redesign/);
  assert.match(txt, /최근 맥락: User: 체크해줘/);
  assert.match(txt, /요청: 릴리즈 상태 확인해줘/);
});

test('handleDoriSummon routes inline prompt to Direct Bot and validates missing prompt / absent dori', async () => {
  const sent = [];
  const bridge = {
    listMachines: async () => [{ name: null, status: 'ready' }],
    getDori: async () => ({ address: 'dori://local', label: 'Direct Bot', machine: null }),
    sendDori: async (dori, text) => {
      sent.push({ dori, text });
      return { ok: true, reply: '확인했습니다.' };
    },
  };

  const bad = await handleDoriSummon({ body: { sessionAddress: 'local/t1a', prompt: '   ' }, bridge });
  assert.equal(bad.status, 400);

  const ok = await handleDoriSummon({
    body: { sessionAddress: 'local/t1a', workspace: 'demo', prompt: '도움 부탁해', contextSummary: 'ctx' },
    bridge,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.payload.ok, true);
  assert.equal(ok.payload.reply, '확인했습니다.');
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /\[세션 합류 · demo\]/);

  const noDori = await handleDoriSummon({
    body: { sessionAddress: 'local/t1a', prompt: '안녕' },
    bridge: { listMachines: async () => [], getDori: async () => null, sendDori: async () => ({ ok: false }) },
  });
  assert.equal(noDori.status, 404);
});
