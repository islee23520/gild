import { bareAddr } from './format.js';
import { isRealAgent } from './channels.js';
import { appendDoriSummonTurn } from './dori-summon.js';
import { collectDoriManagedAddresses } from './dori-visibility.js';
import { buildSessionMentionCandidates, buildSpaceMentionCandidates } from './mentions.js';
import { enrichTargetWithHcMeta } from './probe-meta.js';
import { attachSummonRef, extractAnchoredReply } from './summon-anchor.js';
import { isUnassignedAgentTerminal } from './unassigned-hc.js';

const cleanTag = (raw) => String(raw || '').trim().replace(/^[#@]+/, '');
const norm = (s) => cleanTag(s).toLowerCase();

const isRealAgentSessionCand = (c, termByAddr, agentByAddr) => {
  const addr = String(c?.primaryAddr || '').trim();
  if (!addr) return false;
  const ag = agentByAddr.get(addr);
  if (ag) return isRealAgent(ag);
  const tm = termByAddr.get(addr);
  if (tm) return isUnassignedAgentTerminal(tm);
  return Boolean(c.agent);
};

export const buildCrossAgentCandidates = ({
  liveTerminals = [], allAgents = [], spaceList = [], allPanes = [],
  currentAddress = '', doriInfo = null, doriHcData = null, hiddenAddrs = null, includeSpaces = true,
} = {}) => {
  const effHidden = hiddenAddrs || collectDoriManagedAddresses({ doriInfo, hcData: doriHcData, liveTerminals });
  const termByAddr = new Map((Array.isArray(liveTerminals) ? liveTerminals : []).map((t) => [t?.address, t]));
  const agentByAddr = new Map((Array.isArray(allAgents) ? allAgents : []).map((a) => [a?.address, a]));
  const rawSessions = buildSessionMentionCandidates({
    liveTerminals, allAgents, spaceList, currentAddress, doriInfo, doriHcData, hiddenAddrs: effHidden,
  }).filter((c) => isRealAgentSessionCand(c, termByAddr, agentByAddr));
  const rawSpaces = includeSpaces
    ? buildSpaceMentionCandidates({
        spaceList, allPanes, allAgents, liveTerminals, doriInfo, doriHcData, hiddenAddrs: effHidden,
      }).filter((sp) => sp.primaryAddr && isRealAgentSessionCand(sp, termByAddr, agentByAddr))
    : [];
  return { spaces: rawSpaces, sessions: rawSessions, termByAddr, agentByAddr };
};

export const parseCrossAgentSummon = (rawText, opts = {}) => {
  const text = String(rawText ?? '').trim();
  const m = text.match(/^([#@])([^\s#@]+)\s+([\s\S]+)$/);
  if (!m) return null;
  const sigil = m[1];
  const rawTag = String(m[2] || '').trim();
  const prompt = String(m[3] || '').trim();
  if (!rawTag || !prompt) return null;
  if (sigil === '@' && /\.[a-z0-9]{1,8}$/i.test(rawTag) && rawTag.includes('/')) return null;

  const { spaces, sessions, termByAddr, agentByAddr } = buildCrossAgentCandidates(opts);
  const curAddr = String(opts.currentAddress || '').trim();
  const key = norm(rawTag);

  let hit = sessions.find((s) => s.primaryAddr !== curAddr && (
    norm(s.primaryAddr) === key || norm(bareAddr(s.primaryAddr)) === key
  ));
  if (!hit) {
    hit = spaces.find((sp) => sp.primaryAddr !== curAddr && (
      norm(sp.tag) === key || norm(sp.name) === key
    ));
  }
  if (!hit) {
    hit = sessions.find((s) => s.primaryAddr !== curAddr && (
      norm(s.name) === key || norm(s.where) === key
    ));
  }
  if (!hit || !hit.primaryAddr || hit.primaryAddr === curAddr) return null;

  const targetAddr = hit.primaryAddr;
  const tm = termByAddr.get(targetAddr) || null;
  const ag = agentByAddr.get(targetAddr) || null;
  const ws = cleanTag(hit.kind === 'session' ? (hit.where || hit.name) : hit.name);
  const label = ws && ws !== targetAddr ? `#${ws} (${targetAddr})` : `#${targetAddr}`;
  return {
    sigil,
    rawTag,
    prompt,
    targetAddress: targetAddr,
    targetWorkspace: ws,
    targetLabel: label,
    targetMachine: hit.machineRaw || (targetAddr.includes('/') ? targetAddr.split('/')[0] : ''),
    targetItem: {
      address: targetAddr, machine: hit.machineRaw || null,
      cwd: hit.folder || tm?.foreground?.cwd || tm?.cwd || ag?.cwd || '',
      fgPid: tm?.foreground?.pid || ag?.fgPid || null,
      fgArgv: Array.isArray(tm?.foreground?.argv) ? tm.foreground.argv : (Array.isArray(tm?.argv) ? tm.argv : null),
      createdMs: tm?.created_ms || ag?.createdMs || null,
      title: String(tm?.title || ag?.title || '').trim() || null,
      statusTitle: String((typeof tm?.status === 'object' ? tm.status?.title : '') || ag?.statusTitle || tm?.title || ag?.title || '').trim() || null,
      spaceName: ws, name: hit.name || ws || targetAddr,
      program: ag?.program || tm?.program || null,
      status: (typeof tm?.status === 'string' ? tm.status : tm?.status?.state) || hit.status || 'idle',
      isAgent: true,
    },
  };
};

export const buildCrossAgentBridgeText = ({ fromTarget, prompt, turns = [] }) => {
  const fromScope = [fromTarget?.spaceName || fromTarget?.name || '', fromTarget?.address || ''].filter(Boolean).join(' · ');
  const recent = (Array.isArray(turns) ? turns : []).slice(-4)
    .map((tn) => {
      const txt = String(tn?.text || '').trim().replace(/\s+/g, ' ');
      return txt ? `${tn.role === 'user' ? 'User' : 'Agent'}: ${txt.slice(0, 140)}` : '';
    })
    .filter(Boolean)
    .join(' | ');
  const lines = [`[크로스 에이전트 요청 · from ${fromScope || 'session'}]`];
  if (recent) lines.push(`최근 맥락: ${recent.slice(0, 420)}`);
  lines.push(`요청: ${String(prompt || '').trim()}`);
  lines.push('(이 요청에 대한 핵심 답변을 간결하게 작성해 주세요.)');
  return lines.join('\n');
};

export const dispatchCrossAgentSummon = ({
  view, fromTarget, fromConvId = '', summon, text, cx, hc, terminals, shared, setShared, appHome, fs, notify,
  probeFn = null, detectProviderFn = null,
}) => {
  const deps = { shared, setShared, appHome, fs };
  const invocationId = `xs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const refId = invocationId.slice(-8);
  const hostConvId = String(fromConvId || view?.nativeData?.get?.(fromTarget?.address)?.convId || '');
  const targetAddr = summon.targetAddress;
  const targetLabel = summon.targetLabel;
  appendDoriSummonTurn(view, fromTarget.address, {
    id: `${invocationId}:user-call`,
    invocationId,
    source: 'agent-summon',
    kind: 'user-call',
    fromRole: 'owner',
    toRole: 'peer-agent',
    senderId: 'owner',
    recipientId: targetAddr,
    senderLabel: 'You',
    recipientLabel: targetLabel,
    targetAddress: targetAddr,
    targetWorkspace: summon.targetWorkspace,
    replyToId: invocationId,
    promptPreview: summon.prompt,
    text,
  }, deps);
  view.sending = true;
  cx.notify();
  view.scrollToBottom?.(cx, true);

  const recentTurns = view.transcripts?.get?.(fromTarget.address)?.turns || [];
  const bridged = attachSummonRef(summon.bridgedText || buildCrossAgentBridgeText({ fromTarget, prompt: summon.prompt, turns: recentTurns }), refId);

  cx.spawn(async (ncx) => {
    let baseSnap = { count: 0, text: '' };
    try {
      const richTarget = await enrichTargetWithHcMeta(summon.targetItem, hc, { force: true });
      const preScr = await hc(['read', '--lines', '100', targetAddr]).catch(() => null);
      const preRaw = preScr?.code === 0 ? (preScr.stdout || '') : '';
      const prov = detectProviderFn ? detectProviderFn(richTarget) : 'generic';
      const preNat = (prov !== 'generic' && probeFn) ? await probeFn(richTarget, preRaw, []).catch(() => null) : null;
      baseSnap = extractAnchoredReply({ turns: preNat?.turns || [], rawScreen: preRaw, fromConvId: hostConvId, probeConvId: preNat?.convId || '' });

      const sent = await hc(['send', '--force', targetAddr, bridged]).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
      if (sent?.code !== 0) {
        const errMsg = String(sent?.stderr || sent?.stdout || '전송 실패').trim();
        appendDoriSummonTurn(view, fromTarget.address, {
          id: `${invocationId}:agent-reply:err`,
          invocationId,
          source: 'agent-summon',
          kind: 'gonow-reply',
          fromRole: 'peer-agent',
          toRole: 'owner',
          senderId: targetAddr,
          recipientId: 'owner',
          senderLabel: targetLabel,
          recipientLabel: 'You',
          targetAddress: targetAddr,
          targetWorkspace: summon.targetWorkspace,
          replyToId: invocationId,
          promptPreview: summon.prompt,
          text: `요청 전달 실패: ${errMsg}`,
        }, deps);
        notify?.({ title: '크로스 에이전트 호출 실패', body: errMsg, level: 'error' });
        return;
      }

      appendDoriSummonTurn(view, fromTarget.address, {
        id: `${invocationId}:agent-reply:pending`,
        invocationId,
        source: 'agent-summon',
        kind: 'gonow-reply',
        fromRole: 'peer-agent',
        toRole: 'owner',
        senderId: targetAddr,
        recipientId: 'owner',
        senderLabel: targetLabel,
        recipientLabel: 'You',
        targetAddress: targetAddr,
        targetWorkspace: summon.targetWorkspace,
        replyToId: invocationId,
        promptPreview: summon.prompt,
        provisional: true,
        text: `${targetLabel}에 요청을 전달했습니다. 응답을 기다리는 중…`,
      }, deps);
      view.sending = false;
      ncx.notify();
      view.scrollToBottom?.(ncx, true);

      let lastCandidate = '';
      let stableTicks = 0;
      const pollOnce = async (tick) => {
        if (tick >= 44) return;
        const scr = await hc(['read', '--lines', '120', targetAddr]).catch(() => null);
        const raw = scr?.code === 0 ? (scr.stdout || '') : '';
        const liveTm = typeof terminals === 'function' ? terminals().find((t) => t.address === targetAddr) : null;
        const curItem = await enrichTargetWithHcMeta(liveTm ? { ...richTarget, status: liveTm.status || richTarget.status } : richTarget, hc);
        const prov2 = detectProviderFn ? detectProviderFn(curItem) : 'generic';
        const nat = (prov2 !== 'generic' && probeFn) ? await probeFn(curItem, raw, []).catch(() => null) : null;
        const snap = extractAnchoredReply({ turns: nat?.turns || [], rawScreen: raw, refId, baseCount: baseSnap.count, baseText: baseSnap.text, fromConvId: hostConvId, probeConvId: nat?.convId || '' });
        const working = String(curItem.status || '').toLowerCase() === 'working';
        if (snap.isNew && snap.text) {
          if (snap.text === lastCandidate) stableTicks += 1;
          else { lastCandidate = snap.text; stableTicks = 0; }
          if (!working || stableTicks >= 2) {
            appendDoriSummonTurn(view, fromTarget.address, {
              id: `${invocationId}:agent-reply:${targetAddr}`,
              invocationId,
              source: 'agent-summon',
              kind: 'gonow-reply',
              fromRole: 'peer-agent',
              toRole: 'owner',
              senderId: targetAddr,
              recipientId: 'owner',
              senderLabel: targetLabel,
              recipientLabel: 'You',
              targetAddress: targetAddr,
              targetWorkspace: summon.targetWorkspace,
              replyToId: invocationId,
              promptPreview: summon.prompt,
              provisional: false,
              text: snap.text,
            }, deps);
            ncx.notify();
            view.scrollToBottom?.(ncx, true);
            return;
          }
        }
        if (ncx?.timer?.after) {
          ncx.timer.after(2500, (tCx) => { tCx.spawn(() => pollOnce(tick + 1)); });
        }
      };
      if (ncx?.timer?.after) {
        ncx.timer.after(2200, (tCx) => { tCx.spawn(() => pollOnce(0)); });
      }
    } finally {
      view.sending = false;
      ncx.notify();
    }
  });
};
