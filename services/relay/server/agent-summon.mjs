import { parseScreenTranscript } from './transcript.mjs';

const cleanWs = (raw) => String(raw || '').trim().replace(/^#+\s*/, '');

const bareOf = (addr) => {
  const s = String(addr || '').trim();
  const i = s.indexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
};

export const buildCrossAgentSummonText = ({ fromAddress = '', fromWorkspace = '', prompt = '', contextSummary = '' }) => {
  const fromScope = [cleanWs(fromWorkspace), fromAddress].filter(Boolean).join(' · ');
  const lines = [`[크로스 에이전트 요청 · from ${fromScope || 'chat'}]`];
  if (contextSummary) lines.push(`최근 맥락: ${String(contextSummary).trim().slice(0, 420)}`);
  lines.push(`요청: ${String(prompt).trim()}`);
  lines.push('(이 요청에 대한 핵심 답변을 간결하게 작성해 주세요.)');
  return lines.join('\n');
};

const extractLastAgentReply = (turns = [], rawScreen = '') => {
  const list = Array.isArray(turns) && turns.length > 0 ? turns : parseScreenTranscript(rawScreen);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const tn = list[i];
    if (!tn || tn.role === 'user') continue;
    const txt = String(tn.text || '').trim();
    if (txt) return { count: list.length, text: txt };
  }
  return { count: list.length, text: '' };
};

export const resolveSummonTarget = (terminals = [], { targetAddress = '', targetWorkspace = '', fromAddress = '' } = {}) => {
  const live = (Array.isArray(terminals) ? terminals : []).filter(
    (t) => t?.address && t.isAgent !== false && !t.isDoriInternal && t.address !== fromAddress,
  );
  const wantAddr = String(targetAddress || '').trim();
  if (wantAddr) {
    const exact = live.find((t) => t.address === wantAddr || bareOf(t.address) === wantAddr);
    if (exact) return exact;
  }
  const wantWs = cleanWs(targetWorkspace).toLowerCase();
  if (wantWs) {
    const slash = wantWs.indexOf('/');
    const mach = slash > 0 ? wantWs.slice(0, slash) : '';
    const wsOnly = slash > 0 ? wantWs.slice(slash + 1) : wantWs;
    const matched = live.filter((t) => {
      const tMach = String(t.machine || '').toLowerCase();
      const tWs = cleanWs(t.workspace || '').toLowerCase();
      const tName = String(t.displayName || t.name || '').toLowerCase();
      if (mach && tMach !== mach) return false;
      return tWs === wsOnly || tName === wsOnly;
    });
    if (matched.length > 0) {
      return matched.find((t) => !t.isSubAgent && t.status !== 'blocked')
        || matched.find((t) => !t.isSubAgent)
        || matched[0];
    }
  }
  return null;
};

export const handleAgentSummon = async ({ body, bridge }) => {
  const prompt = String(body?.prompt || '').trim();
  if (!prompt) return { status: 400, payload: { ok: false, error: 'prompt required' } };
  const fromAddress = String(body?.fromAddress || body?.sessionAddress || '').trim();
  const fromWorkspace = String(body?.fromWorkspace || body?.workspace || '').trim();
  const terminals = bridge.listTerminals ? await bridge.listTerminals() : [];
  const target = resolveSummonTarget(terminals, {
    targetAddress: String(body?.targetAddress || '').trim(),
    targetWorkspace: String(body?.targetWorkspace || '').trim(),
    fromAddress,
  });
  if (!target) {
    return { status: 404, payload: { ok: false, error: '대상 라이브 에이전트를 찾을 수 없습니다.' } };
  }

  let baselineTurnCount = 0;
  let baselineLastText = '';
  try {
    const raw = bridge.readScreen ? await bridge.readScreen(target.address, 100) : '';
    const nat = bridge.probeNative ? await bridge.probeNative(target, false, raw).catch(() => null) : null;
    const snap = extractLastAgentReply(nat?.turns || [], raw);
    baselineTurnCount = snap.count;
    baselineLastText = snap.text.slice(0, 240);
  } catch {}

  const invocationId = String(body?.invocationId || '').trim()
    || `xs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const bridgedText = buildCrossAgentSummonText({
    fromAddress,
    fromWorkspace,
    prompt,
    contextSummary: String(body?.contextSummary || '').trim(),
  });
  const sent = await bridge.sendText(target.address, bridgedText, true);
  if (sent?.code !== 0) {
    return {
      status: 502,
      payload: { ok: false, error: String(sent?.stderr || sent?.stdout || '대상 에이전트 전송 실패').trim() },
    };
  }
  const targetWorkspace = cleanWs(target.workspace || '');
  const targetLabel = targetWorkspace ? `#${targetWorkspace} (${target.address})` : target.address;
  return {
    status: 200,
    payload: {
      ok: true,
      invocationId,
      targetAddress: target.address,
      targetLabel,
      targetWorkspace,
      targetMachine: target.machine || '',
      baselineTurnCount,
      baselineLastText,
      sentAt: Date.now(),
    },
  };
};

export const handleAgentSummonPoll = async ({ url, bridge }) => {
  const address = String(url.searchParams.get('address') || '').trim();
  if (!address) return { status: 400, payload: { ok: false, error: 'address required' } };
  const baseCount = Number(url.searchParams.get('baselineTurnCount') || 0);
  const baseText = String(url.searchParams.get('baselineLastText') || '').trim();
  const list = bridge.listTerminals ? await bridge.listTerminals(true) : [];
  const target = list.find((t) => t.address === address) || { address, provider: 'generic', status: 'idle' };
  const raw = bridge.readScreen ? await bridge.readScreen(address, 120) : '';
  const nat = bridge.probeNative ? await bridge.probeNative(target, true, raw).catch(() => null) : null;
  const snap = extractLastAgentReply(nat?.turns || [], raw);
  const isNewReply = Boolean(
    snap.text
    && (snap.count > baseCount || (baseText && snap.text.slice(0, 240) !== baseText) || (!baseText && snap.count > 0)),
  );
  const working = String(target.status || '').toLowerCase() === 'working';
  const ready = Boolean(isNewReply && !working);
  return {
    status: 200,
    payload: {
      ok: true,
      targetAddress: address,
      status: target.status || 'idle',
      ready,
      hasNewText: isNewReply,
      reply: isNewReply ? snap.text : '',
      turnCount: snap.count,
    },
  };
};
