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
  'hc=shutil.which("hc") or next((p for p in [os.path.expanduser("~/.local/bin/hc"),"/opt/homebrew/bin/hc","/usr/local/bin/hc",os.path.join(os.environ.get("LOCALAPPDATA",""),"Programs","herdr-core","hc.exe")] if p and os.path.isfile(p)),None)',
  'if not hc: print(json.dumps({"ok":False,"error":"hc CLI를 찾을 수 없습니다 (~/.local/bin/hc 확인)."})); sys.exit(0)',
  'src=open(src_path,"r",encoding="utf-8").read()',
  'b64=base64.b64encode(zlib.compress(src.encode("utf-8"))).decode()',
  'boot=f"import base64,zlib;exec(compile(zlib.decompress(base64.b64decode(\'{b64}\')).decode(\'utf-8\'),\'<rv>\',\'exec\'))"',
  'is_win=bool(re.search(r"(?:^|[-_.])win(?:dows|\\d*|$)",mach,re.I))',
  'cands=([["python"],["py","-3"],["python3"]] if is_win else [["python3"],["python"]])',
  'res,last_err=None,""',
  'for py in cands:',
  ' r=subprocess.run([hc,"exec","--on",mach,"--",*py,"-B","-X","utf8","-c",boot,"frame",did,mw,ql,sh],capture_output=True,text=True,errors="replace",timeout=16)',
  ' if r.returncode==0 and (r.stdout or "").strip():',
  '  try: res=json.loads(r.stdout); break',
  '  except Exception as e: last_err=str(e)',
  ' elif (r.stderr or "").strip(): last_err=r.stderr.strip()[:180]',
  'if not isinstance(res,dict): print(json.dumps({"ok":False,"error":f"원격 머신 화면 응답 없음{(\': \'+last_err) if last_err else \'\'}"})); sys.exit(0)',
  'b64img=res.pop("dataBase64","")',
  'if res.get("ok") and res.get("changed") and b64img:',
  ' raw=base64.b64decode(b64img)',
  ' os.makedirs(os.path.dirname(os.path.abspath(out_p)),exist_ok=True)',
  ' tmp=out_p+f".tmp.{os.getpid()}"',
  ' open(tmp,"wb").write(raw); os.replace(tmp,out_p)',
  ' res["outFile"]=out_p',
  'print(json.dumps(res,ensure_ascii=False))',
].join('\n');

