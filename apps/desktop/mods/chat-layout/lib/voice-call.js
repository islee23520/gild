import { stripAnsi } from './format.js';
import {
  buildVoiceBridgeDirective, formatCanvasSelectionLines, normalizeVoiceLocale, resolveVoiceLocale,
} from './voice-bridge-directive.js';

export { buildVoiceBridgeDirective, formatCanvasSelectionLines, normalizeVoiceLocale, resolveVoiceLocale };

export const VOICE_CALL_KEY = 'chat-layout.voice-call';
export const DEFAULT_MIC_SERVE_ADDR = '127.0.0.1:4713';

export const DEFAULT_VOICE_CALL_STATE = Object.freeze({
  active: false,
  muted: false,
  mode: 'idle',
  targetAddress: '',
  targetName: '',
  targetMachine: null,
  voiceOwnerAddress: '',
  bridgeAddress: '',
  autoFollow: true,
  remoteMicServe: false,
  micServePid: 0,
  micServeAddr: DEFAULT_MIC_SERVE_ADDR,
  startedAt: 0,
  lastError: '',
});

export const normalizeVoiceCallState = (raw) => {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_VOICE_CALL_STATE };
  return {
    ...DEFAULT_VOICE_CALL_STATE,
    ...raw,
    active: Boolean(raw.active),
    muted: Boolean(raw.muted),
    mode: String(raw.mode || 'idle'),
    targetAddress: String(raw.targetAddress || ''),
    targetName: String(raw.targetName || ''),
    targetMachine: raw.targetMachine ? String(raw.targetMachine) : null,
    voiceOwnerAddress: String(raw.voiceOwnerAddress || ''),
    bridgeAddress: String(raw.bridgeAddress || ''),
    autoFollow: raw.autoFollow !== false,
    remoteMicServe: Boolean(raw.remoteMicServe),
    micServePid: Number(raw.micServePid) || 0,
    micServeAddr: String(raw.micServeAddr || DEFAULT_MIC_SERVE_ADDR),
    startedAt: Number(raw.startedAt) || 0,
    lastError: String(raw.lastError || ''),
  };
};

export const parseVoiceCommand = (rawText) => {
  const s = String(rawText || '').trim();
  if (!s.startsWith('/')) return null;
  const parts = s.slice(1).split(/\s+/);
  const cmd = (parts[0] || '').toLowerCase();
  const sub = (parts[1] || '').toLowerCase();
  if (cmd === 'hangup') return { action: 'end-call' };
  if (cmd === 'call') {
    if (sub === 'stop' || sub === 'end' || sub === 'off') return { action: 'end-call' };
    return { action: 'toggle-call' };
  }
  if (cmd === 'record' && !sub) return { action: 'dictate' };
  if (cmd === 'voice') {
    if (!sub || sub === 'dictate' || sub === 'record') return { action: 'dictate' };
    if (sub === 'live' || sub === 'call' || sub === 'on') return { action: 'toggle-call' };
    if (sub === 'stop' || sub === 'end' || sub === 'off') return { action: 'end-call' };
  }
  return null;
};

