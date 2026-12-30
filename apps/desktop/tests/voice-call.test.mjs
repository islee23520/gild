import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VOICE_CALL_KEY,
  buildVoiceBridgeDirective,
  buildVoiceBridgeSpawnArgs,
  buildVoiceHandoffPlan,
  callModeLabel,
  formatCallDuration,
  normalizeVoiceCallState,
  normalizeVoiceLocale,
  parseAgyVoiceState,
  parseVoiceCommand,
  pickLocalAgyBridge,
  resolveVoiceCallStrategy,
  resolveVoiceLocale,
} from '../mods/chat-layout/lib/voice-call.js';
import { shouldSendVoiceEscFallback, stopAgyVoice } from '../mods/chat-layout/lib/voice-call-bridge.js';
import {
  endVoiceCall,
  handleVoiceSlashCommand,
  startOrToggleCallMode,
  syncVoiceCallOnTargetSwitch,
  toggleVoiceCallMute,
  triggerSmartVoiceDictate,
} from '../mods/chat-layout/lib/voice-call-actions.js';
import { parseAgyScreenFooter } from '../mods/chat-layout/providers/agy-screen.js';

const LOCAL_AGY_1 = { address: 't1', name: 'Antigravity', spaceName: 'proj-a', state: 'live', agent: 'antigravity' };
const LOCAL_AGY_2 = { address: 't2', name: 'Antigravity', spaceName: 'proj-b', state: 'live', agent: 'antigravity' };
const REMOTE_AGY = { address: 'host-a/t9', machine: 'host-a', name: 'Antigravity', spaceName: 'remote-app', state: 'live', agent: 'antigravity' };
const DORI_TARGET = { address: 'dori://host-b', machine: 'host-b', name: 'Direct Bot', isDori: true, isAgent: true };
const CODEX_TARGET = { address: 't5', name: 'Codex', spaceName: 'proj-c', state: 'live', agent: 'codex' };

const makeFakeCx = () => {
  const pending = [];
  const cx = {
    notify() {},
    async sleep() {},
    spawn(fn) { pending.push(Promise.resolve().then(() => fn(cx))); },
    async flush() { while (pending.length) await pending.shift(); },
  };
  return cx;
};

test('parseVoiceCommand distinguishes live call, hangup, and dictation slash commands', () => {
  assert.deepEqual(parseVoiceCommand('/call'), { action: 'toggle-call' });
  assert.deepEqual(parseVoiceCommand('/voice live'), { action: 'toggle-call' });
  assert.deepEqual(parseVoiceCommand('/call stop'), { action: 'end-call' });
  assert.deepEqual(parseVoiceCommand('/hangup'), { action: 'end-call' });
  assert.deepEqual(parseVoiceCommand('/voice stop'), { action: 'end-call' });
  assert.deepEqual(parseVoiceCommand('/voice'), { action: 'dictate' });
  assert.deepEqual(parseVoiceCommand('/voice dictate'), { action: 'dictate' });
  assert.deepEqual(parseVoiceCommand('/record'), { action: 'dictate' });
  assert.equal(parseVoiceCommand('/plan build something'), null);
  assert.equal(parseVoiceCommand('hello /call'), null);
});

test('parseAgyVoiceState and parseAgyScreenFooter detect live voice and dictation cues on AGY screen', () => {
  assert.equal(parseAgyVoiceState('\x1b[32mVoice Live · F6 to stop\x1b[0m'), 'live');
  assert.equal(parseAgyVoiceState('● Live 00:08 · listening · f6 mute · esc hang up'), 'live');
  assert.equal(parseAgyVoiceState('Dictating into prompt (F5 to stop)'), 'dictating');
  assert.equal(parseAgyVoiceState('READY │ accept-edits · Gemini Neon'), null);
  const footer = parseAgyScreenFooter('ctx 42%\nGemini Live · listening\n● READY');
  assert.equal(footer.voiceState, 'live');
  assert.equal(footer.ctxPct, 42);
});

