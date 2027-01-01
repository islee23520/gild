import { spawn } from 'node:child_process';
import { defaultExec } from './hc-bridge.mjs';
import {
  buildVoiceBridgeDirective, formatCanvasSelectionLines, isCommandOk,
  normalizeCanvasSelectionContext, normalizeVoiceLang,
} from './voice-protocol.mjs';

const HC_BIN = process.env.HERDR_HC_BIN || 'hc';
const AGY_IN_PROCESS_ERR_RE = /live\s+voice\s+needs\s+the\s+in-process\s+language\s+server|live\s+mode\s+isn['’]t\s+available\s+in\s+this\s+session/i;
const AGY_LIVE_START_RE = /(?:●\s*Live\s+\d+:\d+\s*·\s*(?:listening|speaking|muted)|f6\s+mute\s*·\s*esc\s+hang\s+up|(?:(?:🎙\uFE0F?|🎤)\s*)?started\s+voice\s+chat|(?:🎙\uFE0F?|🎤)\s*(?:live|listening|speaking)\b|\bf6\s+to\s+(?:stop|end|mute)\b|\bgemini\s+live\b)/i;
const AGY_STOPPED_RE = /(?:(?:🎙\uFE0F?|🎤)\s*)?stopped\s+voice\s+chat|\blive\s+mode\s+(?:isn['’]t\s+available|is\s+not\s+on)\b/i;

const classifyAgyVoiceScreen = (raw) => {
  const lines = String(raw || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r\n/g, '\n').split('\n').slice(-20);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const ln = lines[i];
    if (AGY_IN_PROCESS_ERR_RE.test(ln)) return 'in_process_err';
    if (AGY_STOPPED_RE.test(ln)) return 'stopped';
    if (AGY_LIVE_START_RE.test(ln)) return 'live';
  }
  return 'unknown';
};

export const HOST_AUDIO_DUPLEX_PY = [
  'import base64, json, os, select, shutil, signal, subprocess, sys',
  'os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:" + os.environ.get("PATH", "")',
  'if not os.environ.get("XDG_RUNTIME_DIR") and hasattr(os, "getuid"):',
  ' os.environ["XDG_RUNTIME_DIR"] = f"/run/user/{os.getuid()}"',
  'in_rate = int(sys.argv[1]) if len(sys.argv) > 1 else 16000',
  'out_rate = int(sys.argv[2]) if len(sys.argv) > 2 else 24000',
  'pactl = shutil.which("pactl")',
  'pacat = shutil.which("pacat")',
  'parec = shutil.which("parec")',
  'ffmpeg = shutil.which("ffmpeg")',
  'sink_mod = None',
  'orig_source = ""',
  'play_p = None',
  'rec_p = None',
  'def emit(obj):',
  ' sys.stderr.write(json.dumps(obj) + "\\n"); sys.stderr.flush()',
  'def cleanup(*_):',
  ' for p in (play_p, rec_p):',
  '  if p:',
  '   try: p.terminate()',
  '   except Exception: pass',
  ' if orig_source and pactl:',
  '  try: subprocess.run([pactl, "set-default-source", orig_source], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3)',
  '  except Exception: pass',
  ' if sink_mod and pactl:',
  '  try: subprocess.run([pactl, "unload-module", sink_mod], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3)',
  '  except Exception: pass',
  'signal.signal(signal.SIGTERM, cleanup); signal.signal(signal.SIGINT, cleanup)',
  'try:',
  ' if pactl and pacat and parec:',
  '  def_sink = ""',
  '  try:',
  '   ds = subprocess.run([pactl, "get-default-sink"], capture_output=True, text=True, timeout=3)',
  '   if ds.returncode == 0: def_sink = ds.stdout.strip()',
  '  except Exception: pass',
  '  try:',
  '   dsrc = subprocess.run([pactl, "get-default-source"], capture_output=True, text=True, timeout=3)',
  '   if dsrc.returncode == 0: orig_source = dsrc.stdout.strip()',
  '  except Exception: pass',
  '  sink_name = f"gild_live_mic_{os.getpid()}"',
  '  r = subprocess.run([pactl, "load-module", "module-null-sink", f"sink_name={sink_name}", "sink_properties=device.description=GildLiveMic"], capture_output=True, text=True, timeout=4)',
  '  if r.returncode == 0 and r.stdout.strip().isdigit():',
  '   sink_mod = r.stdout.strip()',
  '   subprocess.run([pactl, "set-default-source", f"{sink_name}.monitor"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3)',
  '  play_cmd = [pacat, "--playback", "--raw", f"--rate={in_rate}", "--channels=1", "--format=s16le"] + ([f"--device={sink_name}"] if sink_mod else [])',
  '  rec_dev = f"{def_sink}.monitor" if def_sink else ""',
  '  rec_cmd = [parec, "--raw", f"--rate={out_rate}", "--channels=1", "--format=s16le"] + ([f"--device={rec_dev}"] if rec_dev else [])',
  '  play_p = subprocess.Popen(play_cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)',
  '  rec_p = subprocess.Popen(rec_cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)',
  '  emit({"type": "audio_ready", "backend": "pipewire-pulse", "virtualSink": sink_name if sink_mod else "", "captureDevice": rec_dev})',
  ' elif ffmpeg and sys.platform == "darwin":',
  '  emit({"type": "audio_unavailable", "message": "macOS 호스트에는 가상 마이크 루프백 장치가 없어 AGY Live 직접 오디오 브리지를 사용할 수 없습니다. 기기 음성 통화 또는 Gemini Live를 사용해 주세요."})',
  '  sys.exit(3)',
  ' else:',
  '  emit({"type": "audio_unavailable", "message": "호스트에 실시간 오디오 캡처 장치(PipeWire/PulseAudio)가 없습니다. 기기 음성 통화 또는 Gemini Live를 사용해 주세요."})',
  '  sys.exit(3)',
  ' in_fd = sys.stdin.fileno()',
  ' out_fd = sys.stdout.fileno()',
  ' rec_fd = rec_p.stdout.fileno()',
  ' os.set_blocking(in_fd, False); os.set_blocking(rec_fd, False)',
  ' while True:',
  '  rlist, _, _ = select.select([in_fd, rec_fd], [], [], 0.2)',
  '  if in_fd in rlist:',
  '   try: chunk = os.read(in_fd, 4096)',
  '   except BlockingIOError: chunk = b""',
  '   except OSError: break',
  '   if not chunk: break',
  '   if play_p and play_p.stdin:',
  '    try: play_p.stdin.write(chunk); play_p.stdin.flush()',
  '    except OSError: pass',
  '  if rec_fd in rlist:',
  '   try: out_chunk = os.read(rec_fd, 4800)',
  '   except BlockingIOError: out_chunk = b""',
  '   except OSError: break',
  '   if not out_chunk: break',
  '   os.write(out_fd, out_chunk)',
  '  if rec_p.poll() is not None: break',
  'finally:',
  ' cleanup()',
].join('\n');

export const parseTargetMachine = (address) => {
  const s = String(address || '').trim();
  if (!s || s.startsWith('dori://') || s.startsWith('room://') || !s.includes('/')) return null;
  return s.split('/')[0] || null;
};

const parseSpawnedAddr = (stdout) => {
  const s = String(stdout || '').trim();
  if (!s) return '';
  try {
    const obj = JSON.parse(s);
    return String(obj?.address || obj?.terminal || obj?.id || '').trim();
  } catch {
    const m = s.match(/\b([a-z0-9._-]+\/t[a-z0-9]+|t[a-z0-9]+)\b/i);
    return m ? m[1] : '';
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const spawnHostAudioBridge = ({ machine = null, inputRate = 16000, outputRate = 24000 } = {}) => {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  if (machine) {
    return spawn(
      HC_BIN,
      ['exec', '--on', machine, '--timeout', '600', '-i', '--', 'python3', '-B', '-u', '-c', HOST_AUDIO_DUPLEX_PY, String(inputRate), String(outputRate)],
      { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
    );
  }
  return spawn(
    py,
    ['-B', '-u', '-c', HOST_AUDIO_DUPLEX_PY, String(inputRate), String(outputRate)],
    { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
  );
};

export const startHostAgyLiveSession = ({
  address,
  lang = 'ko-KR',
  bridge = null,
  canvasSelection = null,
  execFn = defaultExec,
  spawnAudio = spawnHostAudioBridge,
  sendJson,
  sendBinary,
  inputRate = 16000,
  outputRate = 24000,
  audioReadyTimeoutMs = 3500,
  voiceCheckDelayMs = 850,
}) => {
  const normLang = normalizeVoiceLang(lang, 'ko-KR');
  const machine = parseTargetMachine(address);
  let currentCanvasSelection = normalizeCanvasSelectionContext(canvasSelection);
  let closed = false;
  let muted = false;
  let voiceStarted = false;
  let activeVoiceAddr = address;
  let spawnedBridgeAddr = '';
  let audioProc = null;
  let errBuf = '';

  const sendTextTo = async (addr, text) => {
    if (!addr || addr.startsWith('dori://')) return { code: 1 };
    if (bridge?.sendText) return bridge.sendText(addr, text, true).catch(() => ({ code: 1 }));
    return execFn(HC_BIN, ['send', '--force', addr, text], { timeout: 6000 }).catch(() => ({ code: 1 }));
  };

  const sendKeysTo = async (addr, keys) => {
    if (!addr || addr.startsWith('dori://')) return;
    if (bridge?.sendKeys) {
      await bridge.sendKeys(addr, keys).catch(() => null);
      return;
    }
    await execFn(HC_BIN, ['keys', addr, ...keys], { timeout: 5000 }).catch(() => null);
  };

  const readTail = async (addr) => {
    if (!addr || addr.startsWith('dori://')) return '';
    if (bridge?.readScreen) return String(await bridge.readScreen(addr, 20).catch(() => '') || '');
    const res = await execFn(HC_BIN, ['read', '--lines', '20', addr], { timeout: 5000 }).catch(() => null);
    return res?.code === 0 ? String(res.stdout || '') : '';
  };

  const spawnInProcessBridge = async () => {
    const args = [
      'run', '--bg', '--name', 'voice-bridge', '--json',
      ...(machine ? ['--on', machine] : []),
      '--', 'sh', '-c', 'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; exec agy --no-server',
    ];
    const sp = await execFn(HC_BIN, args, { timeout: 10000 }).catch(() => null);
    const addr = parseSpawnedAddr(sp?.stdout);
    if (!addr) return '';
    for (let i = 0; i < 12 && !closed; i += 1) {
      await sleep(350);
      const scr = await readTail(addr);
      if (/antigravity|gemini|ready|›|>/i.test(scr)) break;
    }
    return addr;
  };

  const init = async () => {
    if (!address || address.startsWith('dori://')) {
      sendJson({ type: 'error', code: 'invalid_target', message: 'AGY Live 모드는 일반 AGY 터미널 세션에서만 사용할 수 있습니다.' });
      return;
    }

    try {
      audioProc = spawnAudio({ machine, inputRate, outputRate });
    } catch (err) {
      sendJson({ type: 'error', code: 'host_audio_spawn_failed', message: String(err?.message || err) });
      return;
    }

    let resolveAudio;
    let audioSettled = false;
    const settleAudio = (result) => {
      if (audioSettled) return;
      audioSettled = true;
      resolveAudio?.(result);
    };
    const audioReadyPromise = new Promise((r) => {
      resolveAudio = r;
      setTimeout(() => settleAudio({ ok: true, implicit: true }), audioReadyTimeoutMs).unref?.();
    });

    audioProc.stdout?.on('data', (chunk) => {
      if (!closed && chunk?.length) sendBinary(chunk);
    });
    audioProc.stderr?.on('data', (chunk) => {
      errBuf += chunk.toString('utf8');
      while (errBuf.includes('\n')) {
        const nl = errBuf.indexOf('\n');
        const line = errBuf.slice(0, nl).trim();
        errBuf = errBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === 'audio_unavailable') {
            settleAudio({ ok: false, code: 'host_audio_unavailable', message: ev.message || 'Host audio bridge unavailable' });
            if (!closed) sendJson({ type: 'error', code: 'host_audio_unavailable', message: ev.message || 'Host audio bridge unavailable' });
          } else if (ev.type === 'audio_ready') {
            settleAudio({ ok: true, backend: ev.backend || '', virtualSink: ev.virtualSink || '' });
            if (!closed) sendJson({ type: 'host_audio_ready', backend: ev.backend || '', virtualSink: ev.virtualSink || '' });
          }
        } catch {}
      }
    });
    audioProc.on('error', (err) => {
      settleAudio({ ok: false, code: 'host_audio_error', message: String(err?.message || err) });
      if (!closed) sendJson({ type: 'error', code: 'host_audio_error', message: String(err?.message || err) });
    });
    audioProc.on('exit', (code) => {
      if (!audioSettled && code && code !== 0) {
        settleAudio({ ok: false, code: code === 3 ? 'host_audio_unavailable' : 'host_audio_exited', message: `호스트 오디오 브리지가 종료되었습니다 (exit ${code})` });
      }
      if (!closed && code && code !== 0 && code !== 3) {
        sendJson({ type: 'error', code: 'host_audio_exited', message: `호스트 오디오 브리지가 종료되었습니다 (exit ${code})` });
      }
    });

    const audioStatus = await audioReadyPromise;
    if (closed || !audioStatus.ok) return;

    const startRes = await sendTextTo(address, '/voice live');
    if (closed) {
      if (isCommandOk(startRes)) await sendTextTo(address, '/voice stop');
      return;
    }
    if (!isCommandOk(startRes)) {
      sendJson({ type: 'error', code: 'host_voice_start_failed', message: '호스트 AGY 세션에 /voice live를 전송하지 못했습니다.' });
      return;
    }
    voiceStarted = true;
    const confirmVoiceState = async (addr) => {
      let state = 'unknown';
      for (let poll = 0; poll < 2 && !closed; poll += 1) {
        if (voiceCheckDelayMs > 0) await sleep(poll === 0 ? voiceCheckDelayMs : Math.min(500, voiceCheckDelayMs));
        if (closed) return 'closed';
        const tail = await readTail(addr);
        if (closed) return 'closed';
        state = classifyAgyVoiceScreen(tail);
        if (state !== 'unknown') return state;
      }
      return state;
    };

    const directState = await confirmVoiceState(address);
    if (closed) return;
    if (directState === 'in_process_err') {
      const bridgeAddr = await spawnInProcessBridge();
      if (closed) {
        if (bridgeAddr) await execFn(HC_BIN, ['kill', bridgeAddr], { timeout: 5000 }).catch(() => null);
        return;
      }
      if (!bridgeAddr) {
        voiceStarted = false;
        sendJson({
          type: 'error',
          code: 'host_agy_needs_in_process',
          message: '호스트 AGY 세션이 sharedServer 모드여서 in-process 브리지를 시작하지 못했습니다.',
        });
        return;
      }
      spawnedBridgeAddr = bridgeAddr;
      activeVoiceAddr = bridgeAddr;
      const dir = buildVoiceBridgeDirective(address, { lang: normLang, isSwitch: false, canvasSelection: currentCanvasSelection });
      const dirRes = await sendTextTo(bridgeAddr, dir);
      await sleep(200);
      if (closed) return;
      const bridgeStart = isCommandOk(dirRes) ? await sendTextTo(bridgeAddr, '/voice live') : { code: 1 };
      if (closed) return;
      const bridgeState = isCommandOk(bridgeStart) ? await confirmVoiceState(bridgeAddr) : 'stopped';
      if (closed) return;
      if (bridgeState !== 'live') {
        const killAddr = spawnedBridgeAddr;
        spawnedBridgeAddr = '';
        activeVoiceAddr = '';
        voiceStarted = false;
        await execFn(HC_BIN, ['kill', killAddr], { timeout: 5000 }).catch(() => null);
        sendJson({ type: 'error', code: 'host_bridge_start_failed', message: 'in-process 음성 브리지에서 /voice live 활성화를 확인하지 못했습니다.' });
        return;
      }
    } else if (directState !== 'live') {
      voiceStarted = false;
      sendJson({ type: 'error', code: 'host_voice_start_failed', message: '호스트 AGY 세션에서 /voice live 활성화를 확인하지 못했습니다.' });
      return;
    }

    if (closed) return;
    sendJson({ type: 'ready', mode: 'host_agy', lang: normLang, inputRate, outputRate, session: activeVoiceAddr, target: address, machine: machine || 'local' });
  };

  init().catch((err) => {
    if (!closed) sendJson({ type: 'error', code: 'host_init_failed', message: String(err?.message || err) });
  });

  return {
    sendAudio(pcmBuffer) {
      if (closed || muted || !pcmBuffer?.length) return;
      if (audioProc?.stdin?.writable) {
        try { audioProc.stdin.write(pcmBuffer); } catch {}
      }
    },
    async handleControl(msg) {
      if (closed || !msg || typeof msg !== 'object') return;
      if (msg.type === 'mute') {
        const nextMuted = Boolean(msg.muted);
        if (nextMuted !== muted) {
          muted = nextMuted;
          await sendKeysTo(activeVoiceAddr, ['f6']);
        }
      } else if (msg.type === 'barge_in') {
        sendJson({ type: 'interrupted' });
      } else if (msg.type === 'set_target' && typeof msg.address === 'string') {
        const nextAddr = msg.address.trim();
        if (!nextAddr || nextAddr.startsWith('dori://') || nextAddr.startsWith('room://')) return { switched: false };
        if (spawnedBridgeAddr && activeVoiceAddr === spawnedBridgeAddr) {
          const nextSel = normalizeCanvasSelectionContext(msg.canvasSelection || null);
          const sendRes = await sendTextTo(spawnedBridgeAddr, buildVoiceBridgeDirective(nextAddr, { lang: normLang, isSwitch: true, canvasSelection: nextSel }));
          if (!isCommandOk(sendRes)) return { switched: false };
          currentCanvasSelection = nextSel;
          return { switched: true };
        }
        sendJson({
          type: 'error',
          code: 'retarget_requires_restart',
          message: '직접 연결된 호스트 AGY 세션은 통화를 다시 시작해야 대상을 전환할 수 있습니다.',
        });
        return { switched: false };
      } else if (msg.type === 'canvas_selection') {
        currentCanvasSelection = normalizeCanvasSelectionContext(msg);
        if (voiceStarted && activeVoiceAddr && currentCanvasSelection) {
          const notice = [
            '[Canvas Selection Updated]',
            ...formatCanvasSelectionLines(currentCanvasSelection, normLang),
          ].join('\n');
          await sendTextTo(activeVoiceAddr, notice);
        }
      } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
        await sendTextTo(activeVoiceAddr, msg.text.trim());
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      try { audioProc?.stdin?.end(); } catch {}
      try { audioProc?.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { if (audioProc && !audioProc.killed) audioProc.kill('SIGKILL'); } catch {} }, 800).unref?.();
      if (voiceStarted && activeVoiceAddr) {
        await sendTextTo(activeVoiceAddr, '/voice stop');
      }
      if (spawnedBridgeAddr) {
        await execFn(HC_BIN, ['kill', spawnedBridgeAddr], { timeout: 5000 }).catch(() => null);
      }
    },
  };
};
