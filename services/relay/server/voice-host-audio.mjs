import { spawn } from 'node:child_process';
import { defaultExec } from './hc-bridge.mjs';

const HC_BIN = process.env.HERDR_HC_BIN || 'hc';

export const HOST_AUDIO_DUPLEX_PY = [
  'import base64, json, os, select, shutil, signal, subprocess, sys',
  'os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")',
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
  bridge = null,
  execFn = defaultExec,
  spawnAudio = spawnHostAudioBridge,
  sendJson,
  sendBinary,
  inputRate = 16000,
  outputRate = 24000,
}) => {
  const machine = parseTargetMachine(address);
  let closed = false;
  let muted = false;
  let f6Started = false;
  let audioProc = null;
  let errBuf = '';

  const sendKeys = async (keys) => {
    if (!address || address.startsWith('dori://')) return;
    if (bridge?.sendKeys) {
      await bridge.sendKeys(address, keys).catch(() => null);
      return;
    }
    await execFn(HC_BIN, ['keys', address, ...keys], { timeout: 5000 }).catch(() => null);
  };

  const init = async () => {
    if (!address || address.startsWith('dori://')) {
      sendJson({ type: 'error', code: 'invalid_target', message: 'AGY Live 모드는 일반 AGY 터미널 세션에서만 사용할 수 있습니다.' });
      return;
    }
    await sendKeys(['f6']);
    if (closed) return;
    f6Started = true;
    sendJson({ type: 'ready', mode: 'host_agy', inputRate, outputRate, session: address, machine: machine || 'local' });

    try {
      audioProc = spawnAudio({ machine, inputRate, outputRate });
    } catch (err) {
      sendJson({ type: 'error', code: 'host_audio_spawn_failed', message: String(err?.message || err) });
      return;
    }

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
            sendJson({ type: 'error', code: 'host_audio_unavailable', message: ev.message || 'Host audio bridge unavailable' });
          } else if (ev.type === 'audio_ready') {
            sendJson({ type: 'host_audio_ready', backend: ev.backend || '', virtualSink: ev.virtualSink || '' });
          }
        } catch {}
      }
    });
    audioProc.on('error', (err) => {
      if (!closed) sendJson({ type: 'error', code: 'host_audio_error', message: String(err?.message || err) });
    });
    audioProc.on('exit', (code) => {
      if (!closed && code && code !== 0 && code !== 3) {
        sendJson({ type: 'error', code: 'host_audio_exited', message: `호스트 오디오 브리지가 종료되었습니다 (exit ${code})` });
      }
    });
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
          await sendKeys(['f6']);
        }
      } else if (msg.type === 'barge_in') {
        sendJson({ type: 'interrupted' });
      } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
        if (bridge?.sendText) await bridge.sendText(address, msg.text.trim()).catch(() => null);
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      try { audioProc?.stdin?.end(); } catch {}
      try { audioProc?.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { if (audioProc && !audioProc.killed) audioProc.kill('SIGKILL'); } catch {} }, 800).unref?.();
      if (f6Started) {
        await sendKeys(['escape']);
      }
    },
  };
};