const AGY_LIVE_VOICE_RE = /(?:●\s*Live\s+\d+:\d+\s*·\s*(?:listening|speaking|muted)|f6\s+mute\s*·\s*esc\s+hang\s+up|(?:(?:🎙\uFE0F?|🎤)\s*)?started\s+voice\s+chat|(?:🎙\uFE0F?|🎤)\s*(?:live|listening|speaking)\b|\bf6\s+to\s+(?:stop|end|mute)\b|\bgemini\s+live\b)/i;
const AGY_STOPPED_VOICE_RE = /(?:(?:🎙\uFE0F?|🎤)\s*)?stopped\s+voice\s+chat|\blive\s+mode\s+(?:isn['’]t\s+available|is\s+not\s+on)\b/i;
const AGY_DICTATE_RE = /\b(?:dictating|voice\s+dictat\w*|f5\s+to\s+stop|recording\s+prompt)\b/i;
const AGY_IN_PROCESS_ERR_RE = /live\s+voice\s+needs\s+the\s+in-process\s+language\s+server|live\s+mode\s+isn['’]t\s+available\s+in\s+this\s+session/i;

export const hasAgyInProcessVoiceError = (rawScreen) => {
  if (!rawScreen) return false;
  const lines = stripAnsi(rawScreen).replace(/\r\n/g, '\n').split('\n').slice(-20);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const ln = lines[i];
    if (AGY_IN_PROCESS_ERR_RE.test(ln)) return true;
    if (AGY_LIVE_VOICE_RE.test(ln)) return false;
  }
  return false;
};

export const buildVoiceBridgeSpawnArgs = (isWin = false) => (isWin
  ? ['run', '--bg', '--name', 'voice-bridge', '--json', '--', 'cmd.exe', '/c', 'agy --no-server']
  : ['run', '--bg', '--name', 'voice-bridge', '--json', '--', 'sh', '-c', 'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; exec agy --no-server']);

export const hasAgyVoiceStopped = (rawScreen) => {
  if (!rawScreen) return false;
  const lines = stripAnsi(rawScreen).replace(/\r\n/g, '\n').split('\n').slice(-20);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const ln = lines[i];
    if (AGY_STOPPED_VOICE_RE.test(ln) || AGY_IN_PROCESS_ERR_RE.test(ln)) return true;
    if (AGY_LIVE_VOICE_RE.test(ln)) return false;
  }
  return false;
};

export const parseAgyVoiceState = (rawScreen) => {
  if (!rawScreen) return null;
  const lines = stripAnsi(rawScreen).replace(/\r\n/g, '\n').split('\n').slice(-20);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const ln = lines[i];
    if (AGY_STOPPED_VOICE_RE.test(ln) || AGY_IN_PROCESS_ERR_RE.test(ln)) return null;
    if (AGY_LIVE_VOICE_RE.test(ln)) return 'live';
    if (AGY_DICTATE_RE.test(ln)) return 'dictating';
  }
  return null;
};

export const isRemoteAddress = (address) => {
  const s = String(address || '').trim();
  return Boolean(s && !s.startsWith('dori://') && !s.startsWith('room://') && s.includes('/'));
};

export const isLocalAgyTerminal = (tm) => {
  if (!tm?.address || isRemoteAddress(tm.address)) return false;
  if (tm.state && tm.state !== 'live') return false;
  const hay = [
    tm.agent, tm.template, tm.program?.key, tm.program?.name, tm.foreground?.name,
    Array.isArray(tm.foreground?.argv) ? tm.foreground.argv.join(' ') : '',
  ].filter(Boolean).join(' ').toLowerCase();
  return /\bagy\b|antigravity/.test(hay);
};

export const pickLocalAgyBridge = (liveTerminals = [], preferredAddr = '') => {
  const locals = (Array.isArray(liveTerminals) ? liveTerminals : []).filter(isLocalAgyTerminal);
  if (!locals.length) return '';
  if (preferredAddr && locals.some((tm) => tm.address === preferredAddr)) return preferredAddr;
  const named = locals.find((tm) => /voice[-_ ]?bridge/i.test(String(tm.name || '')));
  if (named) return named.address;
  return locals[0].address;
};

export const resolveVoiceCallStrategy = (target, provider, opts = {}) => {
  if (!target?.address) return { kind: 'none', voiceOwnerAddress: '', needsBridge: false, needsMicServe: false, spawnBridge: false };
  const remote = isRemoteAddress(target.address);
  if (opts.keepActiveBridge && opts.bridgeAddress) {
    const kept = pickLocalAgyBridge(opts.liveTerminals, opts.bridgeAddress);
    if (kept && kept === opts.bridgeAddress) {
      return { kind: 'bridge-live', voiceOwnerAddress: kept, needsBridge: true, needsMicServe: false, spawnBridge: false };
    }
  }
  const isLocalAgy = provider === 'agy' && !remote && !target.isDori && !target.isRoom;
  if (isLocalAgy) {
    return { kind: 'agy-live', voiceOwnerAddress: target.address, needsBridge: false, needsMicServe: false, spawnBridge: false };
  }
  if (provider === 'agy' && remote && !target.isDori && !target.isRoom && opts.remoteMicServe) {
    return { kind: 'remote-live', voiceOwnerAddress: target.address, needsBridge: false, needsMicServe: true, spawnBridge: false };
  }
  const bridgeAddr = pickLocalAgyBridge(opts.liveTerminals, opts.bridgeAddress);
  return {
    kind: 'bridge-live',
    voiceOwnerAddress: bridgeAddr,
    needsBridge: true,
    needsMicServe: false,
    spawnBridge: !bridgeAddr,
  };
};

