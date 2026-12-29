import { fnvHash } from './format.js';
import { execPythonProbe, parseProbeJson } from './py-transport.js';

const PROBE_DIR = 'mods/chat-layout/providers';
const PROBE_FILES = ['remote_view_consent.py', 'remote_view_displays.py', 'remote_view_input.py', 'remote_view_probe.py'];
let cachedBundle = '';

const stripLocalImports = (code) =>
  String(code || '')
    .replace(/^sys\.path\.insert\(.*$/gm, '')
    .replace(/^from (?:remote_view_consent|remote_view_displays|remote_view_input) import (?:\([\s\S]*?\)|[^\n]+)$/gm, '');

const REMOTE_FRAME_TO_FILE_PY = [
  'import base64,json,os,re,shutil,subprocess,sys,zlib',
  'mach,src_path,did,mw,ql,sh,out_p=sys.argv[1:8]',
  'hc=shutil.which("hc")',
  'if not hc: print(json.dumps({"ok":False,"error":"hc CLI not found"})); sys.exit(0)',
  'src=open(src_path,"r",encoding="utf-8").read()',
  'b64=base64.b64encode(zlib.compress(src.encode("utf-8"))).decode()',
  'boot=f"import base64,zlib;exec(compile(zlib.decompress(base64.b64decode(\'{b64}\')).decode(\'utf-8\'),\'<rv>\',\'exec\'))"',
  'is_win=bool(re.search(r"(?:^|[-_.])win(?:dows|\\d*|$)",mach,re.I))',
  'cands=([["python"],["py","-3"],["python3"]] if is_win else [["python3"],["python"]])',
  'res=None',
  'for py in cands:',
  ' r=subprocess.run([hc,"exec","--on",mach,"--",*py,"-B","-X","utf8","-c",boot,"frame",did,mw,ql,sh],capture_output=True,text=True,errors="replace",timeout=16)',
  ' if r.returncode==0 and (r.stdout or "").strip():',
  '  try: res=json.loads(r.stdout); break',
  '  except Exception: pass',
  'if not isinstance(res,dict): print(json.dumps({"ok":False,"error":"원격 머신 화면 응답을 받지 못했습니다."})); sys.exit(0)',
  'b64img=res.pop("dataBase64","")',
  'if res.get("ok") and res.get("changed") and b64img:',
  ' raw=base64.b64decode(b64img)',
  ' os.makedirs(os.path.dirname(os.path.abspath(out_p)),exist_ok=True)',
  ' tmp=out_p+f".tmp.{os.getpid()}"',
  ' open(tmp,"wb").write(raw); os.replace(tmp,out_p)',
  ' res["outFile"]=out_p',
  'print(json.dumps(res,ensure_ascii=False))',
].join('\n');

export const loadRemoteViewBundle = async (readTextFile) => {
  if (cachedBundle) return cachedBundle;
  if (!readTextFile) return '';
  const parts = [];
  for (const name of PROBE_FILES) {
    const raw = await readTextFile(`${PROBE_DIR}/${name}`).catch(() => '');
    if (!raw) return '';
    parts.push(stripLocalImports(raw));
  }
  cachedBundle = parts.join('\n\n');
  return cachedBundle;
};

export const computeContainRect = (frameW, frameH, imgW, imgH) => {
  const fw = Math.max(1, Number(frameW) || 1);
  const fh = Math.max(1, Number(frameH) || 1);
  const iw = Number(imgW) || 0;
  const ih = Number(imgH) || 0;
  if (iw <= 0 || ih <= 0) return { x: 0, y: 0, w: fw, h: fh };
  const scale = Math.min(fw / iw, fh / ih);
  const w = Math.max(1, Math.round(iw * scale));
  const h = Math.max(1, Math.round(ih * scale));
  return { x: Math.round((fw - w) / 2), y: Math.round((fh - h) / 2), w, h };
};

export const mapCanvasPointToNorm = (localX, localY, rect) => {
  if (!rect || rect.w <= 0 || rect.h <= 0) return null;
  const rx = (Number(localX) - rect.x) / rect.w;
  const ry = (Number(localY) - rect.y) / rect.h;
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx < 0 || rx > 1 || ry < 0 || ry > 1) return null;
  return { x: Math.max(0, Math.min(1, rx)), y: Math.max(0, Math.min(1, ry)) };
};