test('resolveVoiceCallStrategy routes local AGY to native F6, remote AGY to bridge or mic-serve, and Dori/non-AGY to local AGY bridge', () => {
  const live = [LOCAL_AGY_1, REMOTE_AGY, CODEX_TARGET];
  assert.equal(pickLocalAgyBridge(live), 't1');

  const loc = resolveVoiceCallStrategy(LOCAL_AGY_1, 'agy', { liveTerminals: live });
  assert.deepEqual(loc, { kind: 'agy-live', voiceOwnerAddress: 't1', needsBridge: false, needsMicServe: false, spawnBridge: false });

  const remBridge = resolveVoiceCallStrategy(REMOTE_AGY, 'agy', { liveTerminals: live, remoteMicServe: false });
  assert.equal(remBridge.kind, 'bridge-live');
  assert.equal(remBridge.voiceOwnerAddress, 't1');

  const remMic = resolveVoiceCallStrategy(REMOTE_AGY, 'agy', { liveTerminals: live, remoteMicServe: true });
  assert.deepEqual(remMic, { kind: 'remote-live', voiceOwnerAddress: 'host-a/t9', needsBridge: false, needsMicServe: true, spawnBridge: false });

  const doriStrat = resolveVoiceCallStrategy(DORI_TARGET, 'generic', { liveTerminals: live });
  assert.equal(doriStrat.kind, 'bridge-live');
  assert.equal(doriStrat.voiceOwnerAddress, 't1');
  assert.equal(doriStrat.spawnBridge, false);

  const noLocalAgy = resolveVoiceCallStrategy(DORI_TARGET, 'generic', { liveTerminals: [REMOTE_AGY, CODEX_TARGET] });
  assert.equal(noLocalAgy.kind, 'bridge-live');
  assert.equal(noLocalAgy.spawnBridge, true);
});

test('buildVoiceHandoffPlan enforces single-active-mic exclusion across AGY sessions and keeps bridge call continuous across non-AGY switches', () => {
  const live = [LOCAL_AGY_1, LOCAL_AGY_2, REMOTE_AGY, CODEX_TARGET];
  const p1 = buildVoiceHandoffPlan(null, LOCAL_AGY_1, 'agy', { liveTerminals: live, now: 1000 });
  assert.equal(p1.op, 'start');
  assert.equal(p1.stopOwnerAddress, '');
  assert.equal(p1.startOwnerAddress, 't1');

  // Switching to another local AGY must stop previous owner before starting new owner
  const p2 = buildVoiceHandoffPlan(p1.nextState, LOCAL_AGY_2, 'agy', { action: 'switch', liveTerminals: live, now: 2000 });
  assert.equal(p2.op, 'handoff');
  assert.equal(p2.stopOwnerAddress, 't1');
  assert.equal(p2.startOwnerAddress, 't2');

  // Calling Dori via bridge starts on local AGY t1; hopping to remote host-a/t9 keeps same bridge alive without dropping F6
  const pDori = buildVoiceHandoffPlan(null, DORI_TARGET, 'generic', {
    liveTerminals: live,
    doriInfo: { machine: 'host-b', inbox: '~/.dori/state/in.jsonl', outbox: '~/.dori/state/out.jsonl' },
    now: 3000,
  });
  assert.equal(pDori.op, 'start');
  assert.equal(pDori.startOwnerAddress, 't1');
  assert.match(pDori.bridgeDirective, /Direct Bot/);

  const pHop = buildVoiceHandoffPlan(pDori.nextState, REMOTE_AGY, 'agy', { action: 'switch', liveTerminals: live, now: 5000 });
  assert.equal(pHop.op, 'retarget-bridge');
  assert.equal(pHop.stopOwnerAddress, '');
  assert.equal(pHop.startOwnerAddress, '');
  assert.equal(pHop.nextState.startedAt, 3000);
  assert.match(pHop.bridgeDirective, /Voice Call Target Switched/);
  assert.match(pHop.bridgeDirective, /host-a\/t9/);

  // Toggling same active target hangs up cleanly
  const pHangup = buildVoiceHandoffPlan(pHop.nextState, REMOTE_AGY, 'agy', { action: 'toggle-call', liveTerminals: live });
  assert.equal(pHangup.op, 'hangup');
  assert.equal(pHangup.stopOwnerAddress, 't1');
  assert.equal(pHangup.nextState.active, false);

  // Toggling an AGY session that already has terminal-initiated native live voice stops it without falsely flipping active=true
  const pNativeStop = buildVoiceHandoffPlan(null, LOCAL_AGY_1, 'agy', { action: 'toggle-call', liveTerminals: live, screenVoice: 'live' });
  assert.equal(pNativeStop.op, 'hangup');
  assert.equal(pNativeStop.stopOwnerAddress, 't1');
  assert.equal(pNativeStop.nextState.active, false);
});

