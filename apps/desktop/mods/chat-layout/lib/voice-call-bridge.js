import { sendWithForceRetry } from './answer-dispatch.js';
import { slashed, stripAnsi } from './format.js';
import {
  DEFAULT_MIC_SERVE_ADDR, buildVoiceBridgeSpawnArgs, hasAgyInProcessVoiceError, hasAgyVoiceStopped, parseAgyVoiceState,
} from './voice-call.js';

const AGY_TURN_CANCEL_RE = /esc\s+to\s+cancel/i;
const AGY_VOICE_ESC_PROMPT_RE = /f6\s+mute\s*·\s*esc\s+hang\s+up/i;

export const shouldSendVoiceEscFallback = (rawScreen) => {
  if (!rawScreen) return false;
  const tail = stripAnsi(rawScreen).replace(/\r\n/g, '\n').split('\n').slice(-20).join('\n');
  if (AGY_TURN_CANCEL_RE.test(tail)) return false;
  return parseAgyVoiceState(tail) === 'live' && AGY_VOICE_ESC_PROMPT_RE.test(tail);
};

const START_MIC_SERVE_PY = 'import os,shutil,socket,subprocess,sys\naddr,pidf=sys.argv[1],sys.argv[2]\nhost,port=addr.rsplit(":",1);port=int(port)\ns=socket.socket();s.settimeout(0.3)\nif s.connect_ex((host,port))==0: s.close();sys.stdout.write("ALREADY");sys.exit(0)\ns.close()\nagy=shutil.which("agy")\nif not agy: sys.exit(2)\nos.makedirs(os.path.dirname(pidf),exist_ok=True)\nkw={} if sys.platform=="win32" else {"start_new_session":True}\np=subprocess.Popen([agy,"mic-serve","--addr",addr],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,**kw)\nopen(pidf,"w").write(str(p.pid));sys.stdout.write(str(p.pid))';
const STOP_MIC_SERVE_PY = 'import os,signal,sys\npidf=sys.argv[1]\nif os.path.isfile(pidf):\n try: os.kill(int(open(pidf).read().strip()),signal.SIGTERM)\n except Exception: pass\n try: os.unlink(pidf)\n except Exception: pass\nsys.stdout.write("OK")';

const runPy = async (exec, script, args = [], timeout = 6000) => {
  if (!exec) return null;
  const isWin = args.some((a) => /^[A-Za-z]:/.test(String(a || '')));
  for (const py of (isWin ? ['python', 'python3'] : ['python3', 'python'])) {
    const res = await exec(py, ['-B', '-X', 'utf8', '-c', script, ...args], { timeout }).catch(() => null);
    if (res?.code === 0) return res;
  }
  return null;
};

const micServePidPath = (appHome) => `${slashed(appHome?.() || '').replace(/\/+$/, '')}/data/chat-layout/voice/mic-serve.pid`;
export const isWinHost = (appHome) => /^[A-Za-z]:/.test(String(appHome?.() || ''));

export const ensureMicServeRunning = async (addr, { exec, appHome }) => {
  const pidf = micServePidPath(appHome);
  const res = await runPy(exec, START_MIC_SERVE_PY, [addr || DEFAULT_MIC_SERVE_ADDR, pidf], 6000);
  if (!res || res.code !== 0) return { ok: false, pid: 0 };
  const out = String(res.stdout || '').trim();
  return { ok: true, pid: out === 'ALREADY' ? 0 : (Number(out) || 0) };
};

export const stopMicServeProcess = async ({ exec, appHome }) => {
  const pidf = micServePidPath(appHome);
  if (!pidf.startsWith('/data/')) await runPy(exec, STOP_MIC_SERVE_PY, [pidf], 4000);
};