export const remoteFrameRelPath = (machine, seq) =>
  `data/chat-layout/remote-view/${fnvHash(String(machine || '__local__'))}_${seq}.jpg`;

export const cleanupRemoteFiles = async (fs, files) => {
  if (!fs?.remove || !Array.isArray(files)) return;
  for (const f of files) {
    if (f) await fs.remove(f).catch(() => {});
  }
};

export const captureRemoteFrameToDisk = async ({
  exec, fs, readTextFile, appHomePath, machine = null, displayId = '', maxWidth = 1280, quality = 70, sinceHash = '', seq = 1,
}) => {
  const bundle = await loadRemoteViewBundle(readTextFile);
  if (!bundle) return { ok: false, error: 'remote_view_probe 스크립트를 불러오지 못했습니다.' };
  const baseDir = String(appHomePath || '').replace(/[\\/]+$/, '');
  const rel = remoteFrameRelPath(machine, seq);
  const absOut = `${baseDir}/${rel}`;
  await fs?.mkdir?.(`${baseDir}/data/chat-layout/remote-view`, { recursive: true }).catch(() => {});

  if (!machine) {
    const res = await execPythonProbe({
      exec,
      source: bundle,
      args: ['frame', String(displayId || ''), String(maxWidth), String(quality), String(sinceHash || ''), absOut],
      machine: null,
      timeout: 15000,
      appHomePath: baseDir,
    });
    const parsed = parseProbeJson(res?.stdout);
    if (!parsed) return { ok: false, error: '로컬 화면 캡처 응답을 파싱하지 못했습니다.' };
    return { ...parsed, rel: parsed.changed ? rel : '', absOut: parsed.changed ? absOut : '' };
  }

  const bundlePath = `${baseDir}/data/chat-layout/remote-view/bundle.py`;
  await fs?.writeFile?.(bundlePath, bundle).catch(() => {});
  const res = await execPythonProbe({
    exec,
    source: REMOTE_FRAME_TO_FILE_PY,
    args: [String(machine), bundlePath, String(displayId || ''), String(maxWidth), String(quality), String(sinceHash || ''), absOut],
    machine: null,
    timeout: 18000,
    appHomePath: baseDir,
  });
  const parsed = parseProbeJson(res?.stdout);
  if (!parsed) return { ok: false, error: `${machine} 원격 화면 응답을 받지 못했습니다.` };
  return { ...parsed, rel: parsed.changed ? rel : '', absOut: parsed.changed ? absOut : '' };
};

export const sendRemoteInput = async ({ exec, readTextFile, appHomePath, machine = null, payload }) => {
  const bundle = await loadRemoteViewBundle(readTextFile);
  if (!bundle) return { ok: false, error: 'remote_view_probe 로드 실패' };
  const res = await execPythonProbe({
    exec,
    source: bundle,
    args: ['input', JSON.stringify(payload || {})],
    machine: machine || null,
    timeout: 10000,
    appHomePath: String(appHomePath || ''),
  });
  return parseProbeJson(res?.stdout) || { ok: false, error: '원격 입력 응답 없음' };
};

export const triggerRemoteViewSetup = async ({ exec, readTextFile, appHomePath, machine = null, action = 'enable-share', scope = 'all', enableControl = false, triggerOs = false }) => {
  const bundle = await loadRemoteViewBundle(readTextFile);
  if (!bundle) return { ok: false, error: 'remote_view_probe 로드 실패' };
  const res = await execPythonProbe({
    exec,
    source: bundle,
    args: ['setup', JSON.stringify({ action, scope, enableControl, triggerOs })],
    machine: machine || null,
    timeout: 12000,
    appHomePath: String(appHomePath || ''),
  });
  return parseProbeJson(res?.stdout) || { ok: false, error: '원격 권한 설정 응답 없음' };
};