test('voice-call-actions drives /voice live, F6 mute, /voice stop+esc hangup, --no-server bridge fallback, and F5 dictation', async () => {
  const store = new Map();
  const hcCalls = [];
  const notifications = [];
  const deps = {
    checking: () => false,
    shared: (k) => store.get(k),
    setShared: (k, v) => store.set(k, v),
    terminals: () => [LOCAL_AGY_1, LOCAL_AGY_2, CODEX_TARGET],
    notify: (n) => notifications.push(n),
    hc: async (args) => { hcCalls.push(args); return { code: 0, stdout: '● Live 00:01 · listening', stderr: '' }; },
  };
  const view = { transcripts: new Map(), refreshTranscript() {} };
  const cx = makeFakeCx();

  // 1. /call on local AGY t1 sends /voice live and starts unmuted
  assert.equal(handleVoiceSlashCommand('/call', view, LOCAL_AGY_1, 'agy', cx, deps), true);
  await cx.flush();
  assert.equal(hcCalls.some((c) => c[0] === 'send' && c.includes('t1') && c.at(-1) === '/voice live'), true);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).active, true);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).muted, false);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).voiceOwnerAddress, 't1');

  // 1b. Mute toggle sends F6 to active voice owner and flips muted state
  hcCalls.length = 0;
  assert.equal(toggleVoiceCallMute(cx, deps), true);
  await cx.flush();
  assert.deepEqual(hcCalls, [['keys', 't1', 'f6']]);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).muted, true);
  hcCalls.length = 0;
  assert.equal(toggleVoiceCallMute(cx, deps), true);
  await cx.flush();
  assert.deepEqual(hcCalls, [['keys', 't1', 'f6']]);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).muted, false);

  // 2. Auto-follow switch to local AGY t2 stops t1 (/voice stop ONLY — no unconditional esc!) then starts t2 (/voice live)
  hcCalls.length = 0;
  assert.equal(syncVoiceCallOnTargetSwitch(view, LOCAL_AGY_2, 'agy', cx, deps), true);
  await cx.flush();
  assert.equal(hcCalls.some((c) => c[0] === 'send' && c.includes('t1') && c.at(-1) === '/voice stop'), true);
  assert.equal(hcCalls.some((c) => c[0] === 'keys' && c[1] === 't1' && c[2] === 'esc'), false);
  assert.equal(hcCalls.some((c) => c[0] === 'send' && c.includes('t2') && c.at(-1) === '/voice live'), true);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).voiceOwnerAddress, 't2');

  // 3. Auto-follow switch to Dori Direct routes through bridge with structured directive
  hcCalls.length = 0;
  assert.equal(syncVoiceCallOnTargetSwitch(view, DORI_TARGET, 'generic', cx, deps), true);
  await cx.flush();
  assert.equal(hcCalls.some((c) => c[0] === 'send' && c.includes('t2') && c.at(-1) === '/voice stop'), true);
  assert.equal(hcCalls.some((c) => c[0] === 'send' && /Direct Bot/.test(c.at(-1)) && /dori-jsonl-v1/.test(c.at(-1))), true);

  // 4. Native F5 dictation on local AGY
  hcCalls.length = 0;
  triggerSmartVoiceDictate(view, LOCAL_AGY_1, 'agy', cx, deps);
  await cx.flush();
  assert.deepEqual(hcCalls, [['keys', 't1', 'f5']]);

  // 5. Hangup releases live call on current voice owner via /voice stop ONLY (never sends esc to avoid cancelling in-flight turns)
  hcCalls.length = 0;
  endVoiceCall(view, cx, deps);
  await cx.flush();
  assert.equal(hcCalls.some((c) => c[0] === 'send' && c.at(-1) === '/voice stop'), true);
  assert.equal(hcCalls.some((c) => c[0] === 'keys' && c[2] === 'esc'), false);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).active, false);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).muted, false);

  // 6. Screen-detected native live hangup also sends /voice stop without unconditional esc
  hcCalls.length = 0;
  startOrToggleCallMode(view, LOCAL_AGY_1, 'agy', cx, { ...deps, screenVoice: 'live' });
  await cx.flush();
  assert.equal(hcCalls.some((c) => c[0] === 'send' && c.includes('t1') && c.at(-1) === '/voice stop'), true);
  assert.equal(hcCalls.some((c) => c[0] === 'keys' && c[1] === 't1' && c[2] === 'esc'), false);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).active, false);

  // 7. When existing AGY uses sharedServer ("live voice needs the in-process language server"), auto-spawns --no-server bridge with Korean lock directive
  hcCalls.length = 0;
  const fallbackDeps = {
    ...deps,
    hc: async (args) => {
      hcCalls.push(args);
      if (args[0] === 'read' && args[1] === 't1') return { code: 0, stdout: 'Stopped voice chat · 00:00: live voice needs the in-process language server', stderr: '' };
      if (args[0] === 'run') return { code: 0, stdout: JSON.stringify({ address: 't99' }), stderr: '' };
      if (args[0] === 'read' && args[1] === 't99') return { code: 0, stdout: '● READY Antigravity\n● Live 00:01 · listening', stderr: '' };
      return { code: 0, stdout: 'OK', stderr: '' };
    },
  };
  startOrToggleCallMode(view, LOCAL_AGY_1, 'agy', cx, fallbackDeps);
  await cx.flush();
  assert.equal(hcCalls.some((c) => c[0] === 'run' && c.some((a) => /--no-server/.test(a))), true);
  assert.equal(hcCalls.some((c) => c[0] === 'send' && c.includes('t99') && /LANGUAGE LOCK \(ko-KR\)/.test(c.at(-1))), true);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).active, true);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).mode, 'bridge-live');
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).voiceOwnerAddress, 't99');

  assert.equal(formatCallDuration(1000, 66000), '01:05');
  assert.equal(callModeLabel('bridge-live'), '제미나이 브리지');
  assert.match(buildVoiceBridgeDirective(CODEX_TARGET), /hc address: t5/);
  assert.ok(notifications.length >= 2);
});