export const parseSpawnedAddr = (stdout) => {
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

export const stopAgyVoice = async (hcFn, addr, opts = {}) => {
  if (!hcFn || !addr) return { ok: false, usedEsc: false };
  await sendWithForceRetry(hcFn, addr, '/voice stop', { force: true }).catch(() => null);
  let usedEsc = false;
  if (opts.allowEscFallback === true) {
    if (typeof opts.sleep === 'function') await opts.sleep(220);
    const rd = await hcFn(['read', '--lines', '20', addr]).catch(() => null);
    if (rd?.code === 0 && shouldSendVoiceEscFallback(rd.stdout)) {
      await hcFn(['keys', addr, 'esc']).catch(() => null);
      usedEsc = true;
    }
  }
  return { ok: true, usedEsc };
};

const BRIDGE_READY_RE = /●\s*READY|\?\s*for\s+shortcuts|\bctx\s+\d+%|antigravity|gemini/i;

export const spawnInProcessBridge = async (ncx, deps) => {
  const sp = await deps.hc(buildVoiceBridgeSpawnArgs(isWinHost(deps.appHome))).catch(() => null);
  const addr = parseSpawnedAddr(sp?.stdout);
  if (!addr) return '';
  for (let i = 0; i < 20; i += 1) {
    if (ncx?.sleep) await ncx.sleep(400);
    const rd = await deps.hc(['read', addr, '--lines', '15']).catch(() => null);
    if (rd?.code === 0 && BRIDGE_READY_RE.test(String(rd.stdout || ''))) {
      if (ncx?.sleep) await ncx.sleep(500);
      break;
    }
  }
  return addr;
};

export const isAgyVoiceStoppedNow = async (deps, addr) => {
  if (!deps?.hc || !addr) return false;
  const rd = await deps.hc(['read', addr, '--lines', '20']).catch(() => null);
  return Boolean(rd?.code === 0 && hasAgyVoiceStopped(rd.stdout));
};

export const startAgyVoiceOn = async (ncx, deps, addr, opts = {}) => {
  const alive = typeof opts.isCurrent === 'function' ? opts.isCurrent : () => true;
  const attempt = async () => {
    if (!alive()) return { ok: false, cancelled: true, needsBridge: false, err: '' };
    const res = await sendWithForceRetry(deps.hc, addr, '/voice live', { force: true })
      .catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
    if (!alive()) return { ok: false, cancelled: true, needsBridge: false, err: '' };
    if (res?.code !== 0) return { ok: false, needsBridge: false, err: (res?.stderr || res?.stdout || '/voice live 전송 실패').trim() };
    for (let poll = 0; poll < 2; poll += 1) {
      if (ncx?.sleep) await ncx.sleep(poll === 0 ? 750 : 600);
      if (!alive()) return { ok: false, cancelled: true, needsBridge: false, err: '' };
      const rd = await deps.hc(['read', addr, '--lines', '20']).catch(() => null);
      if (!alive()) return { ok: false, cancelled: true, needsBridge: false, err: '' };
      if (rd?.code !== 0) return { ok: false, needsBridge: false, err: 'AGY 터미널 상태를 읽을 수 없습니다' };
      if (hasAgyInProcessVoiceError(rd.stdout)) return { ok: false, needsBridge: !opts.isBridge, err: 'Live mode isn\'t available in this session' };
      if (parseAgyVoiceState(rd.stdout) === 'live') return { ok: true, needsBridge: false, err: '' };
      if (hasAgyVoiceStopped(rd.stdout)) return { ok: false, needsBridge: false, err: 'AGY 음성 통화가 즉시 종료되었습니다' };
    }
    return { ok: false, needsBridge: false, err: 'AGY Live 음성 활성화를 확인하지 못했습니다' };
  };
  let out = await attempt();
  if (!out.ok && !out.cancelled && opts.isBridge && !out.needsBridge && /not available|isn't available/i.test(out.err)) {
    if (ncx?.sleep) await ncx.sleep(1600);
    if (!alive()) return { ok: false, cancelled: true, needsBridge: false, err: '' };
    out = await attempt();
  }
  return out;
};
