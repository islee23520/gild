import { dispatchCrossAgentSummon, parseCrossAgentSummon } from './agent-summon.js';
import { dispatchDoriSummon, getDoriSummonTurns, parseDoriSummonCommand } from './dori-summon.js';
import {
  WORKSPACE_GUESTS_KEY,
  buildGuestDeltaContext,
  buildGuestInviteCandidates,
  getSessionGuests,
  inviteGuestToStore,
  kickGuestFromStore,
  parseGuestSlashCommand,
  persistGuestStore,
  updateGuestInStore,
} from './workspace-guests.js';
import { getActiveGuestSpeaker, setActiveGuestSpeaker } from '../ui/guest-speaker-bar.js';

const buildTargetItemForGuest = (guest, liveTerminals = [], allAgents = []) => {
  const tm = (liveTerminals || []).find((t) => t?.address === guest.id) || null;
  const ag = (allAgents || []).find((a) => a?.address === guest.id) || null;
  const stTitle = (typeof tm?.status === 'object' ? tm.status?.title : '') || ag?.statusTitle || '';
  return {
    address: guest.id,
    machine: guest.machine || null,
    cwd: tm?.foreground?.cwd || tm?.cwd || ag?.cwd || '',
    fgPid: tm?.foreground?.pid || ag?.fgPid || null,
    fgArgv: Array.isArray(tm?.foreground?.argv) ? tm.foreground.argv : (Array.isArray(tm?.argv) ? tm.argv : null),
    createdMs: tm?.created_ms || ag?.createdMs || null,
    title: String(tm?.title || ag?.title || '').trim() || null,
    statusTitle: String(stTitle || tm?.title || ag?.title || '').trim() || null,
    spaceName: guest.workspace || guest.label,
    name: guest.label,
    program: ag?.program || tm?.program || null,
    status: (typeof tm?.status === 'string' ? tm.status : tm?.status?.state) || ag?.status || 'idle',
    isAgent: true,
  };
};

export const dispatchPromptToGuest = ({
  guest, isFirstCall = false, view, target, prompt, displayText, files = [], cx, deps,
}) => {
  const { doriInfo, sendDoriMessage, exec, hc, terminals, agents, shared, setShared, appHome, fs, notify, probeProvider, detectProvider } = deps;
  const addr = target.address;
  const turns = view.transcripts?.get?.(addr)?.turns || view.nativeData?.get?.(addr)?.turns || [];
  const summonTurns = getDoriSummonTurns(view, addr, { shared });
  const store = shared(WORKSPACE_GUESTS_KEY) || {};
  const guests = getSessionGuests(store, addr);
  const delta = buildGuestDeltaContext({ guest, target, prompt, turns, summonTurns, guests, isFirstCall });
  const nextStore = updateGuestInStore(store, addr, guest.id, { lastSeenTurnCount: delta.nextSeenTurnCount });
  persistGuestStore(nextStore, { appHome, fs, setShared });

  if (guest.kind === 'dori') {
    if (!doriInfo?.detected) { notify?.({ title: 'Direct Bot 미연결', body: '활성 Direct Bot을 찾을 수 없습니다.', level: 'warning' }); return false; }
    dispatchDoriSummon({
      view, target, doriInfo, text: displayText || prompt, files,
      summon: { handle: guest.handle || 'dori', prompt, bridgedText: delta.text },
      cx, sendDoriMessage, exec, hc, shared, setShared, appHome, fs,
    });
    return true;
  }
  const liveTerms = typeof terminals === 'function' ? terminals() : [];
  const allAgs = typeof agents === 'function' ? agents() : [];
  const fromConvId = String(view.nativeData?.get?.(addr)?.convId || '');
  dispatchCrossAgentSummon({
    view, fromTarget: target, fromConvId,
    summon: {
      sigil: '@', rawTag: guest.handle || guest.id, prompt, bridgedText: delta.text,
      targetAddress: guest.id, targetWorkspace: guest.workspace || '', targetLabel: guest.label,
      targetMachine: guest.machine || '', targetItem: buildTargetItemForGuest(guest, liveTerms, allAgs),
    },
    text: displayText || prompt, cx, hc, terminals, shared, setShared, appHome, fs, notify,
    probeFn: probeProvider, detectProviderFn: detectProvider,
  });
  return true;
};

