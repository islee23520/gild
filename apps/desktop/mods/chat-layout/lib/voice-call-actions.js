import { sendWithForceRetry } from './answer-dispatch.js';
import { DORI_INFO_KEY } from './dori-state.js';
import { LOCALE_KEY } from './i18n.js';
import { toggleVoiceInput } from './voice.js';
import {
  DEFAULT_VOICE_CALL_STATE, VOICE_CALL_KEY,
  buildVoiceBridgeDirective, buildVoiceHandoffPlan,
  isRemoteAddress, normalizeVoiceCallState, parseVoiceCommand, resolveVoiceLocale,
} from './voice-call.js';
import {
  ensureMicServeRunning, spawnInProcessBridge, startAgyVoiceOn, stopAgyVoice, stopMicServeProcess,
} from './voice-call-bridge.js';

let activeCallOpSeq = 0;

const resolveCallLocale = (deps) =>
  deps?.locale || resolveVoiceLocale(deps?.shared?.(LOCALE_KEY), deps?.systemLocale);

const liveTermsOf = (deps) => {
  const list = typeof deps.terminals === 'function' ? deps.terminals() : deps.liveTerminals;
  return (Array.isArray(list) ? list : []).filter((tm) => !tm?.state || tm.state === 'live');
};

export const endVoiceCall = (view, cx, deps = {}) => {
  if (deps.checking?.()) return;
  activeCallOpSeq += 1;
  const prev = normalizeVoiceCallState(deps.shared?.(VOICE_CALL_KEY));
  const plan = buildVoiceHandoffPlan(prev, null, 'generic', { action: 'end-call' });
  deps.setShared?.(VOICE_CALL_KEY, plan.nextState);
  cx?.notify?.();
  if (plan.op === 'noop') return;
  cx.spawn(async (ncx) => {
    if (plan.stopOwnerAddress && deps.hc) await stopAgyVoice(deps.hc, plan.stopOwnerAddress);
    if (plan.stopMicServe) await stopMicServeProcess(deps);
    deps.notify?.({ title: '음성 통화 종료', body: `${prev.targetName || prev.voiceOwnerAddress} 통화를 종료했습니다.`, level: 'info' });
    ncx.notify();
  });
};

export const toggleVoiceCallMute = (cx, deps = {}) => {
  if (deps.checking?.()) return false;
  const prev = normalizeVoiceCallState(deps.shared?.(VOICE_CALL_KEY));
  if (!prev.active || !prev.voiceOwnerAddress) return false;
  const nextMuted = !prev.muted;
  deps.setShared?.(VOICE_CALL_KEY, { ...prev, muted: nextMuted });
  cx?.notify?.();
  cx?.spawn?.(async (ncx) => {
    if (deps.hc) await deps.hc(['keys', prev.voiceOwnerAddress, 'f6']).catch(() => null);
    ncx.notify();
  });
  return true;
};