export const loadRemoteViewBundle = async (readTextFile, appHomePath = '') => {
  if (cachedBundle) return cachedBundle;
  if (!readTextFile) return '';
  const base = String(appHomePath || '').replace(/[\\/]+$/, '');
  const parts = [];
  for (const name of PROBE_FILES) {
    const rel = `${PROBE_DIR}/${name}`;
    let raw = base ? await readTextFile(`${base}/${rel}`).catch(() => '') : '';
    if (!raw) raw = await readTextFile(rel).catch(() => '');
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
  const del = fs?.unlink || fs?.rm || fs?.remove;
  if (!del || !Array.isArray(files)) return;
  for (const f of files) {
    if (f) await del(f).catch(() => {});
  }
};

export const captureRemoteFrameToDisk = async ({
  exec, fs, readTextFile, appHomePath, machine = null, displayId = '', maxWidth = 1280, quality = 70, sinceHash = '', seq = 1,
}) => {
  const baseDir = String(appHomePath || '').replace(/[\\/]+$/, '');
  const bundle = await loadRemoteViewBundle(readTextFile, baseDir);
  if (!bundle) return { ok: false, error: 'remote_view_probe 스크립트를 불러오지 못했습니다.' };
  const rel = remoteFrameRelPath(machine, seq);
  const absOut = `${baseDir}/${rel}`;
  const rvDir = `${baseDir}/data/chat-layout/remote-view`;
  const bundlePath = `${rvDir}/bundle.py`;
  await fs?.mkdir?.(rvDir, { recursive: true }).catch(() => {});
  await fs?.writeFile?.(bundlePath, bundle).catch(() => {});

  if (!machine) {
    const res = await execPythonProbe({
      exec,
      scriptPath: bundlePath,
      source: bundle,
      args: ['frame', String(displayId || ''), String(maxWidth), String(quality), String(sinceHash || ''), absOut],
      machine: null,
      timeout: 15000,
      appHomePath: baseDir,
    });
    const parsed = parseProbeJson(res?.stdout);
    if (!parsed) {
      const hint = String(res?.stderr || '').trim().slice(0, 160);
      return { ok: false, error: hint ? `로컬 화면 캡처 오류: ${hint}` : '로컬 화면 캡처 응답을 파싱하지 못했습니다.' };
    }
    return { ...parsed, rel: parsed.changed ? rel : '', absOut: parsed.changed ? absOut : '' };
  }

  const res = await execPythonProbe({
    exec,
    source: REMOTE_FRAME_TO_FILE_PY,
    args: [String(machine), bundlePath, String(displayId || ''), String(maxWidth), String(quality), String(sinceHash || ''), absOut],
    machine: null,
    timeout: 18000,
    appHomePath: baseDir,
  });
  const parsed = parseProbeJson(res?.stdout);
  if (!parsed) {
    const hint = String(res?.stderr || '').trim().slice(0, 160);
    return { ok: false, error: hint ? `${machine} 원격 화면 오류: ${hint}` : `${machine} 원격 화면 응답을 받지 못했습니다.` };
  }
  return { ...parsed, rel: parsed.changed ? rel : '', absOut: parsed.changed ? absOut : '' };
};

const REMOTE_CMD_PY = [
  'import base64,json,os,re,shutil,subprocess,sys,zlib',
  'mach,src_path,sub,arg1=sys.argv[1:5]',
  'hc=shutil.which("hc") or next((p for p in [os.path.expanduser("~/.local/bin/hc"),"/opt/homebrew/bin/hc","/usr/local/bin/hc",os.path.join(os.environ.get("LOCALAPPDATA",""),"Programs","herdr-core","hc.exe")] if p and os.path.isfile(p)),None)',
  'if not hc: print(json.dumps({"ok":False,"error":"hc CLI를 찾을 수 없습니다."})); sys.exit(0)',
  'is_win=bool(re.search(r"(?:^|[-_.])win(?:dows|\\d*|$)",mach,re.I))',
  'cands=([["python"],["py","-3"],["python3"]] if is_win else [["python3"],["python"]])',
  'fast=("import os,runpy,sys;p=os.path.join(os.path.expanduser(\'~\'),\'.local\',\'share\',\'gild-remote\',\'remote_view_probe.py\');" + "sys.exit(79) if not os.path.isfile(p) else (sys.path.insert(0,os.path.dirname(p)),sys.argv.__setitem__(0,p),runpy.run_path(p,run_name=\'__main__\'))")',
  'res,last_err=None,""',
  'for py in cands:',
  ' r=subprocess.run([hc,"exec","--on",mach,"--",*py,"-B","-X","utf8","-c",fast,sub,arg1],capture_output=True,text=True,errors="replace",timeout=10)',
  ' if r.returncode==0 and (r.stdout or "").strip():',
  '  try: res=json.loads(r.stdout); break',
  '  except Exception as e: last_err=str(e)',
  ' if r.returncode==79 and os.path.isfile(src_path):',
  '  b64=base64.b64encode(zlib.compress(open(src_path,"r",encoding="utf-8").read().encode("utf-8"))).decode()',
  '  boot=f"import base64,zlib;exec(compile(zlib.decompress(base64.b64decode(\'{b64}\')).decode(\'utf-8\'),\'<rv>\',\'exec\'))"',
  '  r2=subprocess.run([hc,"exec","--on",mach,"--",*py,"-B","-X","utf8","-c",boot,sub,arg1],capture_output=True,text=True,errors="replace",timeout=12)',
  '  if r2.returncode==0 and (r2.stdout or "").strip():',
  '   try: res=json.loads(r2.stdout); break',
  '   except Exception as e: last_err=str(e)',
  '  elif (r2.stderr or "").strip(): last_err=r2.stderr.strip()[:180]',
  ' elif (r.stderr or "").strip(): last_err=r.stderr.strip()[:180]',
  'print(json.dumps(res if isinstance(res,dict) else {"ok":False,"error":f"원격 응답 없음{(\': \'+last_err) if last_err else \'\'}"},ensure_ascii=False))',
].join('\n');

const runRemoteProbeCmd = async ({ exec, readTextFile, appHomePath, machine = null, sub, payload, timeout = 12000 }) => {
  const baseDir = String(appHomePath || '').replace(/[\\/]+$/, '');
  const bundlePath = `${baseDir}/data/chat-layout/remote-view/bundle.py`;
  const jsonArg = JSON.stringify(payload || {});
  if (!machine) {
    const installed = `${baseDir}/mods/chat-layout/providers/remote_view_probe.py`;
    const bundle = await loadRemoteViewBundle(readTextFile, baseDir);
    const res = await execPythonProbe({
      exec, scriptPath: installed, source: bundle, args: [sub, jsonArg], machine: null, timeout, appHomePath: baseDir,
    });
    return parseProbeJson(res?.stdout) || { ok: false, error: '로컬 원격 프로브 응답 없음' };
  }
  const res = await execPythonProbe({
    exec, source: REMOTE_CMD_PY, args: [String(machine), bundlePath, sub, jsonArg], machine: null, timeout, appHomePath: baseDir,
  });
  return parseProbeJson(res?.stdout) || { ok: false, error: '원격 입력 응답 없음' };
};

export const sendRemoteInput = ({ exec, readTextFile, appHomePath, machine = null, payload }) =>
  runRemoteProbeCmd({ exec, readTextFile, appHomePath, machine, sub: 'input', payload, timeout: 10000 });

export const triggerRemoteViewSetup = ({ exec, readTextFile, appHomePath, machine = null, action = 'enable-share', scope = 'all', enableControl = false, triggerOs = false }) =>
  runRemoteProbeCmd({ exec, readTextFile, appHomePath, machine, sub: 'setup', payload: { action, scope, enableControl, triggerOs }, timeout: 12000 });
