import { parseScreenTranscript } from './transcript.mjs';

const cleanWs = (raw) => String(raw || '').trim().replace(/^#+\s*/, '');

const bareOf = (addr) => {
  const s = String(addr || '').trim();
  const i = s.indexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
};

export const buildCrossAgentSummonText = ({ fromAddress = '', fromWorkspace = '', prompt = '', contextSummary = '', refId = '' }) => {
  const fromScope = [cleanWs(fromWorkspace), fromAddress].filter(Boolean).join(' · ');
  const refPart = refId ? ` | ref:${refId}` : '';
  const lines = [`[크로스 에이전트 요청 · from ${fromScope || 'chat'}${refPart}]`];
  if (contextSummary) lines.push(`최근 맥락: ${String(contextSummary).trim().slice(0, 420)}`);
  lines.push(`요청: ${String(prompt).trim()}`);
  lines.push('(이 요청에 대한 핵심 답변을 간결하게 작성해 주세요.)');
  return lines.join('\n');
};

export const extractAnchoredAgentReply = ({
  turns = [], rawScreen = '', refId = '', baseCount = 0, baseText = '', fromConvId = '', probeConvId = '',
} = {}) => {
  const fc = String(fromConvId || '').trim();
  const pc = String(probeConvId || '').trim();
  const collision = Boolean(fc && pc && fc === pc);
  const safeTurns = collision ? [] : (Array.isArray(turns) ? turns : []);
  const refTag = refId ? `ref:${refId}` : '';

  if (safeTurns.length > 0) {
    if (refTag) {
      let anchorIdx = -1;
      for (let i = safeTurns.length - 1; i >= 0; i -= 1) {
        if (safeTurns[i]?.role === 'user' && String(safeTurns[i]?.text || '').includes(refTag)) {
          anchorIdx = i;
          break;
        }
      }
      if (anchorIdx >= 0) {
        for (let i = safeTurns.length - 1; i > anchorIdx; i -= 1) {
          const tn = safeTurns[i];
          if (!tn || tn.role === 'user') continue;
          const txt = String(tn.text || '').trim();
          if (txt) return { count: safeTurns.length, text: txt, isNew: true, anchored: true, collision: false };
        }
        return { count: safeTurns.length, text: '', isNew: false, anchored: true, collision: false };
      }
      if (safeTurns.some((t) => t?.role === 'user')) {
        return { count: safeTurns.length, text: '', isNew: false, anchored: false, collision: false };
      }
    }
    for (let i = safeTurns.length - 1; i >= 0; i -= 1) {
      const tn = safeTurns[i];
      if (!tn || tn.role === 'user') continue;
      const txt = String(tn.text || '').trim();
      if (txt) {
        const isNew = Boolean(safeTurns.length > baseCount || (baseText && txt.slice(0, 240) !== baseText) || (!baseText && safeTurns.length > 0));
        return { count: safeTurns.length, text: txt, isNew, anchored: false, collision: false };
      }
    }
    return { count: safeTurns.length, text: '', isNew: false, anchored: false, collision: false };
  }

  let screenSlice = String(rawScreen || '');
  if (refTag) {
    const idx = screenSlice.lastIndexOf(refTag);
    if (idx >= 0) screenSlice = screenSlice.slice(idx + refTag.length);
    else if (collision) return { count: 0, text: '', isNew: false, anchored: false, collision: true };
  }
  const scrTurns = parseScreenTranscript(screenSlice);
  for (let i = scrTurns.length - 1; i >= 0; i -= 1) {
    const tn = scrTurns[i];
    if (!tn || tn.role === 'user') continue;
    const txt = String(tn.text || '').trim();
    if (txt) {
      const isNew = Boolean(refTag ? true : (scrTurns.length > baseCount || (baseText && txt.slice(0, 240) !== baseText) || (!baseText && scrTurns.length > 0)));
      return { count: scrTurns.length, text: txt, isNew, anchored: Boolean(refTag && String(rawScreen || '').includes(refTag)), collision };
    }
  }
  return { count: scrTurns.length, text: '', isNew: false, anchored: false, collision };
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

  const richTarget = bridge.enrichTerminal ? await bridge.enrichTerminal(target, true).catch(() => target) : target;
  let fromConvId = String(body?.fromConvId || '').trim();
  if (!fromConvId && fromAddress) {
    const hostTm = terminals.find((t) => t.address === fromAddress);
    if (hostTm && bridge.probeNative) {
      const hostRaw = bridge.readScreen ? await bridge.readScreen(fromAddress, 60).catch(() => '') : '';
      const hostNat = await bridge.probeNative(hostTm, false, hostRaw).catch(() => null);
      fromConvId = String(hostNat?.convId || '').trim();
    }
  }

  let baselineTurnCount = 0;
  let baselineLastText = '';
  try {
    const raw = bridge.readScreen ? await bridge.readScreen(richTarget.address, 100) : '';
    const nat = bridge.probeNative ? await bridge.probeNative(richTarget, false, raw).catch(() => null) : null;
    const snap = extractAnchoredAgentReply({ turns: nat?.turns || [], rawScreen: raw, fromConvId, probeConvId: nat?.convId || '' });
    baselineTurnCount = snap.count;
    baselineLastText = snap.text.slice(0, 240);
  } catch {}

  const invocationId = String(body?.invocationId || '').trim()
    || `xs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const refId = invocationId.slice(-8);
  const bridgedText = buildCrossAgentSummonText({
    fromAddress,
    fromWorkspace,
    prompt,
    contextSummary: String(body?.contextSummary || '').trim(),
    refId,
  });
  const sent = await bridge.sendText(richTarget.address, bridgedText, true);
  if (sent?.code !== 0) {
    return {
      status: 502,
      payload: { ok: false, error: String(sent?.stderr || sent?.stdout || '대상 에이전트 전송 실패').trim() },
    };
  }
  const targetWorkspace = cleanWs(richTarget.workspace || '');
  const targetLabel = targetWorkspace ? `#${targetWorkspace} (${richTarget.address})` : richTarget.address;
  return {
    status: 200,
    payload: {
      ok: true,
      invocationId,
      refId,
      fromConvId,
      targetAddress: richTarget.address,
      targetLabel,
      targetWorkspace,
      targetMachine: richTarget.machine || '',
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
  const refId = String(url.searchParams.get('refId') || '').trim();
  const fromConvId = String(url.searchParams.get('fromConvId') || '').trim();
  const list = bridge.listTerminals ? await bridge.listTerminals(true) : [];
  const rawTarget = list.find((t) => t.address === address) || { address, provider: 'generic', status: 'idle' };
  const target = bridge.enrichTerminal ? await bridge.enrichTerminal(rawTarget, true).catch(() => rawTarget) : rawTarget;
  const raw = bridge.readScreen ? await bridge.readScreen(address, 120) : '';
  const nat = bridge.probeNative ? await bridge.probeNative(target, true, raw).catch(() => null) : null;
  const snap = extractAnchoredAgentReply({
    turns: nat?.turns || [], rawScreen: raw, refId, baseCount, baseText, fromConvId, probeConvId: nat?.convId || '',
  });
  const working = String(target.status || '').toLowerCase() === 'working';
  const ready = Boolean(snap.isNew && snap.text && !working);
  return {
    status: 200,
    payload: {
      ok: true,
      targetAddress: address,
      status: target.status || 'idle',
      ready,
      hasNewText: Boolean(snap.isNew && snap.text),
      reply: snap.isNew ? snap.text : '',
      turnCount: snap.count,
      anchored: snap.anchored,
    },
  };
};