test('buildVoiceBridgeDirective enforces Korean lock by default, supports en-US/ja-JP override, and emits authoritative dori-jsonl-v1 contract', () => {
  assert.equal(normalizeVoiceLocale('ko'), 'ko-KR');
  assert.equal(normalizeVoiceLocale('en-GB'), 'en-US');
  assert.equal(normalizeVoiceLocale('ja'), 'ja-JP');
  assert.equal(normalizeVoiceLocale(''), 'ko-KR');
  assert.equal(resolveVoiceLocale('', ''), 'ko-KR');
  assert.equal(resolveVoiceLocale('auto', 'en-US'), 'en-US');
  assert.equal(resolveVoiceLocale('ja', 'en-US'), 'ja-JP');

  // Default Korean lock on terminal target
  const koDir = buildVoiceBridgeDirective(CODEX_TARGET);
  assert.match(koDir, /LANGUAGE LOCK \(ko-KR\)/);
  assert.match(koDir, /한국어/);
  assert.match(koDir, /hc address: t5/);

  // Explicit non-Korean overrides
  const enDir = buildVoiceBridgeDirective(CODEX_TARGET, { locale: 'en-US' });
  assert.match(enDir, /LANGUAGE LOCK \(en-US\)/);
  assert.doesNotMatch(enDir, /LANGUAGE LOCK \(ko-KR\)/);
  const jaDir = buildVoiceBridgeDirective(CODEX_TARGET, { locale: 'ja-JP' });
  assert.match(jaDir, /LANGUAGE LOCK \(ja-JP\)/);

  // Authoritative dori://local MUST NOT be overridden by stale remote doriInfo.machine
  const localDoriDir = buildVoiceBridgeDirective(
    { address: 'dori://local', isDori: true },
    { doriInfo: { machine: 'stale-remote', inbox: '~/.dori/state/in.jsonl', outbox: '~/.dori/state/out.jsonl' } },
  );
  assert.match(localDoriDir, /Direct Bot \(Direct Bot\) on local/);
  assert.match(localDoriDir, /Contract: dori-jsonl-v1/);
  assert.match(localDoriDir, /"source":"gemini-mcp","user":"owner"/);
  assert.doesNotMatch(localDoriDir, /hc exec --on/);

  // Remote dori://host-b uses hc exec --on host-b and neutral fallback when doriInfo is null
  const remoteDoriDir = buildVoiceBridgeDirective(
    { address: 'dori://host-b', isDori: true, name: 'Helper\n$(rm -rf /)' },
    { doriInfo: null, recentTurns: [{ role: 'user', text: 'line1\nline2 `id`' }] },
  );
  assert.match(remoteDoriDir, /on host-b/);
  assert.match(remoteDoriDir, /hc exec --on host-b/);
  assert.match(remoteDoriDir, /gemini-mcp-inbound\.jsonl/);
  assert.match(remoteDoriDir, /line1 line2 `id`/);
  assert.doesNotMatch(remoteDoriDir, /Helper\n/);

  // Windows vs POSIX bridge spawn parity
  assert.equal(buildVoiceBridgeSpawnArgs(true).includes('cmd.exe'), true);
  assert.equal(buildVoiceBridgeSpawnArgs(false).includes('sh'), true);
});