export const handleWorkspaceGuestDispatch = ({ view, target, text, files = [], cx, deps }) => {
  if (!target?.address || target.isDori || target.isRoom) return { handled: false };
  const { doriInfo, terminals, agents, spaces, panes, shared, setShared, appHome, fs, notify } = deps;
  const addr = target.address;
  const store = shared(WORKSPACE_GUESTS_KEY) || {};
  const existingGuests = getSessionGuests(store, addr);
  const liveTerms = typeof terminals === 'function' ? terminals() : [];
  const allAgs = typeof agents === 'function' ? agents() : [];
  const spaceList = typeof spaces === 'function' ? spaces() : [];
  const allPanes = typeof panes === 'function' ? panes() : [];
  const candidates = buildGuestInviteCandidates({ doriInfo, liveTerminals: liveTerms, allAgents: allAgs, spaceList, allPanes, currentAddress: addr, existingGuests });

  if (!files.length) {
    const slash = parseGuestSlashCommand(text, candidates, existingGuests);
    if (slash) {
      if (slash.openPicker) { view.guestPickerAddr = addr; cx.notify(); return { handled: true }; }
      if (slash.action === 'invite') {
        if (!slash.match) { notify?.({ title: '초대 대상을 찾을 수 없음', body: `"${slash.query}"와 일치하는 활성 에이전트가 없습니다.`, level: 'warning' }); return { handled: true }; }
        const curTurns = (view.transcripts?.get?.(addr)?.turns || view.nativeData?.get?.(addr)?.turns || []).length;
        persistGuestStore(inviteGuestToStore(store, addr, slash.match, curTurns), { appHome, fs, setShared });
        notify?.({ title: `${slash.match.label} 초대됨`, body: '상단 화자 칩 선택 또는 @멘션으로 1회 호출할 수 있습니다 (기본 전송은 메인 터미널 유지).', level: 'info' });
        cx.notify();
        return { handled: true };
      }
      if (slash.action === 'kick') {
        if (!slash.match) { notify?.({ title: '내보낼 화자를 찾을 수 없음', body: `"${slash.query}"는 현재 방에 초대되어 있지 않습니다.`, level: 'warning' }); return { handled: true }; }
        persistGuestStore(kickGuestFromStore(store, addr, slash.match.id), { appHome, fs, setShared });
        if (getActiveGuestSpeaker(view, addr) === slash.match.id) setActiveGuestSpeaker(view, addr, '');
        notify?.({ title: `${slash.match.label} 내보내기 완료`, body: '이후 이 방의 대화는 전달되지 않습니다.', level: 'info' });
        cx.notify();
        return { handled: true };
      }
    }
  }

  const doriSummon = doriInfo?.detected ? parseDoriSummonCommand(text, doriInfo) : null;
  if (doriSummon) {
    const doriId = doriInfo.machine ? `dori://${doriInfo.machine}` : 'dori://local';
    const wasJoined = existingGuests.some((g) => g.id === doriId);
    const doriLabel = String(doriInfo.label || doriInfo.name || 'Direct Bot').trim() || 'Direct Bot';
    const curTurns = (view.transcripts?.get?.(addr)?.turns || view.nativeData?.get?.(addr)?.turns || []).length;
    const nextStore = inviteGuestToStore(store, addr, { id: doriId, kind: 'dori', label: doriLabel, handle: doriSummon.handle, machine: doriInfo.machine || '' }, curTurns);
    persistGuestStore(nextStore, { appHome, fs, setShared });
    const guest = getSessionGuests(nextStore, addr).find((g) => g.id === doriId);
    if (guest) dispatchPromptToGuest({ guest, isFirstCall: !wasJoined, view, target, prompt: doriSummon.prompt, displayText: text, files, cx, deps });
    return { handled: true };
  }

  const cross = parseCrossAgentSummon(text, { liveTerminals: liveTerms, allAgents: allAgs, spaceList, allPanes, currentAddress: addr, doriInfo });
  if (cross) {
    const wasJoined = existingGuests.some((g) => g.id === cross.targetAddress);
    const curTurns = (view.transcripts?.get?.(addr)?.turns || view.nativeData?.get?.(addr)?.turns || []).length;
    const nextStore = inviteGuestToStore(store, addr, {
      id: cross.targetAddress, kind: 'agent', label: cross.targetLabel, handle: cross.targetAddress,
      workspace: cross.targetWorkspace, machine: cross.targetMachine,
    }, curTurns);
    persistGuestStore(nextStore, { appHome, fs, setShared });
    const guest = getSessionGuests(nextStore, addr).find((g) => g.id === cross.targetAddress);
    if (guest) dispatchPromptToGuest({ guest, isFirstCall: !wasJoined, view, target, prompt: cross.prompt, displayText: text, files, cx, deps });
    return { handled: true };
  }

  const activeSpeaker = getActiveGuestSpeaker(view, addr);
  if (activeSpeaker && activeSpeaker !== '__all__') {
    const guest = existingGuests.find((g) => g.id === activeSpeaker);
    setActiveGuestSpeaker(view, addr, '');
    if (guest) {
      dispatchPromptToGuest({ guest, isFirstCall: guest.lastSeenTurnCount === 0, view, target, prompt: text, displayText: `@${guest.handle} ${text}`, files, cx, deps });
      return { handled: true };
    }
  }
  if (activeSpeaker === '__all__' && existingGuests.length > 0) {
    setActiveGuestSpeaker(view, addr, '');
    for (const g of existingGuests) {
      dispatchPromptToGuest({ guest: g, isFirstCall: g.lastSeenTurnCount === 0, view, target, prompt: text, displayText: `@${g.handle} ${text}`, files: [], cx, deps });
    }
    return { handled: false, broadcastAlsoHost: true };
  }
  return { handled: false };
};