const executeCallPlan = (plan, view, target, cx, deps) => {
  if (plan.op === 'noop') return;
  if (plan.op === 'hangup') {
    endVoiceCall(view, cx, deps);
    return;
  }
  const opSeq = ++activeCallOpSeq;
  const callLocale = resolveCallLocale(deps);
  deps.setShared?.(VOICE_CALL_KEY, plan.nextState);
  cx?.notify?.();
  cx.spawn(async (ncx) => {
    let ownerAddr = plan.startOwnerAddress || plan.nextState.voiceOwnerAddress;
    let micServePid = plan.nextState.micServePid || 0;
    let usedBridge = Boolean(plan.strategy?.needsBridge);
    try {
      if (plan.stopOwnerAddress && deps.hc) {
        await stopAgyVoice(deps.hc, plan.stopOwnerAddress);
        if (opSeq !== activeCallOpSeq) return;
        if (ncx.sleep) await ncx.sleep(180);
      }
      if (plan.stopMicServe) {
        await stopMicServeProcess(deps);
        micServePid = 0;
      }
      if (opSeq !== activeCallOpSeq) return;
      if (plan.ensureMicServe) {
        const ms = await ensureMicServeRunning(plan.nextState.micServeAddr, deps);
        if (opSeq !== activeCallOpSeq) return;
        if (!ms.ok) deps.notify?.({ title: 'agy mic-serve 시작 실패', body: '로컬 agy CLI가 설치되어 있는지 확인하세요.', level: 'error' });
        else micServePid = ms.pid;
      }
      let spawnedHere = '';
      if (plan.spawnBridge && deps.hc) {
        ownerAddr = await spawnInProcessBridge(ncx, deps);
        if (ownerAddr) spawnedHere = ownerAddr;
        if (opSeq !== activeCallOpSeq) {
          if (spawnedHere) await deps.hc(['kill', spawnedHere]).catch(() => null);
          return;
        }
        if (!ownerAddr) {
          deps.setShared?.(VOICE_CALL_KEY, { ...DEFAULT_VOICE_CALL_STATE, lastError: 'AGY 브리지 실행 실패' });
          deps.notify?.({ title: '음성 브리지 실행 실패', body: '로컬 AGY(--no-server) 세션을 시작하지 못했습니다.', level: 'error' });
          ncx.notify();
          return;
        }
      }
      if (plan.bridgeDirective && ownerAddr && deps.hc) {
        await sendWithForceRetry(deps.hc, ownerAddr, plan.bridgeDirective, { force: true }).catch(() => null);
        if (opSeq !== activeCallOpSeq) {
          if (spawnedHere) await deps.hc(['kill', spawnedHere]).catch(() => null);
          return;
        }
        if (ncx.sleep) await ncx.sleep(200);
      }
      if (plan.op !== 'retarget-bridge' && ownerAddr && deps.hc) {
        let started = await startAgyVoiceOn(ncx, deps, ownerAddr);
        if (opSeq !== activeCallOpSeq) {
          if (started.ok) await stopAgyVoice(deps.hc, ownerAddr);
          if (spawnedHere) await deps.hc(['kill', spawnedHere]).catch(() => null);
          return;
        }
        if (!started.ok && started.needsBridge) {
          const bridgeAddr = await spawnInProcessBridge(ncx, deps);
          if (bridgeAddr) spawnedHere = bridgeAddr;
          if (opSeq !== activeCallOpSeq) {
            if (bridgeAddr) await deps.hc(['kill', bridgeAddr]).catch(() => null);
            return;
          }
          if (bridgeAddr) {
            ownerAddr = bridgeAddr;
            usedBridge = true;
            const recentTurns = target?.address ? (view?.transcripts?.get?.(target.address)?.turns || []) : [];
            const dir = buildVoiceBridgeDirective(target, { doriInfo: deps.shared?.(DORI_INFO_KEY) || null, recentTurns, locale: callLocale });
            await sendWithForceRetry(deps.hc, ownerAddr, dir, { force: true }).catch(() => null);
            if (ncx.sleep) await ncx.sleep(200);
            if (opSeq !== activeCallOpSeq) {
              await deps.hc(['kill', bridgeAddr]).catch(() => null);
              return;
            }
            started = await startAgyVoiceOn(ncx, deps, ownerAddr);
            if (opSeq !== activeCallOpSeq) {
              if (started.ok) await stopAgyVoice(deps.hc, ownerAddr);
              await deps.hc(['kill', bridgeAddr]).catch(() => null);
              return;
            }
          }
        }
        if (!started.ok) {
          deps.setShared?.(VOICE_CALL_KEY, { ...DEFAULT_VOICE_CALL_STATE, lastError: started.err });
          deps.notify?.({ title: '음성 통화 시작 실패', body: started.err || '/voice live 전송 실패', level: 'error' });
          ncx.notify();
          return;
        }
      }
      if (opSeq !== activeCallOpSeq) return;
      const latest = normalizeVoiceCallState(deps.shared?.(VOICE_CALL_KEY));
      deps.setShared?.(VOICE_CALL_KEY, {
        ...latest,
        active: true,
        mode: usedBridge ? 'bridge-live' : latest.mode,
        voiceOwnerAddress: ownerAddr,
        bridgeAddress: usedBridge ? ownerAddr : latest.bridgeAddress,
        micServePid,
      });
      const modeDesc = usedBridge
        ? `제미나이 브리지(${ownerAddr})로 ${target.name || target.address} 통화 연결됨`
        : (plan.ensureMicServe ? `원격 Live(mic-serve) 연결됨 · ${target.name || target.address}` : `AGY Live 통화 연결됨 · ${target.name || target.address}`);
      if (plan.op !== 'retarget-bridge') {
        deps.notify?.({ title: '음성 통화 모드 활성', body: modeDesc, level: 'info' });
      }
    } finally {
      if (view && target?.address && !target.isDori && !target.isRoom) {
        view.forceRefreshUntil = Date.now() + 6000;
        view.refreshTranscript?.(ncx, target.address, false);
      }
      ncx.notify();
    }
  });
};