test('shouldSendVoiceEscFallback and stopAgyVoice never send esc when turn is cancellable or idle', async () => {
  assert.equal(shouldSendVoiceEscFallback('● WORKING · esc to cancel'), false);
  assert.equal(shouldSendVoiceEscFallback('● Live 00:08 · listening · f6 mute · esc hang up\nesc to cancel'), false);
  assert.equal(shouldSendVoiceEscFallback('● READY · Gemini Neon'), false);
  assert.equal(shouldSendVoiceEscFallback('● Live 00:08 · listening · f6 mute · esc hang up'), true);

  // Default stopAgyVoice sends only /voice stop
  const calls1 = [];
  const res1 = await stopAgyVoice(async (args) => { calls1.push(args); return { code: 0, stdout: '' }; }, 't1');
  assert.deepEqual(res1, { ok: true, usedEsc: false });
  assert.equal(calls1.some((c) => c[0] === 'keys' && c[2] === 'esc'), false);

  // Guarded fallback refuses esc when esc to cancel is visible
  const calls2 = [];
  const res2 = await stopAgyVoice(async (args) => {
    calls2.push(args);
    if (args[0] === 'read') return { code: 0, stdout: '● WORKING · esc to cancel' };
    return { code: 0, stdout: '' };
  }, 't1', { allowEscFallback: true });
  assert.deepEqual(res2, { ok: true, usedEsc: false });
  assert.equal(calls2.some((c) => c[0] === 'keys' && c[2] === 'esc'), false);

  // Guarded fallback sends esc ONLY when voice-live hangup bar is stuck without esc to cancel
  const calls3 = [];
  const res3 = await stopAgyVoice(async (args) => {
    calls3.push(args);
    if (args[0] === 'read') return { code: 0, stdout: '● Live 00:08 · listening · f6 mute · esc hang up' };
    return { code: 0, stdout: '' };
  }, 't1', { allowEscFallback: true });
  assert.deepEqual(res3, { ok: true, usedEsc: true });
  assert.equal(calls3.some((c) => c[0] === 'keys' && c[2] === 'esc'), true);
});

test('endVoiceCall during mid-spawn bridge startup kills orphaned voice-bridge terminal and does not revive active state', async () => {
  const store = new Map();
  const hcCalls = [];
  let resolveRun;
  const runDone = new Promise((r) => { resolveRun = r; });
  const deps = {
    checking: () => false,
    shared: (k) => store.get(k),
    setShared: (k, v) => store.set(k, v),
    terminals: () => [CODEX_TARGET],
    notify() {},
    hc: async (args) => {
      hcCalls.push(args);
      if (args[0] === 'run') return runDone;
      if (args[0] === 'read') return { code: 0, stdout: '● READY Antigravity', stderr: '' };
      return { code: 0, stdout: 'OK', stderr: '' };
    },
  };
  const view = { transcripts: new Map(), refreshTranscript() {} };
  const cx = makeFakeCx();

  startOrToggleCallMode(view, CODEX_TARGET, 'codex', cx, deps);
  await Promise.resolve();
  endVoiceCall(view, cx, deps);
  resolveRun({ code: 0, stdout: JSON.stringify({ address: 't77' }), stderr: '' });
  await cx.flush();

  assert.equal(hcCalls.some((c) => c[0] === 'kill' && c[1] === 't77'), true);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).active, false);
});