export const buildVoiceHandoffPlan = (prevRaw, target, provider, opts = {}) => {
  const prev = normalizeVoiceCallState(prevRaw);
  const mode = opts.action || 'toggle-call';
  if (mode === 'end-call') {
    return {
      op: prev.active ? 'hangup' : 'noop',
      stopOwnerAddress: prev.active ? prev.voiceOwnerAddress : '',
      stopMicServe: prev.micServePid > 0,
      nextState: { ...DEFAULT_VOICE_CALL_STATE, autoFollow: prev.autoFollow, remoteMicServe: prev.remoteMicServe },
    };
  }
  if (!target?.address) {
    return { op: 'noop', stopOwnerAddress: '', stopMicServe: false, nextState: prev };
  }
  if (mode === 'toggle-call' && !prev.active && opts.screenVoice === 'live' && provider === 'agy') {
    return {
      op: 'hangup',
      stopOwnerAddress: target.address,
      stopMicServe: false,
      nextState: { ...DEFAULT_VOICE_CALL_STATE, autoFollow: prev.autoFollow, remoteMicServe: prev.remoteMicServe },
    };
  }
  if (mode === 'toggle-call' && prev.active && prev.targetAddress === target.address && !opts.forceRestart) {
    return {
      op: 'hangup',
      stopOwnerAddress: prev.voiceOwnerAddress,
      stopMicServe: prev.micServePid > 0,
      nextState: { ...DEFAULT_VOICE_CALL_STATE, autoFollow: prev.autoFollow, remoteMicServe: prev.remoteMicServe },
    };
  }
  const strat = resolveVoiceCallStrategy(target, provider, {
    liveTerminals: opts.liveTerminals,
    bridgeAddress: prev.bridgeAddress || opts.bridgeAddress,
    keepActiveBridge: Boolean(mode === 'switch' && prev.active && prev.mode === 'bridge-live' && prev.voiceOwnerAddress),
    remoteMicServe: opts.remoteMicServe ?? prev.remoteMicServe,
  });
  if (strat.kind === 'none') {
    return { op: 'noop', stopOwnerAddress: '', stopMicServe: false, nextState: prev };
  }
  const keepLiveCall = Boolean(prev.active && strat.voiceOwnerAddress && prev.voiceOwnerAddress === strat.voiceOwnerAddress);
  const stopOwnerAddress = prev.active && !keepLiveCall ? prev.voiceOwnerAddress : '';
  const directive = strat.needsBridge
    ? buildVoiceBridgeDirective(target, {
      doriInfo: opts.doriInfo,
      recentTurns: opts.recentTurns,
      isSwitch: keepLiveCall,
      locale: opts.locale,
      canvasSelection: opts.canvasSelection,
    })
    : '';
  const nextState = {
    ...prev,
    active: true,
    muted: keepLiveCall ? prev.muted : false,
    mode: strat.kind,
    targetAddress: target.address,
    targetName: String(target.name || target.spaceName || target.address),
    targetMachine: target.machine || (isRemoteAddress(target.address) ? target.address.split('/')[0] : null),
    voiceOwnerAddress: strat.voiceOwnerAddress,
    bridgeAddress: strat.needsBridge ? (strat.voiceOwnerAddress || prev.bridgeAddress) : prev.bridgeAddress,
    remoteMicServe: Boolean(opts.remoteMicServe ?? prev.remoteMicServe),
    startedAt: keepLiveCall && prev.startedAt ? prev.startedAt : (opts.now || Date.now()),
    lastError: '',
  };
  return {
    op: keepLiveCall ? 'retarget-bridge' : (prev.active ? 'handoff' : 'start'),
    strategy: strat,
    stopOwnerAddress,
    startOwnerAddress: keepLiveCall ? '' : strat.voiceOwnerAddress,
    spawnBridge: strat.spawnBridge,
    ensureMicServe: strat.needsMicServe,
    stopMicServe: Boolean(prev.micServePid > 0 && !strat.needsMicServe),
    bridgeDirective: directive,
    nextState,
  };
};

export const formatCallDuration = (startedAt, now = Date.now()) => {
  const sec = Math.max(0, Math.floor((Number(now) - Number(startedAt || 0)) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
};

export const callModeLabel = (mode) => {
  if (mode === 'agy-live') return 'AGY Live';
  if (mode === 'remote-live') return '원격 Live (mic-serve)';
  if (mode === 'bridge-live') return '제미나이 브리지';
  return '통화';
};