export const startOrToggleCallMode = (view, target, provider, cx, deps = {}) => {
  if (deps.checking?.()) return;
  const prev = normalizeVoiceCallState(deps.shared?.(VOICE_CALL_KEY));
  const recentTurns = target?.address ? (view?.transcripts?.get?.(target.address)?.turns || []) : [];
  const screenVoice = deps.screenVoice ?? (target?.address ? (view?.nativeData?.get?.(target.address)?.voiceState || null) : null);
  const plan = buildVoiceHandoffPlan(prev, target, provider, {
    action: 'toggle-call',
    liveTerminals: liveTermsOf(deps),
    doriInfo: deps.shared?.(DORI_INFO_KEY) || null,
    recentTurns,
    screenVoice,
    remoteMicServe: deps.remoteMicServe,
    forceRestart: Boolean(deps.forceRestart),
    locale: resolveCallLocale(deps),
  });
  if (plan.op === 'hangup' && !prev.active && plan.stopOwnerAddress) {
    deps.setShared?.(VOICE_CALL_KEY, plan.nextState);
    cx?.notify?.();
    cx.spawn(async (ncx) => {
      if (deps.hc) await stopAgyVoice(deps.hc, plan.stopOwnerAddress);
      deps.notify?.({ title: '음성 통화 종료', body: `${target?.name || plan.stopOwnerAddress} 네이티브 Live 음성을 종료했습니다.`, level: 'info' });
      ncx.notify();
    });
    return;
  }
  executeCallPlan(plan, view, target, cx, deps);
};

export const syncVoiceCallOnTargetSwitch = (view, target, provider, cx, deps = {}) => {
  if (deps.checking?.() || !target?.address) return false;
  const prev = normalizeVoiceCallState(deps.shared?.(VOICE_CALL_KEY));
  if (!prev.active || !prev.autoFollow || prev.targetAddress === target.address) return false;
  const recentTurns = view?.transcripts?.get?.(target.address)?.turns || [];
  const plan = buildVoiceHandoffPlan(prev, target, provider, {
    action: 'switch',
    liveTerminals: liveTermsOf(deps),
    doriInfo: deps.shared?.(DORI_INFO_KEY) || null,
    recentTurns,
    locale: resolveCallLocale(deps),
  });
  executeCallPlan(plan, view, target, cx, deps);
  return true;
};

export const toggleCallAutoFollow = (cx, deps = {}) => {
  const prev = normalizeVoiceCallState(deps.shared?.(VOICE_CALL_KEY));
  deps.setShared?.(VOICE_CALL_KEY, { ...prev, autoFollow: !prev.autoFollow });
  cx?.notify?.();
};

export const toggleRemoteMicServeMode = (view, target, provider, cx, deps = {}) => {
  const prev = normalizeVoiceCallState(deps.shared?.(VOICE_CALL_KEY));
  const nextVal = !prev.remoteMicServe;
  deps.setShared?.(VOICE_CALL_KEY, { ...prev, remoteMicServe: nextVal });
  if (prev.active && target?.address && provider === 'agy' && isRemoteAddress(target.address)) {
    startOrToggleCallMode(view, target, provider, cx, { ...deps, remoteMicServe: nextVal, forceRestart: true });
    return;
  }
  cx?.notify?.();
};

export const triggerSmartVoiceDictate = (view, target, provider, cx, deps = {}) => {
  if (deps.checking?.()) return;
  const isLocalAgy = Boolean(target?.address && provider === 'agy' && !isRemoteAddress(target.address) && !target.isDori && !target.isRoom);
  if (isLocalAgy && deps.hc) {
    view.forceRefreshUntil = Date.now() + 6000;
    cx.spawn(async (ncx) => {
      const res = await deps.hc(['keys', target.address, 'f5']).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
      if (res?.code !== 0) {
        toggleVoiceInput(view, ncx, deps);
        return;
      }
      deps.notify?.({ title: 'AGY 음성 받아쓰기 (F5)', body: `${target.name || target.address}에 F5 받아쓰기를 토글했습니다.`, level: 'info' });
      ncx.notify();
    });
    return;
  }
  toggleVoiceInput(view, cx, deps);
};

export const handleVoiceSlashCommand = (text, view, target, provider, cx, deps = {}) => {
  const parsed = parseVoiceCommand(text);
  if (!parsed) return false;
  if (parsed.action === 'end-call') endVoiceCall(view, cx, deps);
  else if (parsed.action === 'toggle-call') startOrToggleCallMode(view, target, provider, cx, deps);
  else if (parsed.action === 'dictate') triggerSmartVoiceDictate(view, target, provider, cx, deps);
  return true;
};