test('handles new AGY Live mode unavailable error, Stopped voice chat precedence, bridge retarget recovery, and auto-follow wiring', async () => {
  const { readFileSync } = await import('node:fs');
  const { hasAgyInProcessVoiceError, hasAgyVoiceStopped } = await import('../mods/chat-layout/lib/voice-call.js');
  // 1. New AGY error string detected as in-process bridge requirement
  assert.equal(hasAgyInProcessVoiceError("> /voice live\n  ⎿  Live mode isn't available in this session.\n"), true);
  assert.equal(hasAgyInProcessVoiceError("> /voice live\n  ⎿  Live mode isn't available in this session.\n> /voice\n  ⎿  🎤 Started voice chat · 4:57PM\n"), false);

  // 2. Stopped voice chat AFTER Started voice chat clears live state and triggers stopped detection
  const stoppedScreen = "> /voice\n  ⎿  🎤 Started voice chat · 4:57PM\n> /voice\n  ⎿  🎤 Stopped voice chat · 00:07\n";
  assert.equal(parseAgyVoiceState(stoppedScreen), null);
  assert.equal(hasAgyVoiceStopped(stoppedScreen), true);

  // 3. Auto-follow retarget-bridge recovers voice chat when bridge previously stopped
  const store = new Map();
  store.set(VOICE_CALL_KEY, normalizeVoiceCallState({
    active: true, mode: 'bridge-live', targetAddress: 'host-a/t1', targetName: 'S1',
    voiceOwnerAddress: 't9g', bridgeAddress: 't9g', autoFollow: true, startedAt: Date.now() - 5000,
  }));
  const hcCalls = [];
  let bridgeScreen = stoppedScreen;
  const deps = {
    checking: () => false,
    shared: (k) => store.get(k),
    setShared: (k, v) => store.set(k, v),
    terminals: () => [{ address: 't9g', name: 'voice-bridge', state: 'live', agent: 'antigravity' }],
    notify() {},
    hc: async (args) => {
      hcCalls.push(args);
      if (args[0] === 'read' && args[1] === 't9g') return { code: 0, stdout: bridgeScreen, stderr: '' };
      if (args[0] === 'send' && args.at(-1) === '/voice live') {
        bridgeScreen = '> /voice\n  ⎿  🎤 Started voice chat · 4:58PM\n';
      }
      return { code: 0, stdout: 'OK', stderr: '' };
    },
  };
  const view = { transcripts: new Map(), refreshTranscript() {} };
  const cx = makeFakeCx();
  const didSwitch = syncVoiceCallOnTargetSwitch(view, { address: 'host-a/t2', name: 'S2', spaceName: 'proj' }, 'agy', cx, deps);
  assert.equal(didSwitch, true);
  await cx.flush();
  assert.equal(hcCalls.some((c) => c[0] === 'send' && c.includes('t9g') && c.at(-1) === '/voice live'), true);
  assert.equal(normalizeVoiceCallState(store.get(VOICE_CALL_KEY)).targetAddress, 'host-a/t2');

  // 4. Verify syncVoiceCallOnTargetSwitch is wired in both feed-sync.js and main.js
  const feedSyncSrc = readFileSync(new URL('../mods/chat-layout/lib/feed-sync.js', import.meta.url), 'utf8');
  const mainSrc = readFileSync(new URL('../mods/chat-layout/main.js', import.meta.url), 'utf8');
  assert.ok(feedSyncSrc.includes('syncVoiceCallOnTargetSwitch('));
  assert.ok(mainSrc.includes('syncVoiceCallOnTargetSwitch('));
});
