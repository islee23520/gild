import { execPythonProbe, parseProbeJson } from './py-transport.js';

const IME_PROBE_REL = 'mods/chat-layout/providers/rv_ime.py';
let cachedImeSrc = '';

const resolveBase = (appHomePath) => String(appHomePath || '').replace(/[\\/]+$/, '');

const loadImeSource = async (readTextFile, appHomePath = '') => {
  if (cachedImeSrc) return cachedImeSrc;
  if (!readTextFile) return '';
  const base = resolveBase(appHomePath);
  let raw = base ? await readTextFile(`${base}/${IME_PROBE_REL}`).catch(() => '') : '';
  if (!raw) raw = await readTextFile(IME_PROBE_REL).catch(() => '');
  if (raw) cachedImeSrc = raw;
  return cachedImeSrc;
};

const LAUNCH_ULTRA_PY = [
  'import json,os,shutil,subprocess,sys',
  'bridge,mach,lbl,home,mw,fps,br=sys.argv[1:8]',
  'if not os.path.isfile(bridge): print(json.dumps({"ok":False,"error":"rv-client-bridge.mjs가 설치되지 않았습니다."})); sys.exit(0)',
  'cands=[shutil.which("node"),os.path.expanduser("~/opt/node24/bin/node"),os.path.expanduser("~/.local/share/mise/shims/node"),"/opt/homebrew/bin/node","/usr/local/bin/node",os.path.join(os.environ.get("NVM_SYMLINK",""),"node.exe"),r"C:\\Program Files\\nodejs\\node.exe"]',
  'node=next((p for p in cands if p and os.path.isfile(p)),None)',
  'if not node: print(json.dumps({"ok":False,"error":"Node.js 실행 파일을 찾을 수 없습니다."})); sys.exit(0)',
  'cmd=[node,bridge,"--machine",mach,"--label",lbl,"--app-home",home,"--width",mw,"--fps",fps,"--bitrate",br]',
  'kw={"stdin":subprocess.DEVNULL,"stdout":subprocess.DEVNULL,"stderr":subprocess.DEVNULL}',
  'if os.name=="nt": kw["creationflags"]=0x00000008|0x00000200',
  'else: kw["start_new_session"]=True',
  'p=subprocess.Popen(cmd,**kw)',
  'print(json.dumps({"ok":True,"pid":p.pid}))',
].join('\n');

export const launchUltraRemoteView = async ({
  exec, appHomePath, machine = null, label = '', maxWidth = 1920, fps = 60, bitrateKbps = 14000,
}) => {
  const base = resolveBase(appHomePath);
  const bridge = `${base}/mods/chat-layout/stream/rv-client-bridge.mjs`;
  const res = await execPythonProbe({
    exec,
    source: LAUNCH_ULTRA_PY,
    args: [bridge, String(machine || '__local__'), String(label || machine || 'This machine'), base, String(maxWidth), String(fps), String(bitrateKbps)],
    machine: null,
    timeout: 8000,
    appHomePath: base,
  });
  return parseProbeJson(res?.stdout) || { ok: false, error: '60fps 울트라 원격 뷰어를 시작하지 못했습니다.' };
};

export const queryTargetIme = async ({ exec, readTextFile, appHomePath, machine = null }) => {
  const base = resolveBase(appHomePath);
  const src = await loadImeSource(readTextFile, base);
  if (!src) return null;
  const res = await execPythonProbe({
    exec,
    scriptPath: !machine ? `${base}/${IME_PROBE_REL}` : '',
    source: src,
    args: ['get'],
    machine: machine || null,
    timeout: 6000,
    appHomePath: base,
  });
  return parseProbeJson(res?.stdout);
};

export const toggleTargetIme = async ({ exec, readTextFile, appHomePath, machine = null, action = 'toggle', lang = '' }) => {
  const base = resolveBase(appHomePath);
  const src = await loadImeSource(readTextFile, base);
  if (!src) return { ok: false, error: 'rv_ime.py 로드 실패' };
  const args = action === 'set' && lang ? ['set', lang] : ['toggle'];
  const res = await execPythonProbe({
    exec,
    scriptPath: !machine ? `${base}/${IME_PROBE_REL}` : '',
    source: src,
    args,
    machine: machine || null,
    timeout: 6000,
    appHomePath: base,
  });
  return parseProbeJson(res?.stdout) || { ok: false, error: '대상 입력 소스 전환 응답 없음' };
};

const SPECIAL_KEY_MAP = {
  enter: 'enter', return: 'enter', tab: 'tab', backspace: 'backspace', delete: 'delete',
  space: 'space', up: 'up', down: 'down', left: 'left', right: 'right',
  home: 'home', end: 'end', pageup: 'pageup', pagedown: 'pagedown',
};

export const mapGpuiKeyEventToRemoteInput = (e) => {
  const raw = String(e?.key || '').trim();
  const low = raw.toLowerCase();
  if (!low || low === 'escape') return null;
  if (low === 'hangulmode' || low === 'lang1' || low === 'altright') return { kind: 'ime-toggle' };
  const mods = [];
  if (e?.modifiers?.control) mods.push('ctrl');
  if (e?.modifiers?.shift) mods.push('shift');
  if (e?.modifiers?.alt) mods.push('alt');
  if (e?.modifiers?.platform || e?.modifiers?.meta) mods.push('cmd');
  if ((mods.includes('ctrl') || mods.includes('shift')) && low === 'space') return { kind: 'ime-toggle' };
  if (SPECIAL_KEY_MAP[low]) return { kind: 'key', key: SPECIAL_KEY_MAP[low], ...(mods.length ? { modifiers: mods } : {}) };
  if (raw.length === 1 && mods.some((m) => m === 'ctrl' || m === 'cmd' || m === 'alt')) {
    return { kind: 'key', key: low, modifiers: mods };
  }
  if (raw.length === 1 && !mods.some((m) => m === 'ctrl' || m === 'cmd' || m === 'alt')) {
    return { kind: 'text', text: raw };
  }
  return null;
};
